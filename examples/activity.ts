/**
 * Read postq's vault program from mainnet: who can change it, and the newest
 * vault transactions. Read-only; sends nothing.
 *
 *   pnpm example:activity [rpc url]
 */
import { readActivity, readProgram } from "../src/vault";

const rpc = process.argv[2] ?? process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com";

const program = await readProgram({ rpc });
console.log("program", program.programId);
console.log("upgrade authority", program.upgradeAuthority ?? "none", program.final ? "(final)" : "(can change)");
console.log("code written at slot", program.deployedSlot);

for (const event of await readActivity({ rpc, limit: 10 })) {
  const when = event.at === null ? "time unread" : new Date(event.at).toISOString();
  const moved = event.movedLamports === null ? "" : ` ${Number(event.movedLamports) / 1e9} SOL out`;
  console.log(when, event.kind, event.vault, `${moved} ${event.computeUnits ?? "?"} CU`.trim(), event.signature);
}
