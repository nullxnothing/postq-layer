/**
 * Vault keys from a recovery phrase, derived exactly as winterwallet-core
 * derives them, so a phrase made here opens the same wallet in the program's
 * own CLI and the other way round.
 *
 *   bip39 seed = PBKDF2-HMAC-SHA512(phrase, "mnemonic", 2048, 64)
 *   master     = HMAC-SHA512(key magic, bip39 seed)
 *   child(i)   = HMAC-SHA512(key chain code, 0x00 || key || be32(i | 0x80000000))
 *   position   = child(wallet) -> child(parent) -> child(child)
 *   chain j    = child(j) of the position, its first 32 bytes, j = 0..N+1
 *
 * The magic is "Winternitz seed" for winterwallet and "postq vault seed" for
 * postq's program (./profile), so one phrase gives unrelated keys on each.
 *
 * Everything runs on WebCrypto, which the browser and Node both carry, so no
 * package is added and nothing leaves the page. The phrase and the keys exist
 * only in the caller's memory; postq is only ever given a root.
 */
import { sha256 } from "./sha256";
import { TOTAL_CHAINS, SCALAR_LEN } from "./wots";
import { WORDLIST } from "./wordlist";

/** Where a key sits in the tree. `child` advances by one per signature. */
export type KeyPosition = { wallet: number; parent: number; child: number };

const HARDENED = 0x8000_0000;
const U32_MAX = 0xffff_ffff;

type Subtle = typeof globalThis.crypto.subtle;

/** A fresh ArrayBuffer holding the bytes, which every WebCrypto typing accepts. */
const buffer = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer as ArrayBuffer;

function subtle(): Subtle {
  const api = globalThis.crypto?.subtle;
  if (!api) throw new Error("WebCrypto is not available here; vault keys need a secure context");
  return api;
}

async function hmacSha512(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const imported = await subtle().importKey("raw", buffer(key), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  return new Uint8Array(await subtle().sign("HMAC", imported, buffer(data)));
}

const words = (phrase: string): string[] => phrase.trim().split(/\s+/).filter(Boolean);

/** The 11-bit word indexes, or null when a word is not on the list. */
function indexes(phrase: string): number[] | null {
  const out: number[] = [];
  for (const word of words(phrase)) {
    const index = WORDLIST.indexOf(word);
    if (index < 0) return null;
    out.push(index);
  }
  return out;
}

/** A phrase the program's own tooling would accept: 12 to 24 listed words and a matching checksum. */
export function isValidPhrase(phrase: string): boolean {
  const found = indexes(phrase);
  if (!found || ![12, 15, 18, 21, 24].includes(found.length)) return false;
  const totalBits = found.length * 11;
  const entropyBits = (totalBits * 32) / 33;
  const checksumBits = totalBits - entropyBits;
  const bits = new Uint8Array(33);
  let at = 0;
  for (const index of found) {
    for (let b = 10; b >= 0; b--) {
      if ((index >> b) & 1) bits[at >> 3]! |= 1 << (7 - (at & 7));
      at += 1;
    }
  }
  const entropy = bits.slice(0, entropyBits / 8);
  const mask = (0xff << (8 - checksumBits)) & 0xff;
  return (bits[entropyBits / 8]! & mask) === (sha256(entropy)[0]! & mask);
}

/** 24 words from 32 bytes of entropy, as winterwallet-core's `generate_mnemonic`. */
export function phraseFromEntropy(entropy: Uint8Array): string {
  if (entropy.length !== 32) throw new Error("a vault phrase is made from 32 bytes of entropy");
  const bits = new Uint8Array(33);
  bits.set(entropy);
  bits[32] = sha256(entropy)[0]!;
  const out: string[] = [];
  for (let word = 0; word < 24; word++) {
    let index = 0;
    for (let b = 0; b < 11; b++) {
      const at = word * 11 + b;
      index = (index << 1) | ((bits[at >> 3]! >> (7 - (at & 7))) & 1);
    }
    out.push(WORDLIST[index]!);
  }
  return out.join(" ");
}

/** A new 24-word phrase from the platform's random source. Shown once, kept by the holder. */
export function newPhrase(): string {
  const entropy = new Uint8Array(32);
  globalThis.crypto.getRandomValues(entropy);
  return phraseFromEntropy(entropy);
}

/** The BIP-39 seed. The phrase is checked first, as the program's tooling checks it. */
export async function phraseSeed(phrase: string): Promise<Uint8Array> {
  if (!isValidPhrase(phrase)) throw new Error("not a valid recovery phrase");
  const normalized = words(phrase).join(" ").normalize("NFKD");
  const material = await subtle().importKey("raw", buffer(new TextEncoder().encode(normalized)), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle().deriveBits(
    { name: "PBKDF2", hash: "SHA-512", salt: buffer(new TextEncoder().encode("mnemonic")), iterations: 2048 },
    material,
    512,
  );
  return new Uint8Array(bits);
}

type Node = { key: Uint8Array; chainCode: Uint8Array };

async function child(node: Node, index: number): Promise<Node> {
  if (!Number.isInteger(index) || index < 0 || index > U32_MAX) throw new Error(`key index out of range: ${index}`);
  const data = new Uint8Array(1 + 32 + 4);
  data.set(node.key, 1);
  new DataView(data.buffer).setUint32(33, (index | HARDENED) >>> 0);
  const out = await hmacSha512(node.chainCode, data);
  return { key: out.slice(0, 32), chainCode: out.slice(32) };
}

const WINTERWALLET_MAGIC = new TextEncoder().encode("Winternitz seed");

/** The root of the tree for a seed, under a program's derivation magic. */
export async function masterNode(seed: Uint8Array, magic: Uint8Array = WINTERWALLET_MAGIC): Promise<Node> {
  const out = await hmacSha512(magic, seed);
  return { key: out.slice(0, 32), chainCode: out.slice(32) };
}

/**
 * The private key at a position: N message secrets then 2 checksum secrets,
 * (N + 2) x 32 bytes. `totalChains` is 24 for winterwallet, 28 for postq's program.
 */
export async function privateKeyAt(master: Node, position: KeyPosition, totalChains = TOTAL_CHAINS): Promise<Uint8Array> {
  let node = master;
  for (const index of [position.wallet, position.parent, position.child]) node = await child(node, index);
  const out = new Uint8Array(totalChains * SCALAR_LEN);
  for (let j = 0; j < totalChains; j++) out.set((await child(node, j)).key, j * SCALAR_LEN);
  return out;
}

/** The position after a signature: `child` + 1, rolling into `parent`, as winterwallet does. */
export function nextPosition(position: KeyPosition): KeyPosition {
  if (position.child < U32_MAX) return { ...position, child: position.child + 1 };
  if (position.parent >= U32_MAX) throw new Error("this vault wallet has used every key; open a new wallet index");
  return { wallet: position.wallet, parent: position.parent + 1, child: 0 };
}
