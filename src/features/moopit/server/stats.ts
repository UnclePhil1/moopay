/**
 * Team-only moopit counters that outlive any one agent. A member's vault can be refilled (which wipes its own scan counts and closed trades),
 * an account can leave, and the ledger keeps only the newest trades, so none of the all-time numbers can be worked out from the agents themselves.
 * This file keeps them: it is told what happened (never what a member holds), keeps plain numbers and a few capped lists of public token mints, and saves them.
 */
import type { FloorPulse } from "./brain.js";
import type { ClosedTrade } from "../shared/strategy.js";
import { PAPER_START_SOL } from "../shared/strategy.js";

/** What the agents report. Every method is optional to call: the agents run the same with no sink. */
export interface StatsSink {
  scan(pulse: FloorPulse): void;
  buy(o: { sol: number; mint: string; scout: boolean }): void;
  rebuy(sol: number): void;
  partial(receivedSol: number): void;
  close(t: ClosedTrade, receivedSol: number): void;
  sellAll(): void;
  agentStarted(): void;
  agentRemoved(): void;
  refill(): void;
  desk(fresh: boolean): void;
}

export interface StatsState {
  version: 1;
  since: number;
  paper: { claims: number; refills: number; sol: number };
  scan: { checked: number; rejected: number; pulses: number };
  trades: {
    opened: number; scouts: number; rebuys: number; closed: number; wins: number; losses: number;
    buyVolumeSol: number; sellVolumeSol: number; grossProfitSol: number; grossLossSol: number; sellAllPresses: number;
    best: { symbol: string; pnlSol: number } | null; worst: { symbol: string; pnlSol: number } | null;
    byReason: Record<string, number>;
  };
  rugsBlocked: number;
  desks: { made: number; relaunched: number };
  agents: { started: number; removed: number };
  /** Public mints the agents traded, and mints Ironclad blocked, so the counts are of different tokens, not repeats. */
  tradedMints: string[];
  blockedMints: string[];
  seenPulses: string[];
}

const TOKEN_CAP = 20_000, PULSE_CAP = 60;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

export const freshStats = (now: number): StatsState => ({
  version: 1, since: now,
  paper: { claims: 0, refills: 0, sol: 0 },
  scan: { checked: 0, rejected: 0, pulses: 0 },
  trades: { opened: 0, scouts: 0, rebuys: 0, closed: 0, wins: 0, losses: 0, buyVolumeSol: 0, sellVolumeSol: 0, grossProfitSol: 0, grossLossSol: 0, sellAllPresses: 0, best: null, worst: null, byReason: {} },
  rugsBlocked: 0, desks: { made: 0, relaunched: 0 }, agents: { started: 0, removed: 0 },
  tradedMints: [], blockedMints: [], seenPulses: [],
});

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** A saved file from an older or damaged run is repaired field by field, never trusted whole. */
export function reviveStats(saved: unknown, now: number): StatsState {
  const base = freshStats(now);
  if (!saved || typeof saved !== "object") return base;
  const s = saved as Partial<StatsState>;
  const list = (v: unknown, cap: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-cap) : []);
  const pick = (v: { symbol?: unknown; pnlSol?: unknown } | null | undefined) => (v && typeof v.symbol === "string" && Number.isFinite(v.pnlSol) ? { symbol: v.symbol.slice(0, 24), pnlSol: num(v.pnlSol) } : null);
  const t = s.trades ?? ({} as Partial<StatsState["trades"]>);
  const reasons: Record<string, number> = {};
  for (const [k, v] of Object.entries(t.byReason ?? {})) if (Number.isFinite(v)) reasons[k.slice(0, 16)] = num(v);
  return {
    version: 1, since: num(s.since) || now,
    paper: { claims: num(s.paper?.claims), refills: num(s.paper?.refills), sol: num(s.paper?.sol) },
    scan: { checked: num(s.scan?.checked), rejected: num(s.scan?.rejected), pulses: num(s.scan?.pulses) },
    trades: { opened: num(t.opened), scouts: num(t.scouts), rebuys: num(t.rebuys), closed: num(t.closed), wins: num(t.wins), losses: num(t.losses), buyVolumeSol: num(t.buyVolumeSol), sellVolumeSol: num(t.sellVolumeSol), grossProfitSol: num(t.grossProfitSol), grossLossSol: num(t.grossLossSol), sellAllPresses: num(t.sellAllPresses), best: pick(t.best), worst: pick(t.worst), byReason: reasons },
    rugsBlocked: num(s.rugsBlocked), desks: { made: num(s.desks?.made), relaunched: num(s.desks?.relaunched) }, agents: { started: num(s.agents?.started), removed: num(s.agents?.removed) },
    tradedMints: list(s.tradedMints, TOKEN_CAP), blockedMints: list(s.blockedMints, TOKEN_CAP), seenPulses: list(s.seenPulses, PULSE_CAP),
  };
}

