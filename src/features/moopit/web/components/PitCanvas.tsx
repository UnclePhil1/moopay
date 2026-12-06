/**
 * MOOPIT: PixiJS v8 2.5D isometric trading floor (reference topography).
 *
 * React mounts this once; Pixi's ticker then owns every frame. The page talks
 * to the stage only through PitCanvasHandle. No React state in the loop.
 *
 * Layers (inside `world`):
 *   floorLayer  slab, tiles, neon edge strips, under-glow
 *   propLayer   flat decals: center ring, floor slips, shadows, agent rings
 *   actorLayer  traders + tall props (desks, siren, podium), sortableChildren,
 *               zIndex = y every tick for correct isometric occlusion
 *   fxLayer     paper bursts, sweat, bell shockwaves, drifting slips
 * Screen-space `ambient` (behind world): emerald/crimson spark particles.
 *
 * Characters are procedural pixel art painted into offscreen canvases
 * (no external images) and scaled with nearest-neighbour filtering.
 */
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Application, Container, Graphics, Sprite, Text, Texture, type Ticker } from "pixi.js";
import { AGENT_CONFIG, AGENT_IDS, type AgentId, type AgentPersona, type AvatarState, type FloorEvent } from "../../shared/personas";
import { AH, AW, SH, SHOULDERS, SW, paintArm, paintBody } from "./pixelSprites";

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

const GRID = 8;
const TILE_W = 116;
const TILE_H = 58;
const SLAB = 24;
const RING = { x: 4, y: 4 };
const PODIUM = { x: 4.2, y: 5.8 };
/** Minimum stage box in world units; the real box is measured after the scene is built. */
const WORLD_BASE_W = 960;
const WORLD_BASE_H = 560;
const SIREN = { x: 6.3, y: 1.3 };

type Pt = { x: number; y: number };
const iso = (gx: number, gy: number, z = 0): Pt => ({ x: ((gx - gy) * TILE_W) / 2, y: ((gx + gy) * TILE_H) / 2 - z });
const flat = (pts: Pt[]) => pts.flatMap((p) => [p.x, p.y]);
const lerpColor = (a: number, b: number, t: number) => {
  const ch = (c: number, s: number) => (c >> s) & 0xff;
  const m = (s: number) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * t);
  return (m(16) << 16) | (m(8) << 8) | m(0);
};
const EMERALD = 0x10b981;
const PURPLE = 0x8b5cf6;

// ---------------------------------------------------------------------------
// Handle
// ---------------------------------------------------------------------------

export interface PitCanvasHandle {
  /** Send a trader to speak. The Bell goes to the podium, others to the ring. */
  triggerAgentEvent: (event: FloorEvent, opts?: { lead?: boolean; holdMs?: number }) => void;
  /** Viewport CSS px point just above the trader's role badge. */
  getAgentScreenPos: (id: AgentId) => Pt | null;
  /** Ring the brass bell: swing + golden shockwaves + gold/emerald paper burst. */
  ringBell: (kind?: "execute" | "liquidate") => void;
  /** Bell rushes to the podium and celebrates (SELL ALL / fills). */
  bellRush: (holdMs?: number) => void;
  dismissAll: () => void;
}

// ---------------------------------------------------------------------------
// Pixel-art characters (see pixelSprites.ts)
// ---------------------------------------------------------------------------

const PX = 2.1; // world units per art pixel

function pixelTexture(canvas: HTMLCanvasElement) {
  const t = Texture.from(canvas);
  t.source.scaleMode = "nearest";
  return t;
}

// ---------------------------------------------------------------------------
// Actor
// ---------------------------------------------------------------------------

type Fsm = "IDLE" | "PACING" | "RUSH" | AvatarState;

interface Actor {
  persona: AgentPersona;
  root: Container;
  body: Container;
  bodySprite: Sprite;
  texClosed: Texture;
  texOpen: Texture;
  armBack: Sprite;
  armFront: Sprite;
  badge: Container;
  rings: Graphics;
  state: Fsm;
  pending: AvatarState | null;
  grid: Pt;
  target: Pt;
  timer: number;
  phase: number;
  jumpV: number;
  jumpY: number;
  speaking: boolean;
  papers: "none" | "red" | "gold";
  facing: 1 | -1;
}

function buildActor(p: AgentPersona): Actor {
  const root = new Container();
  const rings = new Graphics();
  root.addChild(rings);
  root.addChild(new Graphics().ellipse(0, 0, 22, 9).fill({ color: 0x000000, alpha: 0.45 }));

  const body = new Container();
  root.addChild(body);

  const texClosed = pixelTexture(paintBody(p, false));
  const texOpen = pixelTexture(paintBody(p, true));
  const armTexB = pixelTexture(paintArm(p, false));
  const armTexF = pixelTexture(paintArm(p, true));

  const armBack = new Sprite(armTexB);
  armBack.anchor.set(5.5 / AW, 2 / AH);
  armBack.scale.set(PX);
  const sh = SHOULDERS[p.id];
  armBack.position.set((sh.back - SW / 2) * PX, (sh.y - SH) * PX);
  armBack.tint = 0xb8b8c8;

  const bodySprite = new Sprite(texClosed);
  bodySprite.anchor.set(0.5, 1);
  bodySprite.scale.set(PX);

  const armFront = new Sprite(armTexF);
  armFront.anchor.set(5.5 / AW, 2 / AH);
  armFront.scale.set(PX);
  armFront.position.set((sh.front - SW / 2) * PX, (sh.y - SH) * PX);

  body.addChild(armBack, bodySprite, armFront);

  // role badge pill
  const badge = new Container();
  const label = new Text({
    text: p.roleBadge,
    style: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11, fontWeight: "700", fill: 0xf8fafc, letterSpacing: 0.5 },
    resolution: 2,
  });
  label.anchor.set(0.5);
  const w = label.width + 18;
  const pill = new Graphics()
    .roundRect(-w / 2, -11, w, 22, 11)
    .fill({ color: 0x0b0e14, alpha: 0.88 })
    .roundRect(-w / 2, -11, w, 22, 11)
    .stroke({ width: 1.5, color: p.color, alpha: 0.95 });
  badge.addChild(pill, label);
  badge.position.set(0, -SH * PX - 18);
  root.addChild(badge);

  return {
    persona: p,
    root,
    body,
    bodySprite,
    texClosed,
    texOpen,
    armBack,
    armFront,
    badge,
    rings,
    state: "IDLE",
    pending: null,
    grid: { ...p.homeGrid },
    target: { ...p.homeGrid },
    timer: 800 + Math.random() * 2500,
    phase: Math.random() * 10,
    jumpV: 0,
    jumpY: 0,
    speaking: false,
    papers: "none",
    facing: 1,
  };
}

