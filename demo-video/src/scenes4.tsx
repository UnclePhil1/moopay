import React from "react";
import { AbsoluteFill, Img, Sequence, OffthreadVideo, interpolate, staticFile, useCurrentFrame } from "remotion";
import { Bg, Box, Brand, Cam, Chip, Floor, Glass, Line, Ring, Roll, Show, Sfx, Wipe, clamp, ease, useIn, useSpring } from "./kit";
import { C, FONT } from "./theme";
import { f, wt } from "./timing";

/** SCENE 5: custom desk builder in the MooPay chat, then the PnL card. */
export const Scene5: React.FC = () => {
  const frame = useCurrentFrame();
  const t = (re: RegExp, a = 0) => wt("v5", re, a);
  const lives = t(/lives/i, 1), click = t(/Clicking/i, 5.3), slash = t(/Slash/i, 9.5), plain = t(/plain/i, 11), mcap = t(/market/i, 14), hold = t(/holder/i, 16), exitT = t(/exit/i, 18), tog = t(/toggle/i, 20), closed = t(/closed/i, 23.5);
  const share = t(/shareable/i, 24), entry = t(/entry/i, 26), dcaW = t(/DCA/i, 29), lead = t(/led/i, 31);
  const SW = 1200, SH = 608; // sol1 frame
  const CW = 1500, CH = 844;
  const flip = interpolate(frame, [f(26.2), f(27.2)], [90, 0], { ...clamp, easing: ease });
  return (
    <AbsoluteFill>
      <Bg tint={C.purple} />
      <AbsoluteFill style={{ opacity: 1 - useIn(5.4, 0.2) + useIn(23.7, 0.3) + 0 }}><Floor dim={0.28} start={20} /></AbsoluteFill>
      <AbsoluteFill style={{ background: "linear-gradient(90deg, rgba(7,9,13,.6), rgba(7,9,13,.2) 70%)", opacity: 1 - useIn(5.4, 0.2) + useIn(23.7, 0.3) }} />
      {/* A: lives inside MooPay */}
      <Show from={0} to={5.4}>
        <div style={{ position: "absolute", left: 96, top: 330 }}>
          <Line size={104} items={[["Because", 0.2], ["MooPit", 0.55, { color: C.emerald }], ["lives inside", 1.0], ["MooPay,", lives + 0.4, { color: C.cream, accent: true }]]} />
          <Line size={104} style={{ marginTop: 16 }} items={[["you're never locked", 2.6], ["into one strategy.", 3.4, { accent: true, color: C.gold }]]} />
        </div>
      </Show>
      {/* B: click Build Custom Desk */}
      <Show from={5.5} to={11.4}>
        <Cam w={1920} h={1080} keys={[{ t: 5.5, s: 1, x: 960, y: 540 }, { t: click + 0.6, s: 2.6, x: 1500, y: 102 }, { t: 12, s: 2.6, x: 1500, y: 102 }]}>
          <Img src={staticFile("img/flow_idle.png")} style={{ width: 1920, height: 1080 }} />
          <Ring x={1500} y={102} at={click + 1.6} dur={1.4} color={C.cream} r={52} />
        </Cam>
        <div style={{ position: "absolute", left: 64, top: 110, width: 640 }}>
          <Line size={64} items={[["Build", click + 0.2], ["Custom", click + 0.5], ["Desk", click + 0.8, { accent: true, color: C.cream }]]} />
          <div style={{ marginTop: 26 }}><Chip at={slash} label="/custom agent" color={C.cream} size={30} /></div>
        </div>
      </Show>
      {/* C: the chat round trip, real capture */}
      <Show from={11.3} to={20.4}>
        <Cam w={1920} h={1080} keys={[{ t: 11.3, s: 1, x: 960, y: 540 }, { t: 12.4, s: 1.45, x: 960, y: 540 }, { t: 20.4, s: 1.45, x: 960, y: 540 }]}>
          <Sequence from={f(11.3)}><OffthreadVideo src={staticFile("video/flow.mp4")} muted startFrom={f(4.2)} playbackRate={1.9} style={{ width: 1920, height: 1080 }} /></Sequence>
        </Cam>
        <div style={{ position: "absolute", left: 0, right: 0, top: 22, display: "flex", gap: 16, justifyContent: "center" }}>
          <Chip at={mcap} label="market-cap caps" color={C.emerald} size={28} />
          <Chip at={hold} label="holder rules" color={C.crimson} size={28} />
          <Chip at={exitT} label="exit targets" color={C.gold} size={28} />
        </div>
      </Show>
      {/* D: toggle in SETUP */}
      <Show from={20.3} to={23.9}>
        <Cam w={1920} h={1080} keys={[{ t: 20.3, s: 1, x: 960, y: 540 }, { t: 20.9, s: 1.7, x: 960, y: 300 }, { t: 24, s: 1.7, x: 960, y: 300 }]}>
          <Sequence from={f(20.3)}><OffthreadVideo src={staticFile("video/flow.mp4")} muted startFrom={f(34.2)} style={{ width: 1920, height: 1080 }} /></Sequence>
        </Cam>
        <div style={{ position: "absolute", left: 1500, top: 300, width: 380 }}>
          <Line size={70} items={[["on or off,", tog], ["any time.", tog + 0.6, { accent: true, color: C.emerald }]]} />
          <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 14 }}>
            <Chip at={tog + 0.8} label="Built-in desk" color={C.dim} size={26} />
            <Chip at={tog + 1.2} label="Custom agent desk" color={C.emerald} size={26} />
          </div>
        </div>
      </Show>
      {/* E: shareable PnL card */}
      <Show from={23.8} to={34}>
        <div style={{ position: "absolute", left: 96, top: 130 }}><Line size={78} items={[["Every closed trade", closed - 0.1], ["is a", closed + 0.8], ["shareable", share, { accent: true, color: C.emerald }], ["card.", share + 0.4]]} /></div>
        <Glass x={96} y={380} w={820} h={300} at={closed} tilt={0.5}>
          <Cam w={820} h={300} keys={[{ t: 0, s: 0.66, x: 620, y: 181 }, { t: 25.2, s: 0.66, x: 620, y: 181 }, { t: 26.5, s: 1.0, x: 760, y: 230 }, { t: 40, s: 1.0, x: 760, y: 230 }]}>
            <Img src={staticFile("img/sol4.png")} style={{ width: 1241, height: 362 }} />
            <Ring x={996} y={233} at={25.4} dur={1.3} color={C.emerald} r={36} />
          </Cam>
        </Glass>
        <div style={{ position: "absolute", left: 1000, top: 330, width: 800, height: 450, transform: `perspective(1800px) rotateY(${flip}deg) rotateX(${flip / 6}deg)`, opacity: interpolate(flip, [60, 90], [1, 0], clamp), borderRadius: 24, overflow: "hidden", boxShadow: `0 40px 120px rgba(0,0,0,.7), 0 0 80px ${C.emerald}33`, border: "1px solid rgba(255,255,255,.2)" }}>
          <Img src={staticFile("img/moopit-pnl-card.png")} style={{ width: 800, height: 450 }} />
          <Box x={625} y={337} w={165} h={56} at={lead} color={C.gold} />
        </div>
        <div style={{ position: "absolute", left: 96, top: 740, display: "flex", gap: 16, flexWrap: "wrap", width: 840 }}>
          <Chip at={entry} label="entry & exit market caps" color={C.emerald} size={26} />
          <Chip at={dcaW} label="DCA count" color={C.purple} size={26} />
          <Chip at={lead} label="lead agent" color={C.gold} size={26} />
        </div>
      </Show>
      <Wipe at={5.4} color={C.purple} /><Wipe at={11.2} /><Wipe at={20.3} color={C.emerald} /><Wipe at={23.8} color={C.gold} />
      <Sfx at={click + 1.6} name="click" vol={0.12} /><Sfx at={11.4} name="whoosh" /><Sfx at={mcap} name="click" /><Sfx at={hold} name="click" /><Sfx at={exitT} name="click" /><Sfx at={tog + 0.8} name="click" /><Sfx at={26.4} name="whoosh" /><Sfx at={lead} name="bell" vol={0.1} />
    </AbsoluteFill>
  );
};

