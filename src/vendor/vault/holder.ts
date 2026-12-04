/**
 * The holder's transactions: open a vault, spend from it, move what is left
 * to a fresh vault. Keys and signatures come from ./vault-key, which runs in
 * the holder's browser; this file only puts their bytes into instructions.
 * Nothing here is sent by postq: the holder (or a relayer they pick) pays the
 * fee and sends, and no ed25519 key gains any power over the vault by doing so.
 */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";

import { nextPosition, type KeyPosition } from "./keys";
import {
  advancePreimage,
  currentPosition,
  openedByHolder,
  rootAt,
  signAdvance,
  signOpening,
  vaultId,
  type SignedLog,
  type VaultKeys,
} from "./vault-key";
import {
  advanceInstruction,
  closeInner,
  initializeInstruction,
  planAccounts,
  planAdvance,
  walletAddress,
  withdrawInner,
  type WalletAccount,
} from "./program";

/**
 * The Initialize for the holder's vault. After it lands, read the wallet back
 * and call `openedByHolder` before registering: the next root in this
 * instruction is not covered by the signature, so a copy sent first with
 * another root would own the wallet.
 */
export async function openVault(keys: VaultKeys, payer: PublicKey): Promise<{
  instruction: TransactionInstruction;
  id: Uint8Array;
  address: PublicKey;
  expectedRoot: Uint8Array;
}> {
  const opening = await signOpening(keys);
  return {
    instruction: initializeInstruction({ payer, id: opening.id, signature: opening.signature, nextRoot: opening.nextRoot, program: keys.program }),
    id: opening.id,
    address: walletAddress(opening.id, keys.program).address,
    expectedRoot: opening.nextRoot,
  };
}

async function positionOf(keys: VaultKeys, wallet: WalletAccount, hint?: KeyPosition): Promise<KeyPosition> {
  const position = await currentPosition(keys, wallet, hint);
  if (!position) throw new Error("this wallet's current key is not one of this phrase's; refusing to sign");
  return position;
}

/** Sign and build an Advance that runs `inner` as the wallet, rotating to the next key. */
async function advance(args: {
  keys: VaultKeys;
  wallet: WalletAccount;
  inner: TransactionInstruction[];
  log: SignedLog;
  hint?: KeyPosition;
}): Promise<{ instruction: TransactionInstruction; position: KeyPosition; newRoot: Uint8Array }> {
  const position = await positionOf(args.keys, args.wallet, args.hint);
  const program = args.keys.program;
  const address = walletAddress(args.wallet.id, program).address;
  const plan = planAdvance(address, args.inner);
  const newRoot = await rootAt(args.keys, nextPosition(position));
  const parts = advancePreimage({
    program,
    id: args.wallet.id,
    currentRoot: args.wallet.root,
    newRoot,
    accounts: planAccounts(plan),
    payload: plan.payload,
  });
  const signature = await signAdvance(args.keys, position, parts, args.log);
  return { instruction: advanceInstruction(plan, signature, newRoot, program), position, newRoot };
}

/**
 * Spend `lamports` to `receiver`. The rest stays in the vault under the next
 * key; the key that signed this never opens it again. The program refuses a
 * withdrawal that would take the account under its rent-exempt minimum.
 */
export async function spendFromVault(args: {
  keys: VaultKeys;
  wallet: WalletAccount;
  receiver: PublicKey;
  lamports: bigint;
  log: SignedLog;
  hint?: KeyPosition;
}): Promise<{ instruction: TransactionInstruction; position: KeyPosition; newRoot: Uint8Array }> {
  const program = args.keys.program;
  const address = walletAddress(args.wallet.id, program).address;
  return advance({ ...args, inner: [withdrawInner(address, args.receiver, args.lamports, program)] });
}

/**
 * Spend `lamports` to `receiver` and move everything left into a second vault
 * the holder has already opened (another wallet index of the same phrase).
 * The old wallet is closed. This is the site's "the rest moves to a fresh
 * vault" taken literally; `spendFromVault` does the same in place,
 * since the old key is retired either way.
 *
 * Two traps, both shown against the deployed program in the fork rehearsal:
 * - the fresh vault must be open and the holder's before a lamport goes in,
 *   or a front-run Initialize takes it with the lamports inside;
 * - a closed wallet can be opened again by anyone, by resending its original
 *   Initialize signature, which is public. So the holder's registration must
 *   name the fresh vault, confirmed, before this transaction is sent
 *   (see the README), or the crank could pay into the reopened wallet.
 *   The memo does not fit in the same legacy transaction (1,353 bytes measured);
 *   in one transaction v1 (SIMD-0385) the two fit (1,360 bytes) and land
 *   atomically, shown on a mainnet fork.
 */
export async function spendAndMove(args: {
  keys: VaultKeys;
  wallet: WalletAccount;
  receiver: PublicKey | null;
  lamports: bigint;
  freshKeys: VaultKeys;
  freshWallet: WalletAccount;
  log: SignedLog;
  hint?: KeyPosition;
}): Promise<{ instruction: TransactionInstruction; position: KeyPosition; newRoot: Uint8Array; fresh: PublicKey }> {
  const program = args.keys.program;
  if (args.freshKeys.program.name !== program.name) throw new Error("the fresh vault is on another program; close into a wallet instead");
  const address = walletAddress(args.wallet.id, program).address;
  const fresh = walletAddress(args.freshWallet.id, program).address;
  if (fresh.equals(address)) throw new Error("the fresh vault is this vault");
  if (!(await openedByHolder(args.freshKeys, args.freshWallet))) {
    throw new Error("the fresh vault is not open under this phrase; open it and check it before moving anything in");
  }
  const inner = [
    ...(args.receiver && args.lamports > 0n ? [withdrawInner(address, args.receiver, args.lamports, program)] : []),
    closeInner(address, fresh, program),
  ];
  return { ...(await advance({ ...args, inner })), fresh };
}

/** The holder's vault address and id, for the registration memo. */
export async function vaultOf(keys: VaultKeys): Promise<{ id: Uint8Array; address: PublicKey }> {
  const id = await vaultId(keys);
  return { id, address: walletAddress(id, keys.program).address };
}
