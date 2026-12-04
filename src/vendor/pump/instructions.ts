/**
 * Every pump instruction the launcher and its crank need, built by hand from
 * the official Anchor IDLs so a breaking change shows up in tests
 * rather than on mainnet.
 *
 * Discriminators and account orders come from
 * pump's published Anchor IDLs (pump, pump_amm, pump_fees) and are
 * cross-checked against pump-public-docs docs/instructions/CREATOR_FEE_SHARING.md
 * and against real mainnet transactions decoded read-only.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  TransactionInstruction,
} from "@solana/web3.js";

import {
  ammCoinCreatorVaultAuthorityPda,
  bondingCurvePda,
  encodeShareholders,
  eventAuthorityPda,
  metaplexMetadataPda,
  MPL_TOKEN_METADATA_ID,
  PUMP_AMM_PROGRAM_ID,
  PUMP_FEES_PROGRAM_ID,
  PUMP_PROGRAM_ID,
  pumpCreatorVaultPda,
  pumpGlobalPda,
  pumpMintAuthorityPda,
  sharingConfigPda,
  type Shareholder,
  WSOL_MINT,
} from "./lib";
import { assertLaunchStrings } from "./strings";

export const CREATE_DISCRIMINATOR = Buffer.from([24, 30, 200, 40, 5, 28, 7, 119]);
export const CREATE_FEE_SHARING_CONFIG_DISCRIMINATOR = Buffer.from([195, 78, 86, 76, 111, 52, 251, 213]);
export const UPDATE_FEE_SHARES_V2_DISCRIMINATOR = Buffer.from([111, 251, 49, 6, 78, 78, 106, 18]);
export const DISTRIBUTE_CREATOR_FEES_V2_DISCRIMINATOR = Buffer.from([255, 203, 19, 79, 244, 68, 8, 159]);
export const TRANSFER_CREATOR_FEES_TO_PUMP_V2_DISCRIMINATOR = Buffer.from([1, 33, 78, 185, 33, 67, 44, 92]);
/** sha256("global:sweep_creator_fee")[0..8]. In no published IDL as of
 * 2026-12-03; read off landed mainnet transactions (see sweepCreatorFeeIx). */
export const SWEEP_CREATOR_FEE_DISCRIMINATOR = Buffer.from([32, 246, 191, 52, 8, 201, 73, 186]);

const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey: PublicKey) => ({ pubkey, isSigner: true, isWritable: true });

const borshString = (value: string): Buffer => {
  const bytes = Buffer.from(value, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length);
  return Buffer.concat([len, bytes]);
};

/**
 * pump `create`. The `creator` argument is a plain pubkey and is what pump.fun
 * displays as the coin's creator, so it is the launcher's own wallet: the coin
 * appears under their name. It is also who is allowed to open the fee-sharing
 * config in the next instruction, which is why it cannot be a PDA we hold no
 * signer for.
 */
export function pumpCreateIx(args: {
  mint: PublicKey;
  payer: PublicKey;
  creator: PublicKey;
  name: string;
  symbol: string;
  uri: string;
}): TransactionInstruction {
  const { mint, payer, creator, name, symbol, uri } = args;
  // Measured on a fork: pump refuses a 33-byte name, a 14-byte symbol and a
  // 201-byte uri, and learning that from the chain costs a signature and a
  // fee. Refusing here costs nothing.
  assertLaunchStrings({ name, symbol, uri });
  const curve = bondingCurvePda(mint);
  return new TransactionInstruction({
    programId: PUMP_PROGRAM_ID,
    keys: [
      { pubkey: mint, isSigner: true, isWritable: true },
      ro(pumpMintAuthorityPda()),
      rw(curve),
      rw(getAssociatedTokenAddressSync(mint, curve, true)),
      ro(pumpGlobalPda()),
      ro(MPL_TOKEN_METADATA_ID),
      rw(metaplexMetadataPda(mint)),
      signer(payer),
      ro(SystemProgram.programId),
      ro(TOKEN_PROGRAM_ID),
      ro(ASSOCIATED_TOKEN_PROGRAM_ID),
      ro(SYSVAR_RENT_PUBKEY),
      ro(eventAuthorityPda(PUMP_PROGRAM_ID)),
      ro(PUMP_PROGRAM_ID),
    ],
    data: Buffer.concat([
      CREATE_DISCRIMINATOR,
      borshString(name),
      borshString(symbol),
      borshString(uri),
      creator.toBuffer(),
    ]),
  });
}

/**
 * Opts the coin into shared distribution and, by CPI into
 * `pump::migrate_bonding_curve_creator`, re-points `bonding_curve.creator` at
 * the sharing config PDA. From here the creator fees can only ever be paid by
 * `distribute_creator_fees_v2` against the shareholder list.
 *
 * `payer` must be the current coin creator (or pump's own
 * `global.admin_set_creator_authority`, which we are not).
 *
 * Anchor marks an omitted optional account by passing the program id in its
 * place, which is what live mainnet transactions do for ungraduated coins.
 */
