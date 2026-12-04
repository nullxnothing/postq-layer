/**
 * How a holder tells postq where their SOL share goes: one memo, signed by
 * the holder's own ed25519 wallet, sent to the treasury the same way the
 * payout preference is (`registerVault` in this package). The memo program
 * requires the holder as a signer, so the memo is the wallet's signature over
 * the vault id; nobody else can point a holder's payouts at a vault.
 *
 *   postq:vault=<vault id>.<opening root>   pay my SOL share into this vault
 *   postq:vault=off                          pay my SOL share to my wallet again
 *
 * Both values are base58. The id is the winterwallet id (the root of the
 * holder's opening key); the address is derived from it, so a memo cannot
 * name an address that is not that id's wallet. The opening root is the root
 * the holder's own Initialize handed the wallet (the key after the opening
 * key). Initialize does not sign that root, so anyone who sees the opening
 * can land a copy with their own root first, and anyone can reopen a closed
 * wallet the same way. The crank reads the wallet's history and pays it only
 * while its one opening carried this root and it was never closed since
 * (the payee check, phase 2 of this package). Newest wins per signer, as with preferences.
 */
import bs58 from "bs58";

export const VAULT_MEMO_PREFIX = "postq:vault=";
export const VAULT_MEMO_OFF = "off";

export type VaultChoice = { kind: "vault"; id: Uint8Array; root: Uint8Array } | { kind: "off" };

export function vaultMemo(choice: VaultChoice): string {
  if (choice.kind === "off") return `${VAULT_MEMO_PREFIX}${VAULT_MEMO_OFF}`;
  if (choice.id.length !== 32) throw new Error("a vault id is 32 bytes");
  if (choice.root.length !== 32) throw new Error("a vault root is 32 bytes");
  return `${VAULT_MEMO_PREFIX}${bs58.encode(choice.id)}.${bs58.encode(choice.root)}`;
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
    if (parts.length !== 2) return null;
    const id = bytes32(parts[0]!);
    const root = bytes32(parts[1]!);
    return id && root ? { kind: "vault", id, root } : null;
  }
  return null;
}
