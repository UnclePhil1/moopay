import React from "react";
import { AbsoluteFill, Audio, Easing, Img, OffthreadVideo, Sequence, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { C, FONT, SPRING } from "./theme";
import { f, FPS } from "./timing";

export const ease = Easing.bezier(0.22, 1, 0.36, 1);
export const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** Spring that starts at `at` seconds (scene-relative). */
export function useSpring(at: number, cfg = SPRING) {
  const frame = useCurrentFrame(); const { fps } = useVideoConfig();
  return spring({ frame: frame - f(at), fps, config: cfg });
}
/** 0 before `at`, 1 after, with a short ease. */
export function useIn(at: number, dur = 0.35) {
  const frame = useCurrentFrame();
  return interpolate(frame, [f(at), f(at + dur)], [0, 1], { ...clamp, easing: ease });
}
export const useOut = (at: number, dur = 0.3) => 1 - useIn(at, dur);

export const Sfx: React.FC<{ at: number; name: "click" | "ping" | "thud" | "bell" | "whoosh"; vol?: number }> = ({ at, name, vol = 0.08 }) => (
  <Sequence from={f(at)} durationInFrames={f(2)} layout="none"><Audio src={staticFile(`sfx/${name}.wav`)} volume={vol} /></Sequence>
);

/** Obsidian canvas with a faint grid and slow emerald/crimson sparks. Deterministic. */
export const Bg: React.FC<{ tint?: string }> = ({ tint = C.emerald }) => {
  const frame = (useCurrentFrame() * 30) / FPS;
  const sparks = Array.from({ length: 26 }, (_, i) => {
    const seed = (i * 9301 + 49297) % 233280 / 233280;
    const x = ((seed * 1920 + frame * (0.15 + (i % 5) * 0.06)) % 1920);
    const y = ((((i * 7919) % 1080) - frame * (0.2 + (i % 4) * 0.08)) % 1080 + 1080) % 1080;
    return <div key={i} style={{ position: "absolute", left: x, top: y, width: 3, height: 3, borderRadius: 3, background: i % 4 === 0 ? C.crimson : tint, opacity: 0.35 + 0.25 * Math.sin(frame / 20 + i) }} />;
  });
  return (
    <AbsoluteFill style={{ background: C.bg }}>
      <AbsoluteFill style={{ backgroundImage: "linear-gradient(rgba(255,255,255,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.035) 1px,transparent 1px)", backgroundSize: "64px 64px" }} />
      <AbsoluteFill style={{ background: `radial-gradient(ellipse at 50% 120%, ${tint}22, transparent 60%), radial-gradient(ellipse at 90% -10%, ${C.purple}22, transparent 55%)` }} />
      {sparks}
    </AbsoluteFill>
  );
};

/** One word-punch: springs up with a slight overshoot. `accent` words use the italic serif face. */
export const Word: React.FC<{ at: number; children: React.ReactNode; color?: string; accent?: boolean; size: number; weight?: number; box?: string }> = ({ at, children, color = C.text, accent, size, weight = 800, box }) => {
  const s = useSpring(at);
  return (
    <span style={{ display: "inline-block", opacity: interpolate(s, [0, 0.4], [0, 1], clamp), transform: `translateY(${(1 - s) * 46}px) scale(${0.92 + 0.08 * s})`, fontFamily: accent ? FONT.serif : FONT.brand, fontStyle: accent ? "italic" : "normal", fontWeight: accent ? 400 : weight, fontSize: accent ? size * 1.08 : size, lineHeight: 1.05, letterSpacing: accent ? 0 : "-0.02em", color, marginRight: size * 0.22, padding: box ? `0 ${size * 0.14}px` : 0, background: box ? `${box}22` : undefined, border: box ? `2px solid ${box}` : undefined, borderRadius: box ? 12 : 0, whiteSpace: "pre" }}>{children}</span>
  );
};

/** A line of kinetic words. Each item: [text, atSeconds, opts]. */
export type Item = [string, number, { color?: string; accent?: boolean; box?: string }?];
export const Line: React.FC<{ items: Item[]; size: number; style?: React.CSSProperties }> = ({ items, size, style }) => (
  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", ...style }}>
    {items.map(([t, at, o], i) => <Word key={i} at={at} size={size} {...o}>{t}</Word>)}
  </div>
);

export const Chip: React.FC<{ at: number; label: string; color?: string; mono?: boolean; size?: number }> = ({ at, label, color = C.emerald, mono = true, size = 24 }) => {
  const s = useSpring(at);
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 10, opacity: interpolate(s, [0, 0.5], [0, 1], clamp), transform: `translateY(${(1 - s) * 24}px)`, padding: "10px 18px", borderRadius: 999, border: `1.5px solid ${color}99`, background: `${color}1f`, color: C.text, fontFamily: mono ? FONT.mono : FONT.ui, fontWeight: 700, fontSize: size, letterSpacing: mono ? "0.04em" : 0, whiteSpace: "nowrap" }}>
      <i style={{ width: 10, height: 10, borderRadius: 10, background: color, boxShadow: `0 0 12px ${color}` }} />{label}
    </div>
  );
};

