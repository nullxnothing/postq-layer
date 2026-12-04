/**
 * pump's measured string limits and the Token-2022 rent trap, kept here so
 * the claim and launch builders can import them by
 * the name they have always had.
 *
 * The implementation is in `../launch/strings.ts`, because the build
 * route has to apply the same numbers and the site deploys on its own,
 * where a file above it cannot be imported. One set of numbers, one place they
 * can be wrong.
 */
export {
  assertLaunchStrings,
  byteLength,
  hitsRentTrap,
  MULTISIG_LEN,
  MULTISIG_PADDED_LEN,
  PUMP_STRING_LIMITS,
  tokenMintLength,
  type LaunchStrings,
} from "../launch/strings";
