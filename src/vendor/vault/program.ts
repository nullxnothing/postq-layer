/**
 * The vault program as postq calls it: addresses, account layout and
 * instruction bytes. Both programs in ./profile share this layout; they differ
 * in the program id and the signature length.
 *
 * winterwallet's encoders are pinned to its golden fixtures (copied from
 * blueshift-gg/winterwallet at 672fc67) in the app's tests and were exercised
 * against the deployed bytecode on a mainnet fork. postq's program is pinned to
 * the signing session its own Rust client generates (test/vault.test.ts).
 *
 * winterwallet (winter5v...CQCa) is deployed and upgradeable by
 * 21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT, which postq does not hold.
 * postq's program (postqV...Kg3) is not deployed yet and is meant to have no
 * upgrade authority. The package README has both.
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";

import { signatureLength, WINTERWALLET, type VaultProgram } from "./profile";

export const WINTERWALLET_PROGRAM_ID = WINTERWALLET.programId;
/** Who can replace winterwallet today. Read again before every round (registry.ts). */
export const WINTERWALLET_UPGRADE_AUTHORITY = WINTERWALLET.upgradeAuthority!;

const SEED = new TextEncoder().encode("winterwallet");

export const DISCRIMINATOR = { initialize: 0, advance: 1, withdraw: 2, close: 3 } as const;

/** id (32) + root (32) + bump (1). */
export const WALLET_ACCOUNT_LEN = 65;

/** winterwallet's client default; a program's own is on its profile. */
export const ADVANCE_COMPUTE_UNIT_LIMIT = WINTERWALLET.advanceComputeUnits;

/** The program's limits on what one Advance may carry. */
const MAX_PASSTHROUGH_ACCOUNTS = 128;
const MAX_CPI_INSTRUCTION_ACCOUNTS = 16;

export function walletAddress(id: Uint8Array, program: VaultProgram = WINTERWALLET): { address: PublicKey; bump: number } {
  if (id.length !== 32) throw new Error("a vault id is 32 bytes");
  const [address, bump] = PublicKey.findProgramAddressSync([SEED, id], program.programId);
  return { address, bump };
}

export type WalletAccount = { id: Uint8Array; root: Uint8Array; bump: number };

/** The stored wallet, or null when the bytes are not this program's wallet account. */
export function decodeWallet(
  account: { owner: PublicKey; data: Uint8Array } | null,
  program: VaultProgram = WINTERWALLET,
): WalletAccount | null {
  if (!account || !account.owner.equals(program.programId)) return null;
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

function signature(value: Uint8Array, program: VaultProgram): Uint8Array {
  const length = signatureLength(program);
  if (value.length !== length) throw new Error(`a ${program.name} signature is ${length} bytes`);
  return value;
}

/**
 * The crank's payout into a vault: a plain system transfer. A vault account
 * is program-owned, and anyone may credit any account, so no vault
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
  program?: VaultProgram;
}): TransactionInstruction {
  const program = args.program ?? WINTERWALLET;
  const length = signatureLength(program);
  const data = new Uint8Array(1 + length + 32);
  data[0] = DISCRIMINATOR.initialize;
  data.set(signature(args.signature, program), 1);
  data.set(bytes32(args.nextRoot, "a root"), 1 + length);
  return new TransactionInstruction({
    programId: program.programId,
    keys: [
      { pubkey: args.payer, isSigner: true, isWritable: true },
      { pubkey: walletAddress(args.id, program).address, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

/** Inner Withdraw, only ever carried by an Advance. */
export function withdrawInner(
  wallet: PublicKey,
  receiver: PublicKey,
  lamports: bigint,
  program: VaultProgram = WINTERWALLET,
): TransactionInstruction {
  if (lamports <= 0n || lamports >= 1n << 64n) throw new Error("withdraw lamports out of range");
  const data = Buffer.alloc(9);
  data[0] = DISCRIMINATOR.withdraw;
  data.writeBigUInt64LE(lamports, 1);
  return new TransactionInstruction({
    programId: program.programId,
    keys: [
      { pubkey: wallet, isSigner: false, isWritable: true },
      { pubkey: receiver, isSigner: false, isWritable: true },
    ],
    data,
  });
}

/** Inner Close: every lamport to `receiver`, the account torn down. Only ever carried by an Advance. */
export function closeInner(wallet: PublicKey, receiver: PublicKey, program: VaultProgram = WINTERWALLET): TransactionInstruction {
  if (wallet.equals(receiver)) throw new Error("closing a wallet into itself destroys its lamports");
  return new TransactionInstruction({
    programId: program.programId,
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

export function advanceInstruction(
  plan: AdvancePlan,
  sig: Uint8Array,
  newRoot: Uint8Array,
  program: VaultProgram = WINTERWALLET,
): TransactionInstruction {
  const length = signatureLength(program);
  const data = new Uint8Array(1 + length + 32 + plan.payload.length);
  data[0] = DISCRIMINATOR.advance;
  data.set(signature(sig, program), 1);
  data.set(bytes32(newRoot, "a root"), 1 + length);
  data.set(plan.payload, 1 + length + 32);
  return new TransactionInstruction({
    programId: program.programId,
    keys: [{ pubkey: plan.wallet, isSigner: false, isWritable: true }, ...plan.passthrough],
    data: Buffer.from(data),
  });
}

/** The compute limit an Advance transaction is sent under. */
export const advanceComputeLimit = (units = ADVANCE_COMPUTE_UNIT_LIMIT): TransactionInstruction =>
  ComputeBudgetProgram.setComputeUnitLimit({ units });
