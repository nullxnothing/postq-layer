# Adding a postq vault to your app

A guide for an app that wants its users to hold SOL in a hash-based vault:
deposit from a wallet, withdraw back to it. It uses only `@postq/layer/vault`
and `@solana/web3.js`. Nothing in the package sends a transaction or holds a
key: every function returns instructions your app sends.

The vault program is `postqVdUX8AesiYj5TZepHLevagbLzxcWApwcZYaKg3` on Solana
mainnet. It has no upgrade authority, so what you integrate against today is
what runs for good. Read the [status section](README.md#status) before routing
value into it: the program is not audited.

## What your user gets

- A vault account that no ed25519 key can spend. The chain stores a 32-byte
  root, never a public key.
- Every spend is one 896-byte one-time signature (28 SHA-256 chains). After
  each spend the vault rotates to the next key.
- The keys come from a BIP-39 phrase in the user's own browser or device.
  Your servers never see it.

## The four calls

```ts
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import {
  advanceComputeLimit,
  depositInstruction,
  newPhrase,
  openedByHolder,
  openVault,
  POSTQ_VAULT,
  readVault,
  vaultKeyFromPhrase,
  withdraw,
  type SignedLog,
} from "@postq/layer/vault";

const connection = new Connection(RPC_URL, "confirmed");

// 1. Keys. Show the phrase once and have the user write it down.
const phrase = newPhrase();
const keys = await vaultKeyFromPhrase(phrase, 0, POSTQ_VAULT);

// 2. Open. Any wallet can pay; the opening is signed by the vault's first key.
const opened = await openVault({ keys, payer: user.toBase58() });
await send(new Transaction().add(advanceComputeLimit(), opened.instruction));

// Read it back and confirm it is this phrase's vault before any deposit.
const { wallet } = await readVault({ rpc: connection, address: opened.address, program: POSTQ_VAULT });
if (!wallet || !(await openedByHolder(keys, wallet))) throw new Error("not this user's vault");

// 3. Deposit. An ordinary transfer; the user's wallet signs it.
await send(new Transaction().add(depositInstruction(user, new PublicKey(opened.address), 50_000_000n)));

// 4. Withdraw. Signed by the vault's current one-time key; any wallet pays the fee.
const fresh = await readVault({ rpc: connection, address: opened.address, program: POSTQ_VAULT });
const spent = await withdraw({ keys, wallet: fresh.wallet!, receiver: user.toBase58(), lamports: 10_000_000n, log });
await send(new Transaction().add(advanceComputeLimit(), spent.instruction));
```

`send` is your own: set the fee payer and blockhash, have the user's wallet
sign, and confirm.

## Three rules you must keep

**1. Persist the signed log.** A one-time key that signs two different
messages lets anyone forge a third. `withdraw` takes a `SignedLog` and refuses
a second message at a position that has already signed (`KeyReuseRefused`).
`memoryLog()` is for tests only. In a browser, back it with storage that
survives a reload:

```ts
const log: SignedLog = {
  get: (position) => localStorage.getItem(`vault-log:${position}`) ?? undefined,
  set: (position, digestHex) => localStorage.setItem(`vault-log:${position}`, digestHex),
};
```

An exact retry of the same withdrawal is safe: the scheme is deterministic and
returns the same signature. If a withdrawal was signed and never landed, send
that same transaction again rather than building a different one.

**2. Read before every spend.** Pass `withdraw` the account you just read, not
one you cached. The vault's root changes with every spend.

**3. Never pay a closed vault.** `readVault` returns `closed: true` for a
postq vault that has been closed. It can never sign again, so SOL sent to it
stays there. Check before every deposit.

## Recovery

The phrase is the only way in. The same phrase and wallet index always give
the same vault id, so a user who restores on a new device gets the same
address; `currentPosition(keys, wallet)` finds which key the vault is on.
There is no reset and no support path that can move funds without the phrase.
Say so in your interface.

## Sizes and costs

| | |
|---|---|
| Signature | 896 bytes |
| Open | about 490,000 compute units |
| Withdraw | about 490,000 compute units |
| Close | about 395,000 compute units |
| Transaction | legacy or v0; a SOL spend fits under 1,232 bytes |

The compute figures are from the program's own mainnet transactions. Send
`advanceComputeLimit()` first in every open and withdraw.

## Tokens

The vault holds SOL today. A token spend is larger than a legacy transaction
allows and needs Solana's transaction v1; that path is in build and will ship
in this package.

## Questions

Open an issue on this repository, or reach [@postqmarkets](https://x.com/postqmarkets).
