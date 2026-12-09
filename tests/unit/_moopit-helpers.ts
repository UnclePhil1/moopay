import { fetchSolanaPitSnapshot, type MarketSnapshot } from "../../src/features/moopit/server/coingecko.js";

/**
 * The captured pump snapshot with OMNI's top-10 share set to a clean 30%. The capture says 37.8%, which the full-size entry
 * gate (35%) now turns into a scout-probe case; these tests are about full-size entries, exits and accounting.
 */
export async function cleanPump(): Promise<MarketSnapshot> {
  const snap = await fetchSolanaPitSnapshot("replay-pump");
  return { ...snap, pools: snap.pools.map((p) => (p.symbol === "OMNI" ? { ...p, risk: { ...p.risk!, top10HolderPct: 30 } } : p)) };
}
