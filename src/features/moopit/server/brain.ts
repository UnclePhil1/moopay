/**
 * MOOPIT brain: CoinGecko snapshot -> FloorPulse (1-3 FloorEvents + execution directive).
 *
 * Stage 1  Quantitative pre-filter (hard guardrails, never overridden):
 *          tradable = liquidity >= $15K AND 24h volume >= $25K
 *          HIGH_RUG_RISK = top10 > 45% OR (5m sells > 3x buys during a positive move)
 *                          OR crash/liquidity-pulled/authority/honeypot flags
 * Stage 2  Reasoning: the deterministic rules engine (no model, no API key).
 * Stage 3  Adversarial review: Ironclad vetoes any buy on a risky or untradable
 *          pool and haircuts confidence on soft flags, so nothing
 *          routes capital around the guardrails.
 * Stage 4  Entry gate : no exhaustion candles, real net buyer
 *          pressure, deep enough liquidity, spread-out holders, and no new
 *          entries past the vault's concurrent-position limit. Tokens the
 *          vault holds or closed recently never reach stages 2-4 at all.
 */
import type { DeskRules } from "../shared/customDesk.js";
import {
  AGENT_CONFIG,
  AGENT_IDS,
  AUTO_TRADE_MIN_CONFIDENCE,
  STOP_LOSS_PCT,
  TAKE_PROFIT_PCT,
  type AgentId,
  type AvatarState,
  type Decision,
  type EngineName,
  type FloorEvent,
  type NewsPill,
  type NewsRef,
  type SizeTier,
} from "../shared/personas.js";
import type { CategorySignal, MarketSnapshot, PitMode, PoolSignal, SnapshotSource } from "./coingecko.js";
import { SCOUT_STOP_LOSS_PCT, type TrackedWhale } from "../shared/strategy.js";
import type { WhaleBuy } from "./flow.js";
import { NEWS_NET_BUYER_RATIO, copycatVetoes, matchCatalyst, newsPills, type CatalystSnapshot, type NewsMatch } from "./newsRadar.js";

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------

export interface TapeItem {
  symbol: string;
  tokenAddress: string;
  priceUsd: number;
  m5: number;
}

export interface ExecutionDirective {
  eventId: string;
  tokenAddress: string;
  tokenSymbol: string;
  allocationPct: number;
  entryPriceUsd: number;
  confidence: number;
  /** Agent-chosen exits (AGENT_AUTO strategy): +TP%, -SL%. */
  takeProfitPct: number;
  stopLossPct: number;
  /** Fully diluted value of the pool at the call, for the share card. */
  fdvUsd?: number;
  /** Who made the call the Bell executes. */
  leadAgent?: AgentId;
  /** SCOUT = 30% of the normal size (the executor scales allocationPct). */
  sizeTier?: SizeTier;
  /** The headline behind a news-driven call. */
  news?: NewsRef;
}

export interface FloorPulse {
  id: string;
  mode: PitMode;
  source: SnapshotSource;
  engine: EngineName;
  capturedAt: string;
  latencyMs: number;
  events: FloorEvent[];
  tape: TapeItem[];
  /** Set when the lead call qualifies for auto-execution: EXECUTE_BUY at confidence >= 78, or an Ironclad scout probe. */
  directive: ExecutionDirective | null;
  /** Funnel for this evaluation batch: pools scanned and pools rejected (pre-filter or rug veto). */
  stats: { checked: number; rejected: number };
  /** The freshest headlines Macro is reading (NEWS RADAR pill). */
  news?: NewsPill[];
}

/** Per-request vault context: what the brain must not propose. */
export interface BrainContext {
  /** Mints held or inside their post-close cooldown. */
  excludeMints: string[];
  /** Same, by symbol (upper case): a relaunch on a new mint is still blocked. */
  excludeSymbols: string[];
  openCount: number;
  maxConcurrent: number;
  /** The agent's tracked wallets (SETUP > Whale Shadow-Mirror). Empty or absent = no mirroring. */
  whales?: TrackedWhale[];
  /** False when the user switched mirroring off. */
  whaleMirror?: boolean;
  /** Recent net buys of the tracked wallets (wallet trades endpoint), fetched by the caller. */
  whaleBuys?: WhaleBuy[];
  /** Pools for whale buys whose token is outside the snapshot, already enriched. */
  whalePools?: PoolSignal[];
  /** News and trending terms Macro reads. Absent = the snapshot's own (replay) catalysts, or none. */
  catalysts?: CatalystSnapshot;
  /** Ironclad may take a 30% scout probe on a risky pump (SETUP). Default on. */
  allowScout?: boolean;
  /** The trader's Custom Agent Desk rules, present only while the desk is running (see checkCustomDeskExpiry). They only tighten the floor. */
  desk?: DeskRules;
}

export const EMPTY_CONTEXT: BrainContext = { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: Infinity };

