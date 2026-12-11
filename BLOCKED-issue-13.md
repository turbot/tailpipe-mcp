# BLOCKED: issue #13 (tar alerts)

## Kind: design

## What I was doing
Issue #13's table, after PR #15 merged: every package is on its patched version in `package-lock.json` except `tar`. `npm audit --package-lock-only` confirms `tar` is the only table package still flagged.

## What I tried and ruled out
- `tar` 8.0.2 is the patched version and needs Node >=22 (`engines`). This package declares Node >=18 and CI runs Node 20.
- The three `tar` copies come from `@mapbox/node-pre-gyp` (`^7.4.0`), `node-gyp` 9.4.1 and `cacache` 16.1.3 (`^6`), all pulled in by `duckdb`'s install step. The newest `duckdb` (1.4.4) still pulls the same tree, so a `duckdb` bump does not help.
- An `overrides` entry forcing `tar` 8.0.2 breaks those semver ranges, installs an engine-incompatible package on Node 18 and 20, and cannot be tried here (this worker has only Node 22 and 24). It would also protect nobody: `overrides` in a published package does not apply to consumers.
- `tar` is install-time only (it unpacks duckdb's prebuilt binary); the server never calls it at runtime.

## The choice for a person
Either raise the supported Node floor to 22 (and CI to 22) and force `tar` 8.0.2 with `overrides`, or dismiss the `tar` alerts on GitHub as install-time only (which also removes them from the issue's table).

## Next step
Decide one of the two above; a follow-up run can then do the version change.
