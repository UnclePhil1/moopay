/**
 * Jupiter swap helpers (client + server safe) and Solana Action / Blink URL builders.
 *
 * Uses Jupiter's Swap API (lite-api.jup.ag/swap/v1: the successor of the
 * deprecated quote-api.jup.ag/v6, same quote/swap request and response shapes).
 * The API sends CORS headers, so the browser vault quotes and swaps directly.
 */
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const LAMPORTS_PER_SOL = 1_000_000_000;
const JUP_API = "https://lite-api.jup.ag/swap/v1";

export const DEFAULT_BUY_SLIPPAGE_BPS = 300;
export const SELL_ALL_SLIPPAGE_BPS = 250;
/** Refuse fills that move the pool more than this (paper and live). */
export const MAX_PRICE_IMPACT_PCT = 15;

/** Base58 Solana address sanity check (32-44 chars, no 0/O/I/l). */
export const isSolanaAddress = (s: string | null | undefined): s is string => !!s && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** Deep link that opens Jupiter with SOL -> token prefilled. */
export const jupiterSwapUrl = (mint: string) => `https://jup.ag/swap?sell=${SOL_MINT}&buy=${mint}`;

export interface JupiterQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
  priceImpactPct: string;
  [k: string]: unknown;
}

/** ExactIn quote. `amount` is in the input token's atomic units (lamports for SOL). */
export async function getQuote(inputMint: string, outputMint: string, amount: bigint | string, slippageBps = DEFAULT_BUY_SLIPPAGE_BPS) {
  const q = new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: String(slippageBps) });
  const res = await fetch(`${JUP_API}/quote?${q}`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`Jupiter quote ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return (await res.json()) as JupiterQuote;
}

export const buyQuote = (mint: string, sol: number, slippageBps = DEFAULT_BUY_SLIPPAGE_BPS) =>
  getQuote(SOL_MINT, mint, BigInt(Math.floor(sol * LAMPORTS_PER_SOL)), slippageBps);

export const sellQuote = (mint: string, tokenAtomic: string, slippageBps = SELL_ALL_SLIPPAGE_BPS) =>
  getQuote(mint, SOL_MINT, tokenAtomic, slippageBps);

export const priceImpact = (q: JupiterQuote) => Math.abs(parseFloat(q.priceImpactPct) * 100) || 0;

/** Base64 unsigned VersionedTransaction for `userPublicKey` to sign. */
export async function swapTransaction(quoteResponse: JupiterQuote, userPublicKey: string) {
  const res = await fetch(`${JUP_API}/swap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ quoteResponse, userPublicKey, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: "auto" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Jupiter swap ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return ((await res.json()) as { swapTransaction: string }).swapTransaction;
}

/** One call: quote SOL -> token and build the swap tx (used by the Blink POST). */
export async function buildBuyTransaction(mint: string, sol: number, userPublicKey: string) {
  return swapTransaction(await buyQuote(mint, sol), userPublicKey);
}

// ---------------------------------------------------------------------------
// Blinks
// ---------------------------------------------------------------------------

export interface BlinkParams {
  token: string;
  symbol: string;
  decision: string;
  agent: string;
  headline: string;
}

export function actionUrl(origin: string, p: BlinkParams, apiPath = "/moopit/api/actions/trade") {
  const u = new URL(apiPath, origin);
  for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
  return u.toString();
}

/** dial.to unfurls any Solana Action URL into an interactive card. */
export const blinkUrl = (origin: string, p: BlinkParams) => `https://dial.to/?action=${encodeURIComponent(`solana-action:${actionUrl(origin, p)}`)}`;
