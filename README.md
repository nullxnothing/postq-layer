# @postq/layer

Launch a coin on a Solana launchpad with its creator fee split to a
distributor you name, claim that fee, plan how the distributor pays the
coin's holders, and give holders a hash-based (WOTS) vault to be paid into.

Four entry points, one per job:

| Import | What it does |
|---|---|
| `@postq/layer/launch` | Builds the launch transactions for a pad, with the fee split written in and its admin revoked. |
| `@postq/layer/fees` | Reads what is claimable, builds the claim, snapshots holders and plans a pro-rata payout. |
| `@postq/layer/vault` | Derives a holder's vault from a BIP-39 phrase, opens it, registers it and withdraws from it. |
| `@postq/layer/venues` | The five pads with their colour, mark, ticker limit and fee route. |

Nothing in this package holds a key, signs or sends. Every function returns
instructions or unsigned transactions; your wallet or your server signs them.
No address is built in except public program ids: the distributor, treasury,
creator and any launch fee wallet are always arguments.

## Install

```sh
pnpm add github:nullxnothing/postq-layer @solana/web3.js
```

It is not on npm yet; install it from this repository.

The package ships TypeScript source (ES modules). It runs under a bundler or `tsx` on Node 24 or later (Node 22 cannot load the pump.fun SDK this package uses). A compiled build is on the phase 2
list.

## Launch

```ts
import { buildLaunch, simulateUnsigned } from "@postq/layer/launch";

const built = await buildLaunch({
  venue: "pump",
  coin: { name: "My Coin", symbol: "MINE", uri: "https://example.com/mine.json" },
  creator: creatorWallet,          // signs and pays
  mint: mintKeypair.publicKey.toBase58(),
  distributor: yourDistributor,    // claims the fee and pays holders
  split: { distributorBps: 7_000, creatorBps: 3_000 },  // optional treasury: { address, bps }
  rpc: "https://your-rpc",
  firstBuyLamports: 0,             // optional first buy, placed after the split
  launchFee: { to: yourFeeWallet, lamports: 0 },        // optional, appended last
});

built.launch.transaction; // base64 v0 transaction: creator and mint sign
built.split.transaction;  // base64 v0 transaction: creator signs, after the launch lands
built.shareholders;       // [{ role, address, bps }], in the order written on chain
```

On pump.fun the launch is `create_v2`, then the optional first buy. The second
transaction is `create_fee_sharing_config` plus `update_fee_shares_v2` with the
admin revoked, so nobody can rewrite the split after it lands. Both messages
are measured against the transaction size limit and `fits` says whether they
do. `simulateUnsigned(rpc, base64)` runs one through `simulateTransaction`
with signature checks off.

## Fees

```ts
import { readClaimable, readShareholders, claimInstructions, snapshotHolders, planPayout } from "@postq/layer/fees";

const claimable = await readClaimable({ venue: "pump", rpc, mint });        // { curve, amm, total } lamports
const shareholders = await readShareholders({ venue: "pump", rpc, mint });  // as written in the fee-sharing config
const ixs = claimInstructions({ venue: "pump", payer, mint, shareholders, sweepAmm: claimable.amm > 0n });

const { balances } = await snapshotHolders({ rpc, mint, exclude: [distributor] });
const plan = planPayout({ amountLamports: credited, balances, floorLamports: 100_000n, accrued: lastLedger });
// plan.payouts: [{ owner, lamports }]; plan.accrued: the ledger to keep for next time
```

The claim is permissionless: anyone can send it, and pump pays each
shareholder its bps. `planPayout` splits by balance with floor division, holds
any share under the floor on a ledger that it returns, and pays that share once
it crosses the floor. Sending the payout is your code (see phase 2).

## Vault

```ts
import { newPhrase, vaultKeyFromPhrase, openVault, openedByHolder, registerVault, withdraw, memoryLog } from "@postq/layer/vault";

const keys = await vaultKeyFromPhrase(phrase);           // phrase from newPhrase(), kept by the holder
const opened = await openVault({ keys, payer });         // Initialize instruction and the vault address
// after it lands: openedByHolder(keys, await readVault({ rpc, address: opened.address }))
const { memo, instructions } = await registerVault({ holder, registry: yourRegistryWallet, choice: { kind: "vault", keys } });
const spend = await withdraw({ keys, wallet, receiver, lamports, log: memoryLog() });
```

