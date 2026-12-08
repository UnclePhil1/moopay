/**
 * Shareable PnL card: a 1200x675 canvas of one closed trade, exported as a PNG (download or clipboard).
 * Drawn entirely client-side from the trade record; nothing is uploaded.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { AGENT_CONFIG } from "../../shared/personas";
import type { CloseReason, ClosedTrade } from "../lib/agentVault";
import { moopitApi } from "../lib/apiConfig";

const W = 1200;
const H = 675;
const WSOL = "So11111111111111111111111111111111111111112";
const MONO = `ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
const SANS = `Inter, "Segoe UI", system-ui, sans-serif`;

const EXIT_BADGE: Record<CloseReason, string> = {
  TP: "TAKE-PROFIT • SOLANA",
  TRAIL: "AUTO-TRAIL EXIT • SOLANA",
  BE: "BREAK-EVEN LOCK • SOLANA",
  SL: "STOP-LOSS • SOLANA",
  MANUAL: "MANUAL EXIT • SOLANA",
  SELL_ALL: "SELL ALL • SOLANA",
};

const fmtMc = (v: number | undefined) =>
  !v || !Number.isFinite(v) ? "n/a" : v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${v.toFixed(0)}`;

function fmtHold(ms: number | undefined): string {
  if (!ms || ms < 0) return "n/a";
  const m = Math.round(ms / 60_000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** The numbers on the card, derived once so the canvas and the tests agree. */
