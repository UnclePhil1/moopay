import type { IncomingMessage, ServerResponse } from "node:http";
import { clientIp, rateLimiter } from "../../../server/middleware/security.js";
import { think, type BrainContext, type FloorPulse } from "./brain.js";
import { catalystsNow } from "./newsRadar.js";
import { fetchChart, fetchTradeMarkers, fetchSolanaPitSnapshot, fetchTokenPrices, type PitMode } from "./coingecko.js";
import { SAMPLE_WHALES } from "./fallbackFixtures.js";
import type { PitSetupConfig } from "../shared/strategy.js";
import { launchFromText, launchSummary, ONBOARDING_MARKDOWN, STARTER_PROMPT } from "../shared/customDesk.js";
import { getHouse, getMembers, memberOf } from "./autopilot.js";
import { buildBuyTransaction, isSolanaAddress } from "../shared/jupiter.js";

/** Everything moopit serves lives under /moopit/api. The CoinGecko key stays here; the browser never sees it. */
export const MOOPIT_API = "/moopit/api";

const MODES: PitMode[] = ["live", "replay-pump", "replay-rug"];
const AMOUNTS = [0.1, 0.5, 1];
const perIp = rateLimiter(240, 60_000);

const ACTIONS_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids",
  "access-control-expose-headers": "X-Action-Version, X-Blockchain-Ids",
  "x-action-version": "2.4",
  "x-blockchain-ids": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
};

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): true {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
  return true;
}

// Live pulses are memoised per CoinGecko snapshot + vault context, so many spectators with the same vault state cost one brain run.
let lastLive: { key: string; pulse: Promise<FloorPulse> } | null = null;

/** ?exclude=mint,mint&symbols=GCM,ABC&open=2&max=3 (sent by the client vault). */
export function contextFrom(q: URLSearchParams): BrainContext {
  const list = (k: string) => (q.get(k) ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100);
  const max = Number(q.get("max"));
  const open = Number(q.get("open"));
  return {
    excludeMints: list("exclude").filter(isSolanaAddress),
    excludeSymbols: list("symbols").map((s) => s.toUpperCase().slice(0, 24)),
    openCount: Number.isFinite(open) && open > 0 ? Math.floor(open) : 0,
    maxConcurrent: Number.isFinite(max) && max >= 1 ? Math.floor(max) : Infinity,
    allowScout: q.get("scout") !== "0",
  };
}

async function pulse(res: ServerResponse, q: URLSearchParams): Promise<true> {
  const raw = q.get("mode") ?? "live";
  const mode = (MODES as string[]).includes(raw) ? (raw as PitMode) : "live";
  const ctx = contextFrom(q);
  if (mode === "replay-pump" && !ctx.whales?.length) { ctx.whales = SAMPLE_WHALES; ctx.whaleMirror = true; }
  try {
    const snap = await fetchSolanaPitSnapshot(mode);
    let out: FloorPulse;
    if (mode === "live") {
      if (snap.source !== "fixture") ctx.catalysts = catalystsNow();
      const key = JSON.stringify([snap.capturedAt, [...ctx.excludeMints].sort(), [...ctx.excludeSymbols].sort(), ctx.openCount >= ctx.maxConcurrent, ctx.allowScout, ctx.catalysts?.fetchedAt]);
      if (lastLive?.key !== key) {
        const p = think(snap, ctx);
        lastLive = { key, pulse: p };
        p.catch(() => (lastLive = null));
      }
      const memo = await lastLive!.pulse;
      out = { ...memo, id: `live:${memo.capturedAt}`, source: snap.source };
    } else out = await think(snap, ctx); // replays re-run the brain on every press
    return send(res, 200, out);
  } catch (e) {
    console.error("[moopit] pulse failed:", e instanceof Error ? e.message : typeof e);
    return send(res, 503, { error: "pit offline" });
  }
}

async function prices(res: ServerResponse, q: URLSearchParams): Promise<true> {
  const tokens = (q.get("tokens") ?? "").split(",").filter(isSolanaAddress).slice(0, 60);
  if (!tokens.length) return send(res, 200, { prices: {} });
  try { return send(res, 200, { prices: await fetchTokenPrices(tokens) }); }
  catch (e) { console.warn("[moopit] prices failed:", e instanceof Error ? e.message : typeof e); return send(res, 503, { error: "price feed unavailable" }); }
}

