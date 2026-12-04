/**
 * Reading and claiming a coin's pump creator fees.
 *
 * The shareholders are read from the coin's own SharingConfig rather than
 * assumed, so this works unchanged for a launcher coin that splits three ways
 * and for POS, whose only shareholder is the pot at 100%.
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import {
  distributeCreatorFeesV2Ix,
  sweepCreatorFeeIx,
  transferCreatorFeesToPumpV2Ix,
} from "./instructions";
import {
  ammCoinCreatorVaultAuthorityPda,
  decodeSharingConfig,
  pumpCreatorVaultPda,
  sharingConfigPda,
  WSOL_MINT,
} from "./lib";

/** Enough for the sweep plus the distribute; measured at 73,289 on mainnet. */
const CLAIM_COMPUTE_UNITS = 200_000;

export type Claimable = {
  /** Lamports in the bonding-curve creator vault, above its rent floor. */
  curve: bigint;
  /** wSOL accrued on PumpSwap, which `distribute` cannot see on its own. */
  amm: bigint;
  total: bigint;
};

export const ammVaultAta = (mint: PublicKey): PublicKey =>
  getAssociatedTokenAddressSync(
    WSOL_MINT,
    ammCoinCreatorVaultAuthorityPda(sharingConfigPda(mint)),
    true,
  );

/**
 * What is sitting unclaimed, split by venue.
 *
 * The two are read separately because only the curve side is reachable by
 * `distribute` alone; the AMM side needs the sweep first, and knowing which is
 * which is what lets a pass skip the sweep when there is nothing to sweep.
 */
export async function readClaimable(conn: Connection, mint: PublicKey): Promise<Claimable> {
  const vault = pumpCreatorVaultPda(sharingConfigPda(mint));
  const [vaultInfo, rentFloor] = await Promise.all([
    conn.getAccountInfo(vault),
    conn.getMinimumBalanceForRentExemption(0),
  ]);

  const held = vaultInfo ? BigInt(vaultInfo.lamports) : 0n;
  const floor = BigInt(rentFloor);
  const curve = held > floor ? held - floor : 0n;

  const amm = await conn.getTokenAccountBalance(ammVaultAta(mint)).catch(() => null);
  const ammLamports = amm ? BigInt(amm.value.amount) : 0n;

  return { curve, amm: ammLamports, total: curve + ammLamports };
}

/** The coin's shareholders, in the order pump stored them. */
export async function readShareholders(conn: Connection, mint: PublicKey): Promise<PublicKey[]> {
  const info = await conn.getAccountInfo(sharingConfigPda(mint));
  if (!info) throw new Error(`no sharing config for ${mint.toBase58()}`);
  return decodeSharingConfig(Buffer.from(info.data)).shareholders.map((s) => s.address);
}

export function claimInstructions(args: {
  payer: PublicKey;
  mint: PublicKey;
  shareholders: PublicKey[];
  sweepAmm: boolean;
}): TransactionInstruction[] {
  const { payer, mint, shareholders, sweepAmm } = args;
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: CLAIM_COMPUTE_UNITS }),
    // The curve's accrued fee into the vault, always: distribute refuses
    // with 6095 while any is left on the curve, and an empty sweep is free
    // of effect.
    sweepCreatorFeeIx({ payer, mint }),
    ...(sweepAmm ? [transferCreatorFeesToPumpV2Ix({ payer, mint })] : []),
    distributeCreatorFeesV2Ix({ payer, mint, shareholders }),
  ];
}

export type ClaimResult =
  | { kind: "claimed"; signature: string }
  | { kind: "failed"; error: string };

/**
 * Simulates before sending, so a pass that would fail costs nothing. Both
 * instructions are permissionless cranks that pay the recorded shareholders, so
 * the worst a broken caller does is waste its own fee.
 */
export async function sendClaim(
  conn: Connection,
  payer: Keypair,
  instructions: TransactionInstruction[],
): Promise<ClaimResult> {
  try {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: blockhash,
        instructions,
      }).compileToV0Message(),
    );
    tx.sign([payer]);

    const sim = await conn.simulateTransaction(tx, { commitment: "confirmed" });
    if (sim.value.err) {
      const line = (sim.value.logs ?? []).filter((l) => l.includes("failed")).at(-1);
      return { kind: "failed", error: line ?? JSON.stringify(sim.value.err) };
    }

    // Preflight must run at the same commitment the blockhash came from; a
    // finalized-commitment connection otherwise rejects it as "Blockhash not found".
    const signature = await conn.sendTransaction(tx, { maxRetries: 5, preflightCommitment: "confirmed" });
    const done = await conn.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      "confirmed",
    );
    if (done.value.err) {
      return { kind: "failed", error: `confirmed with error: ${JSON.stringify(done.value.err)}` };
    }
    return { kind: "claimed", signature };
  } catch (error) {
    return { kind: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}
