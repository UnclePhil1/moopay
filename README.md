# moopay

**The AI payments agent with a safety layer built in.** Tell it who to pay and how much, in plain text. moopay sends it across chains, splits it between people, schedules it, stakes it, or hands it over as a private claim, while your own device (fingerprint, face or PIN) stays in charge of every payment.

Live at [moopay.cash](https://moopay.cash). Reach the agent in the web chat, from X, through an MCP client, or over an API key. moopay also runs **[moopit](#moopit-autonomous-long-tail-trading-on-solana)**, an autonomous long-tail trading floor for Solana, powered by CoinGecko on-chain data.

| | |
| --- | --- |
| Product | [moopay.cash](https://moopay.cash) |
| moopit | [moopay.cash/moopit](https://moopay.cash/moopit) |
| Demo video | [Watch on X](https://x.com/moopaydotcash/status/2121242873270071778) |
| Documentation | `/docs` on the running site (source in [`docs/`](docs/)) |
| Security policy | [SECURITY.md](SECURITY.md) |

> **Status: early and unaudited.** moopay is live and moving real money at small scale. Nobody outside the project has audited the code. Read [Trust boundaries](#trust-boundaries) before you put anything in.

## moopit: autonomous long-tail trading on Solana

moopit is moopay's trading product, live at [moopay.cash/moopit](https://moopay.cash/moopit). It is a team of four AI traders that scans the long tail of Solana tokens around the clock, argues about each candidate, and trades a **paper vault** at real Jupiter prices. Every decision is grounded in [CoinGecko](https://www.coingecko.com/en/api) on-chain data, and every call in the ledger lists the endpoints and numbers it rests on.

It is built for people who trade new Solana tokens and want an agent that does the screening, sizing and exiting by rule, with the risk on screen: a trader who wants to test a playbook before risking money, a community that wants to watch a strategy run in public, and a builder who wants a reference for a data-driven agent.

| | |
| --- | --- |
| Live | [moopay.cash/moopit](https://moopay.cash/moopit) |
| Code | [`src/features/moopit/`](src/features/moopit/) |
| Money | Paper only. No moopay funds, no NEAR account, no private key. |
| Data | CoinGecko on-chain API (12 endpoints, listed below), server side only |
| Execution | Real Jupiter quotes for every fill and exit |

![moopit trading floor](./docs/media/moopit-floor.png)
*The house agent at `/moopit`. Ironclad raises a rug alert and blocks the buy. The header and ledger carry the CoinGecko attribution.*

### The four agents

| Agent | Role | Reads |
| --- | --- | --- |
| **Viper** | Momentum scalper. Calls early breakouts. | Trending and new pools, 5-minute candles |
| **Macro** | Cross-chain and news radar. Leads a call when a catalyst backs it. | Categories, trending searches, headlines, smart-money wallets |
| **Ironclad** | Rug and risk warden. Vetoes, and sizes every entry. | Token info (holders, authorities), pool trades |
| **The Bell** | Executor. Fills the vault once a call clears the confidence bar. | Jupiter quotes, live prices |

The brain (`src/features/moopit/server/brain.ts`) is a deterministic rules engine. It needs no language model and no model key, so the same inputs give the same call and a call can be replayed and audited.

### Two agents, one custom desk

- **The house agent** trades a public 10 SOL paper vault 24/7 on the server. Anyone can watch it at `/moopit`.
- **My agent** is a paper agent tied to your moopay account. It keeps trading with the page closed. It has Fund (refill the vault), Setup, Auto-trade, Sell all and a Share PnL card for each closed trade.
- **Custom Agent Desk** lets a trader write a playbook in plain words in the moopay chat (`/custom agent`, then `Launch custom desk: ...`). A deterministic parser turns it into rules for the four agents: a market-cap ceiling, a liquidity floor, themes (AI, meme), a top-10 holder limit, scout-probe size, a break-even trigger, or news-only entries. The playbook can only tighten Ironclad's hard floor, never loosen it. It is unlimited and free in paper mode, with a 3-day trial in live mode.

![Custom agent builder in the moopay chat](./docs/media/moopit-desk-builder.png)
*A playbook written in the moopay chat becomes a running desk.*

![A custom desk running on the floor](./docs/media/moopit-custom-desk.png)
*"My agent" with the custom desk active.*

### How the CoinGecko API is used

CoinGecko data drives every decision. The server calls the endpoints and keeps the key (`COINGECKO_API_KEY`, `COINGECKO_API_PLAN`) away from the browser. Snapshots are cached for 15 seconds, so many viewers cost one upstream call.

| # | Endpoint | What it drives |
| --- | --- | --- |
| 1 | `/onchain/pools/megafilter` (Analyst) | Pre-screens Solana pools on liquidity, volume, holder count and trade activity before the floor sees them |
| 2 | `/onchain/networks/solana/trending_pools` | Viper's main feed: early volume and buyer acceleration |
| 3 | `/onchain/networks/solana/new_pools` | Fresh launches entering the scan |
| 4 | `/onchain/networks/solana/pools/multi/{addresses}` | Batch refresh of pool liquidity and data |
| 5 | `/onchain/networks/solana/tokens/{address}/info` | Ironclad's rug check: top-10 holder share, mint and freeze authority, honeypot flag, GT score |
| 6 | `/onchain/networks/solana/pools/{pool}/trades` | Wash-trade detection and whale buys |
| 7 | `/onchain/networks/solana/tokens/{address}/top_traders` (Analyst) | Smart-money detection: profitable wallets that are accumulating |
| 8 | `/onchain/networks/solana/wallets/{address}/trades` (Analyst) | Mirrors the wallets a user tracks |
| 9 | `/onchain/networks/solana/tokens/{address}/ohlcv/minute` | 5-minute candle checks before every buy, position charts, share-card history |
| 10 | `/onchain/simple/networks/solana/token_price/{addresses}` | Marks open positions to market for take-profit, stop-loss and DCA checks |
| 11 | `/coins/categories` | Cross-chain sector momentum for Macro |
| 12 | `/search/trending` | Retail search spikes for the news radar |

**Grounding.** Each ledger line ("call", "buy", "sell", "refused") carries an evidence record: the snapshot it used, the endpoints behind it and the figures the brain cited. **Fail closed.** If candles cannot be read, the agent does not buy. If CoinGecko is unreachable the floor falls back to the last snapshot, then to a captured fixture, says which one it shows, and does not trade on a fixture. **Attribution.** The floor header carries "Powered by CoinGecko", the ledger names CoinGecko as its source, and the closing slate of the demo video repeats it. Without a key the Demo tier applies and the Analyst-only calls (1, 7, 8) are skipped.

### How Solana is used

- **Solana on-chain data** is the whole input: pools, holders, trades and candles on the `solana` network.
- **Jupiter quotes** price every paper fill and exit (`lite-api.jup.ag/swap/v1`), so route, slippage and price impact are real. Fills above 15% price impact are refused, and a token that cannot be sold really cannot be exited.
- **Solana Actions and Blinks.** `/moopit/api/actions/trade` serves a Blink card for any call. Its POST returns an unsigned Jupiter swap that the visitor's own wallet signs. A call Ironclad blocked is disabled in the card.
- Mints are validated as base58 addresses on every route. The browser holds no Solana key and signs nothing.

### CoinGecko attribution

Wherever moopit shows CoinGecko data it says so, in the wording of the [attribution guide](https://brand.coingecko.com/resources/attribution-guide):

| Where | What it shows |
| --- | --- |
| Floor header (`/moopit`) | "Powered by" the CoinGecko logo and "CoinGecko API", linked to [coingecko.com/en/api](https://www.coingecko.com/en/api) |
| Ledger (house agent panel) | "Data provided by [CoinGecko](https://www.coingecko.com/)", and each call lists the CoinGecko endpoints behind it |
| Status pill | "LIVE · CoinGecko", or a warning when the data is stale or captured |
| Share PnL card | "Powered by CoinGecko" |
| Landing page | "Data provided by CoinGecko" |
| Demo video | "Powered by CoinGecko" badge on the floor, and in the closing slate |

### Risk model

The numbers are meant to be checked, so the rules are fixed and visible.

- **Long tail only.** Majors, stables and anything above a $25M value or a $10 price never reach the floor, the ticker or the buy rules.
- **Entry gate.** Pools must clear $15K liquidity and $25K 24-hour volume. Rug flags (top-10 holders over 45%, liquidity pulled, live mint or freeze authority), exhaustion candles, no net buyers and concentrated holders are rejected.
- **Three sizes.** A rug gets nothing. A pool with a caution flag gets a **scout probe**: 30% of the normal size, a -12% stop, no rebuys. A clean breakout gets a **full entry**. Sizing runs 5% to 20% of the vault.
- **Exits.** Defaults: take profit at 2x, stop loss at 22% (the stop always closes the trade), break-even lock at +8%, trailing stop. **Moonbag:** at +25% it sells half and lets the rest ride on a 10% trail.
- **DCA dip rebuys are off by default.** Averaging down was the largest source of paper losses, so it is opt-in, and a rebuy can never trigger at or past the stop.
- **Guards.** A price print more than 50% below the last one waits for the next tick to agree. A stopped-out token stays blocked for 6 hours, and every closed token has a cooldown (30 minutes by default). Wash-traded pools and copycat tickers are vetoed.
- **Wallet flow.** Two or more profitable wallets accumulating add confidence. A pool where fewer than three wallets flipping buy and sell within 60 seconds supply over 75% of the last 50 trades' buy volume is vetoed as wash trading. Up to 3 tracked wallets go through the same guardrails before Macro and The Bell mirror them.

### Operating it

`/stat` (set `MOOPAY_STAT_PASSWORD`) is the team page. For moopit it shows the house agent with a **Sell all** control, paper SOL claimed and refilled, memecoins scanned and rejected, different long-tails traded, volume, profit and loss, win rate, rugs blocked, and the custom agents made. These all-time counters outlive an agent's refill (`moopit-stats.json`).

### Limits, stated plainly

- Paper only. Live trading is not enabled: the live code path stays compiled behind a constant that is `false`, and the UI says so. Memecoins can go to zero, and this is not financial advice.
- The house agent's closed-trade history is short. We publish how it works and the data behind each call, not a profit claim.
- Replays use captured CoinGecko snapshots with illustrative wallet data so the floor can show a smart-money boost, a whale mirror and a wash-trade veto at any hour. Wallet flow and whale mirroring need the Analyst plan.
- Prices and the news radar can be a few seconds old: snapshots are cached for 15 seconds and news for 30.

### What is new since 1 December 2026

moopay (payments, the signer, the X agent) predates this. Everything below was built from 1 December 2026 and is separate from the payments code. It lives in `src/features/moopit/`.

| Date | What shipped |
| --- | --- |
| 7 Dec | The trading floor, the four agents, the house agent and member paper vaults on live CoinGecko and Jupiter data |
| 7 Dec | Wallet flow (smart money, wash-trade veto, tracked-wallet mirroring) and Share PnL cards |
| 7 Dec | Risk rules: a stop that always closes, DCA off by default, a 6-hour block after a stop |
| 8 Dec | News radar: CoinGecko trending search with crypto headlines, news-catalyst confidence and scout probes |
| 9 Dec | Custom Agent Desk: playbooks written in the moopay chat, with a hard floor they cannot loosen |
| 9 to 10 Dec | Long-tail-only filter, moonbag exits, and the team stats page with all-time counters |


## moopay: the problem

Paying someone on another chain still means picking a bridge, holding gas on a chain you do not use, and pasting addresses between three apps. Letting an AI agent do it for you is worse. The usual answer is to hand the agent a private key or a card and hope nobody ever talks it into emptying the wallet: a hijacked social account, a stolen browser session, or a web page with hidden instructions is all it takes.

## What moopay does about it

- **One request, any chain.** The agent works out amount, chain and receiver from a sentence. Same-chain payments go direct. Cross-chain payments are quoted and delivered through [NEAR Intents (1Click)](https://near-intents.org), so you never bridge by hand.
- **Float limits.** The agent wallet is a small, capped float (default $500). Anything above it is swept to your own payout wallet. Daily caps, new-recipient limits and a hard per-payment ceiling sit on top.
- **Biometric approval on every payment.** A passkey (WebAuthn) on your phone or computer signs each payment. The key never leaves your device, and a look-alike site gets nothing.
- **Keys in hardware.** Wallets live in a Phala TEE (Intel TDX). The enclave signs only what your passkey approved, inside hard per-asset caps. moopay's server, and its operator, cannot spend without your biometrics.
- **Private claims that refund themselves.** Send a link that only the wallet you name can open. Unclaimed after 24 hours, it expires and refunds you.
- **The AI does not hold the rules.** Limits, approvals and allow-lists are plain TypeScript that runs before any money moves. The model only picks a tool.
- **A leash for outside agents.** Third-party AI agents get scoped `mpk_` keys with per-payment, daily and total budgets, an allow-list and an expiry.
- **You can always get out.** A recovery key you keep offline lets you move your money with any NEAR wallet even if moopay or the enclave is gone.
- **No sign-up.** The browser holds a random recovery code. Only its hash is stored on the server.

## Features

| Feature | What it does | Code |
| --- | --- | --- |
| Cross-chain send | Pay a Bitcoin, Solana, Ethereum, NEAR or other EVM address in any asset 1Click supports. Direct transfer when both sides are on the same chain. | `src/agent/ops.ts`, `src/agent/intents/oneclick.ts`, `src/agent/chains/` |
| Add money from any chain | Fund the agent wallet from another chain and coin through a 1Click deposit. | `fund_wallet` in `src/ai/tools.ts`, `src/web/src/fund.ts` |
| Pay from your own wallet | No deposit. Opens a pay window (`/p/<id>`) and you sign with a NEAR, Solana or EVM wallet. moopay never holds the money. | `src/web/src/pay-logic.ts`, `src/server/routes/pay.ts` |
| Private claim | A link only the wallet you name can open, by signing with it. Expires after 24 hours and refunds you. NEAR, Solana and EVM; no Bitcoin. | `src/agent/claims.ts`, `src/server/routes/claims.ts`, `src/web/src/claim.ts` |
| Group payout | Several receivers, chains and assets in one request. `group_claim` makes one link where each wallet opens only its own share. | `group_payout`, `group_claim` in `src/ai/tools.ts` |
| Scheduled payments | Repeat a payment daily, weekly or monthly. You approve the schedule once with your biometrics; every run then goes through the same rules. | `schedule_payment`, `cancel_schedule` |
| Staking | Stakes NEAR with Rhea Finance and sends the rNEAR to your payout wallet. Unstake and withdraw open a window you sign. | `src/agent/rhea.ts`, `stake_rnear` and related tools |
| Private send (beta) | Routes USDC to a NEAR wallet through [OutLayer](https://outlayer.ai)'s private balance, so the chain does not link payer to receiver. Off unless `MOOPAY_PRIVATE_ROUTE=1`. | `src/agent/outlayer.ts` |
| Private AI chat | With a NEAR AI key the model runs inside sealed enclaves on NEAR AI Cloud. Chat history is opt-in (`/history`) and expires (30 days default). | `src/ai/cloud/nearai.ts`, `src/ai/providers/` |
| X agent | Mention the bot on X to send, split, stake or check a payment. Replies show only the start and end of addresses. Off unless the X keys are set. | `src/server/x.ts` |
| Agent keys and API | `mpk_` bearer keys for outside agents: `POST /agent/api/delegate/send`, `/claim`, `GET /agent/api/delegate/me`. | `src/server/routes/agent.ts`, `src/agent/policy.ts` |
| MCP connector | Five tools over HTTP or stdio for any MCP client: `route_cross_chain_intent`, `mint_private_claim_deposit`, `check_payment`, `check_claim`, `list_supported_assets`. | `src/ai/mcp/` |
| Voice and language | A microphone button in the chat and a language menu that translates the page and past messages. | `src/web/src/voice.ts`, `src/web/src/langmenu.ts`, `src/server/translate.ts` |
| Moo points | 10 points per finished payment above $10, once each. | `earnPoints` in `src/agent/policy.ts` |
| moopit | Autonomous long-tail trading on Solana: four AI traders, a 24/7 house agent, your own agent and custom desks, on CoinGecko data. See [moopit](#moopit-autonomous-long-tail-trading-on-solana). | `src/features/moopit/` |

## Multichain, and where it is going

moopay is built to be chain-agnostic. Today it is strongest on NEAR, because that is where the agent wallet and the enclave signer live. It already reaches and pays on other chains.

| Chain | Today |
| --- | --- |
| NEAR | Agent wallet, enclave signer, staking, private send, direct transfers |
| Solana | Pay from your own wallet, receive cross-chain sends, private claims, direct drivers |
| Ethereum and EVM (Base, Arbitrum, Optimism, Polygon, BNB Chain, Avalanche, Gnosis, Monad, X Layer) | Pay from your own wallet, receive cross-chain sends, private claims, direct drivers |
| Bitcoin | Receive cross-chain sends (no private claims) |

**Direction, not shipped yet:** the enclave signer's allow-list covers NEAR calls only, so agent wallets on other chains are not yet held in the enclave. Extending hardware-held custody and the same biometric and float rules to Solana and Base wallets is where the product is heading, along with wiring in the on-chain guard contract and an outside audit.

## How it works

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

**The rule that keeps it safe:** `src/server` and `src/ai` reach wallets and chains only through `src/agent/index.ts`, and `src/agent` never imports `src/ai`. The model stays on one side of the policy engine.

**Life of a payment**

1. You write a request in the chat, on X, or an outside agent calls the API.
2. The injection firewall screens the text. The model turns it into a typed tool call.
3. The checks run in code: typed address, typed amount, a second model that must agree, then the rules (limits, daily cap, new-recipient limit, hard ceiling).
4. The outcome is deny, ask or auto. "Ask" shows an approval card built from the real request, with the amount, receiver, fees and total. With a passkey on, you approve every payment with your fingerprint, face or PIN.
5. A same-chain payment goes direct. A cross-chain payment is quoted by 1Click and sent to the deposit address.
6. The worker follows it to a final state (`DELIVERED`, `CLAIMED`, `STAKED`, `REFUNDED` or `FAILED`) and writes the result back to the chat, X or the API.

**State.** JSON on one volume in four files (users, claims, agent-wallet seeds, stats), written to a temp file, fsynced, then renamed. With `SEED_KEY` set the files are encrypted at rest with XChaCha20-Poly1305 (`src/storage/encryption.ts`). A background sweep runs every 10 minutes to close expired claims. Claims bind to a recipient, chain, asset and amount with a SHA-256 commitment and a nullifier hash (`src/agent/crypto.ts`), so a claim opens once and only for the named wallet.

More: [`docs/developers/overview/architecture.md`](docs/developers/overview/architecture.md) and [`docs/developers/inside-the-code/payment-flow.md`](docs/developers/inside-the-code/payment-flow.md).

## Safety layers

### Biometric approval

An AI agent that can spend money is only as safe as whoever can talk to it. A hijacked X account, a borrowed browser session, a prompt-injected web page or a phished password each become a route to the money. A payment that matters has to be confirmed by something an attacker cannot copy from a distance: your own device, unlocked by you.

moopay uses **passkeys (WebAuthn)**. The private key lives in your phone or computer, never leaves it, and signs only after the device checks a fingerprint, face or PIN.

- **Every payment needs it while it is on.** With a passkey and the toggle on, no payment from the agent wallet is automatic, however small: sends, group payouts, private sends, claims, group claim links, staking, withdrawals and setting up a repeating payment. This holds on the web and on X, whatever your auto-approve limit says (new accounts start at $0.10).
- **Every card shows the full cost.** Amount, receiver, what they get, network and swap fees, moopay's fee and your total.
- **One signature, one payment.** The challenge is random, used once, and tied to that payment, so it cannot be replayed.
- **Look-alike sites fail.** The browser signs only for `moopay.cash`.
- **Cloned keys are caught.** The signature counter must go up.
- **X in one tap.** When a payment started on X needs approval, the bot's reply carries a link (`/ok/<id>`) that asks for your passkey straight away. A hijacked X account can start a request but cannot approve it.
- **Turning protection on or off needs you.** Both toggles, adding a passkey, showing the wallet key and unfreezing all ask for the passkey first.
- **Limits that stay on even if you turn biometrics off.** A drain of 85% or more of the wallet (amounts under $20 ignored) and more than 3 payments in a minute still need the passkey.
- **Not covered by design:** payments you sign in your own wallet (the pay window, unstaking, withdrawing unstaked NEAR) are confirmed by that wallet, and outside agent keys work inside their own budgets.

| Command | What it does |
| --- | --- |
| `/passkey` | Adds a passkey on this device. |
| `/removepasskey` | Removes one, approved by another passkey. The last passkey can never be removed. |
| `/biometrics-web`, `/biometrics-x` | Turns biometric approval on or off for the web app or X. |
| `/recoverykey` | Makes an offline recovery key (see below). |
| `/secure` | Moves an older server-held wallet into the enclave. |
| `/backup`, `/recover` | Download a sealed backup of your wallet key, and open it in the browser with no moopay server. |
| `/export` | Shows the wallet key, after your biometrics. |
| `/unfreeze` | Unfreezes the account, with the recovery code and your passkey. |

A passkey is tied to the site: one made on `localhost` does not work on `moopay.cash`. A computer with no fingerprint reader offers a QR code for your phone, or a security key. Lose the device and the recovery code gets you back in. Code: [`src/security/passkeys.ts`](src/security/passkeys.ts), [`src/security/risk.ts`](src/security/risk.ts), [`src/web/src/approve.ts`](src/web/src/approve.ts), tests in [`tests/unit/passkeys.test.ts`](tests/unit/passkeys.test.ts).

### Custody: a key nobody can read

Most AI payment agents keep a seed on a server and derive every wallet from it. That makes the server the biggest risk: one leaked secret or one rogue operator empties everyone's wallet, and no biometric check helps because the server can sign without asking.

moopay's wallet key is made and kept inside a **Phala Cloud TEE** (Intel TDX, dstack) with Phala's on-chain key service on Base. The key only reaches code whose hash has been approved on chain, and it is never shown to anyone, including us. The app server only relays requests; the **signer** decides.

| Layer inside the signer | What it enforces |
| --- | --- |
| Allow-list of calls | Only token transfers, wrap/unwrap on `wrap.near`, staking on `lst.rhealab.near`, storage registration on known tokens, and one owner-approved recovery key. Deploying code, other keys and unknown contracts are refused. |
| Pinned contracts | A look-alike contract (`wrap.near.evil.near`) is refused. |
| Hard caps per asset | Per payment and per day, even with a passkey. |
| Passkey checked inside the enclave | Every payment needs a WebAuthn signature over the exact payment (asset, recipient, amount) and a one-time nonce. A server that changes the recipient after you signed gets a refusal. |
| State on chain, written first | Passkeys, limits and daily totals sit in a NEAR contract and are written before anything is signed, so a rolled-back disk cannot reset a limit. |
| Fee allowance | moopay's own fee is the only thing allowed without a passkey: at most $2 per transfer and $5 a day, to one fixed account. |
| Pinned quotes | A cross-chain send or claim is signed for the exact deposit address and amount you saw, and only until the quote expires. |

**Getting out, and staying in control**

- **Recovery key (`/recoverykey`).** Made in your browser, shown once, named to the signer by your passkey. It is a second full-access key on your own NEAR account, so you can withdraw with any wallet if moopay, Phala or every passkey is lost. It bypasses the caps, so keep it offline. Up to 3 keys.
- **Biometrics before anything sensitive.** The recovery code and recovery key appear only after your passkey says yes.
- **Older accounts move in one step (`/secure`).** The signer's key is added to your account, your passkey is registered, the chain is checked, and only then is the old server-held key deleted on chain. If any step fails the old key still works. Same address, same money.

**What this changes**

| What the attacker has | Before the enclave | With the wallet in the signer |
| --- | --- | --- |
| The moopay server or its secrets | Everything: it derived every key | No key to take. It can ask the signer, and the signer needs your passkey for each payment. |
| The operator's laptop or cloud login | Everything | Cannot reach the key. Changing the enclave's code needs a public on-chain approval of the new hash. |
| A stolen browser session | Spend within limits | Nothing moves without your device's biometrics. |
| A hijacked X account | Start requests | Same, and every payment still needs the passkey. |

**Verified on mainnet with small amounts:** the fee allowance and hard caps (an over-limit transfer is refused), a payment refused without a passkey, a look-alike contract refused, state written on chain before signing, a key that stays identical across approved code updates, passkey approval on a real phone, cross-chain sends and private claims from an enclave wallet, the recovery key, the biometric gate before the recovery code or key is shown, and moving a real old account into the enclave with `/secure`. Each signer release is pinned in [`deploy/signer.compose.yml`](deploy/signer.compose.yml) by image digest.

Design limits: a passkey proves your device was unlocked, not that you read the screen; the recovery key bypasses the caps, which is why it stays offline. Code: [`src/signer/`](src/signer/), [`contracts/signer-state`](contracts/signer-state), [`tests/unit/signer.test.ts`](tests/unit/signer.test.ts), notes in [`docs/developers/inside-the-code/tee-signer.md`](docs/developers/inside-the-code/tee-signer.md).

### Two wallets

| | Agent wallet | Your own wallet |
| --- | --- | --- |
| What it is | A NEAR account made for you. New accounts are created inside the enclave signer; older ones keep a server-derived key until they run `/secure`. | Your NEAR, Solana or EVM wallet. |
| Who signs | The enclave (or, for older accounts, the server), inside your rules. | You, in a pop-up pay window, every time. |
| Good for | Frequent, small, autonomous payments: schedules, X, outside agents. | Larger or occasional payments. Nothing is deposited. |
| Limit | Float cap (default $500). Anything above it is swept to your payout wallet. | Whatever your wallet holds. |

When the agent wallet cannot cover a payment, or you ask to pay from your wallet, the agent opens the pay window instead of failing.

### Rules in code

Defaults (`DEFAULT_RULES` in `src/agent/store.ts`): float $500, daily cap $50, new-recipient limit $10, auto-approve up to $0.10. Enforced in `decide()` before money moves:

1. Amount must be above zero, otherwise deny.
2. Today's spend plus this payment over the daily cap: deny.
3. Unknown recipient above the new-recipient limit: ask.
4. Amount above the auto-approve limit: ask.
5. Otherwise: auto.

Also: loosening a rule needs a human (`rulesNeedApproval()`); a new payout wallet takes effect 24 hours after approval; agent keys are checked for revocation, expiry, chain, asset, recipient, per-payment, daily and total budget, and can be IP-restricted; an account can be frozen so nothing leaves; web pages ship with a nonce CSP, `X-Frame-Options: DENY`, HSTS, per-IP rate limits and daily AI message caps. The service fee is 2% on X and 1% in the moopay chat on sends, claims and stakes from the agent wallet, taken after the payment lands and only when `MOOPAY_FEE_ACCOUNT` is set.

### Prompt-injection and X hardening

The AI is treated as an untrusted translator: it turns a sentence into a typed request, plain code decides, and your device approves.

| Layer | What it does | Where |
| --- | --- | --- |
| Injection firewall | Blocks instruction overrides, fake role tags and hidden text before the model sees them | `src/security/guard.ts` |
| Typed addresses only | Every destination must be one the user typed, has paid, or owns | `ungrounded()` |
| Typed amounts only | An amount the user never wrote cannot go through on its own: it waits on a card | `amountUnmatched()` |
| Second model audit | A tool-less model must agree the call matches the request; unclear counts as no (`MOOPAY_AUDITOR=off` disables it) | `auditIntent()` |
| Rules in code | Limits, daily cap, new-recipient limit, allow-lists and the $3,000 per-payment ceiling | `src/agent/policy.ts` |
| Drain and burst check | 85% of the wallet, or 3 payments in a minute, needs a passkey even with biometrics off | `src/security/risk.ts` |
| Cards built from the real request | The approval card is rendered from the parameters, not from the model's words | `approvalCard()` |
| X has fewer powers | From X: first-time recipients and anything above $10 wait for approval; changing rules, minting agent keys and linking accounts only work in the app | `src/ai/tools.ts` |
| Lock from X | `@moopaybot lock` freezes the wallet at once; unlocking needs the passkey | `src/server/x.ts` |
| Kill switch | Operator halt for X or everything (`POST /admin/emergency-halt`), and an automatic pause on a spike of X requests | `src/security/halt.ts` |
| Tamper-evident log | Hash-chained log of blocked messages, step-ups, halts, key exports and passkey approvals; an edited line breaks the chain | `src/security/audit.ts` |
| Offline backup | Wallet key sealed with the recovery code (Argon2id, XChaCha20-Poly1305), openable without the moopay server | `src/agent/recovery.ts` |

**If an account is compromised**

| What the attacker has | Funds | Wallet key |
| --- | --- | --- |
| The user's X account | Safe if a passkey is set. From X they cannot change limits, create keys, link accounts or export. They can start requests that wait for approval, and the owner can lock from X. | Cannot be shown from X |
| A prompt injection (page, message or contact name the AI reads) | Safe: addresses and amounts must be the user's own words or they wait on a card, and the second model must agree | Never seen by the model |
| The browser session or recovery code, no passkey set | At risk inside the limits | At risk once they add their own passkey, which is why you should set one up now |
| The browser session or recovery code, passkey set | Payments, rule changes, adding a passkey and key export all need your device | Protected by the passkey |
| The phone, unlocked, with fingerprint or PIN | At risk: that is physical access | At risk |
| The moopay server or its `SEED_KEY` secret | Enclave accounts: no key to take. **Older accounts that have not run `/secure`: at risk, since the server derives their key.** | Same split |

### Trust boundaries

What you are trusting today:

- **Older accounts are custodial until `/secure`.** Their agent-wallet and claim-account keys derive from server seeds, so the operator can technically move what is inside. That is why the float is capped and the sweep exists. New accounts and moved accounts are signer-held.
- **Claims are not zero-knowledge.** The claim account's key is held by the server.
- **The AI provider sees chat unless enclave mode is on.** Use a NEAR AI key for sealed-enclave inference. If both keys are set, NEAR AI is used.
- **Private send hides less than it sounds.** The chain does not link payer to receiver, but receiver and amount are public, OutLayer and the solvers can see the payment, and timing can still correlate deposit and payout. OutLayer's own docs say its governance currently runs on single keys. Only USDC to a NEAR wallet has run against the real service; other routes are code-complete but off, after payouts to Solana failed three times in live tests.
- **X and the wallet share one process.** The X credentials and the server's wallet seed live in the same process. Splitting them is not done; the limits above cap what a hijacked X account can do.
- **Passkeys are self-hosted** (SimpleWebAuthn), tried on a real phone but not yet in X's in-app browser. Where an in-app browser does not support passkeys, open the link in the phone's own browser.
- **Agent wallet keys are full-access keys,** not function-call keys. The policy layer, the float cap and the signer are the mitigations. `contracts/guard` would enforce the same limits on chain but is tested only, not deployed or audited.
- **Single machine.** State lives on one volume. Back up `SEED_KEY` separately; without it the wallets cannot be recovered. `scripts/backup.mjs` makes encrypted backups.
- **Not covered by tests:** real wallet signatures, mainnet payments and staking with real funds, and the report-only CSP. Try small real payments before trusting a change.

## Voice and language

The chat has a microphone button (browser speech recognition) and a custom language menu in the header. Picking a language translates the whole page and past messages through a server endpoint with a cache. The agent replies in the language you write in. Voice depends on the browser: Chrome and Safari may send speech to their maker's service.

## Media

![Landing page](./docs/media/landing.png)
*The landing page at `/`.*

![Agent chat](./docs/media/dashboard.png)
*A new account at `/agent`: a real agent wallet with its own NEAR address, a $500 float, and the chat box. No sign-up, no wallet to connect.*

![X agent](./docs/media/x-agent.png)
*The X agent: the bot quotes the stake with its fee, the user replies "confirm", the bot reports the result. Frame from the demo video; the numbers are illustrative.*

[Watch the full demo video](https://x.com/moopaydotcash/status/2121242873270071778). Short clips are in the `media/` folder.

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
- `NEAR_RPC_URL`: a NEAR RPC endpoint. Free plans rate-limit under load, so use your own.

```bash
npm run build     # tsc, wallet and moopit bundles (esbuild), docs
npm start         # http://127.0.0.1:3333
```

The app defaults to NEAR mainnet. Use small amounts. Everything else in `.env.example` is optional and commented.

**To run moopit** (`/moopit`) you need no NEAR funds and no model key. Set `COINGECKO_API_KEY` and `COINGECKO_API_PLAN` (`demo` for a free key, `pro` for any paid plan including Analyst) in `.env`, then `npm run build && npm start` and open `http://127.0.0.1:3333/moopit`. The house agent starts by itself. `MOOPIT_AUTOPILOT=0` turns the agents off, `MOOPIT_MAX_AGENTS` caps member agents (default 200), and `MOOPAY_STAT_PASSWORD` switches on the team page at `/stat`. With a Demo key the Analyst-only calls (megafilter, top traders, wallet trades) are skipped and the floor still runs.

| Script | What it does |
| --- | --- |
| `npm test` | 305 unit tests with fake NEAR, fake 1Click and fake CoinGecko. No network, no money. |
| `npm run smoke` | MCP over stdio against a local fake 1Click. |
| `npm run smoke:http` | MCP over HTTP against a local fake 1Click. |
| `npm run testnet` | End-to-end on NEAR testnet (`scripts/testnet-e2e.ts`). |
| `npm run live-check` | Checks the live 1Click API. |
| `npm run x:authorize` | One-time OAuth 1.0a helper to get the X access token. |

### Verify it yourself

No keys or funds are needed for steps 1 to 3.

1. **Build and unit tests.** `npm run build && npm test`. Expect `fail 0`. The tests cover policy, claims, crypto, the gateway, staking, the X agent, web security headers, the signer (caps, passkeys, pinned contracts, recovery keys, migration) and moopit.
2. **MCP over stdio and HTTP.** `npm run smoke && npm run smoke:http`. Expect `SMOKE OK` and `HTTP SMOKE OK`.
3. **Rules cannot be argued around.** Read `decide()` in `src/agent/policy.ts` and `tests/unit/agent.test.ts`. The tests check the deny, ask and auto paths with no model in the loop.
4. **Chat (needs an AI key).** Run `npm start`, open `http://127.0.0.1:3333/agent`, and try:
   - `What can you do?`
   - `Send $1 to alice.near` (shows a confirm card; nothing moves until you confirm or the agent wallet is funded)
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
  x.ts, translate.ts     the X agent, the translation endpoint
src/security/            injection firewall, passkeys, drain check, halt, audit log
src/signer/              the TEE signer: call allow-list, caps, passkeys, on-chain state
src/features/moopit/     the trading floor: server (brain, agents, CoinGecko), shared, web
contracts/               signer-state (live), guard (not wired in)
deploy/                  signer compose file, pinned by image digest
src/storage/             encrypted atomic JSON files, schemas, ledger, seeds
src/stat/                password-protected team numbers page (/stat)
src/web/                 public pages and the wallet, pay and claim code bundled by build.js
tests/                   unit tests and fakes
scripts/                 smoke, testnet, live-check, backup, docs build, X authorize
docs/                    user and developer docs, built into the site
guides/                  reference notes on NEAR Intents, 1Click and prior privacy designs
```

Deploy: `fly deploy` builds the Dockerfile and runs `node dist/src/index.js`. `.github/workflows/fly.yml` deploys on every push to `main`.

## Roadmap

Direction, not promises. None of this is shipped:

- Hardware-held custody and the same biometric and float rules for Solana and Base agent wallets, not only NEAR.
- The on-chain guard contract wired in, so limits are enforced on chain as well as in the enclave.
- An independent security audit.
- Splitting the X bot and the wallet service into separate processes.
- Live (not paper) trading in moopit, behind caps, once the paper results justify it.

## History

moopay started on 1 November 2026 with the payments agent, the enclave signer and the X agent. Since then it has added voice and language support, hardware-held custody work in the signer, and moopit (from 1 December 2026, see [What is new since 1 December 2026](#what-is-new-since-1-december-2026)). Everything on `main` is deployed at moopay.cash.

## Built with AI

AI tools were used to write most of this project, including the UI and the integrations. The chat agent also calls a language model (NEAR AI Cloud or Anthropic) at runtime.

## License

[GNU AGPL-3.0](LICENSE). If you run a modified copy as a network service, you must offer its source to your users under the same license.

## Dependencies

`@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`, `near-api-js`, `@near-wallet-selector/*`, `@solana/web3.js`, `@reown/appkit`, `@noble/*` (ciphers, curves, hashes), `zod`. moopit's front end uses React, PixiJS, Framer Motion and Tailwind. Build tooling: `typescript`, `esbuild`, `tsx`. The server is plain Node HTTP with no web framework.
