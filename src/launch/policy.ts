/**
 * What the vendored launch builders import from the app's launch policy, cut
 * down to what they read. Nothing here names an address: an integrator's fee
 * wallet, distributor and treasury reach the builders only as arguments.
 */

/** Basis points in a whole: pump's fee-sharing config sums to this. */
export const BPS_TOTAL = 10_000;

/** The most the mint's Token-2022 rent top-up can ever be (two bytes of rent,
 * measured); anything above it means the cluster priced rent oddly. */
export const MAX_RENT_TOP_UP_LAMPORTS = 100_000;

/**
 * Not an address. The vendored builder writes a launch fee transfer only when
 * it is handed a fee above zero, and `buildLaunch` always hands it zero and
 * appends the integrator's own transfer instead. Should anything pass a fee
 * through, this string fails `new PublicKey(...)` and the build stops rather
 * than paying a wallet nobody named.
 */
export const LAUNCH_FEE_WALLET = "unset: buildLaunch appends the integrator's own fee transfer";

/** The fields of the app's launch config the pump builder reads. */
export type LaunchConfig = { shape: "create_v2" | "create" };

/** The fields of the app's launch request the pump builder reads. */
export type LaunchRequest = { name: string; symbol: string; uri: string };
