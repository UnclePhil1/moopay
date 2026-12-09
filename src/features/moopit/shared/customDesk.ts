/**
 * Custom Agent Desk: a trader's own playbook, written in plain words in the MooPay chat and layered on top of the
 * built-in desk. Pure: no storage, no network, no clock (callers pass `now`), so server, browser and tests agree.
 *
 * The playbook can only TIGHTEN Ironclad's hard floor (blocklist, $15K liquidity, wash-trade veto, 48% rug limit, vault caps).
 * Every number below is clamped against that floor by the brain, never the other way round.
 */

export const TRIAL_DURATION_MS = 3 * 24 * 60 * 60_000;
export const DESK_NAME_MAX = 40;
export const DIRECTIVES_MAX = 600;
export const TRIAL_ENDED_BANNER = "3-Day Custom Desk Trial Ended — Subscribe to continue running your custom agents in Live Mode, or switch back to Built-in MooPit.";

export type DeskAgentId = "viper" | "ironclad" | "macro" | "bell";

/** What the four agents do differently under the playbook. All optional: an absent rule means the built-in desk's behaviour. */
export interface DeskRules {
  /** Viper and Macro only hunt pools valued at or under this (USD). */
  maxFdvUsd?: number;
  /** Ironclad: minimum pool liquidity (USD); never below the hard floor. */
  minLiquidityUsd?: number;
  /** Ironclad: block when the top 10 holders own more than this share (%); never above the hard limit. */
  maxTop10Pct?: number;
  /** Ironclad: scout probes are this share of a normal entry (10 to 50). */
  scoutPct?: number;
  /** Ironclad: break-even locks once a trade is up this much (%). */
  breakEvenPct?: number;
  /** Macro: only pools with a live news catalyst are entries. */
  newsOnly?: boolean;
  /** Macro: news catalysts lead the desk (default behaviour; recorded for the summary). */
  newsPriority?: boolean;
  /** Only pools whose name or symbol matches one of these themes (lower case: ai, meme, ...). */
  themes?: string[];
}

export interface CustomAgentDesk {
  isActive: boolean;
  deskName: string;
  /** The trader's words, kept for display. The rules below are what the brain reads. */
  customDirectives: string;
  rules: DeskRules;
  /** One line per agent describing its job on this desk. */
  agentOverrides?: Record<DeskAgentId, string>;
  /** Set once, server side, when the desk is first launched; never moved by the client. */
  activatedAt: number;
  trialDurationMs: number;
}

export type DeskMode = "paper" | "live";
export interface DeskStatus {
  /** The custom playbook is steering the brain right now. */
  running: boolean;
  /** Live mode and past the 3 days: the desk is paused until the trader subscribes or switches back. */
  expired: boolean;
  /** Whole days left in a Live trial (rounded up); null in Paper, where it is free and unlimited. */
  daysLeft: number | null;
  unlimited: boolean;
  banner?: string;
}

/**
 * The expiry gate. Paper mode is free and unlimited and bypasses the clock entirely. In Live mode the desk runs for
 * `trialDurationMs` after it was first launched, then pauses with a banner.
 */
export function checkCustomDeskExpiry(desk: CustomAgentDesk | undefined, mode: DeskMode, now: number): DeskStatus {
  if (!desk || !desk.isActive) return { running: false, expired: false, daysLeft: null, unlimited: mode === "paper" };
  if (mode === "paper") return { running: true, expired: false, daysLeft: null, unlimited: true };
  const left = desk.activatedAt + desk.trialDurationMs - now;
  if (left <= 0) return { running: false, expired: true, daysLeft: 0, unlimited: false, banner: TRIAL_ENDED_BANNER };
  return { running: true, expired: false, daysLeft: Math.max(1, Math.ceil(left / 86_400_000)), unlimited: false };
}

const num = (s: string) => Number(s.replace(/,/g, ""));
/** "$300k", "300,000", "1.5m", "2b" to a number of dollars. */
function money(raw: string, unit?: string): number {
  const n = num(raw);
  const u = (unit ?? "").toLowerCase();
  return n * (u === "k" ? 1e3 : u === "m" ? 1e6 : u === "b" ? 1e9 : 1);
}

const THEMES: Array<[string, RegExp]> = [
  ["ai", /\b(ai|a\.i\.|agents?|artificial intelligence)\b/i],
  ["meme", /\bmemes?(coins?)?\b/i],
  ["dog", /\b(dogs?|doge|shib)\b/i],
  ["cat", /\bcats?\b/i],
  ["gaming", /\b(gaming|gamefi|games?)\b/i],
  ["politics", /\b(politic\w*|trump|maga)\b/i],
  ["defi", /\bdefi\b/i],
];

