import { describe, expect, it } from "vitest";

import * as fees from "../src/fees";
import * as launch from "../src/launch";
import * as vault from "../src/vault";
import * as venues from "../src/venues";

const fns = (module: Record<string, unknown>, names: string[]) => {
  for (const name of names) expect(typeof module[name], name).toBe("function");
};

describe("the public API", () => {
  it("launch builds pump and names the other pads as unsupported", async () => {
    fns(launch, ["buildLaunch", "launchShareholders", "simulateUnsigned", "messageCeiling", "createFeeSharingConfigIx", "updateFeeSharesV2Ix", "encodeShareholders"]);
    expect(launch.LAUNCH_VENUES).toEqual(["pump"]);
    for (const venue of ["meteora", "raydium", "stonkfun", "bags"] as const) {
      await expect(
        launch.buildLaunch({
          venue,
          coin: { name: "a", symbol: "A", uri: "https://example.com/a.json" },
          creator: "11111111111111111111111111111112",
          mint: "11111111111111111111111111111113",
          distributor: "11111111111111111111111111111114",
          split: { distributorBps: 5_000, creatorBps: 5_000 },
          rpc: "http://127.0.0.1:1",
        }),
      ).rejects.toBeInstanceOf(launch.LaunchVenueUnsupported);
    }
  });

  it("fees exposes claim, snapshot and plan", () => {
    fns(fees, ["readClaimable", "readShareholders", "claimInstructions", "snapshotHolders", "planPayout", "proRataShares", "applyHolderFloor"]);
    expect(fees.CLAIM_VENUES).toEqual(["pump"]);
  });

  it("vault exposes keys, open, register and withdraw", () => {
    fns(vault, ["vaultKeyFromPhrase", "newPhrase", "isValidPhrase", "openVault", "readVault", "registerVault", "withdraw", "vaultOf", "openedByHolder", "memoryLog"]);
    expect(vault.WINTERWALLET_PROGRAM_ID.toBase58()).toBe("winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa");
  });

  it("venues lists the five pads with a colour, a mark that exists and a fee route", async () => {
    const { existsSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    expect(venues.VENUE_IDS).toEqual(["pump", "meteora", "raydium", "stonkfun", "bags"]);
    for (const venue of venues.VENUES) {
      expect(venue.color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(existsSync(fileURLToPath(new URL(`../${venue.logo}`, import.meta.url))), venue.logo).toBe(true);
      expect(["on-chain", "off-chain", "api"]).toContain(venue.feeRoute);
    }
    expect(venues.venueById("stonkfun").feeRoute).toBe("off-chain");
    expect(venues.venueById("bags").feeRoute).toBe("api");
    expect(venues.isVenueId("pump")).toBe(true);
    expect(venues.isVenueId("nope")).toBe(false);
  });
});
