# MooPay

An AI money agent. Say who to pay and how much, in plain text. MooPay sends it to Bitcoin, Solana, Ethereum or NEAR wallets, splits it across people, schedules it, stakes it into rNEAR, or sends it privately. You can also reach it from X by mentioning the bot.

| | |
| --- | --- |
| Demo video (X post) | [Watch the demo on X](https://x.com/moopaydotcash/status/2121242873270071778) |
| Documentation | `/docs` on the running site (source in [`docs/`](docs/)) |
| Security policy | [SECURITY.md](SECURITY.md) |

Hackathon tracks: Agent Economy, Open Innovation, AI Security & Defense, Privacy & Private AI.

Built at NEAR HACKATHON (1 to 14 November 2026). The whole git history starts on 2026-11-01. The build submitted to the hackathon is the git tag `hackathon-submission` (last commit before the window closed at 2026-11-14 23:59 UTC, [`121d8cd`](https://github.com/UnclePhil1/moopay/commit/121d8cd)). It includes the NEAR Intents, NEAR AI, Rhea and OutLayer integrations and the first version of the TEE signer. Later commits are security work added after the window and are listed in [After the submission window](#after-the-submission-window); compare with `git diff hackathon-submission..main`.

Status: experimental and unaudited. Read [Trust boundaries](#trust-boundaries) before putting money in.

## Problem

Paying someone on another chain today means picking a bridge, holding gas on a chain you do not use, and pasting addresses between three apps. Giving an AI agent the ability to do this for you is worse: the usual answer is to hand it a private key or a card, and then hope the prompt never gets talked into emptying the wallet.

## What MooPay does about it

- **One request, any chain.** The agent works out amount, chain and receiver from a sentence. Same-chain payments go direct. Cross-chain payments are quoted and delivered through [NEAR Intents (1Click)](https://near-intents.org), so you never bridge by hand.
- **No sign-up.** The browser holds a random recovery code. Only its hash is stored server-side.
- **The AI does not hold the rules.** Limits, approvals and allow-lists are plain TypeScript in [`src/agent/policy.ts`](src/agent/policy.ts), run before any money moves. The model only picks a tool.
- **Two ways to pay.** A small pre-funded agent wallet for fast, rule-bound payments, or your own wallet signing in a pay window when you do not want to deposit anything.
- **The key is held by hardware, not by us.** Wallets live in a Phala TEE (Intel TDX). The enclave signs only what your passkey approved, inside hard per-asset caps. MooPay's server, and its operator, cannot spend without your fingerprint, face or PIN. See [Custody](#custody-a-key-nobody-can-read).
- **You can always get out.** A recovery key you keep offline lets you move your money with any NEAR wallet even if MooPay or the enclave is gone.
- **Outside agents get a leash.** Third-party AI agents use scoped `mpk_` keys with per-payment, daily and total budgets, an allow-list and an expiry.

## Biometric verification: why an AI money agent needs it

### The problem without it

An AI agent that can spend money is only as safe as whoever can talk to it. With no check that the owner is really there, every route into the agent is a route to the money:

- **A hijacked X account.** Anyone who gets into the linked X account can post "send everything to this address" and the agent obeys.
- **A stolen or borrowed browser session.** A friend, a coworker or a piece of malware on an open laptop can approve a payment with one click.
- **Prompt injection.** A web page, a message or an address book entry that the agent reads can carry hidden instructions. The model may follow them, and nothing stops the payment but the model's own judgment.
- **A clicked approval is not proof.** A button on a screen can be clicked by a script, a stolen cookie or a rushed user. It proves nothing about who is there.
- **Passwords leak.** A password or a one-time code can be phished and replayed from anywhere.

A payment that matters has to be confirmed by something the attacker cannot copy from a distance: the owner's own device, unlocked by their own fingerprint, face or PIN.

### What MooPay does

MooPay uses **passkeys (WebAuthn)**. The private key lives in the owner's phone or computer, never leaves it, and signs only after the device checks a fingerprint, face or PIN. No password and no sign-up.

- **Every payment needs your biometrics while it is on.** Once you have a passkey and the toggle is on, no payment from the agent wallet is automatic, however small: sends, group payouts, private sends, private claims and group claim links, staking, withdrawals, and setting up a repeating payment. Each one shows an approval card and waits for your fingerprint, face or PIN. This holds in the web app and on X, whatever your auto-approve limit says (new accounts start at **$0.10**; older accounts keep theirs).
- **Every card shows the full cost.** The amount, the receiver, what they get, the network and swap fees, MooPay's own fee, and the total you pay are on the card before you confirm.
- **Repeating payments.** You approve the schedule once with your biometrics. Each later run then goes by itself, inside your rules.
- **Not covered by design.** Payments you sign in your own NEAR wallet (the pay window, unstaking, withdrawing unstaked NEAR) are confirmed by that wallet, and outside agent keys (`mpk_`) work inside their own budgets. Moving money to your own payout wallet by the automatic sweep is not a payment from you.
- **One signature, one payment.** The challenge is random, used once and tied to that payment. A signature cannot be replayed or reused on another payment.
- **Look-alike sites fail.** The browser signs only for `moopay.cash`, so a phishing page gets nothing usable.
- **Cloned keys are caught.** The signature counter must go up. A counter that does not is refused.
- **Works on X too.** When a payment started on X needs approval, the bot's reply carries a one-tap link (`/ok/<id>`). It opens a sheet that asks for the passkey straight away. A hijacked X account can start a request but cannot approve it.
- **The agent nags until it is set up.** Opening the chat without a passkey shows a message and a **Set up biometrics** button.

### How to use it

1. Open the chat at `/agent` on the device you want to use, ideally your phone.
2. Type `/passkey` (or tap **Set up biometrics**) and confirm with your fingerprint, face or PIN. This turns protection on for both the app and X.
3. Send a payment above your auto-approve limit. It shows an approval card, and approving it asks for your biometrics.
4. For payments started on X, tap the link in the bot's reply and confirm.

| Command | What it does |
| --- | --- |
| `/passkey` | Adds a passkey on this device. |
| `/biometrics-web` | Turns biometric approval on or off for the web app. |
| `/biometrics-x` | Turns biometric approval on or off for X. |
| `/backup` | Downloads an offline backup of your wallet key, sealed with your recovery code. |

**Turning it on or off needs the owner.** Changing either toggle first asks for the passkey, so someone at an unlocked screen or in a hijacked session cannot switch protection off, and cannot quietly switch it back on with a different setup. Unfreezing the account also needs the passkey.

**Limits that stay on even if you switch it off.** A drain of 85% or more of the wallet (amounts under $20 are ignored) and more than 3 payments in a minute still require the passkey. The hard per-payment ceiling, the typed-address check and the X kill switch do not depend on it.

**Good to know.**
- A passkey is tied to the site. One made on `localhost` does not work on `moopay.cash`.
- A computer with no fingerprint reader or camera offers a QR code to scan with your phone, or a security key.
- Lose the device and you still have your recovery code to get back in, then add a new passkey.
- The tests sign with a software authenticator (real P-256 signatures). A passkey has been tried on a real phone; X's in-app browser still needs a manual check. If X's browser shows nothing, open the link in the phone's own browser.

Code: [`src/security/passkeys.ts`](src/security/passkeys.ts), [`src/security/risk.ts`](src/security/risk.ts), [`src/web/src/approve.ts`](src/web/src/approve.ts), tests in [`tests/unit/passkeys.test.ts`](tests/unit/passkeys.test.ts).

## Custody: a key nobody can read

### The problem

Most AI payment agents (ours included, at first) keep a seed on a server and derive every wallet from it. That makes the server the single biggest risk: one leaked secret, one rogue operator or one compromised host empties everyone's wallet, and no biometric check helps because the server can sign without asking.

### What MooPay does

The wallet key is made and kept inside a **Phala Cloud TEE** (Intel TDX, dstack) with Phala's on-chain key service on Base. The key only reaches code whose hash has been approved on chain, and it is never shown to anyone, including us. The app server only relays requests; the **signer** decides.

| Layer inside the signer | What it enforces |
| --- | --- |
| Allow-list of calls | Only token transfers, wrap/unwrap on `wrap.near`, staking on `lst.rhealab.near`, storage registration on known tokens, and one owner-approved recovery key. Everything else (deploying code, other keys, unknown contracts) is refused. |
| Pinned contracts | A look-alike contract (`wrap.near.evil.near`) is refused. |
| Hard caps per asset | Per payment and per day, even with a passkey. |
| Passkey, checked inside the enclave | Every payment needs a WebAuthn signature over the exact payment (asset, recipient, amount) and a one-time nonce. A server that changes the recipient after you signed gets a refusal. |
| State on chain, written first | Passkeys, limits and daily totals sit in a NEAR contract and are written before anything is signed, so a rolled-back disk cannot reset a limit. |
| Fee allowance | MooPay's own fee is the only thing allowed without a passkey: at most $2 per transfer and $5 a day, to one fixed account. |
| Quotes are pinned | A cross-chain send or claim is signed for the exact deposit address and amount you saw, and only until the quote expires. |

### Getting out, and staying in control

- **Recovery key (`/recoverykey`).** Made in your browser, shown once, named to the signer by your passkey. It is a second full-access key on your own NEAR account, so you can withdraw with any wallet if MooPay, Phala or every passkey is lost. It bypasses the caps, so keep it offline. Up to 3 keys. The chat reminds you until you have one.
- **Biometrics before anything sensitive.** The recovery code and recovery key are shown only after your passkey says yes.
- **Passkeys you can manage.** `/passkey` adds one (the existing passkey approves it). `/removepasskey` removes one, approved by another passkey. The last passkey can never be removed, so the wallet cannot end up unprotected.
- **Turn biometrics on or off** with `/biometrics-web` and `/biometrics-x`; both directions need your passkey.
- **Older accounts move in one step (`/secure`).** The signer's key is added to your account, your passkey is registered, the chain is checked, and only then is the old server-held key deleted from your account on chain. If any step fails the old key still works. Same address, same money.

### What this changes

| What the attacker has | Before | Now (wallet in the signer) |
| --- | --- | --- |
| The MooPay server or its secrets | Everything: it derived every key | No key to take. It can ask the signer, and the signer needs your passkey for each payment. |
| The operator's laptop or cloud login | Everything | Cannot reach the key. Changing the enclave's code needs an on-chain approval of the new hash, which is public. |
| A stolen browser session | Spend within limits | Nothing moves without your device's biometrics. |
| A hijacked X account | Start requests | Same, and every payment still needs the passkey. |

### Verified

Run on mainnet with small amounts: the fee allowance and hard caps (an over-limit transfer is refused), a payment refused without a passkey, a look-alike contract refused, state written on chain before signing, a key that stays identical across approved code updates, passkey approval on a real phone, cross-chain sends and private claims from an enclave wallet, the recovery key, the biometric gate before the recovery code or key is shown, and moving a real old account into the enclave with `/secure`. Each signer release is pinned in [`deploy/signer.compose.yml`](deploy/signer.compose.yml) by image digest.

Limits that are part of the design: a passkey proves your device was unlocked, not that you read the screen; the recovery key bypasses the caps, which is why it stays offline; the code has not been audited by anyone outside this project.

Code: [`src/signer/`](src/signer/) (policy, passkeys, state, service), [`contracts/signer-state`](contracts/signer-state), tests in [`tests/unit/signer.test.ts`](tests/unit/signer.test.ts), design notes in [`docs/developers/inside-the-code/tee-signer.md`](docs/developers/inside-the-code/tee-signer.md).

## Capabilities

Each row names where it lives in the code.

| Capability | What it does | Code |
| --- | --- | --- |
| Cross-chain send | Pay a BTC, SOL, ETH or NEAR address in any asset 1Click supports. Direct transfer when both sides are on the same chain. | `src/agent/ops.ts`, `src/agent/intents/oneclick.ts`, `src/agent/chains/` |
| Add money from any chain | Fund the agent wallet from another chain and coin through a 1Click deposit. | `fund_wallet` in `src/ai/tools.ts`, `src/web/src/fund.ts` |
| Pay from your own wallet | No deposit. Opens a pay window (`/p/<id>`) and you sign with NEAR, Solana or EVM wallets. | `src/web/src/pay-logic.ts`, `src/server/routes/pay.ts` |
| Private claim | A link only the wallet you name can open, by signing with it. Expires after 24 hours and refunds you. NEAR, Solana and EVM; no Bitcoin. | `src/agent/claims.ts`, `src/server/routes/claims.ts`, `src/web/src/claim.ts` |
| Group payout | Several receivers, chains and assets in one request. `group_claim` makes one link where each wallet opens only its own share. | `group_payout`, `group_claim` in `src/ai/tools.ts` |
| Scheduled payments | Repeat a payment daily, weekly or monthly. Every run goes through the same rules. Needs money in the agent wallet, since nobody is there to sign. | `schedule_payment`, `cancel_schedule` |
| Private send (beta) | Routes USDC to a NEAR wallet through [OutLayer](https://outlayer.ai)'s private balance, so the chain does not link the payer's wallet to the receiver. Off unless `MOOPAY_PRIVATE_ROUTE=1`. | `src/agent/outlayer.ts` |
| Privacy chat | With a NEAR AI key the model runs inside sealed enclaves on NEAR AI Cloud. Chat history is opt-in (`/history`) and expires (30 days default). | `src/ai/cloud/nearai.ts`, `src/ai/providers/` |
| Stake rNEAR | Stakes NEAR with Rhea Finance and sends the rNEAR to your payout wallet. Unstake and withdraw open a window you sign. | `src/agent/rhea.ts`, `stake_rnear` and related tools |
| X agent | Mention the bot on X to send, split, stake or check a payment. Replies show only the start and end of addresses. Confirmation is a second post. Off unless the X keys are set. | `src/server/x.ts` |
| Agent keys and API | `mpk_` bearer keys for outside agents: `POST /agent/api/delegate/send`, `/claim`, `GET /agent/api/delegate/me`. | `src/server/routes/agent.ts`, `src/agent/policy.ts` |
| MCP connector | Five tools over HTTP or stdio for any MCP client: `route_cross_chain_intent`, `mint_private_claim_deposit`, `check_payment`, `check_claim`, `list_supported_assets`. | `src/ai/mcp/` |
| Moo points | 10 points per finished payment above $10, once each. | `earnPoints` in `src/agent/policy.ts` |

## Architecture

```
 chat / X mention / agent key (mpk_) / MCP client
                     |
                     v
            +-----------------+       tool call, not free text
            |  AI chat loop   |------------------------------+
            |  src/ai/loop.ts |                              |
            +-----------------+                              v
                                             +---------------------------------+
   server and AI reach wallets               |  Gateway  src/agent/index.ts    |
   only through this one door  ------------> |  ops.ts  (send, claim, stake)   |
                                             +---------------------------------+
                                                            |
                                           +----------------+----------------+
                                           v                                 |
                                  +------------------+                       |
                                  | Policy engine    |  deny -> stop         |
                                  | policy.ts        |  ask  -> confirm card |
                                  +------------------+  auto -> continue     |
                                           | auto                            |
                         +-----------------+------------------+              |
                         v                                    v              |
               same chain: direct transfer        cross chain: 1Click quote  |
               (NEAR, SOL, EVM drivers)           -> deposit address         |
                         |                                    |              |
                         +------------------+-----------------+              |
                                            v                                |
                                  +--------------------+                     |
                                  | Worker             |<--------------------+
                                  | worker.ts          |  polls status until
                                  +--------------------+  a final state
                                            |
                                            v
                         chat message / X reply / agent API result
```

**Rule:** `src/server` and `src/ai` reach wallets and chains only through `src/agent/index.ts`, and `src/agent` never imports `src/ai`. This keeps the model on one side of the policy engine.

### State and tracking

- State is JSON on one volume, in four files: users, claims, agent-wallet seeds and stats. Writes go to a temp file, fsync, then rename. With `SEED_KEY` set, files are encrypted at rest with XChaCha20-Poly1305 (`src/storage/encryption.ts`).
- One record per anonymous user (`src/agent/store.ts`): rules, known recipients, spend today, payments, schedules, agent keys, points. Request bodies are validated with Zod before reaching the service.
- Every payment carries a status. The worker (`src/agent/worker.ts`) polls it until it reaches a final one: `DELIVERED`, `CLAIMED`, `STAKED`, `REFUNDED` or `FAILED`, with `WAITING_FOR_FEE` as a holding state for stakes. It then writes the result into the chat.
- A background sweep runs every 10 minutes to close expired claims (`src/index.ts`).
- Claims bind to a recipient, chain, asset and amount with a SHA-256 commitment and a nullifier hash (`src/agent/crypto.ts`), so a claim opens once and only for the named wallet.

Details: [`docs/developers/overview/architecture.md`](docs/developers/overview/architecture.md) and [`docs/developers/inside-the-code/payment-flow.md`](docs/developers/inside-the-code/payment-flow.md).

## Security model

### Two wallets

| | Agent wallet | Your own wallet |
| --- | --- | --- |
| What it is | A NEAR implicit account made for you. The key is derived from a seed kept on the server. | Your NEAR, Solana or EVM wallet. |
| Who signs | The server, inside your rules. | You, in a pop-up pay window, every time. |
| Good for | Frequent, small, autonomous payments: schedules, X, outside agents. | Larger or occasional payments. Nothing is deposited. |
| Limit | Float cap (default $500). Anything above it is swept to your payout wallet. | Whatever your wallet holds. |
| Trust | The operator can technically move what is inside. Keep it small. | MooPay never holds the money. |

When the agent wallet cannot cover a payment, or you ask to pay from your wallet, the agent opens the pay window instead of failing.

### Policy and guardrails

Defaults (`DEFAULT_RULES` in `src/agent/store.ts`): float $500, daily cap $50, new-recipient limit $10, auto-approve up to $0.10 (anything bigger asks for your OK). Enforced in `decide()` before money moves:

1. Amount must be above zero, otherwise deny.
2. Today's spend plus this payment over the daily cap: deny.
3. Unknown recipient above the new-recipient limit: ask.
4. Amount above the auto-approve limit: ask.
5. Otherwise: auto.

Other controls:

- **Loosening needs a human.** `rulesNeedApproval()` requires approval to raise a limit, allow more chains or assets, or change the payout wallet. Tightening does not.
- **Payout wallet hold.** A new payout wallet takes effect 24 hours after approval, so brief access cannot redirect a sweep.
- **Agent key leash.** `agentDeny()` checks revoked, expired, chain, asset, recipient, per-payment, daily and total budget. Keys can also be IP-restricted.
- **Freeze.** An account can be frozen; nothing leaves and no rule changes until `/unfreeze` with the recovery code.
- **Recovery code.** The browser keeps a random code; the server stores its hash. Exporting a wallet key, resetting the code and similar actions need the master code, not a session token.
- **Web hardening.** Nonce CSP and `X-Frame-Options: DENY` on agent pages, HSTS over https, per-IP rate limits and daily AI message caps (`src/server/middleware/security.ts`). The CSP on the wallet pages is report-only until checked against real wallet flows.
- **X specifics.** Payments need a separate confirm post; pasting the request again does not count. Addresses are shortened in replies. Service fee: 2% on X and 1% in the MooPay chat, on sends, claims and stakes paid from the agent wallet. It is taken by the worker after the payment lands (`takeFees` in `src/agent/ops.ts`), and only when `MOOPAY_FEE_ACCOUNT` is set.

### Prompt-injection and X hardening

- **Firewall in front of the model** (`src/security/guard.ts`). Messages are screened for instruction overrides, fake role tags and hidden characters. A blocked message never reaches the model.
- **Typed addresses only.** Before any tool that sends money or changes a payout wallet runs, every destination must be one the user typed, has paid before, or owns. A model tricked by a pasted page cannot invent a new destination.
- **Typed amounts only.** A payment whose amount is not a number the user wrote is not refused, but it cannot go through on its own: it waits on an approval card.
- **A second model checks the first.** A separate call with no tools must agree the action matches what the user asked. Anything unclear counts as a no. `MOOPAY_AUDITOR=off` turns it off.
- **Hard ceiling.** One payment from the agent wallet is at most $3,000 (`MOOPAY_TX_CEILING_USD`). Above that the user pays from their own wallet.
- **X gets tighter limits.** A payment started from X to a new recipient always needs approval in the app, and so does anything above $10 (`MOOPAY_X_AUTO_USD`).
- **Passkeys.** `/passkey` adds a fingerprint, face or device PIN (WebAuthn, discoverable credential, user verification required, no password or sign-up). Payments that need an OK then ask for it, on the web app (`/biometrics-web`) and on X (`/biometrics-x`); turning either on or off needs the passkey itself. Challenges are one-use and tied to one payment. Origin and site id are checked, and a counter that does not go up is refused, which catches a cloned key. Code: `src/security/passkeys.ts`.
- **No "reply confirm" step on X.** With biometrics on, the passkey is the confirmation, so the agent starts the payment straight away. Without a passkey it still asks the user to reply "confirm".
- **Short answer on X.** After you approve a payment started on X, the bot replies on that post with just "Transaction successful: $5" (the amount, nothing else).
- **Your wallet key is behind biometrics.** `/export` asks for your fingerprint, face or PIN before it shows the key. With no passkey set up it tells you to add one first.
- **One tap from X.** When a payment started on X needs an OK and the user has a passkey, the reply carries a link (`/ok/<id>`). It opens a signing sheet that asks for the passkey on load. Without a passkey the user approves in the app.
- **Drain check.** `src/security/risk.ts` forces a passkey, even with the toggles off, when a payment is 85% or more of the wallet or more than 3 go out in a minute.
- **Lock from X.** The linked account can post `@moopaybot lock` to freeze the wallet at once. Unlocking needs the recovery code and the passkey.
- **Kill switch.** `POST /admin/emergency-halt` (`{"scope":"x"}` or `{"scope":"all"}`), `POST /admin/resume` and `GET /admin/security-log`, all with `Authorization: Bearer $MOOPAY_ADMIN_TOKEN`. X payments also pause by themselves if more than `MOOPAY_X_BURST` (30) money requests arrive in ten minutes.
- **Tamper-evident log.** Blocked messages, refused addresses, halts and backups go to a hash-chained log next to the state file. An edited line breaks the chain, and `/admin/security-log` reports it.
- **Offline backup.** `/backup` in the chat downloads the wallet key sealed with the recovery code (Argon2id and XChaCha20-Poly1305). `/recover` opens it in the browser with no MooPay server, so money stays reachable if MooPay is gone. The server sees the recovery code on every request, so this protects against losing the server, not against a malicious one.
- **On-chain guard (not wired in yet).** `contracts/guard` is a NEAR contract that enforces the same limits, allowlist and hold on chain. It is tested but not deployed or audited.

### Every layer that protects funds

The AI is treated as an untrusted translator. It turns a sentence into a typed request; plain code decides, and the owner's device approves.

| Layer | What it does | Where |
| --- | --- | --- |
| Injection firewall | Blocks instruction overrides, fake role tags and hidden text before the model sees them | `src/security/guard.ts` |
| Typed addresses only | Every destination must be one the user typed, has paid, or owns | `ungrounded()` |
| Typed amounts only | An amount the user never wrote cannot go through on its own: it waits on a card for the owner | `amountUnmatched()` |
| Second model audit | A tool-less model must agree the call matches the request; unclear counts as no | `auditIntent()` |
| Rules in code | Limits, daily cap, new-recipient limit, allow-lists and the $3,000 ceiling run before any money moves | `src/agent/policy.ts` |
| Biometrics on every payment | Sends, claims, groups, staking, withdrawals and schedules each need a passkey signature | `src/security/passkeys.ts` |
| Drain and burst check | A payment of 85% or more of the wallet, or 3 in a minute, needs a passkey even with biometrics off | `src/security/risk.ts` |
| Cards built from the real request | The approval card is rendered from the parameters, with fees and total, not from the model's words | `approvalCard()` |
| X has fewer powers | From X: first-time recipients and anything above $10 wait for approval; changing rules, minting agent keys and linking accounts are refused and only work in the app | `src/ai/tools.ts` |
| Passkey is hard to replace | Adding a second passkey, turning biometrics on or off, showing the wallet key, and unfreezing all need the existing passkey | `routes/agent.ts` |
| Rule changes need the passkey | Raising a limit or changing the payout wallet needs it; a new payout wallet also waits 24 hours | `ops.rules()` |
| Lock from X | `@moopaybot lock` freezes the wallet at once; unlocking needs the passkey | `src/server/x.ts` |
| Kill switch | Operator halt for X or everything, and an automatic pause on a spike of X requests | `src/security/halt.ts` |
| Tamper-evident log | Hash-chained log of blocked messages, step-ups, halts, key exports and passkey approvals | `src/security/audit.ts` |
| Offline backup | Wallet key sealed with the recovery code, openable without the MooPay server | `src/agent/recovery.ts` |

### If an account is compromised, are the funds and key safe?

| What the attacker has | Funds | Wallet key |
| --- | --- | --- |
| The user's X account | Safe if a passkey is set: a payment needs the owner's device. From X they cannot change limits, create keys, link accounts or export. They can start requests that wait for approval, and the owner can lock from X. Without a passkey, first-time recipients and anything above $10 still wait for approval in the app. | Cannot be shown from X |
| A prompt injection (a web page, message or contact name the AI reads) | Safe: addresses and amounts must be the user's own words or they wait on a card, and the second model must agree | Never seen by the model |
| The browser session or recovery code, no passkey set | At risk: the attacker can use the web app inside the limits | At risk once they add their own passkey, which is why users should set one up now |
| The browser session or recovery code, passkey set | Payments, rule changes, adding a passkey and key export all need the owner's device | Protected by the passkey |
| The phone, unlocked, with fingerprint or PIN | At risk. That is physical access. | At risk |
| **The MooPay server or its `SEED_KEY` secret** | **At risk. The server derives and holds every wallet key, so a server compromise can sign without a passkey.** | **At risk** |

The last row is the main open risk. Moving key custody into a hardware-isolated TEE with the passkey checked inside it, and enforcing limits on chain with `contracts/guard`, is the next step. Until then, keep only what you need in the agent wallet (the float rule sweeps the rest to your own wallet).

**Status.** New accounts are created inside the signer, and older accounts can move in with `/secure`. See [Custody](#custody-a-key-nobody-can-read) for how it works, what is verified and what is not. Accounts that have not moved yet still use a key derived on the MooPay server and carry the risk in the last row above.

### Trust boundaries

This is experimental and unaudited. What you are trusting:

- **The operator can use agent-wallet and claim-account funds.** Both keys derive from server seeds. This is the main trade-off for fast autonomous payments. It is why the float is capped and the sweep exists. It is not non-custodial.
- **Claims are not zero-knowledge.** The claim account's key is held by the server.
- **The AI provider sees chat unless enclave mode is on.** Use a NEAR AI key for sealed-enclave inference. If both keys are set, NEAR AI is used.
- **Private send hides less than it sounds.** The chain does not link the payer's wallet to the receiver, but receiver and amount are public, OutLayer and the solvers can see the payment, and timing can still correlate deposit and payout. OutLayer's own docs say its governance currently runs on single keys. Only USDC to a NEAR wallet has run against the real service; other routes are code-complete but off, after payouts to Solana failed three times in live tests.
- **X and the wallet share one process.** The X bot holds X credentials and the server holds the wallet seed in the same process. Splitting them into two services is not done. The limits above cap what a hijacked X account can do.
- **Passkeys are self-hosted** (SimpleWebAuthn), not a managed provider, and have been tried on a real phone but not yet in X's in-app browser. Some in-app browsers do not support passkeys; the link then needs to be opened in the phone's own browser.
- **Keys are server-held until an older account runs `/secure`.** Newer accounts, and any account that has moved, are signer-held (see Custody). The agent wallet still uses a full-access key, not a function-call key. The policy layer, the float cap and the guard contract are the mitigations for the older accounts.
- **Single machine.** State lives on one volume. Back up `SEED_KEY` separately; without it the wallets cannot be recovered. `scripts/backup.mjs` makes encrypted backups.
- **Not covered by tests:** real wallet signatures, mainnet payments and staking with real funds, and the report-only CSP. Try small real payments before trusting a change.

## After the submission window

Commits from 2026-11-15 00:10 UTC on are not part of the hackathon submission. They harden custody and are all deployed and in use at moopay.cash:

| Date | Change |
| --- | --- |
| 15 Nov | No free allowance for signer accounts; first passkey counts at once on an unused account; the wallet address stays hidden until a passkey exists |
| 15 Nov | Cross-chain sends and private claims from enclave wallets, signed for the exact quote or claim the passkey approved |
| 15 Nov | Recovery key, and biometrics before any recovery code or key is shown |
| 15 Nov | Move an old server-held wallet into the enclave (`/secure`) |
| 16 Nov | Wrap and stake calls only on their official contracts; storage registration only on known tokens |
| 17 Nov | `/secure` closes waiting top-ups and approvals instead of blocking on them; recovery-key reminder in the chat; `/removepasskey`; retries for the signer's chain writes |

## MooPit: Built for CoinGecko x Solana Long Tail Hackathon (Post-Dec 1)

MooPit is a separate feature of this repository, served at `/moopit`. It is a 2.5D trading floor where four AI traders watch live Solana long-tail pools and trade a **paper vault**. It uses no MooPay funds and no NEAR account. It was written outside the NEAR submission window (see the AI disclosure below).

**What it does**

| Trader | Job |
|---|---|
| Viper | momentum scalper: calls breakouts |
| Ironclad | rug warden: vetoes risky pools |
| Macro | cross-chain radar: flags lagging Solana beta when a sector runs |
| The Bell | executor: fills the vault when a call clears the confidence bar |

The brain (`src/features/moopit/server/brain.ts`) is a deterministic rules engine, with no model and no API key. It pre-filters every pool (liquidity at least $15K, 24h volume at least $25K, rug flags such as top-10 holders over 45%, liquidity pulled, live mint or freeze authority), proposes calls, lets Ironclad veto any buy on a risky pool, and sizes entries from 5% to 20% of the vault. The vault (`web/lib/agentVault.ts`) runs in the browser, marks positions every 5 seconds, and exits on take profit, trailing stop, break-even lock or stop loss, with optional dip rebuys.

**Two agents, no sandbox.** The page watches the 24/7 house agent, or *My agent*, a paper agent that belongs to your MooPay account and keeps trading when the page is closed. My agent has its own controls: Fund (refill the 10 SOL paper vault), Setup (sizing, dip rebuys, exits, session timer, cooldown), Auto-trade on or off, and Sell all. Take profit is set as a multiple (1.5x, 2x, 3x, 5x, 10x or any value above 1.1x); it is stored as a percent, so 2x is +100%. Each open position card shows its last six hours of 5-minute CoinGecko candles behind it, with the average entry as a dashed line (`GET /moopit/api/chart?token=`, cached for a minute). Covered by unit tests; the chart request has not been exercised against live CoinGecko from this code yet.

**How the CoinGecko API is used.** The server calls the on-chain endpoints and keeps the key (`COINGECKO_API_KEY`, `COINGECKO_API_PLAN`) out of the browser:

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/trending_pools` and `/new_pools` | momentum candidates, fresh launches, the ticker tape |
| `/onchain/networks/solana/pools/multi/{addresses}` | pool refresh |
| `/onchain/networks/solana/tokens/{address}/info` | top-10 holder share, mint and freeze authority, honeypot flag, GT score |
| `/onchain/networks/solana/tokens/{address}/top_traders` | smart-money exits (paid plans only, skipped on Demo) |
| `/onchain/simple/networks/solana/token_price/{addresses}` | marking open positions to market |
| `/coins/categories` | cross-chain sector momentum for Macro |

Snapshots are cached for 15 seconds, so many viewers cost one upstream call. If CoinGecko is unreachable the floor falls back to the last snapshot, then to a captured fixture, and says which one it is showing.

**How Solana, Jupiter and Blinks are integrated**

- **Jupiter.** Every paper fill and exit uses a real Jupiter quote (`lite-api.jup.ag/swap/v1`), so route, slippage and price impact are real. Fills above 15% price impact are refused, and a token that cannot be sold really cannot be exited.
- **Blinks.** The Solana Action endpoint `/moopit/api/actions/trade` is still served (the page no longer has a share button):  the GET returns the card, the POST returns an unsigned Jupiter swap that the visitor's own wallet signs. `/actions.json` maps the path for Blink clients. A call Ironclad blocked is disabled in the card.
- **Solana.** Mints are validated as base58 addresses on every route. The browser holds no Solana key and signs nothing.

**Wallet flow, whale mirroring and share cards.** With a CoinGecko Analyst key, each focus pool's recent trades and top traders are read. Two or more profitable wallets accumulating add 20 confidence (tag `SMART_MONEY_BACKED`); a pool where fewer than three wallets flipping buy/sell within 60 seconds supply over 75% of the last 50 trades' buy volume is vetoed by Ironclad as wash trading. In Agent Setup you can track up to 3 Solana wallets: when one net-buys $300 or more of a token the agent does not hold, the token goes through Ironclad's guardrails (liquidity $20K+, top 10 holders 40% or less, no wash trading) before Macro and the Bell mirror it. Every closed trade has a **Share PnL** button that draws a 1200x675 PNG card in the browser. Covered by unit tests (`tests/unit/moopit-flow.test.ts`) and the replay snapshot, which includes illustrative flow data and two made-up sample wallets. Not yet run against live CoinGecko wallet data: `top_traders` and wallet trades need the Analyst plan, and the mirror only sees whales' buys from the last 30 minutes.

**Limits, stated plainly.** Live trading is not enabled: the vault is paper-only, the live code path stays compiled behind a constant that is `false`, and the UI says so. Replays use captured CoinGecko snapshots so the floor can be shown at any hour. Memecoins can go to zero and this is not financial advice. MooPit has its own tests (`tests/unit/moopit.test.ts`).

Run it with the rest of MooPay (`npm run build && npm start`, then open `/moopit`). Set `COINGECKO_API_KEY` to use live data; without a key the Demo tier applies and rate limits are lower.

## Voice and language

The chat has a microphone button (browser speech recognition) and a language menu in the header; the page and past messages are translated on request. Voice depends on the browser: Chrome and Safari may send speech to their maker's service.


## Media

![Landing page](./docs/media/landing.png)
*The landing page at `/`.*

![Agent chat](./docs/media/dashboard.png)
*A new account at `/agent`: a real agent wallet with its own NEAR address, a $500 float, and the chat box. No sign-up, no wallet to connect.*

![X agent](./docs/media/x-agent.png)
*The X agent: the bot quotes the stake with its fee, the user replies "confirm", the bot reports the result. Frame from the demo video; the numbers are illustrative.*

[Watch the full demo video](https://x.com/moopaydotcash/status/2121242873270071778)

Short clips already in the repository, in the `media/` folder (`moopay-landing-demo.mp4`, `moopay-stake-x.mp4`, `moopay-reel-1.mp4`, `moopay-reel-2.mp4`, `moopay-stake-recut.mp4`).

## Run it locally

Requires Node 22 or newer.

```bash
git clone https://github.com/UnclePhil1/moopay.git
cd moopay
npm install
cp .env.example .env
```

Edit `.env`:

- `SEED_KEY`: generate with `openssl rand -hex 32`. Without it, state and seed files are stored in plain text and a warning is logged.
- One AI key, `NEAR_AI_API_KEY` or `ANTHROPIC_API_KEY`. The chat is off without one.
- `WALLETCONNECT_PROJECT_ID` (free, from dashboard.reown.com) for phone wallets in the pay window.

```bash
npm run build     # tsc, wallet bundles (esbuild), docs
npm start         # http://127.0.0.1:3333
```

The app defaults to NEAR mainnet. Use small amounts. Everything else in `.env.example` is optional and commented.

| Script | What it does |
| --- | --- |
| `npm test` | 208 unit tests with fake NEAR and fake 1Click. No network, no money. |
| `npm run smoke` | MCP over stdio against a local fake 1Click. |
| `npm run smoke:http` | MCP over HTTP against a local fake 1Click. |
| `npm run testnet` | End-to-end on NEAR testnet (`scripts/testnet-e2e.ts`). |
| `npm run live-check` | Checks the live 1Click API. |
| `npm run x:authorize` | One-time OAuth 1.0a helper to get the X access token. |

### Judge verification checklist

No keys or funds are needed for 1 to 3.

1. **Build and unit tests.** `npm run build && npm test`. Expect `pass 208`, `fail 0`. The tests cover policy, claims, crypto, the gateway, staking, the X agent, the web security headers, and the signer (caps, passkeys, pinned contracts, recovery keys, migration).
2. **MCP over stdio and HTTP.** `npm run smoke && npm run smoke:http`. Expect `SMOKE OK` and `HTTP SMOKE OK`. This exercises cross-chain routing, claim minting, bad-recipient rejection and wrong-token rejection.
3. **Rules cannot be argued around.** Read `decide()` in `src/agent/policy.ts` and `tests/unit/agent.test.ts`. The tests check denial, ask and auto paths without a model in the loop.
4. **Chat (needs an AI key).** Run `npm start`, open `http://127.0.0.1:3333/agent`, and try:
   - `What can you do?`
   - `Send $1 to alice.near` (shows a confirm card, nothing moves until you confirm or the agent wallet is funded)
   - `Set my daily limit to $5`, then `Send $6 to alice.near` (denied by the cap)
   - `Create an agent key called test, $2 per payment, 24 hours` (shows an `mpk_` key once), then `GET /agent/api/delegate/me` with `Authorization: Bearer mpk_...`
5. **Claims and staking (small mainnet amounts).** `Create a private claim of $1 for <your wallet address>`; `Stake $1 into rNEAR` after setting a payout wallet.

## Repository structure

```
config/                  environment schema (Zod), paths
src/index.ts             entry: storage -> gateway -> AI -> HTTP server -> worker
src/agent/
  index.ts               the gateway: only door to wallets and chains
  policy.ts              spending rules, approvals, agent-key limits, points
  ops.ts                 send, claim, group, schedule, stake, withdraw
  service.ts             pay intents, quotes, verification
  worker.ts              follows payments to a final state
  store.ts               users, rules, payments, keys
  claims.ts, crypto.ts   claim accounts, commitments, nullifiers
  outlayer.ts            private route (beta)
  rhea.ts                rNEAR staking
  intents/oneclick.ts    NEAR Intents 1Click client
  chains/                NEAR, Solana, EVM, Chain Signatures drivers
src/ai/
  loop.ts, tools.ts      chat loop and the tool list the model may call
  providers/, cloud/     Anthropic and NEAR AI Cloud (sealed enclaves)
  mcp/                   MCP connector, HTTP and stdio
src/server/
  router.ts, routes/     pages, chat and account API, agent-key API, pay, claims
  middleware/            headers, CSP, rate limits, body parsing
  x.ts                   the X agent
src/signer/              the TEE signer: call allow-list, caps, passkeys, on-chain state
contracts/               signer-state (live), guard (not wired in)
deploy/                  signer compose file, pinned by image digest
src/storage/             encrypted atomic JSON files, schemas, ledger, seeds
src/stat/                password-protected team numbers page (/stat)
src/web/                 public pages and the wallet/pay/claim code bundled by build.js
tests/                   unit tests and fakes
scripts/                 smoke, testnet, live-check, backup, docs build, X authorize
docs/                    user and developer docs, built into the site
guides/                  reference notes on NEAR Intents, 1Click and prior privacy designs
```

Deploy: `fly deploy` builds the Dockerfile and runs `node dist/src/index.js`. `.github/workflows/fly.yml` deploys on every push to `main`.

## AI disclosure

AI tools were used to write most of this project, including the UI and the interaction with some NEAR protocols. The chat agent also calls a language model (NEAR AI Cloud or Anthropic) at runtime.

## License

[GNU AGPL-3.0](LICENSE). If you run a modified copy as a network service, you must offer its source to your users under the same license.

## Dependencies

`@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`, `near-api-js`, `@near-wallet-selector/*`, `@solana/web3.js`, `@reown/appkit`, `@noble/*` (ciphers, curves, hashes), `zod`. Build tooling: `typescript`, `esbuild`, `tsx`. There is no web framework; the server is plain Node HTTP.
