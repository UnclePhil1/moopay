/**
 * News radar: the catalysts Macro reads. Two sources, both cached for 30s and never allowed to slow the trading loop:
 *   - CoinGecko /search/trending: what retail is searching right now (coins + categories), ahead of DEX liquidity.
 *   - Crypto headlines: Cointelegraph and Decrypt RSS (no key), plus CryptoPanic when CRYPTOPANIC_API_KEY is set.
 * Each source has its own 2s timeout; one failing never takes the others down. The brain asks `catalystsNow()`, which answers
 * from the cache at once and refreshes in the background, so a slow feed costs nothing. Pure parsing and matching are exported
 * so tests pin them.
 */
import type { NewsPill, NewsRef } from "../shared/personas.js";
import type { PoolSignal } from "./coingecko.js";

export const NEWS_TTL_MS = 30_000;
export const NEWS_SOURCE_TIMEOUT_MS = 2_000;
/** A headline older than this is history, not a catalyst. */
export const NEWS_FRESH_MIN = 60;
export const NEWS_NET_BUYER_RATIO = 1.15;

export interface NewsItem {
  title: string;
  source: string;
  /** ms since epoch. */
  publishedAt: number;
  /** $TICKERS and (TICKERS) found in the headline, upper case. */
  tickers: string[];
  /** Narrative words found in the headline (AI, AGENT, RWA ...), upper case. */
  keywords: string[];
}

export interface TrendingTerm {
  kind: "coin" | "category";
  name: string;
  symbol?: string;
  /** 0 = hottest. */
  rank: number;
}

export interface CatalystSnapshot {
  items: NewsItem[];
  trending: TrendingTerm[];
  fetchedAt: number;
  source: "live" | "cache" | "fixture" | "none";
}

export const EMPTY_CATALYSTS: CatalystSnapshot = { items: [], trending: [], fetchedAt: 0, source: "none" };

// ---------------------------------------------------------------------------
// Entity extraction
// ---------------------------------------------------------------------------

/** Narrative words worth tracking. The first group is specific enough to match a token; the second only colours the headline. */
const SPECIFIC_NARRATIVES = ["AI", "AGENT", "AGENTS", "SEEKER", "RWA", "DEPIN", "DEFI", "GAMING", "PERPS", "TOKENIZED"];
const GENERIC_NARRATIVES = ["SOLANA", "MEME", "ETF", "BOT", "BITCOIN", "ETHEREUM"];
const NARRATIVE_RX = new RegExp(`\\b(${[...SPECIFIC_NARRATIVES, ...GENERIC_NARRATIVES].join("|")})\\b`, "gi");
const SPECIFIC = new Set(SPECIFIC_NARRATIVES);

/** Majors move on news every day and their Solana pools are wrapped clones: never a catalyst for a long-tail entry. */
const MAJORS = new Set(["BTC", "ETH", "SOL", "USDC", "USDT", "XRP", "BNB", "DOGE", "ADA", "TON", "TRX", "AVAX", "LINK", "WBTC", "WETH", "STETH", "DAI", "SUI", "DOT"]);

/** Words that are also token names but say nothing when they appear in a headline. */
const STOPWORDS = new Set(["THE", "AND", "FOR", "NEW", "ALL", "ONE", "CAN", "NOT", "USD", "SEC", "CEO", "NFT", "ICO", "DAO", "API", "COIN", "TOKEN", "CRYPTO", "MARKET", "PRICE"]);

export function extractEntities(title: string): { tickers: string[]; keywords: string[] } {
  const tickers = new Set<string>();
  for (const m of title.matchAll(/\$([A-Za-z][A-Za-z0-9]{1,9})\b/g)) tickers.add(m[1]!.toUpperCase());
  for (const m of title.matchAll(/\(([A-Z][A-Z0-9]{1,9})\)/g)) tickers.add(m[1]!);
  const keywords = new Set<string>();
  for (const m of title.matchAll(NARRATIVE_RX)) keywords.add(m[1]!.toUpperCase());
  return { tickers: [...tickers], keywords: [...keywords] };
}

export function toItem(title: string, source: string, publishedAt: number): NewsItem | null {
  const t = title.replace(/\s+/g, " ").trim();
  if (!t || !Number.isFinite(publishedAt)) return null;
  return { title: t.slice(0, 200), source, publishedAt, ...extractEntities(t) };
}

