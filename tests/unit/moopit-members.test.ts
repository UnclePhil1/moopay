import { cleanPump } from "./_moopit-helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { think } from "../../src/features/moopit/server/brain.js";
import { fetchSolanaPitSnapshot } from "../../src/features/moopit/server/coingecko.js";
import type { HouseDeps, HouseState } from "../../src/features/moopit/server/house.js";
import { MooPitMembers } from "../../src/features/moopit/server/members.js";
import { handleMoopit } from "../../src/features/moopit/server/routes.js";
import { setMemberAuth, startMembers } from "../../src/features/moopit/server/autopilot.js";
import { Vault } from "../../src/storage/index.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const quote = (out: string) => ({ inputMint: "", outputMint: "", inAmount: "0", outAmount: out, otherAmountThreshold: "0", slippageBps: 300, priceImpactPct: "0.001" });
const deps = (): HouseDeps => ({
  pulse: async (ctx) => ({ ...(await think(await cleanPump(), ctx)), source: "live" }),
  prices: async () => ({}),
  buyQuote: async () => quote("5000000000"),
  sellQuote: async () => quote("1000000000"),
  now: () => 1_800_000_000_000,
});

class Mem { saved: Record<string, HouseState> | undefined; save(v: Record<string, HouseState>) { this.saved = v; } async flush() {} }

test("moopit members: each account gets its own vault, and one account's trades never touch another's", async () => {
  const m = new MooPitMembers(deps(), undefined, {});
  const a = m.start("alice", false)!, b = m.start("bob", false)!;
  await a.scan();
  assert.equal(a.state.positions.length, 1);
  assert.equal(b.state.positions.length, 0);
  assert.equal(m.view("bob")!.state.sol, 10);
  assert.equal(m.view("nobody"), undefined);
});

test("moopit members: state is saved and a restart restores every account's vault", async () => {
  const mem = new Mem();
  const m = new MooPitMembers(deps(), mem as never, {});
  await m.start("alice", false)!.scan();
  m.flush();
  assert.ok(mem.saved?.["alice"]?.positions.length === 1);
  const again = new MooPitMembers(deps(), undefined, mem.saved);
  assert.equal(again.view("alice")!.state.positions.length, 1);
  assert.equal(again.count(), 1);
});

test("moopit members: a pause stops new buys, reset gives back a fresh vault, the slot limit holds", async () => {
  const m = new MooPitMembers(deps(), undefined, {}, 2);
  const a = m.start("a", false)!;
  m.setPaused("a", true);
  await a.scan();
  assert.equal(a.state.positions.length, 0);
  m.setPaused("a", false);
  await a.scan();
  assert.equal(a.state.positions.length, 1);
  m.reset("a");
  assert.equal(m.view("a")!.state.positions.length, 0);
  assert.equal(m.view("a")!.state.sol, 10);
  m.start("b");
  assert.equal(m.start("c"), undefined, "over the limit");
  assert.ok(m.start("a"), "an existing member is never turned away");
  assert.equal(m.remove("a"), true);
  assert.ok(m.start("c"));
});

test("moopit members: the real sealed file holds the account after a flush and reads back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moopit-m-"));
  try {
    const vault = new Vault();
    process.env["MOOPIT_MEMBERS_FILE"] = join(dir, "members.json");
    const first = await startMembers(join(dir, "state.json"), vault);
    assert.ok(first);
    first!.start("carol");
    await new Promise((r) => setTimeout(r, 50));
    first!.stop();
    await (first as unknown as { file: { flush(): Promise<void> } }).file.flush();
    const { SealedFile } = await import("../../src/storage/index.js");
    const { z } = await import("zod");
    const back = await SealedFile.open(join(dir, "members.json"), z.record(z.string(), z.unknown()), vault, "state:moopit");
    assert.ok(back.value && "carol" in back.value);
  } finally { delete process.env["MOOPIT_MEMBERS_FILE"]; rmSync(dir, { recursive: true, force: true }); }
});

test("moopit /me: no device token means signed out, a known account can start, pause and reset its own agent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moopit-m-"));
  try {
    process.env["MOOPIT_MEMBERS_FILE"] = join(dir, "members.json");
    // startMembers is a singleton per process, so reuse the one the previous test started
    await startMembers(join(dir, "state.json"), new Vault());
    setMemberAuth((req) => (req.headers["x-moopay-device"] === "good-token" ? "user-1" : undefined));
    const server = createServer(async (req, res) => { if (!(await handleMoopit(req, res, new URL(req.url ?? "/", "http://x"), "http://t"))) { res.statusCode = 404; res.end(); } });
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/moopit/api`;
    try {
      const h = { "x-moopay-device": "good-token" };
      assert.deepEqual(await (await fetch(`${base}/me`)).json(), { signedIn: false, active: false });
      assert.deepEqual(await (await fetch(`${base}/me`, { headers: { "x-moopay-device": "wrong" } })).json(), { signedIn: false, active: false });
      const before = await (await fetch(`${base}/me`, { headers: h })).json() as { signedIn: boolean; active: boolean };
      assert.deepEqual(before, { signedIn: true, active: false });
      assert.equal((await fetch(`${base}/me/pause`, { method: "POST", headers: h })).status, 404, "no agent yet");
      const started = await (await fetch(`${base}/me/start`, { method: "POST", headers: h })).json() as { active: boolean; snapshot: { state: { sol: number } } };
      assert.equal(started.active, true);
      assert.equal(started.snapshot.state.sol, 10);
      const paused = await (await fetch(`${base}/me/pause`, { method: "POST", headers: h })).json() as { snapshot: { paused: boolean } };
      assert.equal(paused.snapshot.paused, true);
      assert.equal((await fetch(`${base}/me/start`, { method: "POST" })).status, 200, "signed-out start answers signedIn:false, creates nothing");
      assert.equal((await fetch(`${base}/me/pause`, { method: "GET", headers: h })).status, 405);
      // setup: the member's own rules, TP as a multiple, sanitized on the server
      const post = (path: string, body?: unknown, hdr: Record<string, string> = h) => fetch(`${base}/${path}`, { method: "POST", headers: hdr, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const set = await (await post("me/setup", { takeProfitPct: 200, stopLossPct: 5000, executionMode: "CUSTOM", buySizeType: "SOL", buySizeValue: 0.3 })).json() as { snapshot: { setup: { takeProfitPct: number; stopLossPct: number; executionMode: string }; paused: boolean } };
      assert.equal(set.snapshot.setup.takeProfitPct, 200);
      assert.equal(set.snapshot.setup.stopLossPct, 90, "clamped, not trusted");
      assert.equal(set.snapshot.setup.executionMode, "CUSTOM");
      assert.equal(set.snapshot.paused, false, "saving the setup turns auto-trade on");
      assert.equal((await post("me/setup", [1, 2])).status, 400);
      assert.equal((await post("me/setup", { takeProfitPct: 200 }, {})).status, 200, "no token: signed out, nothing changed");
      const sold = await (await post("me/sellall")).json() as { snapshot: { paused: boolean } };
      assert.equal(sold.snapshot.paused, true, "sell all stops new buys");
      // chart: only valid mints
      assert.equal((await fetch(`${base}/chart?token=nope`)).status, 400);
    } finally { server.close(); }
  } finally { delete process.env["MOOPIT_MEMBERS_FILE"]; rmSync(dir, { recursive: true, force: true }); }
});
