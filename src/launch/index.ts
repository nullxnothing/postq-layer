/**
 * `@postq/layer/launch`: build a coin's launch on a pad, with its creator-fee
 * split naming the integrator's own distributor.
 *
 * Phase 1 builds pump.fun. The two transactions are the ones postq's launch
 * route builds, from the same instruction builders (vendored unchanged in
 * ../vendor/launch): the coin, an optional first buy and an optional launch
 * fee in one transaction signed by the creator and the mint keypair; then
 * pump's fee-sharing config with the shareholder list written and the admin
 * revoked in the same instruction, signed by the creator alone.
 *
 * Nothing here holds a key, signs or sends. Every address comes in as an
 * argument; none is read from the environment.
 */
import {
  AddressLookupTableAccount,
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { OnlinePumpSdk } from "@pump-fun/pump-sdk";

import { lookupTableCandidates, type PumpFeeRecipients } from "../vendor/launch/alt";
import { launchInstructions } from "../vendor/launch/instructions";
import {
  assertShareholders,
  createFeeSharingConfigIx,
  encodeShareholders,
  MAX_SHAREHOLDERS,
  sharingConfigPda,
  updateFeeSharesV2Ix,
  type Shareholder,
} from "../vendor/launch/pump";
import { assertLaunchStrings, PUMP_STRING_LIMITS } from "../vendor/launch/strings";
import type { VenueId } from "../venues";

export { PUMP_STRING_LIMITS };
export { assertShareholders, createFeeSharingConfigIx, encodeShareholders, lookupTableCandidates, MAX_SHAREHOLDERS, updateFeeSharesV2Ix };
export type { PumpFeeRecipients, Shareholder };

/** The pads `buildLaunch` builds in this version. */
export const LAUNCH_VENUES: readonly VenueId[] = ["pump"];

/** A pad this version does not build yet, with the reason. */
export class LaunchVenueUnsupported extends Error {
  constructor(readonly venue: string) {
    super(
      `${venue}: not built by @postq/layer yet. Its builder in the app fixes the fee claimer to postq's own wallets, ` +
        "so it cannot take an integrator's distributor without a change to that builder (phase 2).",
    );
    this.name = "LaunchVenueUnsupported";
  }
}

export type CoinStrings = { name: string; symbol: string; uri: string };

export type LaunchSplit = {
  /** The distributor's share of the creator fee, in basis points. */
  distributorBps: number;
  /** The launching wallet's own share. */
  creatorBps: number;
  /** An optional third shareholder, such as the integrator's treasury. */
  treasury?: { address: string; bps: number };
};

export type BuildLaunchArgs = {
  venue: VenueId;
  coin: CoinStrings;
  /** The wallet that launches and signs, base58. */
  creator: string;
  /** The coin's mint: the public key of a keypair the caller made and keeps. */
  mint: string;
  /** Who receives the holders' share of the creator fee, base58. */
  distributor: string;
  split: LaunchSplit;
  /** An RPC URL or a web3.js Connection. Read only: blockhash, rent, pump's global. */
  rpc: string | Connection;
  /** Lamports the creator buys in the launch transaction itself. */
  firstBuyLamports?: bigint | number;
  /** The integrator's own launch fee, appended last so a launch that fails earlier never pays it. */
  launchFee?: { to: string; lamports: bigint | number };
  /** An existing address lookup table to compile against. */
  lookupTable?: string;
  /** A blockhash to compile with; read from the cluster when absent. */
  blockhash?: string;
};

export type BuiltTransaction = {
  /** The unsigned v0 transaction, base64. Null when the message does not fit a packet. */
  transaction: string | null;
  messageBytes: number | null;
  /** 1,232 bytes less the signatures: 1,103 for two signers, 1,167 for one. */
  ceilingBytes: number;
  signatures: number;
  fits: boolean;
};

export type LaunchBuild = {
  venue: "pump";
  mint: string;
  sharingConfig: string;
  /** In the order pump stores them, which is the order a claim passes them back. */
  shareholders: { address: string; bps: number; role: "distributor" | "treasury" | "creator" }[];
  /** Signed by the creator and the mint keypair. */
  launch: BuiltTransaction;
  /** Signed by the creator, sent only after the launch confirms. */
  split: BuiltTransaction;
  instructions: { launch: TransactionInstruction[]; split: TransactionInstruction[] };
  rentTopUpLamports: number;
  mintLength: number;
  /** Every account the two transactions name that is not a signer: what a lookup table for this deployment should hold. */
  lookupCandidates: string[];
};

/** A packet holds 1,232 bytes, one byte of count and 64 per signature included. */
export const messageCeiling = (signatures: number): number => 1_232 - (1 + signatures * 64);

export const toConnection = (rpc: string | Connection): Connection =>
  typeof rpc === "string" ? new Connection(rpc, "confirmed") : rpc;

const address = (value: string, name: string): PublicKey => {
  try {
    return new PublicKey(value);
  } catch {
    throw new Error(`${name} is not an address: ${value}`);
  }
};

/** The shareholder list as postq's route orders it: distributor, treasury, creator. */
export function launchShareholders(args: { creator: string; distributor: string; split: LaunchSplit }): LaunchBuild["shareholders"] {
  const { creator, distributor, split } = args;
  if (creator === distributor || creator === split.treasury?.address) {
    throw new Error("the launching wallet cannot also be the distributor or the treasury");
  }
  const list: LaunchBuild["shareholders"] = [{ address: distributor, bps: split.distributorBps, role: "distributor" }];
  if (split.treasury) list.push({ address: split.treasury.address, bps: split.treasury.bps, role: "treasury" });
  list.push({ address: creator, bps: split.creatorBps, role: "creator" });
  assertShareholders(list.map((entry) => ({ address: address(entry.address, entry.role), shareBps: entry.bps })));
  return list;
}

/**
 * Build a launch. Throws `LaunchVenueUnsupported` for a pad this version does
 * not build, and a plain Error for anything the chain would refuse anyway
 * (strings over pump's limits, a split that does not total 10,000 bps).
 */
export async function buildLaunch(args: BuildLaunchArgs): Promise<LaunchBuild> {
  if (args.venue !== "pump") throw new LaunchVenueUnsupported(args.venue);
  assertLaunchStrings(args.coin);

  const connection = toConnection(args.rpc);
  const creator = address(args.creator, "creator");
  const mint = address(args.mint, "mint");
  const shareholders = launchShareholders(args);
  const holders: Shareholder[] = shareholders.map((entry) => ({ address: new PublicKey(entry.address), shareBps: entry.bps }));

  const firstBuyLamports = Number(args.firstBuyLamports ?? 0);
  if (!Number.isSafeInteger(firstBuyLamports) || firstBuyLamports < 0) throw new Error("firstBuyLamports must be a whole number of lamports");
  const online = new OnlinePumpSdk(connection);
  // pump's global is read only for a first buy: its fee recipients and curve
  // terms price the buy. Without one the builder never touches it.
  const global = firstBuyLamports > 0 ? ((await online.fetchGlobal()) as unknown as PumpFeeRecipients) : (null as unknown as PumpFeeRecipients);

  const { launchList, splitList, rentTopUpLamports, mintLength } = await launchInstructions({
    config: { shape: "create_v2" },
    connection,
    creator,
    mint,
    body: args.coin,
    shareholders: holders,
    online,
    global,
    firstBuyLamports,
    feeLamports: 0,
  });
  if (args.launchFee) {
    const lamports = Number(args.launchFee.lamports);
    if (!Number.isSafeInteger(lamports) || lamports < 0) throw new Error("launchFee.lamports must be a whole number of lamports");
    if (lamports > 0) launchList.push(SystemProgram.transfer({ fromPubkey: creator, toPubkey: address(args.launchFee.to, "launchFee.to"), lamports }));
  }

  const tables: AddressLookupTableAccount[] = [];
  if (args.lookupTable) {
    const key = address(args.lookupTable, "lookupTable");
    const { value } = await connection.getAddressLookupTable(key);
    if (!value) throw new Error(`the lookup table ${key.toBase58()} is not on this cluster`);
    tables.push(value);
  }
  const blockhash = args.blockhash ?? (await connection.getLatestBlockhash("confirmed")).blockhash;

  const compile = (list: TransactionInstruction[], signatures: number): BuiltTransaction => {
    const message = new TransactionMessage({ payerKey: creator, recentBlockhash: blockhash, instructions: list }).compileToV0Message(tables);
    let messageBytes: number | null = null;
    try {
      messageBytes = message.serialize().length;
    } catch {
      messageBytes = null;
    }
    const ceilingBytes = messageCeiling(signatures);
    const fits = messageBytes !== null && messageBytes <= ceilingBytes;
    const transaction = fits ? Buffer.from(new VersionedTransaction(message).serialize()).toString("base64") : null;
    return { transaction, messageBytes, ceilingBytes, signatures, fits };
  };

  return {
    venue: "pump",
    mint: mint.toBase58(),
    sharingConfig: sharingConfigPda(mint).toBase58(),
    shareholders,
    launch: compile(launchList, 2),
    split: compile(splitList, 1),
    instructions: { launch: launchList, split: splitList },
    rentTopUpLamports,
    mintLength,
    lookupCandidates: lookupTableCandidates({
      accounts: [...launchList, ...splitList].flatMap((item) => [item.programId, ...item.keys.map((key) => key.pubkey)]),
      signers: [creator, mint],
      global: firstBuyLamports > 0 ? global : null,
    }),
  };
}


/**
 * Simulate a built transaction without signatures, for what it would do. Read
 * only: `sigVerify` off and the blockhash replaced, so nothing is signed or sent.
 */
export async function simulateUnsigned(rpc: string | Connection, base64: string) {
  const connection = toConnection(rpc);
  const transaction = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const { value } = await connection.simulateTransaction(transaction, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  return { err: value.err, logs: value.logs ?? [], unitsConsumed: value.unitsConsumed ?? null };
}
