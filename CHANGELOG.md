# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-08

### Added

- `readProgram`: who can change a vault program. It returns the upgrade
  authority, `final` when there is none, and the slot the code was written
  in. postq's program reads `final: true`.
- `readActivity`: the newest vault transactions on a program or on one vault,
  newest first, as `open`, `spend` and `close` events with the vault, the root
  it moved to, the lamports that left and the compute used. Standard RPC
  methods only, so any node works.
- `foldVaultTransaction`: the pure half of `readActivity`, for raw
  transactions from a bulk endpoint. Tested against every transaction that
  had landed on postq's program on mainnet by 2026-12-08.
- `INTEGRATE.md`: a guide for an app that adds a postq vault, with the three
  rules an integrator must keep. Its code is `examples/integrate.ts` and is
  typechecked with the package.
- `pnpm example:activity` reads the program from mainnet and sends nothing.

## [0.2.0] - 2026-12-05

### Changed

- `POSTQ_VAULT` is live on mainnet and final: deployed at slot 477,250,765
  with its upgrade authority set to none on 2026-12-04. `POSTQ_VAULT.deployed`
  is `true`. `WINTERWALLET` stays the default profile.
- A registration on postq's program is written `postq:vault=pq.<id>.<root>`.
  `parseVaultMemo` returns the program by name (`"postq-vault"` or
  `"winterwallet"`), `vaultMemo` takes it, and `registerVault` reads it from
  the keys. A memo with no mark still means winterwallet.
- The launch README says what the code does: two transactions on pump.fun,
  the first buy in the launch transaction.

### Added

- `programNamed`, `POSTQ_VAULT_MEMO_MARK` and the `VaultProgramName` type.
- `@postq/layer/vault`: program profiles. `WINTERWALLET` stays the default;
  `POSTQ_VAULT` drives postq's fork (26 signed bytes, an Initialize that signs
  its next root, own domain tags and derivation magic, no upgrade authority).
  Every vault function takes the profile through the keys.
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
