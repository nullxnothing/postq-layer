/**
 * Winternitz one-time signatures, byte for byte the scheme winterwallet's
 * program verifies on chain (source `blueshift-gg/winterwallet`, crate
 * `winterwallet-core`) and postq's fork of it. The two differ only in how many
 * digest bytes are signed (22 and 26); see ./profile.
 *
 * - N message chains, one per byte of SHA-256(message) truncated to N bytes;
 * - 2 checksum chains holding sum(255 - byte) as a big-endian u16, so raising
 *   any message byte (cheap: hash forward) lowers the checksum (impossible:
 *   hash backward);
 * - each chain is plain SHA-256 iterated, 255 steps from secret to public;
 * - the public key is committed to as a Merkle root, leaves SHA-256(0x00 || x),
 *   nodes SHA-256(0x01 || L || R), an odd right edge lifted by hashing it with
 *   itself until it meets its left neighbour's level.
 *
 * N is read from the length of the key or signature handed in ((N + 2) x 32
 * bytes), so one set of functions serves both programs.
 *
 * A key signs once. Signing two different messages with one key lets anyone
 * forge a third. Every caller in postq signs through vault-key.ts, which never
 * hands out a key position twice for two different messages.
 */
import { sha256, sha256v } from "./sha256";

/** winterwallet's message chains, the default throughout. */
export const MESSAGE_CHAINS = 22;
/** Message chains plus the two checksum chains, for winterwallet. */
export const TOTAL_CHAINS = MESSAGE_CHAINS + 2;
export const SCALAR_LEN = 32;
/** 24 x 32 = 768 bytes for winterwallet; (N + 2) x 32 in general. */
export const SIGNATURE_LEN = TOTAL_CHAINS * SCALAR_LEN;
export const CHAIN_MAX = 255;

const LEAF_TAG = Uint8Array.of(0x00);
const NODE_TAG = Uint8Array.of(0x01);

/** The crate's bound: N even and 16 to 32. */
function checkChains(messageChains: number): number {
  if (!Number.isInteger(messageChains) || messageChains < 16 || messageChains > 32 || messageChains % 2 !== 0) {
    throw new Error(`message chains must be even and 16 to 32, got ${messageChains}`);
  }
  return messageChains;
}

/** `seed` hashed `steps` times. */
export function chain(seed: Uint8Array, steps: number): Uint8Array {
  let current = seed;
  for (let i = 0; i < steps; i++) current = sha256(current);
  return current === seed ? seed.slice() : current;
}

/** The N bytes that are signed: SHA-256 of the parts concatenated, truncated. */
export function messageHash(parts: readonly Uint8Array[], messageChains = MESSAGE_CHAINS): Uint8Array {
  return sha256v(parts).slice(0, checkChains(messageChains));
}

/** How far each chain is walked for a digest: the N bytes, then the checksum's two. */
export function chainPositions(hash: Uint8Array): number[] {
  checkChains(hash.length);
  let checksum = 0;
  const positions: number[] = [];
  for (const byte of hash) {
    positions.push(byte);
    checksum += CHAIN_MAX - byte;
  }
  positions.push((checksum >> 8) & 0xff, checksum & 0xff);
  return positions;
}

/** The 32-byte scalars of a key or signature, with N checked from its length. */
function scalars(bytes: Uint8Array, what: string): Uint8Array[] {
  const total = bytes.length / SCALAR_LEN;
  if (!Number.isInteger(total)) throw new Error(`${what} is a whole number of 32-byte scalars, got ${bytes.length} bytes`);
  checkChains(total - 2);
  const out: Uint8Array[] = [];
  for (let i = 0; i < total; i++) out.push(bytes.subarray(i * SCALAR_LEN, (i + 1) * SCALAR_LEN));
  return out;
}

/** N for a key or signature of this length. */
export const messageChainsOf = (bytes: Uint8Array): number => scalars(bytes, "a key or signature").length - 2;

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.length * SCALAR_LEN);
  parts.forEach((part, i) => out.set(part, i * SCALAR_LEN));
  return out;
}

/** The public key of a private key: every chain walked to its end. */
export function publicKey(privateKey: Uint8Array): Uint8Array {
  return join(scalars(privateKey, "a private key").map((secret) => chain(secret, CHAIN_MAX)));
}

/** A signature over `parts`. One use per private key; see the module note. */
export function sign(privateKey: Uint8Array, parts: readonly Uint8Array[]): Uint8Array {
  const secrets = scalars(privateKey, "a private key");
  const positions = chainPositions(messageHash(parts, secrets.length - 2));
  return join(secrets.map((secret, i) => chain(secret, positions[i]!)));
}

/** The public key a signature implies for `parts`: each chain walked the rest of the way. */
export function recoverPublicKey(signature: Uint8Array, parts: readonly Uint8Array[]): Uint8Array {
  return recoverFromHash(signature, messageHash(parts, messageChainsOf(signature)));
}

/** The same, from the N-byte hash itself (the crate's `recover_pubkey_prehashed`). */
export function recoverFromHash(signature: Uint8Array, hash: Uint8Array): Uint8Array {
  const links = scalars(signature, "a signature");
  if (links.length - 2 !== hash.length) throw new Error(`a ${links.length - 2}-chain signature needs a ${links.length - 2}-byte hash`);
  const positions = chainPositions(hash);
  return join(links.map((link, i) => chain(link, CHAIN_MAX - positions[i]!)));
}

/** The 32-byte commitment the program stores: the Merkle root of the N + 2 public scalars. */
export function merkleRoot(publicKeyBytes: Uint8Array): Uint8Array {
  const stack: { hash: Uint8Array; level: number }[] = [];
  for (const leaf of scalars(publicKeyBytes, "a public key")) {
    let hash = sha256v([LEAF_TAG, leaf]);
    let level = 0;
    while (stack.length > 0 && stack[stack.length - 1]!.level === level) {
      hash = sha256v([NODE_TAG, stack.pop()!.hash, hash]);
      level += 1;
    }
    stack.push({ hash, level });
  }
  while (stack.length > 1) {
    let { hash: top, level } = stack.pop()!;
    const next = stack.pop()!;
    while (level < next.level) {
      top = sha256v([NODE_TAG, top, top]);
      level += 1;
    }
    stack.push({ hash: sha256v([NODE_TAG, next.hash, top]), level: level + 1 });
  }
  return stack[0]!.hash;
}

export const rootOf = (privateKey: Uint8Array): Uint8Array => merkleRoot(publicKey(privateKey));

export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/** What the program checks: the recovered key's root equals the stored root. */
export function verify(signature: Uint8Array, parts: readonly Uint8Array[], root: Uint8Array): boolean {
  if (root.length !== 32) return false;
  try {
    return sameBytes(merkleRoot(recoverPublicKey(signature, parts)), root);
  } catch {
    return false;
  }
}
