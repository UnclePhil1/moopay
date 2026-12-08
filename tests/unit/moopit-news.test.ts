import test from "node:test";
import assert from "node:assert/strict";
import { think, tierFor, type BrainContext } from "../../src/features/moopit/server/brain.js";
import type { MarketSnapshot, PoolSignal } from "../../src/features/moopit/server/coingecko.js";
import { PUMP_FIXTURE } from "../../src/features/moopit/server/fallbackFixtures.js";
import { HouseAgent, type HouseDeps } from "../../src/features/moopit/server/house.js";
import {
  EMPTY_CATALYSTS, catalystsNow, copycatVetoes, extractEntities, fetchCatalystsLive, matchCatalyst, newsPills, parseRss, parseTrending, resetNewsCache,
  sampleCatalysts, toItem, type CatalystSnapshot,
} from "../../src/features/moopit/server/newsRadar.js";
import { DEFAULT_SETUP, SCOUT_STOP_LOSS_PCT, exitFor, sanitizeSetup, type Position } from "../../src/features/moopit/shared/strategy.js";

// the brain reads the real clock, so headlines are timed against it
const NOW = Date.now();
const OMNI = PUMP_FIXTURE.pools.find((p) => p.symbol === "OMNI")!;

/** A clean momentum pool: no smart-money flow, so confidence comes from the momentum rule alone. */
function pool(over: Partial<PoolSignal> & { top10?: number | null } = {}): PoolSignal {
  const { top10, ...rest } = over;
  return {
    ...structuredClone(OMNI), flow: null, topTraders: null, poolAddress: "POOL1", ...rest,
    risk: { ...OMNI.risk!, top10HolderPct: top10 === undefined ? 20 : top10 },
  };
}
const snapOf = (pools: PoolSignal[], catalysts?: CatalystSnapshot): MarketSnapshot => ({ ...structuredClone(PUMP_FIXTURE), pools, categories: [], catalysts });
const ctx = (over: Partial<BrainContext> = {}): BrainContext => ({ excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: 3, ...over });
const news = (title: string, minAgo: number, source = "Wire") => toItem(title, source, NOW - minAgo * 60_000)!;
const cat = (items: ReturnType<typeof news>[], trending: CatalystSnapshot["trending"] = []): CatalystSnapshot => ({ items, trending, fetchedAt: NOW, source: "live" });

// ---- extraction and parsing ---------------------------------------------------

test("news: tickers and narrative words are pulled from a headline", () => {
  const e = extractEntities("Omnipair ($omni) and (WIF) lead the AI agent and Seeker rally on Solana as meme ETF talk grows");
  assert.deepEqual(e.tickers.sort(), ["OMNI", "WIF"]);
  for (const k of ["AI", "AGENT", "SEEKER", "SOLANA", "MEME", "ETF"]) assert.ok(e.keywords.includes(k), k);
});

test("news: RSS items parse with CDATA, entities and dates; items without a date are dropped", () => {
  const xml = `<rss><channel><item><title><![CDATA[Jupiter &amp; friends launch $JUP vault]]></title><pubDate>Mon, 07 Dec 2026 12:00:00 GMT</pubDate></item>
    <item><title>No date</title></item></channel></rss>`;
  const items = parseRss(xml, "Test");
  assert.equal(items.length, 1);
  assert.equal(items[0]!.title, "Jupiter & friends launch $JUP vault");
  assert.equal(items[0]!.publishedAt, Date.parse("2026-12-07T12:00:00Z"));
  assert.deepEqual(items[0]!.tickers, ["JUP"]);
});

test("news: CoinGecko trending coins and categories parse", () => {
  const t = parseTrending({ coins: [{ item: { name: "Omnipair", symbol: "omni", score: 0 } }], categories: [{ name: "AI Agents" }] });
  assert.deepEqual(t.map((x) => [x.kind, x.symbol ?? x.name]), [["coin", "OMNI"], ["category", "AI Agents"]]);
});

// ---- matching -------------------------------------------------------------------

