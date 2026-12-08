/**
 * Typed, cached CoinGecko fetcher for MOOPIT.
 *
 * Endpoints (verified against docs.coingecko.com + live calls, Dec 2026):
 *   GET /onchain/networks/solana/trending_pools?include=base_token&duration=5m
 *   GET /onchain/networks/solana/new_pools?include=base_token
 *   GET /onchain/networks/solana/pools/multi/{addresses}?include=base_token
 *   GET /onchain/networks/solana/tokens/{address}/info          (holders.distribution_percentage)
 *   GET /onchain/networks/solana/tokens/{address}/top_traders   (Analyst+; optional)
 *   GET /coins/categories?order=market_cap_change_24h_desc      (cross-chain momentum)
 * Auth: x-cg-pro-api-key on pro-api.coingecko.com, x-cg-demo-api-key on api.coingecko.com.
 */
import { PUMP_FIXTURE, RUG_FIXTURE } from "./fallbackFixtures.js";
import { cleanCandles, type Candle } from "./candles.js";

// ---------------------------------------------------------------------------
// Shared types (imported type-only by client components)
// ---------------------------------------------------------------------------

import { sampleCatalysts, type CatalystSnapshot } from "./newsRadar.js";
import { analyzeFlow, whaleBuysFrom, type FlowSignal, type RawTrade, type RawTraderRow, type RawWalletTrade, type WhaleBuy } from "./flow.js";

export type PitMode = "live" | "replay-pump" | "replay-rug";
export type SnapshotSource = "live" | "cache" | "stale" | "fixture";

export interface PoolRisk {
  top10HolderPct: number | null;
  holderCount: number | null;
  gtScore: number | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  isHoneypot: string | null;
  devHoldingPct: number | null;
  /** GeckoTerminal token categories, e.g. ["AI", "Inu"]. */
  categories?: string[];
}

export interface TopTraderSummary {
  traders: number;
  /** Sum(sell USD) - Sum(buy USD) over the top traders: >0 means smart money is exiting. */
  netExitUsd: number;
  topRealizedPnlUsd: number;
}

export interface PoolSignal {
  poolAddress: string;
  name: string;
  symbol: string;
  tokenAddress: string;
  imageUrl: string | null;
  dex: string;
  priceUsd: number;
  fdvUsd: number;
  liquidityUsd: number;
  ageMinutes: number;
  priceChange: { m5: number; h1: number; h24: number };
  volumeUsd: { m5: number; h1: number; h24: number };
  /** m5 volume vs the 1h average 5-minute bucket, in % (150 = 2.5x normal). */
  volSpikeM5Pct: number;
  /** h1 volume vs the 24h average hour, in %. */
  volSpikeH1Pct: number;
  txH1: { buys: number; sells: number; buyers: number; sellers: number };
  /** 5-minute buy/sell counts (absent on fixtures captured before this field existed). */
  txM5?: { buys: number; sells: number };
  buySellRatio: number;
  /** Returned by CoinGecko's megafilter, i.e. it already passed the liquidity, volume and holder screen on the data side. */
  screened?: boolean;
  risk: PoolRisk | null;
  topTraders: TopTraderSummary | null;
  /** Wallet-flow read of the pool's recent trades and top traders (smart money, wash trading, net buyers). */
  flow?: FlowSignal | null;
}

export interface CategorySignal {
  id: string;
  name: string;
  marketCapChange24hPct: number;
  volume24hUsd: number;
}

