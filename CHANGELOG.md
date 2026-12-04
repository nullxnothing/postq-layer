# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `@postq/layer/vault`: program profiles. `WINTERWALLET` stays the default;
  `POSTQ_VAULT` drives postq's fork (26 signed bytes, an Initialize that signs
  its next root, own domain tags and derivation magic, no upgrade authority).
  Not deployed yet. Every vault function takes the profile through the keys.
- Cross-checks against each program's Rust signing session: ids, roots,
  Initialize and withdraw signatures and payloads match byte for byte.
- `POSTQ_VAULT` follows the program's review fixes: the Advance preimage
  carries the account count, at most 64 accounts, a 1,400,000 compute
  default, and a closed vault is a marker that `readVault` reports as
  `closed` (never pay one).

## [0.1.0] - 2026-12-03

### Added

- `@postq/layer/launch`: pump.fun launch and fee-split transactions, split
  admin revoked in the same instruction, unsigned simulation.
- `@postq/layer/fees`: claimable read, shareholder read, permissionless claim
  instructions, holder snapshot and a pure pro-rata payout plan with a floor
  ledger.
- `@postq/layer/vault`: BIP-39 vault keys, Winternitz one-time signatures,
  open, read, register and withdraw on the winterwallet program, with a
  signing log that refuses key reuse.
- `@postq/layer/venues`: pump.fun, Meteora DBC, Raydium LaunchLab, stonkfun
  and Bags with their fee routes.