export const MIN_LIQUIDITY_USD = 15_000;
/** Tier 1: above this share held by the top 10 wallets the pool is a rug. */
export const RUG_TOP10_PCT = 48;
/** Tier 3 (full size) needs top 10 under this and liquidity at or over FULL_MIN_LIQUIDITY_USD. */
export const FULL_MAX_TOP10_PCT = 35;
export const FULL_MIN_LIQUIDITY_USD = 25_000;
export const FULL_MIN_CONFIDENCE = 78;
/** Tier 2 floor: below this confidence there is no probe either. */
export const SCOUT_MIN_CONFIDENCE = 62;
/** A pool younger than this is a caution flag: it can be probed but not sized up. */
export const YOUNG_POOL_MINUTES = 30;
export const NEWS_BOOST = 20;
export const NEWS_TAG = "NEWS_CATALYST";
export const MIN_VOLUME_24H_USD = 25_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export const fmtUsd = (v: number) =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : `$${v.toFixed(0)}`;
const pct = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v)}%`;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const clampWords = (s: string, max = 14) => s.trim().split(/\s+/).slice(0, max).join(" ");
const allocationFor = (confidence: number) => clamp(Math.round((confidence - 60) / 2), 5, 20);

/**
 * Adaptive exits (AGENT_AUTO). Wilder tokens get wider stops and higher
 * targets; more conviction stretches the target. Calm tokens collapse to the
 * playbook default of +40% / -15%.
 *   vol  = max(|h1|, 3*|m5|) in %          (how far it is already swinging)
 *   TP   = clamp(40 + 0.25*(vol-40) + (conf-80), 25, 120)
 *   SL   = -clamp(15 + 0.06*(vol-40), 10, 25)
 */
export function exitsFor(pool: PoolSignal, confidence: number) {
  const vol = Math.max(Math.abs(pool.priceChange.h1), Math.abs(pool.priceChange.m5) * 3);
  const takeProfitPct = Math.round(clamp(TAKE_PROFIT_PCT + 0.25 * (vol - 40) + (confidence - 80), 25, 120));
  const stopLossPct = -Math.round(clamp(-STOP_LOSS_PCT + 0.06 * (vol - 40), 10, 25));
  return { takeProfitPct, stopLossPct };
}

// ---------------------------------------------------------------------------
// Wallet conviction: smart money confluence and wash-trade veto
// ---------------------------------------------------------------------------

export const SMART_MONEY_TAG = "SMART_MONEY_BACKED";
export const SMART_MONEY_MIN_WALLETS = 2;
export const SMART_MONEY_BOOST = 20;

export interface FlowScore {
  smartMoneyCount: number;
  /** +20 confidence when two or more profitable, accumulating wallets are buying. */
  boost: number;
  tags: string[];
  isWashTraded: boolean;
  washPct: number;
  washWallets: number;
}

/** Deterministic wallet-conviction read of one pool. Runs before any trade is authorised. */
export function scoreSmartMoneyFlow(p: PoolSignal): FlowScore {
  const f = p.flow;
  const smartMoneyCount = f?.smartMoneyCount ?? 0;
  const backed = smartMoneyCount >= SMART_MONEY_MIN_WALLETS && !f?.isWashTraded;
  return {
    smartMoneyCount,
    boost: backed ? SMART_MONEY_BOOST : 0,
    tags: backed ? [SMART_MONEY_TAG] : [],
    isWashTraded: !!f?.isWashTraded,
    washPct: f?.washPct ?? 0,
    washWallets: f?.washWallets ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Stage 1: pre-filter
// ---------------------------------------------------------------------------

export interface Candidate {
  pool: PoolSignal;
  tradable: boolean;
  highRugRisk: boolean;
  rugReasons: string[];
  /** Soft flags: not a veto, but Ironclad haircuts confidence. */
  cautions: string[];
}

/** 5m price move that counts as a "positive spike" for the sell-pressure rug flag. */
const PUMP_SPIKE_M5_PCT = 5;
/** Pools this deep are treated as established for authority checks. */
const ESTABLISHED_LIQUIDITY_USD = 1_000_000;

export function preFilter(pools: PoolSignal[]): Candidate[] {
  const out: Candidate[] = [];
  for (const p of pools) {
    const tradable = p.liquidityUsd >= MIN_LIQUIDITY_USD && p.volumeUsd.h24 >= MIN_VOLUME_24H_USD;
    const r = p.risk;
    const rug: string[] = [];
    // Pools this deep (bridged/wrapped assets, LSTs) have bridges and LPs as top holders by design
    const established = p.liquidityUsd >= ESTABLISHED_LIQUIDITY_USD;
    const concentrated = r?.top10HolderPct != null && r.top10HolderPct > RUG_TOP10_PCT;
    if (concentrated && !established) rug.push(`top 10 wallets hold ${Math.round(r!.top10HolderPct!)}%`);
    // "during a positive spike": a real 5m pump, not noise on a pegged asset like an LST
    if (p.txM5 && p.priceChange.m5 >= PUMP_SPIKE_M5_PCT && p.txM5.sells > p.txM5.buys * 3)
      rug.push(`${p.txM5.sells} sells vs ${p.txM5.buys} buys in 5m into a pump`);
    if (p.priceChange.h1 <= -60) rug.push(`${pct(p.priceChange.h1)} in an hour`);
    // pump.fun bonding-curve pools report $0 reserve by design; elsewhere a near-empty pool after real volume = pulled liquidity
    if (p.dex !== "pump-fun" && p.liquidityUsd < 1_000 && p.volumeUsd.h24 >= MIN_VOLUME_24H_USD)
      rug.push(`liquidity pulled to ${fmtUsd(p.liquidityUsd)} after ${fmtUsd(p.volumeUsd.h24)} volume`);
    // Program-held authorities are normal on deep, established tokens (LSTs, stables):
    // a caution there, a hard rug flag on everything else.
    const authority = [r?.mintAuthority === "yes" && "mint", r?.freezeAuthority === "yes" && "freeze"].filter(Boolean);
    if (authority.length && !established) for (const a of authority) rug.push(`${a} authority still live`);
    if (r?.isHoneypot === "yes") rug.push("honeypot flagged");
    if (p.flow?.isWashTraded) rug.push(`wash trading: ${p.flow.washPct}% of buy volume from ${p.flow.washWallets} looping wallet${p.flow.washWallets === 1 ? "" : "s"}`);

    const cautions: string[] = [];
    if (r?.top10HolderPct != null && r.top10HolderPct > 30 && r.top10HolderPct <= RUG_TOP10_PCT) cautions.push(`top 10 hold ${Math.round(r.top10HolderPct)}%`);
    if (p.topTraders && p.topTraders.netExitUsd > Math.max(20_000, p.liquidityUsd * 0.3))
      cautions.push(`top traders net sold ${fmtUsd(p.topTraders.netExitUsd)}`);
    if (r?.gtScore != null && r.gtScore < 30) cautions.push(`GT score only ${Math.round(r.gtScore)}`);
    if (!r) cautions.push("no holder data");
    if (concentrated && established) cautions.push(`top 10 hold ${Math.round(r!.top10HolderPct!)}% (established pool)`);
    if (authority.length && established) cautions.push(`${authority.join("/")} authority live (established pool)`);

    // Dead pools (untradable AND no real volume) are discarded entirely.
    // Untradable pools that still saw volume stay in so Ironclad can warn about them.
    if (!tradable && !(rug.length && p.volumeUsd.h24 >= MIN_VOLUME_24H_USD) && !(rug.length && p.volumeUsd.h1 > 0 && p.priceChange.h1 <= -60)) continue;
    out.push({ pool: p, tradable, highRugRisk: rug.length > 0, rugReasons: rug, cautions });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stage 4: entry gate (anti-top-tick)
// ---------------------------------------------------------------------------

export const ENTRY_MIN_LIQUIDITY_USD = 25_000;
export const ENTRY_MAX_TOP10_PCT = 35;
/** Long-tail only: no majors or stables, nothing past a $25M value, nothing priced like an established coin. */
export const LONG_TAIL_MAX_FDV_USD = 25_000_000;
export const LONG_TAIL_MAX_PRICE_USD = 10;
const LEGACY_SYMBOLS = new Set([
  "ZEC", "BTC", "ETH", "SOL", "XRP", "USDC", "USDT", "WBTC", "WETH", "WSOL", "HYPE", "BNB", "DOGE", "ADA", "AVAX", "LINK", "TON", "SUI", "TRX", "DOT", "LTC", "BCH",
  "XMR", "NEAR", "ATOM", "UNI", "AAVE", "JUP", "JTO", "PYTH", "RAY", "JITOSOL", "MSOL", "BSOL", "USDE", "USDS", "PYUSD", "DAI", "CBBTC", "TBTC", "STETH", "WSTETH",
]);

/** The floor trades the long tail only: no majors, no established assets, nothing priced or valued like one. Applied before anything is scored, shown or bought. */
export const isLongTail = (p: PoolSignal): boolean => !LEGACY_SYMBOLS.has(p.symbol.toUpperCase()) && !(p.fdvUsd > LONG_TAIL_MAX_FDV_USD) && !(p.priceUsd > LONG_TAIL_MAX_PRICE_USD);
/** A 5m candle window worth buying: already moving, not yet exhausted. */
export const ENTRY_MIN_M5_PCT = 8;
/** A 5m candle this big is exhaustion: we only have 5m granularity, so there is no "healthy pullback" inside it to wait for. */
const EXHAUSTION_M5_PCT = 42;
const EXHAUSTION_H1_PCT = 250;
const MIN_BUY_SELL_5M = 1.4;
/** A scout probe is allowed on a softer order-flow read. */
const SCOUT_BUY_SELL_5M = 1.25;

/** Reasons this pool is not a clean entry right now; empty = OK to buy. */
const THEME_PATTERNS: Record<string, RegExp | null> = {
  ai: /\bai|ai\b|agent|gpt|grok|llm|neural/i,
  dog: /dog|doge|shib|inu\b|pup|woof|bonk/i,
  cat: /\bcats?\b|kitty|meow|\bpop\b/i,
  gaming: /game|gaming|play/i,
  politics: /trump|maga|biden|vote|election|politi/i,
  defi: /swap|defi|lend|yield|stake/i,
  meme: null, // the whole long tail is meme territory: the theme adds no filter
};

/** Custom desk rules on top of the floor: only ever stricter, never looser. */
function deskRejections(p: PoolSignal, d: DeskRules, o: { whale?: boolean; news?: boolean }): string[] {
  const out: string[] = [];
  if (d.maxFdvUsd != null && p.fdvUsd > d.maxFdvUsd) out.push(`your desk caps value at ${fmtUsd(d.maxFdvUsd)}, ${p.symbol} is ${fmtUsd(p.fdvUsd)}`);
  if (d.minLiquidityUsd != null && p.liquidityUsd < d.minLiquidityUsd) out.push(`your desk wants ${fmtUsd(d.minLiquidityUsd)} liquidity, ${p.symbol} has ${fmtUsd(p.liquidityUsd)}`);
  const top10 = p.risk?.top10HolderPct;
  if (d.maxTop10Pct != null && top10 != null && top10 > d.maxTop10Pct) out.push(`your desk blocks top 10 above ${d.maxTop10Pct}%, ${p.symbol} is ${Math.round(top10)}%`);
  if (!o.whale && d.themes?.length) {
    const pats = d.themes.map((t) => (t in THEME_PATTERNS ? THEME_PATTERNS[t] : undefined)).filter((x) => x !== undefined);
    const open = pats.length < d.themes.length || pats.some((x) => x === null);
    if (!open && !pats.some((re) => re && re.test(`${p.name} ${p.symbol}`))) out.push(`${p.symbol} is outside your desk's themes (${d.themes.join(", ")})`);
  }
  if (!o.whale && d.newsOnly && !o.news) out.push(`your desk trades news catalysts only, none for ${p.symbol}`);
  return out;
}