A vault is an account of the winterwallet program. Each withdrawal is signed
with a one-time Winternitz key derived from the phrase and moves the vault to
the next key. Signing two different messages with one key reveals enough to
forge a third, so `withdraw` takes a log and refuses a second, different
message at a position that has already signed. Keep that log across reloads
(the in-memory one is for tests and servers). `openedByHolder` checks that the
vault on chain was opened by this phrase and not by someone who copied the
opening transaction first; check it before registering.

`registerVault` returns a memo of the form `postq:vault=<id>.<root>` (or
`postq:vault=off`) and a zero-lamport transfer to your registry wallet, signed
by the holder. A payout service reads those memos from the registry wallet's
history to know where to pay. The `postq:` prefix is the one this layer's
reference app reads; parse with `parseVaultMemo`.

## Pads

| id | Pad | Ticker bytes | Fee route | Launch in this package | Claim in this package |
|---|---|---|---|---|---|
| `pump` | pump.fun | 13 | on chain: pump's fee-sharing config | yes | yes |
| `meteora` | Meteora DBC | 10 | on chain: pool config fee split | phase 2 | phase 2 |
| `raydium` | Raydium LaunchLab | 10 | on chain: platform and creator fee | phase 2 | phase 2 |
| `stonkfun` | stonkfun | 10 | off chain: paid by the pad | phase 2 | phase 2 |
| `bags` | Bags | 10 | through Bags' API and fee claimers | phase 2 | phase 2 |

`buildLaunch` throws `LaunchVenueUnsupported` for the four pads that are not
in this release. The marks in `assets/launchpads/` belong to their pads and
are not covered by this package's licence.

## Status

What has run where, plainly:

- **pump.fun launch and split: run on mainnet.** The launch and split builder
  in `src/vendor/launch` is the one a production app has used to launch coins
  on mainnet with the split frozen, and the permissionless claim in
  `src/vendor/pump/claim.ts` has claimed and distributed real fees there. This
  package's own wrapper is tested byte for byte against that app's builder; the
  wrapper itself has only been simulated against mainnet, not sent.
- **Holder snapshot and payout plan: exercised, not sent from here.** The same
  split math has paid holders on mainnet inside that app. In this package it is pure
  planning: nothing sends.
- **Vault: mainnet fork only.** Opening, registering, paying into and
  withdrawing from a vault have run on a surfpool fork of mainnet against the
  deployed program's bytecode. No vault built with this code has been opened
  on mainnet.
- **The vault program is third party and unaudited.** Winterwallet
  (`winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa`) is Blueshift's. As far as we
  know it has had no public audit, and it is upgradeable: its upgrade
  authority is `21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT`, which can change
  the program's code at any time. A payout service should check the program
  and its authority before paying into a vault, and hold payments if either
  changes.
- **WOTS keys are one-time.** A vault depends on the holder keeping the
  signing log; a lost log plus a retry with different inputs can reuse a key.
- No part of this package has had an external audit.

## Phase 2

Not in this release, because each needs a change in how it is parameterised
before it can be shared, or a dependency that is not public:

- Launch builders for Meteora DBC, Raydium LaunchLab, stonkfun and Bags. Their
  current builders have their operator's distributor, treasury and platform
  accounts built in; they need to take them as arguments. Bags also needs an
  API key and fixes its fee claimers.
- Claims for those pads.
- `runPayoutPass`: the full payout pass (claim, snapshot, plan, send) with
  spend caps, a crash journal, replay checks against chain, rent-exempt
  destination checks and routing to registered vaults or memo recipients. It
  depends on a signing and spend-cap kit that is not public yet.
- A compiled JavaScript build with declaration files.

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm example:vault                                  # in memory, no RPC
RPC_URL=... CREATOR=... DISTRIBUTOR=... pnpm example:launch   # builds and simulates
RPC_URL=... MINT=... PAYER=... pnpm example:fees              # reads, simulates, plans
```

Files under `src/vendor/` are copies of the reference app's modules, kept in
step with their sources by that app's tests. Change them there, not here.

## Licence

MIT, see `LICENSE`.
