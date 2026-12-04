/**
 * A hash-based (WOTS) vault from phrase to withdrawal, entirely in memory: no RPC,
 * no keys on disk, nothing sent. The phrase is the BIP-39 test vector, which
 * holds nothing.
 *
 *   pnpm example:vault
 */
import { Keypair } from "@solana/web3.js";

import { memoryLog, openedByHolder, openVault, registerVault, vaultKeyFromPhrase, walletAddress, withdraw, type WalletAccount } from "../src/vault";

const phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const keys = await vaultKeyFromPhrase(phrase);
const payer = Keypair.generate().publicKey.toBase58();

// 1. Open: the Initialize a payer sends.
const opened = await openVault({ keys, payer });
console.log("vault", opened.address, "initialize data", opened.instruction.data.length, "bytes");

// 2. After it lands, the chain holds this; check it is the holder's before registering.
const wallet: WalletAccount = { id: opened.id, root: opened.expectedRoot, bump: walletAddress(opened.id).bump };
if (!(await openedByHolder(keys, wallet))) throw new Error("not this holder's vault");

// 3. Register it with the payer's registry wallet, so payouts route to it.
const registry = Keypair.generate().publicKey.toBase58();
const registered = await registerVault({ holder: payer, registry, choice: { kind: "vault", keys } });
console.log("registration memo", registered.memo);

// 4. Withdraw with the current one-time key; the vault rotates to the next.
const log = memoryLog();
const spent = await withdraw({ keys, wallet, receiver: Keypair.generate().publicKey.toBase58(), lamports: 1_000_000n, log });
console.log("withdraw signed at key", spent.position, "advance data", spent.instruction.data.length, "bytes");

// 5. The same key will not sign a different message.
try {
  await withdraw({ keys, wallet, receiver: payer, lamports: 5n, log });
  throw new Error("a second message from one key was signed");
} catch (error) {
  if (!(error instanceof Error) || !/already signed/.test(error.message)) throw error;
  console.log("second message from the same key refused");
}