// ---------------------------------------------------------------------------
// Static scene
// ---------------------------------------------------------------------------

function buildFloor(layer: Container) {
  const T = iso(0, 0);
  const R = iso(GRID, 0);
  const B = iso(GRID, GRID);
  const L = iso(0, GRID);

  // under-glow (stacked translucent strokes = soft bloom, no filter cost)
  const glow = new Graphics();
  for (let i = 6; i >= 1; i--) {
    const off = SLAB + i * 5;
    glow.moveTo(L.x, L.y + off).lineTo(B.x, B.y + off).stroke({ width: i * 7, color: EMERALD, alpha: 0.035 });
    glow.moveTo(B.x, B.y + off).lineTo(R.x, R.y + off).stroke({ width: i * 7, color: PURPLE, alpha: 0.035 });
  }
  layer.addChild(glow);

  const g = new Graphics();
  // slab sides
  g.poly(flat([L, B, { x: B.x, y: B.y + SLAB }, { x: L.x, y: L.y + SLAB }])).fill(0x0f131c);
  g.poly(flat([B, R, { x: R.x, y: R.y + SLAB }, { x: B.x, y: B.y + SLAB }])).fill(0x0b0e15);
  // surface + bevel
  g.poly(flat([T, R, B, L])).fill(0x161b26);
  for (let i = 0; i <= GRID; i++) {
    const a = iso(i, 0);
    const b = iso(i, GRID);
    const c = iso(0, i);
    const d = iso(GRID, i);
    g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 1, color: 0x222938, alpha: 0.9 });
    g.moveTo(c.x, c.y).lineTo(d.x, d.y).stroke({ width: 1, color: 0x222938, alpha: 0.9 });
  }
  g.poly(flat([T, R, B, L])).stroke({ width: 3, color: 0x2a3244, alpha: 1 });
  layer.addChild(g);

  // neon strips: slab front edge + inset trim on the surface (emerald -> purple)
  const trim = new Graphics();
  const STEPS = 28;
  const strip = (p0: Pt, p1: Pt, c0: number, c1: number, width: number, alpha: number) => {
    for (let i = 0; i < STEPS; i++) {
      const u0 = i / STEPS;
      const u1 = (i + 1) / STEPS;
      trim
        .moveTo(p0.x + (p1.x - p0.x) * u0, p0.y + (p1.y - p0.y) * u0)
        .lineTo(p0.x + (p1.x - p0.x) * u1, p0.y + (p1.y - p0.y) * u1)
        .stroke({ width, color: lerpColor(c0, c1, (u0 + u1) / 2), alpha, cap: "round" });
    }
  };
  const mid = SLAB * 0.55;
  strip({ x: L.x, y: L.y + mid }, { x: B.x, y: B.y + mid }, EMERALD, lerpColor(EMERALD, PURPLE, 0.5), 3, 1);
  strip({ x: B.x, y: B.y + mid }, { x: R.x, y: R.y + mid }, lerpColor(EMERALD, PURPLE, 0.5), PURPLE, 3, 1);
  const ins = 0.35;
  strip(iso(ins, GRID - ins), iso(GRID - ins, GRID - ins), EMERALD, lerpColor(EMERALD, PURPLE, 0.5), 2.5, 0.75);
  strip(iso(GRID - ins, GRID - ins), iso(GRID - ins, ins), lerpColor(EMERALD, PURPLE, 0.5), PURPLE, 2.5, 0.75);
  strip(iso(ins, ins), iso(ins, GRID - ins), EMERALD, EMERALD, 2.5, 0.55);
  strip(iso(ins, ins), iso(GRID - ins, ins), EMERALD, PURPLE, 2.5, 0.25);
  layer.addChild(trim);
  return trim;
}

function isoEllipse(g: Graphics, c: Pt, r: number) {
  return g.ellipse(c.x, c.y, (r * TILE_W) / Math.SQRT2, (r * TILE_H) / Math.SQRT2);
}