/** Glass browser frame with specular edge and a slow 3D drift. Children are laid out inside at w x h. */
export const Glass: React.FC<{ x: number; y: number; w: number; h: number; at?: number; out?: number; tilt?: number; children: React.ReactNode; bar?: string }> = ({ x, y, w, h, at = 0, out, tilt = 1, children, bar }) => {
  const frame = (useCurrentFrame() * 30) / FPS;
  const inn = useIn(at, 0.6);
  const o = out === undefined ? 1 : 1 - useIn(out, 0.4);
  const rx = Math.sin(frame / 90) * 1.2 * tilt, ry = Math.cos(frame / 110) * 1.6 * tilt;
  return (
    <div style={{ position: "absolute", left: x, top: y, width: w, height: h + (bar ? 44 : 0), opacity: inn * o, transform: `perspective(2400px) rotateX(${rx + (1 - inn) * 8}deg) rotateY(${ry}deg) translateY(${(1 - inn) * 40}px) scale(${0.96 + 0.04 * inn})`, borderRadius: 22, overflow: "hidden", background: C.panel, border: "1.5px solid rgba(255,255,255,.16)", boxShadow: `0 40px 120px rgba(0,0,0,.7), 0 0 0 1px rgba(255,255,255,.04), inset 0 1px 0 rgba(255,255,255,.28), 0 0 90px ${C.purple}22` }}>
      {bar && <div style={{ height: 44, display: "flex", alignItems: "center", gap: 8, padding: "0 18px", background: "#10141c", borderBottom: "1px solid rgba(255,255,255,.08)" }}>{["#ef4444", "#f59e0b", "#10b981"].map((c) => <i key={c} style={{ width: 12, height: 12, borderRadius: 12, background: c, opacity: 0.85 }} />)}<span style={{ marginLeft: 16, fontFamily: FONT.mono, fontSize: 16, color: C.dim }}>{bar}</span></div>}
      <div style={{ position: "relative", width: w, height: h, overflow: "hidden" }}>{children}</div>
      <div style={{ position: "absolute", inset: 0, borderRadius: 22, background: "linear-gradient(115deg, rgba(255,255,255,.10), transparent 28%)", pointerEvents: "none" }} />
    </div>
  );
};

export type Key = { t: number; s: number; x: number; y: number };
/** 2.5D camera: scale and focus point keyframed in seconds (scene-relative), eased. Content is w x h. */
export const Cam: React.FC<{ w: number; h: number; keys: Key[]; children: React.ReactNode }> = ({ w, h, keys, children }) => {
  const frame = useCurrentFrame();
  const ts = keys.map((k) => f(k.t));
  const g = (p: "s" | "x" | "y") => interpolate(frame, ts, keys.map((k) => k[p]), { ...clamp, easing: ease });
  const s = g("s"), x = g("x"), y = g("y");
  return <div style={{ position: "absolute", left: 0, top: 0, width: w, height: h, transformOrigin: "0 0", transform: `translate(${w / 2 - x * s}px, ${h / 2 - y * s}px) scale(${s})`, willChange: "transform" }}>{children}</div>;
};

/** Ring + ripple that marks a click or a focus point (content coordinates). */
export const Ring: React.FC<{ x: number; y: number; at: number; dur?: number; color?: string; r?: number }> = ({ x, y, at, dur = 1.4, color = C.cream, r = 40 }) => {
  const frame = useCurrentFrame();
  const p = interpolate(frame, [f(at), f(at + dur)], [0, 1], clamp);
  if (p <= 0 || p >= 1) return null;
  return <>
    <div style={{ position: "absolute", left: x - r, top: y - r, width: r * 2, height: r * 2, borderRadius: r * 2, border: `3px solid ${color}`, opacity: 1 - p, transform: `scale(${0.6 + p * 1.6})` }} />
    <div style={{ position: "absolute", left: x - 7, top: y - 7, width: 14, height: 14, borderRadius: 14, background: color, boxShadow: `0 0 18px ${color}`, opacity: Math.min(1, (1 - p) * 2) }} />
  </>;
};

