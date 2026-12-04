# Contributing

Thanks for helping build the layer.

## Before you start

- For a bug, open an issue with the smallest steps that show it.
- For a feature or a new launchpad, open an issue first so we can agree on the
  shape before you write it.
- For a security problem, do not open an issue: see [SECURITY.md](SECURITY.md).

## Setup

Node 24 or later and pnpm.

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm example:vault
```

## Rules the code keeps

- Nothing in the package holds a key, signs or sends. Functions return
  instructions or unsigned transactions.
- No operator address is built in. Distributors, treasuries, creators and fee
  wallets are arguments; only public program ids are constants.
- Amounts are `bigint` lamports or base units, never floating point.
- Every change to launch, fees or vault comes with a test. Changes that touch
  signing, keys or payouts get a second review before merge.
- Files under `src/vendor/` mirror the reference app and are kept in step by
  its tests. Propose changes to them in an issue.

## Pull requests

Keep a pull request to one change, describe what it does and how you checked
it, and make sure `pnpm typecheck` and `pnpm test` pass. CI runs both.
