/**
 * Agent Vault: browser-only state for paper and live trading.
 *
 * PAPER (default): 10.00 virtual SOL in localStorage. Every fill is priced
 *   with a real Jupiter quote (real route, slippage and price impact).
 * LIVE (compiled out: LIVE_ENABLED is false in MooPay): a session Keypair generated in
 *   the browser and kept in localStorage. It is NEVER sent to the server.
 *   Hard caps: 0.25 SOL per trade, 1.0 SOL total open exposure (rebuys included).
 *
 * Position management on every price tick (see applyPriceTick):
 *   TP      pnl vs avg entry >= takeProfitPct
 *   TRAIL   once the peak cleared breakEvenTriggerPct, price fell trailingStopDropPct from the peak
 *   BE      once the peak cleared breakEvenTriggerPct, pnl fell back to +BE_LOCK_PCT
 *   SL      pnl <= -stopLossPct, only once no DCA rebuys are still pending
 *   DCA     price fell dcaTriggerDropPct from the last fill: buy more, re-average
 *
 * Exposed as a tiny external store (useVault) so React only re-renders on
 * vault changes, never per animation frame.
 */
import { useSyncExternalStore } from "react";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction, clusterApiUrl } from "@solana/web3.js";
import {
  LAMPORTS_PER_SOL,
  MAX_PRICE_IMPACT_PCT,
  SELL_ALL_SLIPPAGE_BPS,
  buyQuote,
  priceImpact,
  sellQuote,
  swapTransaction,
} from "../../shared/jupiter";
import type { AgentId, SizeTier } from "../../shared/personas";
import {
  BE_LOCK_PCT,
  CLOSE_LABEL,
  DEFAULT_SETUP,
  PAPER_START_SOL,
  dcaPending as dcaPendingFor,
  exitFor as exitForShared,
  fmtX,
  peakPnlPct,
  pnlPct,
  sanitizeSetup,
  sizeForTier,
  trailActive as trailActiveFor,
  type CloseReason,
  type ClosedTrade,
  type PitSetupConfig,
  type Position,
  type RebuyFill,
  type VaultMode,
} from "../../shared/strategy";
export { BE_LOCK_PCT, CLOSE_LABEL, DEFAULT_SETUP, PAPER_START_SOL, peakPnlPct, pnlPct, sanitizeSetup };
export type { CloseReason, ClosedTrade, PitSetupConfig, Position, RebuyFill, VaultMode };
export type OpenPosition = Position;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/** Live trading is not enabled in MooPay: the vault is paper-only. The live path below stays gated behind this constant. */
export const LIVE_ENABLED: boolean = false;
export const MAX_PER_TRADE_SOL = 0.25;
export const MAX_TOTAL_EXPOSURE_SOL = 1.0;
const LIVE_FEE_RESERVE_SOL = 0.01;
const STATE_KEY = "pit.vault.v1";
const KEY_KEY = "pit.agentKey.v1";
const SETUP_KEY = "pit_strategy_v2";
const COOLDOWN_KEY = "pit_cooldowns_v1";

export const connection = () =>
  new Connection(clusterApiUrl("mainnet-beta"), "confirmed");

// ---------------------------------------------------------------------------
// Setup (the ⚙️ SETUP modal)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export interface VaultState {
  mode: VaultMode;
  paperSol: number;
  liveSol: number | null;
  agentPubkey: string | null;
  autoTrade: boolean;
  positions: Position[];
  closed: ClosedTrade[];
  busy: string | null; // human label of the in-flight operation
  /** Agent funnel: pools scanned, pools rejected (pre-filter / Ironclad veto), entries executed. */
  checkedCount: number;
  rejectedCount: number;
  boughtCount: number;
  setup: PitSetupConfig;
  /** Auto-entry is held while the SETUP modal is open (not persisted). */
  setupPaused: boolean;
  /** Epoch ms when the timed session stops auto-trade; null = unlimited / not running. */
  sessionEndsAt: number | null;
  /** Re-entry lockout: `mint` and `sym:SYMBOL` -> close timestamp. */
  closedCooldowns: Record<string, number>;
  /** True while the page mirrors the server's house agent: read-only, never persisted. */
  remote: boolean;
  /** Exact realized PnL in SOL from the server (cash + open cost - start). Absent in the browser sandbox. */
  realizedSol?: number;
}

