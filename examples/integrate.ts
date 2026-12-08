/**
 * The four calls of INTEGRATE.md as one function, so the guide's code is
 * typechecked with the package. `send` is the integrator's own: set the fee
 * payer and blockhash, have the user's wallet sign, confirm.
 */
import { Connection, PublicKey, Transaction } from "@solana/web3.js";

import {
  advanceComputeLimit,
  depositInstruction,
  newPhrase,
  openedByHolder,
  openVault,
  POSTQ_VAULT,
  readVault,
  vaultKeyFromPhrase,
  withdraw,
  type SignedLog,
} from "../src/vault";

export async function depositAndWithdraw(args: {
  connection: Connection;
  user: PublicKey;
  log: SignedLog;
  send: (transaction: Transaction) => Promise<string>;
}): Promise<{ phrase: string; vault: string }> {
  const { connection, user, log, send } = args;

  const phrase = newPhrase();
  const keys = await vaultKeyFromPhrase(phrase, 0, POSTQ_VAULT);

  const opened = await openVault({ keys, payer: user.toBase58() });
  await send(new Transaction().add(advanceComputeLimit(), opened.instruction));

  const { wallet } = await readVault({ rpc: connection, address: opened.address, program: POSTQ_VAULT });
  if (!wallet || !(await openedByHolder(keys, wallet))) throw new Error("not this user's vault");

  await send(new Transaction().add(depositInstruction(user, new PublicKey(opened.address), 50_000_000n)));

  const fresh = await readVault({ rpc: connection, address: opened.address, program: POSTQ_VAULT });
  if (!fresh.wallet || fresh.closed) throw new Error("the vault is not open");
  const spent = await withdraw({ keys, wallet: fresh.wallet, receiver: user.toBase58(), lamports: 10_000_000n, log });
  await send(new Transaction().add(advanceComputeLimit(), spent.instruction));

  return { phrase, vault: opened.address };
}
