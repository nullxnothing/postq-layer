/**
 * Shape of a launcher coin: the addresses pump derives for it, the three-way
 * reward split the protocol writes into pump's own fee-sharing config, and the
 * decoder for that config. Nothing here touches the network.
 *
 * The split is not enforced by us. `update_fee_shares_v2` writes it into the
 * coin's SharingConfig and sets `admin_revoked = true` in the same instruction,
 * after which pump refuses any further edit (error 6009
 * SharingConfigAdminRevoked, 6024 FeeSharesAlreadyUpdated). Pump then pays the
 * shareholders itself out of `distribute_creator_fees_v2`. Our only job is to
 * hand it a valid list once.
 *
 * Sources: pump's published pump_fees IDL (types, errors),
 * pump-public-docs docs/instructions/CREATOR_FEE_SHARING.md (lifecycle), and a
 * read-only decode of live mainnet SharingConfig accounts for the byte layout.
 */
import { PublicKey } from "@solana/web3.js";

import { BPS_DENOMINATOR, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID } from "./pump-fees";

export { BPS_DENOMINATOR, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, WSOL_MINT, eventAuthorityPda, formatSol } from "./pump-fees";

export const PUMP_FEES_PROGRAM_ID = new PublicKey("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
export const MPL_TOKEN_METADATA_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

const GLOBAL_SEED = Buffer.from("global");
const BONDING_CURVE_SEED = Buffer.from("bonding-curve");
const SHARING_CONFIG_SEED = Buffer.from("sharing-config");
const PUMP_CREATOR_VAULT_SEED = Buffer.from("creator-vault");
const AMM_CREATOR_VAULT_SEED = Buffer.from("creator_vault");
const METADATA_SEED = Buffer.from("metadata");
const MINT_AUTHORITY_SEED = Buffer.from("mint-authority");

const pda = (seeds: (Buffer | Uint8Array)[], program: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync(seeds, program)[0];

export const pumpGlobalPda = (): PublicKey => pda([GLOBAL_SEED], PUMP_PROGRAM_ID);
export const pumpMintAuthorityPda = (): PublicKey => pda([MINT_AUTHORITY_SEED], PUMP_PROGRAM_ID);
export const bondingCurvePda = (mint: PublicKey): PublicKey =>
  pda([BONDING_CURVE_SEED, mint.toBuffer()], PUMP_PROGRAM_ID);
export const metaplexMetadataPda = (mint: PublicKey): PublicKey =>
  pda([METADATA_SEED, MPL_TOKEN_METADATA_ID.toBuffer(), mint.toBuffer()], MPL_TOKEN_METADATA_ID);

/** One config per coin, and the coin's creator vault is re-keyed onto it. */
export const sharingConfigPda = (mint: PublicKey): PublicKey =>
  pda([SHARING_CONFIG_SEED, mint.toBuffer()], PUMP_FEES_PROGRAM_ID);

/** After migration `bonding_curve.creator == sharing_config`, so the vault the
 * fees land in is seeded by the config, not by any wallet. */
export const pumpCreatorVaultPda = (coinCreator: PublicKey): PublicKey =>
  pda([PUMP_CREATOR_VAULT_SEED, coinCreator.toBuffer()], PUMP_PROGRAM_ID);

export const ammCoinCreatorVaultAuthorityPda = (coinCreator: PublicKey): PublicKey =>
  pda([AMM_CREATOR_VAULT_SEED, coinCreator.toBuffer()], PUMP_AMM_PROGRAM_ID);

// The product's promise, in basis points. Pump requires the three to total
// exactly 10_000 and rejects a zero share, so these are not tunable knobs.
export const HOLDER_SHARE_BPS = 7500;
export const POT_SHARE_BPS = 1500;
export const PROTOCOL_SHARE_BPS = 1000;

export const MAX_SHAREHOLDERS = 10;

export type Shareholder = { address: PublicKey; shareBps: number };

/**
 * The exact list handed to `update_fee_shares_v2`, in the order pump will store
 * and later expect as remaining accounts. Every rule enforced here is one pump
 * enforces too, so a bad list fails locally instead of costing a transaction.
 */
export function buildShareholders(args: {
  distribution: PublicKey;
  pot: PublicKey;
  protocol: PublicKey;
}): Shareholder[] {
  const shareholders: Shareholder[] = [
    { address: args.distribution, shareBps: HOLDER_SHARE_BPS },
    { address: args.pot, shareBps: POT_SHARE_BPS },
    { address: args.protocol, shareBps: PROTOCOL_SHARE_BPS },
  ];
  assertValidShareholders(shareholders);
  return shareholders;
}

/** Mirrors pump_fees errors 6010, 6011, 6012, 6014 and 6017. */
export function assertValidShareholders(shareholders: Shareholder[]): void {
  if (shareholders.length === 0) throw new Error("no shareholders");
  if (shareholders.length > MAX_SHAREHOLDERS) {
    throw new Error(`too many shareholders: ${shareholders.length} > ${MAX_SHAREHOLDERS}`);
  }
  let total = 0;
  const seen = new Set<string>();
  for (const { address, shareBps } of shareholders) {
    if (!Number.isInteger(shareBps) || shareBps <= 0) {
      throw new Error(`shareholder ${address.toBase58()} has a non-positive share`);
    }
    if (seen.has(address.toBase58())) {
      throw new Error(`duplicate shareholder ${address.toBase58()}`);
    }
    seen.add(address.toBase58());
    total += shareBps;
  }
  if (total !== Number(BPS_DENOMINATOR)) {
    throw new Error(`shares total ${total} bps, must total ${BPS_DENOMINATOR}`);
  }
}

export type ClaimSplit = {
  holders: bigint;
  pot: bigint;
  protocol: bigint;
  /** Lamports floor division leaves behind. Pump's own rounding is
   * authoritative; this is a prediction, so the residue is reported rather
   * than silently assigned to one of the three. */
  unallocated: bigint;
};

/** What the 75/15/10 split does to a claim, for logging and for reconciling
 * against what actually landed. Pump performs the real division on chain. */
export function predictSplit(totalLamports: bigint): ClaimSplit {
  if (totalLamports < 0n) throw new Error("totalLamports must not be negative");
  const share = (bps: number): bigint => (totalLamports * BigInt(bps)) / BPS_DENOMINATOR;
  const holders = share(HOLDER_SHARE_BPS);
  const pot = share(POT_SHARE_BPS);
  const protocol = share(PROTOCOL_SHARE_BPS);
  return { holders, pot, protocol, unallocated: totalLamports - holders - pot - protocol };
}

export type SharingConfig = {
  bump: number;
  version: number;
  /** 0 Paused, 1 Active. Only an Active config distributes. */
  status: number;
  mint: PublicKey;
  admin: PublicKey;
  adminRevoked: boolean;
  shareholders: Shareholder[];
};

export const SHARING_CONFIG_DISCRIMINATOR = Buffer.from([216, 74, 9, 0, 56, 140, 93, 75]);

// bump 1, version 1, status 1, mint 32, admin 32, admin_revoked 1.
const SHAREHOLDER_VEC_OFFSET = 8 + 1 + 1 + 1 + 32 + 32 + 1;
const SHAREHOLDER_ENTRY_LEN = 32 + 2;
export const SHARING_CONFIG_MINT_OFFSET = 8 + 1 + 1 + 1;
export const SHARING_CONFIG_SHAREHOLDER_OFFSET = SHAREHOLDER_VEC_OFFSET;

export function decodeSharingConfig(raw: Buffer): SharingConfig {
  if (!raw.subarray(0, 8).equals(SHARING_CONFIG_DISCRIMINATOR)) {
    throw new Error("not a SharingConfig account");
  }
  let o = 8;
  const bump = raw.readUInt8(o++);
  const version = raw.readUInt8(o++);
  const status = raw.readUInt8(o++);
  const mint = new PublicKey(raw.subarray(o, o + 32));
  o += 32;
  const admin = new PublicKey(raw.subarray(o, o + 32));
  o += 32;
  const adminRevoked = raw.readUInt8(o++) === 1;
  const shareholders = decodeShareholderVector(raw.subarray(o));
  return { bump, version, status, mint, admin, adminRevoked, shareholders };
}

/**
 * The inverse of `encodeShareholders`: the same borsh vector, read back. It
 * is the stored form in a SharingConfig account and the argument bytes of
 * `update_fee_shares_v2`, so reading an unsigned transaction and reading the
 * account afterwards agree by construction.
 *
 * Throws on a vector that does not fill the bytes it claims, which is what a
 * tampered argument looks like.
 */
export function decodeShareholderVector(raw: Buffer): Shareholder[] {
  if (raw.length < 4) throw new Error("a shareholder vector is at least four bytes");
  const count = raw.readUInt32LE(0);
  if (raw.length < 4 + count * SHAREHOLDER_ENTRY_LEN) {
    throw new Error(`a vector of ${count} shareholders needs ${4 + count * SHAREHOLDER_ENTRY_LEN} bytes, got ${raw.length}`);
  }
  const shareholders: Shareholder[] = [];
  for (let index = 0; index < count; index++) {
    const at = 4 + index * SHAREHOLDER_ENTRY_LEN;
    shareholders.push({
      address: new PublicKey(raw.subarray(at, at + 32)),
      shareBps: raw.readUInt16LE(at + 32),
    });
  }
  return shareholders;
}

/**
 * The leading bytes of a stored shareholder vector: the count, then the
 * entries that are the same on every coin the protocol launches.
 *
 * This exists because a split that pays the launcher is not identical from
 * coin to coin. The launch writes `[distributor, treasury, launching wallet]`,
 * and the last of those is different every time, so the whole vector is not a
 * fingerprint. The count and the leading entries are.
 */
export function shareholderPrefix(
  shareholders: Shareholder[],
  fixedEntries: number = shareholders.length,
): Buffer {
  if (!Number.isInteger(fixedEntries) || fixedEntries < 1 || fixedEntries > shareholders.length) {
    throw new Error(`fixedEntries must be between 1 and ${shareholders.length}, not ${fixedEntries}`);
  }
  return encodeShareholders(shareholders).subarray(0, 4 + fixedEntries * SHAREHOLDER_ENTRY_LEN);
}

/**
 * Whether a config read off the chain still carries the protocol's fixed
 * entries, in order, with the same number of shareholders. Everything after
 * `fixedEntries` is the launcher's own business and is not compared.
 */
export function matchesShareholderPrefix(
  stored: Shareholder[],
  shareholders: Shareholder[],
  fixedEntries: number = shareholders.length,
): boolean {
  if (stored.length !== shareholders.length) return false;
  const wanted = shareholderPrefix(shareholders, fixedEntries);
  try {
    return encodeShareholders(stored).subarray(0, wanted.length).equals(wanted);
  } catch {
    // A stored list pump would have refused cannot be one of ours.
    return false;
  }
}

/** The borsh encoding of a shareholder vector, which is both the argument to
 * `update_fee_shares_v2` and the byte pattern that identifies a protocol coin
 * on chain. Encoding it once keeps the two uses from drifting apart. */
export function encodeShareholders(shareholders: Shareholder[]): Buffer {
  assertValidShareholders(shareholders);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(shareholders.length);
  const entries = shareholders.map(({ address, shareBps }) => {
    const entry = Buffer.alloc(SHAREHOLDER_ENTRY_LEN);
    address.toBuffer().copy(entry, 0);
    entry.writeUInt16LE(shareBps, 32);
    return entry;
  });
  return Buffer.concat([header, ...entries]);
}
