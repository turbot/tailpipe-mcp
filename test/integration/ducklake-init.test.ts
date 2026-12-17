import { cpSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { DuckDBInstance } from "@duckdb/node-api";
import { DatabaseService } from "../../src/services/database.js";
import { tool as tailpipeQuery } from "../../src/tools/tailpipe_query.js";
import { createTempInitScript } from "../helpers/init-script.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const handler = tailpipeQuery.handler as (db: any, args: { sql: string }) => Promise<any>;

// An init script from `tailpipe connect` attaches the DuckLake catalog, selects it, and defines views over it.
// This one has the same shape, with a DuckLake catalog and data folder in a temp folder.
function ducklakeInitScript(dir: string): string {
  return `
    INSTALL ducklake;
    LOAD ducklake;
    -- attach the catalog and make it the default
    ATTACH 'ducklake:${join(dir, "meta.ducklake")}' AS tailpipe_ducklake (DATA_PATH '${join(dir, "data")}');
    USE tailpipe_ducklake;
    CREATE TABLE aws_cloudtrail_log (event_name VARCHAR, event_count BIGINT, tp_timestamp TIMESTAMP);
    INSERT INTO aws_cloudtrail_log VALUES
      ('CreateBucket', 3, TIMESTAMP '2025-01-02 03:04:05'),
      ('DeleteBucket', 9007199254740993, TIMESTAMP '2025-01-03 03:04:05');
    CREATE VIEW recent_events AS SELECT event_name FROM aws_cloudtrail_log WHERE event_count < 10;
  `;
}

// The catalog in test/fixtures/ducklake-1.4 was written by DuckDB 1.4 (see make-fixture.sql there): catalog version 0.3,
// the version the Tailpipe CLI writes. The init script attaches it READ_ONLY, as the one from `tailpipe connect` does,
// so DuckDB cannot migrate it. A driver on DuckDB 2.0 needs catalog 1.1, so it cannot open it.
// The data path is given at attach, so a copy of the fixture works wherever it sits.
const cliCatalogFixture = join(__dirname, "..", "fixtures", "ducklake-1.4");

function cliCatalogInitScript(dir: string): string {
  return `
    INSTALL ducklake;
    LOAD ducklake;
    INSTALL sqlite;
    LOAD sqlite;
    ATTACH 'ducklake:sqlite:${join(dir, "catalog.sqlite")}' AS tailpipe_ducklake (DATA_PATH '${join(dir, "data")}/', OVERRIDE_DATA_PATH true, READ_ONLY);
    USE tailpipe_ducklake;
    CREATE TEMP VIEW recent_events AS SELECT event_name FROM aws_cloudtrail_log WHERE event_count < 10;
  `;
}

// The DuckLake extension (and the SQLite one, for a catalog kept in SQLite) is downloaded the first time it is used,
// so the test needs network access once.
async function ducklakeAvailable(): Promise<boolean> {
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  try {
    await connection.run("INSTALL ducklake");
    await connection.run("LOAD ducklake");
    await connection.run("INSTALL sqlite");
    await connection.run("LOAD sqlite");
    return true;
  } catch {
    return false;
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}

describe("tailpipe_query against a DuckLake-style init script", () => {
  let dir: string;

  beforeAll(() => {
    process.env.TAILPIPE_MCP_LOG_LEVEL = "error";
  });

  afterAll(() => {
    delete process.env.TAILPIPE_MCP_LOG_LEVEL;
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tailpipe-mcp-ducklake-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs a query through the attached catalog and returns its rows as JSON", async () => {
    if (!(await ducklakeAvailable())) {
      console.warn("Skipping: the DuckLake extension could not be installed (no network access).");
      return;
    }

    const script = createTempInitScript(ducklakeInitScript(dir));
    const service = await DatabaseService.create(script.path);

    const result = await handler(service, {
      sql: "SELECT event_name, event_count, tp_timestamp FROM aws_cloudtrail_log ORDER BY event_name"
    });

    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0].text)).toEqual([
      { event_name: "CreateBucket", event_count: 3, tp_timestamp: "2025-01-02T03:04:05.000Z" },
      // A bigint beyond the safe integer range is returned as a string, as before
      { event_name: "DeleteBucket", event_count: "9007199254740993", tp_timestamp: "2025-01-03T03:04:05.000Z" }
    ]);

    const viewResult = await handler(service, { sql: "SELECT * FROM recent_events" });
    expect(JSON.parse(viewResult.content[0].text)).toEqual([{ event_name: "CreateBucket" }]);

    await service.close();
    script.cleanup();
  });

  it("reads a catalog the Tailpipe CLI wrote (DuckDB 1.4, catalog version 0.3), read-only", async () => {
    if (!(await ducklakeAvailable())) {
      console.warn("Skipping: the DuckLake extension could not be installed (no network access).");
      return;
    }

    // Copy the fixture, so a run never changes the committed files
    cpSync(cliCatalogFixture, dir, { recursive: true });
    const script = createTempInitScript(cliCatalogInitScript(dir));
    const service = await DatabaseService.create(script.path);

    const result = await handler(service, {
      sql: "SELECT event_name, event_count, tp_timestamp FROM aws_cloudtrail_log ORDER BY event_name"
    });

    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0].text)).toEqual([
      { event_name: "CreateBucket", event_count: 3, tp_timestamp: "2025-01-02T03:04:05.000Z" },
      { event_name: "DeleteBucket", event_count: "9007199254740993", tp_timestamp: "2025-01-03T03:04:05.000Z" }
    ]);

    const viewResult = await handler(service, { sql: "SELECT * FROM recent_events" });
    expect(JSON.parse(viewResult.content[0].text)).toEqual([{ event_name: "CreateBucket" }]);

    await service.close();
    script.cleanup();
  });

  it("returns the database error to the caller when a query fails", async () => {
    if (!(await ducklakeAvailable())) {
      console.warn("Skipping: the DuckLake extension could not be installed (no network access).");
      return;
    }

    const script = createTempInitScript(ducklakeInitScript(dir));
    const service = await DatabaseService.create(script.path);

    const result = await handler(service, { sql: "SELECT * FROM no_such_table" });

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).error).toMatch(/no_such_table/);

    await service.close();
    script.cleanup();
  });

  it("fails to start when the init script cannot attach its catalog", async () => {
    const script = createTempInitScript(`
      ATTACH '${join(dir, "missing", "dir", "meta.duckdb")}' AS broken;
    `);

    await expect(DatabaseService.create(script.path)).rejects.toThrow();

    script.cleanup();
  });
});
