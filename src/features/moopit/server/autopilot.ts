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

let house: HouseAgent | null = null;
let members: MooPitMembers | null = null;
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

const liveDeps = (): HouseDeps => ({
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
 * One paper agent per MooPay account, kept in a sealed file beside the app's state (same key, same volume).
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
