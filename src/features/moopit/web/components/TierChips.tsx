/**
 * The sizing and catalyst pills shown on the floor bubble, the dock and the positions drawer:
 *   SCOUT PROBE (30%)    amber: Ironclad took a reduced entry on mixed signals
 *   FULL CONVICTION (100%) emerald: a clean breakout at the whole configured size
 *   NEWS CATALYST        blue: a fresh headline or CoinGecko trending term triggered the call
 */
import type { SizeTier } from "../../shared/personas";

export const TIER_LABEL: Record<SizeTier, string> = { SCOUT: "SCOUT PROBE (30%)", FULL: "FULL CONVICTION (100%)" };
export const NEWS_LABEL = "NEWS CATALYST";

const CLS = {
  SCOUT: "border-amber-300/50 bg-amber-300/10 text-amber-200",
  FULL: "border-emerald-300/50 bg-emerald-300/10 text-emerald-200",
  NEWS: "border-sky-300/50 bg-sky-300/10 text-sky-200",
};

/** Badges the pills already say, so the generic badge chip is not drawn twice. */
export const isTierBadge = (badge?: string) => !!badge && (badge.includes("SCOUT PROBE") || badge.includes("NEWS CATALYST"));

export default function TierChips({ tier, news, className = "" }: { tier?: SizeTier; news?: boolean; className?: string }) {
  if (!tier && !news) return null;
  return (
    <>
      {tier && <span className={`rounded border px-1.5 py-0.5 ${CLS[tier]} ${className}`}>{TIER_LABEL[tier]}</span>}
      {news && <span className={`rounded border px-1.5 py-0.5 ${CLS.NEWS} ${className}`}>{NEWS_LABEL}</span>}
    </>
  );
}