/** Plain words to rules. Deterministic: the same sentence always gives the same desk. Unknown phrases are kept in the text and ignored by the brain. */
export function parseDirectives(text: string): DeskRules {
  const t = text.replace(/\s+/g, " ");
  const r: DeskRules = {};
  // "under $300k market cap" / "below 300k mcap" / "market cap under $1.5m" / "max fdv 300000"
  const cap = /(?:under|below|less than|max(?:imum)?|up to|<)\s*\$?\s*([\d.,]+)\s*([kmb])?\s*(?:market ?cap|mcap|fdv|mc|valuation)/i.exec(t)
    ?? /(?:market ?cap|mcap|fdv|mc|valuation)\s*(?:under|below|of|max(?:imum)?|<|<=)?\s*\$?\s*([\d.,]+)\s*([kmb])?/i.exec(t);
  if (cap) { const v = money(cap[1]!, cap[2]); if (v >= 10_000) r.maxFdvUsd = Math.round(v); }
  const liq = /(?:at least|min(?:imum)?|>=|over|above)\s*\$?\s*([\d.,]+)\s*([kmb])?\s*(?:in\s+)?(?:of\s+)?(?:pool\s+)?(?:liquidity|liq)/i.exec(t)
    ?? /(?:liquidity|liq)\s*(?:of\s+)?(?:at least|min(?:imum)?|>=|over|above)?\s*\$?\s*([\d.,]+)\s*([kmb])?/i.exec(t);
  if (liq) { const v = money(liq[1]!, liq[2]); if (v >= 1_000) r.minLiquidityUsd = Math.round(v); }
  const top = /top\s*(?:10|ten)\s*(?:holders?|wallets?)?\s*(?:own|hold|control|have|>|over|above|more than|exceed\w*)?\s*(?:more than|over|above)?\s*(\d{1,2}(?:\.\d+)?)\s*%/i.exec(t)
    ?? /(?:over|above|more than)\s*(\d{1,2}(?:\.\d+)?)\s*%[^.]*top\s*(?:10|ten)/i.exec(t);
  if (top) { const v = num(top[1]!); if (v >= 5 && v <= 100) r.maxTop10Pct = v; }
  const scout = /(\d{1,2})\s*%\s*(?:scout|probe)/i.exec(t) ?? /(?:scout|probe)\w*\s*(?:size|at|of)?\s*(\d{1,2})\s*%/i.exec(t);
  if (scout) { const v = num(scout[1]!); if (v >= 10 && v <= 50) r.scoutPct = v; }
  const be = /(?:break[- ]?even|\bBE\b)[^.]*?\+?\s*(\d{1,3}(?:\.\d+)?)\s*%/i.exec(t);
  if (be) { const v = num(be[1]!); if (v >= 5 && v <= 100) r.breakEvenPct = v; }
  if (/\b(?:only|just)\s+(?:trade\s+|enter\s+)?(?:on\s+)?(?:breaking\s+)?news\b|\bnews[- ]only\b/i.test(t)) r.newsOnly = true;
  if (/\b(?:prioriti[sz]e|favou?r|lead with|focus on)\b[^.]*\bnews\b|\bnews catalyst/i.test(t)) r.newsPriority = true;
  const themes = THEMES.filter(([, re]) => re.test(t)).map(([k]) => k);
  if (themes.length) r.themes = themes;
  return r;
}

const usd = (n: number) => (n >= 1e6 ? `$${+(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${+(n / 1e3).toFixed(1)}K` : `$${n}`);

/** One line per agent, in the order they appear on the floor. */
export function agentOverridesFor(r: DeskRules): Record<DeskAgentId, string> {
  const hunt = [r.themes?.length ? `${r.themes.join(" / ")} pools` : "any long-tail pool", r.maxFdvUsd ? `valued under ${usd(r.maxFdvUsd)}` : ""].filter(Boolean).join(" ");
  return {
    viper: `Hunts ${hunt}${r.minLiquidityUsd ? ` with at least ${usd(r.minLiquidityUsd)} liquidity` : ""}; momentum and breakout setups only.`,
    ironclad: [
      "Keeps the hard floor (blocklist, $15K liquidity, wash-trade veto, vault caps) that no playbook can lower.",
      r.maxTop10Pct ? `Blocks top 10 holders above ${r.maxTop10Pct}%.` : "",
      r.scoutPct ? `Scout probes at ${r.scoutPct}% size.` : "",
      r.breakEvenPct ? `Locks break-even at +${r.breakEvenPct}%.` : "",
    ].filter(Boolean).join(" "),
    macro: r.newsOnly ? "Trades only pools with a live news catalyst." : r.newsPriority ? "Puts breaking-news catalysts first." : "Reads news and sector flow as on the built-in desk.",
    bell: "Announces every call in your desk's name and logs which rules shaped it.",
  };
}

const clean = (s: unknown, max: number) =>
  // eslint-disable-next-line no-control-regex
  (typeof s === "string" ? s : "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const bound = (v: unknown, lo: number, hi: number): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : undefined;
};

