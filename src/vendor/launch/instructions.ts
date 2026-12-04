/**
 * The instructions a launch is, in the order they run: create the coin, top
 * the mint up when its own strings land it on the one length pump under-funds,
 * the optional first buy in the same transaction so no sniper can land between
 * them, and the launch fee last, so a launch that fails earlier never pays it.
 * The second transaction opens pump's fee-sharing config, which re-points the
 * coin's creator vault at it, and writes the shareholder list with the admin
 * revoked in the same instruction.
 *
 * The fee is a function of time: nothing while launching is free, the standing
 * fee after, and the figure is passed in rather than read here so the
 * transaction, the quote and the check the browser runs all carry the one the
 * route read.
 *
 * Split out of the route so it can be read and tested on its own: a Next route
 * file may export nothing but its handlers. The route builds these, compiles
 * them, measures them and reads the bytes back; nothing here reaches a cluster
 * except to price the two bytes pump under-funds.
 */
import { BN } from "@coral-xyz/anchor";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";

import { LAUNCH_FEE_WALLET } from "../../launch/policy";
import { type PumpFeeRecipients } from "./alt";
import { PUMP_CREATE } from "./pump-create";
import { hitsRentTrap, MULTISIG_LEN, MULTISIG_PADDED_LEN, tokenMintLength } from "./strings";
import { MAX_RENT_TOP_UP_LAMPORTS } from "../../launch/policy";

import type { LaunchConfig } from "../../launch/policy";
import { createFeeSharingConfigIx, sweepCreatorFeeIx, updateFeeSharesV2Ix, type Shareholder } from "./pump";
import type { LaunchRequest } from "../../launch/policy";

/** Room for create, the config, the shares and a first buy. Unused units cost
 * nothing here: no priority price is set, and the wallet may add its own. */
const COMPUTE_UNITS = 700_000;

