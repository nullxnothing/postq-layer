/**
 * The two vault programs this package can drive, and everything that differs
 * between them. Every other vault module takes one of these; the default is
 * WINTERWALLET, which the vaults postq opened before 2026-12-04 sit on. New
 * postq vaults open on POSTQ_VAULT.
 *
 * POSTQ_VAULT is postq's fork of winterwallet: 26 signed digest bytes instead
 * of 22, its own domain tags and derivation magic, an Initialize that signs the
 * root it hands the wallet to, an Advance that commits to its account count, a
 * Close that leaves a marker nobody can reopen. Deployed on mainnet at slot
 * 477,250,765 and made final on 2026-12-04: its upgrade authority is none, so
 * nobody can replace its code.
 */
import { PublicKey } from "@solana/web3.js";

export type VaultProgram = {
  name: "winterwallet" | "postq-vault";
  programId: PublicKey;
  /** Digest bytes signed, one chain each. Two checksum chains come on top. */
  messageChains: number;
  initializeTag: Uint8Array;
  advanceTag: Uint8Array;
  /** HMAC key of the master derivation from the BIP-39 seed. */
  derivationMagic: Uint8Array;
  /** Whether the Initialize signature covers the root the wallet is handed to. */
  initializeSignsRoot: boolean;
  /** Whether the Advance preimage carries the account count as one byte before the accounts. */
  advanceCommitsAccountCount: boolean;
  /** Most accounts one Advance may carry after the wallet. */
  maxAdvanceAccounts: number;
  /**
   * Whether Close leaves a marker (program-owned, rent, all-zero root) that
   * can never be opened again, rather than deleting the account.
   */
  closeLeavesMarker: boolean;
  /** Compute limit an Advance is sent under when not simulated first. */
  advanceComputeUnits: number;
  /** Who can replace the program; null when no one can. */
  upgradeAuthority: PublicKey | null;
  deployed: boolean;
};

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

export const WINTERWALLET: VaultProgram = {
  name: "winterwallet",
  programId: new PublicKey("winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa"),
  messageChains: 22,
  initializeTag: text("WINTERWALLET_INITIALIZE"),
  advanceTag: text("WINTERWALLET_ADVANCE"),
  derivationMagic: text("Winternitz seed"),
  initializeSignsRoot: false,
  advanceCommitsAccountCount: false,
  maxAdvanceAccounts: 128,
  closeLeavesMarker: false,
  advanceComputeUnits: 800_000,
  upgradeAuthority: new PublicKey("21VbD6sGvLyuvkwLZMTXnuYJmPiAWUBDkdeH68q2sPyT"),
  deployed: true,
};

export const POSTQ_VAULT: VaultProgram = {
  name: "postq-vault",
  programId: new PublicKey("postqVdUX8AesiYj5TZepHLevagbLzxcWApwcZYaKg3"),
  messageChains: 26,
  initializeTag: text("POSTQ_VAULT_V1_INITIALIZE"),
  advanceTag: text("POSTQ_VAULT_V1_ADVANCE"),
  derivationMagic: text("postq vault seed"),
  initializeSignsRoot: true,
  advanceCommitsAccountCount: true,
  maxAdvanceAccounts: 64,
  closeLeavesMarker: true,
  // 123 CU per chain step plus ~13k fixed: the worst digest is ~860k. The
  // default is the transaction maximum so an inner CPI never runs it out.
  advanceComputeUnits: 1_400_000,
  upgradeAuthority: null,
  deployed: true,
};

/** The root a closed postq vault holds. No key's root is all zeros. */
export const CLOSED_ROOT = new Uint8Array(32);

/** Message chains plus the two checksum chains. */
export const totalChains = (program: VaultProgram): number => program.messageChains + 2;

/** Bytes in a private key, a public key and a signature alike. */
export const signatureLength = (program: VaultProgram): number => totalChains(program) * 32;
