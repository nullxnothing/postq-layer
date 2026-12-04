/**
 * The addresses a deployment's launch lookup table has to hold, and why the
 * obvious way of building one is not enough.
 *
 * `@pump-fun/pump-sdk` picks the buyback fee recipient for a `buy_v2` at
 * random from `global.buyback_fee_recipients` on every build. Measured on a
 * surfpool mainnet fork over 30 builds of the same launch: 25 of the 41
 * accounts a first buy names are the same every time, and 16 are not, which
 * is exactly the 8 buyback recipients and their 8 wSOL accounts. A table built
 * from one build carries whichever pair that build drew, and the next launch
 * draws a different pair and pays 64 bytes for it.
 *
 * That is the difference between a launch with a first buy fitting a packet
 * and not: 1,235 bytes with the pair, 1,173 with all sixteen.
 *
 * So a table is the constants a build names plus every address pump could
 * have drawn instead. Both halves are read from pump's own `global` account,
 * never typed in.
 */
import { getAssociatedTokenAddressSync, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";

/** The shape of pump's `global` this module reads. The SDK's own type carries
 * far more; naming the two fields keeps the dependency to what is used. */
export type PumpFeeRecipients = {
  feeRecipient: PublicKey;
  buybackFeeRecipients: PublicKey[];
};

/** Where pump accrues a recipient's cut of a trade. */
export const quoteAccountOf = (recipient: PublicKey): PublicKey =>
  getAssociatedTokenAddressSync(NATIVE_MINT, recipient, true, TOKEN_PROGRAM_ID);

/**
 * Every buyback recipient pump might draw for the next first buy, and the
 * wSOL account each one is paid into. The one this build happens to have
 * drawn is in here too, so a caller can union this with a build's own
 * accounts without checking for it.
 */
export function drawnFeeAccounts(global: PumpFeeRecipients): PublicKey[] {
  return global.buybackFeeRecipients.flatMap((recipient) => [recipient, quoteAccountOf(recipient)]);
}

/**
 * The full candidate list for a deployment's table: everything this build
 * touches that is not a signer, plus every address pump could have drawn
 * instead of the one it did. De-duplicated, and in a stable order so two runs
 * of the build route answer the same list.
 */
export function lookupTableCandidates(args: {
  accounts: PublicKey[];
  signers: PublicKey[];
  global: PumpFeeRecipients | null;
}): string[] {
  const skip = new Set(args.signers.map((key) => key.toBase58()));
  const all = [...args.accounts, ...(args.global ? drawnFeeAccounts(args.global) : [])];
  return [...new Set(all.map((key) => key.toBase58()))].filter((address) => !skip.has(address));
}