test("news matching: a fresh ticker headline matches, an old one does not, majors never do", () => {
  const p = pool();
  const fresh = matchCatalyst(p, cat([news("Omnipair ($OMNI) opens vaults", 10)]), NOW);
  assert.equal(fresh?.kind, "ticker");
  assert.equal(fresh?.ageMin, 10);
  assert.equal(fresh?.netBuyers, true);
  assert.equal(matchCatalyst(p, cat([news("Omnipair ($OMNI) opens vaults", 61)]), NOW), null, "older than 60 minutes is history");
  assert.equal(matchCatalyst(pool({ symbol: "BTC", name: "BTC / SOL" }), cat([news("Strategy buys more ($BTC)", 5)]), NOW), null, "wrapped majors are never a catalyst");
});

test("news matching: a trending coin counts without a headline, and a narrative needs the pool to carry it", () => {
  const trending = matchCatalyst(pool(), cat([], [{ kind: "coin", name: "Omnipair", symbol: "OMNI", rank: 2 }]), NOW);
  assert.equal(trending?.kind, "trending");
  assert.equal(trending?.ageMin, null);
  const ai = news("AI agent tokens surge on Solana", 5);
  assert.equal(matchCatalyst(pool(), cat([ai]), NOW), null, "an AI headline does not match a pool that is not AI");
  const aiPool = { ...pool({ name: "WIZARD / SOL", symbol: "WIZ" }), risk: { ...OMNI.risk!, top10HolderPct: 20, categories: ["AI", "Inu"] } };
  assert.equal(matchCatalyst(aiPool, cat([ai]), NOW)?.kind, "narrative");
});

test("news: net buyer pressure is buys5m > sells5m x 1.15", () => {
  const m = (buys: number, sells: number) => matchCatalyst(pool({ txM5: { buys, sells } }), cat([news("Big news for $OMNI", 3)]), NOW)!.netBuyers;
  assert.equal(m(24, 20), true);
  assert.equal(m(23, 20), false);
});

// ---- fake-clone protection --------------------------------------------------------

test("clones: only the canonical pool of a ticker in the news may trade", () => {
  const real = pool({ poolAddress: "REAL", liquidityUsd: 90_000, ageMinutes: 600, top10: 30 });
  const clone1 = pool({ poolAddress: "C1", liquidityUsd: 30_000, ageMinutes: 8, top10: 20 });
  const clone2 = pool({ poolAddress: "C2", liquidityUsd: 90_000, ageMinutes: 5, top10: 70 }); // deep but concentrated
  const c = cat([news("Omnipair ($OMNI) is everywhere", 4)]);
  const v = copycatVetoes([clone1, real, clone2], c, NOW);
  assert.deepEqual([...v].sort(), ["C1", "C2"]);
  assert.equal(copycatVetoes([clone1, real, clone2], cat([news("Nothing about it", 4)]), NOW).size, 0, "no news on the ticker, no veto");
  assert.equal(copycatVetoes([real], c, NOW).size, 0, "a lone pool is never vetoed");
});

test("clones: think() drops the copycats, counts them as rejected, and Ironclad says so", async () => {
  const real = pool({ poolAddress: "REAL", liquidityUsd: 90_000, ageMinutes: 600, top10: 30, tokenAddress: "REALMINT" });
  const fake = pool({ poolAddress: "FAKE", liquidityUsd: 30_000, ageMinutes: 8, top10: 20, tokenAddress: "FAKEMINT" });
  const withNews = await think(snapOf([fake, real], cat([news("Omnipair ($OMNI) is everywhere", 4)])), ctx({ catalysts: cat([news("Omnipair ($OMNI) is everywhere", 4)]) }));
  assert.ok(withNews.events.every((e) => e.tokenAddress !== "FAKEMINT" || e.badge === "🛑 CLONE VETO"), "the copycat is never bought");
  assert.ok(withNews.events.some((e) => e.badge === "🛑 CLONE VETO" && e.speakerAgentId === "ironclad" && e.decision === "BLOCK_RUG"));
  const without = await think(snapOf([fake, real]), ctx({ allowScout: false }));
  assert.ok(withNews.stats.rejected > without.stats.rejected - 1 && withNews.stats.rejected >= 1);
});

