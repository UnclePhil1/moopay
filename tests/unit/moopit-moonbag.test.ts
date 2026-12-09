import test from "node:test";
import assert from "node:assert/strict";
import { cleanPump } from "./_moopit-helpers.js";
import { entryRejections, think } from "../../src/features/moopit/server/brain.js";
import { HouseAgent, type HouseDeps } from "../../src/features/moopit/server/house.js";
import { BE_LOCK_PCT, DEFAULT_SETUP, exitFor, partialDue, sanitizeSetup, type Position } from "../../src/features/moopit/shared/strategy.js";

const quote = (out: string) => ({ inputMint: "", outputMint: "", inAmount: "0", outAmount: out, otherAmountThreshold: "0", slippageBps: 300, priceImpactPct: "0.001" });

/** Buys 5_000_000_000 token units for the size; sells pay `rate` lamports per unit (0.16 = 0.16 lamports, so 5e9 units return 0.8 SOL), so SOL out scales with the units sold. */
function rig(setup = { ...DEFAULT_SETUP, allowScoutProbes: false, executionMode: "CUSTOM" as const, buySizeType: "SOL" as const, buySizeValue: 1 }) {
  let t = 1_800_000_000_000;
  let prices: Record<string, number> = {};
  let sellRate = 0.0002;
  const deps: HouseDeps = {
    pulse: async (ctx) => ({ ...(await think(await cleanPump(), ctx)), source: "live" }),
    prices: async () => prices,
    buyQuote: async () => quote("5000000000"),
    sellQuote: async (_m, atomic) => quote(String(Math.round(Number(atomic) * sellRate))),
    now: () => t,
  };
  return { agent: new HouseAgent(deps, undefined, setup), setPrices: (p: Record<string, number>) => (prices = p), setSellRate: (r: number) => (sellRate = r), advance: (ms: number) => (t += ms) };
}
const pos = (over: Partial<Position> = {}): Position => ({
  id: "p", mode: "paper", tokenAddress: "T", symbol: "T", openedBy: "bell", tokenAtomic: "1000", totalSolInvested: 1, avgEntryPriceUsd: 1, lastEntryPriceUsd: 1,
  lastPriceUsd: 1, highestPriceUsd: 1, rebuyCount: 0, dcaExhausted: false, breakEvenLocked: false, openedAt: 0, ...over,
});

// ---- accounting -----------------------------------------------------------------------

test("accounting: a stopped-out 1 SOL trade credits back what the sale returned, not zero", async () => {
  const { agent, setPrices, setSellRate, advance } = rig();
  await agent.scan();
  const p = agent.state.positions[0]!;
  assert.equal(agent.state.sol, 9);
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 0.7 });
  setSellRate(0.16); // the sale returns 0.8 SOL for the 1 SOL put in
  advance(10_000); await agent.tick();
  const c = agent.state.closed[0]!;
  assert.equal(c.reason, "SL");
  assert.equal(c.solSpent, 1);
  assert.equal(Math.round(c.solReceived * 1e4) / 1e4, 0.8);
  assert.equal(Math.round(c.pnlSol * 1e4) / 1e4, -0.2, "a -20% stop is -0.2 SOL, not -1 SOL");
  assert.equal(Math.round(agent.state.sol * 1e4) / 1e4, 9.8, "cash is 9 + 0.8");
  assert.equal(agent.realizedSol(), -0.2);
  assert.equal(Math.round(agent.equitySol() * 1e4) / 1e4, 9.8);
});

test("accounting: the realized figure always equals cash plus open cost minus the stake", async () => {
  const { agent } = rig();
  await agent.scan();
  assert.equal(agent.realizedSol(), 0, "a fresh buy is not a gain or a loss");
  assert.equal(agent.snapshot().realizedSol, 0);
});

// ---- moonbag --------------------------------------------------------------------------

test("moonbag: at +35% half is sold and banked, the rest rides on a -10% trail, and the trade's result counts both halves", async () => {
  const { agent, setPrices, setSellRate, advance } = rig();
  await agent.scan();
  const p = agent.state.positions[0]!;
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 1.36 });
  setSellRate(0.27); // half the units pay 0.675 SOL for 0.5 SOL of cost
  advance(10_000); await agent.tick();
  const half = agent.state.positions[0]!;
  assert.equal(half.partialTaken, true);
  assert.equal(half.totalSolInvested, 0.5);
  assert.equal(half.bankedCostSol, 0.5);
  assert.ok(Math.abs((half.bankedSol ?? 0) - 0.675) < 1e-6);
  assert.equal(BigInt(half.tokenAtomic), BigInt(5_000_000_000) - BigInt(2_500_000_000));
  assert.ok(Math.abs(agent.realizedSol() - 0.175) < 1e-6, "the banked profit is already realized");
  assert.ok(agent.state.ledger.some((l) => l.kind === "sell" && /Moonbag: sold 50%/.test(l.text)));

  // it does not trim twice; a 10% drop from the peak closes the rest
  advance(10_000); await agent.tick();
  assert.equal(agent.state.positions[0]!.bankedCostSol, 0.5);
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 1.36 * 0.89 });
  setSellRate(0.24);
  advance(10_000); await agent.tick();
  assert.equal(agent.state.positions.length, 0);
  const c = agent.state.closed[0]!;
  assert.equal(c.reason, "TRAIL");
  assert.equal(c.solSpent, 1, "the full cost of the trade, both halves");
  assert.ok(Math.abs(c.solReceived - (0.675 + 0.6)) < 1e-6);
  assert.ok(Math.abs(c.pnlSol - 0.275) < 1e-6);
  assert.ok(Math.abs(agent.realizedSol() - 0.275) < 1e-6, "vault total matches the trade list");
});

