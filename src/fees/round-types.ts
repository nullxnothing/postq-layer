/**
 * The payout preference the vendored round arithmetic groups holders by. The
 * layer's own API does not group by preference; the type is here so the
 * vendored module compiles unchanged.
 */
export type PayoutPreference =
  | { kind: "symbol"; symbol: string }
  | { kind: "as-received" }
  | { kind: "etc" };
