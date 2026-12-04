/**
 * Pump's creator-fee primitives: program constants, the vault PDA derivations
 * on both venues, the two permissionless collect instructions and the split
 * arithmetic. Nothing here touches the network, which is what lets
 * pump-fees.test.ts pin all of it down offline.
 *
 * Discriminators and account orders are transcribed from the official Anchor
 * IDLs (pump and pump_amm). If
 * pump ships a breaking change, the fixture tests fail before mainnet does.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

export const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const PUMP_AMM_PROGRAM_ID = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
export const WSOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");

export const COLLECT_CREATOR_FEE_DISCRIMINATOR = Buffer.from([20, 22, 86, 123, 198, 28, 219, 132]);
export const COLLECT_COIN_CREATOR_FEE_DISCRIMINATOR = Buffer.from([160, 57, 89, 42, 181, 139, 43, 66]);

// The two programs spell the seed differently: pump uses a dash, PumpSwap an
// underscore. Both derive from the creator, not the mint, so one claim per
// venue covers every coin the wallet created.
const PUMP_CREATOR_VAULT_SEED = Buffer.from("creator-vault");
const AMM_CREATOR_VAULT_SEED = Buffer.from("creator_vault");
const EVENT_AUTHORITY_SEED = Buffer.from("__event_authority");

export const creatorVaultPda = (creator: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([PUMP_CREATOR_VAULT_SEED, creator.toBuffer()], PUMP_PROGRAM_ID)[0];

export const coinCreatorVaultAuthorityPda = (creator: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([AMM_CREATOR_VAULT_SEED, creator.toBuffer()], PUMP_AMM_PROGRAM_ID)[0];

export const eventAuthorityPda = (program: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([EVENT_AUTHORITY_SEED], program)[0];

/** Where PumpSwap accrues the creator's fees: the vault authority's wSOL ATA. */
export const coinCreatorVaultAta = (creator: PublicKey): PublicKey =>
  getAssociatedTokenAddressSync(WSOL_MINT, coinCreatorVaultAuthorityPda(creator), true);

/** Where collect_coin_creator_fee pays out: the creator's own wSOL ATA. */
export const creatorWsolAta = (creator: PublicKey): PublicKey =>
  getAssociatedTokenAddressSync(WSOL_MINT, creator);

/**
 * pump collect_creator_fee: creator_vault SOL to the creator system account.
 * No account signs; the instruction is a permissionless crank and only the
 * transaction fee payer matters.
 */
export function collectCreatorFeeIx(creator: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PUMP_PROGRAM_ID,
    keys: [
      { pubkey: creator, isSigner: false, isWritable: true },
      { pubkey: creatorVaultPda(creator), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: eventAuthorityPda(PUMP_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: PUMP_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: COLLECT_CREATOR_FEE_DISCRIMINATOR,
  });
}

/**
 * PumpSwap collect_coin_creator_fee: vault ATA wSOL to the creator's wSOL ATA.
 * Also permissionless. The creator ATA must exist first, which is why the
 * sweep wraps this in a create-idempotent / collect / close sandwich.
 */
export function collectCoinCreatorFeeIx(creator: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PUMP_AMM_PROGRAM_ID,
    keys: [
      { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: creator, isSigner: false, isWritable: false },
      { pubkey: coinCreatorVaultAuthorityPda(creator), isSigner: false, isWritable: false },
      { pubkey: coinCreatorVaultAta(creator), isSigner: false, isWritable: true },
      { pubkey: creatorWsolAta(creator), isSigner: false, isWritable: true },
      { pubkey: eventAuthorityPda(PUMP_AMM_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: PUMP_AMM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: COLLECT_COIN_CREATOR_FEE_DISCRIMINATOR,
  });
}

export const BPS_DENOMINATOR = 10_000n;

export type Split = { pot: bigint; kept: bigint };

/** Floor division favors the kept side by at most one lamport, so pot + kept
 * always equals the total and the transfer can never overdraw the claim. */
export function splitPot(totalLamports: bigint, potShareBps: number): Split {
  if (!Number.isInteger(potShareBps) || potShareBps < 0 || potShareBps > 10_000) {
    throw new Error(`potShareBps must be an integer in [0, 10000], got ${potShareBps}`);
  }
  if (totalLamports < 0n) throw new Error("totalLamports must not be negative");
  const pot = (totalLamports * BigInt(potShareBps)) / BPS_DENOMINATOR;
  return { pot, kept: totalLamports - pot };
}

/** The vault PDA has to stay rent exempt, so only the excess is claimable. */
export function claimableLamports(vaultLamports: bigint, rentExemptMinimum: bigint): bigint {
  return vaultLamports > rentExemptMinimum ? vaultLamports - rentExemptMinimum : 0n;
}

export const formatSol = (lamports: bigint): string =>
  `${(Number(lamports) / 1e9).toFixed(9)} SOL`;
