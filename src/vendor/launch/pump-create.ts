/**
 * What postq writes into pump's `create_v2` beyond the coin's strings, in one
 * place: the build passes these to pump's SDK, the browser's read holds the
 * bytes to them, and the page prints them as the pad's fixed terms.
 *
 * `create_v2(name, symbol, uri, creator, is_mayhem_mode, is_cashback_enabled)`
 * plus an optional quote mint in its remaining accounts (pump SDK 1.36.0).
 *
 * - Mayhem off: a mayhem coin mints a second supply to pump's mayhem vault and
 *   pays its fees to other recipients, so the first buy's quote and the fee
 *   recipients the read allows would both be wrong. Not rehearsed on a fork.
 * - Cashback off: a cashback coin pays the creator fee to traders' volume
 *   accumulators (the IDL's `sell` docs), which is the fee postq's split pays
 *   holders from. A cashback coin would pay its holders nothing.
 * - Quote SOL: holders are paid in SOL and the split is written against SOL.
 */
export const PUMP_CREATE = Object.freeze({ mayhemMode: false, cashback: false, quote: "SOL" as const });

/** `create_v2`'s own accounts, without remaining accounts. A quote mint other
 * than SOL is passed as three more, so a longer list is a coin quoted in
 * something else. Measured on the SDK: 16, and 19 with a quote mint. */
export const CREATE_V2_ACCOUNTS = 16;
