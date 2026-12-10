import words from "./words.json";

export const FPS = 60;
/** Where each narration file starts on the timeline (seconds). The file lengths are measured from the audio itself. */
export const SEG = { v1: 0, v2: 17.0, v3: 37.6, v4: 96.0, v5: 153.4, v6: 187.1 } as const;
export const DUR = { v1: 16.51, v2: 20.27, v3: 58.2, v4: 56.84, v5: 33.49, v6: 12.12 } as const;
export const TOTAL_S = SEG.v6 + DUR.v6 + 2.4;
export const TOTAL_FRAMES = Math.round(TOTAL_S * FPS);
export type Seg = keyof typeof SEG;
export const f = (s: number) => Math.round(s * FPS);

type W = { w: string; s: number; e: number };
const all = words as unknown as Record<string, { dur: number; words: W[] }>;

/** Time (seconds, relative to the segment) of the first spoken word that matches `re`, at or after `after`. Falls back to `after`. */
export function wt(seg: Seg, re: RegExp, after = 0): number {
  const hit = all[seg].words.find((x) => x.s >= after - 0.05 && re.test(x.w));
  return hit ? hit.s : after;
}
