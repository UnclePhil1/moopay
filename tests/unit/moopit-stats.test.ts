import { cleanPump } from "./_moopit-helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { think } from "../../src/features/moopit/server/brain.js";
import type { HouseDeps } from "../../src/features/moopit/server/house.js";
import { HouseAgent } from "../../src/features/moopit/server/house.js";
import { MooPitMembers } from "../../src/features/moopit/server/members.js";
import { MooPitStats, reviveStats } from "../../src/features/moopit/server/stats.js";
import { launchFromText } from "../../src/features/moopit/shared/customDesk.js";
import { handleStat } from "../../src/stat/index.js";

const quote = (out: string) => ({ inputMint: "", outputMint: "", inAmount: "0", outAmount: out, otherAmountThreshold: "0", slippageBps: 300, priceImpactPct: "0.001" });
const deps = (stats: MooPitStats): HouseDeps => ({
  pulse: async (ctx) => ({ ...(await think(await cleanPump(), ctx)), source: "live" }),
  prices: async () => ({}),
  buyQuote: async () => quote("5000000000"),
  sellQuote: async () => quote("1000000000"), // 1 SOL back
  now: () => 1_800_000_000_000,
  stats,
});

test("stats: a buy, a sell-all, a scan and a refill are counted once and survive a refill of the vault", async () => {
  const st = new MooPitStats(undefined);
  const m = new MooPitMembers(deps(st), undefined, {});
  const a = m.start("alice", false)!;
  assert.equal(st.state.paper.claims, 1);
  assert.equal(st.state.paper.sol, 10, "a new account claims its first 10 paper SOL");
  await a.scan();
  assert.equal(st.state.trades.opened, 1);
  assert.equal(st.state.tradedMints.length, 0, "mints are kept in the set until flush");
  assert.ok(st.state.scan.checked > 0 && st.state.scan.pulses === 1);
  const checked = st.state.scan.checked;
  await a.scan(); // the same snapshot again: not counted twice
  assert.equal(st.state.scan.checked, checked);
  const out = await m.sellAll("alice")!;
  assert.equal(out.sold, 1);
  assert.equal(st.state.trades.closed, 1);
  assert.equal(st.state.trades.sellAllPresses, 1);
  assert.equal(st.state.trades.byReason["SELL_ALL"], 1);
  assert.equal(st.snapshot().trades.uniqueTokens, 1);
  m.reset("alice");
  assert.equal(st.state.paper.refills, 1);
  assert.equal(st.snapshot().paper.sol, 20, "claims and refills are added together");
  assert.equal(a.state.checked, 0, "the vault's own counts are wiped by a refill");
  assert.equal(st.state.scan.checked, checked, "the all-time count is not");
  m.remove("alice");
  assert.equal(st.state.agents.removed, 1);
});

test("stats: custom agents made counts a new desk once; a relaunch is counted apart", () => {
  const st = new MooPitStats(undefined);
  const m = new MooPitMembers(deps(st), undefined, {});
  m.start("a", false);
  const desk = launchFromText("Launch custom desk: only hunt Solana AI pools under $300k market cap with at least $25k liquidity")!;
  assert.ok(desk);
  m.setDesk("a", { launch: desk });
  m.setDesk("a", { launch: desk });
  m.setDesk("a", { active: false });
  assert.deepEqual(st.state.desks, { made: 1, relaunched: 1 });
});

test("stats: profit and loss, win rate and the best and worst trade add up", () => {
  const st = new MooPitStats(undefined);
  const t = (symbol: string, pnlSol: number, reason: "TP" | "SL") => ({ id: symbol, mode: "paper", symbol, tokenAddress: symbol + "mint", solSpent: 1, solReceived: 1 + pnlSol, pnlSol, pnlPct: pnlSol * 100, reason, rebuys: 0, closedAt: 1 }) as never;
  st.buy({ sol: 1, mint: "AAAmint", scout: false }); st.buy({ sol: 1, mint: "BBBmint", scout: true }); st.buy({ sol: 1, mint: "AAAmint", scout: false });
  st.close(t("AAA", 0.5, "TP"), 1.5); st.close(t("BBB", -0.2, "SL"), 0.8);
  const s = st.snapshot();
  assert.equal(s.trades.opened, 3); assert.equal(s.trades.scouts, 1); assert.equal(s.trades.uniqueTokens, 2, "the same token twice is one long-tail");
  assert.equal(s.trades.grossProfitSol, 0.5); assert.equal(s.trades.grossLossSol, 0.2); assert.equal(s.trades.netPnlSol, 0.3);
  assert.equal(s.trades.winRate, 50); assert.equal(s.trades.volumeSol, 3 + 2.3);
  assert.equal(s.trades.best?.symbol, "AAA"); assert.equal(s.trades.worst?.symbol, "BBB");
});

