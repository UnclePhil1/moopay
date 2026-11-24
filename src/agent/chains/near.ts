import { Account, FailoverRpcProvider, JsonRpcProvider, KeyPair, PublicKey, Signer, actions } from "near-api-js";

/** What signs for a wallet: a raw key string (today, derived on this server) or a Signer object (a remote signer such as the TEE, which never shows its key). */
export type WalletSigner = string | Signer;
import { verifyMessage } from "near-api-js/nep413";
import { MoopayError } from "../../util/errors.js";
import type { Config } from "../../../config/index.js";

/** The node said it is rate-limiting us. The payment may or may not have reached the chain, so say that instead of "nothing was taken". */
const busy = (e: unknown): boolean => /\b429\b|rate limit/i.test(e instanceof Error ? `${e.name} ${e.message}` : String(e));
const BUSY = "The NEAR network is busy right now. Wait a minute and check your activity before sending again.";

/** A refusal from the TEE signer carries a reason and a message meant for the user ("add a passkey", "over the daily limit"). It must not be replaced by a generic failure. */
const refusal = (e: unknown): e is MoopayError => e instanceof MoopayError && typeof e.details?.["reason"] === "string";

/* near-api-js prints every failed RPC call, even the expected "this account doesn't exist yet" for a new, unfunded agent wallet.
 * We already treat that as a zero balance, so that one message is dropped; every other error is still printed. */
const printError = console.error.bind(console);
console.error = (...a: unknown[]) => { if (a.length === 1 && (a[0] as { name?: string } | undefined)?.name === "AccountDoesNotExistError") return; printError(...a); };

/*
 * NEAR operations on a per-note account. MooPay holds no key: the note account's key is derived
 * from the claim secret, so the transfer is signed by whoever presents that secret. Chain
 * Signatures is not involved on this path (NEAR accounts sign natively); see signer.ts.
 */
export interface NearOps {
  ftBalance(tokenContract: string, accountId: string): Promise<bigint>;
  /** NEP-145 storage registration of `accountId` on the token contract. */
  storageRegistered(tokenContract: string, accountId: string): Promise<boolean>;
  /** Whether the account exists on chain. Throws when the RPC cannot say. */
  exists(accountId: string): Promise<boolean>;
  /** Native NEAR balance in yocto; 0 when the account does not exist yet. */
  nearBalance(accountId: string): Promise<bigint>;
  /** Throws unless `signature` is a valid NEP-413 signature by an access key of `accountId`. */
  verifyOwner(p: { accountId: string; publicKey: string; signature: Buffer; payload: { message: string; recipient: string; nonce: Buffer } }): Promise<void>;
  /** Creates `newId` under `parentId` (signed with the parent key), controlled by the key of `forSecretKey`, with `deposit` yocto. */
  createAccount(p: { parentId: string; parentKey: string; newId: string; forSecretKey?: string; forPublicKey?: string; deposit: bigint }): Promise<{ txHash: string }>;
  /** Native NEAR transfer from the note account, signed with the note key. */
  sendNear(p: { accountId: string; secretKey: WalletSigner; to: string; amount: bigint }): Promise<{ txHash: string }>;
  /** The account's access keys, from the chain. */
  accessKeys(accountId: string): Promise<{ key: string; full: boolean }[]>;
  /** Removes a key from the account. */
  deleteKey(p: { accountId: string; secretKey: WalletSigner; key: string }): Promise<{ txHash: string }>;
  /** Adds a full-access key to the account (a recovery key the owner made and keeps). */
  addFullAccessKey(p: { accountId: string; secretKey: WalletSigner; newKey: string }): Promise<{ txHash: string }>;
  /** Wraps native NEAR into wNEAR (wrap.near near_deposit) so it can be swapped like any token. */
  wrapNear(p: { accountId: string; secretKey: WalletSigner; wrapContract: string; amount: bigint }): Promise<{ txHash: string }>;
  /** Any contract call signed by the note account (used for rNEAR staking and unwrapping wNEAR). */
  call(p: { accountId: string; secretKey: WalletSigner; contractId: string; method: string; args: Record<string, unknown>; deposit: bigint; gas: bigint }): Promise<{ txHash: string }>;
  /** Read-only contract call. */
  view(contractId: string, method: string, args?: Record<string, unknown>): Promise<unknown>;
  /** A transaction the payer's wallet signed: did it succeed, who got it, what did it do. Null until the chain has it. */
  txStatus(txHash: string, signerId: string): Promise<{ ok: boolean; receiver: string; actions: Record<string, any>[] } | null>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** ft_transfer from the note account to `to`, signed with the note key. */
  transferFromNote(p: {
    accountId: string;
    secretKey: WalletSigner;
    tokenContract: string;
    to: string;
    amount: bigint;
  }): Promise<{ txHash: string }>;
}