export function cardFacts(t: ClosedTrade, solUsd: number | null) {
  const entryMc = t.entryFdvUsd;
  const exitMc = entryMc && t.entryPriceUsd && t.exitPriceUsd ? entryMc * (t.exitPriceUsd / t.entryPriceUsd) : undefined;
  const win = t.pnlSol >= 0;
  const sol = `${win ? "+" : "−"}${Math.abs(t.pnlSol).toFixed(2)} SOL`;
  const usd = solUsd ? ` (≈$${Math.abs(t.pnlSol * solUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` : "";
  const lead = t.leadAgent ? `${AGENT_CONFIG[t.leadAgent].name} & The Bell` : "The Bell";
  return {
    win,
    hero: `${t.pnlPct >= 0 ? "+" : "−"}${Math.abs(t.pnlPct).toFixed(1)}%`,
    readout: sol + usd,
    badge: EXIT_BADGE[t.reason] ?? "EXIT • SOLANA",
    pills: [
      ["ENTRY MC", fmtMc(entryMc)],
      ["EXIT MC", fmtMc(exitMc)],
      ["LEAD AGENT", lead],
      [t.rebuys > 0 ? "DCA / HOLD" : "HOLD TIME", `${t.rebuys > 0 ? `${t.rebuys}× DCA · ` : ""}${fmtHold(t.openedAt ? t.closedAt - t.openedAt : undefined)}`],
    ] as [string, string][],
  };
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

export function drawCard(canvas: HTMLCanvasElement, t: ClosedTrade, solUsd: number | null) {
  const c = canvas.getContext("2d");
  if (!c) return;
  const f = cardFacts(t, solUsd);
  const accent = f.win ? "#10B981" : "#EF4444";

  // background
  const bg = c.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#070B0E");
  bg.addColorStop(1, "#0D1F1A");
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);

  // isometric grid (two families of 30-degree lines)
  c.save();
  c.strokeStyle = "rgba(120,220,200,0.07)";
  c.lineWidth = 1;
  const step = 64, slope = Math.tan(Math.PI / 6);
  for (let x = -H / slope; x < W + H / slope; x += step) {
    c.beginPath(); c.moveTo(x, 0); c.lineTo(x + H / slope, H); c.stroke();
    c.beginPath(); c.moveTo(x + H / slope, 0); c.lineTo(x, H); c.stroke();
  }
  c.restore();

  // soft accent bloom behind the hero number
  const bloom = c.createRadialGradient(360, 330, 20, 360, 330, 420);
  bloom.addColorStop(0, f.win ? "rgba(16,185,129,0.20)" : "rgba(239,68,68,0.18)");
  bloom.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = bloom;
  c.fillRect(0, 0, W, H);

  // border glow, cyan to purple
  const edge = c.createLinearGradient(0, 0, W, H);
  edge.addColorStop(0, "#22D3EE");
  edge.addColorStop(1, "#A855F7");
  c.save();
  c.strokeStyle = edge;
  c.lineWidth = 3;
  c.shadowColor = "rgba(99,102,241,0.7)";
  c.shadowBlur = 24;
  roundRect(c, 14, 14, W - 28, H - 28, 26);
  c.stroke();
  c.restore();

  // brand, top left
  c.textBaseline = "alphabetic";
  c.fillStyle = "#F8FAFC";
  c.font = `800 46px ${SANS}`;
  c.fillText("MooPit", 64, 100);
  c.fillStyle = "#94A3B8";
  c.font = `600 15px ${MONO}`;
  c.fillText("BY MOOPAY • AI TRADING AGENT", 66, 128);

  // exit badge, top right
  c.font = `700 17px ${MONO}`;
  const bw = c.measureText(f.badge).width + 40;
  const paper = t.mode === "paper";
  const bx = W - 64 - bw;
  c.fillStyle = "rgba(255,255,255,0.06)";
  roundRect(c, bx, 62, bw, 44, 22);
  c.fill();
  c.strokeStyle = accent;
  c.lineWidth = 1.5;
  c.stroke();
  c.fillStyle = accent;
  c.fillText(f.badge, bx + 20, 91);
  if (paper) {
    c.font = `700 13px ${MONO}`;
    c.fillStyle = "#FBBF24";
    c.textAlign = "right";
    c.fillText("PAPER TRADE", W - 64, 130);
    c.textAlign = "left";
  }

  // sizing and catalyst pills under the brand
  {
    const pills: [string, string][] = [];
    if (t.sizeTier === "SCOUT") pills.push(["SCOUT PROBE (30%)", "#FBBF24"]);
    else if (t.sizeTier === "FULL") pills.push(["FULL CONVICTION (100%)", "#34D399"]);
    if (t.newsHeadline) pills.push(["NEWS CATALYST", "#38BDF8"]);
    let px = 64;
    c.font = `700 15px ${MONO}`;
    for (const [label, color] of pills) {
      const w = c.measureText(label).width + 32;
      c.fillStyle = "rgba(255,255,255,0.06)";
      roundRect(c, px, 150, w, 34, 17);
      c.fill();
      c.strokeStyle = color;
      c.lineWidth = 1.5;
      c.stroke();
      c.fillStyle = color;
      c.fillText(label, px + 16, 172);
      px += w + 12;
    }
  }

  // token
  c.fillStyle = "#E2E8F0";
  c.font = `700 44px ${SANS}`;
  c.fillText(`$${t.symbol}`, 64, 232);

  // hero PnL
  c.save();
  c.fillStyle = accent;
  c.shadowColor = accent;
  c.shadowBlur = 40;
  c.font = `800 190px ${MONO}`;
  c.fillText(f.hero, 56, 410);
  c.restore();
  c.fillStyle = "#CBD5E1";
  c.font = `600 40px ${MONO}`;
  c.fillText(f.readout, 64, 470);

  // stat pills
  const pw = (W - 128 - 3 * 18) / 4;
  f.pills.forEach(([k, v], i) => {
    const x = 64 + i * (pw + 18), y = 506;
    c.fillStyle = "rgba(255,255,255,0.05)";
    roundRect(c, x, y, pw, 84, 16);
    c.fill();
    c.strokeStyle = "rgba(255,255,255,0.12)";
    c.lineWidth = 1;
    c.stroke();
    c.fillStyle = "#64748B";
    c.font = `700 13px ${MONO}`;
    c.fillText(k, x + 18, y + 28);
    c.fillStyle = "#F1F5F9";
    c.font = `700 24px ${SANS}`;
    let text = v;
    while (c.measureText(text).width > pw - 36 && text.length > 4) text = text.slice(0, -2);
    c.fillText(text === v ? v : `${text}…`, x + 18, y + 62);
  });

  // attribution bar
  c.fillStyle = "#94A3B8";
  c.font = `600 18px ${MONO}`;
  c.fillText("moopay.cash/moopit", 64, 632);
  c.textAlign = "right";
  c.fillStyle = "#8DC63F";
  c.fillText("Powered by CoinGecko", W - 64, 632);
  c.textAlign = "left";
}