export function createFeeSharingConfigIx(args: {
  payer: PublicKey;
  mint: PublicKey;
  /** The canonical PumpSwap pool, required once the coin has graduated. */
  pool: PublicKey | null;
}): TransactionInstruction {
  const { payer, mint, pool } = args;
  const none = PUMP_FEES_PROGRAM_ID;
  return new TransactionInstruction({
    programId: PUMP_FEES_PROGRAM_ID,
    keys: [
      ro(eventAuthorityPda(PUMP_FEES_PROGRAM_ID)),
      ro(PUMP_FEES_PROGRAM_ID),
      signer(payer),
      ro(pumpGlobalPda()),
      ro(mint),
      rw(sharingConfigPda(mint)),
      ro(SystemProgram.programId),
      rw(bondingCurvePda(mint)),
      ro(PUMP_PROGRAM_ID),
      ro(eventAuthorityPda(PUMP_PROGRAM_ID)),
      pool ? rw(pool) : ro(none),
      ro(pool ? PUMP_AMM_PROGRAM_ID : none),
      ro(pool ? eventAuthorityPda(PUMP_AMM_PROGRAM_ID) : none),
    ],
    data: CREATE_FEE_SHARING_CONFIG_DISCRIMINATOR,
  });
}

/**
 * Writes the final shareholder list and sets `admin_revoked = true` in the same
 * instruction. This is what makes the split immutable: pump refuses every
 * later edit, so after this lands nobody, the protocol included, can redirect
 * the coin's fees. There is no separate revoke step to forget.
 *
 * `currentShareholders` is `[creator]` immediately after
 * `create_fee_sharing_config`; pump distributes any fees already pending to
 * that list before replacing it.
 */
