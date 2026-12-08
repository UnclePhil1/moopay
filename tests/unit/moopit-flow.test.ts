import test from "node:test";
import assert from "node:assert/strict";
import { think, scoreSmartMoneyFlow, whaleGuard } from "../../src/features/moopit/server/brain.js";
import { analyzeFlow, whaleBuysFrom, type RawTrade } from "../../src/features/moopit/server/flow.js";
import { fetchSolanaPitSnapshot, type MarketSnapshot } from "../../src/features/moopit/server/coingecko.js";
import { PUMP_FIXTURE, SAMPLE_WHALES } from "../../src/features/moopit/server/fallbackFixtures.js";
import { DEFAULT_SETUP, sanitizeSetup, sanitizeWhales } from "../../src/features/moopit/shared/strategy.js";

const A = "MASi45ub7Qe4ZE36UT5G6cU4ud8Fhhe4deS4F3cw9KTA";
const B = "b8dLcukC7edhDQ7cn5d4gEYkbUrMWeWQLGsCmrG6dLaY";
const T0 = Date.parse("2026-12-07T12:00:00Z");
const trade = (who: string, kind: "buy" | "sell", usd: number, secAgo: number): RawTrade => ({
  attributes: { tx_from_address: who, kind, volume_in_usd: String(usd), block_timestamp: new Date(T0 - secAgo * 1000).toISOString() },
});

test("wash trading: two wallets looping buy/sell inside 60s supply most buy volume", () => {
  const trades: RawTrade[] = [];
  for (let i = 0; i < 12; i++) { trades.push(trade(A, "buy", 400, i * 30), trade(A, "sell", 390, i * 30 + 10)); }
  for (let i = 0; i < 6; i++) { trades.push(trade(B, "buy", 400, i * 40 + 5), trade(B, "sell", 380, i * 40 + 15)); }
  trades.push(trade("C".repeat(44), "buy", 100, 3), trade("D".repeat(44), "buy", 100, 4));
  const f = analyzeFlow(trades, null);
  assert.equal(f.isWashTraded, true);
  assert.ok(f.washPct > 75);
  assert.equal(f.washWallets, 2);
});

test("wash trading: organic flow from many wallets is not flagged", () => {
  const trades = Array.from({ length: 40 }, (_, i) => trade(String.fromCharCode(65 + (i % 26)).repeat(44), i % 3 ? "buy" : "sell", 200, i * 20));
  assert.equal(analyzeFlow(trades, null).isWashTraded, false);
  assert.equal(analyzeFlow(trades.slice(0, 5), null).isWashTraded, false, "too few trades to call");
});

test("smart money: profitable accumulators with a recent $500+ buy are counted", () => {
  const trades = [trade(A, "buy", 900, 30), trade(B, "buy", 650, 60), trade("E".repeat(44), "buy", 700, 90)];
  const traders = [
    { address: A, realized_pnl_usd: "5000", total_buy_usd: "10000", total_sell_usd: "4000" },
    { address: B, realized_pnl_usd: "1200", total_buy_usd: "3000", total_sell_usd: "2000" },
    { address: "E".repeat(44), realized_pnl_usd: "-50", total_buy_usd: "900", total_sell_usd: "100" },
  ];
  const f = analyzeFlow(trades, traders);
  assert.deepEqual(f.smartWallets.sort(), [A, B].sort());
  assert.equal(f.smartMoneyCount, 2);
  const pool = { ...PUMP_FIXTURE.pools[0]!, flow: f };
  const s = scoreSmartMoneyFlow(pool);
  assert.equal(s.boost, 20);
  assert.deepEqual(s.tags, ["SMART_MONEY_BACKED"]);
  assert.equal(scoreSmartMoneyFlow({ ...pool, flow: { ...f, smartMoneyCount: 1 } }).boost, 0);
});

test("whale buys: net USD per token over 30 minutes, quote assets ignored", () => {
  const SOL = "So11111111111111111111111111111111111111112";
  const TOK = "5GDX5fJTQns4arM1J94wjxdA8KXFsV5qW46MLFpHpump";
  const row = (kind: string, from: string, to: string, usd: number, minAgo: number) => ({
    attributes: { pool_address: "P".repeat(44), kind, from_token_address: from, to_token_address: to, volume_in_usd: String(usd), block_timestamp: new Date(T0 - minAgo * 60_000).toISOString() },
  });
  const out = whaleBuysFrom(A, [row("buy", SOL, TOK, 500, 5), row("buy", SOL, TOK, 100, 10), row("sell", TOK, SOL, 50, 8), row("buy", TOK, SOL, 999, 60), row("buy", "x", SOL, 900, 3)], T0);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.tokenAddress, TOK);
  assert.equal(out[0]!.netUsd, 550);
});

