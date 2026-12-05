/**
 * No address reaches an integrator unless they passed it in: every 32-byte
 * base58 literal in the source is a public program or a well-known account,
 * and every address the modules export is one of those too.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";

import * as fees from "../src/fees";
import * as launch from "../src/launch";
import * as vault from "../src/vault";
import * as venues from "../src/venues";

/** Public programs and accounts the layer names, each with whose it is. */
const ALLOWED: Record<string, string> = {
  "11111111111111111111111111111111": "system program",
  So11111111111111111111111111111111111111112: "wrapped SOL mint",
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "pump program",
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: "PumpSwap program",
  pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ: "pump fees program",
  metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s: "Metaplex token metadata program",
  winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa: "Blueshift winterwallet program",
  "21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT": "winterwallet upgrade authority (Blueshift's, public on chain)",
  postqVdUX8AesiYj5TZepHLevagbLzxcWApwcZYaKg3: "postq vault program (final, no upgrade authority)",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "SPL memo program",
};

const root = fileURLToPath(new URL("..", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith(".ts") ? [path] : [];
  });
}

const is32 = (token: string): boolean => {
  try {
    return bs58.decode(token).length === 32;
  } catch {
    return false;
  }
};

describe("addresses in the layer", () => {
  it("names no address in its source but public programs and well-known accounts", () => {
    const found = new Map<string, string>();
    for (const file of [...files(join(root, "src")), ...files(join(root, "examples"))]) {
      for (const token of readFileSync(file, "utf8").match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) ?? []) {
        if (is32(token) && !(token in ALLOWED)) found.set(token, file);
      }
    }
    expect([...found]).toEqual([]);
  });

  it("exports no address but those", () => {
    const seen: string[] = [];
    const walk = (value: unknown, depth: number) => {
      if (depth > 4 || value === null || value === undefined) return;
      if (value instanceof PublicKey) return void seen.push(value.toBase58());
      if (typeof value === "string") return void (is32(value) && seen.push(value));
      if (Array.isArray(value)) return value.forEach((entry) => walk(entry, depth + 1));
      if (typeof value === "object") for (const entry of Object.values(value)) walk(entry, depth + 1);
    };
    for (const module of [launch, fees, vault, venues]) walk({ ...module }, 0);
    expect(seen.filter((address) => !(address in ALLOWED))).toEqual([]);
  });
});
