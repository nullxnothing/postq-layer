/**
 * Reading a vault program from the outside: who can still change it, and what
 * has landed on it. For an integrator who wants to check both before routing
 * value in, and to show users the transactions behind a vault.
 *
 * Read-only. `readProgram` and `readActivity` use standard RPC methods, so
 * any node works; `foldVaultTransaction` is the pure half, for callers who
 * already hold raw transactions from a bulk endpoint.
 */
import bs58 from "bs58";
import { Connection, PublicKey } from "@solana/web3.js";

import { DISCRIMINATOR } from "../vendor/vault/program";
import { POSTQ_VAULT, signatureLength, type VaultProgram } from "../vendor/vault/profile";

export type VaultEventKind = "open" | "spend" | "close";

export type VaultEvent = {
  signature: string;
  slot: number;
  /** Block time in milliseconds, or null when the node did not give one. */
  at: number | null;
  kind: VaultEventKind;
  /** The vault account the transaction acted on. */
  vault: string;
  /** The root the vault holds after this transaction, hex. A close leaves the closed marker. */
  nextRoot: string;
  /** Lamports that left the vault account, for a spend or a close. */
  movedLamports: bigint | null;
  computeUnits: number | null;
};

export type ProgramFacts = {
  programId: string;
  /** null when the program has no upgrade authority. */
  upgradeAuthority: string | null;
  /** True when nobody can change the program's code. */
  final: boolean;
  /** The slot the program's code was last written in. */
  deployedSlot: number;
};

type RawInstruction = { programIdIndex: number; data: string; accounts?: number[] };

/** A landed transaction in the node's `json` encoding, reduced to what is read here. */
export type RawVaultTransaction = {
  slot: number;
  blockTime?: number | null;
  transaction: { signatures: string[]; message: { accountKeys: string[]; instructions: RawInstruction[] } };
  meta: {
    err: unknown;
    computeUnitsConsumed?: number;
    preBalances?: number[];
    postBalances?: number[];
    innerInstructions?: { instructions: RawInstruction[] }[] | null;
    loadedAddresses?: { writable?: string[]; readonly?: string[] } | null;
  } | null;
};

const decode = (data: string): Uint8Array | null => {
  try {
    return bs58.decode(data);
  } catch {
    return null;
  }
};

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * One landed transaction as a vault event, or null when it is not one: a
 * failed transaction, the program's own deployment, or a transaction that only
 * mentions the program. Pure.
 */
export function foldVaultTransaction(row: RawVaultTransaction, program: VaultProgram = POSTQ_VAULT): VaultEvent | null {
  const meta = row.meta;
  if (!meta || meta.err) return null;
  const programId = program.programId.toBase58();
  const keys = [
    ...row.transaction.message.accountKeys,
    ...(meta.loadedAddresses?.writable ?? []),
    ...(meta.loadedAddresses?.readonly ?? []),
  ];
  const own = (ix: RawInstruction): boolean => keys[ix.programIdIndex] === programId;
  const top = row.transaction.message.instructions.filter(own);
  const inner = (meta.innerInstructions ?? []).flatMap((group) => group.instructions).filter(own);

  const length = signatureLength(program);
  for (const ix of top) {
    const data = decode(ix.data);
    if (!data || data.length < 1 + length + 32) continue;
    const isOpen = data[0] === DISCRIMINATOR.initialize;
    if (!isOpen && data[0] !== DISCRIMINATOR.advance) continue;
    // Initialize lists the payer first and the vault second; Advance lists the vault first.
    const vaultIndex = ix.accounts?.[isOpen ? 1 : 0];
    const vault = vaultIndex === undefined ? undefined : keys[vaultIndex];
    if (vaultIndex === undefined || !vault) continue;
    const closes = inner.some((entry) => decode(entry.data)?.[0] === DISCRIMINATOR.close);
    const kind: VaultEventKind = isOpen ? "open" : closes ? "close" : "spend";
    const before = meta.preBalances?.[vaultIndex];
    const after = meta.postBalances?.[vaultIndex];
    const moved = !isOpen && before !== undefined && after !== undefined && before > after ? BigInt(before - after) : null;
    return {
      signature: row.transaction.signatures[0]!,
      slot: row.slot,
      at: row.blockTime ? row.blockTime * 1000 : null,
      kind,
      vault,
      nextRoot: hex(data.subarray(1 + length, 1 + length + 32)),
      movedLamports: moved,
      computeUnits: meta.computeUnitsConsumed ?? null,
    };
  }
  return null;
}