/** A fitted highlight box around a region (content coordinates) that draws in. */
export const Box: React.FC<{ x: number; y: number; w: number; h: number; at: number; color?: string; label?: string }> = ({ x, y, w, h, at, color = C.emerald, label }) => {
  const s = useSpring(at);
  return (
    <div style={{ position: "absolute", left: x - 8, top: y - 8, width: w + 16, height: h + 16, borderRadius: 14, border: `3px solid ${color}`, boxShadow: `0 0 28px ${color}88, inset 0 0 18px ${color}22`, opacity: interpolate(s, [0, 0.4], [0, 1], clamp), transform: `scale(${1.15 - 0.15 * s})` }}>
      {label && <div style={{ position: "absolute", left: 0, top: -40, padding: "4px 12px", borderRadius: 8, background: color, color: "#04120c", fontFamily: FONT.mono, fontWeight: 700, fontSize: 18 }}>{label}</div>}
    </div>
  );
};

export const Brand: React.FC<{ size: number; mark?: boolean; color?: string }> = ({ size, mark = true, color = "#fff" }) => (
  <div style={{ display: "inline-flex", alignItems: "center", gap: size * 0.28, color, fontFamily: FONT.brand, fontWeight: 800, fontSize: size, letterSpacing: "-0.03em", lineHeight: 1 }}>
    {mark && <Img src={staticFile("img/moopay-mark.png")} style={{ height: size * 0.95, width: size * 0.95 }} />}moopit
  </div>
);

/** Number that rolls up to `to` between `from` and `to` seconds. */
export const Roll: React.FC<{ from: number; to: number; value: number; size: number; suffix?: string; color?: string }> = ({ from, to, value, size, suffix = "", color = C.text }) => {
  const frame = useCurrentFrame();
  const v = Math.round(interpolate(frame, [f(from), f(to)], [0, value], { ...clamp, easing: Easing.out(Easing.cubic) }));
  return <span style={{ fontFamily: FONT.brand, fontWeight: 800, fontSize: size, color, letterSpacing: "-0.03em", fontVariantNumeric: "tabular-nums" }}>{v.toLocaleString("en-US")}{suffix}</span>;
};

/** Fast horizontal glass wipe between beats. */
export const Wipe: React.FC<{ at: number; color?: string }> = ({ at, color = "#ffffff" }) => {
  const frame = useCurrentFrame();
  const p = interpolate(frame, [f(at), f(at + 0.55)], [0, 1], { ...clamp, easing: ease });
  if (p <= 0 || p >= 1) return null;
  return <div style={{ position: "absolute", top: 0, bottom: 0, left: -400 + p * 2720, width: 360, background: `linear-gradient(90deg, transparent, ${color}33, ${color}66, ${color}33, transparent)`, transform: "skewX(-14deg)", zIndex: 50 }} />;
};

export { Img, OffthreadVideo, staticFile, AbsoluteFill };

/** Mounts children only inside [from, to] (scene seconds) with a short fade; keeps the scene clock. */
export const Show: React.FC<{ from: number; to: number; children: React.ReactNode }> = ({ from, to, children }) => {
  const frame = useCurrentFrame();
  if (frame < f(from) - 2 || frame > f(to) + 14) return null;
  const o = interpolate(frame, [f(from), f(from + 0.3), f(to), f(to + 0.4)], [0, 1, 1, 0], clamp);
  return <div style={{ position: "absolute", inset: 0, opacity: o }}>{children}</div>;
};

/** Full-bleed 1920x1080 floor plate. Video time = startFrom + time since the enclosing Sequence began. */
export const Floor: React.FC<{ start?: number; dim?: number; src?: string }> = ({ start = 0, dim = 1, src = "video/house.mp4" }) => (
  <OffthreadVideo src={staticFile(src)} muted startFrom={f(start)} style={{ position: "absolute", left: 0, top: 0, width: 1920, height: 1080, filter: dim < 1 ? `brightness(${dim})` : undefined }} />
);