const DEFAULT: VaultState = {
  mode: "paper",
  paperSol: PAPER_START_SOL,
  liveSol: null,
  agentPubkey: null,
  autoTrade: false,
  positions: [],
  closed: [],
  busy: null,
  checkedCount: 0,
  rejectedCount: 0,
  boughtCount: 0,
  setup: DEFAULT_SETUP,
  setupPaused: false,
  sessionEndsAt: null,
  closedCooldowns: {},
  remote: false,
};

let state: VaultState = DEFAULT;
let hydrated = false;
const listeners = new Set<() => void>();

const safe = <T,>(fn: () => T, fallback: T): T => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
const readJson = <T,>(key: string): T | null => safe(() => JSON.parse(localStorage.getItem(key) ?? "null") as T | null, null);

/** Positions saved before the DCA upgrade carried entryPriceUsd / solSpent. */
function migratePosition(raw: Partial<Position> & { entryPriceUsd?: number; solSpent?: number }): Position {
  const entry = raw.avgEntryPriceUsd ?? raw.entryPriceUsd ?? 0;
  return {
    id: raw.id ?? `${raw.tokenAddress}:${raw.openedAt ?? Date.now()}`,
    mode: raw.mode ?? "paper",
    tokenAddress: raw.tokenAddress ?? "",
    symbol: raw.symbol ?? "?",
    openedBy: raw.openedBy ?? "manual",
    tokenAtomic: raw.tokenAtomic ?? "0",
    totalSolInvested: raw.totalSolInvested ?? raw.solSpent ?? 0,
    avgEntryPriceUsd: entry,
    lastEntryPriceUsd: raw.lastEntryPriceUsd ?? entry,
    lastPriceUsd: raw.lastPriceUsd ?? entry,
    highestPriceUsd: raw.highestPriceUsd ?? Math.max(entry, raw.lastPriceUsd ?? 0),
    rebuyCount: raw.rebuyCount ?? 0,
    dcaExhausted: raw.dcaExhausted ?? false,
    breakEvenLocked: raw.breakEvenLocked ?? false,
    openedAt: raw.openedAt ?? Date.now(),
    txSig: raw.txSig,
  };
}

function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  const saved = readJson<Partial<VaultState> & { strategy?: { mode?: string; buyAmountSol?: number; takeProfitPct?: number; stopLossPct?: number } }>(STATE_KEY);
  const { strategy: legacy, ...rest } = saved ?? {};
  state = { ...DEFAULT, ...rest, busy: null, liveSol: null, setupPaused: false, remote: false };
  state.positions = (saved?.positions ?? []).map(migratePosition);
  state.closed = (saved?.closed ?? []).map((c) => ({ ...c, rebuys: c.rebuys ?? 0 }));
  // v1 strategy (mode / fixed SOL / TP / SL) seeds v2 the first time
  const v2 = readJson<Partial<PitSetupConfig>>(SETUP_KEY);
  state.setup = sanitizeSetup(
    v2 ??
      (legacy
        ? {
            ...DEFAULT_SETUP,
            executionMode: legacy.mode === "CUSTOM" ? "CUSTOM" : "AGENT_AUTO",
            buySizeType: "SOL",
            buySizeValue: legacy.buyAmountSol ?? 0.25,
            takeProfitPct: legacy.takeProfitPct ?? DEFAULT_SETUP.takeProfitPct,
            stopLossPct: legacy.stopLossPct ?? DEFAULT_SETUP.stopLossPct,
          }
        : DEFAULT_SETUP),
  );
  state.closedCooldowns = readJson<Record<string, number>>(COOLDOWN_KEY) ?? {};
  if (!LIVE_ENABLED) state.mode = "paper";
  state.agentPubkey = loadKeypair()?.publicKey.toBase58() ?? null;
}

