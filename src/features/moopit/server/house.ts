/**
 * The house agent: one public paper vault that trades on its own, around the clock, on the server.
 * Nothing here needs a browser tab. It scans live CoinGecko pools, buys what clears the brain's guardrails
 * at real Jupiter quotes, marks positions to CoinGecko prices, and exits on the strategy's rules.
 * Every call, fill and exit goes to a public ledger. State survives a restart.
 */
import { activeRules, type CustomAgentDesk } from "../shared/customDesk.js";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BrainContext, FloorPulse } from "./brain.js";
import type { AgentId, SizeTier } from "../shared/personas.js";
import { ohlcvVerdict, type Candle } from "./candles.js";
import type { StatsSink } from "./stats.js";
import { AUTO_TRADE_MIN_CONFIDENCE } from "../shared/personas.js";
import { MAX_PRICE_IMPACT_PCT, LAMPORTS_PER_SOL, SELL_ALL_SLIPPAGE_BPS, priceImpact, type JupiterQuote } from "../shared/jupiter.js";
import {
  DEFAULT_SETUP,
  PAPER_START_SOL,
  acceptPrice,
  exitFor,
  fmtX,
  costBasisSol,
  dcaPending,
  partialDue,
  pnlPct,
  sanitizeSetup,
  sizeForTier,
  stopLossFor,
  type CloseReason,
  type ClosedTrade,
  type PitSetupConfig,
  type Position,
} from "../shared/strategy.js";

export interface HouseDeps {
  pulse: (ctx: BrainContext) => Promise<FloorPulse>;
  prices: (mints: string[]) => Promise<Record<string, number>>;
  buyQuote: (mint: string, sol: number) => Promise<JupiterQuote>;
  sellQuote: (mint: string, tokenAtomic: string, slippageBps: number) => Promise<JupiterQuote>;
  /** Last hour of 5m candles for a token (oldest first). Optional: without it the entry is not candle-checked. */
  candles?: (mint: string) => Promise<Candle[]>;
  now: () => number;
  /** Where the all-time team numbers are kept. Absent in tests and when the stat page is off: nothing changes for the agent. */
  stats?: StatsSink;
}

/** What a ledger line rests on: which pulse, which data source, and the numbers the brain cited. */
export interface Evidence {
  pulseId: string;
  source: FloorPulse["source"];
  capturedAt: string;
  endpoints: string[];
  bullets: string[];
}

export interface LedgerEntry {
  id: string;
  at: number;
  kind: "call" | "buy" | "rebuy" | "sell" | "refused";
  symbol: string;
  tokenAddress: string;
  text: string;
  sol?: number;
  pnlPct?: number;
  reason?: CloseReason;
  evidence?: Evidence;
}

export interface EquityPoint { at: number; sol: number }

export interface HouseState {
  version: 1;
  startedAt: number;
  startSol: number;
  sol: number;
  positions: Position[];
  closed: ClosedTrade[];
  ledger: LedgerEntry[];
  /** 2 = DCA off by default, crash-aware rebuys, loss cooldown. Older saved agents are moved to 2 once, with DCA switched off. */
  strategyRev?: number;
  equity: EquityPoint[];
  checked: number;
  rejected: number;
  bought: number;
  cooldowns: Record<string, number>;
  lastPulseId: string;
  /** A member can pause their agent: no new scans or buys, but open positions are still managed and exited. */
  paused?: boolean;
  /** The member's own rules (sizing, exits, DCA, cooldown). Absent = the defaults. */
  setup?: PitSetupConfig;
  /** When a timed session ends: the agent stops buying then (open positions stay managed). */
  sessionEndsAt?: number;
}

export interface HouseSnapshot {
  state: HouseState;
  setup: PitSetupConfig;
  running: boolean;
  equitySol: number;
  lastPulse: FloorPulse | null;
  lastScanAt: number;
  lastTickAt: number;
  lastError: string | null;
  scanMs: number;
  tickMs: number;
  /** All realized profit and loss in SOL, exact: cash plus the cost of open positions minus the starting stake. Independent of how many closed trades are listed. */
  realizedSol: number;
}

