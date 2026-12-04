/**
 * What a pump coin's shareholders can claim now, who holds the coin, and how
 * a payout of the distributor's share would split across them. Read only:
 * the claim is built and simulated, never signed or sent.
 *
 *   RPC_URL=<an RPC that serves getProgramAccounts> MINT=<a pump coin with fee sharing> \
 *   PAYER=<any wallet with a little SOL> pnpm example:fees
 */
import { PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { claimInstructions, planPayout, readClaimable, readShareholders, snapshotHolders } from "../src/fees";
import { simulateUnsigned, toConnection } from "../src/launch";

const env = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`set ${name}`);
  return value;
};

const rpc = env("RPC_URL");
const mint = env("MINT");
const payer = env("PAYER");

const claimable = await readClaimable({ venue: "pump", rpc, mint });
console.log("claimable lamports", { curve: claimable.curve, amm: claimable.amm, total: claimable.total });

const shareholders = await readShareholders({ venue: "pump", rpc, mint });
console.log("shareholders", shareholders);

const instructions = claimInstructions({ venue: "pump", payer, mint, shareholders, sweepAmm: claimable.amm > 0n });
const { blockhash } = await toConnection(rpc).getLatestBlockhash("confirmed");
const claim = new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: blockhash, instructions }).compileToV0Message());
const simulated = await simulateUnsigned(rpc, Buffer.from(claim.serialize()).toString("base64"));
console.log("simulated claim:", simulated.err ? `failed ${JSON.stringify(simulated.err)}` : `ok, ${simulated.unitsConsumed} CU`);

// Exclude the distributor itself and anything else that should not be paid.
const snapshot = await snapshotHolders({ rpc, mint, exclude: shareholders });
console.log(`${snapshot.balances.size} holders, ${snapshot.excluded.length} excluded`);

// Plan as if the distributor had been credited 0.1 SOL, with a 0.0001 SOL floor.
const plan = planPayout({ amountLamports: 100_000_000n, balances: snapshot.balances, floorLamports: 100_000n });
console.log(`would pay ${plan.payouts.length} holders ${plan.totalLamports} lamports; ${plan.heldBack} held under the floor; residue ${plan.residue}`);
console.log(plan.payouts.slice(0, 5));