function buildDecals(layer: Container) {
  const ring = new Graphics();
  const c = iso(RING.x, RING.y);
  isoEllipse(ring, c, 1.25).fill({ color: PURPLE, alpha: 0.05 }).stroke({ width: 2, color: PURPLE, alpha: 0.45 });
  isoEllipse(ring, c, 0.95).stroke({ width: 1.5, color: EMERALD, alpha: 0.35 });
  layer.addChild(ring);

  // trade slips resting on the floor (flat iso quads)
  const slips = new Graphics();
  const cols = [0xf1f5f9, 0xf1f5f9, 0xfca5a5, 0x86efac];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 16; i++) {
    const gx = 0.8 + rnd() * 6.4;
    const gy = 0.8 + rnd() * 6.4;
    const a = rnd() * Math.PI;
    const w = 0.13;
    const h = 0.09;
    const pts = [
      [-w, -h],
      [w, -h],
      [w, h],
      [-w, h],
    ].map(([dx, dy]) => iso(gx + dx * Math.cos(a) - dy * Math.sin(a), gy + dx * Math.sin(a) + dy * Math.cos(a)));
    slips.poly(flat(pts)).fill({ color: cols[i % cols.length], alpha: 0.75 });
  }
  layer.addChild(slips);
  return { ring, slips };
}

/** Iso box over grid rect [x0,x1]x[y0,y1] with height h (world px). */
function isoBox(g: Graphics, x0: number, y0: number, x1: number, y1: number, h: number, top: number, left: number, right: number, z = 0) {
  const a = iso(x0, y0, z + h); // back
  const b = iso(x1, y0, z + h); // right
  const c = iso(x1, y1, z + h); // front
  const d = iso(x0, y1, z + h); // left
  const c0 = iso(x1, y1, z);
  const b0 = iso(x1, y0, z);
  const d0 = iso(x0, y1, z);
  g.poly(flat([d, c, c0, d0])).fill(left);
  g.poly(flat([c, b, b0, c0])).fill(right);
  g.poly(flat([a, b, c, d])).fill(top);
  g.moveTo(d.x, d.y).lineTo(c.x, c.y).lineTo(b.x, b.y).stroke({ width: 1, color: 0x4b5568, alpha: 0.7 });
  return g;
}

type ScreenKind = "candles" | "orderbook" | "map";
interface Monitor {
  g: Graphics;
  o: Pt; // bottom-left of screen
  ex: Pt; // along width
  ey: Pt; // along height (up)
  kind: ScreenKind;
  seed: number;
  next: number;
}

/** Monitor standing in the plane gx = const (axis 'y') or gy = const (axis 'x'). */
function addMonitor(parent: Container, monitors: Monitor[], axis: "x" | "y", fixed: number, center: number, width: number, z: number, height: number, kind: ScreenKind) {
  const P = (along: number, up: number) => (axis === "y" ? iso(fixed, along, z + up) : iso(along, fixed, z + up));
  const l = center - width / 2;
  const r = center + width / 2;
  const frame = new Graphics();
  frame.poly(flat([P(l, 0), P(r, 0), P(r, height), P(l, height)])).fill(0x0a0d13).stroke({ width: 2, color: 0x39414f });
  const st = P(center, 0);
  frame.rect(st.x - 2, st.y, 4, 8).fill(0x1f2430);
  parent.addChild(frame);
  const inset = 0.04;
  const o = P(l + inset, 4);
  const ox = P(r - inset, 4);
  const oy = P(l + inset, height - 4);
  const g = new Graphics();
  parent.addChild(g);
  monitors.push({ g, o, ex: { x: ox.x - o.x, y: ox.y - o.y }, ey: { x: oy.x - o.x, y: oy.y - o.y }, kind, seed: Math.random() * 100, next: 0 });
}

function drawScreen(m: Monitor, t: number, alert: number) {
  const q = (u: number, v: number): Pt => ({ x: m.o.x + m.ex.x * u + m.ey.x * v, y: m.o.y + m.ex.y * u + m.ey.y * v });
  const quad = (u0: number, v0: number, u1: number, v1: number) => flat([q(u0, v0), q(u1, v0), q(u1, v1), q(u0, v1)]);
  const g = m.g.clear();
  const bg = m.kind === "map" ? 0x0a1a33 : m.kind === "orderbook" ? 0x1a0b0e : 0x05170f;
  g.poly(quad(0, 0, 1, 1)).fill(bg);
  if (m.kind === "candles") {
    let v = 0.45;
    for (let i = 0; i < 11; i++) {
      const d = (Math.sin(t * 1.3 + m.seed + i * 1.1) + (Math.random() - 0.3)) * 0.09;
      const up = d >= 0;
      const lo = Math.max(0.05, Math.min(0.9, v + Math.min(0, d)));
      g.poly(quad(0.05 + i * 0.085, lo, 0.1 + i * 0.085, lo + Math.max(0.04, Math.abs(d)))).fill(up ? 0x34f5a0 : 0xef4444);
      g.poly(quad(0.05 + i * 0.085, 0.02, 0.1 + i * 0.085, 0.02 + Math.random() * 0.12)).fill({ color: 0x10b981, alpha: 0.6 });
      v = Math.max(0.1, Math.min(0.85, v + d * 0.8));
    }
  } else if (m.kind === "orderbook") {
    for (let i = 0; i < 8; i++) {
      const bid = 0.15 + Math.random() * 0.3;
      const ask = 0.15 + Math.random() * 0.3 * (1 + alert);
      const v = 0.08 + i * 0.11;
      g.poly(quad(0.5 - bid, v, 0.49, v + 0.07)).fill(0x22c55e);
      g.poly(quad(0.51, v, 0.51 + ask, v + 0.07)).fill(0xef4444);
    }
  } else {
    // dotted world map + radar sweep
    for (let i = 0; i < 70; i++) {
      const u = ((i * 37 + m.seed * 13) % 100) / 100;
      const v = ((i * 53 + m.seed * 7) % 90) / 100 + 0.05;
      g.poly(quad(u, v, u + 0.03, v + 0.04)).fill({ color: 0x3b82f6, alpha: 0.55 });
    }
    const sweep = (t * 0.25 + m.seed) % 1;
    g.poly(quad(sweep, 0, Math.min(1, sweep + 0.04), 1)).fill({ color: 0x93c5fd, alpha: 0.5 });
    g.poly(quad(0.62, 0.55, 0.68, 0.62)).fill(0x22d3ee);
  }
}

