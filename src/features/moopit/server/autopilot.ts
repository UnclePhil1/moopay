import { dirname, join } from "node:path";
import { think } from "./brain.js";
import { catalystsNow } from "./newsRadar.js";
import { fetchCandles, fetchSolanaPitSnapshot, fetchTokenPrices, fetchWhaleBuys, fetchWhalePools } from "./coingecko.js";
import type { BrainContext } from "./brain.js";
import { HouseAgent } from "./house.js";
import { buyQuote, sellQuote } from "../shared/jupiter.js";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { SealedFile, type Vault } from "../../../storage/index.js";
import { MooPitMembers } from "./members.js";
import type { HouseDeps, HouseState } from "./house.js";
import { MooPitStats, type StatsSink, type StatsState } from "./stats.js";
import { PAPER_START_SOL, pnlPct } from "../shared/strategy.js";

let house: HouseAgent | null = null;
let members: MooPitMembers | null = null;
let stats: MooPitStats | null = null;
let statsFile: SealedFile | undefined;
let userOf: (req: IncomingMessage) => string | undefined = () => undefined;

export const getMembers = (): MooPitMembers | null => members;
/** The account behind a request, or undefined. Set once at startup from the agent's own store. */
export const memberOf = (req: IncomingMessage): string | undefined => userOf(req);
export const setMemberAuth = (f: (req: IncomingMessage) => string | undefined): void => { userOf = f; };

/** Adds the tracked wallets' recent buys (and pools outside the snapshot) when mirroring is on. Never throws. */
async function withWhales(snap: Awaited<ReturnType<typeof fetchSolanaPitSnapshot>>, ctx: BrainContext): Promise<BrainContext> {
  if (!ctx.whales?.length || ctx.whaleMirror === false) return ctx;
  try {
    const whaleBuys = await fetchWhaleBuys(ctx.whales.map((w) => w.address));
    return { ...ctx, whaleBuys, whalePools: await fetchWhalePools(whaleBuys, snap.pools) };
  } catch { return ctx; }
}

/** The agents report to whichever counter is running now, so they can start before it has loaded. */
const sink: StatsSink = {
  scan: (p) => stats?.scan(p), buy: (o) => stats?.buy(o), rebuy: (n) => stats?.rebuy(n), partial: (n) => stats?.partial(n), close: (t, n) => stats?.close(t, n),
  sellAll: () => stats?.sellAll(), agentStarted: () => stats?.agentStarted(), agentRemoved: () => stats?.agentRemoved(), refill: () => stats?.refill(), desk: (f) => stats?.desk(f),
};

const liveDeps = (): HouseDeps => ({
  stats: sink,
  pulse: async (ctx) => {
    const snap = await fetchSolanaPitSnapshot("live");
    // news is read from memory (refreshed in the background), so it never slows a scan
    return think(snap, { ...(await withWhales(snap, ctx)), catalysts: snap.source === "fixture" ? undefined : catalystsNow() });
  },
  prices: fetchTokenPrices,
  candles: fetchCandles,
  buyQuote: (mint, sol) => buyQuote(mint, sol),
  sellQuote: (mint, atomic, bps) => sellQuote(mint, atomic, bps),
  now: Date.now,
});

/**
 * One paper agent per moopay account, kept in a sealed file beside the app's state (same key, same volume).
 * MOOPIT_MAX_AGENTS caps how many run at once; MOOPIT_AUTOPILOT=0 turns everything off.
 */
export async function startMembers(stateFile: string, vault: Vault): Promise<MooPitMembers | null> {
  if (process.env["MOOPIT_AUTOPILOT"] === "0" || members) return members;
  const path = process.env["MOOPIT_MEMBERS_FILE"]?.trim() || join(dirname(stateFile), "moopit-members.json");
  const { file, value } = await SealedFile.open(path, z.record(z.string(), z.unknown()), vault, "state:moopit");
  const num = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isFinite(v) && v >= 1 ? v : d; };
  members = new MooPitMembers(liveDeps(), file, (value ?? {}) as Record<string, HouseState>, num("MOOPIT_MAX_AGENTS", 200), num("MOOPIT_SCAN_MS", 30_000), num("MOOPIT_TICK_MS", 10_000));
  members.start_loops();
  console.error(`[moopit] member agents running (${members.count()} restored)`);
  return members;
}

/** The running house agent, or null when autopilot is off. */
export const getHouse = (): HouseAgent | null => house;

/**
 * Starts the 24/7 paper agent on live CoinGecko and Jupiter data. State sits next to the app's own state file (the Fly volume),
 * so a restart picks up the same vault, positions and ledger. MOOPIT_AUTOPILOT=0 turns it off.
 */
