/**
 * How a holder tells postq where their SOL share goes: one memo, signed by
 * the holder's own ed25519 wallet, sent to the treasury the same way the
 * payout preference is (`registerVault` in this package). The memo program
 * requires the holder as a signer, so the memo is the wallet's signature over
 * the vault id; nobody else can point a holder's payouts at a vault.
 *
 *   postq:vault=pq.<vault id>.<opening root>   pay my SOL share into this postq vault
 *   postq:vault=<vault id>.<opening root>      pay it into this winterwallet vault
 *   postq:vault=off                            pay my SOL share to my wallet again
 *
 * Values are base58. The id is the root of the holder's opening key; the
 * address is derived from it and the program, so a memo cannot name an
 * address that is not that id's wallet. The opening root is the root the
 * holder's own Initialize handed the wallet (the key after the opening key).
 *
 * On winterwallet, Initialize does not sign that root, so anyone who sees the
 * opening can land a copy with their own root first, and anyone can reopen a
 * closed wallet the same way: a payer reads the wallet's history and pays it
 * only while its one opening carried this root and it was never closed since
 * (the payee check, phase 2 of this package). postq's program signs the root
 * and never reopens a closed wallet, so an open wallet at the id's address is
 * the holder's. Newest wins per signer, as with preferences.
 */
import bs58 from "bs58";

import { POSTQ_VAULT, WINTERWALLET, type VaultProgram } from "./profile";

export const VAULT_MEMO_PREFIX = "postq:vault=";
export const VAULT_MEMO_OFF = "off";
/** Marks a registration on postq's program. */
export const POSTQ_VAULT_MEMO_MARK = "pq";

export type VaultProgramName = VaultProgram["name"];

export type VaultChoice =
  | { kind: "vault"; program: VaultProgramName; id: Uint8Array; root: Uint8Array }
  | { kind: "off" };

export const programNamed = (name: VaultProgramName): VaultProgram => (name === "postq-vault" ? POSTQ_VAULT : WINTERWALLET);

export function vaultMemo(choice: VaultChoice): string {
  if (choice.kind === "off") return `${VAULT_MEMO_PREFIX}${VAULT_MEMO_OFF}`;
  if (choice.id.length !== 32) throw new Error("a vault id is 32 bytes");
  if (choice.root.length !== 32) throw new Error("a vault root is 32 bytes");
  const mark = choice.program === "postq-vault" ? `${POSTQ_VAULT_MEMO_MARK}.` : "";
  return `${VAULT_MEMO_PREFIX}${mark}${bs58.encode(choice.id)}.${bs58.encode(choice.root)}`;
}

const BASE58_32 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function bytes32(value: string): Uint8Array | null {
  if (!BASE58_32.test(value)) return null;
  try {
    const bytes = bs58.decode(value);
    return bytes.length === 32 ? Uint8Array.from(bytes) : null;
  } catch {
    return null;
  }
}

/** The choice in a memo, or null when the memo is not a vault memo or is malformed. */
export function parseVaultMemo(text: string | null | undefined): VaultChoice | null {
  if (!text) return null;
  // `getSignaturesForAddress` reports memos as `[len] text` joined by `; `.
  for (const piece of text.split("; ")) {
    const body = piece.replace(/^\[\d+\]\s*/, "").trim();
    if (!body.startsWith(VAULT_MEMO_PREFIX)) continue;
    const value = body.slice(VAULT_MEMO_PREFIX.length);
    if (value === VAULT_MEMO_OFF) return { kind: "off" };
    const parts = value.split(".");
    let program: VaultProgramName;
    if (parts.length === 3 && parts[0] === POSTQ_VAULT_MEMO_MARK) {
      program = "postq-vault";
      parts.shift();
    } else if (parts.length === 2) {
      program = "winterwallet";
    } else {
      return null;
    }
    const id = bytes32(parts[0]!);
    const root = bytes32(parts[1]!);
    return id && root ? { kind: "vault", program, id, root } : null;
  }
  return null;
}