function set(patch: Partial<VaultState>) {
  state = { ...state, ...patch };
  if (!state.remote) safe(() => {
    const { busy: _b, liveSol: _l, setupPaused: _p, remote: _r, setup, closedCooldowns, ...persist } = state;
    void _r;
    void _b;
    void _l;
    void _p;
    localStorage.setItem(STATE_KEY, JSON.stringify(persist));
    if ("setup" in patch) localStorage.setItem(SETUP_KEY, JSON.stringify(setup));
    if ("closedCooldowns" in patch) localStorage.setItem(COOLDOWN_KEY, JSON.stringify(closedCooldowns));
  }, undefined);
  listeners.forEach((l) => l());
}

export const getVault = () => {
  hydrate();
  return state;
};

export function useVault(): VaultState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getVault,
    () => DEFAULT,
  );
}

// ---------------------------------------------------------------------------
// Keypair (live)
// ---------------------------------------------------------------------------

function loadKeypair(): Keypair | null {
  return safe(() => {
    const raw = localStorage.getItem(KEY_KEY);
    return raw ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[])) : null;
  }, null);
}

export function ensureAgentKeypair(): Keypair {
  const existing = loadKeypair();
  if (existing) return existing;
  const kp = Keypair.generate();
  localStorage.setItem(KEY_KEY, JSON.stringify(Array.from(kp.secretKey)));
  set({ agentPubkey: kp.publicKey.toBase58() });
  return kp;
}

/** Secret key as a JSON byte array (Phantom/Solflare "import private key" accepts this). */
export const exportSecretKey = () => safe(() => localStorage.getItem(KEY_KEY), null);

export async function refreshLiveBalance() {
  const kp = loadKeypair();
  if (!kp) return null;
  const lamports = await connection().getBalance(kp.publicKey);
  set({ liveSol: lamports / LAMPORTS_PER_SOL });
  return lamports / LAMPORTS_PER_SOL;
}

