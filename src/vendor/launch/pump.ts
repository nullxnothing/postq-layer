/**
 * The two pump instructions the launch writes itself, plus the shareholder
 * encoding they carry.
 *
 * `create_v2` and `buy_v2` come from `@pump-fun/pump-sdk`, which is pump's own
 * code and is the only honest source for the mayhem accounts and the curve
 * maths. These two do not: `create_fee_sharing_config` and
 * `update_fee_shares_v2` are hand-built from
 * pump's published pump_fees IDL and match, account for
 * account, the pair `../pump/instructions.ts` landed on a surfpool
 * fork. Building them here rather than importing keeps everything the launch
 * builder needs in one place.
 *
 * The second of the two is what freezes the split: it writes the shareholder list
 * and sets `admin_revoked = true` in the same instruction, after which pump
 * refuses every later edit (error 6009 SharingConfigAdminRevoked). There is no
 * separate revoke step to forget.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import {
  ammCreatorVaultPda,
  bondingCurvePda,
  creatorVaultPda,
  feeSharingConfigPda,
  getEventAuthorityPda,
  GLOBAL_PDA,
  PUMP_AMM_PROGRAM_ID,
  PUMP_FEE_PROGRAM_ID,
  PUMP_PROGRAM_ID,
} from "@pump-fun/pump-sdk";

import { BPS_TOTAL } from "../../launch/policy";

export const CREATE_FEE_SHARING_CONFIG_DISCRIMINATOR = Buffer.from([195, 78, 86, 76, 111, 52, 251, 213]);
export const UPDATE_FEE_SHARES_V2_DISCRIMINATOR = Buffer.from([111, 251, 49, 6, 78, 78, 106, 18]);

/** Pump stores at most ten and rejects a zero share. */
export const MAX_SHAREHOLDERS = 10;

export type Shareholder = { address: PublicKey; shareBps: number };

const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey: PublicKey) => ({ pubkey, isSigner: true, isWritable: true });

export const sharingConfigPda = (mint: PublicKey): PublicKey => feeSharingConfigPda(mint);

/** pump's `sweep_creator_fee`: no arguments, 13 accounts, read off landed
 * mainnet transactions. The vault is the
 * one of the curve's current creator, which before the split is the launcher. */
export function sweepCreatorFeeIx(args: { payer: PublicKey; mint: PublicKey; creator: PublicKey }): TransactionInstruction {
  const { payer, mint, creator } = args;
  const curve = bondingCurvePda(mint);
  const vault = creatorVaultPda(creator);
  return new TransactionInstruction({
    programId: PUMP_PROGRAM_ID,
    keys: [
      signer(payer),
      ro(GLOBAL_PDA),
      ro(mint),
      ro(NATIVE_MINT),
      ro(TOKEN_PROGRAM_ID),
      ro(ASSOCIATED_TOKEN_PROGRAM_ID),
      ro(SystemProgram.programId),
      rw(curve),
      rw(getAssociatedTokenAddressSync(NATIVE_MINT, curve, true, TOKEN_PROGRAM_ID)),
      rw(vault),
      rw(getAssociatedTokenAddressSync(NATIVE_MINT, vault, true, TOKEN_PROGRAM_ID)),
      ro(getEventAuthorityPda(PUMP_PROGRAM_ID)),
      ro(PUMP_PROGRAM_ID),
    ],
    data: Buffer.from([32, 246, 191, 52, 8, 201, 73, 186]),
  });
}

/**
 * Opts the coin into shared distribution and, by CPI into
 * `pump::migrate_bonding_curve_creator`, re-points `bonding_curve.creator` at
 * the sharing config. From here the creator fees can only ever be paid by
 * `distribute_creator_fees_v2` against the shareholder list.
 *
 * `payer` must be the coin's current creator, which is the wallet that signed
 * the create in the same transaction. Anchor marks an omitted optional account
 * by passing the program id in its place, which is what live mainnet
 * transactions do for a coin that has not graduated.
 */
export function createFeeSharingConfigIx(args: { payer: PublicKey; mint: PublicKey }): TransactionInstruction {
  const { payer, mint } = args;
  const none = PUMP_FEE_PROGRAM_ID;
  return new TransactionInstruction({
    programId: PUMP_FEE_PROGRAM_ID,
    keys: [
      ro(getEventAuthorityPda(PUMP_FEE_PROGRAM_ID)),
      ro(PUMP_FEE_PROGRAM_ID),
      signer(payer),
      ro(GLOBAL_PDA),
      ro(mint),
      rw(sharingConfigPda(mint)),
      ro(SystemProgram.programId),
      rw(bondingCurvePda(mint)),
      ro(PUMP_PROGRAM_ID),
      ro(getEventAuthorityPda(PUMP_PROGRAM_ID)),
      ro(none),
      ro(none),
      ro(none),
    ],
    data: CREATE_FEE_SHARING_CONFIG_DISCRIMINATOR,
  });
}

