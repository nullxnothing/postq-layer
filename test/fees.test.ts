import { ComputeBudgetProgram, Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { describe, expect, it } from "vitest";

import { claimInstructions, planPayout, snapshotHolders } from "../src/fees";

const alice = Keypair.generate().publicKey.toBase58();
const bob = Keypair.generate().publicKey.toBase58();
const carol = Keypair.generate().publicKey.toBase58();

describe("planPayout", () => {
  it("splits pro rata with floor division and reports the residue", () => {
    const plan = planPayout({ amountLamports: 1_000n, balances: new Map([[alice, 2n], [bob, 1n]]) });
    expect(plan.payouts).toEqual([
      { owner: alice, lamports: 666n },
      { owner: bob, lamports: 333n },
    ]);
    expect(plan.residue).toBe(1n);
    expect(plan.totalLamports + plan.residue).toBe(1_000n);
  });

  it("holds a share under the floor on the ledger and pays it once it crosses", () => {
    const balances = new Map([[alice, 99n], [bob, 1n]]);
    const first = planPayout({ amountLamports: 10_000n, balances, floorLamports: 150n });
    expect(first.payouts).toEqual([{ owner: alice, lamports: 9_900n }]);
    expect(first.accrued).toEqual({ [bob]: "100" });
    expect(first.heldBack).toBe(100n);
    const second = planPayout({ amountLamports: 10_000n, balances, floorLamports: 150n, accrued: first.accrued });
    expect(second.payouts).toContainEqual({ owner: bob, lamports: 200n });
    expect(second.accrued).toEqual({});
  });

  it("pays nobody and carries everything when nobody holds", () => {
    const plan = planPayout({ amountLamports: 500n, balances: new Map() });
    expect(plan.payouts).toEqual([]);
    expect(plan.residue).toBe(500n);
  });
});

describe("snapshotHolders", () => {
  it("sums balances per owner and drops listed and off-curve owners", async () => {
    const mint = Keypair.generate().publicKey;
    const pda = PublicKey.findProgramAddressSync([Buffer.from("pool")], TOKEN_PROGRAM_ID)[0];
    const account = (owner: string | PublicKey, amount: bigint) => {
      const data = Buffer.alloc(40);
      new PublicKey(owner).toBuffer().copy(data, 0);
      data.writeBigUInt64LE(amount, 32);
      return { pubkey: Keypair.generate().publicKey, account: { data } };
    };
    const connection = {
      getAccountInfo: async () => ({ owner: TOKEN_PROGRAM_ID, data: Buffer.alloc(82), lamports: 1, executable: false }),
      getProgramAccounts: async () => [account(alice, 5n), account(alice, 7n), account(bob, 3n), account(carol, 9n), account(pda, 100n)],
    } as unknown as Connection;
    const snapshot = await snapshotHolders({ rpc: connection, mint: mint.toBase58(), exclude: [carol] });
    expect([...snapshot.balances]).toEqual([
      [alice, 12n],
      [bob, 3n],
    ]);
    expect(snapshot.excluded).toEqual([
      { owner: carol, reason: "listed" },
      { owner: pda.toBase58(), reason: "off-curve" },
    ]);
  });
});

describe("claimInstructions", () => {
  it("sweeps, then distributes to the recorded shareholders in order", () => {
    const shareholders = [alice, bob];
    const list = claimInstructions({ venue: "pump", payer: carol, mint: Keypair.generate().publicKey.toBase58(), shareholders, sweepAmm: false });
    expect(list[0]!.programId.equals(ComputeBudgetProgram.programId)).toBe(true);
    expect(list).toHaveLength(3);
    const distribute = list.at(-1)!;
    expect(distribute.keys.slice(-2).map((key) => key.pubkey.toBase58())).toEqual(shareholders);
    expect(claimInstructions({ venue: "pump", payer: carol, mint: Keypair.generate().publicKey.toBase58(), shareholders, sweepAmm: true })).toHaveLength(4);
  });
});
