/**
 * Perimeter HUD in non-overlapping zones:
 *   top    ticker row + title / funnel pill / control pills (scroll row on phones)
 *   bottom positions slide-up sheet (the execution dock lives in SpeechOverlay)
 *   modal  Fund Agent (Wallet Adapter mounts only while it is open)
 *   modal  ⚙️ SETUP: sizing, DCA, exits, session timer (auto-entry pauses while open)
 * The canvas center stays unobstructed.
 */
import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { FloorPulse, TapeItem } from "../../server/brain";
import { fmtX, stopLossFor } from "../../shared/strategy";
import { checkCustomDeskExpiry, type CustomAgentDesk } from "../../shared/customDesk";
import TierChips from "./TierChips";
import { askConfirm } from "./ConfirmHost";
import { moopitApi } from "../lib/apiConfig";
import { BE_LOCK_PCT, CLOSE_LABEL, dcaPending, pnlPct, trailActive, useVault, type ClosedTrade, type PitSetupConfig, type VaultState } from "../lib/agentVault";
import PnlCardModal from "./PnlCardModal";
import SetupModal from "./SetupModal";

export interface Toast {
  id: number;
  tone: "ok" | "warn" | "err";
  text: string;
}

const fmtPrice = (v: number) => (v >= 1 ? v.toFixed(2) : v >= 0.01 ? v.toFixed(4) : v > 0 ? v.toPrecision(3) : "0");
const sol = (v: number) => v.toFixed(v >= 100 ? 1 : 3);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const pill =
  "rounded-full border px-3 py-1.5 font-mono text-[11px] font-bold tracking-wider transition disabled:cursor-not-allowed disabled:opacity-40";

// ---------------------------------------------------------------------------
// Top zone: ticker (row 1) + title/funnel and controls (row 2)
// ---------------------------------------------------------------------------

/** The headline Macro is reading, rotating through the freshest few. */
function NewsPillView({ news }: { news: NonNullable<FloorPulse["news"]> }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (news.length < 2) return;
    const t = setInterval(() => setI((x) => x + 1), 7000);
    return () => clearInterval(t);
  }, [news.length]);
  const n = news[i % news.length]!;
  return (
    <span className="hidden max-w-[34%] shrink-0 items-center gap-1.5 border-l border-white/10 px-3 font-mono text-[10px] text-sky-300 lg:flex" title={`${n.source}${n.ageMin != null ? ` · ${n.ageMin}m ago` : ""}: ${n.headline}`} aria-live="polite">
      <span className="font-bold tracking-wider">NEWS RADAR:</span>
      <span className="truncate text-slate-300">{n.headline}</span>
      {n.ageMin != null && <span className="shrink-0 text-slate-500">{n.ageMin}m</span>}
    </span>
  );
}

