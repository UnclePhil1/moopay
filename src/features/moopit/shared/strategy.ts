/**
 * Strategy rules shared by the browser sandbox and the server's house agent: setup, position types and the exit decision.
 * Pure: no storage, no network, no clock, so both sides decide the same way and tests can pin it.
 */
import type { AgentId, SizeTier } from "./personas.js";
import { sanitizeDesk, type CustomAgentDesk } from "./customDesk.js";

export const PAPER_START_SOL = 10;
/** Scout probe: Ironclad lets a mixed-signal pump in at 30% of the normal buy size, with a tighter stop loss and no rebuys. */
export const SCOUT_SIZE_FRACTION = 0.3;
export const SCOUT_STOP_LOSS_PCT = 12;
/** Size of an entry: the normal size, or the scout share of it. */
export const sizeForTier = (normal: number, tier: SizeTier | undefined, scoutFraction = SCOUT_SIZE_FRACTION): number =>
  tier === "SCOUT" ? Math.round(normal * scoutFraction * 1e4) / 1e4 : normal;
/** Where the stop moves once break-even locks: exit at +2% instead of riding to the stop loss. */
export const BE_LOCK_PCT = 3;

export interface PitSetupConfig {
  /** The trader's own playbook from the moopay chat (Custom Agent Desk). Absent = the built-in desk. */
  customDesk?: CustomAgentDesk;
  // 1. Entry & sizing
  /** AGENT_AUTO: the brain sizes each entry (5-20%). CUSTOM: buySize below. */
  executionMode: "AGENT_AUTO" | "CUSTOM";
  buySizeType: "PERCENT" | "SOL";
  buySizeValue: number;
  maxConcurrentPositions: number;
  // 2. Exits & break-even trailing stop
  takeProfitPct: number;
  /** Stored positive (18 = -18%), measured from the average entry, applied after all DCA rebuys. */
  stopLossPct: number;
  breakEvenTriggerPct: number;
  trailingStopDropPct: number;
  // 3. DCA dip rebuys
  dcaEnabled: boolean;
  dcaTriggerDropPct: number;
  dcaRebuySizeType: "PERCENT" | "SOL";
  dcaRebuySizeValue: number;
  maxRebuysPerToken: number;
  // 4. Session timer & re-entry cooldown
  /** 0 = unlimited. */
  sessionDurationMinutes: number;
  tokenCooldownMinutes: number;
  // 5. Whale shadow-mirror
  /** Up to 3 Solana wallets to mirror. A whale's buy still has to pass Ironclad's guardrails. */
  trackedWhales: TrackedWhale[];
  /** On by default once a wallet is tracked. */
  whaleMirrorEnabled: boolean;
  // 5b. Moonbag: bank part at a first target, let the rest ride on a tight trail
  moonbagEnabled: boolean;
  /** First target, in % over the average entry. */
  partialTpPct: number;
  /** Share of the position sold at that target. */
  partialSellPct: number;
  /** Trailing drop for what is left after the partial sale. */
  moonbagTrailPct: number;
  // 6. Ironclad scout probes
  /** Let Ironclad take a 30% scout entry on a risky-but-not-rug pump instead of skipping it. */
  allowScoutProbes: boolean;
}

export interface TrackedWhale {
  /** Base58 Solana public key. */
  address: string;
  /** Optional alias, up to 16 characters. */
  label: string;
}

export const MAX_TRACKED_WHALES = 3;
export const MAX_WHALE_LABEL = 16;
const BASE58_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isWalletAddress = (s: unknown): s is string => typeof s === "string" && BASE58_ADDR.test(s);

