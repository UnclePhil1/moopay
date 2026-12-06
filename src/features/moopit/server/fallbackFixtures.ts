/**
 * Real historical Solana snapshots captured from CoinGecko on-chain endpoints
 * (see scripts/capture-fixtures.ts). Replay Mode feeds these through the exact
 * same orchestrator as live data, so the floor can be demoed at any hour.
 */
import type { MarketSnapshot } from "./coingecko.js";
import pump from "./fixtures/pump.json" with { type: "json" };
import rug from "./fixtures/rug.json" with { type: "json" };

export const PUMP_FIXTURE = pump as MarketSnapshot;
export const RUG_FIXTURE = rug as MarketSnapshot;

/**
 * Illustrative additions to the captured pump snapshot (not CoinGecko captures): wallet-flow reads on two pools and two
 * sample whale wallets, so REPLAY PUMP shows a smart-money boost, a whale mirror and a wash-trade veto without an Analyst key.
 * The addresses are made-up samples; they belong to no one.
 */
export const SAMPLE_WHALES = [
  { address: "MASi45ub7Qe4ZE36UT5G6cU4ud8Fhhe4deS4F3cw9KTA", label: "Smart SOL Whale #1" },
  { address: "b8dLcukC7edhDQ7cn5d4gEYkbUrMWeWQLGsCmrG6dLaY", label: "Smart SOL Whale #2" },
];
