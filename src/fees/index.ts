/**
 * `@postq/layer/fees`: the holders' share of a coin's creator fee, from the
 * claim to the plan of who is paid what.
 *
 * Phase 1 covers three steps, all read only or unsigned:
 *
 *   claim     pump's permissionless claim for a coin with a fee-sharing
 *             config: sweep the curve's fee, sweep PumpSwap's when there is
 *             any, then distribute to the recorded shareholders. Instructions
 *             only; the caller signs as payer and sends.
 *   snapshot  every token account of the coin with its exact u64 balance,
 *             summed per owner, minus the owners the caller excludes.
 *   plan      the distributable amount split pro rata by balance with floor
 *             division, shares under a per-holder floor carried on a ledger
 *             until they cross it, and the residue reported.
 *
 * Paying the plan (batched SOL transfers under spend caps, a write-ahead
 * journal, replay checks, vault routing) is phase 2: in the app it runs
 * through a money path that is not yet separable. Nothing here signs or sends.
 */
import { Connection, PublicKey, type TransactionInstruction } from "@solana/web3.js";

import { applyHolderFloor, proRataShares, type AccrualLedger, type Share } from "../vendor/fees/round";
import { readHolders, tokenProgramForMint } from "../vendor/pump/chain";
import { claimInstructions as pumpClaimInstructions, readClaimable as pumpReadClaimable, readShareholders as pumpReadShareholders } from "../vendor/pump/claim";
import type { VenueId } from "../venues";

export type { AccrualLedger, Share };
export { applyHolderFloor, proRataShares };

/** The pads whose claim this version builds. */
export const CLAIM_VENUES: readonly VenueId[] = ["pump"];

const connectionOf = (rpc: string | Connection): Connection => (typeof rpc === "string" ? new Connection(rpc, "confirmed") : rpc);

const key = (value: string, name: string): PublicKey => {
  try {
    return new PublicKey(value);
  } catch {
    throw new Error(`${name} is not an address: ${value}`);
  }
};

export type Claimable = { curve: bigint; amm: bigint; total: bigint };

/** What a pump coin's shareholders can claim now, by where it sits: on the curve, and on PumpSwap after graduation. */
export async function readClaimable(args: { venue: "pump"; rpc: string | Connection; mint: string }): Promise<Claimable> {
  return pumpReadClaimable(connectionOf(args.rpc), key(args.mint, "mint"));
}

/** The coin's shareholders in the order pump stored them, which is the order a claim must pass them. */
export async function readShareholders(args: { venue: "pump"; rpc: string | Connection; mint: string }): Promise<string[]> {
  return (await pumpReadShareholders(connectionOf(args.rpc), key(args.mint, "mint"))).map((holder) => holder.toBase58());
}

/**
 * The claim, as instructions. Anyone may send it and pump pays the recorded
 * shareholders, so the distributor receives its share whoever pays the fee.
 * `sweepAmm` adds PumpSwap's sweep; pass `claimable.amm > 0n`.
 */
export function claimInstructions(args: {
  venue: "pump";
  payer: string;
  mint: string;
  shareholders: readonly string[];
  sweepAmm: boolean;
}): TransactionInstruction[] {
  return pumpClaimInstructions({
    payer: key(args.payer, "payer"),
    mint: key(args.mint, "mint"),
    shareholders: args.shareholders.map((holder) => key(holder, "shareholder")),
    sweepAmm: args.sweepAmm,
  });
}

export type HolderSnapshot = {
  /** Owner to summed raw token balance. */
  balances: Map<string, bigint>;
  excluded: { owner: string; reason: "listed" | "off-curve" }[];
  tokenProgram: string;
};

/**
 * Who holds the coin now, by owner. One `getProgramAccounts` read over the
 * mint's token program; an RPC that cannot serve it throws rather than
 * guessing holders from recent trades.
 *
 * `exclude` is the integrator's list: the pool's own accounts, the
 * distributor, burn addresses, a locked allocation. Owners that are not on
 * the ed25519 curve (program-derived accounts: pools, vaults, curves) are
 * excluded too unless `keepOffCurve` is set, because nobody can sign for them.
 */
export async function snapshotHolders(args: {
  rpc: string | Connection;
  mint: string;
  exclude?: readonly string[];
  keepOffCurve?: boolean;
}): Promise<HolderSnapshot> {
  const connection = connectionOf(args.rpc);
  const mint = key(args.mint, "mint");
  const tokenProgram = await tokenProgramForMint(connection, mint);
  const listed = new Set(args.exclude ?? []);
  const balances = new Map<string, bigint>();
  const excluded = new Map<string, "listed" | "off-curve">();
  for (const holder of await readHolders(connection, mint, tokenProgram)) {
    const owner = holder.owner.toBase58();
    if (listed.has(owner)) excluded.set(owner, "listed");
    else if (!args.keepOffCurve && !PublicKey.isOnCurve(holder.owner.toBytes())) excluded.set(owner, "off-curve");
    else balances.set(owner, (balances.get(owner) ?? 0n) + holder.amount);
  }
  return { balances, excluded: [...excluded].map(([owner, reason]) => ({ owner, reason })), tokenProgram: tokenProgram.toBase58() };
}

export type PayoutPlan = {
  /** Who is paid this round and how much, floor carries included. */
  payouts: { owner: string; lamports: bigint }[];
  /** What floor division left over: carry it into the next round. */
  residue: bigint;
  /** The ledger to keep for the next round: shares still under the floor. */
  accrued: AccrualLedger;
  /** This round's shares that went onto the ledger instead of being paid. */
  heldBack: bigint;
  /** Sum of `payouts`. */
  totalLamports: bigint;
};

/**
 * The round as postq's crank computes it: `amountLamports` split pro rata by
 * `balances` (floor division, residue carried), then every share held to
 * `floorLamports` against the carried ledger. Pure: no RPC, no clock, the same
 * input always gives the same plan.
 *
 * What it does not decide, and phase 2 will: whether a destination wallet can
 * end the transfer rent exempt, and where a holder's memo or registered vault
 * redirects their share.
 */
export function planPayout(args: {
  amountLamports: bigint;
  balances: ReadonlyMap<string, bigint>;
  floorLamports?: bigint;
  accrued?: AccrualLedger;
}): PayoutPlan {
  if (args.amountLamports < 0n) throw new Error("amountLamports cannot be negative");
  const { shares, residue } = proRataShares(args.amountLamports, new Map(args.balances));
  const floored = applyHolderFloor({ shares, floorUnits: args.floorLamports ?? 0n, accrued: args.accrued ?? {} });
  const payouts = floored.payable.map((share) => ({ owner: share.owner, lamports: share.units }));
  return {
    payouts,
    residue,
    accrued: floored.accrued,
    heldBack: floored.heldBack,
    totalLamports: payouts.reduce((sum, payout) => sum + payout.lamports, 0n),
  };
}