async function signAndSend(b64: string, kp: Keypair) {
  const conn = connection();
  const tx = VersionedTransaction.deserialize(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  tx.sign([kp]);
  const latest = await conn.getLatestBlockhash();
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
  const res = await conn.confirmTransaction({ signature: sig, ...latest }, "confirmed");
  if (res.value.err) throw new Error(`Transaction failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

async function tokenBalanceAtomic(owner: PublicKey, mint: string): Promise<bigint> {
  const res = await connection().getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(mint) });
  return res.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount as string), BigInt(0));
}

/** Withdraw everything except the fee to `destination` (the connected wallet). */
export async function withdrawAllSol(destination: string) {
  const kp = loadKeypair();
  if (!kp) throw new Error("No agent vault keypair");
  const conn = connection();
  const lamports = await conn.getBalance(kp.publicKey);
  const send = lamports - 5_000;
  if (send <= 0) throw new Error("Vault is empty");
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: new PublicKey(destination), lamports: send }));
  const latest = await conn.getLatestBlockhash();
  tx.recentBlockhash = latest.blockhash;
  tx.feePayer = kp.publicKey;
  tx.sign(kp);
  const sig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction({ signature: sig, ...latest }, "confirmed");
  await refreshLiveBalance();
  return sig;
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

export const setAutoTrade = (autoTrade: boolean) => state.remote || set(autoTrade ? { autoTrade } : { autoTrade, sessionEndsAt: null });

/** Holds auto-entry while the SETUP modal is open. */
export const setSetupPaused = (setupPaused: boolean) => set({ setupPaused });

/** SAVE & RUN AGENT: persist the config, (re)start the session timer, resume autonomous execution. */
export function saveSetupAndRun(next: Partial<PitSetupConfig>) {
  hydrate();
  if (state.remote) return state.setup;
  const setup = sanitizeSetup({ ...state.setup, ...next });
  set({
    setup,
    autoTrade: true,
    setupPaused: false,
    sessionEndsAt: setup.sessionDurationMinutes > 0 ? Date.now() + setup.sessionDurationMinutes * 60_000 : null,
  });
  return setup;
}

/** Session timer ran out: stop new entries (open positions keep being managed). */
export function endSession() {
  set({ autoTrade: false, sessionEndsAt: null });
}

/** Called once per /api/pit-pulse evaluation batch. */
export function recordScan(checked: number, rejected: number) {
  hydrate();
  if (state.remote) return;
  set({ checkedCount: state.checkedCount + checked, rejectedCount: state.rejectedCount + rejected });
}

export function setMode(mode: VaultMode) {
  if (mode === "live" && !LIVE_ENABLED) return;
  if (mode === "live") ensureAgentKeypair();
  set({ mode, autoTrade: false, sessionEndsAt: null });
}

export function resetPaper() {
  if (state.remote) return;
  set({ paperSol: PAPER_START_SOL, positions: state.positions.filter((p) => p.mode !== "paper"), closed: state.closed.filter((c) => c.mode !== "paper") });
}

export const exposureSol = (mode: VaultMode = state.mode) =>
  state.positions.filter((p) => p.mode === mode).reduce((s, p) => s + p.totalSolInvested, 0);

// ---------------------------------------------------------------------------
// Re-entry cooldown
// ---------------------------------------------------------------------------

const symKey = (symbol: string) => `sym:${symbol.toUpperCase()}`;

function activeCooldowns(now = Date.now()): Record<string, number> {
  const ms = state.setup.tokenCooldownMinutes * 60_000;
  return Object.fromEntries(Object.entries(state.closedCooldowns).filter(([, at]) => now - at < ms));
}

/** Remaining lockout in ms for a mint or symbol, 0 when free. */
export function cooldownRemainingMs(mint: string, symbol: string, now = Date.now()) {
  hydrate();
  const ms = state.setup.tokenCooldownMinutes * 60_000;
  const at = Math.max(state.closedCooldowns[mint] ?? 0, state.closedCooldowns[symKey(symbol)] ?? 0);
  return Math.max(0, at + ms - now);
}

/**
 * Everything the brain must not propose right now: tokens already held and
 * tokens inside their post-close cooldown (by mint AND by symbol, so a
 * relaunched $GCM on a fresh mint is blocked too).
 */
export function entryExclusions() {
  hydrate();
  const held = state.positions.filter((p) => p.mode === state.mode);
  const cd = Object.keys(activeCooldowns());
  return {
    mints: [...new Set([...held.map((p) => p.tokenAddress), ...cd.filter((k) => !k.startsWith("sym:"))])],
    symbols: [...new Set([...held.map((p) => p.symbol.toUpperCase()), ...cd.filter((k) => k.startsWith("sym:")).map((k) => k.slice(4))])],
    openCount: held.length,
    maxConcurrent: state.setup.maxConcurrentPositions,
  };
}

function startCooldown(mint: string, symbol: string) {
  const now = Date.now();
  set({ closedCooldowns: { ...activeCooldowns(now), [mint]: now, [symKey(symbol)]: now } });
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

export interface TradeResult {
  ok: boolean;
  message: string;
  position?: Position;
  closed?: ClosedTrade;
}

const inflight = new Set<string>();

/** SOL size for a fill, after the live caps. Returns a string when the fill is impossible. */
async function sizeFill(mode: VaultMode, type: "PERCENT" | "SOL", value: number, label: string): Promise<number | string> {
  if (mode === "paper") {
    const size = type === "SOL" ? value : Math.round(state.paperSol * (value / 100) * 1e4) / 1e4;
    if (size < 0.001) return "Paper vault is empty";
    if (state.paperSol < size) return `Paper vault has ${state.paperSol.toFixed(3)} SOL, ${label} is ${size} SOL`;
    return size;
  }
  if (type === "SOL" && value > MAX_PER_TRADE_SOL) return `${label} ${value} SOL is above the ${MAX_PER_TRADE_SOL} SOL live cap`;
  const bal = (await refreshLiveBalance()) ?? 0;
  const room = MAX_TOTAL_EXPOSURE_SOL - exposureSol("live");
  if (room <= 0.001) return `Exposure cap ${MAX_TOTAL_EXPOSURE_SOL} SOL reached`;
  let size: number;
  if (type === "SOL") {
    size = value;
    if (size > room + 1e-9) return `${label} ${size} SOL would exceed the ${MAX_TOTAL_EXPOSURE_SOL} SOL exposure cap`;
    if (size > bal - LIVE_FEE_RESERVE_SOL) return `Agent wallet has ${bal.toFixed(3)} SOL, ${label} is ${size} SOL`;
  } else {
    size = Math.floor(Math.min(bal * (value / 100), MAX_PER_TRADE_SOL, room, bal - LIVE_FEE_RESERVE_SOL) * 1e4) / 1e4;
  }
  if (size < 0.001) return "Fund the agent vault first";
  return size;
}

/** Quote (and in live mode sign) a SOL -> token buy. Returns raw token units received. */
async function fillBuy(mode: VaultMode, mint: string, symbol: string, size: number, heldBefore: bigint) {
  const quote = await buyQuote(mint, size);
  const impact = priceImpact(quote);
  if (impact > MAX_PRICE_IMPACT_PCT) throw new Error(`Refused: ${impact.toFixed(1)}% price impact on ${symbol}`);
  if (mode === "paper") return { got: BigInt(quote.outAmount), txSig: undefined };
  const kp = ensureAgentKeypair();
  const txSig = await signAndSend(await swapTransaction(quote, kp.publicKey.toBase58()), kp);
  const after = await tokenBalanceAtomic(kp.publicKey, mint);
  await refreshLiveBalance();
  return { got: after - heldBefore > BigInt(0) ? after - heldBefore : BigInt(quote.outAmount), txSig };
}

export async function openPosition(o: {
  tokenAddress: string;
  symbol: string;
  /** AGENT_AUTO sizing chosen by the brain (5-20%). */
  allocationPct: number;
  entryPriceUsd: number;
  openedBy: AgentId | "manual";
  /** SCOUT = Ironclad's 30% probe. */
  sizeTier?: SizeTier;
}): Promise<TradeResult> {
  hydrate();
  if (state.remote) return { ok: false, message: "The house agent is read-only" };
  const mode = state.mode;
  const cfg = state.setup;
  const held = state.positions.filter((p) => p.mode === mode);
  if (held.some((p) => p.tokenAddress === o.tokenAddress || p.symbol.toUpperCase() === o.symbol.toUpperCase()))
    return { ok: false, message: `Already holding ${o.symbol}` };
  if (held.length >= cfg.maxConcurrentPositions) return { ok: false, message: `Max ${cfg.maxConcurrentPositions} concurrent positions reached` };
  const cd = cooldownRemainingMs(o.tokenAddress, o.symbol);
  if (cd > 0) return { ok: false, message: `${o.symbol} is on cooldown for ${Math.ceil(cd / 60_000)}m` };
  if (inflight.has(o.tokenAddress)) return { ok: false, message: `${o.symbol} order already in flight` };
  if (!(o.entryPriceUsd > 0)) return { ok: false, message: `No price for ${o.symbol}` };

  inflight.add(o.tokenAddress);
  set({ busy: `Buying ${o.symbol}…` });
  try {
    const sized =
      cfg.executionMode === "CUSTOM"
        ? await sizeFill(mode, cfg.buySizeType, cfg.buySizeValue, "entry size")
        : await sizeFill(mode, "PERCENT", Math.min(20, Math.max(5, o.allocationPct)), "entry size");
    if (typeof sized === "string") return { ok: false, message: sized };
    const tier = cfg.allowScoutProbes ? o.sizeTier : undefined;
    const sizedFinal = sizeForTier(sized, tier);
    const { got, txSig } = await fillBuy(mode, o.tokenAddress, o.symbol, sizedFinal, BigInt(0));

    const now = Date.now();
    const position: Position = {
      id: `${o.tokenAddress}:${now}`,
      mode,
      tokenAddress: o.tokenAddress,
      symbol: o.symbol,
      openedBy: o.openedBy,
      tokenAtomic: got.toString(),
      totalSolInvested: sizedFinal,
      ...(tier ? { sizeTier: tier } : {}),
      avgEntryPriceUsd: o.entryPriceUsd,
      lastEntryPriceUsd: o.entryPriceUsd,
      lastPriceUsd: o.entryPriceUsd,
      highestPriceUsd: o.entryPriceUsd,
      rebuyCount: 0,
      dcaExhausted: false,
      breakEvenLocked: false,
      openedAt: now,
      txSig,
    };
    set({
      positions: [...state.positions, position],
      boughtCount: state.boughtCount + 1,
      ...(mode === "paper" ? { paperSol: Math.round((state.paperSol - sizedFinal) * 1e6) / 1e6 } : {}),
    });
    return {
      ok: true,
      message: `Bought ${o.symbol} with ${sizedFinal} SOL${mode === "paper" ? " (paper)" : ""} · TP ${fmtX(cfg.takeProfitPct)} / SL -${cfg.stopLossPct}%`,
      position,
    };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  } finally {
    inflight.delete(o.tokenAddress);
    set({ busy: null });
  }
}

/** DCA dip rebuy into an open position: adds tokens and re-averages the entry. */
async function rebuy(p: Position, priceUsd: number, dropPct: number): Promise<RebuyFill | null> {
  const cfg = state.setup;
  if (inflight.has(p.id)) return null;
  inflight.add(p.id);
  set({ busy: `Dip rebuy ${p.symbol}…` });
  const exhaust = () => set({ positions: state.positions.map((x) => (x.id === p.id ? { ...x, dcaExhausted: true } : x)) });
  try {
    const sized = await sizeFill(p.mode, cfg.dcaRebuySizeType, cfg.dcaRebuySizeValue, "rebuy size");
    if (typeof sized === "string") {
      exhaust();
      return null;
    }
    const { got } = await fillBuy(p.mode, p.tokenAddress, p.symbol, sized, BigInt(p.tokenAtomic));
    const cur = state.positions.find((x) => x.id === p.id);
    if (!cur) return null;
    const oldTokens = Number(cur.tokenAtomic);
    const newTokens = Number(got);
    const total = oldTokens + newTokens;
    // token-weighted average = total USD cost / total tokens (decimals cancel out)
    const avg = total > 0 ? (cur.avgEntryPriceUsd * oldTokens + priceUsd * newTokens) / total : priceUsd;
    const next: Position = {
      ...cur,
      tokenAtomic: (BigInt(cur.tokenAtomic) + got).toString(),
      totalSolInvested: Math.round((cur.totalSolInvested + sized) * 1e6) / 1e6,
      avgEntryPriceUsd: avg,
      lastEntryPriceUsd: priceUsd,
      lastPriceUsd: priceUsd,
      // new fill, new peak: an old pre-dip high must not arm the trailing stop
      highestPriceUsd: priceUsd,
      breakEvenLocked: false,
      rebuyCount: cur.rebuyCount + 1,
    };
    set({
      positions: state.positions.map((x) => (x.id === p.id ? next : x)),
      ...(p.mode === "paper" ? { paperSol: Math.round((state.paperSol - sized) * 1e6) / 1e6 } : {}),
    });
    return { symbol: p.symbol, tokenAddress: p.tokenAddress, rebuyCount: next.rebuyCount, maxRebuys: cfg.maxRebuysPerToken, dropPct, solAdded: sized, avgEntryPriceUsd: avg };
  } catch {
    // no route / too much impact: stop waiting on this rebuy so the stop loss can arm
    exhaust();
    return null;
  } finally {
    inflight.delete(p.id);
    set({ busy: null });
  }
}

export async function closePosition(id: string, reason: CloseReason, slippageBps = SELL_ALL_SLIPPAGE_BPS): Promise<TradeResult> {
  hydrate();
  if (state.remote) return { ok: false, message: "The house agent is read-only" };
  const p = state.positions.find((x) => x.id === id);
  if (!p) return { ok: false, message: "Position not found" };
  if (inflight.has(id)) return { ok: false, message: `${p.symbol} order already in flight` };
  inflight.add(id);
  try {
    let solReceived: number;
    let txSig: string | undefined;
    if (p.mode === "paper") {
      const quote = await sellQuote(p.tokenAddress, p.tokenAtomic, slippageBps);
      solReceived = Number(quote.outAmount) / LAMPORTS_PER_SOL;
    } else {
      const kp = ensureAgentKeypair();
      const held = await tokenBalanceAtomic(kp.publicKey, p.tokenAddress);
      if (held === BigInt(0)) {
        solReceived = 0;
      } else {
        const before = await connection().getBalance(kp.publicKey);
        const quote = await sellQuote(p.tokenAddress, held.toString(), slippageBps);
        txSig = await signAndSend(await swapTransaction(quote, kp.publicKey.toBase58()), kp);
        const after = await connection().getBalance(kp.publicKey);
        solReceived = Math.max(0, (after - before) / LAMPORTS_PER_SOL);
      }
      await refreshLiveBalance();
    }
    const closed: ClosedTrade = {
      id: p.id,
      mode: p.mode,
      symbol: p.symbol,
      tokenAddress: p.tokenAddress,
      solSpent: p.totalSolInvested,
      solReceived,
      pnlSol: solReceived - p.totalSolInvested,
      pnlPct: p.totalSolInvested > 0 ? (solReceived / p.totalSolInvested - 1) * 100 : 0,
      reason,
      rebuys: p.rebuyCount,
      closedAt: Date.now(),
      txSig,
    };
    set({
      positions: state.positions.filter((x) => x.id !== id),
      closed: [closed, ...state.closed].slice(0, 50),
      ...(p.mode === "paper" ? { paperSol: Math.round((state.paperSol + solReceived) * 1e6) / 1e6 } : {}),
    });
    startCooldown(p.tokenAddress, p.symbol);
    return { ok: true, message: `Sold ${p.symbol} for ${solReceived.toFixed(4)} SOL`, closed };
  } catch (err) {
    // No route usually means liquidity is gone: keep the position so it can be retried.
    return { ok: false, message: `${p.symbol}: ${(err as Error).message}` };
  } finally {
    inflight.delete(id);
  }
}

/** Panic switch: auto-trade off, then sell every open position in the active mode back to SOL. */
export async function sellAll(): Promise<{ sold: ClosedTrade[]; failed: string[] }> {
  hydrate();
  if (state.remote) return { sold: [], failed: ["The house agent is read-only"] };
  set({ autoTrade: false, sessionEndsAt: null, busy: "SELL ALL in progress…" });
  const sold: ClosedTrade[] = [];
  const failed: string[] = [];
  try {
    for (const p of state.positions.filter((x) => x.mode === state.mode)) {
      const r = await closePosition(p.id, "SELL_ALL", SELL_ALL_SLIPPAGE_BPS);
      if (r.closed) sold.push(r.closed);
      else failed.push(r.message);
    }
  } finally {
    set({ busy: null });
  }
  return { sold, failed };
}

/** Rebuys are buys: they only run while the agent is trading (auto on, setup closed). */
const rebuysAllowed = () => state.autoTrade && !state.setupPaused;

export const dcaPending = (p: Position, cfg: PitSetupConfig = state.setup) => dcaPendingFor(p, cfg, rebuysAllowed());
export const exitFor = (p: Position, cfg: PitSetupConfig = state.setup): CloseReason | null => exitForShared(p, cfg, rebuysAllowed());

/**
 * Price tick: mark positions, update peaks and break-even locks, then run
 * exits (TP / TRAIL / BE / SL) and DCA dip rebuys.
 */
export async function applyPriceTick(prices: Record<string, number>): Promise<{ closed: ClosedTrade[]; rebuys: RebuyFill[] }> {
  hydrate();
  if (!state.positions.length) return { closed: [], rebuys: [] };
  const cfg = state.setup;
  set({
    positions: state.positions.map((p) => {
      const px = prices[p.tokenAddress];
      if (!(px > 0)) return p;
      const next = { ...p, lastPriceUsd: px, highestPriceUsd: Math.max(p.highestPriceUsd, px) };
      return { ...next, breakEvenLocked: next.breakEvenLocked || pnlPct(next) >= cfg.breakEvenTriggerPct };
    }),
  });

  const closed: ClosedTrade[] = [];
  const rebuys: RebuyFill[] = [];
  for (const p of state.positions.filter((x) => x.mode === state.mode && prices[x.tokenAddress] > 0)) {
    const exit = exitFor(p, cfg);
    if (exit) {
      const r = await closePosition(p.id, exit);
      if (r.closed) closed.push(r.closed);
      continue;
    }
    if (!dcaPending(p, cfg) || p.breakEvenLocked) continue;
    const dropPct = p.lastEntryPriceUsd > 0 ? ((p.lastEntryPriceUsd - p.lastPriceUsd) / p.lastEntryPriceUsd) * 100 : 0;
    if (dropPct >= cfg.dcaTriggerDropPct) {
      const fill = await rebuy(p, p.lastPriceUsd, dropPct);
      if (fill) rebuys.push(fill);
    }
  }
  return { closed, rebuys };
}

export const trailActive = (p: Position, cfg: PitSetupConfig = state.setup) => trailActiveFor(p, cfg);


// ---------------------------------------------------------------------------
// House view: mirror the server's 24/7 agent (read-only, nothing is written to localStorage)
// ---------------------------------------------------------------------------

export interface HouseMirror {
  state: { sol: number; positions: Position[]; closed: ClosedTrade[]; checked: number; rejected: number; bought: number; sessionEndsAt?: number; paused?: boolean };
  setup: PitSetupConfig;
  realizedSol?: number;
}

let stash: VaultState | null = null;

/** Show the house agent's vault in the HUD. The browser sandbox is kept aside and comes back with leaveHouse(). */
export function enterHouse(h: HouseMirror) {
  hydrate();
  if (!stash) stash = state;
  state = {
    ...state, remote: true, mode: "paper", paperSol: h.state.sol, positions: h.state.positions, closed: h.state.closed,
    checkedCount: h.state.checked, rejectedCount: h.state.rejected, boughtCount: h.state.bought, autoTrade: !h.state.paused, setup: sanitizeSetup(h.setup),
    setupPaused: false, sessionEndsAt: h.state.sessionEndsAt ?? null, busy: null, closedCooldowns: {}, realizedSol: h.realizedSol,
  };
  listeners.forEach((l) => l());
}

export function leaveHouse() {
  if (!stash) return;
  state = { ...stash, remote: false };
  stash = null;
  listeners.forEach((l) => l());
}