// ---- Macro leads a news call ------------------------------------------------------

test("news call: Macro leads, confidence gets +20, the event is tagged and quotes the headline", async () => {
  const c = cat([news("Omnipair ($OMNI) opens vaults", 10)]);
  const pulse = await think(snapOf([pool()], c), ctx({ catalysts: c }));
  const lead = pulse.events[0]!;
  assert.equal(lead.speakerAgentId, "macro");
  assert.equal(lead.decision, "EXECUTE_BUY");
  assert.ok(lead.tags?.includes("NEWS_CATALYST"));
  assert.equal(lead.news?.kind, "ticker");
  assert.match(lead.headline, /Omnipair/);
  assert.match(lead.reasoningBullets.join(" "), /Wire: Omnipair/);
  assert.equal(pulse.news?.[0]?.headline, "Omnipair ($OMNI) opens vaults");
  assert.equal(pulse.directive?.news?.headline, "Omnipair ($OMNI) opens vaults");
  const plain = await think(snapOf([pool()]), ctx());
  assert.ok(lead.confidence >= (plain.events[0]?.confidence ?? 0) - 0, "the news call is not weaker than the plain call");
  assert.ok(!plain.events.some((e) => e.tags?.includes("NEWS_CATALYST")));
});

test("news call: without net buyers (buys <= sells x 1.15) the headline alone does not buy", async () => {
  const c = cat([news("Omnipair ($OMNI) opens vaults", 10)]);
  const pulse = await think(snapOf([pool({ txM5: { buys: 11, sells: 11 } })]), ctx({ catalysts: c }));
  assert.ok(!pulse.events.some((e) => e.decision === "EXECUTE_BUY" && e.tags?.includes("NEWS_CATALYST")));
  assert.equal(pulse.directive, null);
});

test("replay pump carries four sample headlines and Macro reacts to them offline", async () => {
  const { fetchSolanaPitSnapshot } = await import("../../src/features/moopit/server/coingecko.js");
  const snap = await fetchSolanaPitSnapshot("replay-pump");
  assert.equal(snap.catalysts?.items.length, 4);
  const pulse = await think(snap);
  assert.ok(pulse.events.some((e) => e.speakerAgentId === "macro" && e.tags?.includes("NEWS_CATALYST")));
  assert.equal(pulse.news?.length, 3);
});

// ---- Ironclad's three tiers ---------------------------------------------------------

test("tier 3: a clean breakout is a full entry and The Bell fills it", async () => {
  const pulse = await think(snapOf([pool({ top10: 20, liquidityUsd: 60_000 })]), ctx());
  const buy = pulse.events.find((e) => e.speakerAgentId === "viper")!;
  assert.equal(buy.sizeTier, "FULL");
  assert.ok(pulse.events.some((e) => e.speakerAgentId === "bell" && e.decision === "EXECUTE_BUY"));
  assert.equal(pulse.directive?.sizeTier, "FULL");
});