export function entryRejections(p: PoolSignal, opts: { skipFlow?: boolean; scout?: boolean; ratio?: number; desk?: DeskRules; whale?: boolean; news?: boolean } = {}): string[] {
  const out: string[] = [];
  if (LEGACY_SYMBOLS.has(p.symbol.toUpperCase())) out.push(`${p.symbol} is a legacy asset, not a long-tail token`);
  if (p.fdvUsd > LONG_TAIL_MAX_FDV_USD) out.push(`value ${fmtUsd(p.fdvUsd)} is over the ${fmtUsd(LONG_TAIL_MAX_FDV_USD)} long-tail cap`);
  if (p.priceUsd > LONG_TAIL_MAX_PRICE_USD) out.push(`price $${p.priceUsd.toFixed(2)} is over $${LONG_TAIL_MAX_PRICE_USD}`);
  if (p.priceChange.m5 > EXHAUSTION_M5_PCT) out.push(`exhaustion candle ${pct(p.priceChange.m5)} in 5m`);
  else if (!opts.skipFlow && opts.ratio === undefined && p.priceChange.m5 < ENTRY_MIN_M5_PCT) out.push(`5m move ${pct(p.priceChange.m5)} is under +${ENTRY_MIN_M5_PCT}%`);
  if (p.priceChange.h1 > EXHAUSTION_H1_PCT && p.volumeUsd.m5 < p.volumeUsd.h1 / 12)
    out.push(`${pct(p.priceChange.h1)} in 1h on fading 5m volume ${fmtUsd(p.volumeUsd.m5)}`);
  if (!opts.skipFlow && (!p.txM5 || p.txM5.buys <= p.txM5.sells * (opts.ratio ?? (opts.scout ? SCOUT_BUY_SELL_5M : MIN_BUY_SELL_5M))))
    out.push(p.txM5 ? `5m flow ${p.txM5.buys} buys vs ${p.txM5.sells} sells, no net buyers` : "no 5m order-flow data");
  // a scout probe may go in on thinner, more concentrated pools (the hard rug limits still apply); a full entry may not
  const minLiq = opts.scout ? MIN_LIQUIDITY_USD : ENTRY_MIN_LIQUIDITY_USD;
  const maxTop10 = opts.scout ? RUG_TOP10_PCT : ENTRY_MAX_TOP10_PCT;
  if (p.liquidityUsd < minLiq) out.push(`liquidity ${fmtUsd(p.liquidityUsd)} < ${fmtUsd(minLiq)}`);
  const top10 = p.risk?.top10HolderPct;
  if (top10 == null) out.push("top-10 holder share unknown");
  else if (top10 > maxTop10) out.push(`top 10 hold ${Math.round(top10)}%`);
  if (opts.desk) out.push(...deskRejections(p, opts.desk, { whale: opts.whale, news: opts.news }));
  return out;
}

