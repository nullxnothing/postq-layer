/**
 * The holder's side of a vault: the id postq is told, the signature that
 * opens the wallet on chain, the signature that spends from it, and the
 * checks that keep a one-time key one-time.
 *
 * A vault is a winterwallet account at PDA ["winterwallet", id] of program
 * winter5v...CQCa. `id` is the Merkle root of the key at (wallet, 0, 0); that
 * key signs once, to open the wallet, and names the next root. Each spend
 * signs with the current key and names the next one, and the program writes
 * the new root before it moves anything, so a spent key never opens the
 * wallet again.
 *
 * Nothing here touches the network. Addresses come in as 32-byte arrays so
 * this module carries no Solana library; ./program and ./holder build the
 * transactions around these bytes.
 */
import { masterNode, nextPosition, phraseSeed, privateKeyAt, type KeyPosition } from "./keys";
import { messageHash, rootOf, sameBytes, sign } from "./wots";

export const INITIALIZE_TAG = new TextEncoder().encode("WINTERWALLET_INITIALIZE");
export const ADVANCE_TAG = new TextEncoder().encode("WINTERWALLET_ADVANCE");

type Master = Awaited<ReturnType<typeof masterNode>>;

/** A holder's vault keys, unlocked from the phrase for as long as the page holds it. */
export type VaultKeys = { master: Master; wallet: number };

export async function unlockVault(phrase: string, wallet = 0): Promise<VaultKeys> {
  return { master: await masterNode(await phraseSeed(phrase)), wallet };
}

export const rootAt = async (keys: VaultKeys, position: KeyPosition): Promise<Uint8Array> =>
  rootOf(await privateKeyAt(keys.master, position));

const opening = (keys: VaultKeys): KeyPosition => ({ wallet: keys.wallet, parent: 0, child: 0 });

/** The vault id: the only thing postq is ever given, and the PDA seed. */
export const vaultId = (keys: VaultKeys): Promise<Uint8Array> => rootAt(keys, opening(keys));

/** The root the wallet must hold right after it is opened by this holder. */
export const rootAfterOpening = (keys: VaultKeys): Promise<Uint8Array> => rootAt(keys, nextPosition(opening(keys)));

/**
 * The Initialize signature and the root it hands the wallet to.
 *
 * The program signs only the constant tag here; the next root rides in the
 * instruction data unsigned. Whoever sees this transaction before it lands
 * can resend the signature with their own root. That is why `openedByHolder`
 * exists and why postq pays nobody before it passes.
 */
export async function signOpening(keys: VaultKeys): Promise<{ id: Uint8Array; signature: Uint8Array; nextRoot: Uint8Array }> {
  const privateKey = await privateKeyAt(keys.master, opening(keys));
  return {
    id: rootOf(privateKey),
    signature: sign(privateKey, [INITIALIZE_TAG]),
    nextRoot: await rootAfterOpening(keys),
  };
}

/** What the program stores, as read back from chain. */
export type WalletState = { id: Uint8Array; root: Uint8Array };

/**
 * The position whose key the wallet's stored root commits to, searched
 * forward from `from`. Null means none of this holder's next `window` keys
 * matches: a wallet whose opening was taken over, or another phrase.
 */
export async function currentPosition(
  keys: VaultKeys,
  state: WalletState,
  from: KeyPosition = nextPosition(opening(keys)),
  window = 64,
): Promise<KeyPosition | null> {
  if (!sameBytes(state.id, await vaultId(keys))) return null;
  let position = from;
  for (let i = 0; i < window; i++) {
    if (sameBytes(await rootAt(keys, position), state.root)) return position;
    position = nextPosition(position);
  }
  return null;
}

/**
 * Whether the wallet on chain is this holder's: its id is theirs and its
 * root is one of their own next keys. The browser asks this after opening and
 * before registering; a front-run opening fails it.
 */
export const openedByHolder = async (keys: VaultKeys, state: WalletState): Promise<boolean> =>
  (await currentPosition(keys, state)) !== null;

/** The bytes an Advance signs, in the program's order (advance.rs `verify_signature`). */
export function advancePreimage(args: {
  id: Uint8Array;
  currentRoot: Uint8Array;
  newRoot: Uint8Array;
  /** Every account after the wallet in the Advance instruction, in order. */
  accounts: readonly Uint8Array[];
  payload: Uint8Array;
}): Uint8Array[] {
  for (const value of [args.id, args.currentRoot, args.newRoot, ...args.accounts]) {
    if (value.length !== 32) throw new Error("ids, roots and addresses are 32 bytes");
  }
  return [ADVANCE_TAG, args.id, args.currentRoot, args.newRoot, ...args.accounts, args.payload];
}

/**
 * One key, one message. A record of what each position has signed, kept by
 * the caller across reloads (the page keeps it in local storage). An exact
 * retry of the same message returns the same signature, since the scheme is
 * deterministic; a different message at a position that has already signed
 * is refused, because two signatures from one key let anyone forge a third.
 */
export interface SignedLog {
  get(position: string): string | undefined;
  set(position: string, digestHex: string): void;
}

export const positionKey = (position: KeyPosition): string => `${position.wallet}/${position.parent}/${position.child}`;
const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export class KeyReuseRefused extends Error {
  constructor(position: KeyPosition) {
    super(
      `key ${positionKey(position)} has already signed a different message. ` +
        "signing again would let anyone forge with it; send the earlier transaction or move what is left with it",
    );
  }
}

/**
 * Sign an Advance with the wallet's current key, naming the next key's root.
 * `position` is the current key (from `currentPosition`); `parts` comes from
 * `advancePreimage` with `newRoot` set to `rootAt(keys, nextPosition(position))`.
 */
export async function signAdvance(
  keys: VaultKeys,
  position: KeyPosition,
  parts: readonly Uint8Array[],
  log: SignedLog,
): Promise<Uint8Array> {
  const digest = toHex(messageHash(parts));
  const key = positionKey(position);
  const earlier = log.get(key);
  if (earlier !== undefined && earlier !== digest) throw new KeyReuseRefused(position);
  const privateKey = await privateKeyAt(keys.master, position);
  // The current root of the preimage has to be this key's, or the program
  // refuses and the key has been shown for nothing.
  if (!sameBytes(parts[2]!, rootOf(privateKey))) throw new Error("the preimage's current root is not this key's");
  if (!sameBytes(parts[3]!, await rootAt(keys, nextPosition(position)))) {
    throw new Error("the preimage's new root is not this holder's next key");
  }
  log.set(key, digest);
  return sign(privateKey, parts);
}

/** An in-memory log, for the server side and for tests. */
export const memoryLog = (): SignedLog & { entries: Map<string, string> } => {
  const entries = new Map<string, string>();
  return { entries, get: (k) => entries.get(k), set: (k, v) => void entries.set(k, v) };
};
