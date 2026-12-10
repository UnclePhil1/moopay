import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { Bg, Cam, Chip, Floor, Line, Ring, Roll, Sfx, clamp, ease, useIn, useSpring } from "./kit";
import { C, FONT } from "./theme";
import { f, wt } from "./timing";

type Row = { path: string; sub: string; color: string; at: number; end: number; ep: number };

const RowView: React.FC<{ r: Row }> = ({ r }) => {
  const frame = useCurrentFrame();
  const s = useSpring(r.at - 0.15);
  const active = frame >= f(r.at) && frame < f(r.end);
  const done = frame >= f(r.end);
  const glow = active ? 1 : 0;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 22, height: 90, padding: "0 28px", borderRadius: 18, border: `1.5px solid ${active ? r.color : "rgba(255,255,255,.12)"}`, background: active ? `${r.color}1c` : "rgba(255,255,255,.035)", boxShadow: glow ? `0 0 44px ${r.color}55` : "none", opacity: interpolate(s, [0, 0.5], [0, 1], clamp) * (done ? 0.6 : 1), transform: `translateX(${(1 - s) * 50}px) scale(${active ? 1.015 : 1})` }}>
      <i style={{ flex: "0 0 16px", height: 16, borderRadius: 16, background: active || done ? r.color : "#3a4252", boxShadow: active ? `0 0 16px ${r.color}` : "none" }} />
      <div>
        <div style={{ fontFamily: FONT.mono, fontWeight: 700, fontSize: 30, color: C.text, letterSpacing: "-0.01em", whiteSpace: "nowrap" }}>{r.path}</div>
        <div style={{ fontFamily: FONT.ui, fontWeight: 500, fontSize: 21, color: active ? "#dfe5ef" : C.dim, marginTop: 4, whiteSpace: "nowrap" }}>{r.sub}</div>
      </div>
    </div>
  );
};

const Phase: React.FC<{ at: number; end: number; k: string; text: string; color: string }> = ({ at, end, k, text, color }) => {
  const s = useSpring(at), o = 1 - useIn(end, 0.3);
  return (
    <div style={{ position: "absolute", left: 1290, top: 250, width: 540, opacity: Math.min(1, s * 2) * o, transform: `translateY(${(1 - s) * 30}px)` }}>
      <div style={{ fontFamily: FONT.mono, fontWeight: 700, fontSize: 22, letterSpacing: "0.16em", color }}>{k}</div>
      <div style={{ fontFamily: FONT.brand, fontWeight: 800, fontSize: 68, lineHeight: 1.05, color: C.text, letterSpacing: "-0.02em", marginTop: 12 }}>{text}</div>
    </div>
  );
};