export interface MarketSnapshot {
  mode: PitMode;
  source: SnapshotSource;
  capturedAt: string;
  pools: PoolSignal[];
  categories: CategorySignal[];
  /** Replay snapshots carry sample headlines so the news radar works offline; live ones get theirs from newsRadar. */
  catalysts?: CatalystSnapshot;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const TTL = 15_000;
const NETWORK = "solana";

function apiConfig() {
  const key = process.env.COINGECKO_API_KEY;
  const plan = (process.env.COINGECKO_API_PLAN ?? "demo").toLowerCase();
  if (key && plan === "pro") {
    return { base: "https://pro-api.coingecko.com/api/v3", headers: { "x-cg-pro-api-key": key } };
  }
  return {
    base: "https://api.coingecko.com/api/v3",
    headers: key ? { "x-cg-demo-api-key": key } : ({} as Record<string, string>),
  };
}

export class CoinGeckoError extends Error {
  constructor(
    public status: number,
    path: string,
  ) {
    super(`CoinGecko ${status} on ${path}`);
  }
}

/** Per-request limit. A slow link needs more than 8s: COINGECKO_TIMEOUT_MS overrides (1s to 60s). */
const REQUEST_MS = Math.min(60_000, Math.max(1_000, Number(process.env.COINGECKO_TIMEOUT_MS) || 15_000));

async function cg<T>(path: string, retries = 1, timeoutMs = REQUEST_MS): Promise<T> {
  const { base, headers } = apiConfig();
  const res = await fetch(`${base}${path}`, {
    headers: { accept: "application/json", ...headers },
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((err: Error) => {
    if (retries > 0) return null; // transient network failure -> one retry
    throw err;
  });
  if (!res) return cg<T>(path, retries - 1, timeoutMs);
  if (!res.ok) throw new CoinGeckoError(res.status, path);
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Raw response shapes (only the fields we read)
// ---------------------------------------------------------------------------

type Num = string | null;
type Window<T> = { m5: T; m15?: T; m30?: T; h1: T; h6?: T; h24: T };

interface RawPool {
  attributes: {
    address: string;
    name: string;
    base_token_price_usd: Num;
    fdv_usd: Num;
    reserve_in_usd: Num;
    pool_created_at: string | null;
    price_change_percentage: Window<Num>;
    volume_usd: Window<Num>;
    transactions: Window<{ buys: number; sells: number; buyers: number; sellers: number }>;
  };
  relationships: {
    base_token: { data: { id: string } };
    dex: { data: { id: string } };
  };
}
interface RawToken {
  id: string;
  attributes: { address: string; symbol: string; image_url: string | null };
}
export interface RawPoolList {
  data: RawPool[];
  included?: RawToken[];
}
export interface RawTokenInfo {
  data: {
    attributes: {
      gt_score: number | null;
      holders?: { count: number | null; distribution_percentage?: { top_10?: Num } } | null;
      mint_authority?: string | null;
      freeze_authority?: string | null;
      is_honeypot?: string | null;
      developer_holding_percentage?: Num;
      categories?: string[] | null;
    };
  };
}
export interface RawTopTraders {
  data: {
    attributes: {
      traders: (RawTraderRow & { realized_pnl_usd: Num; total_buy_usd: Num; total_sell_usd: Num })[];
    };
  };
}
export interface RawCategory {
  id: string;
  name: string;
  market_cap: number | null;
  market_cap_change_24h: number | null;
  volume_24h: number | null;
}

// ---------------------------------------------------------------------------
// Normalisers (pure, also used by scripts/capture-fixtures.ts)
// ---------------------------------------------------------------------------

const n = (v: Num | number | undefined): number => {
  const x = typeof v === "number" ? v : parseFloat(v ?? "");
  return Number.isFinite(x) ? x : 0;
};
const round = (v: number, dp = 2) => Math.round(v * 10 ** dp) / 10 ** dp;
/** % above the average bucket. `buckets` is capped by pool age so young pools aren't inflated. */
const spike = (part: number, whole: number, buckets: number) =>
  whole > 0 && buckets > 1 ? round((part / (whole / buckets)) * 100 - 100, 1) : 0;

export function normalizePools(list: RawPoolList, now = Date.now()): PoolSignal[] {
  const tokens = new Map((list.included ?? []).map((t) => [t.id, t.attributes]));
  return list.data.map((p) => {
    const a = p.attributes;
    const tok = tokens.get(p.relationships.base_token.data.id);
    const tokenAddress = tok?.address ?? p.relationships.base_token.data.id.replace(/^solana_/, "");
    const tx = a.transactions.h1;
    const vol = { m5: n(a.volume_usd.m5), h1: n(a.volume_usd.h1), h24: n(a.volume_usd.h24) };
    const ageMinutes = a.pool_created_at ? Math.max(0, Math.round((now - Date.parse(a.pool_created_at)) / 60_000)) : 0;
    const age = ageMinutes || 24 * 60; // unknown age -> assume mature
    return {
      poolAddress: a.address,
      name: a.name,
      symbol: tok?.symbol ?? (a.name.split("/")[0] ?? a.name).trim(),
      tokenAddress,
      imageUrl: tok?.image_url && tok.image_url !== "missing.png" ? tok.image_url : null,
      dex: p.relationships.dex.data.id,
      priceUsd: n(a.base_token_price_usd),
      fdvUsd: round(n(a.fdv_usd), 0),
      liquidityUsd: round(n(a.reserve_in_usd), 0),
      ageMinutes,
      priceChange: {
        m5: round(n(a.price_change_percentage.m5)),
        h1: round(n(a.price_change_percentage.h1)),
        h24: round(n(a.price_change_percentage.h24)),
      },
      volumeUsd: { m5: round(vol.m5, 0), h1: round(vol.h1, 0), h24: round(vol.h24, 0) },
      volSpikeM5Pct: spike(vol.m5, vol.h1, Math.min(12, Math.floor(age / 5))),
      // no trading before this hour (h24 == h1) means no baseline, so no spike
      volSpikeH1Pct: vol.h24 > vol.h1 * 1.05 ? spike(vol.h1, vol.h24, Math.min(24, Math.floor(age / 60))) : 0,
      txH1: { buys: tx.buys, sells: tx.sells, buyers: tx.buyers, sellers: tx.sellers },
      txM5: { buys: a.transactions.m5.buys, sells: a.transactions.m5.sells },
      buySellRatio: round(tx.sells > 0 ? tx.buys / tx.sells : tx.buys, 2),
      risk: null,
      topTraders: null,
      flow: null,
    };
  });
}

export function normalizeRisk(info: RawTokenInfo): PoolRisk {
  const a = info.data.attributes;
  const top10 = a.holders?.distribution_percentage?.top_10;
  return {
    top10HolderPct: top10 != null ? round(n(top10)) : null,
    holderCount: a.holders?.count ?? null,
    gtScore: a.gt_score != null ? round(a.gt_score, 1) : null,
    mintAuthority: a.mint_authority ?? null,
    freezeAuthority: a.freeze_authority ?? null,
    isHoneypot: a.is_honeypot ?? null,
    devHoldingPct: a.developer_holding_percentage != null ? round(n(a.developer_holding_percentage)) : null,
    categories: a.categories ?? [],
  };
}

export function normalizeTopTraders(raw: RawTopTraders): TopTraderSummary {
  const t = raw.data.attributes.traders;
  return {
    traders: t.length,
    netExitUsd: round(t.reduce((s, x) => s + n(x.total_sell_usd) - n(x.total_buy_usd), 0), 0),
    topRealizedPnlUsd: round(Math.max(0, ...t.map((x) => n(x.realized_pnl_usd))), 0),
  };
}

export function normalizeCategories(raw: RawCategory[]): CategorySignal[] {
  return raw
    .filter((c) => (c.market_cap ?? 0) > 50_000_000 && c.market_cap_change_24h != null)
    .slice(0, 6)
    .map((c) => ({
      id: c.id,
      name: c.name,
      marketCapChange24hPct: round(c.market_cap_change_24h ?? 0),
      volume24hUsd: round(c.volume_24h ?? 0, 0),
    }));
}

/**
 * Enrich pools with holder-concentration, top-trader and trade-flow data. Failures (plan limits, 429) are non-fatal.
 * top_traders is per TOKEN and Analyst-only; trades are per POOL. Both ride the snapshot's 15-second cache.
 */
/** Wallet-flow extras are optional: a slow answer is dropped rather than holding up the whole snapshot. */
const EXTRA_MS = 6_000;

export async function enrichPools(pools: PoolSignal[], tradersFor = 3): Promise<PoolSignal[]> {
  return Promise.all(
    pools.map(async (p, i) => {
      const base = `/onchain/networks/${NETWORK}/tokens/${p.tokenAddress}`;
      const [info, traders, trades] = await Promise.all([
        cg<RawTokenInfo>(`${base}/info`).catch(() => null),
        i < tradersFor ? cg<RawTopTraders>(`${base}/top_traders?traders=50`, 0, EXTRA_MS).catch(() => null) : null,
        cg<{ data: RawTrade[] }>(`/onchain/networks/${NETWORK}/pools/${p.poolAddress}/trades`, 0, EXTRA_MS).catch(() => null),
      ]);
      return {
        ...p,
        risk: info ? normalizeRisk(info) : null,
        topTraders: traders ? normalizeTopTraders(traders) : null,
        flow: trades || traders ? analyzeFlow(trades?.data ?? null, traders?.data?.attributes?.traders ?? null) : null,
      };
    }),
  );
}

/** Recent net buys of tracked wallets (wallet trades endpoint, Analyst+). Remembered 30s per wallet; any failure is an empty list. */
const whaleCache = new Map<string, { at: number; buys: WhaleBuy[] }>();
export async function fetchWhaleBuys(addresses: string[]): Promise<WhaleBuy[]> {
  if ((process.env.COINGECKO_API_PLAN ?? "demo").toLowerCase() === "demo") return [];
  const out = await Promise.all(addresses.slice(0, 3).map(async (a) => {
    const hit = whaleCache.get(a);
    if (hit && Date.now() - hit.at < 30_000) return hit.buys;
    let buys: WhaleBuy[] = [];
    try {
      const raw = await cg<{ data: RawWalletTrade[] }>(`/onchain/networks/${NETWORK}/wallets/${a}/trades?per_page=100`);
      buys = whaleBuysFrom(a, raw.data ?? []);
    } catch (err) {
      console.warn("[coingecko] wallet trades unavailable:", (err as Error).message);
    }
    if (whaleCache.size >= 200) whaleCache.delete(whaleCache.keys().next().value as string);
    whaleCache.set(a, { at: Date.now(), buys });
    return buys;
  }));
  return out.flat();
}

/** Pools for tracked-wallet buys whose token is not already in the snapshot, enriched like focus pools (max 3). */
export async function fetchWhalePools(buys: WhaleBuy[], have: PoolSignal[]): Promise<PoolSignal[]> {
  const known = new Set(have.map((p) => p.tokenAddress));
  const want = [...new Map(buys.filter((b) => !known.has(b.tokenAddress)).map((b) => [b.poolAddress, b])).values()].slice(0, 3);
  if (!want.length) return [];
  try {
    const pools = (await fetchPoolsByAddress(want.map((b) => b.poolAddress))).filter((p) => want.some((b) => b.tokenAddress === p.tokenAddress));
    return await enrichPools(pools, pools.length);
  } catch (err) {
    console.warn("[coingecko] whale pools unavailable:", (err as Error).message);
    return [];
  }
}

export async function fetchPoolsByAddress(addresses: string[]): Promise<PoolSignal[]> {
  const raw = await cg<RawPoolList>(
    `/onchain/networks/${NETWORK}/pools/multi/${addresses.join(",")}?include=base_token`,
  );
  return normalizePools(raw);
}

export async function fetchCategories(): Promise<CategorySignal[]> {
  return normalizeCategories(await cg<RawCategory[]>(`/coins/categories?order=market_cap_change_24h_desc`));
}

// ---------------------------------------------------------------------------
// Live snapshot: pick the most debate-worthy pools
// ---------------------------------------------------------------------------

/**
 * Megafilter (Analyst plan and above): CoinGecko screens the whole Solana universe for us. Same bars the brain applies
 * (liquidity, 24h volume, holder spread), plus a real holder count and 5m activity, so the candidates arrive already
 * thinned. Returns [] on a plan without access or on any failure: the snapshot still builds from trending and new pools.
 */
export async function fetchScreened(): Promise<PoolSignal[]> {
  if ((process.env.COINGECKO_API_PLAN ?? "demo").toLowerCase() === "demo") return [];
  const q = new URLSearchParams({
    networks: NETWORK, include: "base_token,dex", sort: "m5_trending",
    reserve_in_usd_min: "15000", h24_volume_usd_min: "25000", top_10_holders_percentage_max: "45", holder_count_min: "100",
    tx_count_min: "20", tx_count_duration: "5m", price_change_percentage_min: "3", price_change_percentage_duration: "5m",
    checks: "good_gt_score",
  });
  try {
    return normalizePools(await cg<RawPoolList>(`/onchain/pools/megafilter?${q}`)).map((p) => ({ ...p, screened: true }));
  } catch (err) {
    console.warn("[coingecko] megafilter unavailable:", (err as Error).message);
    return [];
  }
}

/** Last hour of 5-minute candles for a token, oldest first. Empty intervals are filled so a quiet token still has a full window. */
export async function fetchCandles(tokenAddress: string): Promise<Candle[]> {
  const raw = await cg<{ data: { attributes: { ohlcv_list: unknown } } }>(
    `/onchain/networks/${NETWORK}/tokens/${tokenAddress}/ohlcv/minute?aggregate=5&limit=12&include_empty_intervals=true`,
  );
  return cleanCandles(raw.data?.attributes?.ohlcv_list);
}

/** Candles for the chart behind a position: about six hours of 5-minute bars, oldest first, remembered for a minute. */
const chartCache = new Map<string, { at: number; bars: Candle[] }>();
export async function fetchChart(tokenAddress: string): Promise<Candle[]> {
  const hit = chartCache.get(tokenAddress);
  if (hit && Date.now() - hit.at < 60_000) return hit.bars;
  const raw = await cg<{ data: { attributes: { ohlcv_list: unknown } } }>(
    `/onchain/networks/${NETWORK}/tokens/${tokenAddress}/ohlcv/minute?aggregate=5&limit=72&include_empty_intervals=true`,
  );
  const bars = cleanCandles(raw.data?.attributes?.ohlcv_list);
  if (chartCache.size >= 200) chartCache.delete(chartCache.keys().next().value as string);
  chartCache.set(tokenAddress, { at: Date.now(), bars });
  return bars;
}

export interface TradeMarkers {
  entryPriceUsd: number | null;
  exitPriceUsd: number | null;
  entryFdvUsd: number | null;
  exitFdvUsd: number | null;
}

const markerCache = new Map<string, { at: number; m: TradeMarkers }>();

/**
 * Price and fully diluted value of a token at two moments, for share cards of trades that predate those fields.
 * Price comes from the 5-minute candle at each time; value = today's FDV scaled by (price then / price now), which holds
 * while supply is unchanged. Any piece CoinGecko cannot give is null.
 */
export async function fetchTradeMarkers(token: string, openedAt: number, closedAt: number): Promise<TradeMarkers> {
  const key = `${token}:${Math.floor(openedAt / 300_000)}:${Math.floor(closedAt / 300_000)}`;
  const hit = markerCache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.m;
  const at = async (ms: number): Promise<number | null> => {
    try {
      const raw = await cg<{ data: { attributes: { ohlcv_list: unknown } } }>(
        `/onchain/networks/${NETWORK}/tokens/${token}/ohlcv/minute?aggregate=5&limit=1&before_timestamp=${Math.floor(ms / 1000) + 300}`,
      );
      const c = cleanCandles(raw.data?.attributes?.ohlcv_list)[0];
      return c && c[4] > 0 ? c[4] : null;
    } catch { return null; }
  };
  const [now, entry, exit] = await Promise.all([
    cg<{ data: { attributes: { price_usd: Num; fdv_usd: Num } } }>(`/onchain/networks/${NETWORK}/tokens/${token}`).catch(() => null),
    at(openedAt),
    at(closedAt),
  ]);
  const px = n(now?.data?.attributes?.price_usd), fdv = n(now?.data?.attributes?.fdv_usd);
  const scale = (p: number | null) => (p && px > 0 && fdv > 0 ? Math.round(fdv * (p / px)) : null);
  const m: TradeMarkers = { entryPriceUsd: entry, exitPriceUsd: exit, entryFdvUsd: scale(entry), exitFdvUsd: scale(exit) };
  if (markerCache.size >= 200) markerCache.delete(markerCache.keys().next().value as string);
  markerCache.set(key, { at: Date.now(), m });
  return m;
}

async function buildLiveSnapshot(): Promise<MarketSnapshot> {
  const [trendingR, freshR, categories, screened] = await Promise.all([
    cg<RawPoolList>(`/onchain/networks/${NETWORK}/trending_pools?include=base_token&duration=5m`).then((v) => ({ v }), (e: Error) => ({ e })),
    cg<RawPoolList>(`/onchain/networks/${NETWORK}/new_pools?include=base_token`).then((v) => ({ v }), (e: Error) => ({ e })),
    fetchCategories().catch(() => [] as CategorySignal[]),
    fetchScreened(),
  ]);
  // one of the two lists is enough to run on; only both failing fails the snapshot
  if ("e" in trendingR && "e" in freshR) throw trendingR.e;
  const empty: RawPoolList = { data: [] };
  const trending = "v" in trendingR ? trendingR.v : empty;
  const fresh = "v" in freshR ? freshR.v : empty;

  const seen = new Set<string>();
  const all = [...screened, ...normalizePools(trending), ...normalizePools(fresh)].filter((p) =>
    seen.has(p.poolAddress) ? false : (seen.add(p.poolAddress), true),
  );

  // Momentum candidates (Viper/Bell/Macro) and one hazard candidate (Ironclad).
  const momentum = all
    .filter((p) => p.liquidityUsd > 5_000)
    // a pool CoinGecko's megafilter already passed outranks one that did not
    .sort((a, b) => b.volSpikeM5Pct + b.priceChange.h1 + (b.screened ? 100 : 0) - (a.volSpikeM5Pct + a.priceChange.h1 + (a.screened ? 100 : 0)))
    .slice(0, 3);
  const hazard = all
    .filter((p) => !momentum.includes(p) && p.volumeUsd.h1 > 500)
    .sort((a, b) => a.priceChange.h1 - b.priceChange.h1)
    .slice(0, 1);

  const focus = await enrichPools([...momentum, ...hazard]);
  // keep the whole scanned universe: the brain decides on the enriched focus set, the funnel counts all
  const rest = all.filter((p) => !focus.some((f) => f.poolAddress === p.poolAddress));

  return {
    mode: "live",
    source: "live",
    capturedAt: new Date().toISOString(),
    // focus pools first (enriched); the rest feed the funnel counters and the tape
    pools: [...focus, ...rest],
    categories,
  };
}

let cache: { at: number; snap: MarketSnapshot } | null = null;
let inflight: Promise<MarketSnapshot> | null = null;

export async function fetchSolanaPitSnapshot(mode: PitMode): Promise<MarketSnapshot> {
  if (mode === "replay-pump") return { ...PUMP_FIXTURE, source: "fixture", catalysts: sampleCatalysts() };
  if (mode === "replay-rug") return { ...RUG_FIXTURE, source: "fixture" };

  if (cache && Date.now() - cache.at < TTL) return { ...cache.snap, source: "cache" };
  inflight ??= buildLiveSnapshot()
    .then((snap) => {
      cache = { at: Date.now(), snap };
      return snap;
    })
    .finally(() => {
      inflight = null;
    });

  try {
    return await inflight;
  } catch (err) {
    console.warn("[coingecko] live snapshot failed:", (err as Error).message);
    if (cache) return { ...cache.snap, source: "stale" };
    return { ...PUMP_FIXTURE, mode: "live", source: "fixture", catalysts: sampleCatalysts() };
  }
}

// ---------------------------------------------------------------------------
// Token prices for TP/SL ticks (batched, 10s cache per address set)
// ---------------------------------------------------------------------------

interface RawTokenPrices {
  data: { attributes: { token_prices: Record<string, string | null> } };
}
const priceCache = new Map<string, { at: number; price: number }>();

/** USD prices by Solana mint via /onchain/simple/networks/solana/token_price/{addresses}. */
export async function fetchTokenPrices(addresses: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const stale = addresses.filter((a) => {
    const c = priceCache.get(a);
    if (c && Date.now() - c.at < 4_000) { // TP/SL monitor polls every 5s
      out[a] = c.price;
      return false;
    }
    return true;
  });
  for (let i = 0; i < stale.length; i += 30) {
    const chunk = stale.slice(i, i + 30);
    const raw = await cg<RawTokenPrices>(`/onchain/simple/networks/${NETWORK}/token_price/${chunk.join(",")}`);
    for (const [addr, v] of Object.entries(raw.data.attributes.token_prices)) {
      const price = n(v);
      priceCache.set(addr, { at: Date.now(), price });
      out[addr] = price;
    }
  }
  return out;
}