interface Scene {
  monitors: Monitor[];
  bell: Graphics;
  sirenGlow: Graphics;
  sirenDome: Graphics;
}

function buildProps(actorLayer: Container, propLayer: Container): Scene {
  const monitors: Monitor[] = [];
  const shadow = (x0: number, y0: number, x1: number, y1: number) =>
    propLayer.addChild(new Graphics().poly(flat([iso(x0 - 0.1, y0 - 0.1), iso(x1 + 0.1, y0 - 0.1), iso(x1 + 0.1, y1 + 0.1), iso(x0 - 0.1, y1 + 0.1)])).fill({ color: 0x000000, alpha: 0.35 }));
  const prop = (zGrid: Pt) => {
    const c = new Container();
    c.zIndex = iso(zGrid.x, zGrid.y).y;
    actorLayer.addChild(c);
    return c;
  };
  const chair = (gx: number, gy: number, facing: "x" | "y") => {
    const c = prop({ x: gx, y: gy });
    const g = new Graphics();
    isoBox(g, gx - 0.18, gy - 0.18, gx + 0.18, gy + 0.18, 6, 0x2b3240, 0x1d222c, 0x161a22, 22);
    const st = iso(gx, gy, 22);
    g.rect(st.x - 2, st.y, 4, 22).fill(0x111318);
    if (facing === "y") isoBox(g, gx - 0.2, gy - 0.22, gx + 0.2, gy - 0.12, 30, 0x2b3240, 0x222833, 0x1a1f28, 26);
    else isoBox(g, gx - 0.22, gy - 0.2, gx - 0.12, gy + 0.2, 30, 0x2b3240, 0x222833, 0x1a1f28, 26);
    c.addChild(g);
  };

  // 1. Viper's momentum desk (left-back): L-desk, 3 monitors facing the room, mug + keyboard
  {
    shadow(0.45, 1.5, 1.45, 3.7);
    const c = prop({ x: 1.45, y: 3.7 });
    const g = new Graphics();
    isoBox(g, 0.45, 1.5, 1.35, 3.7, 34, 0x2a3140, 0x1c222d, 0x151a23);
    isoBox(g, 1.35, 3.1, 2.0, 3.7, 34, 0x2a3140, 0x1c222d, 0x151a23);
    c.addChild(g);
    for (const [cy, w] of [[1.95, 0.62], [2.6, 0.62], [3.25, 0.62]] as const) addMonitor(c, monitors, "y", 0.62, cy, w, 34 + 10, 44, "candles");
    const kb = new Graphics().poly(flat([iso(1.0, 2.35, 35), iso(1.25, 2.35, 35), iso(1.25, 2.9, 35), iso(1.0, 2.9, 35)])).fill(0x0f1218);
    const mug = iso(1.1, 3.45, 34);
    kb.rect(mug.x - 4, mug.y - 10, 8, 10).fill(0xe5e7eb).rect(mug.x + 4, mug.y - 8, 3, 5).fill(0xe5e7eb).rect(mug.x - 4, mug.y - 10, 8, 2).fill(0x4b2e1a);
    c.addChild(kb);
    chair(1.85, 2.6, "x");
  }

  // 2. Ironclad's risk & audit station (top-back): dual monitors + red siren beacon
  let sirenGlow: Graphics;
  let sirenDome: Graphics;
  {
    shadow(3.5, 0.4, 5.5, 1.2);
    const c = prop({ x: 5.5, y: 1.2 });
    const g = new Graphics();
    isoBox(g, 3.5, 0.4, 5.5, 1.15, 34, 0x2a3140, 0x1c222d, 0x151a23);
    c.addChild(g);
    addMonitor(c, monitors, "x", 0.55, 4.0, 0.8, 44, 46, "orderbook");
    addMonitor(c, monitors, "x", 0.55, 4.95, 0.8, 44, 46, "orderbook");
    chair(4.5, 1.55, "y");

    const sc = prop({ x: SIREN.x + 0.25, y: SIREN.y + 0.25 });
    const sg = new Graphics();
    isoBox(sg, SIREN.x - 0.2, SIREN.y - 0.2, SIREN.x + 0.2, SIREN.y + 0.2, 40, 0x2a3140, 0x1c222d, 0x151a23);
    const top = iso(SIREN.x, SIREN.y, 40);
    sg.ellipse(top.x, top.y, 15, 6).fill(0x3f3f46);
    sirenGlow = new Graphics().circle(top.x, top.y - 14, 34).fill({ color: 0xef4444, alpha: 0.25 });
    sirenDome = new Graphics()
      .moveTo(top.x - 12, top.y)
      .bezierCurveTo(top.x - 12, top.y - 26, top.x + 12, top.y - 26, top.x + 12, top.y)
      .closePath()
      .fill(0xef4444)
      .ellipse(top.x - 4, top.y - 13, 3, 6)
      .fill({ color: 0xffffff, alpha: 0.55 });
    sc.addChild(sg, sirenGlow, sirenDome);
  }

  // 3. Macro's cross-chain desk (right): curved 3-monitor world-map bank + swivel chair
  {
    shadow(6.6, 2.4, 7.55, 4.6);
    const c = prop({ x: 7.55, y: 4.6 });
    const g = new Graphics();
    isoBox(g, 6.75, 2.4, 7.55, 4.6, 34, 0x2a3140, 0x1c222d, 0x151a23);
    c.addChild(g);
    for (const [cy, fx] of [[2.85, 7.3], [3.5, 7.4], [4.15, 7.3]] as const) addMonitor(c, monitors, "y", fx, cy, 0.6, 44, 46, "map");
    chair(6.35, 3.5, "x");
  }

  // 4. Brass bell podium (front-center)
  let bell: Graphics;
  {
    shadow(PODIUM.x - 0.35, PODIUM.y - 0.35, PODIUM.x + 0.35, PODIUM.y + 0.35);
    const c = prop({ x: PODIUM.x + 0.3, y: PODIUM.y + 0.3 });
    const g = new Graphics();
    isoBox(g, PODIUM.x - 0.32, PODIUM.y - 0.32, PODIUM.x + 0.32, PODIUM.y + 0.32, 62, 0x9a4a12, 0x78350f, 0x5c280b);
    isoBox(g, PODIUM.x - 0.38, PODIUM.y - 0.38, PODIUM.x + 0.38, PODIUM.y + 0.38, 6, 0xb45309, 0x8a3d0d, 0x6b2f0a, 62);
    const front = iso(PODIUM.x + 0.32, PODIUM.y + 0.32, 40);
    g.rect(front.x - 22, front.y - 6, 12, 3).fill({ color: 0xfbbf24, alpha: 0.6 });
    c.addChild(g);
    const top = iso(PODIUM.x, PODIUM.y, 68);
    const stand = new Graphics().rect(top.x - 2, top.y - 34, 4, 34).fill(0x92400e).rect(top.x - 16, top.y - 36, 32, 4).fill(0xb45309);
    bell = new Graphics()
      .moveTo(-14, 18)
      .bezierCurveTo(-14, -4, -8, -14, 0, -14)
      .bezierCurveTo(8, -14, 14, -4, 14, 18)
      .closePath()
      .fill(0xfbbf24)
      .stroke({ width: 1.5, color: 0xfde68a })
      .rect(-16, 16, 32, 4)
      .fill(0xd97706)
      .circle(0, 23, 3)
      .fill(0x78350f)
      .ellipse(-5, -2, 2.5, 7)
      .fill({ color: 0xffffff, alpha: 0.45 });
    bell.position.set(top.x, top.y - 32 + 14);
    bell.pivot.set(0, -14);
    c.addChild(stand, bell);
  }
  return { monitors, bell, sirenGlow: sirenGlow!, sirenDome: sirenDome! };
}