/** SCENE 4: all 12 CoinGecko endpoints, timed to the new voiceover, then exits and the paper/live vaults. */
export const Scene4: React.FC = () => {
  const frame = useCurrentFrame();
  const t = (re: RegExp, a = 0) => wt("v4", re, a);
  const mega = t(/^mega/i, 6), ohlcv = t(/OHLCV/i, 18), trendP = t(/^trending/i, 21.5), cats = t(/categories/i, 24), whale = t(/^tracked/i, 26.5);
  const info = t(/^info/i, 29), trades = t(/^trades/i, 33), price = t(/^price/i, 38), five = t(/^5$/, 42.5);
  const dca = t(/^DCA/i, 44), be = t(/^break/i, 46.5), panic = t(/^panic/i, 49), paper = t(/^paper/i, 52.5), live = t(/^live/i, 54);
  const jup = t(/^Jupiter/i, 37);
  const rows: Row[] = [
    { path: "/onchain/pools/megafilter", sub: "Pre-screens liquidity ≥ $15k, volume ≥ $25k, holders ≥ 100 & GT score", color: C.emerald, at: mega, end: ohlcv - 0.4, ep: 1 },
    { path: "/tokens/{mint}/ohlcv/minute", sub: "5m breakout candles & position charts", color: C.purple, at: ohlcv - 0.2, end: trendP - 0.3, ep: 1 },
    { path: "/trending_pools & /new_pools", sub: "Viper's early Solana volume & launch feed", color: C.purple, at: trendP - 0.2, end: cats - 0.3, ep: 2 },
    { path: "/coins/categories & /search/trending", sub: "Macro's cross-chain & search catalyst radar", color: C.purple, at: cats - 0.2, end: whale - 0.3, ep: 2 },
    { path: "/wallets/{address}/trades & /top_traders", sub: "Tracked whale mirroring & smart-money PnL", color: C.purple, at: whale - 0.2, end: info - 0.6, ep: 2 },
    { path: "/tokens/{mint}/info & /pools/{pool}/trades", sub: "Top-10 holder check & Sybil wash-trade veto", color: C.crimson, at: info - 0.4, end: price - 1.6, ep: 2 },
    { path: "/simple/networks/solana/token_price & /pools/multi", sub: "5s live price & liquidity checks for TP, SL & DCA", color: C.gold, at: price - 0.3, end: panic - 0.3, ep: 2 },
  ];
  const count = rows.reduce((n, r) => n + (frame >= f(r.at) ? r.ep : 0), 0);
  const cardIn = useSpring(mega - 0.5);
  const cardOut = 1 - useIn(panic - 0.3, 0.4);
  const hud = useIn(panic - 0.4, 0.5) * (1 - useIn(paper - 0.5, 0.4));
  const vault = useIn(paper - 0.5, 0.5);
  const introOut = 1 - useIn(mega - 0.7, 0.4);
  return (
    <AbsoluteFill>
      <Bg />
      {/* dimmed live floor behind the data layer */}
      <AbsoluteFill style={{ opacity: 1 - Math.max(hud, vault) }}><Floor dim={0.28} /></AbsoluteFill>
      <AbsoluteFill style={{ background: "linear-gradient(90deg, rgba(7,9,13,.55), rgba(7,9,13,.15) 70%)", opacity: 1 - Math.max(hud, vault) }} />

      {/* A: grounded in real CoinGecko data */}
      <div style={{ position: "absolute", left: 96, top: 270, opacity: introOut }}>
        <Line size={120} items={[["Every decision", 0.3], ["is grounded", 1.9]]} />
        <Line size={120} style={{ marginTop: 14 }} items={[["in real", 3.0], ["CoinGecko", 3.55, { color: "#a3e635" }], ["data.", 4.1, { accent: true }]]} />
        <Line size={96} style={{ marginTop: 40 }} items={[["Zero guesswork.", 5.0, { color: C.gold, box: C.gold }]]} />
      </div>

      {/* B: the 12-endpoint data-layer card */}
      <div style={{ position: "absolute", inset: 0, opacity: Math.min(1, cardIn * 2) * cardOut }}>
        <div style={{ position: "absolute", left: 96, top: 130, display: "flex", alignItems: "baseline", gap: 26 }}>
          <div style={{ fontFamily: FONT.mono, fontWeight: 700, fontSize: 22, letterSpacing: "0.16em", color: "#a3e635" }}>DATA LAYER</div>
          <div style={{ fontFamily: FONT.brand, fontWeight: 800, fontSize: 54, color: C.text, letterSpacing: "-0.02em" }}>CoinGecko Onchain API</div>
          <div style={{ fontFamily: FONT.mono, fontWeight: 700, fontSize: 30, color: C.emerald, marginLeft: 20 }}>{count} / 12 endpoints</div>
        </div>
        <div style={{ position: "absolute", left: 96, top: 215, width: 1130, display: "flex", flexDirection: "column", gap: 10, padding: 18, borderRadius: 26, background: "rgba(9,12,18,.82)", border: "1.5px solid rgba(255,255,255,.14)", boxShadow: `0 40px 120px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.2), 0 0 90px ${C.purple}22` }}>
          {rows.map((r) => <RowView key={r.path} r={r} />)}
        </div>
        <Phase at={mega} end={ohlcv - 0.5} k="1 · PRE-SCREEN GATE" text="Nothing hits the floor unscreened." color={C.emerald} />
        <Phase at={ohlcv - 0.2} end={info - 0.7} k="2 · DISCOVERY & CATALYSTS" text="Viper & Macro find the move." color={C.purple} />
        <Phase at={info - 0.4} end={price - 1.7} k="3 · RUG & WASH-TRADE DEFENSE" text="Ironclad checks every holder." color={C.crimson} />
        <Phase at={price - 0.3} end={panic - 0.4} k="4 · LIVE EXECUTION & EXITS" text="Every position, every 5 seconds." color={C.gold} />
        <div style={{ position: "absolute", left: 1290, top: 640, display: "flex", flexDirection: "column", gap: 14, alignItems: "flex-start" }}>
          <Chip at={jup} label="Bell enters via Jupiter" color={C.purple} size={26} />
          <Chip at={dca} label="DCA dip re-buys" color={C.purple} size={26} />
          <Chip at={be} label="break-even trailing stops" color={C.emerald} size={26} />
        </div>
      </div>

      {/* C: one-click panic, zoomed on the real HUD */}
      <AbsoluteFill style={{ opacity: hud }}>
        <Cam w={1920} h={1080} keys={[{ t: panic - 0.4, s: 1, x: 960, y: 540 }, { t: panic + 0.6, s: 2.3, x: 1560, y: 250 }, { t: paper, s: 2.3, x: 1560, y: 250 }]}>
          <Img src={staticFile("img/flow_idle.png")} style={{ width: 1920, height: 1080 }} />
          <Ring x={1808} y={102} at={panic + 0.8} dur={1.4} color={C.crimson} r={50} />
        </Cam>
        <div style={{ position: "absolute", left: 96, top: 330 }}><Line size={72} items={[["One-click", panic], ["panic", panic + 0.35, { accent: true, color: C.crimson }], ["sell all.", panic + 0.7]]} /></div>
      </AbsoluteFill>

      {/* D: paper mode, then the isolated live agent vault */}
      <AbsoluteFill style={{ opacity: vault }}>
        <Cam w={1920} h={1080} keys={[{ t: paper - 0.5, s: 1, x: 960, y: 540 }, { t: paper + 0.5, s: 1.5, x: 1100, y: 540 }, { t: 60, s: 1.5, x: 1100, y: 540 }]}>
          <Img src={staticFile("img/vault.png")} style={{ width: 1920, height: 1080 }} />
        </Cam>
        <div style={{ position: "absolute", left: 1300, top: 280, width: 520 }}>
          <div style={{ fontFamily: FONT.mono, fontWeight: 700, fontSize: 22, letterSpacing: "0.16em", color: C.gold }}>PRACTICE FIRST</div>
          <div style={{ marginTop: 14 }}><Roll from={paper} to={paper + 1.2} value={10} suffix=".0 SOL" size={110} color={C.emerald} /></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 30, alignItems: "flex-start" }}>
            <Chip at={paper + 0.3} label="paper mode · risk-free" color={C.emerald} size={28} />
            <Chip at={live} label="isolated live agent vault" color={C.purple} size={28} />
          </div>
        </div>
      </AbsoluteFill>

      <Sfx at={0.3} name="click" /><Sfx at={mega} name="ping" />
      {rows.slice(1).map((r) => <Sfx key={r.path} at={r.at} name="click" />)}
      <Sfx at={jup} name="click" /><Sfx at={panic} name="thud" /><Sfx at={paper} name="ping" /><Sfx at={live} name="bell" vol={0.1} />
    </AbsoluteFill>
  );
};
