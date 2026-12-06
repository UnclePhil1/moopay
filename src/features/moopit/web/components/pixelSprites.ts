/**
 * Procedural pixel-art trader sprites (no external images).
 *
 * Each trader is painted at 32x60 art pixels into an offscreen canvas with
 * 3-tone shading (light from the left), then outlined 1px like classic sprite
 * art. PitCanvas uploads the canvases as nearest-neighbour textures.
 *   body  : head + torso + legs, two variants (mouth closed / open shouting)
 *   arms  : separate 10x30 canvases so they can swing from the shoulder
 */
import type { AgentId, AgentPersona } from "../../shared/personas";

export const SW = 32;
export const SH = 60;
export const AW = 10;
export const AH = 30;
/** Shoulder pivots in art pixels (back, front) per trader. */
export const SHOULDERS: Record<AgentId, { back: number; front: number; y: number }> = {
  viper: { back: 7, front: 25, y: 24 },
  ironclad: { back: 5, front: 27, y: 23 },
  macro: { back: 8, front: 24, y: 24 },
  bell: { back: 8, front: 24, y: 24 },
};

type Rect = (x: number, y: number, w: number, h: number, c: string) => void;

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  const r: Rect = (x, y, ww, hh, col) => {
    ctx.fillStyle = col;
    ctx.fillRect(x, y, ww, hh);
  };
  return { c, ctx, r };
}

/** 1px dark outline around every opaque pixel. */
function outline(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.getImageData(0, 0, w, h);
  const a = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : img.data[(y * w + x) * 4 + 3]);
  ctx.fillStyle = "#06070b";
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (!a(x, y) && (a(x - 1, y) || a(x + 1, y) || a(x, y - 1) || a(x, y + 1))) ctx.fillRect(x, y, 1, 1);
}

// ---------------------------------------------------------------------------
// Shared face parts
// ---------------------------------------------------------------------------

interface Face {
  skin: string;
  shade: string;
  brow: string;
  x: number; // head left
  w: number; // head width
  top: number;
}

function head(r: Rect, f: Face) {
  const { x, w, top } = f;
  r(x, top, w, 15, f.skin);
  r(x + 1, top + 15, w - 2, 1, f.skin); // jaw
  r(x + w - 3, top + 2, 3, 13, f.shade);
  r(x - 1, top + 6, 1, 4, f.skin); // ears
  r(x + w, top + 6, 1, 4, f.shade);
}

function eyes(r: Rect, f: Face, lx: number, rx: number, y: number, angry = false) {
  r(lx, y, 3, 2, "#f8fafc");
  r(lx + 1, y, 2, 2, "#0b0b0b");
  r(rx, y, 3, 2, "#f8fafc");
  r(rx + 1, y, 2, 2, "#0b0b0b");
  if (angry) {
    r(lx, y - 2, 3, 1, f.brow);
    r(lx + 2, y - 1, 1, 1, f.brow);
    r(rx, y - 2, 3, 1, f.brow);
    r(rx, y - 1, 1, 1, f.brow);
  } else {
    r(lx, y - 2, 3, 1, f.brow);
    r(rx, y - 2, 3, 1, f.brow);
  }
}

function mouth(r: Rect, x: number, y: number, open: boolean, w = 5) {
  if (open) {
    r(x, y - 1, w, 4, "#3f0a0a");
    r(x, y - 1, w, 1, "#f8fafc");
    r(x + 1, y + 2, w - 2, 1, "#e11d48");
  } else r(x, y + 1, w, 1, "#6b2c22");
}

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

function viper(r: Rect, open: boolean) {
  const G = "#34f5a0", S = "#10b981", D = "#0b7a55", H = "#b6fbd9";
  const skin = "#e8b48a", shade = "#c98f68", hair = "#101217";
  // sneakers + cargo pants
  r(9, 55, 7, 4, "#e5e7eb"); r(17, 55, 7, 4, "#e5e7eb");
  r(9, 58, 7, 1, S); r(17, 58, 7, 1, S);
  r(10, 40, 5, 15, "#222733"); r(18, 40, 5, 15, "#222733");
  r(13, 40, 2, 15, "#151922"); r(21, 40, 2, 15, "#151922");
  r(10, 45, 3, 3, "#2f3645"); r(18, 45, 3, 3, "#2f3645");
  r(10, 51, 5, 1, S); r(18, 51, 5, 1, S);
  // hood bunched behind the neck
  r(8, 18, 16, 5, S); r(9, 18, 14, 2, G);
  r(14, 18, 4, 4, skin);
  // puffer hoodie, open over a black tee
  r(6, 22, 20, 20, G);
  r(21, 22, 5, 20, S);
  r(7, 23, 2, 16, H);
  for (const y of [27, 32, 37]) r(6, y, 20, 1, S);
  r(6, 40, 20, 2, D);
  r(13, 23, 6, 17, "#0f172a");
  r(13, 23, 1, 17, D); r(18, 23, 1, 17, D);
  r(14, 28, 4, 1, "#8b5cf6"); r(14, 30, 4, 1, "#22d3ee"); r(14, 32, 4, 1, "#34f5a0");
  // head
  const f: Face = { skin, shade, brow: hair, x: 10, w: 12, top: 4 };
  head(r, f);
  eyes(r, f, 12, 17, 10, true);
  r(15, 12, 2, 2, shade);
  mouth(r, 13, 15, open);
  // spiky hair
  r(9, 2, 14, 5, hair); r(9, 5, 2, 5, hair); r(21, 5, 2, 4, hair);
  for (const [x, y, h] of [[9, 0, 3], [12, -1, 4], [15, 0, 3], [18, -1, 4], [21, 1, 3]]) r(x, Math.max(0, y), 3, h, hair);
  r(12, 3, 5, 1, "#2b3040");
}