function Ticker({ tape, pulse, error }: { tape: TapeItem[]; pulse: FloorPulse | null; error: string | null }) {
  const row = (k: string) =>
    tape.map((t, i) => (
      <span key={`${k}-${t.tokenAddress}-${i}`} className="mx-3.5 inline-flex items-baseline gap-1.5 whitespace-nowrap font-mono text-xs tabular-nums">
        <span className="text-slate-600">•</span>
        <span className="font-semibold text-slate-100">${t.symbol}</span>
        <span className="text-slate-400">${fmtPrice(t.priceUsd)}</span>
        <span className={t.m5 >= 0 ? "text-emerald-400" : "text-red-400"}>
          {t.m5 >= 0 ? "+" : ""}
          {t.m5.toFixed(2)}%
        </span>
      </span>
    ));
  const status = error ? "OFFLINE" : pulse ? { live: "LIVE", cache: "LIVE", stale: "STALE", fixture: "REPLAY" }[pulse.source] : "…";

  return (
    <div className="pointer-events-auto flex h-8 items-center border-b border-white/10 bg-[#0B0E14]/90 backdrop-blur">
      <div className="relative min-w-0 flex-1 overflow-hidden" aria-label="CoinGecko Solana tape, 5 minute change">
        {tape.length ? (
          <div className="animate-tape flex w-max">
            {row("a")}
            {row("b")}
          </div>
        ) : (
          <div className="px-3 font-mono text-xs text-slate-500">Waiting for the opening bell…</div>
        )}
        <div className="pointer-events-none absolute inset-y-0 right-0 w-12 bg-gradient-to-l from-[#0B0E14] to-transparent" />
      </div>
      {pulse?.news?.length ? <NewsPillView news={pulse.news} /> : null}
      <span className="hidden shrink-0 items-center gap-1.5 px-3 font-mono text-[10px] text-slate-500 md:flex">
        <span className={`h-1.5 w-1.5 rounded-full ${error ? "bg-red-500" : status === "STALE" ? "bg-amber-400" : "bg-emerald-400 shadow-[0_0_6px_#10b981]"}`} />
        {status}
        {pulse && ` · ${pulse.engine}`}
      </span>
      <a
        href="https://www.coingecko.com/en/api"
        target="_blank"
        rel="noopener noreferrer"
        className="flex h-full shrink-0 items-center gap-1.5 border-l border-white/10 px-2.5 text-[11px] text-slate-400 hover:text-slate-200 sm:px-3"
      >
        <span className="hidden sm:inline">Powered by</span>
        <svg width="16" height="16" viewBox="0 0 32 32" aria-hidden>
          <circle cx="16" cy="16" r="15" fill="#8DC63F" />
          <circle cx="16" cy="16" r="10.5" fill="#F9E988" />
          <circle cx="19.5" cy="12.5" r="3.2" fill="#fff" />
          <circle cx="20" cy="12.5" r="1.6" fill="#0B0E14" />
        </svg>
        <span className="font-semibold text-slate-200">CoinGecko API</span>
      </a>
    </div>
  );
}

/** SCANNED | REJECTED | BOUGHT: one compact row, tabular digits so nothing jitters. */
function FunnelPill({ vault }: { vault: VaultState }) {
  return (
    <div className="inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-white/10 bg-[#0B0E14]/80 px-3 py-1 font-mono text-[11px] tabular-nums text-slate-400 backdrop-blur sm:text-xs" aria-label="Agent funnel">
      <span>
        SCANNED: <span className="text-slate-100">{vault.checkedCount.toLocaleString()}</span>
      </span>
      <span className="text-white/15">|</span>
      <span>
        REJECTED: <span className="text-red-400">{vault.rejectedCount.toLocaleString()}</span>
      </span>
      <span className="text-white/15">|</span>
      <span>
        BOUGHT: <span className="text-emerald-400">{vault.boughtCount.toLocaleString()}</span>
      </span>
    </div>
  );
}

/** Label that is concise on phones and full from `sm` up. */
const L = ({ short, long }: { short: string; long: string }) => (
  <>
    <span className="sm:hidden">{short}</span>
    <span className="hidden sm:inline">{long}</span>
  </>
);

/** Links into the moopay chat with the one command it may prefill; shows the trial clock once a desk is running. */
function DeskPill({ desk }: { desk: CustomAgentDesk | undefined }) {
  const st = checkCustomDeskExpiry(desk, "paper", Date.now());
  const label = st.running ? "Custom Desk Active" : "Build Custom Desk";
  return (
    <a href={`/agent?prefill=${encodeURIComponent("/custom agent")}`} className={`${pill} shrink-0 border-[#f4efe6] bg-[#f4efe6] text-black hover:bg-white`}>
      <L short={st.running ? " DESK ON" : " CUSTOM DESK"} long={` ${label}${st.running ? " (Paper · unlimited)" : ""}`} />
    </a>
  );
}

export interface MineHud { active: boolean; paused: boolean; onFund: () => void; onSetup: () => void; onAutoTrade: () => void; onSellAll: () => void }