test("stats: a damaged saved file is repaired field by field and a flush writes the mint lists", () => {
  const saved: unknown[] = [];
  const st = new MooPitStats(undefined, (v) => saved.push(v));
  st.buy({ sol: 1, mint: "X", scout: false }); st.flush();
  assert.deepEqual((saved[0] as { tradedMints: string[] }).tradedMints, ["X"]);
  const fixed = reviveStats({ paper: { sol: "lots" }, trades: { opened: 4, best: { symbol: 9 } }, tradedMints: ["a", 5] }, 7);
  assert.equal(fixed.paper.sol, 0); assert.equal(fixed.trades.opened, 4); assert.equal(fixed.trades.best, null); assert.deepEqual(fixed.tradedMints, ["a"]); assert.equal(reviveStats("junk", 7).since, 7);
});

test("stat page: house sell all needs the password cookie and the page's own header, then sells and pauses the house", async () => {
  process.env["MOOPAY_STAT_PASSWORD"] = "pw-for-test";
  const st = new MooPitStats(undefined);
  const house = new HouseAgent(deps(st), undefined);
  await house.scan();
  assert.equal(house.state.positions.length, 1);
  const admin = { data: () => ({ stats: st.snapshot(), open: house.state.positions.length }), houseSellAll: async () => house.sellAll(), houseResume: () => { house.setPaused(false); return true; }, houseReset: () => { house.resetKeepBought(); return true; } };
  const server = createServer((req, res) => { const p = new URL(req.url ?? "/", "http://x").pathname; if (!handleStat(req, res, p, () => [], Date.now(), undefined, undefined, admin)) { res.statusCode = 404; res.end(); } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const url = `${root}/stat/moopit/house/sellall`;
    assert.equal((await fetch(url, { method: "POST", headers: { "x-moopay-stat": "1" } })).status, 401, "not signed in");
    const login = await fetch(`${root}/stat/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "pw-for-test" }) });
    const auth = { cookie: (login.headers.get("set-cookie") ?? "").split(";")[0]! };
    assert.equal((await fetch(url, { method: "POST", headers: auth })).status, 403, "a request not made by the page is refused");
    assert.equal(house.state.positions.length, 1, "nothing was sold by the refused calls");
    const ok = await fetch(url, { method: "POST", headers: { ...auth, "x-moopay-stat": "1" } });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { sold: number; moopit: { open: number } };
    assert.equal(body.sold, 1); assert.equal(body.moopit.open, 0);
    assert.equal(house.state.paused, true);
    const back = await fetch(`${root}/stat/moopit/house/resume`, { method: "POST", headers: { ...auth, "x-moopay-stat": "1" } });
    assert.equal(back.status, 200); assert.equal(house.state.paused, false);
    const bought = house.state.bought;
    assert.ok(bought >= 1);
    const rs = await fetch(`${root}/stat/moopit/house/reset`, { method: "POST", headers: { ...auth, "x-moopay-stat": "1" } });
    assert.equal(rs.status, 200);
    assert.equal(house.state.sol, house.state.startSol); assert.equal(house.state.closed.length, 0); assert.equal(house.state.ledger.length, 0);
    assert.equal(house.state.checked, 0); assert.equal(house.state.bought, bought, "the total bought survives a reset");
    const data = (await (await fetch(`${root}/stat/data`, { headers: auth })).json()) as { moopit: { stats: { trades: { sellAllPresses: number } } } };
    assert.equal(data.moopit.stats.trades.sellAllPresses, 1, "the numbers ride along with /stat/data");
  } finally { server.close(); }
});
