import { cleanPump } from "./_moopit-helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { think } from "../../src/features/moopit/server/brain.js";
import { fetchSolanaPitSnapshot } from "../../src/features/moopit/server/coingecko.js";
import { HouseAgent, type HouseDeps } from "../../src/features/moopit/server/house.js";
import { DEFAULT_SETUP, fmtX, pctToX, sanitizeSetup, xToPct } from "../../src/features/moopit/shared/strategy.js";
import type { FloorPulse } from "../../src/features/moopit/server/brain.js";

const quote = (out: string, impact = "0.001") => ({ inputMint: "", outputMint: "", inAmount: "0", outAmount: out, otherAmountThreshold: "0", slippageBps: 300, priceImpactPct: impact });

function rig(over: Partial<HouseDeps> & { source?: FloorPulse["source"] } = {}, file?: string) {
  let t = 1_800_000_000_000;
  let prices: Record<string, number> = {};
  const deps: HouseDeps = {
    pulse: async (ctx) => ({ ...(await think(await cleanPump(), ctx)), source: over.source ?? "live" }),
    prices: async () => prices,
    buyQuote: async () => quote("5000000000"),
    sellQuote: async (_m, atomic) => quote(String(Math.round(Number(atomic) * 0.0002))), // 5e9 tokens -> 1 SOL
    now: () => t,
    ...over,
  };
  const agent = new HouseAgent(deps, file, { ...DEFAULT_SETUP, allowScoutProbes: false }); // these rules are about full-size entries
  return { agent, setPrices: (p: Record<string, number>) => (prices = p), advance: (ms: number) => (t += ms) };
}

test("moopit house: a live call that clears the bar is bought, logged with its evidence", async () => {
  const { agent } = rig();
  await agent.scan();
  const s = agent.state;
  assert.equal(s.positions.length, 1);
  assert.ok(s.sol < 10 && s.sol >= 8, "5-20% of the vault leaves cash");
  assert.equal(s.bought, 1);
  const kinds = s.ledger.map((l) => l.kind);
  assert.ok(kinds.includes("call") && kinds.includes("buy"));
  const buy = s.ledger.find((l) => l.kind === "buy")!;
  assert.equal(buy.evidence?.source, "live");
  assert.ok(buy.evidence!.endpoints.length > 0 && buy.evidence!.bullets.length > 0);
});

test("moopit house: a captured or stale snapshot can inform the floor but never trades", async () => {
  for (const source of ["fixture", "stale"] as const) {
    const { agent } = rig({ source });
    await agent.scan();
    assert.equal(agent.state.positions.length, 0, source);
    assert.ok(agent.state.ledger.some((l) => l.kind === "call"));
  }
});

test("moopit house: a fill above the price-impact cap is refused and no cash moves", async () => {
  const { agent } = rig({ buyQuote: async () => quote("1", "0.30") });
  await agent.scan();
  assert.equal(agent.state.positions.length, 0);
  assert.equal(agent.state.sol, 10);
  assert.ok(agent.state.ledger.some((l) => l.kind === "refused" && /price impact/.test(l.text)));
});

test("moopit house: the same pulse is not acted on twice, and a held token is not bought again", async () => {
  const { agent } = rig();
  await agent.scan();
  const once = agent.state.bought;
  await agent.scan();
  assert.equal(agent.state.bought, once);
});

test("moopit house: take profit sells at a real sell quote and starts the cooldown", async () => {
  const { agent, setPrices } = rig();
  await agent.scan();
  const p = agent.state.positions[0]!;
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 1.5 });
  await agent.tick();
  assert.equal(agent.state.positions.length, 1, "1.5x is below the default 2x target");
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 2.1 });
  await agent.tick();
  assert.equal(agent.state.positions.length, 0);
  const sold = agent.state.closed[0]!;
  assert.equal(sold.reason, "TP");
  assert.ok(agent.state.cooldowns[p.tokenAddress]);
  assert.ok(agent.state.ledger.some((l) => l.kind === "sell" && l.reason === "TP"));
});