// ---------------------------------------------------------------------------
// FX
// ---------------------------------------------------------------------------

interface Particle {
  g: Graphics;
  vx: number;
  vy: number;
  vr: number;
  life: number;
  max: number;
  gravity: number;
  flutter: boolean;
}

const PAPER: Record<"white" | "red" | "gold", number[]> = {
  white: [0xf8fafc, 0xf1f5f9, 0xe2e8f0],
  red: [0xef4444, 0xfca5a5, 0xf8fafc, 0xdc2626],
  gold: [0xfbbf24, 0xfde68a, 0x10b981, 0x34f5a0, 0xf8fafc],
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const RING_SLOTS: Record<AgentId, Pt> = {
  viper: { x: 3.0, y: 4.1 },
  ironclad: { x: 4.1, y: 3.0 },
  macro: { x: 5.0, y: 4.2 },
  bell: { x: 4.95, y: 5.95 },
};
const BELL_SPOT = { x: 4.95, y: 5.95 }; // beside the podium

const PitCanvas = forwardRef<PitCanvasHandle, { className?: string }>(function PitCanvas({ className }, ref) {
  const hostRef = useRef<HTMLDivElement>(null);
  const actorsRef = useRef<Map<AgentId, Actor>>(new Map());
  const offsetRef = useRef<Pt>({ x: 0, y: 0 });
  const fxRef = useRef<{ ringBell: (kind: "execute" | "liquidate") => void; siren: (ms: number) => void } | null>(null);

  const send = (actor: Actor, state: AvatarState, slot: Pt, holdMs: number, papers: Actor["papers"]) => {
    actorsRef.current.forEach((a) => (a.speaking = false));
    actor.target = { ...slot };
    actor.state = "RUSH";
    actor.pending = state;
    actor.timer = holdMs;
    actor.speaking = true;
    actor.papers = papers;
  };

  useImperativeHandle(ref, () => ({
    triggerAgentEvent(event, opts = {}) {
      const actor = actorsRef.current.get(event.speakerAgentId);
      if (!actor) return;
      const isBell = event.speakerAgentId === "bell";
      const slot = isBell ? BELL_SPOT : (opts.lead ?? true) ? RING : RING_SLOTS[event.speakerAgentId];
      const rug = event.decision === "BLOCK_RUG";
      const papers = rug ? "red" : isBell || event.decision === "EXECUTE_BUY" ? "gold" : "none";
      send(actor, event.avatarState, slot, opts.holdMs ?? 5200, papers);
      if (event.speakerAgentId === "ironclad" && (rug || event.avatarState === "PANICKING")) fxRef.current?.siren(opts.holdMs ?? 5200);
    },
    getAgentScreenPos(id) {
      const a = actorsRef.current.get(id);
      if (!a || a.root.destroyed) return null;
      const p = a.badge.getGlobalPosition();
      return { x: p.x + offsetRef.current.x, y: p.y - 16 + offsetRef.current.y };
    },
    ringBell(kind = "execute") {
      fxRef.current?.ringBell(kind);
    },
    bellRush(holdMs = 5200) {
      const a = actorsRef.current.get("bell");
      if (a) send(a, "CELEBRATING", BELL_SPOT, holdMs, "gold");
    },
    dismissAll() {
      actorsRef.current.forEach((a) => {
        a.speaking = false;
        if (a.state !== "IDLE" && a.state !== "PACING") goHome(a);
      });
    },
  }));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let destroyed = false;
    const cleanup: (() => void)[] = [];
    const view = { badgeScale: 1, mobile: false };
    const app = new Application();
    const actors = actorsRef.current;

    (async () => {
      await app.init({
        width: host.clientWidth || 1,
        height: host.clientHeight || 1,
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
      });
      if (destroyed) {
        app.destroy(true, { children: true });
        return;
      }
      host.appendChild(app.canvas);

      const ambient = new Container();
      const world = new Container();
      const floorLayer = new Container();
      const propLayer = new Container();
      const actorLayer = new Container();
      actorLayer.sortableChildren = true;
      const fxLayer = new Container();
      world.addChild(floorLayer, propLayer, actorLayer, fxLayer);
      app.stage.addChild(ambient, world);

      const trim = buildFloor(floorLayer);
      const { ring, slips: floorSlips } = buildDecals(propLayer);
      const scene = buildProps(actorLayer, propLayer);

      for (const id of AGENT_IDS) {
        const a = buildActor(AGENT_CONFIG[id]);
        actors.set(id, a);
        actorLayer.addChild(a.root);
      }

      // ---- particles -------------------------------------------------------
      const particles: Particle[] = [];
      const pool: Graphics[] = [];
      const spawn = (layer: Container, x: number, y: number, color: number, kind: "paper" | "sweat" | "spark", vx: number, vy: number, life: number, gravity: number) => {
        if (particles.length > 260) return;
        const g = pool.pop() ?? new Graphics();
        g.clear();
        if (kind === "paper") g.rect(-5, -3.5, 10, 7).fill(color);
        else if (kind === "sweat") g.circle(0, 0, 2.5).fill(0x9fd8ff);
        else g.rect(-1.5, -1.5, 3, 3).fill(color);
        g.position.set(x, y);
        g.rotation = Math.random() * Math.PI;
        g.alpha = 1;
        g.scale.set(1);
        layer.addChild(g);
        particles.push({ g, vx, vy, vr: kind === "paper" ? (Math.random() - 0.5) * 0.35 : 0, life, max: life, gravity, flutter: kind === "paper" });
      };
      const burst = (x: number, y: number, n: number, palette: number[]) => {
        for (let i = 0; i < n; i++) {
          const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
          const spd = 3 + Math.random() * 5;
          spawn(fxLayer, x, y, palette[(Math.random() * palette.length) | 0], "paper", Math.cos(ang) * spd, Math.sin(ang) * spd, 70 + Math.random() * 50, 0.12);
        }
      };

      // shockwaves from the bell
      const waves: { g: Graphics; t: number; color: number }[] = [];
      let bellSwing = 0;
      let sirenUntil = 0;
      fxRef.current = {
        ringBell(kind) {
          bellSwing = 1;
          const c = iso(PODIUM.x, PODIUM.y, 90);
          for (let i = 0; i < 3; i++) {
            const g = new Graphics();
            fxLayer.addChild(g);
            waves.push({ g, t: -i * 0.18, color: kind === "liquidate" ? EMERALD : 0xfbbf24 });
          }
          burst(c.x, c.y, 50, PAPER.gold);
        },
        siren(ms) {
          sirenUntil = performance.now() + ms;
          const s = iso(SIREN.x, SIREN.y, 60);
          burst(s.x, s.y, 26, PAPER.red);
        },
      };

      // ---- responsive camera ------------------------------------------------
      // Fit the stage's measured bounding box into the free band between the
      // top HUD zone and the bottom dock. The per-breakpoint fractions of the
      // viewport (72%/68% desktop, 88% tablet, 94%/48% phone) cap the scale.
      const base = world.getLocalBounds();
      const baseW = Math.max(base.width, WORLD_BASE_W);
      const baseH = Math.max(base.height, WORLD_BASE_H);
      const baseCx = base.x + base.width / 2;
      const baseCy = base.y + base.height / 2;
      const layout = () => {
        const w = host.clientWidth || 1;
        const h = host.clientHeight || 1;
        app.renderer.resize(w, h);
        const topEl = document.getElementById("pit-top-zone");
        const dockEl = document.getElementById("pit-dock");
        const bandTop = (topEl?.getBoundingClientRect().bottom ?? h * 0.12) + 8;
        const bandBottom = (dockEl?.getBoundingClientRect().top ?? h * 0.86) - 8;
        const band = Math.max(80, bandBottom - bandTop);
        const [fw, fh] = w >= 1024 ? [0.72, 0.68] : w >= 640 ? [0.88, 0.62] : [0.94, 0.48];
        const s = Math.min((w * fw) / baseW, (h * fh) / baseH, band / baseH);
        world.scale.set(s);
        world.position.set(w / 2 - baseCx * s, bandTop + band / 2 - baseCy * s);
        // keep role badges readable when the stage shrinks
        view.badgeScale = Math.max(1, Math.min(w < 640 ? 1.8 : 2.2, 0.72 / s));
        view.mobile = w < 640;
        floorSlips.visible = !view.mobile;
        const r = host.getBoundingClientRect();
        offsetRef.current = { x: r.left, y: r.top };
      };
      layout();
      const ro = new ResizeObserver(layout);
      ro.observe(host);
      // the HUD zones wrap at breakpoints; re-fit when they change height
      for (const id of ["pit-top-zone", "pit-dock"]) {
        const el = document.getElementById(id);
        if (el) ro.observe(el);
      }
      cleanup.push(() => ro.disconnect());

      // ---- ticker ----------------------------------------------------------
      let t = 0;
      let sparkClock = 0;
      let slipClock = 0;
      app.ticker.add((tk: Ticker) => {
        const dt = Math.min(tk.deltaMS, 50);
        const f = dt / 16.667;
        t += dt / 1000;
        const now = performance.now();

        trim.alpha = 0.85 + Math.sin(t * 2) * 0.15;
        ring.alpha = 0.7 + Math.sin(t * 3) * 0.3;

        // monitors (each repaints ~6x/s, staggered)
        const alert = now < sirenUntil ? 1 : 0;
        for (const m of scene.monitors) {
          if (t < m.next) continue;
          m.next = t + 0.14 + Math.random() * 0.1;
          drawScreen(m, t, alert);
        }

        // siren beacon
        const sirenHot = now < sirenUntil;
        const pulse = (Math.sin(t * (sirenHot ? 14 : 2.2)) + 1) / 2;
        scene.sirenGlow.alpha = sirenHot ? 0.55 + pulse * 0.45 : 0.15 + pulse * 0.2;
        scene.sirenGlow.scale.set(1);
        scene.sirenDome.tint = sirenHot ? lerpColor(0xffffff, 0xff9a9a, pulse) : 0xd4d4d8;

        // bell swing + shockwaves
        if (bellSwing > 0) {
          bellSwing = Math.max(0, bellSwing - 0.007 * f);
          scene.bell.rotation = Math.sin(t * 26) * 0.5 * bellSwing;
        }
        const bc = iso(PODIUM.x, PODIUM.y, 0);
        for (let i = waves.length - 1; i >= 0; i--) {
          const w = waves[i];
          w.t += dt / 1000;
          if (w.t < 0) continue;
          const r = 20 + w.t * 260;
          w.g.clear().ellipse(bc.x, bc.y, r, r / 2).stroke({ width: 4, color: w.color, alpha: Math.max(0, 1 - w.t / 1.1) });
          if (w.t > 1.1) {
            w.g.destroy();
            waves.splice(i, 1);
          }
        }

        // ambient sparks (screen space) + drifting slips (world space)
        sparkClock += dt;
        if (sparkClock > 90) {
          sparkClock = 0;
          spawn(ambient, Math.random() * app.screen.width, app.screen.height * (0.3 + Math.random() * 0.7), Math.random() < 0.65 ? EMERALD : 0xef4444, "spark", (Math.random() - 0.5) * 0.3, -0.3 - Math.random() * 0.5, 180 + Math.random() * 120, 0);
        }
        slipClock += dt;
        if (slipClock > 1400 && !view.mobile) {
          slipClock = 0;
          const start = iso(Math.random() * GRID, Math.random() * GRID, 260 + Math.random() * 80);
          spawn(fxLayer, start.x, start.y, PAPER.white[(Math.random() * 3) | 0], "paper", 0.4 + Math.random() * 0.6, 0.25, 520, 0);
        }

        for (const a of actors.values()) updateActor(a, dt, t, view.badgeScale, view.mobile, burst, (x, y) => spawn(fxLayer, x, y, 0, "sweat", (Math.random() - 0.5) * 2, -1.5, 30, 0.25));

        for (let i = particles.length - 1; i >= 0; i--) {
          const p = particles[i];
          p.vy += p.gravity * f;
          p.vx *= p.gravity ? 0.985 : 1;
          p.g.x += (p.vx + (p.flutter && !p.gravity ? Math.sin(p.life * 0.05) * 0.6 : 0)) * f;
          p.g.y += p.vy * f;
          p.g.rotation += p.vr * f;
          if (p.flutter) p.g.scale.y = Math.cos(p.life * 0.2);
          p.life -= f;
          p.g.alpha = Math.min(1, p.life / (p.max * 0.35)) * (p.flutter ? 1 : 0.4 + Math.sin(p.life * 0.15) * 0.3);
          if (p.life <= 0) {
            p.g.parent?.removeChild(p.g);
            pool.push(p.g);
            particles.splice(i, 1);
          }
        }
      });
    })();

    return () => {
      destroyed = true;
      cleanup.forEach((fn) => fn());
      actors.clear();
      fxRef.current = null;
      try {
        app.destroy(true, { children: true });
      } catch {
        /* init still pending: the async block destroys it */
      }
    };
  }, []);

  return <div ref={hostRef} className={className} />;
});

