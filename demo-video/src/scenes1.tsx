import React from "react";
import { AbsoluteFill, Img, OffthreadVideo, interpolate, staticFile, useCurrentFrame } from "remotion";
import { Bg, Box, Brand, Cam, Chip, Floor, Line, Ring, Roll, Sfx, Wipe, clamp, ease, useIn, useSpring } from "./kit";
import { C, FONT } from "./theme";
import { f, wt } from "./timing";

const dim = { filter: "grayscale(.55) brightness(.42) contrast(1.15)" } as const;

/** SCENE 1: the problem. Kinetic type over a rug-pull chart. */
export const Scene1: React.FC = () => {
  const frame = useCurrentFrame();
  const t = (re: RegExp, a = 0) => wt("v1", re, a);
  const rug = t(/^rug/i), bleed = t(/bleed/i), mins = t(/minutes/i);
  const human = t(/^Human/i, 9), hold = t(/holder/i, 9.5), liq = t(/liquidity/i, 9.5), news = t(/news/i, 9.5), fast = t(/fast/i, 9.5);
  const bgA = 1 - useIn(8.9, 0.4), bgB = useIn(8.9, 0.4) * (1 - useIn(13.2, 0.4)), bgC = useIn(13.2, 0.4);
  const shake = frame > f(rug) && frame < f(rug) + f(0.33) ? Math.sin((frame * 30 / 60) * 3) * 6 : 0;
  return (
    <AbsoluteFill>
      <Bg tint={C.crimson} />
      <AbsoluteFill style={{ opacity: 0.55 * bgA, transform: `translateX(${shake}px)` }}><OffthreadVideo src={staticFile("video/rug3.mp4")} muted style={{ width: "100%", height: "100%", objectFit: "cover", ...dim }} /></AbsoluteFill>
      <AbsoluteFill style={{ opacity: 0.55 * bgB }}><OffthreadVideo src={staticFile("video/rug1.mp4")} muted style={{ width: "100%", height: "100%", objectFit: "cover", ...dim }} /></AbsoluteFill>
      <AbsoluteFill style={{ opacity: 0.6 * bgC, transform: `scale(${1 + frame / 8000})` }}><Img src={staticFile("img/rug2.png")} style={{ width: "100%", height: "100%", objectFit: "cover", ...dim }} /></AbsoluteFill>
      <AbsoluteFill style={{ background: "linear-gradient(90deg, rgba(7,9,13,.92), rgba(7,9,13,.55) 60%, rgba(7,9,13,.25))" }} />

      {/* first sentence */}
      <div style={{ position: "absolute", left: 96, top: 150, opacity: 1 - useIn(9.2, 0.3) }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 24 }}>
          <Roll from={0.2} to={1.8} value={95} suffix="%" size={360} color={C.crimson} />
        </div>
        <Line size={84} style={{ marginTop: 10, maxWidth: 1500 }} items={[["of new Solana", 1.7], ["long-tail", 2.2, { accent: true }], ["tokens", 2.5], ["fail.", 3.2, { color: C.crimson }]]} />
        <Line size={72} style={{ marginTop: 26 }} items={[["rug", rug, { box: C.crimson, color: C.crimson }], ["bleed out", bleed, { box: C.gold, color: C.gold }], ["within minutes.", mins, { accent: true }]]} />
      </div>

      {/* second sentence */}
      <div style={{ position: "absolute", left: 96, top: 190, maxWidth: 1500 }}>
        <Line size={92} items={[["Humans can't audit", human, {}], ["fast enough.", fast, { accent: true, color: C.gold }]]} />
        <div style={{ display: "flex", gap: 22, marginTop: 44, flexWrap: "wrap" }}>
          <Chip at={hold} label="HOLDER CONCENTRATION" color={C.crimson} size={34} />
          <Chip at={liq} label="LIQUIDITY DEPTH" color={C.gold} size={34} />
          <Chip at={news} label="BREAKING NEWS" color={C.purple} size={34} />
        </div>
      </div>
      <Wipe at={8.8} color={C.crimson} /><Wipe at={13.1} />
      <Sfx at={0.3} name="click" /><Sfx at={rug} name="thud" /><Sfx at={human} name="click" /><Sfx at={hold} name="click" /><Sfx at={liq} name="click" /><Sfx at={news} name="click" />
    </AbsoluteFill>
  );
};

/** SCENE 2: the reveal. Logo snap, then the live floor full-screen with zoom to the CoinGecko ticker. */
export const Scene2: React.FC = () => {
  const t = (re: RegExp, a = 0) => wt("v2", re, a);
  const logo = useSpring(0.25), shrink = useIn(2.5, 0.8);
  const four = t(/four/i, 8), live = t(/live/i, 16), scan = t(/scan/i, 9);
  const fl = useIn(2.3, 0.7);
  const zin = [{ t: 0, s: 1, x: 960, y: 540 }, { t: live - 0.2, s: 1, x: 960, y: 540 }, { t: live + 0.7, s: 2.2, x: 1500, y: 245 }, { t: 20.3, s: 2.2, x: 1500, y: 245 }];
  const left = useIn(scan, 0.3) * (1 - useIn(live - 0.3, 0.3));
  return (
    <AbsoluteFill>
      <Bg />
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", opacity: 1 - shrink, transform: `scale(${0.7 + 0.3 * logo + shrink * 0.2})` }}>
        <Brand size={230} />
        <div style={{ marginTop: 34, fontFamily: FONT.ui, fontWeight: 500, fontSize: 40, color: C.dim }}>The autonomous trading floor inside <b style={{ color: C.cream }}>MooPay</b></div>
      </div>
      <div style={{ position: "absolute", inset: 0, opacity: fl }}>
        <Cam w={1920} h={1080} keys={zin}>
          <Floor />
          <Ring x={1868} y={16} at={live + 0.7} dur={2.2} color={C.emerald} r={44} />
        </Cam>
      </div>
      <div style={{ position: "absolute", left: 64, top: 330, opacity: left, display: "flex", flexDirection: "column", gap: 4 }}>
        <Line size={60} items={[["scan", scan, { color: C.emerald }]]} />
        <Line size={60} items={[["debate", scan + 0.5, { color: C.purple }]]} />
        <Line size={60} items={[["trade", scan + 1.0, { color: C.gold }]]} />
      </div>
      <div style={{ position: "absolute", left: 64, top: 640, display: "flex", flexDirection: "column", gap: 14, alignItems: "flex-start", opacity: 1 - useIn(live - 0.3, 0.3) }}>
        <Chip at={four} label="VIPER · momentum" color={C.emerald} size={22} />
        <Chip at={four + 0.3} label="MACRO · news radar" color={C.purple} size={22} />
        <Chip at={four + 0.6} label="IRONCLAD · rug warden" color={C.crimson} size={22} />
        <Chip at={four + 0.9} label="THE BELL · executor" color={C.gold} size={22} />
      </div>
      <Sfx at={0.25} name="whoosh" /><Sfx at={2.4} name="click" /><Sfx at={four} name="click" /><Sfx at={live + 0.4} name="ping" />
    </AbsoluteFill>
  );
};
