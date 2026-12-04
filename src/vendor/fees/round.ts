/**
 * The payout round as the policy states it (policy.ts): floor-driven, or the
 * longest wait; shares by balance, time-weighted over the round's snapshots;
 * a share below the per-holder floor accrues and pays when it crosses. Pure
 * arithmetic on bigints; the operator numbers are passed in explicitly and
 * are never read from policy.ts's nulls here.
 */
import type { PayoutPreference } from "../../fees/round-types";

export type RoundNumbers = {
  roundFloorUsd: number;
  longestWaitMinutes: number;
  holderFloorUsd: number;
};

export function assertRoundNumbers(numbers: {
  roundFloorUsd: number | null;
  longestWaitMinutes: number | null;
  holderFloorUsd: number | null;
}): RoundNumbers {
  const { roundFloorUsd, longestWaitMinutes, holderFloorUsd } = numbers;
  if (roundFloorUsd === null || longestWaitMinutes === null || holderFloorUsd === null) {
    throw new Error("the operator numbers are not set; the docs say so and the crank does not guess");
  }
  for (const [name, value] of Object.entries(numbers)) {
    if (!Number.isFinite(value) || (value as number) < 0) throw new Error(`${name} must be a non-negative number`);
  }
  return { roundFloorUsd, longestWaitMinutes, holderFloorUsd };
}

export type RoundDecision =
  | { run: true; reason: "floor" | "longest-wait" }
  | { run: false; reason: "below-floor" | "nothing" };

export function decideRound(args: {
  distributableUsd: number;
  minutesSinceLastRound: number | null;
  numbers: RoundNumbers;
}): RoundDecision {
  const { distributableUsd, minutesSinceLastRound, numbers } = args;
  if (distributableUsd <= 0) return { run: false, reason: "nothing" };
  if (distributableUsd >= numbers.roundFloorUsd) return { run: true, reason: "floor" };
  if (minutesSinceLastRound !== null && minutesSinceLastRound >= numbers.longestWaitMinutes) {
    return { run: true, reason: "longest-wait" };
  }
  return { run: false, reason: "below-floor" };
}

export type Snapshot = { at: number; balances: Map<string, bigint> };

/** Equal-weight mean of each holder's balance across the snapshots; a holder
 * absent from a snapshot counts as zero there, so selling mid-round dilutes
 * the share and buying late earns only the tail. */
export function timeWeightedBalances(snapshots: Snapshot[]): Map<string, bigint> {
  if (snapshots.length === 0) throw new Error("a round needs at least one snapshot");
  const sums = new Map<string, bigint>();
  for (const snapshot of snapshots) {
    for (const [owner, amount] of snapshot.balances) sums.set(owner, (sums.get(owner) ?? 0n) + amount);
  }
  const count = BigInt(snapshots.length);
  const weighted = new Map<string, bigint>();
  for (const [owner, sum] of sums) {
    const mean = sum / count;
    if (mean > 0n) weighted.set(owner, mean);
  }
  return weighted;
}

export type Share = { owner: string; units: bigint };

/** Pro rata by weighted balance with floor division; the residue is carry. */
export function proRataShares(distributable: bigint, weights: Map<string, bigint>): { shares: Share[]; residue: bigint } {
  const total = [...weights.values()].reduce((sum, w) => sum + w, 0n);
  if (total === 0n || distributable === 0n) return { shares: [], residue: distributable };
  let sent = 0n;
  const shares: Share[] = [];
  for (const [owner, weight] of weights) {
    const units = (distributable * weight) / total;
    if (units === 0n) continue;
    shares.push({ owner, units });
    sent += units;
  }
  return { shares, residue: distributable - sent };
}

export type AccrualLedger = Record<string, string>;

/** Shares below the per-holder floor are held back and remembered; a holder
 * is paid the whole accrual the round its total crosses the floor. */
export function applyHolderFloor(args: {
  shares: Share[];
  floorUnits: bigint;
  accrued: AccrualLedger;
}): { payable: Share[]; accrued: AccrualLedger; heldBack: bigint } {
  const accrued: AccrualLedger = { ...args.accrued };
  const payable: Share[] = [];
  let heldBack = 0n;
  for (const share of args.shares) {
    const carried = BigInt(accrued[share.owner] ?? "0");
    const total = share.units + carried;
    if (total >= args.floorUnits) {
      payable.push({ owner: share.owner, units: total });
      delete accrued[share.owner];
      continue;
    }
    accrued[share.owner] = total.toString();
    heldBack += share.units;
  }
  return { payable, accrued, heldBack };
}

export type PreferenceGroup = { key: string; owners: string[] };

/** Holders grouped by what they asked to be paid in; no memo means the house
 * stock. Group keys are upper-cased symbols, "as-received" or "etc". */
export function groupByPreference(
  owners: string[],
  preferences: Map<string, PayoutPreference>,
  houseSymbol: string,
): PreferenceGroup[] {
  const groups = new Map<string, string[]>();
  for (const owner of owners) {
    const preference = preferences.get(owner);
    const key =
      preference === undefined
        ? houseSymbol.toUpperCase()
        : preference.kind === "symbol"
          ? preference.symbol.toUpperCase()
          : preference.kind;
    groups.set(key, [...(groups.get(key) ?? []), owner]);
  }
  return [...groups.entries()].map(([key, members]) => ({ key, owners: members }));
}

/** Dollars to base units at a unit price, rounded up so a floor is never
 * cleared by rounding. */
export function usdToUnits(usd: number, unitPriceUsd: number, decimals: number): bigint {
  if (unitPriceUsd <= 0) throw new Error("a unit price must be positive");
  const scale = 10 ** decimals;
  return BigInt(Math.ceil((usd / unitPriceUsd) * scale));
}