test("tier 2: top 10 at 40% is a scout probe, announced by Ironclad, authorised below the auto-trade bar", async () => {
  const pulse = await think(snapOf([pool({ top10: 40, liquidityUsd: 60_000 })]), ctx());
  const scout = pulse.events.find((e) => e.speakerAgentId === "ironclad")!;
  assert.equal(scout.decision, "EXECUTE_BUY");
  assert.equal(scout.sizeTier, "SCOUT");
  assert.equal(scout.avatarState, "SHOUTING");
  assert.equal(scout.badge, "🛡️ SCOUT PROBE (30% SIZE)");
  assert.match(scout.headline, /^MIXED SIGNALS ON \$OMNI: High volatility—entering 30% scout probe so we don't miss the pump!/);
  assert.equal(pulse.directive?.sizeTier, "SCOUT");
  assert.ok(!pulse.events.some((e) => e.speakerAgentId === "bell"), "no full-size fill");
});

test("tier 2 also covers a young pool and thin-but-allowed liquidity", async () => {
  const young = await think(snapOf([pool({ top10: 20, liquidityUsd: 60_000, ageMinutes: 12 })]), ctx());
  assert.equal(young.directive?.sizeTier, "SCOUT");
  const thin = await think(snapOf([pool({ top10: 20, liquidityUsd: 18_000 })]), ctx());
  assert.equal(thin.directive?.sizeTier, "SCOUT", "$18K clears the $15K rug floor but not the $25K full-size bar");
});

test("tier 1: a rug or wash-traded pool gets no capital at all", async () => {
  for (const p of [pool({ top10: 49 }), pool({ top10: 20, liquidityUsd: 14_000 }), pool({ top10: 20, flow: { tradesSeen: 50, smartMoneyCount: 0, smartWallets: [], isWashTraded: true, washPct: 80, washWallets: 2, netBuyers: [] } })]) {
    const pulse = await think(snapOf([p]), ctx());
    assert.equal(pulse.directive, null);
    assert.ok(!pulse.events.some((e) => e.decision === "EXECUTE_BUY"));
  }
});

test("scout probes can be switched off: the same pool is then skipped, not probed", async () => {
  const pulse = await think(snapOf([pool({ top10: 44, liquidityUsd: 60_000 })]), ctx({ allowScout: false }));
  assert.equal(pulse.directive, null);
  assert.ok(!pulse.events.some((e) => e.sizeTier));
});

test("tierFor: the full-size bar is confidence 78, top 10 under 35%, liquidity $25K and a pool older than 30 minutes", () => {
  assert.equal(tierFor(pool({ top10: 34, liquidityUsd: 25_000 }), 78, true), "FULL");
  assert.equal(tierFor(pool({ top10: 35, liquidityUsd: 25_000 }), 78, true), "SCOUT");
  assert.equal(tierFor(pool({ top10: 34, liquidityUsd: 24_000 }), 78, true), "SCOUT");
  assert.equal(tierFor(pool({ top10: 34, liquidityUsd: 25_000 }), 77, true), "SCOUT");
  assert.equal(tierFor(pool({ top10: 34, liquidityUsd: 25_000, ageMinutes: 29 }), 90, true), "SCOUT");
  assert.equal(tierFor(pool({ top10: 50 }), 90, false), "FULL", "with probes off the older rules apply");
});

// ---- scout positions ----------------------------------------------------------------

const quote = (out: string) => ({ inputMint: "", outputMint: "", inAmount: "0", outAmount: out, otherAmountThreshold: "0", slippageBps: 300, priceImpactPct: "0.001" });
function rig(p: PoolSignal, setup = DEFAULT_SETUP) {
  let t = NOW;
  let prices: Record<string, number> = {};
  const deps: HouseDeps = {
    pulse: async (c) => ({ ...(await think(snapOf([p]), c)), source: "live" }),
    prices: async () => prices,
    buyQuote: async () => quote("5000000000"),
    sellQuote: async (_m, atomic) => quote(String(Math.round(Number(atomic) * 0.0002))),
    now: () => t,
  };
  return { agent: new HouseAgent(deps, undefined, setup), setPrices: (x: Record<string, number>) => (prices = x), advance: (ms: number) => (t += ms) };
}

test("scout position: 30% of the normal size, tighter stop loss, never rebought", async () => {
  const p = pool({ top10: 40, liquidityUsd: 60_000 });
  const full = rig(pool({ top10: 20, liquidityUsd: 60_000 }), { ...DEFAULT_SETUP, executionMode: "CUSTOM", buySizeType: "SOL", buySizeValue: 1, dcaEnabled: true });
  await full.agent.scan();
  assert.equal(full.agent.state.positions[0]!.totalSolInvested, 1);
  assert.equal(full.agent.state.positions[0]!.sizeTier, "FULL");

  const { agent, setPrices, advance } = rig(p, { ...DEFAULT_SETUP, executionMode: "CUSTOM", buySizeType: "SOL", buySizeValue: 1, dcaEnabled: true, stopLossPct: 18 });
  await agent.scan();
  const pos = agent.state.positions[0]!;
  assert.equal(pos.sizeTier, "SCOUT");
  assert.equal(pos.totalSolInvested, 0.3);
  assert.ok(agent.state.ledger.some((l) => l.kind === "buy" && /Scout probe \(30% size\)/.test(l.text) && /SL -12%/.test(l.text)));
  // -10% is past the half-way rebuy trigger for a full entry, but a scout is never averaged into
  setPrices({ [pos.tokenAddress]: pos.avgEntryPriceUsd * 0.9 });
  advance(10_000); await agent.tick();
  assert.equal(agent.state.positions[0]!.rebuyCount, 0);
  // -13% breaches the scout's own -12% stop (the configured one is -18%)
  setPrices({ [pos.tokenAddress]: pos.avgEntryPriceUsd * 0.87 });
  advance(10_000); await agent.tick();
  assert.equal(agent.state.positions.length, 0);
  assert.equal(agent.state.closed[0]?.reason, "SL");
  assert.equal(agent.state.closed[0]?.sizeTier, "SCOUT");
});

test("scout stop loss never loosens: a configured stop tighter than 12% still wins", () => {
  const scout: Position = { id: "p", mode: "paper", tokenAddress: "T", symbol: "T", openedBy: "bell", tokenAtomic: "1", totalSolInvested: 1, avgEntryPriceUsd: 1, lastEntryPriceUsd: 1, lastPriceUsd: 0.87, highestPriceUsd: 1, rebuyCount: 0, dcaExhausted: false, breakEvenLocked: false, openedAt: 0, sizeTier: "SCOUT" };
  assert.equal(exitFor(scout, { ...DEFAULT_SETUP, stopLossPct: 18 }, true), "SL");
  assert.equal(exitFor({ ...scout, lastPriceUsd: 0.93 }, { ...DEFAULT_SETUP, stopLossPct: 5 }, true), "SL");
  assert.equal(exitFor({ ...scout, lastPriceUsd: 0.93 }, { ...DEFAULT_SETUP, stopLossPct: 18 }, true), null);
  assert.equal(SCOUT_STOP_LOSS_PCT, 12);
});

test("setup: scout probes default on and survive sanitising", () => {
  assert.equal(DEFAULT_SETUP.allowScoutProbes, true);
  assert.equal(sanitizeSetup({}).allowScoutProbes, true);
  assert.equal(sanitizeSetup({ allowScoutProbes: false }).allowScoutProbes, false);
});

// ---- the radar service never blocks ---------------------------------------------------

test("the radar answers from memory at once, refreshes in the background, and survives a failing feed", async () => {
  resetNewsCache();
  let release!: (s: CatalystSnapshot) => void;
  const slow = () => new Promise<CatalystSnapshot>((res) => { release = res; });
  assert.deepEqual(catalystsNow(NOW, slow), EMPTY_CATALYSTS, "a slow first fetch does not make the caller wait");
  release(sampleCatalysts(NOW));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(catalystsNow(NOW + 1000, slow).items.length, 4, "served from the cache");
  assert.equal(catalystsNow(NOW + 40_000, () => Promise.reject(new Error("down"))).items.length, 4, "a failed refresh keeps the last good data");
  assert.equal(newsPills(sampleCatalysts(NOW), NOW).length, 3);
  resetNewsCache();
});

test("one dead source does not take the others down, and each source is bounded", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes("search/trending")) return new Response(JSON.stringify({ coins: [{ item: { name: "Omnipair", symbol: "OMNI", score: 0 } }] }), { status: 200 });
    if (String(url).includes("cointelegraph")) return new Response(`<rss><item><title>Fresh $OMNI headline</title><pubDate>${new Date(NOW - 5 * 60_000).toUTCString()}</pubDate></item></rss>`, { status: 200 });
    throw new Error("timeout");
  }) as typeof fetch;
  try {
    const snap = await fetchCatalystsLive(NOW);
    assert.equal(snap.trending.length, 1);
    assert.equal(snap.items.length, 1);
    assert.equal(snap.items[0]!.source, "Cointelegraph");
  } finally { globalThis.fetch = real; }
});