export default function PnlCardModal({ trade, onClose }: { trade: ClosedTrade; onClose: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [solUsd, setSolUsd] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // older trades predate entry/exit price and market cap: fill them from CoinGecko's price history at the open and close
  const [markers, setMarkers] = useState<Partial<ClosedTrade> | null>(null);
  const shown = useMemo<ClosedTrade>(() => (markers ? { ...trade, ...Object.fromEntries(Object.entries(markers).filter(([k]) => trade[k as keyof ClosedTrade] == null)) } : trade), [trade, markers]);

  // SOL price now, to put a rough dollar figure beside the SOL result; the card works without it
  useEffect(() => {
    let live = true;
    fetch(moopitApi(`prices?tokens=${WSOL}`), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { prices?: Record<string, number> } | null) => { const p = j?.prices?.[WSOL]; if (live && p && p > 0) setSolUsd(p); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (trade.entryFdvUsd || !trade.openedAt) return;
    let live = true;
    fetch(moopitApi(`trademarkers?token=${trade.tokenAddress}&opened=${trade.openedAt}&closed=${trade.closedAt}`), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((m: { entryPriceUsd: number | null; exitPriceUsd: number | null; entryFdvUsd: number | null } | null) => {
        if (live && m) setMarkers({ ...(m.entryPriceUsd ? { entryPriceUsd: m.entryPriceUsd } : {}), ...(m.exitPriceUsd ? { exitPriceUsd: m.exitPriceUsd } : {}), ...(m.entryFdvUsd ? { entryFdvUsd: m.entryFdvUsd } : {}) });
      })
      .catch(() => {});
    return () => { live = false; };
  }, [trade]);

  useEffect(() => { if (ref.current) drawCard(ref.current, shown, solUsd); }, [shown, solUsd]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const blob = () => new Promise<Blob | null>((res) => ref.current ? ref.current.toBlob(res, "image/png") : res(null));
  const file = useMemo(() => `moopit-${trade.symbol.replace(/[^A-Za-z0-9]/g, "")}-${trade.pnlPct >= 0 ? "+" : "-"}${Math.abs(trade.pnlPct).toFixed(0)}pct.png`, [trade]);

  const download = async () => {
    const b = await blob();
    if (!b) return setMsg("Could not render the image.");
    const url = URL.createObjectURL(b);
    const a = document.createElement("a");
    a.href = url; a.download = file; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    setMsg("Saved.");
  };
  const copy = async () => {
    const b = await blob();
    try {
      if (!b || !navigator.clipboard || typeof ClipboardItem === "undefined") throw new Error("unsupported");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": b })]);
      setMsg("Image copied.");
    } catch { setMsg("Your browser would not copy the image. Use Download."); }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="pointer-events-auto fixed inset-0 z-[210] flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <motion.div
        initial={{ scale: 0.95, y: 10 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.97 }}
        role="dialog"
        aria-label="Share PnL card"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl rounded-2xl border border-white/10 bg-[#0B0E14]/95 p-3 shadow-2xl sm:p-4"
      >
        <canvas ref={ref} width={W} height={H} className="aspect-[1200/675] w-full rounded-xl" aria-label={`PnL card for ${trade.symbol}`} />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button onClick={download} className="rounded-full border border-emerald-400 bg-emerald-400 px-4 py-2 font-mono text-xs font-bold tracking-wider text-black hover:bg-emerald-300">DOWNLOAD PNG</button>
          <button onClick={copy} className="rounded-full border border-white/20 px-4 py-2 font-mono text-xs font-bold tracking-wider text-slate-200 hover:bg-white/10">COPY IMAGE</button>
          {msg && <span role="status" className="font-mono text-[11px] text-slate-400">{msg}</span>}
          <button onClick={onClose} className="ml-auto font-mono text-[11px] text-slate-500 hover:text-white">CLOSE</button>
        </div>
      </motion.div>
    </motion.div>
  );
}
