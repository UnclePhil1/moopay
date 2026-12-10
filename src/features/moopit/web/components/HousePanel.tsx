/**
 * The house agent's public record: status of its data, equity curve, and a ledger where every call, fill and exit
 * opens to the evidence behind it (which pulse, which data source, which CoinGecko endpoints, which numbers).
 */
import { useState } from "react";
import type { HouseSnapshot, LedgerEntry } from "../../server/house";
import { askConfirm } from "./ConfirmHost";

const fmtSol = (v: number) => v.toFixed(v >= 100 ? 1 : 3);
const ago = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${(s / 3600).toFixed(1)}h ago`;
};
const KIND: Record<LedgerEntry["kind"], string> = { call: "text-sky-300", buy: "text-emerald-300", rebuy: "text-emerald-200", sell: "text-amber-300", refused: "text-slate-500" };

/** Data health, stated loudly: a judge or user must never mistake a replay or stale snapshot for live data. */
export function dataStatus(snap: HouseSnapshot | null, now = Date.now()): { label: string; tone: "ok" | "warn" | "bad"; detail: string } {
  if (!snap) return { label: "CONNECTING", tone: "warn", detail: "Reaching the house agent…" };
  const p = snap.lastPulse;
  if (snap.lastError && !p) return { label: "DATA ERROR", tone: "bad", detail: snap.lastError };
  if (!p) return { label: "STARTING", tone: "warn", detail: "First scan is running" };
  const age = now - snap.lastScanAt;
  if (age > snap.scanMs * 3 + 15_000) return { label: "STALLED", tone: "bad", detail: `No scan for ${Math.round(age / 1000)}s${snap.lastError ? `: ${snap.lastError}` : ""}` };
  if (p.source === "fixture") return { label: "NOT LIVE · captured data", tone: "bad", detail: "CoinGecko is unreachable or rate-limited. The agent is NOT trading while this lasts." };
  if (p.source === "stale") return { label: "STALE DATA", tone: "warn", detail: "Showing the last good CoinGecko snapshot. New entries are paused." };
  return { label: "LIVE · CoinGecko", tone: "ok", detail: `Last scan ${Math.round(age / 1000)}s ago` };
}

function Sparkline({ points }: { points: { at: number; sol: number }[] }) {
  if (points.length < 2) return <div className="h-10 rounded bg-black/30 text-center font-mono text-[10px] leading-10 text-slate-600">curve starts after the first minute</div>;
  const w = 280, h = 40;
  const xs = points.map((p) => p.at), ys = points.map((p) => p.sol);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || 1;
  const d = points.map((p, i) => `${i ? "L" : "M"}${(((p.at - x0) / (x1 - x0 || 1)) * w).toFixed(1)},${(h - 2 - ((p.sol - lo) / span) * (h - 4)).toFixed(1)}`).join(" ");
  const up = (ys[ys.length - 1] ?? 0) >= (ys[0] ?? 0);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-10 w-full" role="img" aria-label="Vault equity over time">
      <path d={d} fill="none" stroke={up ? "#34d399" : "#f87171"} strokeWidth="1.6" />
    </svg>
  );
}

function Row({ e }: { e: LedgerEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-white/5 py-1.5 last:border-0">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="w-full text-left">
        <div className="flex items-baseline gap-2 font-mono text-[10px] text-slate-500">
          <span className={`font-bold uppercase ${KIND[e.kind]}`}>{e.kind}</span>
          <span>{ago(e.at)}</span>
          {e.evidence && <span className="ml-auto text-slate-600">{open ? "hide proof" : "show proof"}</span>}
        </div>
        <p className="text-[11px] leading-snug text-slate-200">{e.text}</p>
      </button>
      {open && e.evidence && (
        <div className="mt-1 rounded border border-white/10 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-slate-400">
          <div>source: <span className="text-slate-200">{e.evidence.source}</span> · captured {new Date(e.evidence.capturedAt).toISOString().replace("T", " ").slice(0, 19)} UTC</div>
          <div className="break-all">pulse: {e.evidence.pulseId}</div>
          <div className="break-all">token: {e.tokenAddress}</div>
          {e.evidence.bullets.length > 0 && <ul className="mt-1 list-disc pl-4 text-slate-300">{e.evidence.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}
          <div className="mt-1 text-slate-500">CoinGecko endpoints behind this call:</div>
          <ul className="pl-3">{e.evidence.endpoints.map((x) => <li key={x} className="break-all">{x}</li>)}</ul>
        </div>
      )}
    </li>
  );
}

export interface MineControls { signedIn: boolean; active: boolean; paused: boolean; onAction: (a: "start" | "pause" | "resume" | "reset") => void }

export default function HousePanel({ snap, open, onToggle, title = "AUTOPILOT 24/7", mine }: { snap: HouseSnapshot | null; open: boolean; onToggle: () => void; title?: string; mine?: MineControls }) {
  const st = dataStatus(snap);
  const tone = { ok: "bg-emerald-400", warn: "bg-amber-400", bad: "bg-red-500" }[st.tone];
  const s = snap?.state;
  const pnl = s ? ((snap!.equitySol / s.startSol - 1) * 100) : 0;
  return (
    <aside className="pointer-events-auto fixed right-2 top-44 z-30 w-[min(21rem,calc(100vw-1rem))] sm:right-4 sm:top-40" aria-label="House agent record">
      <button onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-2 rounded-xl border border-white/10 bg-[#0B0E14]/90 px-3 py-2 text-left font-mono text-[11px] font-bold tracking-wider text-slate-200 backdrop-blur">
        <span className={`h-2 w-2 shrink-0 rounded-full ${tone} ${st.tone === "ok" ? "shadow-[0_0_6px_#10b981]" : ""}`} />
        <span className="truncate">{title} · {mine && !mine.active ? "NOT STARTED" : mine?.paused ? "PAUSED" : st.label}</span>
        <span className="ml-auto text-slate-500">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="mt-1 max-h-[52vh] overflow-y-auto rounded-xl border border-white/10 bg-[#0B0E14]/95 p-3 backdrop-blur">
          {mine && !mine.active ? (
            <div className="text-[12px] leading-relaxed text-slate-300">
              {mine.signedIn ? (
                <>
                  <p>Your own paper agent trades 10 SOL on live CoinGecko data and Jupiter quotes, around the clock, even when this page is closed. It is tied to your moopay account and holds no key and no real funds.</p>
                  <button onClick={() => mine.onAction("start")} className="mt-3 w-full rounded-full border border-emerald-400 bg-emerald-400 px-3 py-2 font-mono text-[11px] font-bold tracking-wider text-black">START MY AGENT</button>
                </>
              ) : (
                <>
                  <p>Your agent is saved to your moopay account, so it needs one. Open moopay once on this device, then come back here.</p>
                  <a href="/agent" className="mt-3 block w-full rounded-full border border-white/20 px-3 py-2 text-center font-mono text-[11px] font-bold tracking-wider text-slate-100 hover:bg-white/10">OPEN MOOPAY</a>
                </>
              )}
            </div>
          ) : (
          <>
          {mine && (
            <div className="mb-2 flex gap-2">
              <button onClick={() => mine.onAction(mine.paused ? "resume" : "pause")} className="rounded-full border border-white/20 px-3 py-1 font-mono text-[10px] font-bold tracking-wider text-slate-200 hover:bg-white/10">{mine.paused ? "RESUME" : "PAUSE"}</button>
              <button onClick={async () => { if (await askConfirm({ title: "Reset your agent?", body: "Your agent goes back to a fresh 10 SOL vault. Its positions and ledger are cleared.", confirmLabel: "Reset", danger: true })) mine.onAction("reset"); }} className="rounded-full border border-red-400/40 px-3 py-1 font-mono text-[10px] font-bold tracking-wider text-red-300 hover:bg-red-500/10">RESET</button>
            </div>
          )}
          <p className={`mb-2 text-[11px] leading-snug ${st.tone === "ok" ? "text-slate-400" : st.tone === "warn" ? "text-amber-300" : "text-red-300"}`}>{st.detail}</p>
          {s ? (
            <>
              <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                <div><div className="text-[9px] tracking-widest text-slate-500">EQUITY</div><div className="text-slate-100">{fmtSol(snap!.equitySol)} SOL</div></div>
                <div><div className="text-[9px] tracking-widest text-slate-500">VS START</div><div className={pnl >= 0 ? "text-emerald-300" : "text-red-300"}>{pnl >= 0 ? "+" : ""}{pnl.toFixed(2)}%</div></div>
                <div><div className="text-[9px] tracking-widest text-slate-500">RUNNING</div><div className="text-slate-100">{Math.max(0, Math.round((Date.now() - s.startedAt) / 3_600_000))}h</div></div>
              </div>
              <div className="my-2"><Sparkline points={s.equity} /></div>
              <p className="mb-1 font-mono text-[10px] tracking-widest text-slate-500">LEDGER · tap a line for the proof</p>
              <ul>{s.ledger.length ? s.ledger.map((e) => <Row key={e.id} e={e} />) : <li className="text-[11px] text-slate-500">No calls yet. The first scan is under way.</li>}</ul>
              <p className="mt-2 text-[10px] text-slate-500">Data provided by <a href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer" className="text-slate-300 underline">CoinGecko</a></p>
              <p className="mt-2 text-[10px] leading-snug text-slate-600">Paper vault, real Jupiter quotes, no real funds. Not financial advice. {mine ? "Saved to your moopay account." : "Full ledger: /moopit/api/ledger"}</p>
            </>
          ) : null}
          </>
          )}
        </div>
      )}
    </aside>
  );
}