/** Valid, de-duplicated, capped at 3; labels trimmed to 16 characters with control characters removed. */
export function sanitizeWhales(v: unknown): TrackedWhale[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: TrackedWhale[] = [];
  for (const w of v) {
    const address = typeof w?.address === "string" ? w.address.trim() : "";
    if (!isWalletAddress(address) || seen.has(address)) continue;
    seen.add(address);
    // eslint-disable-next-line no-control-regex
    const label = (typeof w?.label === "string" ? w.label : "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, MAX_WHALE_LABEL);
    out.push({ address, label });
    if (out.length === MAX_TRACKED_WHALES) break;
  }
  return out;
}

export const DEFAULT_SETUP: PitSetupConfig = {
  executionMode: "AGENT_AUTO",
  buySizeType: "PERCENT",
  buySizeValue: 5,
  maxConcurrentPositions: 3,
  takeProfitPct: 100, // 2x
  stopLossPct: 22,
  breakEvenTriggerPct: 8, // arm the +3% floor early: a trade that reaches +8% can no longer finish red
  trailingStopDropPct: 12,
  // off by default: in the first day of paper trading every stop-loss exit had averaged down three times, and the trades
  // that never averaged down made money. Averaging into a falling memecoin adds to the loser.
  dcaEnabled: false,
  dcaTriggerDropPct: 11, // half of the 22% stop loss
  dcaRebuySizeType: "PERCENT",
  dcaRebuySizeValue: 3,
  maxRebuysPerToken: 3,
  sessionDurationMinutes: 0,
  tokenCooldownMinutes: 30,
  trackedWhales: [],
  whaleMirrorEnabled: true,
  moonbagEnabled: true,
  partialTpPct: 25, // bank half at +25% so the winners that fade still close green
  partialSellPct: 50,
  moonbagTrailPct: 10,
  allowScoutProbes: true,
};

const clampNum = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Memecoin talk: 2x is +100%, 10x is +900%. Stored as a percent, shown and typed as a multiple. */
export const xToPct = (x: number): number => Math.round((x - 1) * 10_000) / 100;
export const pctToX = (pct: number): number => Math.round((1 + pct / 100) * 100) / 100;
export const fmtX = (pct: number): string => `${Number.isInteger(pctToX(pct)) ? pctToX(pct) : pctToX(pct).toFixed(1).replace(/\.0$/, "")}x`;

export function sanitizeSetup(c: Partial<PitSetupConfig>): PitSetupConfig {
  const D = DEFAULT_SETUP;
  const buySizeType = c.buySizeType === "SOL" ? "SOL" : "PERCENT";
  const dcaRebuySizeType = c.dcaRebuySizeType === "SOL" ? "SOL" : "PERCENT";
  const size = (type: "PERCENT" | "SOL", v: unknown, fb: number) =>
    type === "SOL" ? Math.round(clampNum(v, 0.001, 1_000, fb) * 1e4) / 1e4 : r2(clampNum(v, 0.1, 100, fb));
  return {
    executionMode: c.executionMode === "CUSTOM" ? "CUSTOM" : "AGENT_AUTO",
    buySizeType,
    buySizeValue: size(buySizeType, c.buySizeValue, buySizeType === "SOL" ? 0.25 : D.buySizeValue),
    maxConcurrentPositions: Math.round(clampNum(c.maxConcurrentPositions, 1, 20, D.maxConcurrentPositions)),
    takeProfitPct: r2(clampNum(Math.abs(Number(c.takeProfitPct)), 10, 100_000, D.takeProfitPct)),
    stopLossPct: r2(clampNum(Math.abs(Number(c.stopLossPct)), 1, 90, D.stopLossPct)),
    breakEvenTriggerPct: r2(clampNum(c.breakEvenTriggerPct, BE_LOCK_PCT + 1, 500, D.breakEvenTriggerPct)),
    trailingStopDropPct: r2(clampNum(c.trailingStopDropPct, 1, 90, D.trailingStopDropPct)),
    dcaEnabled: c.dcaEnabled ?? D.dcaEnabled,
    // a rebuy may only happen on the way to the stop loss: never deeper than half of it
    dcaTriggerDropPct: r2(Math.min(clampNum(c.dcaTriggerDropPct, 0.5, 90, D.dcaTriggerDropPct), r2(clampNum(Math.abs(Number(c.stopLossPct)), 1, 90, D.stopLossPct) / 2))),
    dcaRebuySizeType,
    dcaRebuySizeValue: size(dcaRebuySizeType, c.dcaRebuySizeValue, dcaRebuySizeType === "SOL" ? 0.1 : D.dcaRebuySizeValue),
    maxRebuysPerToken: Math.round(clampNum(c.maxRebuysPerToken, 1, 3, D.maxRebuysPerToken)),
    sessionDurationMinutes: Math.round(clampNum(c.sessionDurationMinutes, 0, 24 * 60, D.sessionDurationMinutes)),
    tokenCooldownMinutes: Math.round(clampNum(c.tokenCooldownMinutes, 0, 24 * 60, D.tokenCooldownMinutes)),
    trackedWhales: sanitizeWhales(c.trackedWhales),
    whaleMirrorEnabled: c.whaleMirrorEnabled ?? D.whaleMirrorEnabled,
    moonbagEnabled: c.moonbagEnabled ?? D.moonbagEnabled,
    partialTpPct: r2(clampNum(c.partialTpPct, 5, 500, D.partialTpPct)),
    partialSellPct: Math.round(clampNum(c.partialSellPct, 10, 90, D.partialSellPct)),
    moonbagTrailPct: r2(clampNum(c.moonbagTrailPct, 1, 50, D.moonbagTrailPct)),
    allowScoutProbes: c.allowScoutProbes ?? D.allowScoutProbes,
    ...desk(c.customDesk),
  };
}

const desk = (v: unknown): { customDesk?: CustomAgentDesk } => {
  const at = (v as { activatedAt?: unknown } | undefined)?.activatedAt;
  const d = sanitizeDesk(v, typeof at === "number" && Number.isFinite(at) ? ({ activatedAt: at } as CustomAgentDesk) : undefined);
  return d ? { customDesk: d } : {};
};

export type VaultMode = "paper" | "live";
export type CloseReason = "TP" | "TRAIL" | "BE" | "SL" | "MANUAL" | "SELL_ALL";
export const CLOSE_LABEL: Record<CloseReason, string> = {
  TP: "TP",
  TRAIL: "TRAIL TP",
  BE: `BE +${BE_LOCK_PCT.toFixed(1)}%`,
  SL: "SL",
  MANUAL: "MANUAL",
  SELL_ALL: "SELL ALL",
};

export interface Position {
  id: string;
  mode: VaultMode;
  /** Mint. */
  tokenAddress: string;
  symbol: string;
  openedBy: AgentId | "manual";
  /** Raw token units held (string: may exceed 2^53). */
  tokenAtomic: string;
  totalSolInvested: number;
  /** Token-weighted average entry across the first buy and every dip rebuy. */
  avgEntryPriceUsd: number;
  /** Price of the most recent fill: the DCA trigger measures from here. */
  lastEntryPriceUsd: number;
  lastPriceUsd: number;
  /** Peak mark since the last fill: drives break-even and the trailing stop. */
  highestPriceUsd: number;
  rebuyCount: number;
  /** A rebuy could not fill (no funds / cap / route): stop waiting for it, let the stop loss arm. */
  dcaExhausted: boolean;
  breakEvenLocked: boolean;
  openedAt: number;
  /** First fill's price and the pool's fully diluted value then: the share card reads market cap from these. */
  entryPriceUsd?: number;
  entryFdvUsd?: number;
  /** The trader whose call opened it (the Bell executes). */
  leadAgent?: AgentId;
  /** The moonbag sale happened: part is banked, the rest rides on the tighter trail. */
  partialTaken?: boolean;
  /** SOL already received from the partial sale, and the cost basis that went with it. */
  bankedSol?: number;
  bankedCostSol?: number;
  /** SCOUT = a 30% probe: tighter stop loss, never rebought. Absent = a full entry. */
  sizeTier?: SizeTier;
  /** The headline that triggered a news-driven entry. */
  newsHeadline?: string;
  txSig?: string;
}
/** Name used in the strategy spec. */
export type OpenPosition = Position;

export interface ClosedTrade {
  id: string;
  mode: VaultMode;
  symbol: string;
  tokenAddress: string;
  solSpent: number;
  solReceived: number;
  pnlSol: number;
  pnlPct: number;
  reason: CloseReason;
  rebuys: number;
  closedAt: number;
  txSig?: string;
  // for the share card (absent on older trades)
  openedAt?: number;
  entryPriceUsd?: number;
  exitPriceUsd?: number;
  entryFdvUsd?: number;
  leadAgent?: AgentId;
  sizeTier?: SizeTier;
  newsHeadline?: string;
}

export interface RebuyFill {
  symbol: string;
  tokenAddress: string;
  rebuyCount: number;
  maxRebuys: number;
  dropPct: number;
  solAdded: number;
  avgEntryPriceUsd: number;
}


/** PnL against the weighted average entry. */
export const pnlPct = (p: Position) => (p.avgEntryPriceUsd > 0 ? (p.lastPriceUsd / p.avgEntryPriceUsd - 1) * 100 : 0);
/** Best PnL the position reached since its last fill. */
export const peakPnlPct = (p: Position) => (p.avgEntryPriceUsd > 0 ? (p.highestPriceUsd / p.avgEntryPriceUsd - 1) * 100 : 0);
export const trailActive = (p: Position, cfg: PitSetupConfig) => peakPnlPct(p) >= cfg.breakEvenTriggerPct;

/** A scout probe stops out sooner than a full entry. */
export const stopLossFor = (p: Position, cfg: PitSetupConfig): number => (p.sizeTier === "SCOUT" ? Math.min(cfg.stopLossPct, SCOUT_STOP_LOSS_PCT) : cfg.stopLossPct);

/** Whether this position can still rebuy (display only: the stop loss never waits for it). `trading` is false while the agent is not allowed to buy. Scouts are never averaged into. */
export const dcaPending = (p: Position, cfg: PitSetupConfig, trading: boolean) =>
  cfg.dcaEnabled && p.sizeTier !== "SCOUT" && !p.partialTaken && !p.dcaExhausted && p.rebuyCount < cfg.maxRebuysPerToken && trading;


/**
 * Price-tick sanity. A tick more than 50% below the last accepted price is held back until the next tick agrees with it
 * (within 25%); one bad print from the price feed must not trigger a rebuy or a stop. Pure.
 */
export function acceptPrice(prev: number, px: number, pending: number | undefined): { accept: boolean; pending: number | undefined } {
  if (!(px > 0) || !Number.isFinite(px)) return { accept: false, pending };
  if (!(prev > 0) || px >= prev * 0.5) return { accept: true, pending: undefined };
  if (pending && Math.abs(px - pending) / pending <= 0.25) return { accept: true, pending: undefined };
  return { accept: false, pending: px };
}

/** Moonbag: the position just reached its first target and has not been trimmed yet. A full take-profit target at or below it wins instead. */
export const partialDue = (p: Position, cfg: PitSetupConfig): boolean => {
  const pnl = pnlPct(p);
  return cfg.moonbagEnabled && !p.partialTaken && pnl >= cfg.partialTpPct && pnl < cfg.takeProfitPct;
};

/** Total SOL put in over a position's life, including the part already sold at the moonbag target. */
export const costBasisSol = (p: Position): number => p.totalSolInvested + (p.bankedCostSol ?? 0);

/** Exit decision for one marked position, or null to hold. */
export function exitFor(p: Position, cfg: PitSetupConfig, trading: boolean): CloseReason | null {
  const pnl = pnlPct(p);
  if (pnl >= cfg.takeProfitPct) return "TP";
  if (p.breakEvenLocked || peakPnlPct(p) >= cfg.breakEvenTriggerPct) {
    if (pnl <= BE_LOCK_PCT) return "BE";
    const trail = p.partialTaken ? cfg.moonbagTrailPct : cfg.trailingStopDropPct;
    if (p.lastPriceUsd <= p.highestPriceUsd * (1 - trail / 100)) return "TRAIL";
  }
  // the stop loss always closes the trade: rebuys happen before it (at most half way down), never after it
  if (pnl <= -stopLossFor(p, cfg)) return "SL";
  return null;
}
