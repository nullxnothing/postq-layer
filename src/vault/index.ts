/**
 * `@postq/layer/vault`: hash-based (Winternitz one-time signature) vaults on
 * Blueshift's winterwallet program, from the holder's side.
 *
 * Keys come from a BIP-39 phrase through WebCrypto, in the holder's browser or
 * any runtime with `globalThis.crypto.subtle`; the phrase never leaves the
 * caller. Each signature uses a fresh one-time key and the vault rotates to
 * the next key with every spend, so a signing key is never used twice.
 *
 * The program (`WINTERWALLET_PROGRAM_ID`) is third-party, unaudited, and
 * upgradeable by `WINTERWALLET_UPGRADE_AUTHORITY`, which neither postq nor
 * this package holds. Read the README's status section before routing value
 * into it.
 *
 * Nothing here sends: every function returns instructions for the holder (or
 * a relayer they pick) to pay for and send.
 */
import { Connection, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

import { isValidPhrase, newPhrase, nextPosition, type KeyPosition } from "../vendor/vault/keys";
import {
  currentPosition,
  KeyReuseRefused,
  memoryLog,
  openedByHolder,
  rootAfterOpening,
  unlockVault,
  vaultId,
  type SignedLog,
  type VaultKeys,
  type WalletState,
} from "../vendor/vault/vault-key";
import { openVault as openVaultIx, spendAndMove, spendFromVault, vaultOf } from "../vendor/vault/holder";
import {
  advanceComputeLimit,
  ADVANCE_COMPUTE_UNIT_LIMIT,
  decodeWallet,
  depositInstruction,
  walletAddress,
  WALLET_ACCOUNT_LEN,
  WINTERWALLET_PROGRAM_ID,
  WINTERWALLET_UPGRADE_AUTHORITY,
  type WalletAccount,
} from "../vendor/vault/program";
import { parseVaultMemo, VAULT_MEMO_OFF, VAULT_MEMO_PREFIX, vaultMemo, type VaultChoice } from "../vendor/vault/registration";
import { recoverPublicKey, merkleRoot, sign, verify } from "../vendor/vault/wots";

export {
  ADVANCE_COMPUTE_UNIT_LIMIT,
  advanceComputeLimit,
  currentPosition,
  decodeWallet,
  depositInstruction,
  isValidPhrase,
  KeyReuseRefused,
  memoryLog,
  newPhrase,
  nextPosition,
  openedByHolder,
  parseVaultMemo,
  spendAndMove,
  VAULT_MEMO_OFF,
  VAULT_MEMO_PREFIX,
  vaultMemo,
  vaultOf,
  WALLET_ACCOUNT_LEN,
  walletAddress,
  WINTERWALLET_PROGRAM_ID,
  WINTERWALLET_UPGRADE_AUTHORITY,
};
export type { KeyPosition, SignedLog, VaultChoice, VaultKeys, WalletAccount, WalletState };

/** The one-time signature scheme itself, for callers that verify off chain. */
export const wots = { sign, verify, recoverPublicKey, merkleRoot };

/** The SPL memo program the registration memo is written with. */
export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

/** The vault keys for wallet index `wallet` of a phrase. Runs in memory; nothing is stored. */
export function vaultKeyFromPhrase(phrase: string, wallet = 0): Promise<VaultKeys> {
  if (!isValidPhrase(phrase)) throw new Error("not a valid BIP-39 phrase");
  return unlockVault(phrase, wallet);
}

/**
 * The Initialize that opens the holder's vault, paid by `payer`. After it
 * lands, read the account back and check `openedByHolder` before registering
 * the vault: the next root is not covered by the opening signature, so a copy
 * sent first with another root would own the account.
 */
export async function openVault(args: { keys: VaultKeys; payer: string }) {
  const opened = await openVaultIx(args.keys, new PublicKey(args.payer));
  return { ...opened, address: opened.address.toBase58() };
}

/** The vault account as the chain holds it, or null when it is not open. */
export async function readVault(args: { rpc: string | Connection; address: string }): Promise<{ wallet: WalletAccount | null; lamports: bigint }> {
  const connection = typeof args.rpc === "string" ? new Connection(args.rpc, "confirmed") : args.rpc;
  const info = await connection.getAccountInfo(new PublicKey(args.address), "confirmed");
  return { wallet: decodeWallet(info), lamports: BigInt(info?.lamports ?? 0) };
}

/**
 * The registration a payer's crank reads: a zero-lamport transfer to the
 * integrator's `registry` wallet (so the transaction sits in that wallet's
 * history) and a memo signed by the holder naming the vault, or `off` to be
 * paid at the wallet again. The holder signs both and pays the fee; nothing
 * else moves.
 *
 * Register only a vault this phrase opened and that `openedByHolder` has
 * confirmed on chain.
 */
export async function registerVault(args: {
  holder: string;
  registry: string;
  choice: { kind: "vault"; keys: VaultKeys } | { kind: "off" };
}): Promise<{ memo: string; instructions: TransactionInstruction[] }> {
  const holder = new PublicKey(args.holder);
  const registry = new PublicKey(args.registry);
  const choice: VaultChoice =
    args.choice.kind === "off" ? { kind: "off" } : { kind: "vault", id: await vaultId(args.choice.keys), root: await rootAfterOpening(args.choice.keys) };
  const memo = vaultMemo(choice);
  return {
    memo,
    instructions: [
      SystemProgram.transfer({ fromPubkey: holder, toPubkey: registry, lamports: 0 }),
      new TransactionInstruction({
        programId: MEMO_PROGRAM_ID,
        keys: [{ pubkey: holder, isSigner: true, isWritable: false }],
        data: Buffer.from(memo, "utf8"),
      }),
    ],
  };
}

/**
 * Withdraw `lamports` to `receiver`, signed with the vault's current one-time
 * key and rotating it to the next. `log` records every key position signed so
 * no key signs twice (`memoryLog()` for a single process; persist your own
 * across processes). Send the instruction after `advanceComputeLimit()`.
 */
export async function withdraw(args: {
  keys: VaultKeys;
  wallet: WalletAccount;
  receiver: string;
  lamports: bigint;
  log: SignedLog;
  hint?: KeyPosition;
}) {
  const spent = await spendFromVault({ ...args, receiver: new PublicKey(args.receiver) });
  return { ...spent, address: walletAddress(args.wallet.id).address.toBase58() };
}
