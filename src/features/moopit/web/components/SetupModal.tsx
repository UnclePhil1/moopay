/**
 * ⚙️ SETUP: every user-tunable strategy knob in one dark-glass modal.
 * Edits a local draft; nothing changes until SAVE & RUN AGENT.
 */
import { useEffect, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { MAX_TRACKED_WHALES, MAX_WHALE_LABEL, isWalletAddress, pctToX, xToPct } from "../../shared/strategy";
import { checkCustomDeskExpiry } from "../../shared/customDesk";
import { BE_LOCK_PCT, DEFAULT_SETUP, MAX_PER_TRADE_SOL, sanitizeSetup, type PitSetupConfig, type VaultMode } from "../lib/agentVault";

const chip = "rounded-full border px-2.5 py-1 font-mono text-[11px] font-bold tracking-wider transition";
const on = "border-emerald-400/80 bg-emerald-400/15 text-emerald-100";
const off = "border-white/12 bg-black/30 text-slate-400 hover:text-slate-100";

function Section({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="mb-2.5 flex items-baseline gap-2">
        <span className="font-mono text-[10px] font-bold text-slate-500">{n}</span>
        <h3 className="text-[13px] font-semibold tracking-wide text-slate-100">{title}</h3>
        {hint && <span className="ml-auto text-right text-[10px] text-slate-500">{hint}</span>}
      </div>
      <div className="space-y-2.5">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
      <span className="w-32 shrink-0 font-mono text-[10px] font-bold tracking-widest text-slate-500">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

function Toggle<T extends string | boolean>({ value, options, onChange }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-full border border-white/10 bg-black/40 p-0.5">
      {options.map((o) => (
        <button
          key={String(o.v)}
          type="button"
          aria-pressed={value === o.v}
          onClick={() => onChange(o.v)}
          className={`rounded-full px-3 py-1 font-mono text-[11px] font-bold tracking-wider transition ${value === o.v ? "bg-emerald-400 text-black" : "text-slate-400 hover:text-white"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Quick-pick pills plus a free number field for anything else. */
function Pick({ value, presets, fmt, onChange, step = 1, unit, min }: { value: number; presets: number[]; fmt: (v: number) => string; onChange: (v: number) => void; step?: number; unit: string; min?: number }) {
  return (
    <>
      {presets.map((p) => (
        <button key={p} type="button" onClick={() => onChange(p)} className={`${chip} ${value === p ? on : off}`}>
          {fmt(p)}
        </button>
      ))}
      <label className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-black/30 px-2 py-0.5 font-mono text-[11px] text-slate-300 focus-within:border-emerald-400/70">
        <input
          type="number"
          inputMode="decimal"
          step={step}
          min={min}
          value={Number.isFinite(value) ? value : ""}
          onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))}
          className="w-14 bg-transparent text-right tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
          aria-label={`custom ${unit}`}
        />
        <span className="text-slate-500">{unit}</span>
      </label>
    </>
  );
}

const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** Collapsible: up to 3 Solana wallets whose buys the agent mirrors, after Ironclad's guardrails. */
function WhaleSection({ d, up }: { d: PitSetupConfig; up: <K extends keyof PitSetupConfig>(k: K, v: PitSetupConfig[K]) => void }) {
  const [open, setOpen] = useState(d.trackedWhales.length > 0);
  const [addr, setAddr] = useState("");
  const [label, setLabel] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const full = d.trackedWhales.length >= MAX_TRACKED_WHALES;

  const add = () => {
    const a = addr.trim();
    if (!isWalletAddress(a)) return setErr("That is not a valid Solana wallet address.");
    if (d.trackedWhales.some((w) => w.address === a)) return setErr("Already tracking that wallet.");
    if (full) return setErr(`Up to ${MAX_TRACKED_WHALES} wallets.`);
    up("trackedWhales", [...d.trackedWhales, { address: a, label: label.trim().slice(0, MAX_WHALE_LABEL) }]);
    up("whaleMirrorEnabled", true);
    setAddr(""); setLabel(""); setErr(null);
  };

  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-baseline gap-2 text-left">
        <span className="font-mono text-[10px] font-bold text-slate-500">5</span>
        <h3 className="text-[13px] font-semibold tracking-wide text-slate-100">🐋 Whale Shadow-Mirror (Max {MAX_TRACKED_WHALES} Wallets)</h3>
        <span className="ml-auto font-mono text-[10px] text-slate-500">{d.trackedWhales.length}/{MAX_TRACKED_WHALES} {open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="mt-2.5 space-y-2.5">
          <p className="text-[11px] leading-relaxed text-slate-500">
            When a tracked wallet net-buys $300+ of a token, your agent mirrors it only if it passes Ironclad: liquidity $20K+, top 10 holders 40% or less, no wash trading.
          </p>
          <Row label="MIRRORING">
            <Toggle value={d.whaleMirrorEnabled} options={[{ v: true, label: "ON" }, { v: false, label: "OFF" }]} onChange={(v) => up("whaleMirrorEnabled", v)} />
          </Row>
          {d.trackedWhales.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {d.trackedWhales.map((w) => (
                <li key={w.address} className="inline-flex items-center gap-1.5 rounded-full border border-cyan-300/25 bg-white/[0.04] py-1 pl-2.5 pr-1.5 font-mono text-[11px] text-slate-200 backdrop-blur" title={w.address}>
                  <span>{shortAddr(w.address)}{w.label ? ` • ${w.label}` : ""}</span>
                  <button type="button" onClick={() => up("trackedWhales", d.trackedWhales.filter((x) => x.address !== w.address))} className="grid h-4 w-4 place-items-center rounded-full text-slate-400 hover:bg-white/10 hover:text-white" aria-label={`Remove ${w.label || shortAddr(w.address)}`}>×</button>
                </li>
              ))}
            </ul>
          )}
          {!full && (
            <div className="flex flex-col gap-1.5 sm:flex-row">
              <input
                value={addr}
                onChange={(e) => { setAddr(e.target.value); setErr(null); }}
                onKeyDown={(e) => e.key === "Enter" && add()}
                placeholder="Solana wallet address"
                spellCheck={false}
                autoComplete="off"
                aria-label="Whale wallet address"
                className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/30 px-2.5 py-1.5 font-mono text-[11px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-emerald-400/70"
              />
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value.slice(0, MAX_WHALE_LABEL))}
                onKeyDown={(e) => e.key === "Enter" && add()}
                placeholder="Label (optional)"
                aria-label="Whale label"
                className="w-full rounded-lg border border-white/12 bg-black/30 px-2.5 py-1.5 font-mono text-[11px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-emerald-400/70 sm:w-32"
              />
              <button type="button" onClick={add} className="rounded-lg border border-emerald-400/60 bg-emerald-400/15 px-3 py-1.5 font-mono text-[11px] font-bold tracking-wider text-emerald-100 hover:bg-emerald-400/25">+ ADD</button>
            </div>
          )}
          {err && <p role="alert" className="text-[11px] text-red-300">{err}</p>}
        </div>
      )}
    </section>
  );
}

/** Active Playbook: the built-in MooPit desk, or the trader's own Custom Agent Desk built in the MooPay chat. */
function Playbook({ d, mode, setD, onTurnOff }: { d: PitSetupConfig; mode: VaultMode; setD: (f: (x: PitSetupConfig) => PitSetupConfig) => void; onTurnOff: (next: PitSetupConfig) => void }) {
  const desk = d.customDesk;
  const st = checkCustomDeskExpiry(desk, mode, Date.now());
  const custom = !!desk?.isActive;
  const set = (isActive: boolean) => setD((x) => (x.customDesk ? { ...x, customDesk: { ...x.customDesk, isActive } } : x));
  return (
    <section className="rounded-xl border border-white/20 bg-white/[0.04] p-3">
      <div className="mb-2.5 flex items-baseline gap-2">
        <h3 className="text-[13px] font-semibold tracking-wide text-slate-100">Active Playbook</h3>
        {desk && (
          <span className="ml-auto text-right font-mono text-[10px] font-bold tracking-wider text-white">
            {mode === "paper" ? "Paper Mode — Free Unlimited" : st.expired ? "TRIAL ENDED" : `${st.daysLeft}d left of 3-day trial`}
          </span>
        )}
      </div>
      <div className="space-y-2.5">
        <Row label="DESK">
          <Toggle value={custom} options={[{ v: false, label: "BUILT-IN MOOPIT DESK" }, { v: true, label: "CUSTOM AGENT DESK" }]} onChange={(v) => (desk ? set(v) : v && (location.href = "/agent?prefill=" + encodeURIComponent("/custom agent")))} />
        </Row>
        {desk ? (
          <>
            <p className="text-[11px] leading-relaxed text-slate-400"><b className="text-slate-200">{desk.deskName}:</b> {desk.customDirectives}</p>
            {st.banner && <p className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-2 text-[11px] text-amber-100">{st.banner}</p>}
            {custom && <button type="button" onClick={() => onTurnOff({ ...d, customDesk: { ...desk, isActive: false } })} className={`${chip} ${off}`}>TURN OFF CUSTOM DESK</button>}
          </>
        ) : (
          <p className="text-[11px] leading-relaxed text-slate-500">Write your own rules for Viper, Ironclad, Macro and The Bell in the MooPay chat. Ironclad's hard floor always stays on. Free and unlimited in Paper Mode, 3 days in Live Mode.</p>
        )}
      </div>
    </section>
  );
}

const PCT_SIZES = [2, 5, 10];
const SOL_SIZES = [0.1, 0.25, 0.5];

export default function SetupModal({
  initial,
  mode,
  onSave,
  onCancel,
}: {
  initial: PitSetupConfig;
  mode: VaultMode;
  onSave: (c: PitSetupConfig) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState<PitSetupConfig>(() => sanitizeSetup(initial));
  const up = <K extends keyof PitSetupConfig>(k: K, v: PitSetupConfig[K]) => setD((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const pctFmt = (v: number) => `${v}%`;
  const solFmt = (v: number) => `${v} SOL`;
  const sizeType = (k: "buySizeType" | "dcaRebuySizeType", vk: "buySizeValue" | "dcaRebuySizeValue", t: "PERCENT" | "SOL") =>
    setD((x) => (x[k] === t ? x : { ...x, [k]: t, [vk]: t === "SOL" ? (vk === "buySizeValue" ? 0.25 : 0.1) : vk === "buySizeValue" ? 5 : 3 }));
  const liveWarn = mode === "live" && ((d.buySizeType === "SOL" && d.buySizeValue > MAX_PER_TRADE_SOL) || (d.dcaRebuySizeType === "SOL" && d.dcaRebuySizeValue > MAX_PER_TRADE_SOL));

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm sm:p-4" onClick={onCancel}>
      <motion.div
        initial={{ scale: 0.94, y: 10 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.96 }}
        role="dialog"
        aria-label="Agent setup"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0B0E14]/90 shadow-2xl backdrop-blur-xl"
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-5 py-3.5">
          <h2 className="text-lg font-semibold text-white">⚙️ Agent Setup</h2>
          <button onClick={onCancel} className="ml-auto text-slate-500 hover:text-white" aria-label="Close setup">
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4 sm:px-5">
          <Playbook d={d} mode={mode} setD={setD} onTurnOff={(next) => onSave(next)} />
          <Section n={1} title="Initial Entry Size" hint={d.executionMode === "AGENT_AUTO" ? "agent sizes 5–20% by confidence" : undefined}>
            <Row label="MODE">
              <Toggle value={d.executionMode} options={[{ v: "AGENT_AUTO", label: "AGENT AUTO" }, { v: "CUSTOM", label: "CUSTOM" }]} onChange={(v) => up("executionMode", v)} />
            </Row>
            {d.executionMode === "CUSTOM" && (
              <>
                <Row label="SIZE BY">
                  <Toggle value={d.buySizeType} options={[{ v: "PERCENT", label: "% OF CAPITAL" }, { v: "SOL", label: "FIXED SOL" }]} onChange={(v) => sizeType("buySizeType", "buySizeValue", v)} />
                </Row>
                <Row label="BUY SIZE">
                  {d.buySizeType === "PERCENT" ? (
                    <Pick value={d.buySizeValue} presets={PCT_SIZES} fmt={pctFmt} unit="%" onChange={(v) => up("buySizeValue", v)} />
                  ) : (
                    <Pick value={d.buySizeValue} presets={SOL_SIZES} fmt={solFmt} unit="SOL" step={0.05} onChange={(v) => up("buySizeValue", v)} />
                  )}
                </Row>
              </>
            )}
            <Row label="MAX POSITIONS">
              <Pick value={d.maxConcurrentPositions} presets={[1, 3, 5]} fmt={String} unit="open" min={1} onChange={(v) => up("maxConcurrentPositions", v)} />
            </Row>
            <Row label="SCOUT PROBES">
              <Toggle value={d.allowScoutProbes} options={[{ v: true, label: "ON" }, { v: false, label: "OFF" }]} onChange={(v) => up("allowScoutProbes", v)} />
            </Row>
            <p className="text-[11px] leading-relaxed text-slate-500">
              Allow Ironclad Scout Probes (30% size on risky pumps). On a token that is not a rug but carries a caution flag, Ironclad enters at 30% of your size with a -12% stop and no rebuys. Off: those pumps are skipped.
            </p>
          </Section>

          <Section n={2} title="Dip Rebuy (DCA)" hint="the stop loss always closes the trade; rebuys come before it">
            <Row label="DCA">
              <Toggle value={d.dcaEnabled} options={[{ v: true, label: "ON" }, { v: false, label: "OFF" }]} onChange={(v) => up("dcaEnabled", v)} />
            </Row>
            {d.dcaEnabled && (
              <>
                <Row label="TRIGGER DROP">
                  {[0.25, 0.5].map((f) => {
                    const v = Math.round(d.stopLossPct * f * 100) / 100;
                    return (
                      <button key={f} type="button" onClick={() => up("dcaTriggerDropPct", v)} className={`${chip} ${Math.abs(Math.min(d.dcaTriggerDropPct, d.stopLossPct / 2) - v) < 0.01 ? on : off}`}>
                        {f === 0.25 ? "¼" : "½"} of stop loss · -{v}%
                      </button>
                    );
                  })}
                </Row>
                <Row label="REBUY BY">
                  <Toggle value={d.dcaRebuySizeType} options={[{ v: "PERCENT", label: "% OF CAPITAL" }, { v: "SOL", label: "FIXED SOL" }]} onChange={(v) => sizeType("dcaRebuySizeType", "dcaRebuySizeValue", v)} />
                </Row>
                <Row label="REBUY AMOUNT">
                  {d.dcaRebuySizeType === "PERCENT" ? (
                    <Pick value={d.dcaRebuySizeValue} presets={[2, 3, 5]} fmt={pctFmt} unit="%" onChange={(v) => up("dcaRebuySizeValue", v)} />
                  ) : (
                    <Pick value={d.dcaRebuySizeValue} presets={SOL_SIZES} fmt={solFmt} unit="SOL" step={0.05} onChange={(v) => up("dcaRebuySizeValue", v)} />
                  )}
                </Row>
                <Row label="MAX REBUYS">
                  {[1, 2, 3].map((n) => (
                    <button key={n} type="button" onClick={() => up("maxRebuysPerToken", n)} className={`${chip} ${d.maxRebuysPerToken === n ? on : off}`}>
                      {n}x
                    </button>
                  ))}
                </Row>
              </>
            )}
          </Section>

          <Section n={3} title="Smart Exits & Trailing Stop" hint="measured from the average entry">
            <Row label="TAKE PROFIT">
              <Pick value={pctToX(d.takeProfitPct)} presets={[1.5, 2, 3, 5, 10]} fmt={(v) => `${v}x`} unit="x" step={0.5} min={1.1} onChange={(v) => up("takeProfitPct", xToPct(v))} />
            </Row>
            <Row label="STOP LOSS">
              <Pick value={d.stopLossPct} presets={[12, 18, 25]} fmt={(v) => `-${v}%`} unit="%" onChange={(v) => up("stopLossPct", v)} />
            </Row>
            <Row label="BREAK-EVEN AT">
              <Pick value={d.breakEvenTriggerPct} presets={[12, 20, 30]} fmt={(v) => `+${v}% → lock +${BE_LOCK_PCT}%`} unit="%" onChange={(v) => up("breakEvenTriggerPct", v)} />
            </Row>
            <Row label="MOONBAG">
              <Toggle value={d.moonbagEnabled} options={[{ v: true, label: "ON" }, { v: false, label: "OFF" }]} onChange={(v) => up("moonbagEnabled", v)} />
            </Row>
            {d.moonbagEnabled && (
              <>
                <Row label="BANK AT">
                  <Pick value={d.partialTpPct} presets={[25, 35, 50]} fmt={(v) => `+${v}%`} unit="%" onChange={(v) => up("partialTpPct", v)} />
                </Row>
                <Row label="SELL SHARE">
                  <Pick value={d.partialSellPct} presets={[33, 50, 75]} fmt={(v) => `${v}%`} unit="%" min={10} onChange={(v) => up("partialSellPct", Math.round(v))} />
                </Row>
                <Row label="MOONBAG TRAIL">
                  <Pick value={d.moonbagTrailPct} presets={[8, 10, 15]} fmt={(v) => `-${v}% from peak`} unit="%" onChange={(v) => up("moonbagTrailPct", v)} />
                </Row>
              </>
            )}
            <Row label="TRAILING DROP">
              <Pick value={d.trailingStopDropPct} presets={[8, 12, 20]} fmt={(v) => `-${v}% from peak`} unit="%" onChange={(v) => up("trailingStopDropPct", v)} />
            </Row>
          </Section>

          <Section n={4} title="Run Timer & Cooldown">
            <Row label="SESSION">
              {[0, 15, 30, 60, 240].map((m) => (
                <button key={m} type="button" onClick={() => up("sessionDurationMinutes", m)} className={`${chip} ${d.sessionDurationMinutes === m ? on : off}`}>
                  {m === 0 ? "Unlimited" : m < 60 ? `${m}m` : `${m / 60}h`}
                </button>
              ))}
            </Row>
            <Row label="POST-CLOSE COOLDOWN">
              <Pick value={d.tokenCooldownMinutes} presets={[15, 30, 60]} fmt={(v) => `${v}m`} unit="min" min={0} onChange={(v) => up("tokenCooldownMinutes", v)} />
            </Row>
          </Section>

          <WhaleSection d={d} up={up} />

          {liveWarn && (
            <p className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-2.5 text-[11px] text-amber-200">
              Live mode caps every fill at {MAX_PER_TRADE_SOL} SOL: fixed sizes above that will be refused.
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-white/10 px-4 py-3 sm:px-5">
          <button type="button" onClick={() => setD(DEFAULT_SETUP)} className="font-mono text-[11px] text-slate-500 hover:text-slate-200">
            RESET DEFAULTS
          </button>
          <button type="button" onClick={onCancel} className="ml-auto rounded-full border border-white/15 px-4 py-2 font-mono text-xs font-bold text-slate-300 hover:text-white">
            CANCEL
          </button>
          <button
            type="button"
            onClick={() => onSave(sanitizeSetup(d))}
            className="rounded-full border border-emerald-400 bg-emerald-400 px-4 py-2 font-mono text-xs font-bold tracking-wider text-black shadow-[0_0_14px_rgba(16,185,129,0.5)] hover:bg-emerald-300"
          >
            SAVE &amp; RUN
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