function TopZone({ view, onView, vault, tape, pulse, error, mine }: { view: "house" | "mine"; onView: (v: "house" | "mine") => void; vault: VaultState; tape: TapeItem[]; pulse: FloorPulse | null; error: string | null; mine: MineHud | undefined }) {
  const open = vault.positions.length;
  const bal = sol(vault.paperSol);
  const own = view === "mine" && !!mine?.active;
  const sellAll = async () => { if (await askConfirm({ title: "Sell everything?", body: `Sell all ${open} open memecoin${open === 1 ? "" : "s"} at the current Jupiter quote and stop new buys.`, confirmLabel: "Sell all", danger: true })) mine?.onSellAll(); };

  return (
    <header id="pit-top-zone" className="pointer-events-none fixed inset-x-0 top-0 z-20">
      <Ticker tape={tape} pulse={pulse} error={error} />
      <div className="flex flex-col gap-2 px-3 pt-2 sm:px-6 sm:pt-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex flex-col items-start gap-1.5 sm:gap-2">
          <h1 className="text-lg font-bold leading-tight tracking-tight text-white drop-shadow sm:text-2xl">
            moopit: Autonomous <br className="hidden sm:block" />
            Trading Floor
          </h1>
          <FunnelPill vault={vault} />
          {view === "mine" && checkCustomDeskExpiry(vault.setup.customDesk, "paper", Date.now()).running && (
            <span title={vault.setup.customDesk?.deskName} className="pointer-events-auto rounded-full border border-white/40 bg-white/10 px-2 py-0.5 font-mono text-[10px] font-bold tracking-widest text-white">CUSTOM DESK</span>
          )}
        </div>
        <div className="flex max-w-full flex-col items-start gap-1 lg:max-w-[600px] lg:items-end">
          <div className="no-scrollbar pointer-events-auto -mx-3 flex max-w-[100vw] flex-nowrap items-center gap-1.5 overflow-x-auto px-3 sm:-mx-6 sm:gap-2 sm:px-6 lg:mx-0 lg:flex-wrap lg:justify-end lg:overflow-visible lg:px-0">
            <span className={`${pill} shrink-0 border-white/15 bg-[#0B0E14]/80 text-slate-200`}>
              ◎ <span className="tabular-nums">{view === "house" ? "HOUSE" : "YOURS"} {bal}</span> SOL
            </span>
            <span className="flex shrink-0 overflow-hidden rounded-full border border-violet-400/50" role="group" aria-label="Which agent to watch">
              {([["house", "24/7", "24/7 HOUSE"], ["mine", "MINE", "MY AGENT"]] as const).map(([v, short, long]) => (
                <button key={v} onClick={() => onView(v)} aria-pressed={view === v} className={`px-2.5 py-1.5 font-mono text-[11px] font-bold tracking-wider ${view === v ? "bg-violet-400 text-black" : "bg-[#0B0E14]/80 text-violet-200 hover:bg-violet-400/15"}`}>
                  <L short={short} long={long} />
                </button>
              ))}
            </span>
            {own && <button onClick={mine!.onFund} className={`${pill} shrink-0 border-emerald-400/50 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/20`}>
              <L short="FUND" long="+ FUND AGENT" />
            </button>}
            {own && <button onClick={mine!.onSetup} className={`${pill} shrink-0 border-sky-400/50 bg-sky-400/10 text-sky-200 hover:bg-sky-400/20`}>
              ⚙️ SETUP
            </button>}
            {own && <DeskPill desk={vault.setup.customDesk} />}
            {own && vault.sessionEndsAt && !mine!.paused && <SessionBadge endsAt={vault.sessionEndsAt} />}
            {own ? (
              <button
                onClick={mine!.onAutoTrade}
                aria-pressed={!mine!.paused}
                className={`${pill} shrink-0 ${!mine!.paused ? "border-emerald-400 bg-emerald-400 text-black shadow-[0_0_14px_rgba(16,185,129,0.6)]" : "border-white/15 bg-[#0B0E14]/80 text-slate-300 hover:text-white"}`}
              >
                <L short={`AUTO ${mine!.paused ? "OFF" : "ON"}`} long={`AUTO-TRADE: ${mine!.paused ? "OFF" : "ON"}`} />
              </button>
            ) : view === "mine" ? (
              <span className={`${pill} shrink-0 border-white/15 bg-[#0B0E14]/80 text-slate-300`}><L short="NOT STARTED" long="YOUR AGENT: NOT STARTED" /></span>
            ) : (
              <span className={`${pill} shrink-0 border-emerald-400 bg-emerald-400 text-black shadow-[0_0_14px_rgba(16,185,129,0.6)]`}><L short="AUTOPILOT" long="AUTOPILOT: ON 24/7" /></span>
            )}
            {own && <button
              onClick={sellAll}
              disabled={!open}
              className={`${pill} shrink-0 border-red-500 bg-red-600 text-white shadow-[0_0_16px_rgba(239,68,68,0.55)] hover:bg-red-500`}
            >
              <L short={`🚨 SELL ALL${open ? ` (${open})` : ""}`} long={`🚨 SELL ALL MEMECOINS${open ? ` (${open})` : ""}`} />
            </button>}
          </div>
        </div>
      </div>
    </header>
  );
}

