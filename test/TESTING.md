## Testing Tailpipe MCP

This guide describes the local test workflow for the Tailpipe MCP server, including automated suites and manual MCP Inspector checks.

---

### Prerequisites

- Node.js ≥ 22 (matches the project’s `engines.node` requirement)
- DuckDB (the `@duckdb/node-api` dependency, installed as a prebuilt binary) downloads extensions as needed
- Tailpipe CLI available if you want to exercise live tooling scenarios

Install project dependencies once:

```bash
npm install
```

---

### Automated Test Suites

The project uses Jest (with `ts-jest`) and TypeScript `isolatedModules`. The npm test scripts run Jest with `node --experimental-vm-modules` so ESM modules load correctly.

| Task | Command | Notes |
| --- | --- | --- |
| Run entire suite (unit + integration + e2e) | `npm test` | fastest way to ensure everything passes |
| Watch mode for rapid feedback | `npm run test:watch` | reruns impacted tests on file change |
| Coverage report | `npm run test:coverage` | generates text + lcov output under `coverage/` |
| Target unit tests | `npm run test:unit` | exercises `test/unit/**` including mocks and fixtures |
| Target integration tests | `npm run test:integration` | uses real DuckDB execution against sample init scripts |
| Target end-to-end tests | `npm run test:e2e` | spins up mocked MCP server infrastructure |

> **Tip:** Set `TAILPIPE_MCP_LOG_LEVEL=error` when running tests to keep stdio clean (already default in suites).

---

### Test Fixtures

`test/fixtures/init-scripts/` contains representative SQL scripts:

- `simple.sql` – minimal schema and data
- `with-string-semicolons.sql` – strings that contain semicolons
- `with-comments.sql` – line and block comments with semicolons
- `complex.sql` – DuckDB extension operations and transactional statements

`test/integration/ducklake-init.test.ts` builds a DuckLake-style init script in a temp folder and runs `tailpipe_query` through it. It also opens the DuckLake catalog in `test/fixtures/ducklake-1.4/`, which DuckDB 1.4 wrote in the catalog version the Tailpipe CLI writes (0.3), attached `READ_ONLY` as `tailpipe connect` does. That test is what holds `@duckdb/node-api` on DuckDB 1.4: a newer DuckDB needs a newer catalog version and cannot open it, so the server would not start. Move the driver, and make a new fixture (see `make-fixture.sql` there), only once the Tailpipe CLI writes the newer version. The tests skip themselves, with a warning, when the DuckLake extension cannot be downloaded.

Integration tests load these files to confirm the parser + execution pipeline handles real-world Tailpipe init scripts.

---

### Manual Verification with MCP Inspector

In addition to automated suites, exercise the MCP protocol end-to-end:

1. **Build the project** (ensures `dist/` is up to date):
   ```bash
   npm run build
   ```

2. **Launch MCP Inspector** with your init script:
   ```bash
   npx @modelcontextprotocol/inspector dist/index.js /absolute/path/to/tailpipe_init.sql
   ```

3. **Interact via the Inspector UI**:
   - Verify connection metadata (`status` resource).
   - Invoke tools such as `tailpipe_query`, `tailpipe_table_list`, etc.
   - Watch console output for any unexpected warnings or errors.

4. **Optional:** run the built server directly to validate stdio transport:
   ```bash
   node dist/index.js /absolute/path/to/tailpipe_init.sql
   ```
   Configure your MCP-capable client (e.g., Cursor, Claude Desktop) to point at the local `dist/index.js` binary for a true end-user flow.

---

### CI Pipeline

The `test-pr` check (`.github/workflows/test-pr.yml`) runs on every PR into `develop`, on Node 22 (the release build's) and Node 26:

1. `npm ci`
2. `npm run build`
3. `npm test`

Keeping local runs green ensures CI remains stable.

---

### Troubleshooting

- **ESM errors**: make sure Node 22+ is in use and commands include `node --experimental-vm-modules`.
- **DuckDB extension downloads**: ensure outbound network access when running integration tests the first time.
- **Verbose logging**: set `TAILPIPE_MCP_LOG_LEVEL=debug` temporarily when diagnosing tool handlers, then revert to reduce noise.

Following this workflow provides fast feedback from unit tests while maintaining confidence via integration, end-to-end, and manual MCP Inspector validation.***

