import { cleanPump } from "./_moopit-helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { think } from "../../src/features/moopit/server/brain.js";
import { fetchSolanaPitSnapshot } from "../../src/features/moopit/server/coingecko.js";
import { HouseAgent, freshState, type HouseDeps } from "../../src/features/moopit/server/house.js";
import { DEFAULT_SETUP, acceptPrice, exitFor, sanitizeSetup, type Position } from "../../src/features/moopit/shared/strategy.js";

const quote = (out: string) => ({ inputMint: "", outputMint: "", inAmount: "0", outAmount: out, otherAmountThreshold: "0", slippageBps: 300, priceImpactPct: "0.001" });
function rig() {
  let t = 1_800_000_000_000;
  let prices: Record<string, number> = {};
  const deps: HouseDeps = {
    pulse: async (ctx) => ({ ...(await think(await cleanPump(), ctx)), source: "live" }),
    prices: async () => prices,
    buyQuote: async () => quote("5000000000"),
    sellQuote: async (_m, atomic) => quote(String(Math.round(Number(atomic) * 0.0002))),
    now: () => t,
  };
  const agent = new HouseAgent(deps, undefined, { ...DEFAULT_SETUP, allowScoutProbes: false }); // these rules are about full-size entries
  return { agent, setPrices: (p: Record<string, number>) => (prices = p), advance: (ms: number) => (t += ms) };
}
const pos = (over: Partial<Position> = {}): Position => ({
  id: "p", mode: "paper", tokenAddress: "T", symbol: "T", openedBy: "bell", tokenAtomic: "1", totalSolInvested: 1, avgEntryPriceUsd: 1, lastEntryPriceUsd: 1,
  lastPriceUsd: 1, highestPriceUsd: 1, rebuyCount: 0, dcaExhausted: false, breakEvenLocked: false, openedAt: 0, ...over,
});

test("dip rebuys are off by default", () => {
  assert.equal(DEFAULT_SETUP.dcaEnabled, false);
  assert.equal(sanitizeSetup({}).dcaEnabled, false);
});

test("the stop loss always closes the trade, even with rebuys still owed", () => {
  const dca = { ...DEFAULT_SETUP, dcaEnabled: true };
  assert.equal(exitFor(pos({ lastPriceUsd: 0.77 }), DEFAULT_SETUP, true), "SL");
  assert.equal(exitFor(pos({ lastPriceUsd: 0.77 }), dca, true), "SL", "pending rebuys do not hold the stop back");
  assert.equal(exitFor(pos({ lastPriceUsd: 0.85 }), dca, true), null, "above the stop it holds");
});

test("a rebuy trigger can never be deeper than half of the stop loss", () => {
  assert.equal(DEFAULT_SETUP.dcaTriggerDropPct, 11);
  assert.equal(DEFAULT_SETUP.stopLossPct, 22);
  assert.equal(sanitizeSetup({ stopLossPct: 18, dcaTriggerDropPct: 25 }).dcaTriggerDropPct, 9);
  assert.equal(sanitizeSetup({ stopLossPct: 18, dcaTriggerDropPct: 4.5 }).dcaTriggerDropPct, 4.5);
  assert.equal(sanitizeSetup({ stopLossPct: 30, dcaTriggerDropPct: 15 }).dcaTriggerDropPct, 15);
  assert.equal(sanitizeSetup({ stopLossPct: 10, dcaTriggerDropPct: 15 }).dcaTriggerDropPct, 5);
});

test("rebuys happen half way to the stop loss and never at or past it", async () => {
  const { agent, setPrices, advance } = rig();
  await agent.scan();
  agent.setSetup({ ...DEFAULT_SETUP, dcaEnabled: true, allowScoutProbes: false }); // stop loss 22%, rebuy trigger 11%
  const p = agent.state.positions[0]!;
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 0.95 });
  advance(10_000); await agent.tick();
  assert.equal(agent.state.positions[0]!.rebuyCount, 0, "-5% is above the trigger");
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 0.88 });
  advance(10_000); await agent.tick();
  assert.equal(agent.state.positions[0]!.rebuyCount, 1, "-12% is past the half-way trigger");
  const avg = agent.state.positions[0]!.avgEntryPriceUsd;
  setPrices({ [p.tokenAddress]: avg * 0.75 });
  advance(10_000); await agent.tick();
  assert.equal(agent.state.positions.length, 0, "-25% hit the stop loss: closed");
  assert.equal(agent.state.closed[0]?.reason, "SL");
  assert.equal(agent.state.closed[0]?.rebuys, 1, "no rebuy at or after the stop");
});

test("price sanity: one wild low print is held back until the next tick agrees", () => {
  assert.deepEqual(acceptPrice(1, 0, undefined), { accept: false, pending: undefined });
  assert.equal(acceptPrice(1, 0.9, undefined).accept, true);
  const first = acceptPrice(1, 0.01, undefined);
  assert.equal(first.accept, false);
  assert.equal(first.pending, 0.01);
  assert.equal(acceptPrice(1, 0.0105, first.pending).accept, true, "a second, agreeing tick is a real move");
  assert.equal(acceptPrice(1, 0.3, first.pending).accept, false, "a different low print is not confirmation");
});

test("a bad price print does not trigger a rebuy or a stop", async () => {
  const { agent, setPrices, advance } = rig();
  await agent.scan();
  const p = agent.state.positions[0]!;
  agent.setSetup({ ...DEFAULT_SETUP, dcaEnabled: true, allowScoutProbes: false });
  setPrices({ [p.tokenAddress]: p.lastPriceUsd * 0.001 });
  advance(10_000);
  await agent.tick();
  assert.equal(agent.state.positions.length, 1, "still open");
  assert.equal(agent.state.positions[0]!.rebuyCount, 0, "no rebuy on one wild print");
});

test("a stop-loss exit keeps the token off the buy list for hours", async () => {
  const { agent, setPrices, advance } = rig();
  await agent.scan();
  const p = agent.state.positions[0]!;
  setPrices({ [p.tokenAddress]: p.lastPriceUsd * 0.7 });
  advance(10_000);
  await agent.tick();
  assert.equal(agent.state.positions.length, 0, "a 30% fall is a real move: sold at once");
  assert.equal(agent.state.closed[0]?.reason, "SL");
  advance(2 * 3_600_000);
  assert.ok(agent.context().excludeMints.includes(p.tokenAddress), "still blocked two hours later");
});

test("older saved agents are moved to the new rules once, with DCA switched off", () => {
  const old = freshState(1);
  old.setup = { ...DEFAULT_SETUP, dcaEnabled: true };
  const a = new HouseAgent({ pulse: async () => { throw new Error("x"); }, prices: async () => ({}), buyQuote: async () => quote("1"), sellQuote: async () => quote("1"), now: () => 1 }, undefined, DEFAULT_SETUP, 30_000, 10_000, old);
  assert.equal(a.setup.dcaEnabled, false);
  assert.equal(a.state.strategyRev, 2);
  a.setSetup({ ...DEFAULT_SETUP, dcaEnabled: true });
  assert.equal(a.setup.dcaEnabled, true, "a user can switch it back on");
});
