import React from "react";
import { AbsoluteFill, Sequence, interpolate, useCurrentFrame } from "remotion";
import { Bg, Cam, Chip, Floor, Line, Ring, Sfx, clamp, useIn, useSpring } from "./kit";
import { C, FONT } from "./theme";
import { f, wt } from "./timing";

const Card: React.FC<{ at: number; out: number; role: string; name: string; color: string; lines: string[] }> = ({ at, out, role, name, color, lines }) => {
  const s = useSpring(at), o = 1 - useIn(out, 0.35);
  return (
    <div style={{ position: "absolute", left: 64, top: 300, width: 470, padding: 24, borderRadius: 18, background: "rgba(11,14,20,.9)", border: `1.5px solid ${color}`, boxShadow: `0 0 40px ${color}44`, opacity: Math.min(1, s * 2) * o, transform: `translateX(${(1 - s) * -60}px)` }}>
      <div style={{ fontFamily: FONT.mono, fontWeight: 700, fontSize: 20, letterSpacing: "0.12em", color }}>{role}</div>
      <div style={{ fontFamily: FONT.brand, fontWeight: 800, fontSize: 56, color: C.text, margin: "4px 0 14px", letterSpacing: "-0.02em" }}>{name}</div>
      <div style={{ fontFamily: FONT.ui, fontWeight: 500, fontSize: 26, color: "#cbd3e0", lineHeight: 1.4, opacity: interpolate(s, [0.3, 0.8], [0, 1], clamp) }}>{lines.join(" ")}</div>
    </div>
  );
};

/** SCENE 3: the four floor agents and the rug veto, on the full-screen floor with zoom-ins. */
export const Scene3: React.FC = () => {
  const frame = useCurrentFrame();
  const t = (re: RegExp, a = 0) => wt("v3", re, a);
  const viper = t(/^Viper/, 9), macro = t(/^Macro/, 20), iron = t(/^Ironclad/, 33), trap = t(/bundled/, 44), siren = t(/siren/, 47), bell = t(/^Bell/, 51);
  const dim = 1 - 0.72 * (1 - useIn(8.4, 0.6));
  const intro = 1 - useIn(8.4, 0.4);
  const strike = interpolate(frame, [f(1.6), f(2.2)], [0, 100], clamp);
  const veto = useIn(trap - 0.3, 0.25) * (1 - useIn(bell - 0.4, 0.3));
  const P = { viper: [878, 500], macro: [958, 515], iron: [1165, 520], bell: [890, 645] } as const;
  const Z = 1.9, dx = 190;
  const z = (p: readonly number[]) => ({ s: Z, x: p[0] - dx, y: p[1] });
  const cam = [
    { t: 0, s: 1, x: 960, y: 540 },
    { t: viper - 0.6, s: 1, x: 960, y: 540 }, { t: viper + 0.5, ...z(P.viper) },
    { t: macro - 0.6, ...z(P.viper) }, { t: macro + 0.5, ...z(P.macro) },
    { t: iron - 0.6, ...z(P.macro) }, { t: iron + 0.5, ...z(P.iron) },
    { t: trap - 0.3, ...z(P.iron) }, { t: trap + 1.2, s: 1.7, x: 1130, y: 520 },
    { t: bell - 0.8, s: 1.7, x: 1130, y: 520 }, { t: bell + 0.5, ...z(P.bell) },
    { t: 56.5, ...z(P.bell) }, { t: 58, s: 1, x: 960, y: 540 },
  ];
  return (
    <AbsoluteFill>
      <Bg />
      <div style={{ position: "absolute", inset: 0 }}>
        <Cam w={1920} h={1080} keys={cam}>
          <div style={{ position: "absolute", inset: 0, filter: `brightness(${dim})` }}>
            <Sequence from={f(1)}><Floor /></Sequence>
          </div>
          <Ring x={P.viper[0]} y={P.viper[1] - 40} at={viper + 0.8} color={C.emerald} r={70} />
          <Ring x={P.macro[0]} y={P.macro[1] - 40} at={macro + 0.8} color={C.purple} r={70} />
          <Ring x={P.iron[0]} y={P.iron[1] - 40} at={iron + 0.8} color={C.crimson} r={70} />
          <Ring x={P.bell[0]} y={P.bell[1] - 40} at={bell + 0.8} color={C.gold} r={70} />
        </Cam>
      </div>
      <div style={{ position: "absolute", inset: 0, background: C.crimson, opacity: veto * (0.06 + 0.05 * Math.sin(frame / 6)), pointerEvents: "none" }} />
      <div style={{ position: "absolute", left: 96, top: 300, opacity: intro }}>
        <div style={{ position: "relative", display: "inline-block" }}>
          <Line size={110} items={[["One blind bot", 0.5, { color: C.dim }]]} />
          <div style={{ position: "absolute", left: 0, top: "52%", height: 8, width: `${strike}%`, background: C.crimson, borderRadius: 4 }} />
        </div>
        <Line size={110} style={{ marginTop: 20 }} items={[["Four agents.", t(/four/i, 6)], ["Checks &", t(/checks/i, 6)], ["balances.", t(/balances/i, 6), { accent: true, color: C.emerald }]]} />
      </div>
      <Card at={viper + 0.4} out={macro - 0.3} role="MOMENTUM SCALPER" name="Viper" color={C.emerald} lines={["Watches new and trending Solana pools", "for early 5-minute volume breakouts", "and buyer acceleration."]} />
      <Card at={macro + 0.4} out={iron - 0.3} role="CROSS-CHAIN & NEWS RADAR" name="Macro" color={C.purple} lines={["Breaking crypto headlines,", "CoinGecko trending searches,", "smart-money wallet flows."]} />
      <Card at={iron + 0.4} out={trap - 0.4} role="RUG & RISK WARDEN" name="Ironclad" color={C.crimson} lines={["Before a single lamport is spent:", "top-10 holder concentration,", "liquidity depth, wash-trade loops."]} />
      <Card at={bell + 0.4} out={57.5} role="TRADE EXECUTOR" name="The Bell" color={C.gold} lines={["Rings the floor bell and executes", "clean entries on Solana."]} />
      <div style={{ position: "absolute", left: 64, top: 300, display: "flex", flexDirection: "column", gap: 14, alignItems: "flex-start", opacity: veto }}>
        <Chip at={trap} label="BLOCK RUG · Ironclad veto" color={C.crimson} size={24} />
        <Chip at={siren + 0.1} label="VETOED" color={C.crimson} size={34} />
      </div>
      <Sfx at={viper} name="click" /><Sfx at={macro} name="ping" /><Sfx at={iron} name="click" /><Sfx at={siren} name="thud" vol={0.14} /><Sfx at={bell + 0.2} name="bell" vol={0.12} />
    </AbsoluteFill>
  );
};
