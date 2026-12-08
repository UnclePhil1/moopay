
/**
 * Single source of truth for the four floor traders and the FloorEvent contract.
 * Consumed by the brain (server), the PixiJS renderer and the HUD. Client-safe.
 */

export const AGENT_IDS = ["viper", "ironclad", "macro", "bell"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const AVATAR_STATES = ["SHOUTING", "PANICKING", "CELEBRATING"] as const;
export type AvatarState = (typeof AVATAR_STATES)[number];

export const DECISIONS = ["EXECUTE_BUY", "BLOCK_RUG", "TAKE_PROFIT", "WATCH"] as const;
export type Decision = (typeof DECISIONS)[number];

export interface AgentPersona {
  id: AgentId;
  name: string;
  role: string;
  roleBadge: string;
  /** Isometric grid position (continuous, 0..8) the trader idles around. */
  homeGrid: { x: number; y: number };
  color: number;
  css: string;
  rules: string;
}

export const AGENT_CONFIG: Record<AgentId, AgentPersona> = {
  viper: {
    id: "viper",
    name: "Viper",
    role: "Momentum scalper",
    roleBadge: "⚡ MOMENTUM SCALPER",
    homeGrid: { x: 2.4, y: 3.4 },
    color: 0x10b981,
    css: "#10B981",
    rules:
      "Momentum Breakout: priceChange5m > 15 AND volSpikeM5Pct > 150 AND highRugRisk false -> EXECUTE_BUY, SHOUTING. Loves velocity, cites the 5m numbers.",
  },
  ironclad: {
    id: "ironclad",
    name: "Ironclad",
    role: "Rug & risk warden",
    roleBadge: "🛡️ RUG & RISK WARDEN",
    homeGrid: { x: 5.2, y: 2.1 },
    color: 0xef4444,
    css: "#EF4444",
    rules:
      "Bundled Rug Trap: highRugRisk true -> BLOCK_RUG, PANICKING. Has VETO over every buy. Cites the exact red flag (top-10 %, 5m sell pressure, liquidity pulled, crash %).",
  },
  macro: {
    id: "macro",
    name: "Macro",
    role: "Cross-chain radar",
    roleBadge: "🌐 CROSS-CHAIN RADAR",
    homeGrid: { x: 6.0, y: 4.1 },
    color: 0x3b82f6,
    css: "#3B82F6",
    rules:
      "Cross-Chain Sympathy: an AI / RWA / Base / Ethereum sector up > 12% in 24h -> flag the lagging Solana beta pool -> EXECUTE_BUY (or WATCH if no clean candidate), SHOUTING.",
  },
  bell: {
    id: "bell",
    name: "The Bell",
    role: "Trade executor",
    roleBadge: "🔔 TRADE EXECUTOR",
    homeGrid: { x: 5.1, y: 6.2 },
    color: 0xf59e0b,
    css: "#F59E0B",
    rules:
      "Executes. Speaks CELEBRATING right after a qualifying EXECUTE_BUY (confidence >= 78) to confirm the fill, or after Ironclad blocks a rug (h1 <= -90%). Never initiates.",
  },
};

/** The FloorEvent contract shared by API, brain, vault and UI. */
export interface FloorEvent {
  id: string;
  timestamp: number;
  speakerAgentId: AgentId;
  avatarState: AvatarState;
  headline: string; // max 14 words citing real CoinGecko metrics
  decision: Decision;
  tokenSymbol: string;
  tokenAddress: string;
  entryPriceUsd: number;
  suggestedAllocationPct: number; // clamped 5..20
  stopLossPct: number; // negative, e.g. -15 (adaptive for EXECUTE_BUY)
  takeProfitPct: number; // positive, e.g. +40 (adaptive for EXECUTE_BUY)
  confidence: number; // 0..100
  reasoningBullets: string[];
  /** Optional callout chip, e.g. "🐋 WHALE MIRROR". */
  badge?: string;
  /** Optional tags, e.g. "SMART_MONEY_BACKED", "NEWS_CATALYST". */
  tags?: string[];
  /** FULL = the whole configured buy size, SCOUT = Ironclad's reduced probe (30%). Absent on non-buys. */
  sizeTier?: SizeTier;
  /** The headline or trending term behind a news-driven call. */
  news?: NewsRef;
}

/** How much of the normal buy size Ironclad risks on a call with mixed signals. */
export type SizeTier = "FULL" | "SCOUT";

/** A catalyst a call rests on: a fresh headline, or a CoinGecko trending term (no age). */
export interface NewsRef {
  headline: string;
  source: string;
  ageMin: number | null;
  kind: "ticker" | "name" | "trending" | "narrative";
}

/** One line for the NEWS RADAR pill in the ticker. */
export interface NewsPill {
  headline: string;
  source: string;
  ageMin: number | null;
}

export const STOP_LOSS_PCT = -15;
export const TAKE_PROFIT_PCT = 40;
export const AUTO_TRADE_MIN_CONFIDENCE = 78;

export type EngineName = "rules";