/** Endpoints a CoinGecko-sourced call rests on (see coingecko.ts). */
const ENDPOINTS = [
  "/onchain/networks/solana/trending_pools",
  "/onchain/networks/solana/new_pools",
  "/onchain/networks/solana/tokens/{mint}/info",
  "/coins/categories",
  "/onchain/pools/megafilter",
  "/onchain/networks/solana/tokens/{mint}/ohlcv/minute?aggregate=5",
];

/** How long a token that hit its stop loss is kept off the buy list. */
const SL_COOLDOWN_MS = 6 * 3_600_000;
const LEDGER_CAP = 500, CLOSED_CAP = 200, EQUITY_CAP = 1500;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const symKey = (s: string) => `sym:${s.toUpperCase()}`;

export const freshState = (now: number): HouseState => ({
  version: 1, startedAt: now, startSol: PAPER_START_SOL, sol: PAPER_START_SOL, positions: [], closed: [], ledger: [], equity: [],
  checked: 0, rejected: 0, bought: 0, cooldowns: {}, lastPulseId: "",
});

export class HouseAgent {
  state: HouseState;
  lastPulse: FloorPulse | null = null;
  lastScanAt = 0;
  lastTickAt = 0;
  lastError: string | null = null;
  private timers: NodeJS.Timeout[] = [];
  private busy = false;
  private seq = 0;
  /** A suspiciously low price waiting for the next tick to agree (per token). */
  private pendingPx = new Map<string, number>();

  constructor(
    private deps: HouseDeps,
    private file: string | undefined,
    private baseSetup: PitSetupConfig = DEFAULT_SETUP,
    readonly scanMs = 30_000,
    readonly tickMs = 10_000,
    /** A member's saved state, and where to tell the owner it changed (instead of a file of its own). */
    initial?: HouseState,
    private onSave?: () => void,
  ) {
    this.state = initial ?? this.load() ?? freshState(deps.now());
    if ((this.state.strategyRev ?? 1) < 2) {
      if (this.state.setup) this.state.setup = { ...this.state.setup, dcaEnabled: false };
      this.state.strategyRev = 2;
    }
  }

  get setup(): PitSetupConfig { return sanitizeSetup(this.state.setup ?? this.baseSetup); }

  /** Saves the member's rules. A timed session starts counting now; the agent keeps trading unless the timer is set. */
  setSetup(cfg: Partial<PitSetupConfig>): PitSetupConfig {
    const clean = sanitizeSetup(cfg);
    // the trial clock belongs to the server: a browser can switch the desk on or off but never move its launch time
    if (clean.customDesk) clean.customDesk = { ...clean.customDesk, activatedAt: this.setup.customDesk?.activatedAt ?? this.deps.now() };
    this.state.setup = clean;
    this.state.sessionEndsAt = clean.sessionDurationMinutes > 0 ? this.deps.now() + clean.sessionDurationMinutes * 60_000 : undefined;
    this.state.paused = false;
    this.save();
    return clean;
  }

  /** Launches, switches or removes the Custom Agent Desk without touching the rest of the setup. The launch time is set once and never moved. */
  setDesk(change: { launch: CustomAgentDesk } | { active: boolean }): PitSetupConfig | undefined {
    const cur = this.setup, prev = cur.customDesk;
    let next: CustomAgentDesk | undefined;
    if ("launch" in change) next = { ...change.launch, activatedAt: prev?.activatedAt ?? change.launch.activatedAt };
    else if (prev) next = { ...prev, isActive: change.active };
    else return undefined;
    this.state.setup = sanitizeSetup({ ...cur, customDesk: next });
    this.save();
    return this.state.setup;
  }

  /** Back to a fresh 10 SOL vault, keeping the member's rules. Open positions are dropped (paper only). */
  reset(): void {
    const keep = this.state.setup;
    this.state = freshState(this.deps.now());
    if (keep) this.state.setup = keep;
    this.lastPulse = null;
    this.onSave?.();
    this.save();
  }

  /** Owner reset: a fresh 10 SOL vault with no positions, history or cooldowns. Only the rules and the total bought survive. */
  resetKeepBought(): void {
    const { setup, bought, strategyRev } = this.state;
    this.state = freshState(this.deps.now());
    this.state.bought = bought;
    if (setup) this.state.setup = setup;
    if (strategyRev) this.state.strategyRev = strategyRev;
    this.lastPulse = null;
    this.lastSnap = "";
    this.pendingPx.clear();
    this.onSave?.();
    this.save();
  }