test("moopit house: a dip triggers a rebuy and re-averages the entry; the stop loss then closes it", async () => {
  const { agent, setPrices } = rig();
  await agent.scan();
  agent.setSetup({ ...DEFAULT_SETUP, dcaEnabled: true, allowScoutProbes: false }); // dip rebuys are off by default now
  const p = agent.state.positions[0]!;
  const px = p.avgEntryPriceUsd;
  setPrices({ [p.tokenAddress]: px * 0.88 }); // past the 9% trigger (half of the 18% stop loss)
  await agent.tick();
  const after = agent.state.positions[0]!;
  assert.equal(after.rebuyCount, 1);
  assert.ok(after.avgEntryPriceUsd < px && after.avgEntryPriceUsd > px * 0.88);
  setPrices({ [p.tokenAddress]: px * 0.6 });
  await agent.tick(); // a print that far below is held back until the next tick agrees
  await agent.tick();
  assert.equal(agent.state.positions.length, 0);
  assert.equal(agent.state.closed[0]?.reason, "SL");
  assert.equal(agent.state.closed[0]?.rebuys, 1);
});

test("moopit house: the vault, positions and ledger survive a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moopit-"));
  try {
    const file = join(dir, "house.json");
    const a = rig({}, file);
    await a.agent.scan();
    const saved = JSON.stringify(a.agent.state);
    const b = rig({}, file);
    assert.equal(JSON.stringify(b.agent.state), saved);
    assert.equal(b.agent.state.positions.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("moopit house: a broken state file starts fresh instead of crashing", () => {
  const dir = mkdtempSync(join(tmpdir(), "moopit-"));
  try {
    const file = join(dir, "house.json");
    writeFileSync(file, "{not json");
    assert.equal(rig({}, file).agent.state.sol, 10);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("moopit house: a repeated WATCH is logged once, not every scan", async () => {
  let n = 0;
  const base = await think(await fetchSolanaPitSnapshot("replay-rug"), { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: 3 });
  const watch = { ...base, source: "live" as const, directive: null, events: [{ ...base.events[0]!, decision: "WATCH" as const }] };
  const { agent } = rig({ pulse: async () => ({ ...watch, id: `p${n++}` }) });
  await agent.scan(); await agent.scan(); await agent.scan();
  assert.equal(agent.state.ledger.filter((l) => l.kind === "call").length, 1);
});

// ---- candle check -----------------------------------------------------------
import { ohlcvVerdict, cleanCandles, type Candle } from "../../src/features/moopit/server/candles.js";
import { fetchScreened } from "../../src/features/moopit/server/coingecko.js";

const mk = (closes: number[], vols: number[] = closes.map(() => 100)): Candle[] =>
  closes.map((c, i) => [1_800_000_000 + i * 300, i ? closes[i - 1]! : c * 0.98, Math.max(c, i ? closes[i - 1]! : c) * 1.01, Math.min(c, i ? closes[i - 1]! : c) * 0.99, c, vols[i]!]);

test("moopit candles: a live climb passes, with the numbers kept as proof", () => {
  const v = ohlcvVerdict(mk([1, 1.02, 1.05, 1.08, 1.12, 1.15, 1.2, 1.24]));
  assert.equal(v.ok, true);
  assert.ok(v.notes.length === 2 && /candles/.test(v.notes[0]!));
});

test("moopit candles: a faded pump, three reds, or fading volume are each refused", () => {
  assert.match(ohlcvVerdict(mk([1, 1.4, 1.8, 2.0, 1.7, 1.4, 1.3, 1.2])).reasons.join(), /faded|below its high/);
  assert.match(ohlcvVerdict(mk([1, 1.1, 1.2, 1.3, 1.25, 1.2, 1.15, 1.1])).reasons.join(), /three red/);
  const fading = ohlcvVerdict(mk([1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35], [500, 500, 500, 500, 500, 500, 40, 30]));
  assert.match(fading.reasons.join(), /volume fading/);
  assert.equal(ohlcvVerdict(mk([1, 1.1])).ok, false, "too little history is a no");
});

test("moopit candles: CoinGecko's newest-first rows are sorted and junk rows dropped", () => {
  const c = cleanCandles([[300, 1, 1, 1, 1, 1], [100, 1, 1, 1, 1, 1], ["x"], null, [200, 1, 1, 1, 1, 1]]);
  assert.deepEqual(c.map((x) => x[0]), [100, 200, 300]);
});

test("moopit house: bad candles block the buy and the refusal keeps its proof", async () => {
  const { agent } = rig({ candles: async () => mk([1, 1.4, 1.8, 2.0, 1.7, 1.4, 1.3, 1.2]) });
  await agent.scan();
  assert.equal(agent.state.positions.length, 0);
  const r = agent.state.ledger.find((l) => l.kind === "refused")!;
  assert.match(r.text, /Candles say no/);
  assert.ok(r.evidence!.bullets.some((b) => /candles/.test(b)));
});

test("moopit house: if the candles cannot be read the agent does not buy (fails closed)", async () => {
  const { agent } = rig({ candles: async () => { throw new Error("CoinGecko 500"); } });
  await agent.scan();
  assert.equal(agent.state.positions.length, 0);
  assert.ok(agent.state.ledger.some((l) => l.kind === "refused" && /Could not read candles/.test(l.text)));
});

test("moopit house: healthy candles allow the buy and join the evidence", async () => {
  const { agent } = rig({ candles: async () => mk([1, 1.02, 1.05, 1.08, 1.12, 1.15, 1.2, 1.24]) });
  await agent.scan();
  assert.equal(agent.state.positions.length, 1);
  assert.ok(agent.state.ledger.find((l) => l.kind === "buy")!.evidence!.bullets.some((b) => /5m candles/.test(b)));
});

test("moopit: the megafilter is skipped on the free plan instead of failing", async () => {
  const before = process.env["COINGECKO_API_PLAN"];
  process.env["COINGECKO_API_PLAN"] = "demo";
  try { assert.deepEqual(await fetchScreened(), []); } finally { if (before === undefined) delete process.env["COINGECKO_API_PLAN"]; else process.env["COINGECKO_API_PLAN"] = before; }
});

test("moopit member rules: take profit is set as a multiple, sizing can be custom, and a refill keeps the rules", async () => {
  const { agent, setPrices } = rig();
  const saved = agent.setSetup({ takeProfitPct: xToPct(3), executionMode: "CUSTOM", buySizeType: "SOL", buySizeValue: 0.5, tokenCooldownMinutes: 0, allowScoutProbes: false });
  assert.equal(saved.takeProfitPct, 200);
  assert.equal(fmtX(saved.takeProfitPct), "3x");
  await agent.scan();
  const p = agent.state.positions[0]!;
  assert.equal(p.totalSolInvested, 0.5, "a custom size is a fixed 0.5 SOL, not the brain's 5-20%");
  setPrices({ [p.tokenAddress]: p.avgEntryPriceUsd * 2.5 });
  await agent.tick();
  assert.ok(!agent.state.closed.some((c) => c.reason === "TP"), "2.5x does not hit a 3x target");
  agent.reset();
  assert.equal(agent.setup.takeProfitPct, 200, "refilling the vault keeps the member's rules");
  assert.equal(agent.state.sol, 10);
});

test("moopit member rules: a timed session turns auto-trade off, and sell all sells everything and stops buying", async () => {
  const { agent, advance } = rig();
  agent.setSetup({ sessionDurationMinutes: 15 });
  advance(16 * 60_000);
  await agent.tick();
  assert.equal(agent.state.paused, true);
  assert.equal(agent.state.sessionEndsAt, undefined);
  agent.setPaused(false);
  await agent.scan();
  assert.equal(agent.state.positions.length, 1);
  const r = await agent.sellAll();
  assert.deepEqual(r, { sold: 1, failed: 0 });
  assert.equal(agent.state.positions.length, 0);
  assert.equal(agent.state.paused, true);
  assert.ok(agent.state.closed.some((c) => c.reason === "SELL_ALL"));
});

test("take profit in x: 2x is +100%, 10x is +900%, and old percent values read back as multiples", () => {
  assert.equal(xToPct(2), 100);
  assert.equal(xToPct(10), 900);
  assert.equal(xToPct(1.5), 50);
  assert.equal(pctToX(100), 2);
  assert.equal(fmtX(100), "2x");
  assert.equal(fmtX(40), "1.4x");
  assert.equal(fmtX(900), "10x");
  assert.equal(sanitizeSetup({ takeProfitPct: 900 }).takeProfitPct, 900);
  assert.equal(sanitizeSetup({}).takeProfitPct, 100);
  assert.equal(sanitizeSetup({ takeProfitPct: 1 }).takeProfitPct, 10, "never below 1.1x");
});
