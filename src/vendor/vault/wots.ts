/**
 * Winternitz one-time signatures, byte for byte the scheme the winterwallet
 * program verifies on chain (program `winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa`,
 * source `blueshift-gg/winterwallet`, crate `winterwallet-core`). Why that
 * program and not another is in the package README.
 *
 * The parameters are the program's, not a choice made here:
 * - 22 message chains, one per byte of SHA-256(message) truncated to 22 bytes;
 * - 2 checksum chains holding sum(255 - byte) as a big-endian u16, so raising
 *   any message byte (cheap: hash forward) lowers the checksum (impossible:
 *   hash backward);
 * - each chain is plain SHA-256 iterated, 255 steps from secret to public;
 * - the public key is committed to as a Merkle root, leaves SHA-256(0x00 || x),
 *   nodes SHA-256(0x01 || L || R), an odd right edge lifted by hashing it with
 *   itself until it meets its left neighbour's level.
 *
 * A key signs once. Signing two different messages with one key lets anyone
 * forge a third. Every caller in postq signs through vault-key.ts, which never
 * hands out a key position twice for two different messages.
 */
import { sha256, sha256v } from "./sha256";

/** Message chains: the number of digest bytes signed. */
export const MESSAGE_CHAINS = 22;
/** Message chains plus the two checksum chains. */
export const TOTAL_CHAINS = MESSAGE_CHAINS + 2;
export const SCALAR_LEN = 32;
/** 24 x 32 = 768 bytes, for a private key, a public key and a signature alike. */
export const SIGNATURE_LEN = TOTAL_CHAINS * SCALAR_LEN;
export const CHAIN_MAX = 255;

const LEAF_TAG = Uint8Array.of(0x00);
const NODE_TAG = Uint8Array.of(0x01);

/** `seed` hashed `steps` times. */
export function chain(seed: Uint8Array, steps: number): Uint8Array {
  let current = seed;
  for (let i = 0; i < steps; i++) current = sha256(current);
  return current === seed ? seed.slice() : current;
}

/** The 22 bytes that are signed: SHA-256 of the parts concatenated, truncated. */
export function messageHash(parts: readonly Uint8Array[]): Uint8Array {
  return sha256v(parts).slice(0, MESSAGE_CHAINS);
}

/** How far each chain is walked for a digest: the 22 bytes, then the checksum's two. */
export function chainPositions(hash: Uint8Array): number[] {
  if (hash.length !== MESSAGE_CHAINS) throw new Error(`a message hash is ${MESSAGE_CHAINS} bytes, got ${hash.length}`);
  let checksum = 0;
  const positions: number[] = [];
  for (const byte of hash) {
    positions.push(byte);
    checksum += CHAIN_MAX - byte;
  }
  positions.push((checksum >> 8) & 0xff, checksum & 0xff);
  return positions;
}

function scalars(bytes: Uint8Array, what: string): Uint8Array[] {
  if (bytes.length !== SIGNATURE_LEN) throw new Error(`${what} is ${SIGNATURE_LEN} bytes, got ${bytes.length}`);
  const out: Uint8Array[] = [];
  for (let i = 0; i < TOTAL_CHAINS; i++) out.push(bytes.subarray(i * SCALAR_LEN, (i + 1) * SCALAR_LEN));
  return out;
}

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
  const positions = chainPositions(messageHash(parts));
  return join(scalars(privateKey, "a private key").map((secret, i) => chain(secret, positions[i]!)));
}

/** The public key a signature implies for `parts`: each chain walked the rest of the way. */
export function recoverPublicKey(signature: Uint8Array, parts: readonly Uint8Array[]): Uint8Array {
  return recoverFromHash(signature, messageHash(parts));
}

/** The same, from the 22-byte hash itself (the crate's `recover_pubkey_prehashed`). */
export function recoverFromHash(signature: Uint8Array, hash: Uint8Array): Uint8Array {
  const positions = chainPositions(hash);
  return join(scalars(signature, "a signature").map((link, i) => chain(link, CHAIN_MAX - positions[i]!)));
}

/** The 32-byte commitment the program stores: the Merkle root of the 24 public scalars. */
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
  if (signature.length !== SIGNATURE_LEN || root.length !== 32) return false;
  return sameBytes(merkleRoot(recoverPublicKey(signature, parts)), root);
}