export function startHouse(stateFile?: string): HouseAgent | null {
  if (process.env["MOOPIT_AUTOPILOT"] === "0" || house) return house;
  const file = process.env["MOOPIT_STATE_FILE"]?.trim() || (stateFile ? join(dirname(stateFile), "moopit-house.json") : undefined);
  const num = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isFinite(v) && v >= 5_000 ? v : d; };
  house = new HouseAgent(
    liveDeps(),
    file, undefined, num("MOOPIT_SCAN_MS", 30_000), num("MOOPIT_TICK_MS", 10_000),
  );
  house.start();
  console.error(`[moopit] house agent running (${file ? "state saved" : "state not saved"})`);
  return house;
}

/** Shutdown: write the last counts and wait until the disk has them. */
export async function closeStats(): Promise<void> { stats?.flush(); await statsFile?.flush(); }
export const getStats = (): MooPitStats | null => stats;

/** First run of the counters: start them from what the agents already hold, so the page is not blank on day one. Best effort, and said so on the page. */
function seedFrom(c: MooPitStats): void {
  const s = c.state, states = [...(house ? [house.state] : []), ...(members?.states() ?? [])];
  s.scan.checked = house?.state.checked ?? 0; s.scan.rejected = house?.state.rejected ?? 0;
  const m = members?.count() ?? 0;
  s.agents.started = m; s.paper.claims = m; s.paper.sol = m * PAPER_START_SOL;
  s.desks.made = (members?.states() ?? []).filter((x) => x.setup?.customDesk).length;
  for (const st of states) {
    s.trades.opened += st.bought;
    for (const t of st.closed) {
      s.trades.closed++; s.trades.buyVolumeSol += t.solSpent; s.trades.sellVolumeSol += t.solReceived;
      if (t.pnlSol > 0) { s.trades.wins++; s.trades.grossProfitSol += t.pnlSol; } else { s.trades.losses++; s.trades.grossLossSol += -t.pnlSol; }
      s.trades.byReason[t.reason] = (s.trades.byReason[t.reason] ?? 0) + 1;
      if (!s.trades.best || t.pnlSol > s.trades.best.pnlSol) s.trades.best = { symbol: t.symbol, pnlSol: t.pnlSol };
      if (!s.trades.worst || t.pnlSol < s.trades.worst.pnlSol) s.trades.worst = { symbol: t.symbol, pnlSol: t.pnlSol };
      s.tradedMints.push(t.tokenAddress);
    }
    for (const p of st.positions) s.tradedMints.push(p.tokenAddress);
  }
}

/** Opens the all-time counters beside the app's other state files. Call after the agents have started. */
export async function startStats(stateFile: string, vault: Vault): Promise<MooPitStats> {
  if (stats) return stats;
  const path = process.env["MOOPIT_STATS_FILE"]?.trim() || join(dirname(stateFile), "moopit-stats.json");
  const { file, value } = await SealedFile.open(path, z.unknown(), vault, "state:moopit-stats");
  const fresh = value === undefined;
  statsFile = file;
  stats = new MooPitStats(value, (v: StatsState) => file.save(v));
  if (fresh) { seedFrom(stats); stats.flush(); }
  console.error(`[moopit] team counters ${fresh ? "started from the current agents" : "restored"}`);
  return stats;
}

const round = (n: number) => Math.round(n * 1e4) / 1e4;
/** What the /stat page may see and do. Numbers only; no account ids, no tokens, no wallet. */
export const moopitAdmin = {
  data() {
    const h = house, st = members?.states() ?? [];
    return {
      stats: stats?.snapshot() ?? null,
      house: h ? {
        paused: !!h.state.paused, cashSol: round(h.state.sol), equitySol: round(h.equitySol()), realizedSol: round(h.realizedSol()), checked: h.state.checked, rejected: h.state.rejected, bought: h.state.bought, closed: h.state.closed.length, startedAt: h.state.startedAt,
        open: h.state.positions.map((p) => ({ symbol: p.symbol, pnlPct: Math.round(pnlPct(p) * 10) / 10, solIn: round(p.totalSolInvested) })),
      } : null,
      members: { total: st.length, max: members?.max ?? 0, paused: st.filter((x) => x.paused).length, withPositions: st.filter((x) => x.positions.length).length, openPositions: st.reduce((a, x) => a + x.positions.length, 0), cashSol: round(st.reduce((a, x) => a + x.sol, 0)), customDesks: st.filter((x) => x.setup?.customDesk).length, customDesksActive: st.filter((x) => x.setup?.customDesk?.isActive).length },
    };
  },
  async houseSellAll() { return house?.sellAll(); },
  houseReset(): boolean { if (!house) return false; house.resetKeepBought(); return true; },
  houseResume(): boolean { if (!house) return false; house.setPaused(false); return true; },
};