/** Live countdown for a timed session. */
function SessionBadge({ endsAt }: { endsAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, Math.round((endsAt - now) / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const sec = left % 60;
  const txt = `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(sec).padStart(2, "0")}`;
  return (
    <span className={`${pill} shrink-0 border-amber-400/50 bg-amber-400/10 tabular-nums text-amber-200`} aria-label="Session time left">
      ⏱ {txt}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Fund Agent modal
// ---------------------------------------------------------------------------

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-black/30 px-2.5 py-2">
      <div className="text-[9px] tracking-widest text-slate-500">{label}</div>
      <div className="text-slate-100">{value}</div>
    </div>
  );
}

function FundModal({ vault, onClose, onReset }: { vault: VaultState; onClose: () => void; onReset: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <motion.div
        initial={{ scale: 0.94, y: 10 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.96 }}
        role="dialog"
        aria-label="Fund agent vault"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-white/10 bg-[#0B0E14]/95 p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">Your agent&apos;s vault</h2>
          <button onClick={onClose} className="text-slate-500 hover:text-white" aria-label="Close">
            ✕
          </button>
        </div>
        <div className="space-y-3 text-sm text-slate-300">
          <div className="grid grid-cols-2 gap-2 font-mono text-xs">
            <Stat label="PAPER BALANCE" value={`${sol(vault.paperSol)} SOL`} />
            <Stat label="OPEN POSITIONS" value={String(vault.positions.length)} />
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Your agent trades a 10 SOL paper vault. Fills use real Jupiter quotes (route, slippage and price impact) and exits use real sell quotes, so a rugged token really can&apos;t be sold. It holds no key and no real funds.
          </p>
          <button
            onClick={async () => { if (await askConfirm({ title: "Refill the vault?", body: "Your vault goes back to a fresh 10 SOL. Open positions and the ledger are cleared. Your setup is kept.", confirmLabel: "Refill to 10 SOL" })) { onReset(); onClose(); } }}
            className={`${pill} border-emerald-400/50 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/20`}
          >
            REFILL TO 10 SOL
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

/** The token's last six hours as a chart: it sits behind a position card. */
function useChart(token: string): number[] {
  const [closes, setCloses] = useState<number[]>([]);
  useEffect(() => {
    let dead = false;
    const load = () => fetch(`${moopitApi("chart")}?token=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { bars?: [number, number][] }) => { if (!dead && Array.isArray(j.bars)) setCloses(j.bars.map((b) => b[1]).filter((n) => Number.isFinite(n))); })
      .catch(() => { /* the card works without its chart */ });
    load();
    const id = setInterval(load, 60_000);
    return () => { dead = true; clearInterval(id); };
  }, [token]);
  return closes;
}

function ChartBg({ token, entry, last, up }: { token: string; entry: number; last: number; up: boolean }) {
  const bars = useChart(token);
  const pts = useMemo(() => {
    const series = last > 0 ? [...bars, last] : bars;
    if (series.length < 3) return null;
    const lo = Math.min(...series, entry > 0 ? entry : Infinity), hi = Math.max(...series, entry > 0 ? entry : 0), span = hi - lo || 1;
    const W = 300, H = 100, y = (v: number) => H - 6 - ((v - lo) / span) * (H - 12);
    const line = series.map((v, i) => `${i ? "L" : "M"}${((i / (series.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    return { line, area: `${line} L${W},${H} L0,${H} Z`, entryY: entry > 0 ? y(entry) : null, W, H };
  }, [bars, entry, last]);
  if (!pts) return null;
  const c = up ? "#34d399" : "#f87171";
  const id = `cg-${token.slice(0, 6)}`;
  return (
    <svg viewBox={`0 0 ${pts.W} ${pts.H}`} preserveAspectRatio="none" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full opacity-40">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={c} stopOpacity="0.55" /><stop offset="100%" stopColor={c} stopOpacity="0" /></linearGradient>
      </defs>
      <path d={pts.area} fill={`url(#${id})`} />
      {pts.entryY != null && <line x1="0" x2={pts.W} y1={pts.entryY} y2={pts.entryY} stroke="#94a3b8" strokeWidth="0.6" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
      <path d={pts.line} fill="none" stroke={c} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Positions & PnL slide-up sheet
// ---------------------------------------------------------------------------

function PositionsDrawer({ vault, onClose, onShare, onReset }: { vault: VaultState; onClose: () => void; onShare: (c: ClosedTrade) => void; onReset?: () => void }) {
  const positions = vault.positions;
  const closed = vault.closed;
  // the server sends the exact figure (cash + open cost - start); the listed trades are only the most recent few
  const realized = vault.realizedSol ?? closed.reduce((s, c) => s + c.pnlSol, 0);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-3">
      <motion.div
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ type: "spring", stiffness: 360, damping: 34 }}
        role="dialog"
        aria-label="Open positions and PnL"
        className="pointer-events-auto max-h-[60vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-b-0 border-white/10 bg-[#0B0E14]/95 p-4 pb-6 shadow-2xl backdrop-blur-md"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15" />
        <div className="mb-3 flex items-center justify-between gap-3 font-mono text-[10px] font-bold tracking-widest text-slate-500">
          <span className="whitespace-nowrap">
            POSITIONS<span className="hidden sm:inline"> · PAPER</span>
          </span>
          <span className="ml-auto whitespace-nowrap tabular-nums">
            REALIZED <span className={realized >= 0 ? "text-emerald-400" : "text-red-400"}>{realized >= 0 ? "+" : ""}{realized.toFixed(4)} SOL</span>
          </span>
          {onReset && (
            <button
              onClick={async () => { if (await askConfirm({ title: "Reset the paper vault?", body: "Your vault goes back to a clean 10.00 SOL. Open positions, the ledger and the realized total are cleared. Your setup is kept.", confirmLabel: "Reset to 10.0 SOL", danger: true })) { onReset(); onClose(); } }}
              className="whitespace-nowrap rounded border border-red-400/40 px-2 py-0.5 text-red-300 hover:bg-red-400/10"
            >
              <span className="sm:hidden">RESET</span><span className="hidden sm:inline">RESET PAPER VAULT (10.0 SOL)</span>
            </button>
          )}
          <button onClick={onClose} className="rounded px-1.5 text-base text-slate-400 hover:text-white" aria-label="Close positions">
            ✕
          </button>
        </div>
        {positions.length === 0 && <p className="mb-3 text-sm text-slate-500">No open memecoins yet. The agent buys when a call clears the bar.</p>}
        <ul className="space-y-2">
          {positions.map((p) => {
            const cfg = vault.setup;
            const pct = pnlPct(p);
            const tp = cfg.takeProfitPct;
            const sl = stopLossFor(p, cfg);
            const range = tp + sl;
            const zero = (sl / range) * 100;
            const width = (Math.min(Math.abs(pct), pct >= 0 ? tp : sl) / range) * 100;
            const trail = trailActive(p, cfg);
            const badges = [
              cfg.dcaEnabled && p.sizeTier !== "SCOUT" && { text: `DCA ${p.rebuyCount}/${cfg.maxRebuysPerToken}`, cls: "border-sky-400/50 text-sky-200" },
              p.partialTaken && { text: "MOONBAG", cls: "border-violet-400/60 text-violet-200" },
              (p.breakEvenLocked || trail) && { text: "BE LOCKED", cls: "border-amber-400/60 text-amber-200" },
              trail && { text: "TRAIL ACTIVE", cls: "border-emerald-400/60 text-emerald-200" },
              cfg.dcaEnabled && !dcaPending(p, cfg) && !(p.breakEvenLocked || trail) && { text: "SL ARMED", cls: "border-red-400/50 text-red-200" },
            ].filter(Boolean) as { text: string; cls: string }[];
            return (
              <li key={p.id} className="relative overflow-hidden rounded-xl border border-white/10 bg-black/30 p-3">
                <ChartBg token={p.tokenAddress} entry={p.avgEntryPriceUsd} last={p.lastPriceUsd} up={pct >= 0} />
                <div className="relative">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-100">${p.symbol}</span>
                  <span className="hidden font-mono text-[10px] text-slate-500 sm:inline">{short(p.tokenAddress)}</span>
                  <span className={`ml-auto font-mono text-sm font-bold tabular-nums ${pct >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                    {pct >= 0 ? "+" : ""}
                    {pct.toFixed(1)}%
                  </span>
                </div>
                {(p.sizeTier || p.newsHeadline) && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1 font-mono text-[9px] font-bold tracking-wider">
                    <TierChips tier={p.sizeTier} news={!!p.newsHeadline} />
                    {p.newsHeadline && <span className="min-w-0 truncate font-sans text-[10px] font-normal tracking-normal text-slate-400" title={p.newsHeadline}>{p.newsHeadline}</span>}
                  </div>
                )}
                {badges.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {badges.map((b) => (
                      <span key={b.text} className={`rounded border px-1.5 py-px font-mono text-[9px] font-bold tracking-wider ${b.cls}`}>
                        {b.text}
                      </span>
                    ))}
                  </div>
                )}
                <div className="mt-1.5 grid grid-cols-3 gap-2 font-mono text-[10px] tabular-nums text-slate-400">
                  <span>{sol(p.totalSolInvested)} SOL</span>
                  <span>avg ${fmtPrice(p.avgEntryPriceUsd)}</span>
                  <span>now ${fmtPrice(p.lastPriceUsd)}</span>
                </div>
                <div className="relative mt-2 h-1.5 rounded-full bg-white/10">
                  <div className={`absolute top-0 h-full rounded-full ${pct >= 0 ? "bg-emerald-400" : "bg-red-400"}`} style={{ left: `${pct >= 0 ? zero : zero - width}%`, width: `${width}%` }} />
                  <div className="absolute top-[-2px] h-2.5 w-px bg-slate-400" style={{ left: `${zero}%` }} />
                </div>
                <div className="mt-1 flex justify-between font-mono text-[9px] text-slate-500">
                  <span>{p.breakEvenLocked || trail ? `BE +${BE_LOCK_PCT}%` : `SL -${sl}%`}</span>
                  <span>by {p.openedBy}</span>
                  <span>TP {fmtX(tp)}</span>
                </div>
                </div>
              </li>
            );
          })}
        </ul>
        {closed.length > 0 && (
          <>
            <div className="mb-2 mt-4 font-mono text-[10px] font-bold tracking-widest text-slate-500">CLOSED</div>
            <ul className="space-y-1">
              {closed.slice(0, 8).map((c) => (
                <li key={c.id + c.closedAt} className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="text-slate-200">${c.symbol}</span>
                  <span className="rounded bg-white/5 px-1 text-[9px] text-slate-400">{CLOSE_LABEL[c.reason] ?? c.reason}</span>
                  <span className="hidden text-slate-500 sm:inline">
                    {sol(c.solSpent)} → {sol(c.solReceived)}
                  </span>
                  <span className={`ml-auto ${c.pnlSol >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                    {c.pnlPct >= 0 ? "+" : ""}
                    {c.pnlPct.toFixed(1)}%
                  </span>
                  <button type="button" onClick={() => onShare(c)} className="rounded-full border border-cyan-300/30 bg-white/[0.04] px-2 py-0.5 text-[9px] font-bold tracking-wider text-cyan-200 hover:bg-white/10" aria-label={`Share PnL card for ${c.symbol}`}>
                    SHARE PNL
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </motion.div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

export default function AgentHud({
  tape,
  pulse,
  error,
  drawerOpen,
  onCloseDrawer,
  toasts,
  view,
  onView,
  mine,
  onSaveSetup,
  onReset,
}: {
  tape: TapeItem[];
  pulse: FloorPulse | null;
  error: string | null;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  toasts: Toast[];
  view: "house" | "mine";
  onView: (v: "house" | "mine") => void;
  /** Only when the signed-in member's own agent is running. */
  mine: Omit<MineHud, "onFund" | "onSetup"> | undefined;
  onSaveSetup: (cfg: PitSetupConfig) => void;
  onReset: () => void;
}) {
  const vault = useVault();
  const [fundOpen, setFundOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [shareTrade, setShareTrade] = useState<ClosedTrade | null>(null);
  const [offer, setOffer] = useState<ClosedTrade | null>(null);
  const mountedAt = useMemo(() => Date.now(), []);
  const lastOffered = useMemo(() => ({ id: "" }), []);
  // a profitable take-profit or trailing exit that happens while this page is open: offer the card for a few seconds
  const newest = vault.closed[0];
  useEffect(() => {
    if (!newest || newest.id === lastOffered.id) return;
    lastOffered.id = newest.id;
    if (newest.closedAt > mountedAt && newest.pnlSol > 0 && (newest.reason === "TP" || newest.reason === "TRAIL")) {
      setOffer(newest);
      const id = setTimeout(() => setOffer((o) => (o?.id === newest.id ? null : o)), 15_000);
      return () => clearTimeout(id);
    }
  }, [newest, mountedAt, lastOffered]);
  const hud: MineHud | undefined = mine && { ...mine, onFund: () => setFundOpen(true), onSetup: () => setSetupOpen(true) };

  return (
    <>
      <TopZone view={view} onView={onView} vault={vault} tape={tape} pulse={pulse} error={error} mine={hud} />
      <AnimatePresence>{drawerOpen && <PositionsDrawer vault={vault} onClose={onCloseDrawer} onShare={setShareTrade} onReset={hud?.active ? onReset : undefined} />}</AnimatePresence>
      <AnimatePresence>{fundOpen && <FundModal vault={vault} onClose={() => setFundOpen(false)} onReset={onReset} />}</AnimatePresence>
      <AnimatePresence>
        {setupOpen && (
          <SetupModal
            initial={vault.setup}
            mode="paper"
            onCancel={() => setSetupOpen(false)}
            onSave={(cfg) => { setSetupOpen(false); onSaveSetup(cfg); }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>{shareTrade && <PnlCardModal trade={shareTrade} onClose={() => setShareTrade(null)} />}</AnimatePresence>
      <AnimatePresence>
        {offer && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            className="pointer-events-auto fixed inset-x-0 bottom-44 z-40 flex justify-center px-3 sm:bottom-36"
          >
            <div className="flex items-center gap-3 rounded-full border border-emerald-400/50 bg-[#0B0E14]/95 py-1.5 pl-4 pr-1.5 font-mono text-xs text-emerald-200 shadow-xl backdrop-blur">
              <span>${offer.symbol} closed +{offer.pnlPct.toFixed(1)}%</span>
              <button type="button" onClick={() => { setShareTrade(offer); setOffer(null); }} className="rounded-full border border-emerald-400 bg-emerald-400 px-3 py-1 text-[11px] font-bold tracking-wider text-black hover:bg-emerald-300">📸 SHARE PNL</button>
              <button type="button" onClick={() => setOffer(null)} className="grid h-6 w-6 place-items-center rounded-full text-slate-400 hover:bg-white/10 hover:text-white" aria-label="Dismiss">×</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* toasts sit above the dock, or under the top zone while the positions sheet is up */}
      <div className={`pointer-events-none fixed inset-x-0 z-40 flex flex-col items-center gap-2 px-3 ${drawerOpen ? "top-40 sm:top-44" : "bottom-36 sm:bottom-28"}`}>
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className={`max-w-md rounded-xl border bg-[#0B0E14]/92 px-3 py-2 text-center font-mono text-xs shadow-xl backdrop-blur ${
                t.tone === "ok" ? "border-emerald-400/50 text-emerald-200" : t.tone === "warn" ? "border-amber-400/50 text-amber-200" : "border-red-500/60 text-red-200"
              }`}
            >
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </>
  );
}
