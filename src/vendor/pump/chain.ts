/**
 * The reads the crank makes against the chain: which token program a mint
 * belongs to, where its metadata document lives, who holds it right now, and
 * which of those wallets already has an account for the payout stock.
 *
 * Holder balances come from raw token accounts rather than a parsed API so the
 * amounts stay exact u64s. Ownership of a pump coin is spread across ordinary
 * token accounts, so one getProgramAccounts against the mint is the whole
 * holder set at that slot, which is exactly the "computed at the moment of
 * paying" the product promises.
 */
import {
  ACCOUNT_SIZE,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAccountLenForMint,
  getAssociatedTokenAddressSync,
  getMint,
  getTokenMetadata,
} from "@solana/spl-token";
import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

import { metaplexMetadataPda } from "./lib";

const TOKEN_ACCOUNT_OWNER_OFFSET = 32;
const TOKEN_ACCOUNT_SLICE = 32 + 8; // owner, amount

export async function tokenProgramForMint(
  connection: Connection,
  mint: PublicKey,
): Promise<PublicKey> {
  const info = await connection.getAccountInfo(mint, "confirmed");
  if (!info) throw new Error(`mint ${mint.toBase58()} does not exist`);
  if (info.owner.equals(TOKEN_2022_PROGRAM_ID)) return TOKEN_2022_PROGRAM_ID;
  if (info.owner.equals(TOKEN_PROGRAM_ID)) return TOKEN_PROGRAM_ID;
  throw new Error(`mint ${mint.toBase58()} is owned by ${info.owner.toBase58()}, not a token program`);
}

/**
 * The URI pump froze into the coin at create time. `create` writes a Metaplex
 * metadata account; `create_v2` writes a Token-2022 metadata extension on the
 * mint itself. Both are read here so the binding survives either launch path.
 */
export async function readMetadataUri(
  connection: Connection,
  mint: PublicKey,
): Promise<string | null> {
  const tokenProgram = await tokenProgramForMint(connection, mint);
  if (tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) {
    const metadata = await getTokenMetadata(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    return metadata?.uri?.trim() || null;
  }
  const account = await connection.getAccountInfo(metaplexMetadataPda(mint), "confirmed");
  return account ? parseMetaplexUri(account.data) : null;
}

/** key, update authority, mint, then name / symbol / uri as borsh strings.
 * pump pads each to its Metaplex maximum, and the length prefixes describe the
 * padded bytes, so reading them in order is correct either way. */
export function parseMetaplexUri(data: Buffer): string | null {
  let offset = 1 + 32 + 32;
  const readString = (): string | null => {
    if (offset + 4 > data.length) return null;
    const length = data.readUInt32LE(offset);
    offset += 4;
    if (length > data.length - offset) return null;
    const value = data.subarray(offset, offset + length).toString("utf8");
    offset += length;
    return value;
  };
  readString(); // name
  readString(); // symbol
  const uri = readString();
  // Metaplex pads with NUL bytes up to the declared maximum.
  const trimmed = uri?.replace(/\0+$/, "").trim();
  return trimmed || null;
}

export type RawHolder = { tokenAccount: PublicKey; owner: PublicKey; amount: bigint };

/** Every token account for the mint, with its owner and exact balance. */
export async function readHolders(
  connection: Connection,
  mint: PublicKey,
  tokenProgram: PublicKey,
): Promise<RawHolder[]> {
  const accounts = await connection.getProgramAccounts(tokenProgram, {
    commitment: "confirmed",
    filters: [{ memcmp: { offset: 0, bytes: mint.toBase58() } }],
    dataSlice: { offset: TOKEN_ACCOUNT_OWNER_OFFSET, length: TOKEN_ACCOUNT_SLICE },
  });

  const holders: RawHolder[] = [];
  for (const { pubkey, account } of accounts) {
    if (account.data.length < TOKEN_ACCOUNT_SLICE) continue;
    const amount = account.data.readBigUInt64LE(32);
    if (amount === 0n) continue;
    holders.push({ tokenAccount: pubkey, owner: new PublicKey(account.data.subarray(0, 32)), amount });
  }
  return holders;
}

/**
 * The addresses that already hold the payout stock. One call replaces a lookup
 * per holder, and it is the account address that matters: a wallet with a
 * non-canonical account for the stock still needs its associated account
 * created before a transfer to it can land.
 */
export async function readExistingStockAccounts(
  connection: Connection,
  stock: PublicKey,
  stockTokenProgram: PublicKey,
): Promise<Set<string>> {
  const accounts = await connection.getProgramAccounts(stockTokenProgram, {
    commitment: "confirmed",
    filters: [{ memcmp: { offset: 0, bytes: stock.toBase58() } }],
    dataSlice: { offset: 0, length: 0 },
  });
  return new Set(accounts.map(({ pubkey }) => pubkey.toBase58()));
}

export const stockAtaFor = (
  owner: PublicKey,
  stock: PublicKey,
  stockTokenProgram: PublicKey,
): PublicKey => getAssociatedTokenAddressSync(stock, owner, true, stockTokenProgram);

/** What one recipient account for the payout stock costs to open. Token-2022
 * mints with extensions need more space than the classic 165 bytes. */
export async function payoutAccountRent(
  connection: Connection,
  stock: PublicKey,
  stockTokenProgram: PublicKey,
): Promise<bigint> {
  let length = ACCOUNT_SIZE;
  if (stockTokenProgram.equals(TOKEN_2022_PROGRAM_ID)) {
    const mint = await getMint(connection, stock, "confirmed", TOKEN_2022_PROGRAM_ID);
    length = getAccountLenForMint(mint);
  }
  return BigInt(await connection.getMinimumBalanceForRentExemption(length));
}