export async function launchInstructions(args: {
  config: LaunchConfig;
  connection: Connection;
  creator: PublicKey;
  mint: PublicKey;
  body: LaunchRequest;
  shareholders: Shareholder[];
  online: OnlinePumpSdk;
  global: PumpFeeRecipients;
  firstBuyLamports: number;
  /** What the launch fee is at the instant this build was asked for: zero
   * while launching is free, and then no transfer is added at all. */
  feeLamports: number;
}): Promise<{
  launchList: TransactionInstruction[];
  splitList: TransactionInstruction[];
  rentTopUpLamports: number;
  mintLength: number;
}> {
  const { config, connection, creator, mint, body, shareholders, online, global, firstBuyLamports, feeLamports } = args;
  const { name, symbol, uri } = body;
  if (config.shape !== "create_v2") throw new Error("a launch is only built for the create_v2 shape");

  // Token-2022 refuses to leave a mint at exactly Multisig::LEN and pads it to
  // 357 bytes; pump funds the 355 it computed. Three strings the visitor is
  // free to choose land there, and without this transfer the launch fails with
  // InsufficientFundsForRent after they have signed (fork case R2, and R1 with
  // the transfer).
  const rentTopUp = await rentTopUpLamports(connection, { name, symbol, uri });
  if (rentTopUp > MAX_RENT_TOP_UP_LAMPORTS) {
    throw new Error(`the mint's rent top-up came to ${rentTopUp} lamports, which is more than a launch ever needs`);
  }

  // The coin and its first buy from pump's own builder, exactly as pump's
  // site builds them: the buy runs against the fresh curve in the same
  // transaction, so it cannot be front-run. Before the split is written the
  // curve's creator is the launching wallet, and the buy's creator vault is
  // that wallet's; the split transaction moves it to the config.
  // The flags are postq's fixed terms on pump, from the one constant the
  // browser's read holds the bytes to; no quote mint is passed, so the curve
  // is SOL's.
  const create = await PUMP_SDK.createV2Instruction({
    mint,
    name,
    symbol,
    uri,
    creator,
    user: creator,
    mayhemMode: PUMP_CREATE.mayhemMode,
    cashback: PUMP_CREATE.cashback,
  });
  // pump's own combined builder pads max_sol_cost by 1%; the buy is built here
  // instead so the figure in the bytes is exactly the one the visitor typed,
  // which is what the browser holds it to before signing.
  const rest: TransactionInstruction[] = [];
  if (firstBuyLamports > 0) {
    const associatedUser = getAssociatedTokenAddressSync(mint, creator, true, TOKEN_2022_PROGRAM_ID);
    rest.push(
      createAssociatedTokenAccountIdempotentInstruction(creator, associatedUser, creator, mint, TOKEN_2022_PROGRAM_ID),
      await PUMP_SDK.getBuyV2InstructionRaw({
        user: creator,
        mint,
        // Before the split is written the curve's creator is the launching
        // wallet, so its creator vault is the one the buy names.
        creator,
        amount: firstBuyTokens({ feeConfig: await online.fetchFeeConfig(), global, lamports: firstBuyLamports }),
        quoteAmount: new BN(firstBuyLamports),
        feeRecipient: global.feeRecipient,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        quoteMint: NATIVE_MINT,
        quoteTokenProgram: TOKEN_PROGRAM_ID,
      }),
    );
  }

  const launchList: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: COMPUTE_UNITS }), create];
  if (rentTopUp > 0) launchList.push(SystemProgram.transfer({ fromPubkey: creator, toPubkey: mint, lamports: rentTopUp }));
  launchList.push(...rest);
  // The launch fee, last, so a launch that fails earlier never pays it. While
  // launching is free there is no transfer at all, not a transfer of nothing.
  if (feeLamports > 0) {
    launchList.push(SystemProgram.transfer({ fromPubkey: creator, toPubkey: new PublicKey(LAUNCH_FEE_WALLET), lamports: feeLamports }));
  }

  const splitList: TransactionInstruction[] = [
    // The first buy, and every trade before this lands, leaves a creator fee
    // on the curve, and pump refuses to change the creator until it is swept
    // (6095 CreatorFeesNotSwept, measured on mainnet 2026-12-04).
    // Permissionless, and a sweep with nothing to move succeeds.
    sweepCreatorFeeIx({ payer: creator, mint, creator }),
    // A coin cannot have graduated seconds after it was created, so the
    // pool is always absent and the config is always opened on the curve.
    createFeeSharingConfigIx({ payer: creator, mint }),
    updateFeeSharesV2Ix({
      authority: creator,
      mint,
      // create_fee_sharing_config seeds the list with the creator alone.
      currentShareholders: [creator],
      newShareholders: shareholders,
    }),
  ];

  return { launchList, splitList, rentTopUpLamports: rentTopUp, mintLength: tokenMintLength({ name, symbol, uri }) };
}

/** Tokens for the first buy on a fresh curve, from pump's own arithmetic.
 * The buy is in the creation transaction, so the curve is fresh by
 * construction and the amount is exact. */
function firstBuyTokens(args: { feeConfig: unknown; global: PumpFeeRecipients; lamports: number }): BN {
  const amount = getBuyTokenAmountFromSolAmount({
    global: args.global as never,
    feeConfig: args.feeConfig as never,
    mintSupply: null,
    bondingCurve: null,
    amount: new BN(args.lamports),
    quoteMint: NATIVE_MINT,
  });
  if (amount.lten(0)) throw new Error("that first buy is too small to receive any coin");
  return amount;
}

/** The two bytes pump does not fund, priced by the cluster rather than by a
 * constant, and zero on every length but the one that collides. */
async function rentTopUpLamports(
  connection: Connection,
  strings: { name: string; symbol: string; uri: string },
): Promise<number> {
  if (!hitsRentTrap(strings)) return 0;
  const [padded, funded] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(MULTISIG_PADDED_LEN),
    connection.getMinimumBalanceForRentExemption(MULTISIG_LEN),
  ]);
  return padded - funded;
}