function ironclad(r: Rect, open: boolean) {
  const ST = "#a1a7b3", STH = "#e5e7eb", STD = "#6b7280", CR = "#c0262d", CRD = "#7f1d1d";
  const skin = "#c98d64", shade = "#a66d48", hair = "#2a1a10";
  // boots + greaves
  r(8, 54, 8, 5, "#2b2f38"); r(17, 54, 8, 5, "#2b2f38");
  r(9, 44, 6, 10, ST); r(18, 44, 6, 10, ST);
  r(9, 44, 2, 10, STH); r(22, 44, 2, 10, STD);
  r(9, 40, 6, 4, CR); r(18, 40, 6, 4, CR);
  r(9, 44, 6, 2, STH); r(18, 44, 6, 2, STH);
  // crimson tunic + chest plate
  r(13, 18, 7, 4, skin);
  r(6, 22, 21, 19, CR);
  r(22, 22, 5, 19, CRD);
  r(9, 24, 15, 12, ST);
  r(10, 25, 5, 2, STH);
  r(20, 24, 4, 12, STD);
  r(15, 27, 3, 6, CR); r(15, 27, 3, 1, "#fca5a5");
  r(6, 37, 21, 3, "#33363d"); r(15, 37, 3, 3, "#fbbf24");
  r(8, 40, 6, 3, ST); r(19, 40, 6, 3, ST);
  // big pauldrons
  r(2, 19, 9, 7, ST); r(3, 18, 7, 1, ST); r(3, 19, 4, 2, STH); r(2, 25, 9, 1, CR);
  r(22, 19, 9, 7, ST); r(23, 18, 7, 1, ST); r(27, 20, 4, 5, STD); r(22, 25, 9, 1, CR);
  // head with full beard
  const f: Face = { skin, shade, brow: hair, x: 10, w: 13, top: 3 };
  head(r, f);
  r(10, 2, 13, 3, hair); r(10, 4, 1, 4, hair); r(22, 4, 1, 4, hair);
  eyes(r, f, 12, 18, 9, true);
  r(12, 7, 4, 1, hair); r(18, 7, 4, 1, hair);
  r(16, 10, 2, 3, shade);
  r(10, 12, 13, 8, hair);
  r(11, 13, 2, 4, "#4a2e1c");
  r(13, 13, 7, 1, "#160c06");
  if (open) { r(14, 14, 5, 3, "#3f0a0a"); r(14, 14, 5, 1, "#f8fafc"); } else r(14, 15, 5, 1, "#5b1414");
}

function macro(r: Rect, open: boolean) {
  const J = "#3b5b8c", JS = "#24395c", JH = "#5677a8", W = "#f1f5f9";
  const skin = "#f1c7a0", shade = "#d9a37c", hair = "#d1d5db";
  r(9, 55, 7, 4, "#0b0f19"); r(17, 55, 7, 4, "#0b0f19");
  r(10, 56, 2, 1, "#475569"); r(18, 56, 2, 1, "#475569");
  r(10, 41, 5, 14, JS); r(18, 41, 5, 14, JS);
  r(12, 41, 1, 14, "#1a2a45"); r(20, 41, 1, 14, "#1a2a45");
  r(14, 18, 4, 4, skin);
  // suit jacket, shirt, tie
  r(7, 22, 18, 20, J);
  r(20, 22, 5, 20, JS);
  r(8, 23, 2, 17, JH);
  r(14, 22, 4, 7, W); r(15, 29, 2, 2, W);
  r(15, 23, 2, 10, "#0f172a"); r(15, 22, 2, 2, "#1e293b");
  r(12, 22, 2, 9, JS); r(18, 22, 2, 9, JS);
  r(16, 34, 1, 1, "#0b0b0b"); r(16, 37, 1, 1, "#0b0b0b");
  r(9, 26, 3, 2, "#e5e7eb");
  r(7, 40, 18, 2, JS);
  // head, glasses, silver side-part
  const f: Face = { skin, shade, brow: "#9ca3af", x: 10, w: 12, top: 4 };
  head(r, f);
  eyes(r, f, 12, 17, 10);
  r(11, 9, 5, 4, "#111827"); r(12, 10, 3, 2, "#bfdbfe"); r(13, 10, 1, 2, "#0b0b0b");
  r(17, 9, 5, 4, "#111827"); r(18, 10, 3, 2, "#bfdbfe"); r(19, 10, 1, 2, "#0b0b0b");
  r(16, 10, 1, 1, "#111827");
  r(15, 13, 2, 1, shade);
  mouth(r, 14, 15, open, 4);
  r(10, 2, 13, 4, hair); r(10, 5, 2, 5, hair); r(21, 5, 2, 3, hair);
  r(13, 2, 1, 3, "#9ca3af"); r(15, 2, 5, 1, "#f3f4f6");
}

