/**
 * The winterwallet program as postq calls it: addresses, account layout and
 * instruction bytes. Every encoder here is pinned to the program's own golden
 * fixtures (copied from blueshift-gg/winterwallet at
 * 672fc67) in the app's tests, and was exercised against the deployed
 * bytecode on a mainnet fork.
 *
 * Program: winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa, deployed and upgradeable
 * by 21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT, which postq does not hold.
 * What that authority means is in the package README.
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";

import { SIGNATURE_LEN } from "./wots";

export const WINTERWALLET_PROGRAM_ID = new PublicKey("winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa");
/** Who can replace the program today. Read again before every round (registry.ts). */
export const WINTERWALLET_UPGRADE_AUTHORITY = new PublicKey("21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT");

const SEED = new TextEncoder().encode("winterwallet");

export const DISCRIMINATOR = { initialize: 0, advance: 1, withdraw: 2, close: 3 } as const;

/** id (32) + root (32) + bump (1). */
export const WALLET_ACCOUNT_LEN = 65;

/** The client's own default; a spend is measured on a mainnet fork. */
export const ADVANCE_COMPUTE_UNIT_LIMIT = 800_000;

/** The program's limits on what one Advance may carry. */
const MAX_PASSTHROUGH_ACCOUNTS = 128;
const MAX_CPI_INSTRUCTION_ACCOUNTS = 16;

export function walletAddress(id: Uint8Array): { address: PublicKey; bump: number } {
  if (id.length !== 32) throw new Error("a vault id is 32 bytes");
  const [address, bump] = PublicKey.findProgramAddressSync([SEED, id], WINTERWALLET_PROGRAM_ID);
  return { address, bump };
}

export type WalletAccount = { id: Uint8Array; root: Uint8Array; bump: number };

/** The stored wallet, or null when the bytes are not a winterwallet account. */
export function decodeWallet(account: { owner: PublicKey; data: Uint8Array } | null): WalletAccount | null {
  if (!account || !account.owner.equals(WINTERWALLET_PROGRAM_ID)) return null;
  if (account.data.length !== WALLET_ACCOUNT_LEN) return null;
  return {
    id: Uint8Array.from(account.data.subarray(0, 32)),
    root: Uint8Array.from(account.data.subarray(32, 64)),
    bump: account.data[64]!,
  };
}

function bytes32(value: Uint8Array, what: string): Uint8Array {
  if (value.length !== 32) throw new Error(`${what} is 32 bytes`);
  return value;
}

function signature(value: Uint8Array): Uint8Array {
  if (value.length !== SIGNATURE_LEN) throw new Error(`a signature is ${SIGNATURE_LEN} bytes`);
  return value;
}

/**
 * The crank's payout into a vault: a plain system transfer. A winterwallet
 * account is program-owned, and anyone may credit any account, so no vault
 * instruction is needed and nothing about the payout reveals a key.
 */
export const depositInstruction = (from: PublicKey, vault: PublicKey, lamports: bigint): TransactionInstruction =>
  SystemProgram.transfer({ fromPubkey: from, toPubkey: vault, lamports });

