/**
 * pump's own limits on the three strings a launch freezes into a coin, and
 * the rent trap one particular combination of them lands on.
 *
 * Both are measured, not read off a doc. On a surfpool mainnet fork
 * (cases R0 to R4): a 33-byte name is
 * NameTooLong (6043), a 14-byte symbol is SymbolTooLong, a 201-byte uri is
 * UriTooLong, and the exact triple that puts a Token-2022 mint at 355 bytes
 * makes pump under-fund it by two bytes of rent, so the whole launch fails
 * with InsufficientFundsForRent.
 *
 * This module exists because neither was caught before the transaction was
 * built: an over-long uri cost a signature and a fee to learn, and the rent
 * trap cost one to learn twice. `assertLaunchStrings` is what a builder calls
 * first, so both fail as a sentence instead.
 *
 * It sits with the launch build because the build route needs it and the site deploys
 * on its own; `../pump/strings.ts` re-exports it, so the
 * fork suite and the route hold one set of numbers.
 */

/** Bytes, not characters: pump counts the borsh encoding. */
export const PUMP_STRING_LIMITS = { name: 32, symbol: 13, uri: 200 } as const;

/** Token-2022 pads a mint that would be exactly `Multisig::LEN` up to 357
 * bytes, and pump's create_v2 funds only the 355 it computed. */
export const MULTISIG_LEN = 355;

/** What Token-2022 pads that one length up to. */
export const MULTISIG_PADDED_LEN = MULTISIG_LEN + 2;

export type LaunchStrings = { name: string; symbol: string; uri: string };

/** The byte length pump counts, in a browser as in Node. */
export const byteLength = (value: string): number => new TextEncoder().encode(value).length;

/**
 * The length pump's `create_v2` leaves the Token-2022 mint at: the base mint,
 * the metadata-pointer extension, and the metadata TLV holding the strings.
 */
export function tokenMintLength({ name, symbol, uri }: LaunchStrings): number {
  const metadata =
    4 + 32 + 32 + (4 + byteLength(name)) + (4 + byteLength(symbol)) + (4 + byteLength(uri)) + 4;
  return 166 + 68 + metadata;
}

/** Whether this name, symbol and uri land the mint on the one length pump
 * under-funds. A launch on these strings needs a rent top-up in the same
 * transaction, or it fails. */
export const hitsRentTrap = (strings: LaunchStrings): boolean =>
  tokenMintLength(strings) === MULTISIG_LEN;

/**
 * Every rule pump applies to the strings, applied before a transaction is
 * built. Throws with the sentence a page can print.
 *
 * The rent trap is a warning rather than a refusal here, because the fix is a
 * top-up the builder adds rather than a string the launcher must change; see
 * `hitsRentTrap`.
 */
export function assertLaunchStrings(strings: LaunchStrings): void {
  for (const field of ["name", "symbol", "uri"] as const) {
    const value = strings[field];
    if (typeof value !== "string" || value.length === 0) throw new Error(`${field} is missing`);
    const bytes = byteLength(value);
    const limit = PUMP_STRING_LIMITS[field];
    if (bytes > limit) {
      throw new Error(`${field} is ${bytes} bytes, over pump's limit of ${limit}`);
    }
  }
  if (!strings.uri.startsWith("https://") && !strings.uri.startsWith("http://127.0.0.1:")) {
    throw new Error("the metadata uri must be https, or a loopback address on a fork");
  }
}