test("replay pump with the sample whales: Macro mirrors the whale buy, Ironclad vetoes the wash-traded pool", async () => {
  const snap = await fetchSolanaPitSnapshot("replay-pump");
  const pulse = await think(snap, { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: 3, whales: SAMPLE_WHALES, whaleMirror: true, allowScout: false });
  const mirror = pulse.events.find((e) => e.badge === "🐋 WHALE MIRROR");
  assert.ok(mirror, "whale mirror callout");
  assert.equal(mirror!.speakerAgentId, "macro");
  assert.equal(mirror!.decision, "EXECUTE_BUY");
  assert.ok(pulse.events.some((e) => e.speakerAgentId === "bell" && e.decision === "EXECUTE_BUY"));
  assert.ok(pulse.directive);
  const wash = pulse.events.find((e) => e.speakerAgentId === "ironclad");
  assert.equal(wash?.decision, "BLOCK_RUG");
  assert.equal(wash?.avatarState, "PANICKING");
  assert.match(wash!.headline, /^WASH TRADE DETECTED: 82% of QEPE volume is 2 looping bot wallets/);
  assert.ok(mirror!.tags?.includes("SMART_MONEY_BACKED"));
});

test("no tracked wallets: no mirror callout, and the smart-money boost still applies to the momentum buy", async () => {
  const pulse = await think(await fetchSolanaPitSnapshot("replay-pump"), { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: Infinity, allowScout: false });
  assert.ok(!pulse.events.some((e) => e.badge === "🐋 WHALE MIRROR"));
  const buy = pulse.events.find((e) => e.decision === "EXECUTE_BUY");
  assert.ok(buy?.tags?.includes("SMART_MONEY_BACKED"));
  assert.ok(pulse.events.some((e) => e.decision === "BLOCK_RUG" && /WASH TRADE/.test(e.headline)));
});

test("whale trap: a tracked whale's buy of a concentrated token is vetoed by Ironclad", async () => {
  const snap: MarketSnapshot = structuredClone(PUMP_FIXTURE);
  const omni = snap.pools.find((p) => p.symbol === "OMNI")!;
  omni.risk = { ...omni.risk!, top10HolderPct: 52 };
  const pulse = await think(snap, { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: 3, whales: SAMPLE_WHALES, whaleMirror: true });
  const trap = pulse.events.find((e) => e.badge === "🐋 WHALE TRAP");
  assert.ok(trap);
  assert.equal(trap!.speakerAgentId, "ironclad");
  assert.equal(trap!.decision, "BLOCK_RUG");
  assert.match(trap!.headline, /WHALE TRAP BLOCKED: Tracked whale bought OMNI, but top holders own 52%/);
  assert.equal(pulse.directive, null);
  assert.ok(whaleGuard(omni).length > 0);
});

test("mirroring off, or the token already held: no whale call", async () => {
  const snap = await fetchSolanaPitSnapshot("replay-pump");
  const off = await think(snap, { excludeMints: [], excludeSymbols: [], openCount: 0, maxConcurrent: 3, whales: SAMPLE_WHALES, whaleMirror: false });
  assert.ok(!off.events.some((e) => e.badge?.includes("WHALE")));
  const omni = snap.pools.find((p) => p.symbol === "OMNI")!;
  const held = await think(snap, { excludeMints: [omni.tokenAddress], excludeSymbols: ["OMNI"], openCount: 1, maxConcurrent: 3, whales: SAMPLE_WHALES, whaleMirror: true });
  assert.ok(!held.events.some((e) => e.badge?.includes("WHALE")));
});

test("setup: tracked whales are validated, de-duplicated, capped at 3 and labels trimmed", () => {
  const w = sanitizeWhales([
    { address: A, label: "  A very long label indeed  " },
    { address: A, label: "dup" },
    { address: "not-an-address", label: "bad" },
    { address: B, label: "<b>x</b>" },
    { address: "yNoVKf58ZTBqNAYT3j5qcdsyuMNmPfYetW5v6JXmj54o", label: "" },
    { address: "mLidkuVKnRyjP2WPBg8Y4ErK9pGSSxY6BVScJy9uUxcJ", label: "fourth" },
  ]);
  assert.equal(w.length, 3);
  assert.equal(w[0]!.label.length, 16);
  assert.equal(w[1]!.label, "bx/b"); // markup characters are stripped
  assert.deepEqual(sanitizeSetup({}).trackedWhales, []);
  assert.equal(sanitizeSetup({}).whaleMirrorEnabled, DEFAULT_SETUP.whaleMirrorEnabled);
  assert.equal(sanitizeSetup({ whaleMirrorEnabled: false }).whaleMirrorEnabled, false);
});
