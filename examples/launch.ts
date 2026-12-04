/**
 * Build a pump.fun launch whose creator fee pays your distributor, then
 * simulate it. Nothing is signed or sent: the simulation runs with signature
 * checks off and a replaced blockhash.
 *
 *   RPC_URL=https://api.mainnet-beta.solana.com \
 *   CREATOR=<a wallet with ~0.03 SOL> DISTRIBUTOR=<your distributor> \
 *   pnpm example:launch
 */
import { Keypair } from "@solana/web3.js";

import { buildLaunch, simulateUnsigned } from "../src/launch";

const env = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`set ${name}`);
  return value;
};

const rpc = env("RPC_URL");
const creator = env("CREATOR");
const distributor = env("DISTRIBUTOR");
// The coin's mint keypair. A real launch keeps it to co-sign; here it is thrown away.
const mint = Keypair.generate();

const built = await buildLaunch({
  venue: "pump",
  coin: { name: "Layer Example", symbol: "LAYEREX", uri: "https://example.com/layer-example.json" },
  creator,
  mint: mint.publicKey.toBase58(),
  distributor,
  split: { distributorBps: 5_000, creatorBps: 5_000 },
  rpc,
});

console.log("shareholders", built.shareholders);
console.log("launch", { bytes: built.launch.messageBytes, ceiling: built.launch.ceilingBytes, fits: built.launch.fits });
console.log("split ", { bytes: built.split.messageBytes, ceiling: built.split.ceilingBytes, fits: built.split.fits });

if (built.launch.transaction) {
  const result = await simulateUnsigned(rpc, built.launch.transaction);
  console.log("simulated launch:", result.err ? `failed ${JSON.stringify(result.err)}` : `ok, ${result.unitsConsumed} CU`);
  if (result.err) console.log(result.logs.slice(-8).join("\n"));
}
// The split transaction names a fee-sharing config that exists only once the
// launch has landed, so it cannot be simulated before that.
