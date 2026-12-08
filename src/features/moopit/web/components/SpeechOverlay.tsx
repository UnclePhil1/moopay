/**
 * HTML layer over the WebGL floor:
 *  - speech bubble pinned above the active speaker's badge. Its position is
 *    written from its own rAF loop (no React renders per frame); Framer Motion
 *    only animates the bubble in/out when the speaker changes.
 *  - bottom-center execution dock: callout, COPY CALL VIA JUPITER (vault swap),
 *    SHARE AS BLINK, and the OPEN POSITIONS & PNL drawer toggle.
 */
import { useEffect, useRef, type RefObject } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AGENT_CONFIG, type Decision, type FloorEvent } from "../../shared/personas";
import type { PitCanvasHandle } from "./PitCanvas";
import TierChips, { isTierBadge } from "./TierChips";

export interface ActiveCall {
  key: string;
  event: FloorEvent;
}

export const DECISION_STYLE: Record<Decision, { border: string; text: string; chip: string; hex: string; label: string }> = {
  EXECUTE_BUY: { border: "border-emerald-400/60", text: "text-emerald-300", chip: "bg-emerald-400 text-black", hex: "#34d399", label: "EXECUTE BUY" },
  BLOCK_RUG: { border: "border-red-500/70", text: "text-red-300", chip: "bg-red-500 text-white", hex: "#ef4444", label: "BLOCK RUG" },
  TAKE_PROFIT: { border: "border-amber-300/70", text: "text-amber-200", chip: "bg-amber-400 text-black", hex: "#fbbf24", label: "TAKE PROFIT" },
  WATCH: { border: "border-sky-400/50", text: "text-sky-300", chip: "bg-sky-400 text-black", hex: "#38bdf8", label: "WATCH" },
};

const BUBBLE_W = 300;

/** Render a headline with $SYMBOL / numbers emphasised. */
function Emph({ text, symbol, cls }: { text: string; symbol: string; cls: string }) {
  const parts = text.split(new RegExp(`(\\$?${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|[+-]?\\$?\\d[\\d.,]*[%KMB]?)`, "g"));
  return (
    <>
      {parts.map((p, i) => (i % 2 ? <span key={i} className={cls}>{p}</span> : <span key={i}>{p}</span>))}
    </>
  );
}

function Bubble({ call, pitRef }: { call: ActiveCall; pitRef: RefObject<PitCanvasHandle | null> }) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const { event } = call;
  const persona = AGENT_CONFIG[event.speakerAgentId];
  const style = DECISION_STYLE[event.decision];

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = anchorRef.current;
      const pos = pitRef.current?.getAgentScreenPos(event.speakerAgentId);
      if (el && pos) {
        // clamp so bubbles over Viper (left) / Macro (right) never clip the screen edge
        const bw = Math.min(BUBBLE_W, window.innerWidth - 32);
        const left = Math.max(16, Math.min(window.innerWidth - bw - 16, pos.x - bw / 2));
        const x = left + bw / 2;
        // and never slide up under the top HUD zone (anchor is the bubble's bottom edge)
        const top = document.getElementById("pit-top-zone")?.getBoundingClientRect().bottom ?? 0;
        const h = (el.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;
        el.style.transform = `translate3d(${x}px, ${Math.max(top + h + 14, pos.y)}px, 0)`;
        el.style.setProperty("--tail-x", `${pos.x - x}px`);
        el.style.opacity = "1";
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [event.speakerAgentId, pitRef]);

  return (
    <div ref={anchorRef} className="pointer-events-none absolute left-0 top-0 z-10 opacity-0 will-change-transform">
      <motion.div
        initial={{ opacity: 0, scale: 0.6, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.85, y: -8 }}
        transition={{ type: "spring", stiffness: 420, damping: 26 }}
        className="relative -translate-x-1/2 -translate-y-full"
        style={{ width: `min(${BUBBLE_W}px, calc(100vw - 32px))`, transformOrigin: "50% 100%" }}
      >
        <div className={`rounded-2xl border bg-slate-900/90 px-4 py-3 shadow-[0_10px_40px_rgba(0,0,0,0.5)] backdrop-blur-md ${style.border}`}>
          <div className="mb-1 flex items-center gap-2 font-mono text-[10px] font-bold tracking-widest">
            <span style={{ color: persona.css }}>{persona.name.toUpperCase()}</span>
            {event.badge && !isTierBadge(event.badge) && <span className="rounded border border-cyan-300/40 bg-cyan-300/10 px-1.5 py-0.5 text-cyan-200">{event.badge}</span>}
            <TierChips tier={event.decision === "EXECUTE_BUY" ? event.sizeTier : undefined} news={event.tags?.includes("NEWS_CATALYST")} />
            {event.tags?.includes("SMART_MONEY_BACKED") && <span className="rounded border border-amber-300/40 bg-amber-300/10 px-1.5 py-0.5 text-amber-200">SMART MONEY</span>}
            <span className={`ml-auto rounded px-1.5 py-0.5 ${style.chip}`}>{style.label}</span>
          </div>
          <p className="text-[15px] font-medium leading-snug text-slate-100">
            <Emph text={event.headline} symbol={event.tokenSymbol} cls={style.text} />
          </p>
          {event.reasoningBullets.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 border-t border-white/10 pt-1.5">
              {event.reasoningBullets.slice(0, 2).map((b, i) => (
                <li key={i} className="truncate font-mono text-[10px] text-slate-400">
                  › {b}
                </li>
              ))}
            </ul>
          )}
        </div>
        <svg className="absolute -bottom-[11px] left-1/2" style={{ transform: "translateX(calc(-50% + var(--tail-x, 0px)))" }} width="22" height="12" viewBox="0 0 22 12" aria-hidden>
          <path d="M0 0 L11 12 L22 0" fill="rgba(15,23,42,0.92)" stroke={style.hex} strokeOpacity="0.6" strokeWidth="1.5" />
        </svg>
      </motion.div>
    </div>
  );
}

