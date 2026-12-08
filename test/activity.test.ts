/**
 * The activity reader against the vault program's own mainnet history:
 * ./fixtures/postq-vault-mainnet.json is every transaction that had landed on
 * postqVdUX8AesiYj5TZepHLevagbLzxcWApwcZYaKg3 by 2026-12-08, as the node
 * serves them (`json` encoding, trimmed to the fields read). The deployment
 * itself is in there and must read as no event.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { foldVaultTransaction, POSTQ_VAULT, WINTERWALLET, type RawVaultTransaction } from "../src/vault";

const rows = JSON.parse(readFileSync(new URL("./fixtures/postq-vault-mainnet.json", import.meta.url), "utf8")) as RawVaultTransaction[];
const events = rows.map((row) => foldVaultTransaction(row));

describe("foldVaultTransaction on mainnet history", () => {
  it("reads the deployment as no event and the rest as open, spend, close", () => {
    expect(rows.map((row) => row.slot)).toEqual([478430952, 477294657, 477294590, 477294523, 477250765]);
    expect(events.map((event) => event?.kind ?? null)).toEqual(["open", "close", "spend", "open", null]);
  });

  it("reads the canary's amounts to the lamport", () => {
    const [, close, spend, open] = events;
    expect(open!.movedLamports).toBeNull();
    expect(spend!.movedLamports).toBe(1_000_000n);
    expect(close!.movedLamports).toBe(9_000_000n);
  });

  it("names one vault across the canary's open, spend and close, and a program address", () => {
    const [second, close, spend, open] = events;
    expect(new Set([open!.vault, spend!.vault, close!.vault]).size).toBe(1);
    expect(second!.vault).not.toBe(open!.vault);
    expect(open!.vault).not.toBe(POSTQ_VAULT.programId.toBase58());
  });

  it("reads each root the vault moved to, and they differ", () => {
    const roots = events.filter((event) => event !== null).map((event) => event.nextRoot);
    expect(roots.every((root) => /^[0-9a-f]{64}$/.test(root))).toBe(true);
    expect(new Set(roots).size).toBe(roots.length);
  });

  it("keeps the compute each one used", () => {
    expect(events.filter((event) => event !== null).every((event) => (event.computeUnits ?? 0) > 300_000)).toBe(true);
  });

  it("passes over failed transactions and other programs", () => {
    const failed = { ...rows[0]!, meta: { ...rows[0]!.meta!, err: { InstructionError: [2, "Custom"] } } };
    expect(foldVaultTransaction(failed)).toBeNull();
    expect(foldVaultTransaction(rows[0]!, WINTERWALLET)).toBeNull();
  });
});