export default PitCanvas;

// ---------------------------------------------------------------------------
// FSM
// ---------------------------------------------------------------------------

function goHome(a: Actor) {
  a.target = { ...a.persona.homeGrid };
  a.state = "PACING";
  a.pending = null;
}

function moveToward(a: Actor, speed: number, dt: number) {
  const dx = a.target.x - a.grid.x;
  const dy = a.target.y - a.grid.y;
  const dist = Math.hypot(dx, dy);
  const step = (speed * dt) / 1000;
  if (dist <= step) {
    a.grid = { ...a.target };
    return true;
  }
  a.grid.x += (dx / dist) * step;
  a.grid.y += (dy / dist) * step;
  const sx = dx - dy;
  if (Math.abs(sx) > 0.01) a.facing = sx > 0 ? 1 : -1;
  return false;
}

function updateActor(a: Actor, dt: number, t: number, badgeScale: number, compact: boolean, burst: (x: number, y: number, n: number, palette: number[]) => void, sweat: (x: number, y: number) => void) {
  const ph = t * 1000 + a.phase * 1000;
  let sx = 1;
  let sy = 1;
  let jitter = 0;
  let armB = 0.12;
  let armF = -0.12;
  let mouth = false;
  const top = a.root.y - SH * PX;

  switch (a.state) {
    case "IDLE": {
      const br = Math.sin(ph / 520);
      sx = 1 + br * 0.015;
      sy = 1 - br * 0.022;
      armB = 0.1 + br * 0.04;
      armF = -0.1 - br * 0.04;
      a.timer -= dt;
      if (a.timer <= 0) {
        const h = a.persona.homeGrid;
        a.target = { x: Math.max(0.7, Math.min(GRID - 0.7, h.x + (Math.random() - 0.5) * 1.0)), y: Math.max(0.7, Math.min(GRID - 0.7, h.y + (Math.random() - 0.5) * 1.0)) };
        a.state = "PACING";
      }
      break;
    }
    case "PACING": {
      const walk = Math.sin(ph / 110);
      sy = 1 + Math.abs(walk) * 0.035;
      armB = walk * 0.45;
      armF = -walk * 0.45;
      if (moveToward(a, 1.0, dt)) {
        a.state = "IDLE";
        a.timer = 1500 + Math.random() * 3500;
      }
      break;
    }
    case "RUSH": {
      const run = Math.sin(ph / 60);
      sy = 1 + Math.abs(run) * 0.06;
      sx = 1 - Math.abs(run) * 0.035;
      armB = run * 0.9;
      armF = -run * 0.9;
      if (moveToward(a, 4.0, dt)) {
        a.state = a.pending ?? "SHOUTING";
        a.pending = null;
        if (a.papers !== "none") burst(a.root.x, top - 6, 40, PAPER[a.papers === "red" ? "red" : "gold"]);
      }
      break;
    }
    case "SHOUTING": {
      const wave = Math.sin(ph / 90);
      sy = 1 + Math.abs(wave) * 0.05;
      sx = 1 - Math.abs(wave) * 0.025;
      armF = -2.5 + wave * 0.45;
      armB = 0.5 + Math.sin(ph / 140) * 0.3;
      mouth = Math.sin(ph / 120) > -0.3;
      break;
    }
    case "PANICKING": {
      jitter = (Math.random() - 0.5) * 6;
      armB = 2.7 + Math.sin(ph / 45) * 0.5;
      armF = -2.7 - Math.sin(ph / 45) * 0.5;
      sy = 1 + Math.sin(ph / 40) * 0.03;
      mouth = true;
      if (Math.random() < 0.12) sweat(a.root.x + (Math.random() - 0.5) * 26, top + 6);
      if (a.papers === "red" && Math.random() < 0.04) burst(a.root.x, top + 30, 3, PAPER.red);
      break;
    }
    case "CELEBRATING": {
      if (a.jumpY >= 0 && a.jumpV >= 0) {
        a.jumpV = -8.5;
        sx = 1.15;
        sy = 0.82;
        if (Math.random() < 0.45) burst(a.root.x, top, 8, PAPER.gold);
      }
      armB = 2.9;
      armF = -2.9;
      mouth = true;
      if (a.jumpY < 0) {
        sx = 0.93;
        sy = 1.08;
      }
      break;
    }
  }

  if (a.state === "SHOUTING" || a.state === "PANICKING" || a.state === "CELEBRATING") {
    a.timer -= dt;
    if (a.timer <= 0) {
      a.speaking = false;
      goHome(a);
    }
  }

  const f = dt / 16.667;
  if (a.jumpY < 0 || a.jumpV !== 0) {
    a.jumpV += 0.7 * f;
    a.jumpY += a.jumpV * f;
    if (a.jumpY >= 0) {
      a.jumpY = 0;
      a.jumpV = 0;
    }
  }

  const p = iso(a.grid.x, a.grid.y);
  a.root.position.set(p.x + jitter, p.y);
  a.root.zIndex = a.root.y;
  a.body.y = a.jumpY;
  a.body.scale.set(sx * a.facing, sy);
  a.armBack.rotation = armB;
  a.armFront.rotation = armF;
  a.bodySprite.texture = mouth ? a.texOpen : a.texClosed;
  a.badge.y = -SH * PX * sy - 14 * badgeScale + a.jumpY;
  a.badge.scale.set(badgeScale);
  // phones: traders stand close at this scale, so only the speaker keeps a badge
  a.badge.alpha = compact && !a.speaking ? 0 : 1;

  // concentric neon rings: always faintly on, pulsing hard for the active speaker
  const c = a.persona.color;
  const k = a.speaking ? 1 + Math.sin(t * 7) * 0.12 : 1;
  const alpha = a.speaking ? 0.95 : 0.35;
  a.rings
    .clear()
    .ellipse(0, 0, 40 * k, 18 * k)
    .stroke({ width: a.speaking ? 3.5 : 2, color: c, alpha })
    .ellipse(0, 0, 28 * k, 12.5 * k)
    .stroke({ width: 2, color: c, alpha: alpha * 0.8 })
    .ellipse(0, 0, 18 * k, 8 * k)
    .fill({ color: c, alpha: a.speaking ? 0.28 : 0.1 });
}