/**
 * Writes the final shareholder list and revokes the admin in one instruction.
 *
 * `currentShareholders` is `[creator]` immediately after
 * `create_fee_sharing_config`; pump pays anything already pending to that list
 * before replacing it.
 */
export function updateFeeSharesV2Ix(args: {
  authority: PublicKey;
  mint: PublicKey;
  currentShareholders: PublicKey[];
  newShareholders: Shareholder[];
}): TransactionInstruction {
  const { authority, mint, currentShareholders, newShareholders } = args;
  const quoteMint = NATIVE_MINT;
  const quoteTokenProgram = TOKEN_PROGRAM_ID;
  const config = sharingConfigPda(mint);
  const pumpVault = creatorVaultPda(config);
  const ammVaultAuthority = ammCreatorVaultPda(config);

  return new TransactionInstruction({
    programId: PUMP_FEE_PROGRAM_ID,
    keys: [
      ro(getEventAuthorityPda(PUMP_FEE_PROGRAM_ID)),
      ro(PUMP_FEE_PROGRAM_ID),
      signer(authority),
      ro(GLOBAL_PDA),
      ro(mint),
      rw(config),
      // The IDL leaves the bonding curve read-only, but every live mainnet
      // call marks it writable and Anchor accepts the wider claim. Matching
      // what lands is the side of that disagreement that does not fail.
      rw(bondingCurvePda(mint)),
      rw(pumpVault),
      rw(getAssociatedTokenAddressSync(quoteMint, pumpVault, true, quoteTokenProgram)),
      ro(SystemProgram.programId),
      ro(PUMP_PROGRAM_ID),
      ro(getEventAuthorityPda(PUMP_PROGRAM_ID)),
      ro(PUMP_AMM_PROGRAM_ID),
      ro(getEventAuthorityPda(PUMP_AMM_PROGRAM_ID)),
      ro(quoteMint),
      ro(quoteTokenProgram),
      ro(ASSOCIATED_TOKEN_PROGRAM_ID),
      rw(ammVaultAuthority),
      rw(getAssociatedTokenAddressSync(quoteMint, ammVaultAuthority, true, quoteTokenProgram)),
      ...currentShareholders.map(rw),
    ],
    data: Buffer.concat([UPDATE_FEE_SHARES_V2_DISCRIMINATOR, encodeShareholders(newShareholders)]),
  });
}

/** Mirrors pump_fees errors 6010, 6011, 6012, 6014 and 6017, so a bad list
 * fails here instead of costing a transaction. */
export function assertShareholders(shareholders: Shareholder[]): void {
  if (shareholders.length === 0) throw new Error("no shareholders");
  if (shareholders.length > MAX_SHAREHOLDERS) throw new Error(`at most ${MAX_SHAREHOLDERS} shareholders`);
  const seen = new Set<string>();
  let total = 0;
  for (const { address, shareBps } of shareholders) {
    if (!Number.isInteger(shareBps) || shareBps <= 0) throw new Error(`${address.toBase58()} has a non-positive share`);
    const key = address.toBase58();
    if (seen.has(key)) throw new Error(`duplicate shareholder ${key}`);
    seen.add(key);
    total += shareBps;
  }
  if (total !== BPS_TOTAL) throw new Error(`shares total ${total} bps, must total ${BPS_TOTAL}`);
}

const SHAREHOLDER_ENTRY_LEN = 32 + 2;

/** The borsh encoding of the shareholder vector: both the argument to
 * `update_fee_shares_v2` and the byte pattern that identifies one of our
 * coins on chain, so the writer and the finder cannot drift apart. */
export function encodeShareholders(shareholders: Shareholder[]): Buffer {
  assertShareholders(shareholders);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(shareholders.length);
  const entries = shareholders.map(({ address, shareBps }) => {
    const entry = Buffer.alloc(SHAREHOLDER_ENTRY_LEN);
    Buffer.from(address.toBytes()).copy(entry, 0);
    entry.writeUInt16LE(shareBps, 32);
    return entry;
  });
  return Buffer.concat([header, ...entries]);
}
