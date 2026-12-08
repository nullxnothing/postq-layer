<p align="center">
  <img src=".github/banner.png" alt="postq layer: the post-quantum payout layer underneath Solana memecoins" width="100%">
</p>

<h1 align="center">@postq/layer</h1>

<p align="center">
  Route a Solana coin's creator fees to its holders, and let holders receive into hash-based post-quantum vaults.
</p>

<p align="center">
  <a href="https://github.com/nullxnothing/postq-layer/actions/workflows/ci.yml"><img src="https://github.com/nullxnothing/postq-layer/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-5a9aae" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D24-5a9aae" alt="Node 24 or later">
  <img src="https://img.shields.io/badge/types-TypeScript-5a9aae" alt="TypeScript">
</p>

<p align="center">
  <a href="https://postq.markets">Website</a> ·
  <a href="https://postq.markets/docs">Docs</a> ·
  <a href="INTEGRATE.md">Integrate a vault</a> ·
  <a href="https://postq.markets/vault">Open a vault</a> ·
  <a href="https://x.com/postqmarkets">@postqmarkets</a>
</p>

---

## Why

Every Solana wallet is an ed25519 key. Shor's algorithm, run on a large enough
quantum computer, recovers an ed25519 private key from its public key. Hash
functions do not have that weakness: the best known quantum attack on SHA-256
is Grover's search, which halves its security rather than breaking it.

Memecoins will be the last thing anyone upgrades, so this is the layer
underneath them. A coin launched through it pays its holders a share of its
creator fees in SOL, and a holder can choose to be paid into a vault that is
unlocked by a one-time hash-based signature instead of an elliptic curve key.
The coin stays an ordinary coin on its launchpad: no new chain, no bridge, no
migration.

## Contents