/** Accounts: payer (signer, writable), wallet PDA (writable), system program. */
export function initializeInstruction(args: {
  payer: PublicKey;
  id: Uint8Array;
  signature: Uint8Array;
  nextRoot: Uint8Array;
}): TransactionInstruction {
  const data = new Uint8Array(1 + SIGNATURE_LEN + 32);
  data[0] = DISCRIMINATOR.initialize;
  data.set(signature(args.signature), 1);
  data.set(bytes32(args.nextRoot, "a root"), 1 + SIGNATURE_LEN);
  return new TransactionInstruction({
    programId: WINTERWALLET_PROGRAM_ID,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: walletAddress(args.id).address, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

/** Inner Withdraw, only ever carried by an Advance. */
export function withdrawInner(wallet: PublicKey, receiver: PublicKey, lamports: bigint): TransactionInstruction {
  if (lamports <= 0n || lamports >= 1n << 64n) throw new Error("withdraw lamports out of range");
  const data = Buffer.alloc(9);
  data[0] = DISCRIMINATOR.withdraw;
  data.writeBigUInt64LE(lamports, 1);
  return new TransactionInstruction({
    programId: WINTERWALLET_PROGRAM_ID,
    keys: [
      { pubkey: wallet, isSigner: false, isWritable: true },
      { pubkey: receiver, isSigner: false, isWritable: true },
    ],
    data,
  });
}

/** Inner Close: every lamport to `receiver`, the account torn down. Only ever carried by an Advance. */
export function closeInner(wallet: PublicKey, receiver: PublicKey): TransactionInstruction {
  if (wallet.equals(receiver)) throw new Error("closing a wallet into itself destroys its lamports");
  return new TransactionInstruction({
    programId: WINTERWALLET_PROGRAM_ID,
    keys: [
      { pubkey: wallet, isSigner: false, isWritable: true },
      { pubkey: receiver, isSigner: false, isWritable: true },
    ],
    data: Buffer.from([DISCRIMINATOR.close]),
  });
}

export type AdvancePlan = {
  wallet: PublicKey;
  /** The accounts after the wallet, in order: each inner program, then its accounts. */
  passthrough: AccountMeta[];
  payload: Uint8Array;
};

/**
 * The payload and account list an Advance carries, built together so they
 * cannot drift: for each inner instruction its program then its accounts,
 * and `u8 count, (u8 accounts, u16 len, data)*`. Signer flags are dropped; the
 * program promotes the wallet itself.
 */
export function planAdvance(wallet: PublicKey, inner: readonly TransactionInstruction[]): AdvancePlan {
  if (inner.length === 0 || inner.length > 255) throw new Error("an Advance carries 1 to 255 instructions");
  const passthrough: AccountMeta[] = [];
  const chunks: number[] = [inner.length];
  for (const ix of inner) {
    if (ix.keys.length > MAX_CPI_INSTRUCTION_ACCOUNTS) throw new Error("an inner instruction carries at most 16 accounts");
    if (ix.data.length > 0xffff) throw new Error("inner instruction data too long");
    passthrough.push({ pubkey: ix.programId, isSigner: false, isWritable: false });
    for (const key of ix.keys) passthrough.push({ pubkey: key.pubkey, isSigner: false, isWritable: key.isWritable });
    chunks.push(ix.keys.length, ix.data.length & 0xff, ix.data.length >> 8, ...ix.data);
  }
  if (passthrough.length > MAX_PASSTHROUGH_ACCOUNTS) throw new Error("an Advance carries at most 128 accounts");
  return { wallet, passthrough, payload: Uint8Array.from(chunks) };
}

/** The 32-byte addresses the Advance signature covers, in order. */
export const planAccounts = (plan: AdvancePlan): Uint8Array[] => plan.passthrough.map((meta) => meta.pubkey.toBytes());

export function advanceInstruction(plan: AdvancePlan, sig: Uint8Array, newRoot: Uint8Array): TransactionInstruction {
  const data = new Uint8Array(1 + SIGNATURE_LEN + 32 + plan.payload.length);
  data[0] = DISCRIMINATOR.advance;
  data.set(signature(sig), 1);
  data.set(bytes32(newRoot, "a root"), 1 + SIGNATURE_LEN);
  data.set(plan.payload, 1 + SIGNATURE_LEN + 32);
  return new TransactionInstruction({
    programId: WINTERWALLET_PROGRAM_ID,
    keys: [{ pubkey: plan.wallet, isSigner: false, isWritable: true }, ...plan.passthrough],
    data: Buffer.from(data),
  });
}

/** The compute limit an Advance transaction is sent under. */
export const advanceComputeLimit = (units = ADVANCE_COMPUTE_UNIT_LIMIT): TransactionInstruction =>
  ComputeBudgetProgram.setComputeUnitLimit({ units });