/** Solana Action (Blink): GET = metadata card, POST = an unsigned Jupiter swap the visitor's own wallet signs. Nothing is held here. */
function blinkCard(res: ServerResponse, q: URLSearchParams, origin: string): true {
  const token = q.get("token");
  const symbol = (q.get("symbol") ?? "TOKEN").slice(0, 16);
  const decision = q.get("decision") ?? "WATCH";
  const agent = (q.get("agent") ?? "moopit").slice(0, 24);
  const headline = (q.get("headline") ?? "").slice(0, 140);
  if (!isSolanaAddress(token)) return send(res, 400, { message: "Invalid token mint" }, ACTIONS_CORS);
  const base = `${MOOPIT_API}/actions/trade?token=${token}&symbol=${encodeURIComponent(symbol)}`;
  const blocked = decision === "BLOCK_RUG";
  return send(res, 200, {
    type: "action",
    icon: `${origin}/app/assets/moopit-icon.png`,
    title: `moopit: ${agent} says ${decision.replace("_", " ")} $${symbol}`,
    description: `${headline ? `"${headline}" ` : ""}Live CoinGecko Solana on-chain call. Swap SOL -> ${symbol} via Jupiter. Not financial advice.`,
    label: blocked ? "Ironclad blocked this token" : `Buy ${symbol}`,
    disabled: blocked,
    ...(blocked ? { error: { message: "The risk warden flagged this token as a likely rug. Trading disabled." } } : {}),
    links: {
      actions: [
        ...AMOUNTS.map((a) => ({ type: "transaction", label: `${a} SOL`, href: `${base}&amount=${a}` })),
        { type: "transaction", label: `Buy ${symbol}`, href: `${base}&amount={amount}`, parameters: [{ type: "number", name: "amount", label: "SOL amount", required: true, min: 0.001 }] },
      ],
    },
  }, ACTIONS_CORS);
}

async function blinkTx(req: IncomingMessage, res: ServerResponse, q: URLSearchParams): Promise<true> {
  const token = q.get("token");
  const symbol = (q.get("symbol") ?? "token").slice(0, 16);
  const amount = Number(q.get("amount"));
  let body: { account?: string } = {};
  try {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > 4096) return send(res, 413, { message: "Too large" }, ACTIONS_CORS);
      chunks.push(c as Buffer);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { account?: string };
  } catch { /* an empty or broken body is answered below as an invalid account */ }
  if (!isSolanaAddress(token)) return send(res, 400, { message: "Invalid token mint" }, ACTIONS_CORS);
  if (!isSolanaAddress(body.account)) return send(res, 400, { message: "Invalid account" }, ACTIONS_CORS);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100) return send(res, 400, { message: "Invalid SOL amount" }, ACTIONS_CORS);
  try {
    const transaction = await buildBuyTransaction(token, amount, body.account);
    return send(res, 200, { type: "transaction", transaction, message: `Swapping ${amount} SOL -> ${symbol} via Jupiter. Straight from the pit.` }, ACTIONS_CORS);
  } catch (e) {
    return send(res, 502, { message: (e instanceof Error ? e.message : "swap failed").slice(0, 200) }, ACTIONS_CORS);
  }
}

/** Setup (the member's rules) and sell-all need a body or a wait, so they answer on their own. */
async function memberPost(req: IncomingMessage, res: ServerResponse, route: string, m: NonNullable<ReturnType<typeof getMembers>>, id: string, view: () => true): Promise<void> {
  try {
    if (route === "me/sellall") { await m.sellAll(id); view(); return; }
    const chunks: Buffer[] = []; let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > 4096) { send(res, 413, { error: "Too large" }); return; } chunks.push(c as Buffer); }
    let body: unknown = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { send(res, 400, { error: "Bad request" }); return; }
    if (!body || typeof body !== "object" || Array.isArray(body)) { send(res, 400, { error: "Bad request" }); return; }
    m.setSetup(id, body as Partial<PitSetupConfig>);
    view();
  } catch { if (!res.headersSent) send(res, 500, { error: "Something went wrong" }); }
}

/** Custom Agent Desk from the moopay chat or the setup panel: `{ text: "Launch custom desk: ..." }` builds and launches it, `{ active: false }` turns it off. */
async function deskPost(req: IncomingMessage, res: ServerResponse, m: NonNullable<ReturnType<typeof getMembers>>, id: string, view: () => true): Promise<void> {
  try {
    const chunks: Buffer[] = []; let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > 4096) { send(res, 413, { error: "Too large" }); return; } chunks.push(c as Buffer); }
    if (!m.has(id) && !m.start(id)) { send(res, 503, { error: "All agent slots are taken right now. Try again later." }); return; }
    let body: { text?: unknown; active?: unknown } = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { send(res, 400, { error: "Bad request" }); return; }
    if (typeof body.text === "string") {
      const desk = launchFromText(body.text, m.view(id)?.setup.customDesk);
      if (!desk) { send(res, 400, { error: "Start with “Launch custom desk:” and then your rules." }); return; }
      const saved = m.setDesk(id, { launch: desk })?.customDesk ?? desk;
      send(res, 200, { ok: true, desk: saved, summary: launchSummary(saved), signedIn: true, active: true, snapshot: m.view(id) && { ...m.view(id)!, state: { ...m.view(id)!.state, ledger: m.view(id)!.state.ledger.slice(0, 40), closed: m.view(id)!.state.closed.slice(0, 30) } } });
      return;
    }
    if (typeof body.active === "boolean") { if (!m.setDesk(id, { active: body.active })) { send(res, 404, { error: "No custom desk yet. Build one in the moopay chat." }); return; } view(); return; }
    send(res, 400, { error: "Bad request" });
  } catch { if (!res.headersSent) send(res, 500, { error: "Something went wrong" }); }
}