test("moonbag: off means no partial sale, and a take-profit at or below the target wins", () => {
  const winner = pos({ lastPriceUsd: 1.4, highestPriceUsd: 1.4 });
  assert.equal(partialDue(winner, DEFAULT_SETUP), true);
  assert.equal(partialDue(winner, { ...DEFAULT_SETUP, moonbagEnabled: false }), false);
  assert.equal(partialDue({ ...winner, partialTaken: true }, DEFAULT_SETUP), false);
  assert.equal(partialDue(winner, { ...DEFAULT_SETUP, takeProfitPct: 30 }), false);
  assert.equal(sanitizeSetup({}).partialTpPct, 35);
  assert.equal(sanitizeSetup({ partialSellPct: 500 }).partialSellPct, 90);
});

test("break-even: the lock arms at +12% and exits at +3%, and the moonbag trail is the tighter 10%", () => {
  assert.equal(DEFAULT_SETUP.breakEvenTriggerPct, 12);
  assert.equal(BE_LOCK_PCT, 3);
  const peaked = pos({ lastPriceUsd: 1.02, highestPriceUsd: 1.13 });
  assert.equal(exitFor(peaked, DEFAULT_SETUP, true), "BE", "up 13% then back to +2% is closed, never red");
  assert.equal(exitFor(pos({ lastPriceUsd: 1.1, highestPriceUsd: 1.11 }), DEFAULT_SETUP, true), null, "below the arm threshold it just holds");
  const moon = pos({ lastPriceUsd: 1.3, highestPriceUsd: 1.45, partialTaken: true, breakEvenLocked: true });
  assert.equal(exitFor(moon, DEFAULT_SETUP, true), "TRAIL", "-10.3% from the peak breaches the 10% moonbag trail");
  assert.equal(exitFor({ ...moon, partialTaken: false }, DEFAULT_SETUP, true), null, "the normal 12% trail has not been hit at -10.3%");
});

// ---- entry quality ------------------------------------------------------------------------

test("long tail only: legacy symbols, values over $25M and prices over $10 are never entries", async () => {
  const base = (await cleanPump()).pools.find((p) => p.symbol === "OMNI")!;
  assert.deepEqual(entryRejections(base), [], "the clean fixture pool is a valid entry");
  for (const s of ["ZEC", "BTC", "ETH", "SOL", "XRP", "USDC", "USDT"]) assert.match(entryRejections({ ...base, symbol: s })[0]!, /legacy asset/, s);
  assert.match(entryRejections({ ...base, fdvUsd: 25_000_001 }).join(), /long-tail cap/);
  assert.match(entryRejections({ ...base, priceUsd: 10.5 }).join(), /over \$10/);
});

test("entry window: +8% to +42% in 5m, buyers 1.4x sellers, liquidity $25K, top 10 at most 35%", async () => {
  const base = (await cleanPump()).pools.find((p) => p.symbol === "OMNI")!;
  assert.match(entryRejections({ ...base, priceChange: { ...base.priceChange, m5: 43 } }).join(), /exhaustion/);
  assert.match(entryRejections({ ...base, priceChange: { ...base.priceChange, m5: 7 } }).join(), /under \+8%/);
  assert.deepEqual(entryRejections({ ...base, priceChange: { ...base.priceChange, m5: 42 } }), []);
  assert.match(entryRejections({ ...base, txM5: { buys: 28, sells: 20 } }).join(), /no net buyers/);
  assert.deepEqual(entryRejections({ ...base, txM5: { buys: 29, sells: 20 } }), []);
  assert.match(entryRejections({ ...base, liquidityUsd: 24_999 }).join(), /liquidity/);
  assert.match(entryRejections({ ...base, risk: { ...base.risk!, top10HolderPct: 36 } }).join(), /top 10 hold 36%/);
  // a scout probe keeps its looser limits
  assert.deepEqual(entryRejections({ ...base, liquidityUsd: 16_000, risk: { ...base.risk!, top10HolderPct: 44 }, txM5: { buys: 26, sells: 20 } }, { scout: true }), []);
});

test("cooldown: a closed token is blocked by mint and by symbol", async () => {
  const { agent, setPrices, advance } = rig({ ...DEFAULT_SETUP, allowScoutProbes: false, tokenCooldownMinutes: 30 });
  await agent.scan();
  const p = agent.state.positions[0]!;
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 3 });
  advance(10_000); await agent.tick();
  assert.equal(agent.state.positions.length, 0);
  const ctx = agent.context();
  assert.ok(ctx.excludeMints.includes(p.tokenAddress));
  assert.ok(ctx.excludeSymbols.includes(p.symbol.toUpperCase()));
});
