import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";

import {
  isValidPhrase,
  KeyReuseRefused,
  memoryLog,
  MEMO_PROGRAM_ID,
  newPhrase,
  openedByHolder,
  openVault,
  parseVaultMemo,
  POSTQ_VAULT,
  registerVault,
  vaultKeyFromPhrase,
  vaultOf,
  walletAddress,
  withdraw,
  WINTERWALLET_PROGRAM_ID,
  wots,
  type WalletAccount,
} from "../src/vault";

// The BIP-39 test vector phrase: public, holds nothing.
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("vaults in memory", () => {
  it("derives the same vault from the same phrase, and a different one per wallet index", async () => {
    expect(isValidPhrase(PHRASE)).toBe(true);
    expect(isValidPhrase(newPhrase())).toBe(true);
    const a = await vaultOf(await vaultKeyFromPhrase(PHRASE));
    const b = await vaultOf(await vaultKeyFromPhrase(PHRASE));
    const other = await vaultOf(await vaultKeyFromPhrase(PHRASE, 1));
    expect(a.address.toBase58()).toBe(b.address.toBase58());
    expect(other.address.toBase58()).not.toBe(a.address.toBase58());
    expect(() => vaultKeyFromPhrase("not a phrase")).toThrow(/BIP-39/);
  });

  it("opens a vault with an Initialize the program owns, then recognises it as the holder's", async () => {
    const keys = await vaultKeyFromPhrase(PHRASE);
    const payer = Keypair.generate().publicKey.toBase58();
    const opened = await openVault({ keys, payer });
    expect(opened.instruction.programId.equals(WINTERWALLET_PROGRAM_ID)).toBe(true);
    expect(opened.address).toBe(walletAddress(opened.id).address.toBase58());
    // What the chain would hold after this Initialize lands.
    const wallet: WalletAccount = { id: opened.id, root: opened.expectedRoot, bump: walletAddress(opened.id).bump };
    expect(await openedByHolder(keys, wallet)).toBe(true);
    // Another phrase's opening of the same id is not this holder's.
    expect(await openedByHolder(keys, { id: opened.id, root: new Uint8Array(32) })).toBe(false);
  });

  it("registers with a memo the holder signs, naming the vault", async () => {
    const keys = await vaultKeyFromPhrase(PHRASE);
    const holder = Keypair.generate().publicKey.toBase58();
    const registry = Keypair.generate().publicKey.toBase58();
    const { memo, instructions } = await registerVault({ holder, registry, choice: { kind: "vault", keys } });
    expect(instructions).toHaveLength(2);
    expect(instructions[1]!.programId.equals(MEMO_PROGRAM_ID)).toBe(true);
    expect(instructions[1]!.keys).toEqual([{ pubkey: expect.anything(), isSigner: true, isWritable: false }]);
    const parsed = parseVaultMemo(memo);
    expect(parsed?.kind).toBe("vault");
    const { id } = await vaultOf(keys);
    if (parsed?.kind === "vault") {
      expect(Buffer.from(parsed.id).equals(Buffer.from(id))).toBe(true);
      expect(parsed.program).toBe("winterwallet");
    }
    expect((await registerVault({ holder, registry, choice: { kind: "off" } })).memo).toMatch(/=off$/);
  });

  it("marks a registration on postq's program, and reads the mark back", async () => {
    const keys = await vaultKeyFromPhrase(PHRASE, 0, POSTQ_VAULT);
    const holder = Keypair.generate().publicKey.toBase58();
    const registry = Keypair.generate().publicKey.toBase58();
    const { memo } = await registerVault({ holder, registry, choice: { kind: "vault", keys } });
    expect(memo).toMatch(/^postq:vault=pq\./);
    const parsed = parseVaultMemo(memo);
    expect(parsed).toMatchObject({ kind: "vault", program: "postq-vault" });
    expect(parseVaultMemo("postq:vault=xx.a.b")).toBeNull();
  });

  it("withdraws with the current one-time key and refuses to sign a second message with it", async () => {
    const keys = await vaultKeyFromPhrase(PHRASE);
    const opened = await openVault({ keys, payer: Keypair.generate().publicKey.toBase58() });
    const wallet: WalletAccount = { id: opened.id, root: opened.expectedRoot, bump: walletAddress(opened.id).bump };
    const log = memoryLog();
    const receiver = Keypair.generate().publicKey.toBase58();
    const first = await withdraw({ keys, wallet, receiver, lamports: 1_000_000n, log });
    expect(first.instruction.programId.equals(WINTERWALLET_PROGRAM_ID)).toBe(true);
    // An exact retry signs the same bytes again.
    const retry = await withdraw({ keys, wallet, receiver, lamports: 1_000_000n, log });
    expect(Buffer.from(retry.instruction.data).equals(Buffer.from(first.instruction.data))).toBe(true);
    // A different message from the same key is refused.
    await expect(withdraw({ keys, wallet, receiver, lamports: 2_000_000n, log })).rejects.toBeInstanceOf(KeyReuseRefused);
    // After the spend lands the wallet holds the next root, and the next key signs.
    const next = await withdraw({ keys, wallet: { ...wallet, root: first.newRoot }, receiver, lamports: 2_000_000n, log });
    expect(next.position.child).not.toBe(first.position.child);
  });

  it("signs and verifies with the one-time scheme", () => {
    // A private key is one 32-byte scalar per chain: 24 chains, 768 bytes.
    const privateKey = new Uint8Array(768).fill(7);
    const message = [new TextEncoder().encode("hello")];
    const signature = wots.sign(privateKey, message);
    const root = wots.merkleRoot(wots.recoverPublicKey(signature, message));
    expect(wots.verify(signature, message, root)).toBe(true);
    expect(wots.verify(signature, [new TextEncoder().encode("hellp")], root)).toBe(false);
  });
});
