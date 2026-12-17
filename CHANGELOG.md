## [0.4.0] - 2026-12-17

- DuckDB queries now go through the prebuilt `@duckdb/node-api` driver, so installing no longer compiles code. A query that returns a BIGINT in a list or struct no longer fails. (#33)

## [0.3.1] - 2026-12-16

### Security

- Each tool runs the Tailpipe CLI with an argument list instead of a shell command line, and the show tools refuse a name that is not a valid resource name. (#29)

## [0.3.0] - 2026-12-16

### Before you upgrade

- The package now states that it needs Node.js 22 or later, the oldest Node.js line still maintained. (#23)
  - Update needs: Use Node.js 22 or later before you update.

### Improvements

- The MCP SDK is updated to 1.32, and other dependencies with known security advisories are on patched versions. (#15)
- The npm package now links to its GitHub repository. (#18)

## v0.2.0 [2025-11-10]

_Major Changes_

* Restore compatibility with Tailpipe `v0.7.0` (and later) by consuming the new SQL init scripts returned from `tailpipe connect`, replacing the legacy database-path flow ensuring the MCP server boots against Tailpipe’s new lakehouse format and keeps pace with the DuckLake rollout described in [Tailpipe’s next evolution: Building on DuckLake](https://tailpipe.io/blog/tailpipe-meets-ducklake).

## v0.1.1 [2025-04-16]

_Bug fixes_

* Remove unused best_practices prompt

## v0.1.0 [2025-04-16]

_What's new_

* Initial version of Tailpipe MCP server
* Support for querying cloud and security logs using AI