// ---------------------------------------------------------------------------
// Parsers (no dependencies: the feeds are small and regular)
// ---------------------------------------------------------------------------

const unescapeXml = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'");

export function parseRss(xml: string, source: string, limit = 30): NewsItem[] {
  const out: NewsItem[] = [];
  for (const block of xml.split(/<item[\s>]/i).slice(1, limit + 1)) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1];
    const date = /<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1];
    if (!title || !date) continue;
    const item = toItem(unescapeXml(title), source, Date.parse(unescapeXml(date).trim()));
    if (item) out.push(item);
  }
  return out;
}

interface RawCryptoPanic { results?: { title?: string; published_at?: string; source?: { title?: string }; currencies?: { code?: string }[] }[] }

export function parseCryptoPanic(raw: RawCryptoPanic, limit = 30): NewsItem[] {
  const out: NewsItem[] = [];
  for (const r of (raw.results ?? []).slice(0, limit)) {
    const item = toItem(r.title ?? "", "CryptoPanic", Date.parse(r.published_at ?? ""));
    if (!item) continue;
    for (const c of r.currencies ?? []) if (c.code && !item.tickers.includes(c.code.toUpperCase())) item.tickers.push(c.code.toUpperCase());
    out.push(item);
  }
  return out;
}

interface RawTrending {
  coins?: { item?: { name?: string; symbol?: string; score?: number } }[];
  categories?: { name?: string }[];
}

export function parseTrending(raw: RawTrending): TrendingTerm[] {
  const out: TrendingTerm[] = [];
  (raw.coins ?? []).forEach((c, i) => {
    const it = c.item;
    if (it?.name && it.symbol) out.push({ kind: "coin", name: it.name, symbol: it.symbol.toUpperCase(), rank: typeof it.score === "number" ? it.score : i });
  });
  (raw.categories ?? []).forEach((c, i) => { if (c.name) out.push({ kind: "category", name: c.name, rank: i }); });
  return out;
}

// ---------------------------------------------------------------------------
// Fetching: per-source timeout, allSettled, stale-while-revalidate
// ---------------------------------------------------------------------------

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 MooPit", accept: "*/*", ...headers }, cache: "no-store", signal: AbortSignal.timeout(NEWS_SOURCE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  return res;
}

function coingeckoHeaders(): { base: string; headers: Record<string, string> } {
  const key = process.env.COINGECKO_API_KEY;
  if (key && (process.env.COINGECKO_API_PLAN ?? "demo").toLowerCase() === "pro") return { base: "https://pro-api.coingecko.com/api/v3", headers: { "x-cg-pro-api-key": key } };
  return { base: "https://api.coingecko.com/api/v3", headers: key ? { "x-cg-demo-api-key": key } : {} };
}

const RSS_FEEDS: [string, string][] = [
  ["Cointelegraph", "https://cointelegraph.com/rss"],
  ["Decrypt", "https://decrypt.co/feed"],
];

export async function fetchCatalystsLive(now = Date.now()): Promise<CatalystSnapshot> {
  const cg = coingeckoHeaders();
  const jobs: Promise<NewsItem[] | TrendingTerm[]>[] = [
    get(`${cg.base}/search/trending`, cg.headers).then(async (r) => parseTrending((await r.json()) as RawTrending)),
    ...RSS_FEEDS.map(([name, url]) => get(url).then(async (r) => parseRss(await r.text(), name))),
  ];
  const key = process.env.CRYPTOPANIC_API_KEY?.trim();
  if (key) jobs.push(get(`https://cryptopanic.com/api/v1/posts/?auth_token=${encodeURIComponent(key)}&public=true&kind=news`).then(async (r) => parseCryptoPanic((await r.json()) as RawCryptoPanic)));
  const settled = await Promise.allSettled(jobs);
  const trending: TrendingTerm[] = [], items: NewsItem[] = [];
  let ok = 0;
  settled.forEach((s, i) => {
    if (s.status !== "fulfilled") return;
    ok++;
    if (i === 0) trending.push(...(s.value as TrendingTerm[]));
    else items.push(...(s.value as NewsItem[]));
  });
  if (!ok) throw new Error("no catalyst source answered");
  const fresh = items.filter((it) => now - it.publishedAt < 6 * 3_600_000 && it.publishedAt <= now + 5 * 60_000).sort((a, b) => b.publishedAt - a.publishedAt).slice(0, 80);
  return { items: fresh, trending, fetchedAt: now, source: "live" };
}

let cache: CatalystSnapshot | null = null;
let refreshing: Promise<void> | null = null;

function refresh(fetcher: () => Promise<CatalystSnapshot>): void {
  refreshing ??= fetcher()
    .then((snap) => { cache = snap; })
    .catch((e) => console.warn("[newsradar] refresh failed:", e instanceof Error ? e.message : typeof e))
    .finally(() => { refreshing = null; });
}

/**
 * What the brain reads. Answers from memory immediately (stale is fine: a 30s-old headline is still a headline) and refreshes in
 * the background when the cache is older than 30s. Never throws, never waits on the network.
 */
