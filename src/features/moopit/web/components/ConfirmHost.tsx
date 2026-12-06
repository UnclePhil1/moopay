/**
 * Custom confirmation dialog, a drop-in for window.confirm.
 * Mount <ConfirmHost /> once; call `await askConfirm({...})` anywhere.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

export interface ConfirmOptions {
  title: string;
  body: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** red confirm button for destructive actions */
  danger?: boolean;
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };
let show: ((p: Pending) => void) | null = null;

export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!show) { resolve(false); return; }
    show({ ...opts, resolve });
  });
}

export default function ConfirmHost() {
  const [p, setP] = useState<Pending | null>(null);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    show = (next) => setP((cur) => { cur?.resolve(false); return next; });
    return () => { show = null; };
  }, []);

  const close = (ok: boolean) => { p?.resolve(ok); setP(null); };

  useEffect(() => {
    if (!p) return;
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); p.resolve(false); setP(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p]);

  return (
    <AnimatePresence>
      {p && (
        <motion.div
          key="confirm"
          className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) close(false); }}
        >
          <motion.div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            aria-describedby="confirm-body"
            className="w-full max-w-sm rounded-2xl border border-white/12 bg-[#0b0f14]/95 p-5 shadow-2xl shadow-black/60"
            initial={{ scale: 0.94, y: 8, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={{ scale: 0.96, opacity: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
          >
            <div className="flex items-start gap-3">
              <span className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full border text-sm font-bold ${p.danger ? "border-red-400/50 bg-red-500/10 text-red-300" : "border-emerald-400/50 bg-emerald-400/10 text-emerald-300"}`} aria-hidden>!</span>
              <div className="min-w-0">
                <h2 id="confirm-title" className="text-[15px] font-semibold text-slate-100">{p.title}</h2>
                <p id="confirm-body" className="mt-1 text-[12.5px] leading-relaxed text-slate-400">{p.body}</p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => close(false)}
                className="rounded-full border border-white/15 px-4 py-1.5 font-mono text-[11px] font-bold tracking-wider text-slate-300 transition hover:bg-white/10"
              >
                {(p.cancelLabel ?? "Cancel").toUpperCase()}
              </button>
              <button
                ref={okRef}
                onClick={() => close(true)}
                className={`rounded-full border px-4 py-1.5 font-mono text-[11px] font-bold tracking-wider transition focus:outline-none focus:ring-2 ${p.danger ? "border-red-400/60 bg-red-500/20 text-red-100 hover:bg-red-500/30 focus:ring-red-400/50" : "border-emerald-400/60 bg-emerald-400/20 text-emerald-100 hover:bg-emerald-400/30 focus:ring-emerald-400/50"}`}
              >
                {(p.confirmLabel ?? "Confirm").toUpperCase()}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
