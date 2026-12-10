import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { think } from "../../src/features/moopit/server/brain.js";
import { fetchSolanaPitSnapshot } from "../../src/features/moopit/server/coingecko.js";
import { contextFrom, handleMoopit } from "../../src/features/moopit/server/routes.js";

const MINT = "5GDX5fJTQns4arM1J94wjxdA8KXFsV5qW46MLFpHpump";

async function withServer<T>(fn: (base: string) => Promise<T>): Promise<T> {
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!(await handleMoopit(req, res, url, "http://t"))) { res.statusCode = 404; res.end(); }
  });
  await new Promise<void>((r) => server.listen(0, r));
  try { return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally { server.close(); }
}

test("moopit replay pump: the rules engine buys the captured breakout and sets an execution directive", async () => {
  const pulse = await think(await fetchSolanaPitSnapshot("replay-pump"));
  assert.equal(pulse.engine, "rules");
  assert.equal(pulse.events[0]?.decision, "EXECUTE_BUY");
  assert.ok(pulse.directive && pulse.directive.confidence >= 78);
});

test("moopit replay rug: Ironclad blocks it and nothing is bought", async () => {
  const pulse = await think(await fetchSolanaPitSnapshot("replay-rug"));
  assert.ok(pulse.events.some((e) => e.decision === "BLOCK_RUG"));
  assert.equal(pulse.directive, null);
  assert.ok(!pulse.events.some((e) => e.decision === "EXECUTE_BUY"));
});

test("moopit: held tokens never reach the brain, and a full vault only watches", async () => {
  const snap = await fetchSolanaPitSnapshot("replay-pump");
  const held = await think(snap, { excludeMints: [MINT], excludeSymbols: [], openCount: 0, maxConcurrent: 3 });
  assert.ok(!held.events.some((e) => e.tokenAddress === MINT && e.decision === "EXECUTE_BUY"));
  const full = await think(snap, { excludeMints: [], excludeSymbols: [], openCount: 3, maxConcurrent: 3 });
  assert.equal(full.directive, null);
});

test("moopit: the client's context is sanitised, bad mints dropped", () => {
  const ctx = contextFrom(new URLSearchParams({ exclude: `${MINT},not-a-mint,<script>`, symbols: "abc,def", open: "-4", max: "x" }));
  assert.deepEqual(ctx.excludeMints, [MINT]);
  assert.deepEqual(ctx.excludeSymbols, ["ABC", "DEF"]);
  assert.equal(ctx.openCount, 0);
  assert.equal(ctx.maxConcurrent, Infinity);
});

test("moopit routes: replay pulse, empty prices, blink card, blink POST validation, discovery file", async () => {
  await withServer(async (base) => {
    const p = await (await fetch(`${base}/moopit/api/pulse?mode=replay-pump`)).json() as { events: unknown[] };
    assert.ok(p.events.length > 0);
    assert.deepEqual(await (await fetch(`${base}/moopit/api/prices?tokens=junk`)).json(), { prices: {} });
    const card = await (await fetch(`${base}/moopit/api/actions/trade?token=${MINT}&symbol=OMNI&decision=BLOCK_RUG`)).json() as { disabled: boolean };
    assert.equal(card.disabled, true);
    assert.equal((await fetch(`${base}/moopit/api/actions/trade?token=bad`)).status, 400);
    const post = (qs: string, body: unknown) => fetch(`${base}/moopit/api/actions/trade?${qs}`, { method: "POST", body: JSON.stringify(body) });
    assert.equal((await post(`token=${MINT}&amount=1`, { account: "nope" })).status, 400);
    assert.equal((await post(`token=${MINT}&amount=1000`, { account: MINT })).status, 400);
    const disc = await (await fetch(`${base}/actions.json`)).json() as { rules: { pathPattern: string }[] };
    assert.equal(disc.rules[0]?.pathPattern, "/moopit/api/actions/**");
    assert.equal((await fetch(`${base}/moopit/api/unknown`)).status, 404);
  });
});

test("moopit: pegged and wrapped categories are not a hot sector", async () => {
  const { hotSector } = await import("../../src/features/moopit/server/brain.js");
  const cat = (name: string, pct: number) => ({ name, marketCapChange24hPct: pct }) as Parameters<typeof hotSector>[0][number];
  assert.equal(hotSector([cat("RUB Stablecoin", 252), cat("Wrapped-Tokens", 90)]), undefined);
  assert.equal(hotSector([cat("RUB Stablecoin", 252), cat("Artificial Intelligence (AI)", 15)])?.name, "Artificial Intelligence (AI)");
});
