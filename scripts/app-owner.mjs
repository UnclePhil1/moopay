#!/usr/bin/env node
/*
 * Who owns the signer's DstackApp contract on Base, and moving that ownership to a multisig (a Safe).
 *
 * The owner decides which signer code may receive the wallet key, so it is the most powerful key in the system.
 * `transferOwnership` on this contract is immediate and cannot be undone: there is no two-step accept. So this script
 * refuses to send anything unless every check passes, and it does nothing without --execute.
 *
 *   node scripts/app-owner.mjs show <app>                       who owns it now
 *   node scripts/app-owner.mjs check <app> <safe>               would the move be safe? (read-only)
 *   node scripts/app-owner.mjs transfer <app> <safe> --execute  move it (needs PHALA_DEPLOYER_PRIVATE_KEY, the current owner)
 *
 * <app> is the DstackApp address (the Phala app id with 0x in front). <safe> is the Safe's address on Base.
 */
import { createPublicClient, createWalletClient, http, getAddress, isAddress, parseAbi } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";

const RPC = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const pub = createPublicClient({ chain: base, transport: http(RPC) });
const appAbi = parseAbi(["function owner() view returns (address)", "function transferOwnership(address newOwner)"]);
const safeAbi = parseAbi(["function getOwners() view returns (address[])", "function getThreshold() view returns (uint256)", "function VERSION() view returns (string)"]);
const fail = (m) => { console.error("STOP: " + m); process.exit(1); };

const [cmd, appArg, safeArg, ...flags] = process.argv.slice(2);
if (!cmd || !isAddress(appArg ?? "")) fail("usage: app-owner.mjs show|check|transfer <app address> [<safe address>] [--execute]");
const app = getAddress(appArg);
const owner = await pub.readContract({ address: app, abi: appAbi, functionName: "owner" });
console.log(`app   ${app}\nowner ${owner} (${(await pub.getCode({ address: owner })) ? "a contract" : "a plain wallet (one key)"})`);
if (cmd === "show") process.exit(0);

if (!isAddress(safeArg ?? "")) fail("give the Safe's address as the second argument");
const safe = getAddress(safeArg);
if (safe === owner) fail("that address already owns the app");
if (!(await pub.getCode({ address: safe }))) fail("that address has no contract on Base. Is it the Safe's address on Base (not Ethereum)?");
let owners, threshold, version;
try {
  [owners, threshold, version] = await Promise.all([
    pub.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }),
    pub.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
    pub.readContract({ address: safe, abi: safeAbi, functionName: "VERSION" }),
  ]);
} catch { fail("that contract does not answer like a Safe (getOwners / getThreshold / VERSION)"); }
console.log(`safe  ${safe}  v${version}  ${threshold} of ${owners.length} signers\n      ${owners.join("\n      ")}`);
if (owners.length < 3 || threshold < 2) fail("use at least 2 of 3. A 1-of-N Safe is no better than one key.");
if (owners.map((o) => o.toLowerCase()).includes(owner.toLowerCase()) && threshold < 2) fail("the current owner key alone could still sign");
console.log("checks passed: a Safe on Base with at least 2 of 3 signers.");
if (cmd === "check") process.exit(0);

if (cmd !== "transfer") fail("unknown command " + cmd);
if (!flags.includes("--execute")) fail("this is irreversible. Re-run with --execute once you have checked the Safe address and its signers.");
const key = process.env.PHALA_DEPLOYER_PRIVATE_KEY;
if (!key) fail("PHALA_DEPLOYER_PRIVATE_KEY is not set (it must be the current owner's key)");
const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
if (account.address !== owner) fail(`that key is ${account.address}, not the current owner ${owner}`);
const wallet = createWalletClient({ account, chain: base, transport: http(RPC) });
const hash = await wallet.writeContract({ address: app, abi: appAbi, functionName: "transferOwnership", args: [safe] });
console.log("sent", hash);
await pub.waitForTransactionReceipt({ hash });
const now = await pub.readContract({ address: app, abi: appAbi, functionName: "owner" });
console.log(now === safe ? `done: ${safe} now owns the app` : `UNEXPECTED owner ${now}`);