export class MooPitStats implements StatsSink {
  state: StatsState;
  private timer: NodeJS.Timeout | undefined;
  private tradedSet: Set<string>;
  private blockedSet: Set<string>;

  constructor(saved: unknown, private save?: (s: StatsState) => void, private now: () => number = Date.now) {
    this.state = reviveStats(saved, now());
    this.tradedSet = new Set(this.state.tradedMints);
    this.blockedSet = new Set(this.state.blockedMints);
  }

  private touch(): void {
    if (!this.save) return;
    this.timer ??= setTimeout(() => { this.timer = undefined; this.flush(); }, 5_000).unref();
  }
  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    this.save?.({ ...this.state, tradedMints: [...this.tradedSet].slice(-TOKEN_CAP), blockedMints: [...this.blockedSet].slice(-TOKEN_CAP) });
  }

  /** One floor scan (one CoinGecko snapshot), counted once however many agents, or how many times the brain, read it. */
  scan(p: FloorPulse): void {
    const s = this.state, key = `${p.mode}:${p.capturedAt}`; // a pulse id is new every time the brain runs; the snapshot it read is the scan
    if (s.seenPulses.includes(key)) return;
    s.seenPulses = [...s.seenPulses, key].slice(-PULSE_CAP);
    s.scan.pulses++;
    if (p.stats) { s.scan.checked += num(p.stats.checked); s.scan.rejected += num(p.stats.rejected); }
    for (const e of p.events) if (e.decision === "BLOCK_RUG" && e.tokenAddress && !this.blockedSet.has(e.tokenAddress)) { this.blockedSet.add(e.tokenAddress); s.rugsBlocked++; }
    this.touch();
  }
  buy(o: { sol: number; mint: string; scout: boolean }): void {
    const t = this.state.trades;
    t.opened++; if (o.scout) t.scouts++;
    t.buyVolumeSol = r6(t.buyVolumeSol + o.sol);
    this.tradedSet.add(o.mint);
    this.touch();
  }
  rebuy(sol: number): void { const t = this.state.trades; t.rebuys++; t.buyVolumeSol = r6(t.buyVolumeSol + sol); this.touch(); }
  partial(received: number): void { const t = this.state.trades; t.sellVolumeSol = r6(t.sellVolumeSol + received); this.touch(); }
  close(c: ClosedTrade, received: number): void {
    const t = this.state.trades;
    t.closed++; t.sellVolumeSol = r6(t.sellVolumeSol + received);
    if (c.pnlSol > 0) { t.wins++; t.grossProfitSol = r6(t.grossProfitSol + c.pnlSol); } else { t.losses++; t.grossLossSol = r6(t.grossLossSol + -c.pnlSol); }
    if (!t.best || c.pnlSol > t.best.pnlSol) t.best = { symbol: c.symbol.slice(0, 24), pnlSol: r6(c.pnlSol) };
    if (!t.worst || c.pnlSol < t.worst.pnlSol) t.worst = { symbol: c.symbol.slice(0, 24), pnlSol: r6(c.pnlSol) };
    t.byReason[c.reason] = (t.byReason[c.reason] ?? 0) + 1;
    this.tradedSet.add(c.tokenAddress);
    this.touch();
  }
  sellAll(): void { this.state.trades.sellAllPresses++; this.touch(); }
  agentStarted(): void { const s = this.state; s.agents.started++; s.paper.claims++; s.paper.sol = r6(s.paper.sol + PAPER_START_SOL); this.touch(); }
  agentRemoved(): void { this.state.agents.removed++; this.touch(); }
  refill(): void { const s = this.state; s.paper.refills++; s.paper.sol = r6(s.paper.sol + PAPER_START_SOL); this.touch(); }
  desk(fresh: boolean): void { if (fresh) this.state.desks.made++; else this.state.desks.relaunched++; this.touch(); }

  /** The numbers the stat page shows. */
  snapshot() {
    const s = this.state, t = s.trades;
    return {
      since: s.since,
      paper: { ...s.paper, combinedCount: s.paper.claims + s.paper.refills },
      scan: { ...s.scan, passed: Math.max(0, s.scan.checked - s.scan.rejected), rejectRate: s.scan.checked ? Math.round((s.scan.rejected / s.scan.checked) * 1000) / 10 : 0 },
      trades: { ...t, volumeSol: r6(t.buyVolumeSol + t.sellVolumeSol), netPnlSol: r6(t.grossProfitSol - t.grossLossSol), winRate: t.closed ? Math.round((t.wins / t.closed) * 1000) / 10 : 0, uniqueTokens: this.tradedSet.size },
      rugsBlocked: s.rugsBlocked, desks: s.desks, agents: s.agents,
    };
  }
}