export function catalystsNow(now = Date.now(), fetcher: () => Promise<CatalystSnapshot> = () => fetchCatalystsLive()): CatalystSnapshot {
  if (!cache || now - cache.fetchedAt >= NEWS_TTL_MS) refresh(fetcher);
  return cache ? { ...cache, source: now - cache.fetchedAt < NEWS_TTL_MS ? "live" : "cache" } : EMPTY_CATALYSTS;
}

/** Test hook. */
export function resetNewsCache(): void { cache = null; refreshing = null; }

// ---------------------------------------------------------------------------
// Matching a pool to a catalyst
// ---------------------------------------------------------------------------

export interface NewsMatch extends NewsRef {
  /** Net buyers right now: buys5m > sells5m * 1.15. */
  netBuyers: boolean;
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const ageMin = (it: NewsItem, now: number) => Math.max(0, Math.round((now - it.publishedAt) / 60_000));
const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The token name from "Name / SOL" pair names. */
const tokenName = (p: PoolSignal) => p.name.split("/")[0]!.trim();

export const netBuyerPressure = (p: PoolSignal): boolean => !!p.txM5 && p.txM5.buys > p.txM5.sells * NEWS_NET_BUYER_RATIO;

/** The freshest reason a pool is in the news right now, or null. Pure. */
export function matchCatalyst(p: PoolSignal, snap: CatalystSnapshot | undefined, now = Date.now()): NewsMatch | null {
  if (!snap || (!snap.items.length && !snap.trending.length)) return null;
  const sym = norm(p.symbol);
  if (sym.length < 2 || MAJORS.has(sym)) return null;
  const name = tokenName(p);
  const nameOk = norm(name).length >= 4 && !STOPWORDS.has(norm(name)) && !MAJORS.has(norm(name));
  const nameRx = nameOk ? new RegExp(`(^|[^A-Za-z0-9])${escapeRx(name)}($|[^A-Za-z0-9])`, "i") : null;
  const words = new Set([...name.toUpperCase().split(/[^A-Z0-9]+/), ...(p.risk?.categories ?? []).flatMap((c) => c.toUpperCase().split(/[^A-Z0-9]+/))].filter(Boolean));
  const netBuyers = netBuyerPressure(p);

  const fresh = snap.items.filter((it) => now - it.publishedAt <= NEWS_FRESH_MIN * 60_000 && it.publishedAt <= now + 5 * 60_000).sort((a, b) => b.publishedAt - a.publishedAt);
  const byTicker = fresh.find((it) => !STOPWORDS.has(sym) && sym.length >= 3 && it.tickers.includes(sym));
  if (byTicker) return { kind: "ticker", headline: byTicker.title, source: byTicker.source, ageMin: ageMin(byTicker, now), netBuyers };
  const byName = nameRx && fresh.find((it) => nameRx.test(it.title));
  if (byName) return { kind: "name", headline: byName.title, source: byName.source, ageMin: ageMin(byName, now), netBuyers };

  const trend = snap.trending.find((t) => (t.kind === "coin" && ((t.symbol && norm(t.symbol) === sym && sym.length >= 3) || (nameOk && norm(t.name) === norm(name)))));
  if (trend) return { kind: "trending", headline: `CoinGecko trending #${trend.rank + 1}: ${trend.name}`, source: "CoinGecko trending", ageMin: null, netBuyers };

  const narrative = fresh.find((it) => it.keywords.some((k) => SPECIFIC.has(k) && words.has(k)));
  if (narrative) return { kind: "narrative", headline: narrative.title, source: narrative.source, ageMin: ageMin(narrative, now), netBuyers };
  const catTrend = snap.trending.find((t) => t.kind === "category" && t.name.toUpperCase().split(/[^A-Z0-9]+/).some((w) => SPECIFIC.has(w) && words.has(w)));
  if (catTrend) return { kind: "narrative", headline: `CoinGecko trending category: ${catTrend.name}`, source: "CoinGecko trending", ageMin: null, netBuyers };
  return null;
}

// ---------------------------------------------------------------------------
// Fake-clone protection
// ---------------------------------------------------------------------------

export const CANONICAL_MAX_TOP10_PCT = 45;

/**
 * Breaking news spawns copycat tokens with the same ticker. Among pools that share a normalised symbol with a headline ticker or
 * a trending coin, only the canonical one may trade: most liquidity, then the oldest pool, with top holders at or under 45%.
 * Returns the pool addresses to veto (every copycat, and every pool of that ticker if none qualifies as canonical).
 */
export function copycatVetoes(pools: PoolSignal[], snap: CatalystSnapshot | undefined, now = Date.now()): Set<string> {
  const vetoed = new Set<string>();
  if (!snap) return vetoed;
  const hot = new Set<string>([
    ...snap.items.filter((it) => now - it.publishedAt <= NEWS_FRESH_MIN * 60_000).flatMap((it) => it.tickers.map(norm)),
    ...snap.trending.filter((t) => t.kind === "coin" && t.symbol).map((t) => norm(t.symbol!)),
  ]);
  const groups = new Map<string, PoolSignal[]>();
  for (const p of pools) {
    const k = norm(p.symbol);
    if (hot.has(k) && !MAJORS.has(k)) groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const canonical = [...group]
      .sort((a, b) => b.liquidityUsd - a.liquidityUsd || b.ageMinutes - a.ageMinutes)
      .find((p) => p.risk?.top10HolderPct != null && p.risk.top10HolderPct <= CANONICAL_MAX_TOP10_PCT);
    for (const p of group) if (p !== canonical) vetoed.add(p.poolAddress);
  }
  return vetoed;
}

/** The newest few headlines for the ticker pill, freshest first. Trending terms fill in when no headline is fresh. */
export function newsPills(snap: CatalystSnapshot | undefined, now = Date.now(), n = 3): NewsPill[] {
  if (!snap) return [];
  const pills: NewsPill[] = snap.items
    .filter((it) => now - it.publishedAt <= NEWS_FRESH_MIN * 60_000)
    .sort((a, b) => b.publishedAt - a.publishedAt)
    .slice(0, n)
    .map((it) => ({ headline: it.title, source: it.source, ageMin: ageMin(it, now) }));
  if (pills.length < n) {
    for (const t of snap.trending.filter((x) => x.kind === "coin").slice(0, n - pills.length)) pills.push({ headline: `Trending on CoinGecko: ${t.name} (${t.symbol})`, source: "CoinGecko", ageMin: null });
  }
  return pills;
}

/** Four breaking-news events for REPLAY and offline runs, timed relative to `now` so they always read as fresh. */
export function sampleCatalysts(now = Date.now()): CatalystSnapshot {
  const at = (min: number) => now - min * 60_000;
  const mk = (t: string, source: string, min: number) => toItem(t, source, at(min))!;
  return {
    source: "fixture",
    fetchedAt: now,
    trending: [{ kind: "coin", name: "Omnipair", symbol: "OMNI", rank: 2 }, { kind: "category", name: "AI Agents", rank: 0 }],
    items: [
      mk("Omnipair ($OMNI) opens AI agent liquidity vaults on Solana as agent volume jumps", "Sample wire", 9),
      mk("Solana Seeker holders get a new airdrop window as RWA pilots go live", "Sample wire", 24),
      mk("Memecoin copycats of $QEPE flood Solana minutes after the original goes viral", "Sample wire", 31),
      mk("Spot Solana ETF filing amended, issuers cite faster approval path", "Sample wire", 47),
    ],
  };
}
