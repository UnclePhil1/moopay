/**
 * Candle check before an entry. The pool snapshot says a token is moving; the 5-minute candles say whether the move is
 * still alive or already over. Pure: candles in, a verdict and the numbers behind it out, so the ledger can show its proof.
 */

/** [unix seconds, open, high, low, close, volume], as CoinGecko's OHLCV endpoints return them. */
export type Candle = [number, number, number, number, number, number];

export interface CandleVerdict {
  ok: boolean;
  /** Why it was refused, in plain words (empty when ok). */
  reasons: string[];
  /** The numbers the verdict rests on, always filled so approvals show their proof too. */
  notes: string[];
}

const MAX_DROP_FROM_PEAK_PCT = 25;
const MIN_CANDLES = 6;

/** Oldest first, only well-formed candles. CoinGecko returns newest first. */
export function cleanCandles(raw: unknown): Candle[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is number[] => Array.isArray(c) && c.length >= 6 && c.slice(0, 6).every((x) => typeof x === "number" && Number.isFinite(x)))
    .map((c) => [c[0]!, c[1]!, c[2]!, c[3]!, c[4]!, c[5]!] as Candle)
    .sort((a, b) => a[0] - b[0]);
}

export function ohlcvVerdict(candles: Candle[]): CandleVerdict {
  if (candles.length < MIN_CANDLES) return { ok: false, reasons: [`only ${candles.length} candles of history, cannot confirm the move`], notes: [] };
  const last = candles[candles.length - 1]!;
  const price = last[4];
  const peak = Math.max(...candles.map((c) => c[2]));
  const drop = peak > 0 ? ((peak - price) / peak) * 100 : 0;
  const first = candles[0]![1];
  const change = first > 0 ? ((price / first) - 1) * 100 : 0;
  const tail = candles.slice(-3);
  const reds = tail.filter((c) => c[4] < c[1]).length;
  const recent = candles.slice(-2).reduce((s, c) => s + c[5], 0) / 2;
  const before = candles.slice(-4, -2).reduce((s, c) => s + c[5], 0) / 2;
  const greens = candles.slice(-6).filter((c) => c[4] >= c[1]).length;

  const notes = [
    `${candles.length} x 5m candles: ${change >= 0 ? "+" : ""}${change.toFixed(1)}% over the window, ${greens} of the last 6 green`,
    `price is ${drop.toFixed(1)}% below the window high`,
  ];
  const reasons: string[] = [];
  if (drop > MAX_DROP_FROM_PEAK_PCT) reasons.push(`already ${drop.toFixed(0)}% below its high in this window: the pump has faded`);
  if (reds === 3) reasons.push("three red 5m candles in a row");
  if (before > 0 && recent < before * 0.4) reasons.push(`volume fading: last two candles trade ${(recent / before * 100).toFixed(0)}% of the two before`);
  return { ok: reasons.length === 0, reasons, notes };
}