const connect = (rpc: string | Connection): Connection => (typeof rpc === "string" ? new Connection(rpc, "confirmed") : rpc);

/**
 * Who can change a vault program. Check `final` before routing value into a
 * program you did not deploy: postq's reads true, with no upgrade authority.
 * Throws when the address is not an upgradeable program.
 */
export async function readProgram(args: { rpc: string | Connection; program?: VaultProgram }): Promise<ProgramFacts> {
  const program = args.program ?? POSTQ_VAULT;
  const connection = connect(args.rpc);
  const parsed = async (address: PublicKey): Promise<Record<string, unknown> | null> => {
    const { value } = await connection.getParsedAccountInfo(address, "confirmed");
    const data = value?.data;
    if (!data || !("parsed" in data)) return null;
    return ((data.parsed as { info?: Record<string, unknown> }).info ?? null);
  };
  const account = await parsed(program.programId);
  const dataAddress = account?.programData;
  if (typeof dataAddress !== "string") throw new Error(`${program.programId.toBase58()} is not an upgradeable program`);
  const data = await parsed(new PublicKey(dataAddress));
  if (!data || typeof data.slot !== "number") throw new Error("the program's data account could not be read");
  const upgradeAuthority = typeof data.authority === "string" ? data.authority : null;
  return { programId: program.programId.toBase58(), upgradeAuthority, final: upgradeAuthority === null, deployedSlot: data.slot };
}

/**
 * The newest vault events on a program, newest first, or on one vault when
 * `vault` is given. One request for the signatures and one per transaction,
 * in order, so keep `limit` small on a rate-limited node (default 20, at most
 * 100); a transaction the node cannot serve is skipped.
 */
export async function readActivity(args: {
  rpc: string | Connection;
  program?: VaultProgram;
  vault?: string;
  limit?: number;
}): Promise<VaultEvent[]> {
  const program = args.program ?? POSTQ_VAULT;
  const connection = connect(args.rpc);
  const limit = Math.max(1, Math.min(100, args.limit ?? 20));
  const address = args.vault ? new PublicKey(args.vault) : program.programId;
  const signatures = await connection.getSignaturesForAddress(address, { limit }, "confirmed");
  const events: VaultEvent[] = [];
  for (const entry of signatures) {
    if (entry.err) continue;
    // A transaction in a format this client cannot read is skipped, like one the node no longer holds.
    const response = await connection
      .getTransaction(entry.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })
      .catch(() => null);
    if (!response) continue;
    const message = response.transaction.message;
    const accountKeys = message.staticAccountKeys.map((key) => key.toBase58());
    const row: RawVaultTransaction = {
      slot: response.slot,
      blockTime: response.blockTime,
      transaction: {
        signatures: response.transaction.signatures,
        message: {
          accountKeys,
          instructions: message.compiledInstructions.map((ix) => ({
            programIdIndex: ix.programIdIndex,
            accounts: Array.from(ix.accountKeyIndexes),
            data: bs58.encode(ix.data),
          })),
        },
      },
      meta: response.meta
        ? {
            err: response.meta.err,
            computeUnitsConsumed: response.meta.computeUnitsConsumed,
            preBalances: response.meta.preBalances,
            postBalances: response.meta.postBalances,
            innerInstructions: response.meta.innerInstructions?.map((group) => ({
              instructions: group.instructions.map((ix) => ({ programIdIndex: ix.programIdIndex, accounts: ix.accounts, data: ix.data })),
            })),
            loadedAddresses: response.meta.loadedAddresses
              ? {
                  writable: response.meta.loadedAddresses.writable.map((key) => key.toBase58()),
                  readonly: response.meta.loadedAddresses.readonly.map((key) => key.toBase58()),
                }
              : null,
          }
        : null,
    };
    const event = foldVaultTransaction(row, program);
    if (event && (!args.vault || event.vault === args.vault)) events.push(event);
  }
  return events;
}