export function updateFeeSharesV2Ix(args: {
  authority: PublicKey;
  mint: PublicKey;
  currentShareholders: PublicKey[];
  newShareholders: Shareholder[];
  quoteMint?: PublicKey;
  quoteTokenProgram?: PublicKey;
}): TransactionInstruction {
  const { authority, mint, currentShareholders, newShareholders } = args;
  const quoteMint = args.quoteMint ?? WSOL_MINT;
  const quoteTokenProgram = args.quoteTokenProgram ?? TOKEN_PROGRAM_ID;
  const config = sharingConfigPda(mint);
  const pumpVault = pumpCreatorVaultPda(config);
  const ammVaultAuthority = ammCoinCreatorVaultAuthorityPda(config);

  return new TransactionInstruction({
    programId: PUMP_FEES_PROGRAM_ID,
    keys: [
      ro(eventAuthorityPda(PUMP_FEES_PROGRAM_ID)),
      ro(PUMP_FEES_PROGRAM_ID),
      signer(authority),
      ro(pumpGlobalPda()),
      ro(mint),
      rw(config),
      // The IDL does not mark the bonding curve writable, but every live
      // mainnet call does, and Anchor accepts a writable account where a
      // read-only one would do. Matching observed behaviour is the side that does not fail in
      // that disagreement.
      rw(bondingCurvePda(mint)),
      rw(pumpVault),
      rw(getAssociatedTokenAddressSync(quoteMint, pumpVault, true, quoteTokenProgram)),
      ro(SystemProgram.programId),
      ro(PUMP_PROGRAM_ID),
      ro(eventAuthorityPda(PUMP_PROGRAM_ID)),
      ro(PUMP_AMM_PROGRAM_ID),
      ro(eventAuthorityPda(PUMP_AMM_PROGRAM_ID)),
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

/**
 * Pays the bonding-curve creator vault out to every shareholder in the stored
 * order. Permissionless: the crank is only a payer, and cannot change where a
 * lamport goes. For a SOL-paired coin each shareholder is credited lamports
 * directly, which is what lets the pot PDA be a shareholder at all.
 */
export function distributeCreatorFeesV2Ix(args: {
  payer: PublicKey;
  mint: PublicKey;
  shareholders: PublicKey[];
  initializeAta?: boolean;
  quoteMint?: PublicKey;
  quoteTokenProgram?: PublicKey;
}): TransactionInstruction {
  const { payer, mint, shareholders } = args;
  const quoteMint = args.quoteMint ?? WSOL_MINT;
  const quoteTokenProgram = args.quoteTokenProgram ?? TOKEN_PROGRAM_ID;
  const initializeAta = args.initializeAta ?? true;
  const config = sharingConfigPda(mint);
  const vault = pumpCreatorVaultPda(config);
  const isNative = quoteMint.equals(WSOL_MINT);

  return new TransactionInstruction({
    programId: PUMP_PROGRAM_ID,
    keys: [
      signer(payer),
      ro(mint),
      ro(bondingCurvePda(mint)),
      ro(config),
      rw(vault),
      ro(SystemProgram.programId),
      ro(eventAuthorityPda(PUMP_PROGRAM_ID)),
      ro(PUMP_PROGRAM_ID),
      rw(getAssociatedTokenAddressSync(quoteMint, vault, true, quoteTokenProgram)),
      ro(quoteMint),
      ro(quoteTokenProgram),
      ro(ASSOCIATED_TOKEN_PROGRAM_ID),
      ...shareholders.map(rw),
      ...(isNative
        ? []
        : shareholders.map((holder) =>
            rw(getAssociatedTokenAddressSync(quoteMint, holder, true, quoteTokenProgram)),
          )),
    ],
    data: Buffer.concat([
      DISTRIBUTE_CREATOR_FEES_V2_DISCRIMINATOR,
      Buffer.from([initializeAta ? 1 : 0]),
    ]),
  });
}

/**
 * pump's `sweep_creator_fee`: moves the creator fee a bonding curve has
 * accrued into the creator vault. A curve trade no longer pays the vault
 * directly, and `distribute_creator_fees_v2` refuses with 6095
 * `CreatorFeesNotSwept` until this has run (found live 2026-10-05, and again
 * on the $postq fork rehearsal of 2026-12-03, where the crank's claim failed
 * on it). Permissionless, no arguments, and a sweep with nothing to move
 * succeeds, so it goes in front of every distribute.
 *
 * No published interface knows it: the shape was read off landed mainnet
 * transactions
 * and has landed claims on mainnet. The vault is
 * derived from the curve's creator, which for a coin with fee sharing is its
 * SharingConfig.
 */
export function sweepCreatorFeeIx(args: {
  payer: PublicKey;
  mint: PublicKey;
  quoteMint?: PublicKey;
  quoteTokenProgram?: PublicKey;
}): TransactionInstruction {
  const { payer, mint } = args;
  const quoteMint = args.quoteMint ?? WSOL_MINT;
  const quoteTokenProgram = args.quoteTokenProgram ?? TOKEN_PROGRAM_ID;
  const curve = bondingCurvePda(mint);
  const vault = pumpCreatorVaultPda(sharingConfigPda(mint));
  return new TransactionInstruction({
    programId: PUMP_PROGRAM_ID,
    keys: [
      signer(payer),
      ro(pumpGlobalPda()),
      ro(mint),
      ro(quoteMint),
      ro(quoteTokenProgram),
      ro(ASSOCIATED_TOKEN_PROGRAM_ID),
      ro(SystemProgram.programId),
      rw(curve),
      rw(getAssociatedTokenAddressSync(quoteMint, curve, true, quoteTokenProgram)),
      rw(vault),
      rw(getAssociatedTokenAddressSync(quoteMint, vault, true, quoteTokenProgram)),
      ro(eventAuthorityPda(PUMP_PROGRAM_ID)),
      ro(PUMP_PROGRAM_ID),
    ],
    data: SWEEP_CREATOR_FEE_DISCRIMINATOR,
  });
}

/**
 * Sweeps PumpSwap-side creator fees into the bonding-curve creator vault so a
 * single distribute call covers both venues. Only needed once a coin has
 * graduated; permissionless.
 */
export function transferCreatorFeesToPumpV2Ix(args: {
  payer: PublicKey;
  mint: PublicKey;
  quoteMint?: PublicKey;
  quoteTokenProgram?: PublicKey;
}): TransactionInstruction {
  const { payer, mint } = args;
  const quoteMint = args.quoteMint ?? WSOL_MINT;
  const quoteTokenProgram = args.quoteTokenProgram ?? TOKEN_PROGRAM_ID;
  const coinCreator = sharingConfigPda(mint);
  const ammVaultAuthority = ammCoinCreatorVaultAuthorityPda(coinCreator);
  const pumpVault = pumpCreatorVaultPda(coinCreator);

  return new TransactionInstruction({
    programId: PUMP_AMM_PROGRAM_ID,
    keys: [
      signer(payer),
      ro(quoteMint),
      ro(quoteTokenProgram),
      ro(SystemProgram.programId),
      ro(ASSOCIATED_TOKEN_PROGRAM_ID),
      ro(coinCreator),
      rw(ammVaultAuthority),
      rw(getAssociatedTokenAddressSync(quoteMint, ammVaultAuthority, true, quoteTokenProgram)),
      rw(pumpVault),
      rw(getAssociatedTokenAddressSync(quoteMint, pumpVault, true, quoteTokenProgram)),
      ro(eventAuthorityPda(PUMP_AMM_PROGRAM_ID)),
      ro(PUMP_AMM_PROGRAM_ID),
    ],
    data: TRANSFER_CREATOR_FEES_TO_PUMP_V2_DISCRIMINATOR,
  });
}