export function sanitizeRules(v: unknown): DeskRules {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const r: DeskRules = {};
  const fdv = bound(o.maxFdvUsd, 10_000, 25_000_000), liq = bound(o.minLiquidityUsd, 1_000, 10_000_000), top = bound(o.maxTop10Pct, 5, 100);
  const sc = bound(o.scoutPct, 10, 50), be = bound(o.breakEvenPct, 5, 100);
  if (fdv != null) r.maxFdvUsd = Math.round(fdv);
  if (liq != null) r.minLiquidityUsd = Math.round(liq);
  if (top != null) r.maxTop10Pct = top;
  if (sc != null) r.scoutPct = Math.round(sc);
  if (be != null) r.breakEvenPct = be;
  if (o.newsOnly === true) r.newsOnly = true;
  if (o.newsPriority === true) r.newsPriority = true;
  if (Array.isArray(o.themes)) {
    const th = [...new Set(o.themes.map((x) => clean(x, 16).toLowerCase()).filter(Boolean))].slice(0, 6);
    if (th.length) r.themes = th;
  }
  return r;
}

/** Whatever comes in from a browser: bounded text, clamped rules, and a launch time the client cannot move (`prev` wins). */
export function sanitizeDesk(v: unknown, prev?: CustomAgentDesk, now = Date.now()): CustomAgentDesk | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const rules = sanitizeRules(o.rules);
  const customDirectives = clean(o.customDirectives, DIRECTIVES_MAX);
  if (!customDirectives && !Object.keys(rules).length) return undefined;
  return {
    isActive: o.isActive === true,
    deskName: clean(o.deskName, DESK_NAME_MAX) || "My Custom Desk",
    customDirectives,
    rules,
    agentOverrides: agentOverridesFor(rules),
    activatedAt: prev?.activatedAt ?? now,
    trialDurationMs: TRIAL_DURATION_MS,
  };
}

/** The chat's `Launch custom desk: <rules>` message to a desk, or null when the text is not a launch. */
export function launchFromText(text: string, prev?: CustomAgentDesk, now = Date.now()): CustomAgentDesk | null {
  const m = /^\s*launch\s+custom\s+desk\s*[:\-–]?\s*([\s\S]+)$/i.exec(text);
  if (!m) return null;
  const body = clean(m[1], DIRECTIVES_MAX);
  if (body.length < 8) return null;
  const rules = parseDirectives(body);
  return sanitizeDesk({ isActive: true, deskName: "My Custom Desk", customDirectives: body, rules }, prev, now) ?? null;
}

/** What the brain applies: the desk's rules when it is running, nothing otherwise. */
export function activeRules(desk: CustomAgentDesk | undefined, mode: DeskMode, now: number): DeskRules | undefined {
  return checkCustomDeskExpiry(desk, mode, now).running ? desk!.rules : undefined;
}

export const STARTER_PROMPT = "Launch custom desk: Only hunt Solana AI and meme pools under $300k market cap with at least $25k liquidity. Ironclad must block anything where top 10 holders own over 30%. Prioritize breaking news catalysts, enter with 30% scout probes on volatile spikes, and lock break-even at +15%.";

export const ONBOARDING_MARKDOWN = [
  "**Build your own MooPit desk.** Tell me how you want the four agents to trade and I'll set them up:",
  "",
  "- **Viper** hunts what you point it at: themes (AI, meme, dogs), a market-cap ceiling, a liquidity floor.",
  "- **Ironclad** guards the vault: top-10 holder limit, scout probe size, where break-even locks.",
  "- **Macro** reads the news: put breaking catalysts first, or trade only on them.",
  "- **The Bell** calls every trade in your desk's name.",
  "",
  "Ironclad's hard floor stays on whatever you write: blocklist, $15K minimum liquidity, wash-trade veto and the vault caps can't be lowered.",
  "",
  "**3 days in Live Mode, unlimited and free in Paper Mode.**",
  "",
  "Copy this, change the numbers, and send it:",
].join("\n");

/** The chat's confirmation after a launch: what each agent will now do. */
export function launchSummary(d: CustomAgentDesk): string {
  const o = d.agentOverrides ?? agentOverridesFor(d.rules);
  const none = !Object.keys(d.rules).length;
  return [
    `**${d.deskName} is live** (paper vault, free and unlimited).`,
    none ? "I couldn't find numbers in that, so the agents run the built-in rules with your note attached. Add things like a market-cap ceiling, a liquidity floor or a holder limit to sharpen it." : "",
    `- **Viper:** ${o.viper}`,
    `- **Ironclad:** ${o.ironclad}`,
    `- **Macro:** ${o.macro}`,
    `- **The Bell:** ${o.bell}`,
  ].filter(Boolean).join("\n");
}