function bell(r: Rect, open: boolean) {
  const V = "#e0a21b", VS = "#b45309", VH = "#fde68a", W = "#f8fafc", WS = "#d4d4d8";
  const skin = "#8d5a3b", shade = "#6e4329", hair = "#0f0f10";
  r(9, 55, 7, 4, "#0b0b0b"); r(17, 55, 7, 4, "#0b0b0b");
  r(10, 56, 2, 1, "#3f3f46"); r(18, 56, 2, 1, "#3f3f46");
  r(10, 41, 5, 14, "#1f2937"); r(18, 41, 5, 14, "#1f2937");
  r(13, 41, 2, 14, "#111827"); r(21, 41, 2, 14, "#111827");
  r(14, 18, 4, 4, skin);
  // white shirt, gold vest, dark tie
  r(7, 22, 18, 20, W);
  r(21, 22, 4, 20, WS);
  r(8, 25, 16, 16, V);
  r(20, 25, 4, 16, VS);
  r(9, 26, 2, 12, VH);
  r(15, 25, 2, 16, W);
  r(12, 22, 8, 3, W);
  r(15, 23, 2, 13, "#111827"); r(15, 22, 2, 2, "#1f2937");
  for (const y of [29, 33, 37]) r(13, y, 1, 1, "#7c2d12");
  r(9, 35, 4, 1, VS); r(19, 35, 4, 1, VS);
  r(8, 40, 16, 2, "#0b0b0b"); r(15, 40, 2, 2, "#a3a3a3");
  // head, close crop
  const f: Face = { skin, shade, brow: hair, x: 10, w: 12, top: 4 };
  head(r, f);
  eyes(r, f, 12, 17, 10);
  r(15, 12, 2, 2, shade);
  mouth(r, 13, 15, open);
  r(10, 2, 12, 4, hair); r(10, 5, 1, 4, hair); r(21, 5, 1, 4, hair);
  r(12, 2, 6, 1, "#27272a");
}

const BODY: Record<AgentId, (r: Rect, open: boolean) => void> = { viper, ironclad, macro, bell };

export function paintBody(p: AgentPersona, mouthOpen: boolean) {
  const { c, ctx, r } = canvas(SW, SH);
  BODY[p.id](r, mouthOpen);
  outline(ctx, SW, SH);
  return c;
}

// ---------------------------------------------------------------------------
// Arms (hang down from a pivot at (5, 2))
// ---------------------------------------------------------------------------

export function paintArm(p: AgentPersona, front: boolean) {
  const { c, ctx, r } = canvas(AW, AH);
  if (p.id === "viper") {
    r(2, 0, 7, 20, "#34f5a0"); r(6, 0, 3, 20, "#10b981");
    for (const y of [5, 10, 15]) r(2, y, 7, 1, "#10b981");
    r(2, 19, 7, 2, "#0b7a55");
    r(3, 21, 5, 5, "#e8b48a");
    if (front) { r(0, 23, 9, 7, "#f8fafc"); r(0, 23, 9, 2, "#10b981"); r(1, 26, 6, 1, "#64748b"); r(1, 28, 4, 1, "#64748b"); }
  }
  if (p.id === "ironclad") {
    r(2, 0, 7, 8, "#a1a7b3"); r(2, 0, 3, 8, "#e5e7eb");
    r(3, 8, 5, 6, "#c0262d");
    r(2, 14, 7, 7, "#a1a7b3"); r(6, 14, 3, 7, "#6b7280");
    r(3, 21, 5, 5, "#c98d64");
    if (front) { r(0, 19, 10, 11, "#7c4a21"); r(1, 21, 8, 8, "#fef2f2"); r(3, 19, 4, 2, "#a1a7b3"); r(2, 23, 6, 1, "#ef4444"); r(2, 25, 5, 1, "#ef4444"); r(2, 27, 6, 1, "#94a3b8"); }
  }
  if (p.id === "macro") {
    r(3, 0, 5, 19, "#3b5b8c"); r(6, 0, 2, 19, "#24395c");
    r(3, 19, 5, 2, "#f1f5f9");
    r(3, 21, 5, 5, "#f1c7a0");
  }
  if (p.id === "bell") {
    r(3, 0, 5, 13, "#f8fafc"); r(6, 0, 2, 13, "#d4d4d8");
    r(2, 12, 7, 2, "#e5e7eb");
    r(3, 14, 5, 7, "#8d5a3b"); r(6, 14, 2, 7, "#6e4329");
    r(3, 21, 5, 5, "#8d5a3b");
  }
  outline(ctx, AW, AH);
  return c;
}
