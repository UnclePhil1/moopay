/**
 * Wallet-flow heuristics over CoinGecko onchain trades. Pure: no network, no clock unless passed in, so tests pin them.
 *
 *  - smart money: top traders (token `top_traders`, Analyst plan) with positive realised PnL who sold less than 85% of what
 *    they bought (accumulating, not round-tripping) AND made a recent buy of $500 or more in the pool's trades.
 *  - wash trading: in the last 50 trades, fewer than 3 wallets that flip buy/sell within 60 seconds supply more than 75% of
 *    the buy volume.
 *  - whale buys: a wallet's net USD bought in a pool's recent trades, so a user's tracked wallets can be matched.
 *
 * Endpoints (docs.coingecko.com, checked 2026-12-07):
 *   GET /onchain/networks/solana/pools/{pool}/trades                 trade rows: tx_from_address, kind, volume_in_usd, block_timestamp
 *   GET /onchain/networks/solana/tokens/{token}/top_traders?traders= Analyst+; BY TOKEN, not pool
 *   GET /onchain/networks/solana/wallets/{address}/trades            Analyst+; pool_address, kind, from/to token, volume_in_usd
 */

export interface FlowSignal {
  tradesSeen: number;
  smartMoneyCount: number;
  smartWallets: string[];
  isWashTraded: boolean;
  /** % of the last-50-trades buy volume that came from the looping wallets (0 when not wash traded or no data). */
  washPct: number;
  washWallets: number;
  /** Wallets that net-bought in the recent trades, biggest first (max 25). */
  netBuyers: { address: string; netUsd: number }[];
}

export interface RawTrade {
  attributes: { tx_from_address: string; kind: string; volume_in_usd: string | number | null; block_timestamp: string };
}
export interface RawTraderRow {
  address: string;
  realized_pnl_usd: string | number | null;
  total_buy_usd: string | number | null;
  total_sell_usd: string | number | null;
}

const num = (v: unknown): number => {
  const x = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(x) ? x : 0;
};

export const SMART_MIN_BUY_USD = 500;
export const SMART_MAX_SELL_TO_BUY = 0.85;
export const WASH_WINDOW_TRADES = 50;
export const WASH_PAIR_SECONDS = 60;
export const WASH_BUY_SHARE = 0.75;
export const WASH_MAX_WALLETS = 3;
/** Fewer trades than this is too thin to call anything wash trading. */
export const WASH_MIN_TRADES = 20;

interface Trade { who: string; buy: boolean; usd: number; t: number }

function parse(trades: RawTrade[]): Trade[] {
  const out: Trade[] = [];
  for (const r of trades) {
    const a = r?.attributes;
    if (!a?.tx_from_address || (a.kind !== "buy" && a.kind !== "sell")) continue;
    const t = Date.parse(a.block_timestamp);
    if (!Number.isFinite(t)) continue;
    out.push({ who: a.tx_from_address, buy: a.kind === "buy", usd: num(a.volume_in_usd), t });
  }
  return out.sort((x, y) => y.t - x.t); // newest first
}

/** Wash check over the newest 50 trades. */
export function washCheck(trades: Trade[]): { isWashTraded: boolean; washPct: number; washWallets: number } {
  const win = trades.slice(0, WASH_WINDOW_TRADES);
  const none = { isWashTraded: false, washPct: 0, washWallets: 0 };
  if (win.length < WASH_MIN_TRADES) return none;
  const by = new Map<string, Trade[]>();
  for (const t of win) by.set(t.who, [...(by.get(t.who) ?? []), t]);
  const buyTotal = win.reduce((s, t) => s + (t.buy ? t.usd : 0), 0);
  if (buyTotal <= 0) return none;
  const looping: string[] = [];
  for (const [who, ts] of by) {
    if (ts.length < 4) continue;
    const buys = ts.filter((t) => t.buy), sells = ts.filter((t) => !t.buy);
    const flips = buys.some((b) => sells.some((s) => Math.abs(b.t - s.t) <= WASH_PAIR_SECONDS * 1000));
    if (buys.length >= 2 && sells.length >= 2 && flips) looping.push(who);
  }
  if (!looping.length || looping.length >= WASH_MAX_WALLETS) return none;
  const loopBuy = win.reduce((s, t) => s + (t.buy && looping.includes(t.who) ? t.usd : 0), 0);
  const share = loopBuy / buyTotal;
  return share > WASH_BUY_SHARE ? { isWashTraded: true, washPct: Math.round(share * 100), washWallets: looping.length } : none;
}

export function analyzeFlow(rawTrades: RawTrade[] | null, traders: RawTraderRow[] | null): FlowSignal {
  const trades = rawTrades ? parse(rawTrades) : [];
  const wash = washCheck(trades);

  const net = new Map<string, number>();
  const bigBuyers = new Set<string>();
  for (const t of trades) {
    net.set(t.who, (net.get(t.who) ?? 0) + (t.buy ? t.usd : -t.usd));
    if (t.buy && t.usd >= SMART_MIN_BUY_USD) bigBuyers.add(t.who);
  }
  const smart = new Set<string>();
  for (const w of traders ?? []) {
    const buy = num(w.total_buy_usd), sell = num(w.total_sell_usd);
    if (num(w.realized_pnl_usd) > 0 && buy > 0 && sell / buy < SMART_MAX_SELL_TO_BUY && bigBuyers.has(w.address)) smart.add(w.address);
  }
  return {
    tradesSeen: trades.length,
    smartMoneyCount: smart.size,
    smartWallets: [...smart],
    ...wash,
    netBuyers: [...net.entries()]
      .filter(([, usd]) => usd > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([address, netUsd]) => ({ address, netUsd: Math.round(netUsd) })),
  };
}

// ---- tracked wallets (wallet trades endpoint) -------------------------------

export interface RawWalletTrade {
  attributes: {
    pool_address: string;
    kind: string;
    from_token_address: string;
    to_token_address: string;
    volume_in_usd: string | number | null;
    block_timestamp: string;
  };
}

export interface WhaleBuy {
  address: string;
  tokenAddress: string;
  poolAddress: string;
  /** Net USD bought of this token within the lookback. */
  netUsd: number;
  at: number;
}

/** Quote assets: buying these is not a memecoin entry. */
const QUOTES = new Set([
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
]);
export const WHALE_MIN_NET_USD = 300;
export const WHALE_LOOKBACK_MS = 30 * 60_000;

/** Net buys per token for one wallet over the lookback, only those at or above the bar. */
export function whaleBuysFrom(address: string, trades: RawWalletTrade[], now = Date.now()): WhaleBuy[] {
  const by = new Map<string, WhaleBuy>();
  for (const r of trades) {
    const a = r?.attributes;
    const at = Date.parse(a?.block_timestamp ?? "");
    if (!a || !Number.isFinite(at) || now - at > WHALE_LOOKBACK_MS) continue;
    const buy = a.kind === "buy";
    const token = buy ? a.to_token_address : a.from_token_address;
    if (!token || QUOTES.has(token)) continue;
    const cur = by.get(token) ?? { address, tokenAddress: token, poolAddress: a.pool_address, netUsd: 0, at: 0 };
    cur.netUsd += (buy ? 1 : -1) * num(a.volume_in_usd);
    if (buy) { cur.at = Math.max(cur.at, at); cur.poolAddress = a.pool_address; }
    by.set(token, cur);
  }
  return [...by.values()].filter((w) => w.netUsd >= WHALE_MIN_NET_USD).map((w) => ({ ...w, netUsd: Math.round(w.netUsd) }));
}
