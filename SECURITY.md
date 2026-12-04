# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately
through GitHub's [private vulnerability reporting](https://github.com/nullxnothing/postq-layer/security/advisories/new),
or by direct message to [@postqmarkets](https://x.com/postqmarkets) on X.

Include what you found, the affected module and version, and the smallest
steps that show it. We aim to acknowledge a report within 72 hours and will
keep you updated until it is resolved. We are glad to credit reporters who
want it.

## Scope

In scope: everything in this repository, in particular anything that could
make a launch write a different fee split than the caller asked for, a claim
or payout plan pay the wrong wallet or amount, or a vault key sign twice or be
derived by someone other than the holder.

Out of scope: the winterwallet program, pump.fun and the other launchpads'
programs, and Solana itself. Report those to their owners.

## Known risks

The vault program is third party, unaudited and upgradeable by a key postq does
not hold. Winternitz keys are one-time. See the README's
[Security](README.md#security) section.
