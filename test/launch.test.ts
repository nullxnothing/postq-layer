import { Keypair, PublicKey, SystemInstruction, SystemProgram, VersionedTransaction, type Connection } from "@solana/web3.js";
import { describe, expect, it } from "vitest";

import { buildLaunch, launchShareholders, type BuildLaunchArgs } from "../src/launch";
import { launchInstructions } from "../src/vendor/launch/instructions";
import { decodeShareholderVector, sharingConfigPda } from "../src/vendor/pump/lib";

const creator = Keypair.generate().publicKey.toBase58();
const mint = Keypair.generate().publicKey.toBase58();
const distributor = Keypair.generate().publicKey.toBase58();
const treasury = Keypair.generate().publicKey.toBase58();
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";

/** Nothing here is read from a cluster except rent, and only for the rent-trap strings. */
const offline = { getMinimumBalanceForRentExemption: async (bytes: number) => 6_960 * (bytes + 128) } as unknown as Connection;

const args = (over: Partial<BuildLaunchArgs> = {}): BuildLaunchArgs => ({
  venue: "pump",
  coin: { name: "Layer Coin", symbol: "LAYER", uri: "https://example.com/layer.json" },
  creator,
  mint,
  distributor,
  split: { distributorBps: 5_000, creatorBps: 2_500, treasury: { address: treasury, bps: 2_500 } },
  rpc: offline,
  blockhash: BLOCKHASH,
  ...over,
});

describe("buildLaunch on pump", () => {
  it("writes the integrator's distributor into the shareholder list, admin revoked in the same instruction", async () => {
    const built = await buildLaunch(args());
    expect(built.shareholders.map((s) => [s.role, s.address, s.bps])).toEqual([
      ["distributor", distributor, 5_000],
      ["treasury", treasury, 2_500],
      ["creator", creator, 2_500],
    ]);
    expect(built.sharingConfig).toBe(sharingConfigPda(new PublicKey(mint)).toBase58());
    // sweep_creator_fee, create_fee_sharing_config, update_fee_shares_v2.
    expect(built.instructions.split).toHaveLength(3);
    expect(Array.from(built.instructions.split[0]!.data)).toEqual([32, 246, 191, 52, 8, 201, 73, 186]);
    const update = built.instructions.split[2]!;
    const written = decodeShareholderVector(Buffer.from(update.data.subarray(8)));
    expect(written.map((s) => [s.address.toBase58(), s.shareBps])).toEqual([
      [distributor, 5_000],
      [treasury, 2_500],
      [creator, 2_500],
    ]);
    expect(built.launch.fits).toBe(true);
    expect(built.split.fits).toBe(true);
    const tx = VersionedTransaction.deserialize(Buffer.from(built.launch.transaction!, "base64"));
    expect(tx.message.recentBlockhash).toBe(BLOCKHASH);
    expect(tx.message.header.numRequiredSignatures).toBe(2);
  });

  it("appends the integrator's launch fee last, to the wallet it names", async () => {
    const feeWallet = Keypair.generate().publicKey;
    const built = await buildLaunch(args({ launchFee: { to: feeWallet.toBase58(), lamports: 20_000_000 } }));
    const last = built.instructions.launch.at(-1)!;
    expect(last.programId.equals(SystemProgram.programId)).toBe(true);
    const transfer = SystemInstruction.decodeTransfer(last);
    expect(transfer.toPubkey.equals(feeWallet)).toBe(true);
    expect(transfer.lamports).toBe(20_000_000n);
    const free = await buildLaunch(args());
    expect(free.instructions.launch.some((ix) => ix.programId.equals(SystemProgram.programId))).toBe(false);
  });

  it("refuses a split that does not total 10,000 bps, and a creator who is also the distributor", async () => {
    await expect(buildLaunch(args({ split: { distributorBps: 5_000, creatorBps: 4_000 } }))).rejects.toThrow(/10000/);
    expect(() => launchShareholders({ creator, distributor: creator, split: { distributorBps: 5_000, creatorBps: 5_000 } })).toThrow(/cannot also be/);
  });

  it("refuses strings pump would refuse", async () => {
    await expect(buildLaunch(args({ coin: { name: "x".repeat(33), symbol: "A", uri: "https://example.com" } }))).rejects.toThrow();
  });

  it("never lets the vendored builder pay a fee wallet nobody named", async () => {
    await expect(
      launchInstructions({
        config: { shape: "create_v2" },
        connection: offline,
        creator: new PublicKey(creator),
        mint: new PublicKey(mint),
        body: { name: "a", symbol: "A", uri: "https://example.com/a.json" },
        shareholders: [{ address: new PublicKey(distributor), shareBps: 10_000 }],
        online: null as never,
        global: null as never,
        firstBuyLamports: 0,
        feeLamports: 1,
      }),
    ).rejects.toThrow();
  });
});