- [How it works](#how-it-works)
- [Install](#install)
- [Quick start](#quick-start)
- [Modules](#modules)
- [The vault](#the-vault)
- [Launchpads](#launchpads)
- [Status](#status)
- [Security](#security)
- [Roadmap](#roadmap)
- [Develop](#develop)
- [Contributing](#contributing)
- [Licence](#licence)

## How it works

```mermaid
flowchart TD
  A["launch on a pad<br/>fee split written right after, admin revoked"] --> B["creator fees accrue"]
  B -->|"permissionless claim"| C["distributor"]
  C --> D["snapshot holders, plan pro-rata payout"]
  D -->|"SOL"| F["holder wallet"]
  D -->|"SOL"| G["holder's post-quantum vault"]
```

1. **Launch.** The coin is created on its pad with a creator-fee split that
   names your distributor. On pump.fun that takes two transactions: the
   launch, then the split, written and its admin revoked in one instruction
   once the launch lands, so nobody can rewrite it later. Fees earned before
   the split lands go to the creator.
2. **Claim.** Anyone can send the claim; the pad pays each shareholder its
   basis points.
3. **Plan.** Holders are read from chain and the distributor's credit is split
   by balance, with small shares carried on a ledger until they clear a floor.
4. **Pay.** Each share goes to the holder's wallet, or to the vault the holder
   registered with a signed memo.

Nothing in this package holds a key, signs or sends. Every function returns
instructions or unsigned transactions for your wallet or server to sign. No
address is built in except public program ids: the distributor, treasury,
creator and any launch fee wallet are always arguments.

## Install

```sh
pnpm add github:nullxnothing/postq-layer @solana/web3.js
```

The package ships TypeScript source as ES modules. It runs under a bundler, or
under `tsx` on Node 24 or later (Node 22 cannot load the pump.fun SDK it
uses). It is not on npm yet.

## Quick start

Open a vault for a holder, from a fresh phrase, without touching an RPC:

```ts
import { newPhrase, vaultKeyFromPhrase, openVault } from "@postq/layer/vault";

const phrase = newPhrase();                        // 24 words, kept by the holder
const keys = await vaultKeyFromPhrase(phrase);     // runs in memory, nothing stored
const opened = await openVault({ keys, payer });   // Initialize instruction + vault address

console.log(opened.address);
```

`pnpm example:vault` runs the whole lifecycle in memory, and the
[`examples/`](examples) folder has launch and fee examples that simulate
against an RPC you pass.

## Modules

| Import | What it does |
|---|---|
| [`@postq/layer/launch`](src/launch/index.ts) | Builds a coin's launch transactions with the fee split written in and its admin revoked. |
| [`@postq/layer/fees`](src/fees/index.ts) | Reads what is claimable, builds the claim, snapshots holders and plans a pro-rata payout. |
| [`@postq/layer/vault`](src/vault/index.ts) | Derives a holder's vault from a BIP-39 phrase, opens it, registers it and withdraws from it. |
| [`@postq/layer/venues`](src/venues/index.ts) | The five pads with their colour, mark, ticker limit and fee route. |

### Launch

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
  firstBuyLamports: 0,             // optional first buy, in the launch transaction
  launchFee: { to: yourFeeWallet, lamports: 0 },        // optional, appended last
});

built.launch.transaction; // base64 v0 transaction: creator and mint sign
built.split.transaction;  // base64 v0 transaction: creator signs, after the launch lands
built.shareholders;       // [{ role, address, bps }], in the order written on chain
```

On pump.fun the launch is `create_v2`, then the optional first buy. The second
transaction is `sweep_creator_fee` (pump refuses the creator change while the
first buy's creator fee sits on the curve), then `create_fee_sharing_config`
plus `update_fee_shares_v2` with the admin revoked. Both messages are measured against the transaction size limit
and `fits` says whether they do. `simulateUnsigned(rpc, base64)` runs one
through `simulateTransaction` with signature checks off.

### Fees

```ts
import { readClaimable, readShareholders, claimInstructions, snapshotHolders, planPayout } from "@postq/layer/fees";

const claimable = await readClaimable({ venue: "pump", rpc, mint });        // { curve, amm, total } lamports
const shareholders = await readShareholders({ venue: "pump", rpc, mint });  // as written in the fee-sharing config
const ixs = claimInstructions({ venue: "pump", payer, mint, shareholders, sweepAmm: claimable.amm > 0n });

const { balances } = await snapshotHolders({ rpc, mint, exclude: [distributor] });
const plan = planPayout({ amountLamports: credited, balances, floorLamports: 100_000n, accrued: lastLedger });
// plan.payouts: [{ owner, lamports }]; plan.accrued: the ledger to keep for next time
```

`planPayout` is pure: no RPC and no clock, so the same input always gives the
same plan. It splits by balance with floor division, holds any share under the
floor on the ledger it returns, and pays that share once it crosses the floor.

### Vault

```ts
import { vaultKeyFromPhrase, openVault, readVault, openedByHolder, registerVault, withdraw, memoryLog } from "@postq/layer/vault";

const keys = await vaultKeyFromPhrase(phrase);
const opened = await openVault({ keys, payer });
// after it lands, confirm this phrase opened it:
openedByHolder(keys, await readVault({ rpc, address: opened.address }));
const { memo, instructions } = await registerVault({ holder, registry: yourRegistryWallet, choice: { kind: "vault", keys } });
const spend = await withdraw({ keys, wallet, receiver, lamports, log: memoryLog() });
```

`registerVault` returns a memo of the form `postq:vault=pq.<id>.<root>` for a
vault on postq's program, `postq:vault=<id>.<root>` for one on winterwallet (or
`postq:vault=off`), and a zero-lamport transfer to your registry wallet, signed
by the holder. `parseVaultMemo` gives the program back by name and
`programNamed` turns that name into its profile. A payout service reads those memos from the registry wallet's
history to know where to pay; parse them with `parseVaultMemo`.

Check the program yourself before you route value into it, and show your
users the transactions behind a vault:

```ts
import { readProgram, readActivity } from "@postq/layer/vault";

const program = await readProgram({ rpc });        // { upgradeAuthority: null, final: true, deployedSlot }
const events = await readActivity({ rpc, vault }); // open, spend and close, newest first
```

Each event carries its signature, the vault, the root the vault moved to, the
lamports that left and the compute it used. `foldVaultTransaction` is the pure
half, for transactions you already hold. Adding a vault to your own app is
walked through in [INTEGRATE.md](INTEGRATE.md).

## The vault

A vault is an account of a [vault program](#two-programs) that stores a hash
commitment instead of a public key. It is spent with a Winternitz one-time
signature (WOTS), built from SHA-256 alone. The table below is winterwallet's
shape; postq's own program signs 26 digest bytes over 28 chains.

| Parameter | Value |
|---|---|
| Hash | SHA-256 |
| Message digest | SHA-256, truncated to 22 bytes |
| Chains | 22 message chains + 2 checksum chains = 24 |
| Chain length | 255 hash steps |
| Signature | 24 × 32 bytes = 768 bytes |
| Public key on chain | a 32-byte SHA-256 Merkle root of the 24 chain ends (leaf tag `0x00`, node tag `0x01`) |
| Key derivation | 24-word BIP-39 phrase, PBKDF2, then hardened HMAC-SHA512 children, in the holder's runtime |
| Key use | one signature per key; every spend rotates the vault to the next key |

Signing two different messages with one WOTS key reveals enough to forge a
third. `withdraw` therefore takes a signing log and refuses a second, different
message at a key position that has already signed. Keep that log across
reloads; `memoryLog()` is for tests and single processes.

`openedByHolder` checks that the vault on chain was opened by this phrase, and
not by someone who copied the opening transaction and sent it first with a
different next root. Check it before registering.

### Two programs

Every vault function takes a program profile. `POSTQ_VAULT` is postq's own
program, a fork of winterwallet. It is **live on mainnet and final**: deployed
at slot 477,250,765, its upgrade authority set to none on 2026-12-04, so nobody
can replace its code, postq included. New postq vaults open on it. The default
stays `WINTERWALLET`, Blueshift's program, where vaults opened before that date
sit, so existing phrases keep deriving the same vaults:

| | `WINTERWALLET` | `POSTQ_VAULT` |
|---|---|---|
| Program | `winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa` | `postqVdUX8AesiYj5TZepHLevagbLzxcWApwcZYaKg3` |
| Signed digest | 22 bytes, 24 chains, 768-byte signature | 26 bytes, 28 chains, 896-byte signature |
| Initialize signs | the tag only | the tag and the next root |
| Advance signs | accounts, then payload | the account count, accounts, then payload |
| Accounts per Advance | 128 | 64 |
| Close | deletes the account | leaves a marker nobody can reopen (`isClosed`) |
| Domain tags | `WINTERWALLET_*` | `POSTQ_VAULT_V1_*` |
| Derivation magic | `Winternitz seed` | `postq vault seed` |
| Advance compute limit | 800,000 | 1,400,000 |
| Upgrade authority | Blueshift's key | none |

```ts
import { vaultKeyFromPhrase, openVault, POSTQ_VAULT } from "@postq/layer/vault";

const keys = await vaultKeyFromPhrase(phrase, 0, POSTQ_VAULT);
const opened = await openVault({ keys, payer });
```

Check the authority yourself: `solana program show postqVdUX8AesiYj5TZepHLevagbLzxcWApwcZYaKg3`
prints `Authority: none`, and [postq.markets/check](https://postq.markets/check)
reads the same from the program's mainnet bytes.

One phrase gives unrelated keys and vaults on the two programs. Both are tested
byte for byte against their own Rust client's signing session
(`test/programs.test.ts`).

## Launchpads

| id | Pad | Ticker bytes | Fee route | Launch here | Claim here |
|---|---|---|---|---|---|
| `pump` | pump.fun | 13 | on chain: pump's fee-sharing config | yes | yes |
| `meteora` | Meteora DBC | 10 | on chain: pool config fee split | next | next |
| `raydium` | Raydium LaunchLab | 10 | on chain: platform and creator fee | next | next |
| `stonkfun` | stonkfun | 10 | off chain: paid by the pad | next | next |
| `bags` | Bags | 10 | through Bags' API and fee claimers | next | next |

`buildLaunch` throws `LaunchVenueUnsupported` for the pads not in this release.
The marks in [`assets/launchpads/`](assets/launchpads) belong to their pads and
are not covered by this package's licence.

## Status

What has run where, plainly:

- **pump.fun launch and split: mainnet.** The builder in `src/vendor/launch` is
  the one the reference app at [postq.markets](https://postq.markets) launches
  coins with, split frozen on chain. This package's wrapper is tested byte for
  byte against it and has been simulated against mainnet.
- **Claim and payout: mainnet, from the reference app.** The claim in
  `src/vendor/pump/claim.ts` and the split math in `src/vendor/fees` run in the
  app's payout service, which claims and pays holders in SOL every minute. In
  this package they are instructions and pure planning: nothing sends.
- **postq's vault program: mainnet, final.** `POSTQ_VAULT` is deployed with no
  upgrade authority, and the reference app opens new vaults on it.
- **Vault client: mainnet fork.** Opening, registering, paying into and
  withdrawing from a vault have run with this code on a surfpool fork of
  mainnet against each deployed program's bytecode.
- **Not post-quantum yet:** the holder's trading wallet, the coin, its pool,
  the payout transaction and the registration memo are all still ed25519, as
  is everything on Solana until its own post-quantum upgrade. Only the SOL held
  in a vault is behind a hash.
- No part of this package has had an external audit.

## Security

- **Winterwallet is third party, unaudited and upgradeable.** Winterwallet
  (`winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa`) is Blueshift's. As far as we
  know it has had no public audit. Its upgrade authority,
  `21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT`, can change its code at any
  time and is not held by postq. A payout service should check the program and
  its authority before paying into a vault on it, and hold payments if either
  changes.
- **postq's program cannot be changed, and has had no external audit.**
  `POSTQ_VAULT` has no upgrade authority, so its code is fixed: nobody can add
  a backdoor, and nobody can patch a flaw either. A flaw found later is fixed
  by a new program and a move, never in place.
- **WOTS keys are one-time.** A lost signing log plus a retry with different
  inputs can reuse a key.
- **The phrase is the vault.** Lose it and nobody can open the vault, postq
  included.

Report a vulnerability privately, as described in [SECURITY.md](SECURITY.md).

## Roadmap

- [x] pump.fun launch with a frozen holder fee split
- [x] Permissionless claim, holder snapshot and payout plan
- [x] Hash-based holder vaults: derive, open, register, withdraw
- [x] postq's own vault program on mainnet, with no upgrade authority
- [x] Read who can change the program and what has landed on it
- [ ] Launch and claim builders for Meteora DBC, Raydium LaunchLab, stonkfun and Bags, with every operator account taken as an argument
- [ ] `runPayoutPass`: claim, snapshot, plan and send, with spend caps, a crash journal, replay checks and vault routing
- [ ] A compiled build with declaration files, published to npm
- [ ] Moving more of the payout path off ed25519 as Solana's post-quantum upgrade lands

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm example:vault                                            # in memory, no RPC
pnpm example:activity                                         # reads mainnet, sends nothing
RPC_URL=... CREATOR=... DISTRIBUTOR=... pnpm example:launch   # builds and simulates
RPC_URL=... MINT=... PAYER=... pnpm example:fees              # reads, simulates, plans
```

Files under `src/vendor/` are copies of the reference app's modules. The
reference app is private, so nothing in this repository checks that they
match it; changes to them land there first and are copied here.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md)
first; anything that touches signing, keys or payouts gets an extra review.

## Licence

[MIT](LICENSE). The launchpad marks in `assets/launchpads/` are their owners'.