  setPaused(paused: boolean): void { this.state.paused = paused; if (!paused && this.state.sessionEndsAt && this.state.sessionEndsAt <= this.deps.now()) this.state.sessionEndsAt = undefined; this.save(); }

  /** Sells every open position at its current quote and stops new buys. Positions with no route stay and are tried again. */
  async sellAll(): Promise<{ sold: number; failed: number }> {
    this.state.paused = true;
    this.deps.stats?.sellAll();
    let sold = 0;
    for (const p of [...this.state.positions]) {
      const before = this.state.positions.length;
      await this.sell(p, "SELL_ALL");
      if (this.state.positions.length < before) sold++;
    }
    this.save();
    return { sold, failed: this.state.positions.length };
  }

  // ---- persistence -------------------------------------------------------

  private load(): HouseState | undefined {
    if (!this.file) return undefined;
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<HouseState>;
      if (raw.version !== 1 || !Array.isArray(raw.positions) || typeof raw.sol !== "number") return undefined;
      return { ...freshState(this.deps.now()), ...raw } as HouseState;
    } catch { return undefined; }
  }

  private save(): void {
    this.onSave?.();
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 });
      renameSync(tmp, this.file); // a crash mid-write never leaves half a file
    } catch (e) { console.warn("[moopit] could not save the house vault:", e instanceof Error ? e.message : typeof e); }
  }

  // ---- bookkeeping -------------------------------------------------------

  private log(e: Omit<LedgerEntry, "id" | "at">): void {
    const at = this.deps.now();
    this.state.ledger = [{ ...e, id: `${at}:${this.seq++}`, at }, ...this.state.ledger].slice(0, LEDGER_CAP);
  }

  /** Realized PnL over the vault's whole life, including SOL banked by moonbag sales on positions still open. */
  realizedSol(): number {
    return r6(this.state.sol + this.state.positions.reduce((s, p) => s + p.totalSolInvested, 0) - this.state.startSol);
  }

  /** Cash plus every open position at its last mark. */
  equitySol(): number {
    return r6(this.state.sol + this.state.positions.reduce((s, p) => s + p.totalSolInvested * (p.avgEntryPriceUsd > 0 ? p.lastPriceUsd / p.avgEntryPriceUsd : 1), 0));
  }

  private sample(): void {
    const at = this.deps.now();
    const last = this.state.equity[this.state.equity.length - 1];
    if (last && at - last.at < 60_000) return;
    this.state.equity = [...this.state.equity, { at, sol: this.equitySol() }].slice(-EQUITY_CAP);
  }

  private activeCooldowns(): Record<string, number> {
    const ms = this.setup.tokenCooldownMinutes * 60_000, now = this.deps.now();
    return Object.fromEntries(Object.entries(this.state.cooldowns).filter(([, at]) => now - at < ms));
  }

  /** What the brain must not propose right now: held tokens and tokens inside their post-close cooldown. */
  context(): BrainContext {
    const cd = Object.keys(this.activeCooldowns());
    const held = this.state.positions;
    return {
      excludeMints: [...new Set([...held.map((p) => p.tokenAddress), ...cd.filter((k) => !k.startsWith("sym:"))])],
      excludeSymbols: [...new Set([...held.map((p) => p.symbol.toUpperCase()), ...cd.filter((k) => k.startsWith("sym:")).map((k) => k.slice(4))])],
      openCount: held.length,
      maxConcurrent: this.setup.maxConcurrentPositions,
      whales: this.setup.trackedWhales,
      whaleMirror: this.setup.whaleMirrorEnabled && this.setup.trackedWhales.length > 0,
      allowScout: this.setup.allowScoutProbes,
      desk: activeRules(this.setup.customDesk, "paper", this.deps.now()),
    };
  }

  /** The member's setup with the running desk's exit overrides (break-even trigger) applied; the stored setup is untouched. */
  private effective(): PitSetupConfig {
    const cfg = this.setup, r = activeRules(cfg.customDesk, "paper", this.deps.now());
    return r?.breakEvenPct ? { ...cfg, breakEvenTriggerPct: r.breakEvenPct } : cfg;
  }

  // ---- trading -----------------------------------------------------------

  private async buy(o: { tokenAddress: string; symbol: string; allocationPct: number; entryPriceUsd: number; fdvUsd?: number; leadAgent?: AgentId; sizeTier?: SizeTier; newsHeadline?: string; evidence: Evidence }): Promise<void> {
    const s = this.state, cfg = this.setup;
    const refuse = (text: string) => this.log({ kind: "refused", symbol: o.symbol, tokenAddress: o.tokenAddress, text, evidence: o.evidence });
    if (s.positions.length >= cfg.maxConcurrentPositions) return refuse(`Vault is full (${cfg.maxConcurrentPositions} positions)`);
    if (s.positions.some((p) => p.tokenAddress === o.tokenAddress || p.symbol.toUpperCase() === o.symbol.toUpperCase())) return refuse(`Already holding ${o.symbol}`);
    if (!(o.entryPriceUsd > 0)) return refuse(`No price for ${o.symbol}`);
    // Fail closed: an autonomous agent does not buy a move it could not confirm on the candles.
    if (this.deps.candles) {
      let verdict;
      try { verdict = ohlcvVerdict(await this.deps.candles(o.tokenAddress)); }
      catch (e) { return refuse(`Could not read candles for ${o.symbol} (${(e instanceof Error ? e.message : "error").slice(0, 80)}), not buying`); }
      o.evidence = { ...o.evidence, bullets: [...o.evidence.bullets, ...verdict.notes] };
      if (!verdict.ok) return refuse(`Candles say no on ${o.symbol}: ${verdict.reasons.join("; ")}`);
    }
    // a scout probe is 30% of whatever the normal size would be
    const tier = cfg.allowScoutProbes ? o.sizeTier : undefined;
    const normal = cfg.executionMode === "CUSTOM"
      ? (cfg.buySizeType === "SOL" ? cfg.buySizeValue : Math.round(s.sol * (cfg.buySizeValue / 100) * 1e4) / 1e4)
      : Math.round(s.sol * (Math.min(20, Math.max(5, o.allocationPct)) / 100) * 1e4) / 1e4;
    const size = sizeForTier(normal, tier, activeRules(cfg.customDesk, "paper", this.deps.now())?.scoutPct ? activeRules(cfg.customDesk, "paper", this.deps.now())!.scoutPct! / 100 : undefined);
    if (size < 0.001 || size > s.sol) return refuse("Vault has no cash for this entry");
    try {
      const quote = await this.deps.buyQuote(o.tokenAddress, size);
      const impact = priceImpact(quote);
      if (impact > MAX_PRICE_IMPACT_PCT) return refuse(`${impact.toFixed(1)}% price impact on ${o.symbol}, refused`);
      const now = this.deps.now();
      s.sol = r6(s.sol - size);
      s.bought += 1;
      this.deps.stats?.buy({ sol: size, mint: o.tokenAddress, scout: tier === "SCOUT" });
      s.positions = [...s.positions, {
        id: `${o.tokenAddress}:${now}`, mode: "paper", tokenAddress: o.tokenAddress, symbol: o.symbol, openedBy: "bell", tokenAtomic: String(quote.outAmount),
        totalSolInvested: size, avgEntryPriceUsd: o.entryPriceUsd, lastEntryPriceUsd: o.entryPriceUsd, lastPriceUsd: o.entryPriceUsd, highestPriceUsd: o.entryPriceUsd,
        rebuyCount: 0, dcaExhausted: false, breakEvenLocked: false, openedAt: now,
        entryPriceUsd: o.entryPriceUsd, ...(o.fdvUsd ? { entryFdvUsd: o.fdvUsd } : {}), ...(o.leadAgent ? { leadAgent: o.leadAgent } : {}),
        ...(tier ? { sizeTier: tier } : {}), ...(o.newsHeadline ? { newsHeadline: o.newsHeadline.slice(0, 160) } : {}),
      }];
      this.log({ kind: "buy", symbol: o.symbol, tokenAddress: o.tokenAddress, sol: size, text: `${tier === "SCOUT" ? "Scout probe (30% size): bought" : "Bought"} ${o.symbol} with ${size} SOL at a real Jupiter quote (${impact.toFixed(2)}% impact) · TP ${fmtX(cfg.takeProfitPct)} / SL -${stopLossFor({ sizeTier: tier } as Position, cfg)}%`, evidence: o.evidence });
    } catch (e) {
      refuse(`Quote failed for ${o.symbol}: ${(e instanceof Error ? e.message : "error").slice(0, 120)}`);
    }
  }

  private async rebuy(p: Position, dropPct: number): Promise<void> {
    const s = this.state, cfg = this.setup;
    const exhaust = () => { s.positions = s.positions.map((x) => (x.id === p.id ? { ...x, dcaExhausted: true } : x)); };
    const size = cfg.dcaRebuySizeType === "SOL" ? cfg.dcaRebuySizeValue : Math.round(s.sol * (cfg.dcaRebuySizeValue / 100) * 1e4) / 1e4;
    if (size < 0.001 || size > s.sol) return exhaust();
    try {
      const quote = await this.deps.buyQuote(p.tokenAddress, size);
      if (priceImpact(quote) > MAX_PRICE_IMPACT_PCT) return exhaust();
      const got = BigInt(quote.outAmount), px = p.lastPriceUsd;
      const oldT = Number(p.tokenAtomic), newT = Number(got), total = oldT + newT;
      const avg = total > 0 ? (p.avgEntryPriceUsd * oldT + px * newT) / total : px;
      s.sol = r6(s.sol - size);
      s.positions = s.positions.map((x) => (x.id === p.id ? {
        ...p, tokenAtomic: (BigInt(p.tokenAtomic) + got).toString(), totalSolInvested: r6(p.totalSolInvested + size), avgEntryPriceUsd: avg,
        lastEntryPriceUsd: px, highestPriceUsd: px, breakEvenLocked: false, rebuyCount: p.rebuyCount + 1,
      } : x));
      this.deps.stats?.rebuy(size);
      this.log({ kind: "rebuy", symbol: p.symbol, tokenAddress: p.tokenAddress, sol: size, text: `Dip rebuy ${p.rebuyCount + 1}/${cfg.maxRebuysPerToken} on ${p.symbol} at -${dropPct.toFixed(0)}%` });
    } catch { exhaust(); }
  }

  /** Moonbag: sell part of a winner, bank the SOL, and let the rest ride on the tighter trail. A failed quote leaves the position as it was. */
  private async partialSell(p: Position): Promise<void> {
    const s = this.state, cfg = this.setup;
    try {
      const total = BigInt(p.tokenAtomic);
      const sellAtomic = (total * BigInt(cfg.partialSellPct)) / BigInt(100);
      if (sellAtomic <= BigInt(0) || sellAtomic >= total) return;
      const quote = await this.deps.sellQuote(p.tokenAddress, sellAtomic.toString(), SELL_ALL_SLIPPAGE_BPS);
      const received = Number(quote.outAmount) / LAMPORTS_PER_SOL;
      const share = cfg.partialSellPct / 100;
      const cost = r6(p.totalSolInvested * share);
      s.sol = r6(s.sol + received);
      s.positions = s.positions.map((x) => (x.id === p.id ? {
        ...p, tokenAtomic: (total - sellAtomic).toString(), totalSolInvested: r6(p.totalSolInvested - cost), partialTaken: true,
        bankedSol: r6((p.bankedSol ?? 0) + received), bankedCostSol: r6((p.bankedCostSol ?? 0) + cost), highestPriceUsd: Math.max(p.highestPriceUsd, p.lastPriceUsd), breakEvenLocked: true,
      } : x));
      this.deps.stats?.partial(received);
      this.log({ kind: "sell", symbol: p.symbol, tokenAddress: p.tokenAddress, sol: received, pnlPct: cost > 0 ? (received / cost - 1) * 100 : 0, text: `Moonbag: sold ${cfg.partialSellPct}% of ${p.symbol} at +${pnlPct(p).toFixed(0)}% for ${received.toFixed(4)} SOL. The rest rides with a -${cfg.moonbagTrailPct}% trail.` });
    } catch (e) {
      this.lastError = `${p.symbol}: ${(e instanceof Error ? e.message : "partial sale failed").slice(0, 120)}`;
    }
  }

  private async sell(p: Position, reason: CloseReason): Promise<void> {
    const s = this.state;
    try {
      const quote = await this.deps.sellQuote(p.tokenAddress, p.tokenAtomic, SELL_ALL_SLIPPAGE_BPS);
      const received = Number(quote.outAmount) / LAMPORTS_PER_SOL;
      // a moonbag position has already banked part of its SOL: the trade's result is everything received over everything put in
      const spent = costBasisSol(p), total = received + (p.bankedSol ?? 0);
      const closed: ClosedTrade = {
        id: p.id, mode: "paper", symbol: p.symbol, tokenAddress: p.tokenAddress, solSpent: spent, solReceived: total,
        pnlSol: total - spent, pnlPct: spent > 0 ? (total / spent - 1) * 100 : 0, reason, rebuys: p.rebuyCount, closedAt: this.deps.now(),
        openedAt: p.openedAt, entryPriceUsd: p.entryPriceUsd ?? p.avgEntryPriceUsd, exitPriceUsd: p.lastPriceUsd, entryFdvUsd: p.entryFdvUsd, leadAgent: p.leadAgent,
        ...(p.sizeTier ? { sizeTier: p.sizeTier } : {}), ...(p.newsHeadline ? { newsHeadline: p.newsHeadline } : {}),
      };
      s.sol = r6(s.sol + received);
      this.deps.stats?.close(closed, received);
      s.positions = s.positions.filter((x) => x.id !== p.id);
      s.closed = [closed, ...s.closed].slice(0, CLOSED_CAP);
      const now = this.deps.now();
      // a stopped-out token stays blocked for hours, not the usual cooldown: the same name was bought and stopped out repeatedly
      const at = reason === "SL" ? now + Math.max(0, SL_COOLDOWN_MS - this.setup.tokenCooldownMinutes * 60_000) : now;
      s.cooldowns = { ...this.activeCooldowns(), [p.tokenAddress]: at, [symKey(p.symbol)]: at };
      this.log({ kind: "sell", symbol: p.symbol, tokenAddress: p.tokenAddress, sol: received, pnlPct: closed.pnlPct, reason, text: `Sold ${p.symbol} (${reason}) for ${received.toFixed(4)} SOL${p.bankedSol ? ` (+${p.bankedSol.toFixed(4)} banked earlier)` : ""}, ${closed.pnlPct >= 0 ? "+" : ""}${closed.pnlPct.toFixed(1)}% overall` });
    } catch (e) {
      // no route usually means the liquidity is gone: keep the position and try again next tick
      this.lastError = `${p.symbol}: ${(e instanceof Error ? e.message : "sell failed").slice(0, 120)}`;
    }
  }

  // ---- the two loops -----------------------------------------------------

  /** Mark open positions to market, then run exits and dip rebuys. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const s = this.state;
      if (s.positions.length) {
        const eff = this.effective();
        const prices = await this.deps.prices([...new Set(s.positions.map((p) => p.tokenAddress))]);
        s.positions = s.positions.map((p) => {
          const px = prices[p.tokenAddress];
          if (!(px && px > 0)) return p;
          const chk = acceptPrice(p.lastPriceUsd, px, this.pendingPx.get(p.tokenAddress));
          if (chk.pending) this.pendingPx.set(p.tokenAddress, chk.pending); else this.pendingPx.delete(p.tokenAddress);
          if (!chk.accept) { prices[p.tokenAddress] = 0; return p; }
          const next = { ...p, lastPriceUsd: px, highestPriceUsd: Math.max(p.highestPriceUsd, px) };
          return { ...next, breakEvenLocked: next.breakEvenLocked || pnlPct(next) >= eff.breakEvenTriggerPct };
        });
        for (const p of [...s.positions]) {
          if (!((prices[p.tokenAddress] ?? 0) > 0)) continue;
          const exit = exitFor(p, eff, !s.paused);
          if (exit) { await this.sell(p, exit); continue; }
          if (partialDue(p, eff)) { await this.partialSell(p); continue; }
          if (!dcaPending(p, this.setup, !s.paused) || p.breakEvenLocked) continue;
          // measured from the average entry, the same basis as the stop loss; the trigger is at most half the stop loss
          const drop = -pnlPct(p);
          if (drop >= this.setup.dcaTriggerDropPct && drop < stopLossFor(p, this.setup)) await this.rebuy(p, drop);
        }
      }
      if (s.sessionEndsAt && this.deps.now() >= s.sessionEndsAt) { s.sessionEndsAt = undefined; s.paused = true; this.log({ kind: "refused", symbol: "", tokenAddress: "", text: "Session timer finished: auto-trade is off, open positions are still managed" }); }
      this.sample();
      this.lastTickAt = this.deps.now();
      this.lastError = null;
      this.save();
    } catch (e) {
      this.lastError = `price check: ${(e instanceof Error ? e.message : "failed").slice(0, 120)}`;
    } finally { this.busy = false; }
  }

  /** Ask the brain for a call on live data and act on it. */
  async scan(): Promise<void> {
    if (this.busy || this.state.paused) return;
    this.busy = true;
    try {
      const pulse = await this.deps.pulse(this.context());
      this.lastPulse = pulse;
      this.lastScanAt = this.deps.now();
      const s = this.state;
      if (pulse.id !== s.lastPulseId) {
        s.lastPulseId = pulse.id;
        // each pulse id is unique, but the same market snapshot can back many: count a snapshot's screening once
        const snap = `${pulse.mode}:${pulse.capturedAt}`;
        if (pulse.stats && snap !== this.lastSnap) { s.checked += pulse.stats.checked; s.rejected += pulse.stats.rejected; }
        this.lastSnap = snap;
        this.deps.stats?.scan(pulse);
        const evidence = (bullets: string[]): Evidence => ({ pulseId: pulse.id, source: pulse.source, capturedAt: pulse.capturedAt, endpoints: ENDPOINTS, bullets });
        const lead = pulse.events[0];
        // a WATCH or a rug block that repeats every scan is noise: log it once per token per quarter hour
        const seen = lead && lead.decision !== "EXECUTE_BUY" && s.ledger.some((l) => l.kind === "call" && l.tokenAddress === lead.tokenAddress && l.text.startsWith(lead.decision) && this.deps.now() - l.at < 15 * 60_000);
        if (lead && !seen) this.log({ kind: "call", symbol: lead.tokenSymbol, tokenAddress: lead.tokenAddress, text: `${lead.decision}: ${lead.headline}`, evidence: evidence(lead.reasoningBullets) });
        const d = pulse.directive;
        // Only real, fresh data may open a position: a cached or captured snapshot can inform the floor but never trades.
        if (d && (d.sizeTier === "SCOUT" || d.confidence >= AUTO_TRADE_MIN_CONFIDENCE) && (pulse.source === "live" || pulse.source === "cache")) {
          const ev = pulse.events.find((e) => e.id === d.eventId);
          await this.buy({ tokenAddress: d.tokenAddress, symbol: d.tokenSymbol, allocationPct: d.allocationPct, entryPriceUsd: d.entryPriceUsd, fdvUsd: d.fdvUsd, leadAgent: d.leadAgent, sizeTier: d.sizeTier, newsHeadline: d.news?.headline, evidence: evidence(ev?.reasoningBullets ?? []) });
        }
      }
      this.lastError = null;
      this.sample();
      this.save();
    } catch (e) {
      this.lastError = `scan: ${(e instanceof Error ? e.message : "failed").slice(0, 120)}`;
    } finally { this.busy = false; }
  }

  private lastSnap = "";

  start(): void {
    if (this.timers.length) return;
    const guard = (f: () => Promise<void>) => () => void f().catch(() => {});
    this.timers = [setInterval(guard(() => this.scan()), this.scanMs), setInterval(guard(() => this.tick()), this.tickMs)];
    for (const t of this.timers) t.unref();
    setTimeout(guard(() => this.scan()), 2_000).unref();
  }

  stop(): void { this.timers.forEach(clearInterval); this.timers = []; }

  /** Closed trades from before openedAt was recorded: the hold started at the latest buy of that token before the close. */
  private withOpenedAt(): ClosedTrade[] {
    const L = this.state.ledger;
    return this.state.closed.map((c) => {
      if (c.openedAt) return c;
      const buy = L.filter((l) => l.kind === "buy" && l.tokenAddress === c.tokenAddress && l.at <= c.closedAt).sort((a, b) => b.at - a.at)[0];
      return buy ? { ...c, openedAt: buy.at } : c;
    });
  }

  snapshot(): HouseSnapshot {
    return {
      state: { ...this.state, closed: this.withOpenedAt() }, setup: this.setup, running: this.timers.length > 0, equitySol: this.equitySol(), lastPulse: this.lastPulse,
      lastScanAt: this.lastScanAt, lastTickAt: this.lastTickAt, lastError: this.lastError, scanMs: this.scanMs, tickMs: this.tickMs, realizedSol: this.realizedSol(),
    };
  }
}