export default function SpeechOverlay({
  pitRef,
  active,
  current,
  positionsCount,
  drawerOpen,
  onToggleDrawer,
}: {
  pitRef: RefObject<PitCanvasHandle | null>;
  active: ActiveCall | null;
  current: FloorEvent | null;
  positionsCount: number;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
}) {
  const style = current ? DECISION_STYLE[current.decision] : null;

  return (
    <>
      <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
        <AnimatePresence>{active && <Bubble key={active.key} call={active} pitRef={pitRef} />}</AnimatePresence>
      </div>

      {/* bottom zone: one glass execution dock (2 rows on phones, a single bar from sm) */}
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-20 flex justify-center px-3 sm:bottom-6">
        <div id="pit-dock" className="pointer-events-auto flex w-full max-w-2xl flex-col gap-2 rounded-2xl border border-white/10 bg-[#0B0E14]/85 p-2 shadow-[0_10px_50px_rgba(0,0,0,0.6)] backdrop-blur-md sm:flex-row sm:items-center sm:p-2.5 lg:max-w-4xl">
          <div className="min-w-0 flex-1 px-1.5 sm:px-2">
            {current && style ? (
              <>
                <div className="flex items-center gap-2 font-mono text-[10px] font-bold tracking-widest">
                  <span style={{ color: AGENT_CONFIG[current.speakerAgentId].css }}>{AGENT_CONFIG[current.speakerAgentId].name.toUpperCase()}</span>
                  <span className={style.text}>{style.label}</span>
                  <span className="text-slate-500 tabular-nums">conf {current.confidence}</span>
                  <TierChips tier={current.decision === "EXECUTE_BUY" ? current.sizeTier : undefined} news={current.tags?.includes("NEWS_CATALYST")} className="hidden sm:inline" />
                </div>
                <p className="truncate text-sm text-slate-200">
                  <Emph text={current.headline} symbol={current.tokenSymbol} cls={style.text} />
                </p>
              </>
            ) : (
              <p className="font-mono text-sm text-slate-500">Traders are reading the tape…</p>
            )}
          </div>
          <div className="flex shrink-0 gap-1.5 sm:gap-2">
            <button
              onClick={onToggleDrawer}
              aria-expanded={drawerOpen}
              className={`rounded-xl border px-2 py-2.5 font-mono text-[11px] font-bold tracking-wider transition sm:px-3.5 sm:text-xs tabular-nums ${
                drawerOpen ? "border-violet-400/70 bg-violet-500/20 text-violet-100" : "border-white/15 bg-white/5 text-slate-300 hover:bg-white/10"
              }`}
            >
              POSITIONS ({positionsCount})
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