/** The signed-in member's own agent. The account comes from the same device token the chat page sends; no token, no agent. */
function me(req: IncomingMessage, res: ServerResponse, route: string): true {
  const m = getMembers();
  if (!m) return send(res, 503, { error: "autopilot is off" });
  const id = memberOf(req);
  if (!id) return send(res, 200, { signedIn: false, active: false });
  const view = () => { const v = m.view(id); return send(res, 200, { signedIn: true, active: !!v, snapshot: v ? { ...v, state: { ...v.state, ledger: v.state.ledger.slice(0, 40), closed: v.state.closed.slice(0, 30) } } : undefined }); };
  if (route === "me" && req.method === "GET") return view();
  if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
  if (route === "me/start") { if (!m.start(id)) return send(res, 503, { error: "All agent slots are taken right now. Try again later." }); return view(); }
  if (route === "me/desk") { void deskPost(req, res, m, id, view); return true; }
  if (!m.has(id)) return send(res, 404, { error: "You have no agent yet. Start one first." });
  if (route === "me/pause") m.setPaused(id, true);
  else if (route === "me/resume") m.setPaused(id, false);
  else if (route === "me/reset") m.reset(id);
  else if (route === "me/setup" || route === "me/sellall") { void memberPost(req, res, route, m, id, view); return true; }
  else return send(res, 404, { error: "not found" });
  return view();
}

/** Bars for the chart behind a position. Only valid mints, only what CoinGecko says; a failure is an empty chart, not an error page. */
async function chart(res: ServerResponse, q: URLSearchParams): Promise<true> {
  const token = q.get("token");
  if (!isSolanaAddress(token)) return send(res, 400, { error: "Invalid token mint" });
  try { return send(res, 200, { token, bars: (await fetchChart(token)).map((c) => [c[0], c[4]]) }); }
  catch { return send(res, 200, { token, bars: [] }); }
}

/** Price and market cap at a trade's open and close, for share cards of older trades. */
async function tradeMarkers(res: ServerResponse, q: URLSearchParams): Promise<true> {
  const token = q.get("token");
  const opened = Number(q.get("opened")), closed = Number(q.get("closed"));
  if (!isSolanaAddress(token) || !(opened > 1e12) || !(closed >= opened) || closed > Date.now() + 60_000) return send(res, 400, { error: "Invalid trade" });
  return send(res, 200, await fetchTradeMarkers(token, opened, closed));
}

/** Returns true when it answered. */
export async function handleMoopit(req: IncomingMessage, res: ServerResponse, url: URL, origin: string): Promise<boolean> {
  const path = url.pathname;
  if (path === "/actions.json") {
    if (req.method !== "GET" && req.method !== "OPTIONS") return false;
    return send(res, 200, { rules: [{ pathPattern: `${MOOPIT_API}/actions/**`, apiPath: `${MOOPIT_API}/actions/**` }] }, ACTIONS_CORS);
  }
  if (!path.startsWith(`${MOOPIT_API}/`)) return false;
  if (!perIp(clientIp(req))) return send(res, 429, { error: "Too many requests. Please slow down." });
  const route = path.slice(MOOPIT_API.length + 1);
  const q = url.searchParams;
  if (route === "actions/trade") {
    if (req.method === "OPTIONS") { res.writeHead(204, ACTIONS_CORS); res.end(); return true; }
    if (req.method === "GET") return blinkCard(res, q, origin);
    if (req.method === "POST") return blinkTx(req, res, q);
    return send(res, 405, { message: "Method not allowed" }, ACTIONS_CORS);
  }
  if (route === "desk/info" && req.method === "GET") return send(res, 200, { onboarding: ONBOARDING_MARKDOWN, starter: STARTER_PROMPT });
  if (route === "me" || route.startsWith("me/")) return me(req, res, route);
  if (req.method !== "GET") return send(res, 405, { error: "method not allowed" });
  if (route === "pulse") return pulse(res, q);
  if (route === "prices") return prices(res, q);
  if (route === "chart") return chart(res, q);
  if (route === "trademarkers") return tradeMarkers(res, q);
  if (route === "house" || route === "ledger") {
    const h = getHouse();
    if (!h) return send(res, 503, { error: "autopilot is off" });
    const snap = h.snapshot();
    if (route === "ledger") return send(res, 200, { ledger: snap.state.ledger, closed: snap.state.closed, startedAt: snap.state.startedAt });
    // the page gets the recent ledger; the full one is at /ledger
    return send(res, 200, { ...snap, state: { ...snap.state, ledger: snap.state.ledger.slice(0, 40), closed: snap.state.closed.slice(0, 30) } });
  }
  return send(res, 404, { error: "not found" });
}