const TGAS = 1_000_000_000_000n;
// Prepaid gas is charged up front at the current gas price (it has been ~10x the minimum), so keep it near what a token transfer really uses.
const FT_GAS = 12n * TGAS;
const STORAGE_REGISTRATION = 1_250_000_000_000_000_000_000n; // 0.00125 NEAR, NEP-145 minimum
const rpcDown = () => new MoopayError("UPSTREAM_TIMEOUT", "The NEAR network is busy right now. Nothing was sent. Try again in a minute.");

export function makeNearOps(cfg: Pick<Config, "nearRpcUrl">): NearOps {
  // The public NEAR RPC rate-limits (429); a second endpoint keeps balance checks and payments working.
  const urls = [cfg.nearRpcUrl, ...(cfg.nearRpcUrl.includes("mainnet") || cfg.nearRpcUrl === "https://free.rpc.fastnear.com" ? ["https://free.rpc.fastnear.com", "https://near.drpc.org"] : [])].filter((u, i, a) => a.indexOf(u) === i);
  const provider = urls.length > 1 ? new FailoverRpcProvider(urls.map((url) => new JsonRpcProvider({ url }))) : new JsonRpcProvider({ url: urls[0]! });
  // The free RPC allows only a few calls a second. Balance reads are shared for a few seconds, and dropped the moment this wallet pays anything.
  const seen = new Map<string, { at: number; v: Promise<bigint> }>();
  const shared = (key: string, read: () => Promise<bigint>): Promise<bigint> => {
    const hit = seen.get(key);
    if (hit && Date.now() - hit.at < 4_000) return hit.v;
    const v = read(); seen.set(key, { at: Date.now(), v });
    v.catch(() => seen.delete(key));
    return v;
  };
  const ops: NearOps = {
    async ftBalance(tokenContract, accountId) {
      return shared(`ft|${tokenContract}|${accountId}`, async () => {
      try {
        const raw = await provider.callFunction({
          contractId: tokenContract,
          method: "ft_balance_of",
          args: { account_id: accountId },
        });
        return BigInt(String(raw));
      } catch {
        throw rpcDown();
      }
      });
    },

    async storageRegistered(tokenContract, accountId) {
      try {
        const r = await provider.callFunction({ contractId: tokenContract, method: "storage_balance_of", args: { account_id: accountId } });
        return r !== null && r !== undefined;
      } catch {
        throw rpcDown();
      }
    },

    async exists(accountId) {
      try {
        await provider.viewAccount({ accountId });
        return true;
      } catch (e) {
        const all = [e, ...((e as { errors?: unknown[] }).errors ?? [])];
        if (all.some((x) => x instanceof Error && /does not exist|UNKNOWN_ACCOUNT|AccountDoesNotExist/i.test(`${x.name} ${x.message}`))) return false;
        throw rpcDown();
      }
    },

    async nearBalance(accountId) {
      return shared(`near|${accountId}`, async () => {
      try {
        return (await provider.viewAccount({ accountId })).amount;
      } catch (e) {
        const all = [e, ...((e as { errors?: unknown[] }).errors ?? [])];
        if (all.some((x) => x instanceof Error && /does not exist|UNKNOWN_ACCOUNT|AccountDoesNotExist/i.test(`${x.name} ${x.message}`))) return 0n;
        throw rpcDown();
      }
      });
    },

    async createAccount({ parentId, parentKey, newId, forSecretKey, forPublicKey, deposit }) {
      try {
        const publicKey = forPublicKey ?? KeyPair.fromString(forSecretKey as never).getPublicKey().toString();
        const out = await new Account(parentId, provider, parentKey as never).createAccount({ newAccountId: newId, publicKey, nearToTransfer: deposit });
        return { txHash: (out as unknown as { transaction: { hash: string } }).transaction.hash };
      } catch (e) {
        if (process.env["MOOPAY_DEBUG"]) console.error("[moopay] create account failed:", e instanceof Error ? `${e.name}: ${e.message}` : e);
        throw new MoopayError("DEPOSIT_FAILED", "I couldn't create that account right now. Try again in a minute.");
      }
    },

    async verifyOwner({ accountId, publicKey, signature, payload }) {
      try {
        await verifyMessage({ signerAccountId: accountId, signerPublicKey: publicKey, payload: { ...payload, nonce: new Uint8Array(payload.nonce) }, signature: new Uint8Array(signature), provider });
      } catch {
        throw new MoopayError("BAD_RECIPIENT", "That wallet signature wasn't accepted. Try signing again.");
      }
    },

    async sendNear({ accountId, secretKey, to, amount }) {
      try {
        const out = await new Account(accountId, provider, secretKey as never).transfer({ receiverId: to, amount });
        return { txHash: (out as unknown as { transaction: { hash: string } }).transaction.hash };
      } catch (e) {
        if (refusal(e)) throw e;
        if (e instanceof Error && /time(d)? ?out/i.test(e.message)) throw new MoopayError("UPSTREAM_TIMEOUT", "The NEAR network was slow to answer, so I can't tell yet whether this went through. Check your activity before sending again.");
        if (busy(e)) throw new MoopayError("UPSTREAM_TIMEOUT", BUSY);
        throw new MoopayError("DEPOSIT_FAILED", "The NEAR transfer didn't go through. Nothing was taken. Try again.");
      }
    },

    async accessKeys(accountId) {
      try {
        const r = (await provider.viewAccessKeyList({ accountId })) as unknown as { keys: { public_key: string; access_key: { permission: unknown } }[] };
        return r.keys.map((k) => ({ key: k.public_key, full: k.access_key.permission === "FullAccess" }));
      } catch { throw rpcDown(); }
    },

    async deleteKey({ accountId, secretKey, key }) {
      try {
        const out = await new Account(accountId, provider, secretKey as never).signAndSendTransaction({ receiverId: accountId, actions: [actions.deleteKey(PublicKey.from(key))] });
        return { txHash: (out as unknown as { transaction: { hash: string } }).transaction.hash };
      } catch (e) {
        if (refusal(e)) throw e;
        throw new MoopayError("DEPOSIT_FAILED", "The old key couldn't be removed on the NEAR network. Nothing was lost. Try again.");
      }
    },

    async addFullAccessKey({ accountId, secretKey, newKey }) {
      try {
        const out = await new Account(accountId, provider, secretKey as never).signAndSendTransaction({ receiverId: accountId, actions: [actions.addFullAccessKey(PublicKey.from(newKey))] });
        return { txHash: (out as unknown as { transaction: { hash: string } }).transaction.hash };
      } catch (e) {
        if (refusal(e)) throw e;
        throw new MoopayError("DEPOSIT_FAILED", "The recovery key couldn't be added on the NEAR network. Nothing was changed. Try again.");
      }
    },

    async call({ accountId, secretKey, contractId, method, args, deposit, gas }) {
      try {
        const out = await new Account(accountId, provider, secretKey as never).callFunctionRaw({ contractId, methodName: method, args, deposit, gas });
        return { txHash: out.transaction.hash as string };
      } catch (e) {
        if (refusal(e)) throw e;
        if (process.env["MOOPAY_DEBUG"]) console.error(`[moopay] ${contractId}.${method} failed:`, e instanceof Error ? `${e.name}: ${e.message}` : e);
        if (e instanceof Error && /time(d)? ?out/i.test(e.message)) throw new MoopayError("UPSTREAM_TIMEOUT", "The NEAR network was slow to answer, so I can't tell yet whether this went through. Check your activity before trying again.");
        if (busy(e)) throw new MoopayError("UPSTREAM_TIMEOUT", BUSY);
        throw new MoopayError("DEPOSIT_FAILED", "That step on the NEAR network didn't go through. Nothing was taken. Try again.");
      }
    },

    async view(contractId, method, args = {}) {
      try { return await provider.callFunction({ contractId, method, args }); } catch { throw rpcDown(); }
    },

    async wrapNear({ accountId, secretKey, wrapContract, amount }) {
      try {
        const out = await new Account(accountId, provider, secretKey as never).callFunctionRaw({ contractId: wrapContract, methodName: "near_deposit", args: {}, deposit: amount, gas: 30n * TGAS });
        return { txHash: out.transaction.hash as string };
      } catch (e) {
        if (refusal(e)) throw e;
        throw new MoopayError("DEPOSIT_FAILED", "I couldn't prepare your NEAR for the swap. Nothing was taken. Try again.");
      }
    },

    async txStatus(txHash, signerId) {
      try {
        const r = (await provider.viewTransactionStatus({ txHash, accountId: signerId, waitUntil: "EXECUTED_OPTIMISTIC" })) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (!r?.transaction) return null;
        const failed = (s: any) => s && typeof s === "object" && "Failure" in s; // eslint-disable-line @typescript-eslint/no-explicit-any
        const ok = !failed(r.status) && !(r.receipts_outcome ?? []).some((o: any) => failed(o.outcome?.status)); // eslint-disable-line @typescript-eslint/no-explicit-any
        return { ok, receiver: String(r.transaction.receiver_id), actions: r.transaction.actions as Record<string, any>[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
      } catch {
        return null;
      }
    },

    async transferFromNote({ accountId, secretKey, tokenContract, to, amount }) {
      const account = new Account(accountId, provider, secretKey as never);
      try {
        // NEP-145: the receiver must be registered or ft_transfer fails. The note account pays 0.00125 NEAR.
        const storage = await provider.callFunction({
          contractId: tokenContract,
          method: "storage_balance_of",
          args: { account_id: to },
        });
        if (storage === null || storage === undefined) {
          await account.callFunction({
            contractId: tokenContract,
            methodName: "storage_deposit",
            args: { account_id: to, registration_only: true },
            deposit: STORAGE_REGISTRATION,
            gas: FT_GAS,
          });
        }
      } catch (e) {
        // A refusal from the signer (it needs the passkey, a limit) must reach the user, not be hidden behind the transfer failing later.
        if (refusal(e)) throw e;
        // tokens without NEP-145 reject this call; the ft_transfer below decides
      }
      try {
        const outcome = await account.callFunctionRaw({
          contractId: tokenContract,
          methodName: "ft_transfer",
          args: { receiver_id: to, amount: amount.toString() },
          deposit: 1n,
          gas: FT_GAS,
        });
        return { txHash: outcome.transaction.hash as string };
      } catch (e) {
        if (refusal(e)) throw e;
        if (process.env["MOOPAY_DEBUG"]) console.error("[moopay] ft_transfer failed:", e instanceof Error ? `${e.name}: ${e.message}` : e);
        if (e instanceof Error && /time(d)? ?out/i.test(e.message))
          throw new MoopayError("UPSTREAM_TIMEOUT", "The NEAR network was slow to answer, so I can't tell yet whether this went through. Check your activity before sending again.");
        if (busy(e)) throw new MoopayError("UPSTREAM_TIMEOUT", BUSY);
        throw new MoopayError("DEPOSIT_FAILED", "The payment to the swap service didn't go through. Nothing was taken. Try again.");
      }
    },
  };
  for (const name of ["createAccount", "sendNear", "addFullAccessKey", "deleteKey", "call", "wrapNear", "transferFromNote"] as const) {
    const write = ops[name] as (p: never) => Promise<unknown>;
    (ops as unknown as Record<string, unknown>)[name] = async (p: never) => { seen.clear(); try { return await write.call(ops, p); } finally { seen.clear(); } };
  }
  return ops;
}