const excluded = (p: PoolSignal, ctx: BrainContext) =>
  ctx.excludeMints.includes(p.tokenAddress) || ctx.excludeSymbols.includes(p.symbol.toUpperCase());

/**
 * Final say on every EXECUTE_BUY, whichever engine wrote it: a failed entry
 * check or a full vault turns the call into a WATCH, and the bell's matching
 * "executing" line is dropped.
 */
function enforceEntryGate(drafts: Draft[], ctx: BrainContext): Draft[] {
  const full = ctx.openCount >= ctx.maxConcurrent;
  const out: Draft[] = [];
  for (const d of drafts) {
    if (d.decision !== "EXECUTE_BUY") {
      out.push(d);
      continue;
    }
    const reasons = full ? [`vault full: ${ctx.openCount}/${ctx.maxConcurrent} positions open`] : entryRejections(d.pool, { skipFlow: d.whale, scout: d.sizeTier === "SCOUT", ratio: d.news ? NEWS_NET_BUYER_RATIO : undefined, desk: ctx.desk, whale: d.whale, news: !!d.news });
    if (!reasons.length) {
      out.push(d);
      continue;
    }
    // the executor's line and Ironclad's scout authorisation are only the echo of a call that failed the gate: drop them
    if (d.speaker === "bell" || (d.speaker === "ironclad" && d.sizeTier === "SCOUT")) continue;
    out.push({
      ...d,
      decision: "WATCH",
      headline: full ? `${d.pool.symbol} looks good but the vault is full. Watching.` : `Not chasing ${d.pool.symbol}: ${reasons[0]}. Watching.`,
      confidence: Math.min(d.confidence, AUTO_TRADE_MIN_CONFIDENCE - 1),
      bullets: reasons,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Event factory
// ---------------------------------------------------------------------------

interface Draft {
  speaker: AgentId;
  state: AvatarState;
  headline: string;
  decision: Decision;
  pool: PoolSignal;
  confidence: number;
  bullets: string[];
  allocationPct?: number;
  badge?: string;
  tags?: string[];
  /** A tracked-wallet mirror: the wallet's own buy stands in for the 5m net-buyer test. */
  whale?: boolean;
  sizeTier?: SizeTier;
  news?: NewsRef;
}

function finalize(d: Draft, key: string, i: number): FloorEvent {
  const confidence = Math.round(clamp(d.confidence, 0, 100));
  return {
    id: `${key}:${i}`,
    timestamp: Date.now(),
    speakerAgentId: d.speaker,
    avatarState: d.speaker === "bell" ? "CELEBRATING" : d.state,
    headline: clampWords(d.headline, 16),
    decision: d.decision,
    tokenSymbol: d.pool.symbol,
    tokenAddress: d.pool.tokenAddress,
    entryPriceUsd: d.pool.priceUsd,
    suggestedAllocationPct: d.decision === "EXECUTE_BUY" ? clamp(Math.round(d.allocationPct ?? allocationFor(confidence)), 5, 20) : 5,
    ...(d.decision === "EXECUTE_BUY" ? exitsFor(d.pool, confidence) : { stopLossPct: STOP_LOSS_PCT, takeProfitPct: TAKE_PROFIT_PCT }),
    confidence,
    reasoningBullets: d.bullets.slice(0, 3).map((b) => b.slice(0, 90)),
    ...(d.badge ? { badge: d.badge } : {}),
    ...(d.tags?.length ? { tags: d.tags } : {}),
    ...(d.decision === "EXECUTE_BUY" && d.sizeTier ? { sizeTier: d.sizeTier } : {}),
    ...(d.news ? { news: d.news } : {}),
  };
}

// ---------------------------------------------------------------------------
// Stage 2a: deterministic rules engine (mirrors the few-shot rules)
// ---------------------------------------------------------------------------

const SECTOR_RX = /\b(ai|artificial|agent|rwa|real world|tokenized|base|ethereum)\b/i;

/** Pegged and wrapped categories swing on supply changes, not on demand: they say nothing about Solana beta. */
const NOT_A_SECTOR_RX = /stablecoin|\bpeg|fiat|wrapped|bridged|\b(usd|eur|rub|try|gbp)\b/i;

export function hotSector(cats: CategorySignal[]): CategorySignal | undefined {
  const hot = cats.filter((c) => c.marketCapChange24hPct > 12 && !NOT_A_SECTOR_RX.test(c.name));
  return hot.find((c) => SECTOR_RX.test(c.name)) ?? hot[0];
}

/**
 * Ironclad's sizing. Tier 3 FULL: clean breakout (confidence >= 78, top 10 under 35%, liquidity >= $25K, pool at least 30 min old).
 * Tier 2 SCOUT: passes the hard rug minimums but carries a caution flag, so it goes in at 30% size. With scouts switched off
 * every entry is FULL under the older, stricter entry gate.
 */
export function tierFor(p: PoolSignal, confidence: number, allowScout: boolean): SizeTier {
  if (!allowScout) return "FULL";
  const top10 = p.risk?.top10HolderPct;
  const young = p.ageMinutes > 0 && p.ageMinutes < YOUNG_POOL_MINUTES;
  const clean = confidence >= FULL_MIN_CONFIDENCE && top10 != null && top10 < FULL_MAX_TOP10_PCT && p.liquidityUsd >= FULL_MIN_LIQUIDITY_USD && !young;
  return clean ? "FULL" : "SCOUT";
}

/** Why a probe is a probe: the flags that kept it from full size. */
function scoutReasons(p: PoolSignal, confidence: number): string[] {
  const out: string[] = [];
  const top10 = p.risk?.top10HolderPct;
  if (top10 == null || top10 >= FULL_MAX_TOP10_PCT) out.push(top10 == null ? "top holders unknown" : `top 10 hold ${Math.round(top10)}%`);
  if (p.ageMinutes > 0 && p.ageMinutes < YOUNG_POOL_MINUTES) out.push(`pool only ${p.ageMinutes}m old`);
  if (p.liquidityUsd < FULL_MIN_LIQUIDITY_USD) out.push(`liquidity ${fmtUsd(p.liquidityUsd)}`);
  if (confidence < FULL_MIN_CONFIDENCE) out.push(`confidence ${Math.round(confidence)}`);
  return out;
}

const newsRef = (m: NewsMatch | null | undefined): NewsRef | undefined => (m ? { headline: m.headline, source: m.source, ageMin: m.ageMin, kind: m.kind } : undefined);
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

function buyDrafts(c: Candidate, speaker: "viper" | "macro", headline: string, base: number, bullets: string[], extra: { badge?: string; whale?: boolean; news?: NewsMatch | null; allowScout?: boolean } = {}): Draft[] {
  const p = c.pool;
  const sm = scoreSmartMoneyFlow(p);
  const allowScout = extra.allowScout !== false;
  // Stage 3 (inline): Ironclad's adversarial haircut on soft flags; smart money and a live news catalyst lift it
  const confidence = base + sm.boost + (extra.news ? NEWS_BOOST : 0) - c.cautions.length * 5;
  const tags = [...sm.tags, ...(extra.news ? [NEWS_TAG] : [])];
  const badge = extra.badge ?? (extra.news ? "📰 NEWS CATALYST" : sm.boost ? "💰 SMART MONEY" : undefined);
  const smart = sm.boost ? [`${sm.smartMoneyCount} profitable wallets accumulating (+${sm.boost})`] : [];
  const newsBullet = extra.news ? [`${extra.news.source}: ${clip(extra.news.headline, 70)} (+${NEWS_BOOST})`] : [];
  const tier = tierFor(p, confidence, allowScout);
  const scout = allowScout && tier === "SCOUT" && confidence >= SCOUT_MIN_CONFIDENCE;
  const sizeTier: SizeTier | undefined = !allowScout ? undefined : scout ? "SCOUT" : tier === "FULL" ? "FULL" : undefined;
  const news = newsRef(extra.news);
  const drafts: Draft[] = [{ speaker, state: "SHOUTING", headline, decision: "EXECUTE_BUY", pool: p, confidence, bullets: [...newsBullet, ...bullets, ...smart, ...c.cautions.map((x) => `Ironclad caution: ${x}`)], badge, tags, whale: extra.whale, sizeTier, news }];
  if (scout) {
    // Ironclad does not skip the pump: it authorises a reduced probe and says exactly why it is reduced
    drafts.push({
      speaker: "ironclad",
      state: "SHOUTING",
      headline: `MIXED SIGNALS ON $${p.symbol}: High volatility—entering 30% scout probe so we don't miss the pump!`,
      decision: "EXECUTE_BUY",
      pool: p,
      confidence,
      bullets: [`30% of normal size, stop loss -${SCOUT_STOP_LOSS_PCT}%, no rebuys`, ...scoutReasons(p, confidence)],
      badge: "🛡️ SCOUT PROBE (30% SIZE)",
      tags,
      whale: extra.whale,
      sizeTier: "SCOUT",
      news,
    });
  } else if (confidence >= AUTO_TRADE_MIN_CONFIDENCE) {
    drafts.push({
      speaker: "bell",
      state: "CELEBRATING",
      // exits come from the user's SETUP (TP / BE / trail / DCA / SL), so the bell only calls the size
      headline: `DING! Executing ${p.symbol}: ${allocationFor(confidence)}% of vault at ${Math.round(confidence)} confidence!`,
      decision: "EXECUTE_BUY",
      pool: p,
      confidence,
      bullets: [`confidence ${Math.round(confidence)} >= ${AUTO_TRADE_MIN_CONFIDENCE} auto-trade bar`, `entry ${p.priceUsd.toPrecision(3)} USD`],
      tags,
      whale: extra.whale,
      sizeTier,
      news,
    });
  } else if (c.cautions.length) {
    drafts.push({
      speaker: "ironclad",
      state: "SHOUTING",
      headline: `Not so fast on ${p.symbol}: ${c.cautions[0]}. No auto-fill.`,
      decision: "WATCH",
      pool: p,
      confidence: 60,
      bullets: c.cautions,
    });
  }
  return drafts;
}

/** Smart-money-backed entries go first when Viper or Macro pick among clean setups. */
const smartRank = (c: Candidate) => scoreSmartMoneyFlow(c.pool).boost;

/** A news pool that is also a momentum or breakout setup starts from that setup's confidence; a news-only pool starts at 70. The +20 news boost comes on top. */
const newsBase = (p: PoolSignal): number =>
  p.priceChange.m5 > 15 && p.volSpikeM5Pct > 150 ? 82 + Math.min(12, p.volSpikeM5Pct / 50) : p.priceChange.h1 > 100 && p.liquidityUsd > 50_000 && p.buySellRatio > 1.2 ? 84 : 70;

export function runRules(snap: MarketSnapshot, cands = preFilter(snap.pools), ctx?: BrainContext, now = Date.now()): Draft[] {
  const allowScout = ctx?.allowScout !== false;
  const catalysts = ctx?.catalysts ?? snap.catalysts;
  const safe = cands.filter((c) => c.tradable && !c.highRugRisk);
  // a news-driven entry needs net buyers (5m buys > sells x 1.15), not the stricter general 1.25
  const newsOf = (c: Candidate) => matchCatalyst(c.pool, catalysts, now);
  const newsPick = safe
    .filter((c) => newsOf(c) && !entryRejections(c.pool, { scout: allowScout, ratio: NEWS_NET_BUYER_RATIO, desk: ctx?.desk, news: true }).length)
    .sort((a, b) => smartRank(b) - smartRank(a) || (newsOf(a)!.ageMin ?? 0) - (newsOf(b)!.ageMin ?? 0))[0];
  // buy rules pick among clean entries so one exhausted pump can't shadow a good setup; Macro leads a news pool
  const buyable = safe.filter((c) => c !== newsPick && !entryRejections(c.pool, { scout: allowScout, desk: ctx?.desk, news: !!newsOf(c) }).length);
  const drafts: Draft[] = [];

  if (newsPick) {
    const p = newsPick.pool, m = newsOf(newsPick)!;
    drafts.push(
      ...buyDrafts(newsPick, "macro", `NEWS: ${clip(m.headline, 56)} ${p.symbol} has net buyers. BUY!`, newsBase(p), [
        `5m flow ${p.txM5?.buys ?? 0} buys vs ${p.txM5?.sells ?? 0} sells, liquidity ${fmtUsd(p.liquidityUsd)}`,
        `top 10 hold ${Math.round(p.risk?.top10HolderPct ?? 0)}%, 5m price ${pct(p.priceChange.m5)}`,
      ], { news: m, allowScout }),
    );
  }
  // 1. Momentum breakout (spec rule): 5m price > +15% and 5m volume spike > 150%
  const momentum = buyable
    .filter((c) => c.pool.priceChange.m5 > 15 && c.pool.volSpikeM5Pct > 150)
    .sort((a, b) => smartRank(b) - smartRank(a) || b.pool.volSpikeM5Pct - a.pool.volSpikeM5Pct)[0];
  // 1b. Confirmed 1h breakout: h1 > +100% on real liquidity with buyers in control
  const breakout = buyable
    .filter((c) => c.pool.priceChange.h1 > 100 && c.pool.liquidityUsd > 50_000 && c.pool.buySellRatio > 1.2)
    .sort((a, b) => smartRank(b) - smartRank(a) || b.pool.priceChange.h1 - a.pool.priceChange.h1)[0];
  // the rug that trapped the most volume is the one worth shouting about
  // a wash-traded pool is vetoed first: its volume is fake, so it would otherwise look like the best setup on the tape
  const rug = cands.filter((c) => c.highRugRisk).sort((a, b) => Number(!!b.pool.flow?.isWashTraded) - Number(!!a.pool.flow?.isWashTraded) || b.pool.volumeUsd.h24 - a.pool.volumeUsd.h24)[0];
  const sector = hotSector(snap.categories);

  if (momentum) {
    const p = momentum.pool;
    drafts.push(
      ...buyDrafts(momentum, "viper", `${p.symbol} volume ${pct(p.volSpikeM5Pct)} in 5m, price ${pct(p.priceChange.m5)}! BUY!`, 82 + Math.min(12, p.volSpikeM5Pct / 50), [
        `5m price ${pct(p.priceChange.m5)}, 5m volume ${pct(p.volSpikeM5Pct)} vs 1h avg`,
        `liquidity ${fmtUsd(p.liquidityUsd)}, 24h volume ${fmtUsd(p.volumeUsd.h24)}`,
      ], { news: newsOf(momentum), allowScout }),
    );
  } else if (breakout) {
    const p = breakout.pool;
    drafts.push(
      ...buyDrafts(breakout, "viper", `${p.symbol} ${pct(p.priceChange.h1)} in 1h, ${p.txH1.buys} buys vs ${p.txH1.sells} sells!`, 84, [
        `1h price ${pct(p.priceChange.h1)} on ${fmtUsd(p.liquidityUsd)} liquidity`,
        `buy/sell ratio ${p.buySellRatio}x over the last hour`,
      ], { news: newsOf(breakout), allowScout }),
    );
  } else if (sector && !newsPick) {
    // 3. Cross-chain sympathy: a hot sector + a Solana pool tagged into it (or the cleanest laggard)
    const key = sector.name.toLowerCase();
    const tagged = [...buyable].sort((a, b) => smartRank(b) - smartRank(a)).find((c) => c.pool.risk?.categories?.some((t) => key.includes(t.toLowerCase()) || t.toLowerCase().includes(key.split(" ")[0] ?? "")));
    const lag = tagged ?? safe.filter((c) => c.pool.priceChange.h1 > 0).sort((a, b) => a.pool.priceChange.h1 - b.pool.priceChange.h1)[0];
    if (lag) {
      const p = lag.pool;
      const bullets = [`${sector.name} market cap ${pct(sector.marketCapChange24hPct)} in 24h`, `${p.symbol} only ${pct(p.priceChange.h1)} in 1h: lagging beta`];
      drafts.push(
        ...(tagged
          ? buyDrafts(lag, "macro", `${sector.name} ${pct(sector.marketCapChange24hPct)} cross-chain! ${p.symbol} is the Solana beta. BUY!`, 80, bullets, { news: newsOf(lag), allowScout })
          : [{ speaker: "macro" as const, state: "SHOUTING" as const, headline: `${sector.name} ${pct(sector.marketCapChange24hPct)} cross-chain. Watching ${p.symbol} for sympathy.`, decision: "WATCH" as const, pool: p, confidence: 58, bullets }]),
      );
    }
  }

  // 2. Bundled rug trap: Ironclad leads if nothing buyable, otherwise rebuts
  if (rug && drafts.length < 3) {
    const p = rug.pool;
    const block: Draft = {
      speaker: "ironclad",
      state: "PANICKING",
      headline: p.flow?.isWashTraded
        ? `WASH TRADE DETECTED: ${p.flow.washPct}% of ${p.symbol} volume is ${p.flow.washWallets} looping bot wallet${p.flow.washWallets === 1 ? "" : "s"}—VETOED!`
        : `RUG ALERT ${p.symbol}! ${rug.rugReasons[0]}${rug.rugReasons[1] ? `, ${rug.rugReasons[1]}` : ""}!`,
      decision: "BLOCK_RUG",
      pool: p,
      confidence: 85 + Math.min(14, rug.rugReasons.length * 5),
      bullets: rug.rugReasons,
    };
    if (!drafts.length) {
      drafts.push(block);
      if (p.priceChange.h1 <= -90)
        drafts.push({ speaker: "bell", state: "CELEBRATING", headline: `DING DING! Rug confirmed on ${p.symbol}, ${pct(p.priceChange.h1)}. Blocked!`, decision: "BLOCK_RUG", pool: p, confidence: 97, bullets: ["vault never touched it", ...rug.rugReasons.slice(0, 1)] });
    } else drafts.push(block);
  }

  if (!drafts.length && cands.length) {
    const p = [...cands].sort((a, b) => b.pool.volumeUsd.h1 - a.pool.volumeUsd.h1)[0]!.pool;
    drafts.push({ speaker: "viper", state: "SHOUTING", headline: `Quiet tape. ${p.symbol} ${pct(p.priceChange.m5)} in 5m on ${fmtUsd(p.volumeUsd.h1)}/hr. Watching.`, decision: "WATCH", pool: p, confidence: 40, bullets: ["no pool clears the breakout bar", `${cands.length} pools passed the pre-filter`] });
  }
  // one voice per trader: the canvas can only put each actor in one spot
  const seen = new Set<AgentId>();
  return drafts.filter((d) => !seen.has(d.speaker) && seen.add(d.speaker)).slice(0, 3);
}

// ---------------------------------------------------------------------------
// Whale shadow-mirror
// ---------------------------------------------------------------------------

export const WHALE_MIN_BUY_USD = 300;
export const WHALE_GUARD_MIN_LIQUIDITY_USD = 20_000;
export const WHALE_GUARD_MAX_TOP10_PCT = 40;

export interface WhaleCall {
  whale: TrackedWhale;
  usd: number;
  pool: PoolSignal;
}

const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** Tracked wallets that net-bought at least $300 of a token the vault neither holds nor is cooling down on. Biggest first. */
export function whaleCalls(snap: MarketSnapshot, ctx: BrainContext): WhaleCall[] {
  const whales = ctx.whales ?? [];
  if (!whales.length || ctx.whaleMirror === false) return [];
  const pools = [...snap.pools, ...(ctx.whalePools ?? [])].filter((p) => !excluded(p, ctx));
  const best = new Map<string, WhaleCall>();
  const add = (w: TrackedWhale, usd: number, pool: PoolSignal) => {
    if (usd < WHALE_MIN_BUY_USD) return;
    const cur = best.get(pool.tokenAddress);
    if (!cur || usd > cur.usd) best.set(pool.tokenAddress, { whale: w, usd, pool });
  };
  for (const w of whales) {
    for (const p of pools) {
      const hit = p.flow?.netBuyers.find((b) => b.address === w.address);
      if (hit) add(w, hit.netUsd, p);
    }
    for (const b of ctx.whaleBuys ?? []) {
      if (b.address !== w.address) continue;
      const p = pools.find((x) => x.tokenAddress === b.tokenAddress);
      if (p) add(w, b.netUsd, p);
    }
  }
  return [...best.values()].sort((a, b) => b.usd - a.usd);
}

/** Ironclad's hard guardrails for a mirrored buy: reasons to refuse, empty = clear. */
export function whaleGuard(p: PoolSignal): string[] {
  const out: string[] = [];
  if (p.liquidityUsd < WHALE_GUARD_MIN_LIQUIDITY_USD) out.push(`liquidity is only ${fmtUsd(p.liquidityUsd)}`);
  const top10 = p.risk?.top10HolderPct;
  if (top10 == null) out.push("top holders are unknown");
  else if (top10 > WHALE_GUARD_MAX_TOP10_PCT) out.push(`top holders own ${Math.round(top10)}%`);
  if (p.flow?.isWashTraded) out.push(`${p.flow.washPct}% of its volume is wash trading`);
  const c = preFilter([p])[0];
  if (!c) out.push("it is not tradable");
  else if (c.highRugRisk) for (const r of c.rugReasons) if (!out.some((o) => o.includes(r.split(":")[0] ?? r))) out.push(r);
  return out;
}

/**
 * Mirror evaluation. Every call goes through whaleGuard first: a veto is Ironclad's, a pass is Macro's (badge
 * "🐋 WHALE MIRROR") followed by the Bell. Sizing, DCA, break-even and trailing stop come from the agent's SETUP.
 */
export function whaleDrafts(snap: MarketSnapshot, ctx: BrainContext): Draft[] {
  const calls = whaleCalls(snap, ctx);
  const out: Draft[] = [];
  let bought = false, blocked = false;
  for (const call of calls) {
    const p = call.pool;
    const why = whaleGuard(p);
    const who = call.whale.label || shortAddr(call.whale.address);
    if (why.length) {
      if (blocked) continue;
      blocked = true;
      out.push({
        speaker: "ironclad",
        state: "PANICKING",
        headline: `WHALE TRAP BLOCKED: Tracked whale bought ${p.symbol}, but ${why[0]}—VETOED!`,
        decision: "BLOCK_RUG",
        pool: p,
        confidence: 90,
        bullets: [`${who} bought ${fmtUsd(call.usd)}`, ...why],
        badge: "🐋 WHALE TRAP",
      });
      continue;
    }
    if (bought) continue;
    bought = true;
    const cand = preFilter([p])[0]!;
    out.push(
      ...buyDrafts(cand, "macro", `${who} bought ${fmtUsd(call.usd)} of ${p.symbol}. Mirroring through Ironclad checks!`, 85, [
        `${who} net bought ${fmtUsd(call.usd)}`,
        `liquidity ${fmtUsd(p.liquidityUsd)}, top 10 hold ${Math.round(p.risk?.top10HolderPct ?? 0)}%`,
      ], { badge: "🐋 WHALE MIRROR", whale: true, allowScout: ctx.allowScout !== false }),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

export async function think(full: MarketSnapshot, fullCtx: BrainContext = EMPTY_CONTEXT): Promise<FloorPulse> {
  const t0 = Date.now();
  // long tail only: ZEC, HYPE and the other majors never reach the floor, the tape or the buy rules
  const snap: MarketSnapshot = { ...full, pools: full.pools.filter(isLongTail) };
  const ctx: BrainContext = fullCtx.whalePools ? { ...fullCtx, whalePools: fullCtx.whalePools.filter(isLongTail) } : fullCtx;
  // held / cooling-down tokens are invisible to both engines: never proposed, never re-bought
  const catalysts = ctx.catalysts ?? snap.catalysts;
  // breaking news spawns copycat tickers: only the canonical pool of a hot ticker may trade
  const clones = copycatVetoes(snap.pools, catalysts);
  const cands = preFilter(snap.pools.filter((p) => !excluded(p, ctx) && !clones.has(p.poolAddress)).slice(0, 8));
  let drafts: Draft[] = [];

  drafts = runRules(snap, cands, ctx);
  // tracked-wallet buys lead; one voice per trader, three at most
  const seenSpeaker = new Set<AgentId>();
  const whale = whaleDrafts(snap, ctx);
  const mirrored = new Set(whale.filter((d) => d.whale && d.decision === "EXECUTE_BUY").map((d) => d.pool.tokenAddress));
  drafts = [...whale, ...drafts.filter((d) => !(mirrored.has(d.pool.tokenAddress) && d.decision === "EXECUTE_BUY"))].filter((d) => !seenSpeaker.has(d.speaker) && seenSpeaker.add(d.speaker)).slice(0, 3);
  drafts = enforceEntryGate(drafts, ctx);
  if (clones.size && drafts.length < 3 && !drafts.some((d) => d.speaker === "ironclad")) {
    const fake = snap.pools.find((p) => clones.has(p.poolAddress))!;
    drafts.push({
      speaker: "ironclad",
      state: "PANICKING",
      headline: `FAKE $${fake.symbol} CLONES VETOED: only the canonical pool trades, ${clones.size} copycat${clones.size === 1 ? "" : "s"} blocked!`,
      decision: "BLOCK_RUG",
      pool: fake,
      confidence: 92,
      bullets: [`${clones.size} pool${clones.size === 1 ? "" : "s"} share a ticker that is in the news`, "canonical = most liquidity, oldest pool, top 10 <= 45%"],
      badge: "🛑 CLONE VETO",
    });
  }

  // Funnel over every pool in the snapshot (decisions above only use the enriched focus set)
  const all = preFilter(snap.pools);
  const evaluated = new Set(all.map((c) => c.pool.poolAddress));
  const vetoed = new Set(drafts.filter((d) => d.decision === "BLOCK_RUG").map((d) => d.pool.tokenAddress));
  const rejected = snap.pools.filter((p) => {
    const c = all.find((x) => x.pool.poolAddress === p.poolAddress);
    return !evaluated.has(p.poolAddress) || !c || !c.tradable || c.highRugRisk || vetoed.has(p.tokenAddress) || clones.has(p.poolAddress);
  }).length;

  const key = `${snap.mode}:${snap.capturedAt}:${t0}`;
  const events = drafts.map((d, i) => finalize(d, key, i));
  // a full-size call needs the auto-trade confidence; Ironclad's scout probe is authorised below it (at 62+)
  const lead = events.find((e) => e.decision === "EXECUTE_BUY" && (e.sizeTier === "SCOUT" || e.confidence >= AUTO_TRADE_MIN_CONFIDENCE));

  return {
    id: key,
    mode: snap.mode,
    source: snap.source,
    engine: "rules",
    capturedAt: snap.capturedAt,
    latencyMs: Date.now() - t0,
    events,
    tape: snap.pools.slice(0, 16).map((p) => ({ symbol: p.symbol, tokenAddress: p.tokenAddress, priceUsd: p.priceUsd, m5: p.priceChange.m5 })),
    directive: lead
      ? {
          eventId: lead.id,
          tokenAddress: lead.tokenAddress,
          tokenSymbol: lead.tokenSymbol,
          allocationPct: lead.suggestedAllocationPct,
          entryPriceUsd: lead.entryPriceUsd,
          confidence: lead.confidence,
          takeProfitPct: lead.takeProfitPct,
          stopLossPct: lead.stopLossPct,
          fdvUsd: [...snap.pools, ...(ctx.whalePools ?? [])].find((p) => p.tokenAddress === lead.tokenAddress)?.fdvUsd,
          leadAgent: events.find((e) => e.tokenAddress === lead.tokenAddress && e.decision === "EXECUTE_BUY" && e.speakerAgentId !== "bell")?.speakerAgentId,
          ...(lead.sizeTier ? { sizeTier: lead.sizeTier } : {}),
          ...(lead.news ? { news: lead.news } : {}),
        }
      : null,
    stats: { checked: snap.pools.length, rejected },
    news: newsPills(catalysts),
  };
}
