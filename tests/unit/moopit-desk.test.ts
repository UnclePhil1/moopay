import test from "node:test";
import assert from "node:assert/strict";
import { cleanPump } from "./_moopit-helpers.js";
import { entryRejections, think } from "../../src/features/moopit/server/brain.js";
import { HouseAgent, type HouseDeps } from "../../src/features/moopit/server/house.js";
import { DEFAULT_SETUP, sanitizeSetup } from "../../src/features/moopit/shared/strategy.js";
import { STARTER_PROMPT, TRIAL_DURATION_MS, TRIAL_ENDED_BANNER, activeRules, checkCustomDeskExpiry, launchFromText, parseDirectives, sanitizeDesk } from "../../src/features/moopit/shared/customDesk.js";

const NOW = 1_800_000_000_000;

test("the starter prompt parses into the rules it describes", () => {
  const d = launchFromText(STARTER_PROMPT, undefined, NOW)!;
  assert.ok(d && d.isActive);
  assert.deepEqual(d.rules, { maxFdvUsd: 300_000, minLiquidityUsd: 25_000, maxTop10Pct: 30, scoutPct: 30, breakEvenPct: 15, newsPriority: true, themes: ["ai", "meme"] });
  assert.equal(d.activatedAt, NOW);
  assert.equal(d.trialDurationMs, TRIAL_DURATION_MS);
  assert.match(d.agentOverrides!.ironclad, /30%/);
});

test("only a message that starts with 'Launch custom desk:' launches", () => {
  assert.equal(launchFromText("hello there"), null);
  assert.equal(launchFromText("Launch custom desk:"), null);
  assert.ok(launchFromText("launch custom desk - only meme pools under $1.5m market cap"));
  assert.equal(parseDirectives("under $1.5m market cap").maxFdvUsd, 1_500_000);
});

test("expiry: Live ends after 3 days with the banner, Paper is free and unlimited", () => {
  const desk = launchFromText(STARTER_PROMPT, undefined, NOW)!;
  const day = 86_400_000;
  assert.deepEqual(checkCustomDeskExpiry(desk, "live", NOW + day), { running: true, expired: false, daysLeft: 2, unlimited: false });
  const ended = checkCustomDeskExpiry(desk, "live", NOW + TRIAL_DURATION_MS);
  assert.equal(ended.running, false); assert.equal(ended.expired, true); assert.equal(ended.banner, TRIAL_ENDED_BANNER);
  const paper = checkCustomDeskExpiry(desk, "paper", NOW + 365 * day);
  assert.equal(paper.running, true); assert.equal(paper.unlimited, true); assert.equal(paper.daysLeft, null);
  assert.equal(activeRules(desk, "live", NOW + TRIAL_DURATION_MS), undefined);
  assert.ok(activeRules(desk, "paper", NOW + 365 * day));
  assert.equal(checkCustomDeskExpiry({ ...desk, isActive: false }, "paper", NOW).running, false);
});

test("brain: desk rules only tighten the floor; they never loosen it", async () => {
  const base = (await cleanPump()).pools.find((p) => p.symbol === "OMNI")!;
  assert.deepEqual(entryRejections(base), []);
  assert.match(entryRejections(base, { desk: { maxFdvUsd: 10_000 } }).join(), /caps value/);
  assert.match(entryRejections(base, { desk: { minLiquidityUsd: base.liquidityUsd + 1 } }).join(), /wants/);
  assert.match(entryRejections(base, { desk: { maxTop10Pct: 10 } }).join(), /blocks top 10/);
  assert.match(entryRejections(base, { desk: { newsOnly: true } }).join(), /news catalysts only/);
  assert.deepEqual(entryRejections(base, { desk: { newsOnly: true }, news: true }), []);
  // a desk asking for LOWER limits than the floor changes nothing: the hard floor still rejects
  const thin = { ...base, liquidityUsd: 14_000 };
  assert.match(entryRejections(thin, { desk: { minLiquidityUsd: 1_000 } }).join(), /liquidity/);
  const rug = { ...base, risk: { ...base.risk!, top10HolderPct: 60 } };
  assert.match(entryRejections(rug, { desk: { maxTop10Pct: 100 } }).join(), /top 10 hold 60%/);
  // themes: an AI-only desk skips a pool that is not AI; meme adds no filter
  assert.match(entryRejections({ ...base, name: "Plain Coin", symbol: "PLN" }, { desk: { themes: ["ai"] } }).join(), /outside your desk's themes/);
  assert.deepEqual(entryRejections({ ...base, name: "Plain Coin", symbol: "PLN" }, { desk: { themes: ["ai", "meme"] } }), []);
});

test("brain: a running desk turns a non-conforming buy into a WATCH; no desk, no change", async () => {
  const snap = await cleanPump();
  const plain = await think(snap, { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: 3, allowScout: false });
  assert.ok(plain.directive, "built-in desk buys the clean pump");
  const desked = await think(snap, { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: 3, allowScout: false, desk: { maxFdvUsd: 10_000 } });
  assert.ok(!desked.directive);
});

test("setup: the browser can toggle the desk but never move its launch time", async () => {
  const deps: HouseDeps = { pulse: async () => { throw new Error("no"); }, prices: async () => ({}), buyQuote: async () => { throw new Error("no"); }, sellQuote: async () => { throw new Error("no"); }, now: () => NOW };
  const agent = new HouseAgent(deps, undefined, DEFAULT_SETUP);
  const desk = launchFromText(STARTER_PROMPT, undefined, NOW)!;
  agent.setDesk({ launch: desk });
  assert.equal(agent.setup.customDesk?.activatedAt, NOW);
  const forged = { ...agent.setup, customDesk: { ...agent.setup.customDesk!, activatedAt: NOW + 10 * 86_400_000, isActive: false } };
  const saved = agent.setSetup(forged);
  assert.equal(saved.customDesk?.activatedAt, NOW);
  assert.equal(saved.customDesk?.isActive, false);
  assert.equal(agent.context().desk, undefined, "off means the brain sees no desk");
  agent.setDesk({ active: true });
  assert.ok(agent.context().desk?.maxFdvUsd === 300_000);
  assert.equal(sanitizeDesk({ isActive: true, deskName: "<b>x</b>", customDirectives: "a".repeat(5000), rules: { maxFdvUsd: -1, scoutPct: 99 } })?.customDirectives.length, 600);
});

test("long tail only: majors such as ZEC and HYPE never reach the floor, the tape or a buy", async () => {
  const snap = await cleanPump();
  const base = snap.pools[0]!;
  const majors = ["ZEC", "HYPE"].map((symbol, i) => ({ ...base, symbol, name: symbol, poolAddress: `maj${i}`, tokenAddress: `MAJ${i}`, fdvUsd: 9e9, priceUsd: 40, priceChange: { ...base.priceChange, m5: 20 } }));
  const pulse = await think({ ...snap, pools: [...majors, ...snap.pools] }, { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: 3, allowScout: false });
  assert.ok(!pulse.tape.some((t) => t.symbol === "ZEC" || t.symbol === "HYPE"));
  assert.ok(!pulse.events.some((e) => e.tokenSymbol === "ZEC" || e.tokenSymbol === "HYPE"));
});