/** SCENE 6: outro lockup over the live floor. */
export const Scene6: React.FC = () => {
  const frame = useCurrentFrame();
  const t = (re: RegExp, a = 0) => wt("v6", re, a);
  const auto = t(/Autonomous/i, 5), risk = t(/risk/i, 5), built = t(/built/i, 6), tryW = t(/^Try/i, 9);
  const slate = useIn(9.5, 0.7), pre = 1 - slate;
  return (
    <AbsoluteFill>
      <Bg />
      <AbsoluteFill style={{ opacity: 1 - 0.6 * slate }}><Floor start={24} dim={0.38 + 0.3 * pre} /></AbsoluteFill>
      <AbsoluteFill style={{ background: `linear-gradient(90deg, rgba(7,9,13,.7), rgba(7,9,13,.15) 70%)`, opacity: pre }} />
      <AbsoluteFill style={{ background: "rgba(7,9,13,.55)", opacity: slate }} />
      <div style={{ position: "absolute", left: 96, top: 250, opacity: pre }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 28 }}>
          <Roll from={0.15} to={3.0} value={500000} suffix="+" size={250} color={C.emerald} />
        </div>
        <Line size={72} style={{ marginTop: 10 }} items={[["long-tail scans", 1.6], ["filtered to", 2.8], ["high-conviction", 3.2, { accent: true, color: C.gold }], ["trades.", 3.9]]} />
        <Line size={64} style={{ marginTop: 44 }} items={[["Autonomous.", auto, { color: C.emerald }], ["Risk-capped.", risk, { color: C.gold }], ["Built for real", built], ["Solana traders.", built + 0.5, { accent: true, color: C.cream }]]} />
      </div>
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", opacity: slate, transform: `scale(${0.94 + 0.06 * slate})` }}>
        <Brand size={210} />
        <div style={{ marginTop: 34, fontFamily: FONT.ui, fontWeight: 500, fontSize: 36, color: "#cbd3e0", textAlign: "center" }}>Autonomous Solana Long-Tail Trading Floor <span style={{ color: C.dim }}>•</span> Built on MooPay</div>
        <div style={{ marginTop: 70, display: "flex", gap: 40, alignItems: "center", fontFamily: FONT.mono, fontWeight: 700, fontSize: 30, color: C.text }}>
          <span>moopay.cash/moopit</span><i style={{ width: 2, height: 30, background: "rgba(255,255,255,.3)" }} />
          <span style={{ color: "#a3e635" }}>Powered by CoinGecko</span><i style={{ width: 2, height: 30, background: "rgba(255,255,255,.3)" }} />
          <span style={{ color: C.purple }}>Built on Solana</span>
        </div>
      </div>
      <Sfx at={0.2} name="click" /><Sfx at={tryW} name="bell" vol={0.12} />
    </AbsoluteFill>
  );
};
