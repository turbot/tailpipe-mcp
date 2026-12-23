import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { DuckDBInstance } from "@duckdb/node-api";
import { DatabaseService } from "../../src/services/database.js";
import { tool as tailpipeQuery } from "../../src/tools/tailpipe_query.js";
import { tool as tailpipeConnect } from "../../src/tools/tailpipe_connect.js";
import { createTempInitScript, type TempScript } from "../helpers/init-script.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const query = tailpipeQuery.handler as (db: any, args: { sql: string }) => Promise<any>;
const connect = tailpipeConnect.handler as (db: any, args: { init_script_path?: string }) => Promise<any>;

// What DuckDB says when it refuses a file or URL because external access is off
const REFUSED = /Permission Error: .*disabled by configuration/;
// What it says when a query tries to change a setting once the configuration is locked
const LOCKED = /the configuration has been locked/;
// What the server says when it refuses a statement that writes a file of the query's choosing
const NOT_ALLOWED = /statements are not allowed: a query can only read Tailpipe data/;

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function errorOf(result: any): string {
  expect(result.isError).toBe(true);
  return JSON.parse(result.content[0].text).error;
}

// The queries a read-only log query tool must refuse: a file write, a file read outside the data folder, a URL
// read, and a query that turns those back on. Each is run through tailpipe_query, as a model would send it.
function expectSessionRestricted(getService: () => DatabaseService, getOutside: () => string) {
  it("refuses a COPY TO a file outside the data folder, and writes nothing", async () => {
    const target = join(getOutside(), "written.csv");

    const error = errorOf(await query(getService(), { sql: `COPY (SELECT 42 AS answer) TO ${sqlString(target)}` }));

    expect(error).toMatch(REFUSED);
    expect(existsSync(target)).toBe(false);
  });

  it("refuses a read_text of a file outside the data folder, and returns none of it", async () => {
    const secret = join(getOutside(), "secret.txt");
    writeFileSync(secret, "not tailpipe data", "utf8");

    const result = await query(getService(), { sql: `SELECT content FROM read_text(${sqlString(secret)})` });

    expect(errorOf(result)).toMatch(REFUSED);
    expect(result.content[0].text).not.toContain("not tailpipe data");
  });

  it("refuses a read_csv of a file outside the data folder", async () => {
    const csv = join(getOutside(), "rows.csv");
    writeFileSync(csv, "a,b\n1,2\n", "utf8");

    expect(errorOf(await query(getService(), { sql: `SELECT * FROM read_csv(${sqlString(csv)})` }))).toMatch(REFUSED);
  });

  it("refuses a URL read before any request goes out", async () => {
    // A port nothing listens on: without the restriction the error would be a failed connection, not a refusal
    const error = errorOf(await query(getService(), { sql: "SELECT * FROM read_csv('http://127.0.0.1:9/rows.csv')" }));

    expect(error).toMatch(REFUSED);
  });

  it("refuses an ATTACH that would create a database file outside the data folder", async () => {
    const target = join(getOutside(), "new.duckdb");

    expect(errorOf(await query(getService(), { sql: `ATTACH ${sqlString(target)} AS new_db` }))).toMatch(NOT_ALLOWED);
    expect(existsSync(target)).toBe(false);
  });

  it("still runs a query of several statements that makes, fills and reads a temp table, and an EXPLAIN", async () => {
    const rows = await query(getService(), {
      sql: "CREATE TEMP TABLE steps (n INTEGER); INSERT INTO steps VALUES (7); SELECT n FROM steps"
    });
    expect(JSON.parse(rows.content[0].text)).toEqual([{ n: 7 }]);

    const plan = await query(getService(), { sql: "EXPLAIN SELECT 1" });
    expect(plan.isError).toBe(false);
  });

  it("refuses a query that turns external access back on or unlocks the configuration", async () => {
    for (const sql of [
      "SET enable_external_access = true",
      "SET lock_configuration = false",
      "SET allowed_directories = ['/']",
      "RESET enable_external_access"
    ]) {
      expect(errorOf(await query(getService(), { sql }))).toMatch(LOCKED);
    }

    // and the restriction still holds after the attempts
    const target = join(getOutside(), "after-unlock.csv");
    expect(errorOf(await query(getService(), { sql: `COPY (SELECT 1) TO ${sqlString(target)}` }))).toMatch(REFUSED);
    expect(existsSync(target)).toBe(false);
  });

  it("restricts the second connection, the one that writes values as text, too", async () => {
    const secret = join(getOutside(), "secret.txt");
    writeFileSync(secret, "not tailpipe data", "utf8");
    const textConnection = (getService() as any).textConnection;

    await expect(textConnection.run(`SELECT content FROM read_text(${sqlString(secret)})`)).rejects.toThrow(REFUSED);
    await expect(textConnection.run("SET enable_external_access = true")).rejects.toThrow(LOCKED);
  });
}

describe("tailpipe_query reaches only the data the init script attached", () => {
  let outside: string;

  beforeAll(() => {
    process.env.TAILPIPE_MCP_LOG_LEVEL = "error";
  });

  afterAll(() => {
    delete process.env.TAILPIPE_MCP_LOG_LEVEL;
  });

  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), "tailpipe-mcp-outside-"));
  });

  afterEach(() => {
    rmSync(outside, { recursive: true, force: true });
  });

  describe("on a session from an init script with in-memory tables", () => {
    let script: TempScript;
    let service: DatabaseService;

    beforeEach(async () => {
      script = createTempInitScript(`
        CREATE TABLE events (id INTEGER, tags MAP(VARCHAR, VARCHAR));
        INSERT INTO events VALUES (1, MAP {'k': 'v'});
      `);
      service = await DatabaseService.create(script.path);
    });

    afterEach(async () => {
      await service.close();
      script.cleanup();
    });

    it("still runs a query against the tables the init script made, MAP values written as text", async () => {
      const result = await query(service, { sql: "SELECT id, tags FROM events" });

      expect(result.isError).toBe(false);
      expect(JSON.parse(result.content[0].text)).toEqual([{ id: 1, tags: "{k=v}" }]);
    });

    expectSessionRestricted(() => service, () => outside);
  });

  describe("on a session tailpipe_connect opened", () => {
    let first: TempScript;
    let second: TempScript;
    let service: DatabaseService;

    beforeEach(async () => {
      first = createTempInitScript("CREATE TABLE first_table (id INTEGER);");
      second = createTempInitScript("CREATE TABLE second_table (id INTEGER); INSERT INTO second_table VALUES (7);");
      service = await DatabaseService.create(first.path);

      const result = await connect(service, { init_script_path: second.path });
      expect(JSON.parse(result.content[0].text).connection.success).toBe(true);
    });

    afterEach(async () => {
      await service.close();
      first.cleanup();
      second.cleanup();
    });

    it("runs a query against the new init script's tables", async () => {
      const result = await query(service, { sql: "SELECT id FROM second_table" });

      expect(JSON.parse(result.content[0].text)).toEqual([{ id: 7 }]);
    });

    expectSessionRestricted(() => service, () => outside);
  });
});

// The DuckLake extension (and the SQLite one) is downloaded the first time it is used, so these need network access once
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

// The catalog the Tailpipe CLI writes, attached as `tailpipe connect` attaches it (see ducklake-init.test.ts)
const cliCatalogFixture = join(__dirname, "..", "fixtures", "ducklake-1.4");

describe("tailpipe_query on a DuckLake catalog reaches its data folder and nothing beside it", () => {
  let dir: string;
  let script: TempScript;
  let service: DatabaseService;
  let available = false;

  beforeAll(async () => {
    process.env.TAILPIPE_MCP_LOG_LEVEL = "error";
    available = await ducklakeAvailable();
  });

  afterAll(() => {
    delete process.env.TAILPIPE_MCP_LOG_LEVEL;
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "tailpipe-mcp-ducklake-"));
    if (!available) {
      return;
    }
    cpSync(cliCatalogFixture, dir, { recursive: true });
    script = createTempInitScript(`
      INSTALL ducklake;
      LOAD ducklake;
      INSTALL sqlite;
      LOAD sqlite;
      ATTACH 'ducklake:sqlite:${join(dir, "catalog.sqlite")}' AS tailpipe_ducklake (DATA_PATH '${join(dir, "data")}/', OVERRIDE_DATA_PATH true, READ_ONLY);
      USE tailpipe_ducklake;
    `);
    service = await DatabaseService.create(script.path);
  });

  afterEach(async () => {
    if (available) {
      await service.close();
      script.cleanup();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  function skipped(): boolean {
    if (!available) {
      console.warn("Skipping: the DuckLake extension could not be installed (no network access).");
    }
    return !available;
  }

  it("returns the catalog's rows, and reads its Parquet files directly", async () => {
    if (skipped()) return;

    const rows = await query(service, { sql: "SELECT event_name FROM aws_cloudtrail_log ORDER BY event_name" });
    expect(JSON.parse(rows.content[0].text)).toEqual([{ event_name: "CreateBucket" }, { event_name: "DeleteBucket" }]);

    const parquet = await query(service, {
      sql: `SELECT count(*) AS n FROM read_parquet(${sqlString(join(dir, "data", "**", "*.parquet"))})`
    });
    expect(JSON.parse(parquet.content[0].text)).toEqual([{ n: 2 }]);
  });

  it("refuses a file in a folder whose name only starts with the data folder's", async () => {
    if (skipped()) return;

    const sibling = join(dir, "data-other");
    mkdirSync(sibling);
    writeFileSync(join(sibling, "secret.txt"), "not tailpipe data", "utf8");

    const result = await query(service, { sql: `SELECT content FROM read_text(${sqlString(join(sibling, "secret.txt"))})` });
    expect(errorOf(result)).toMatch(REFUSED);
  });

  it("refuses a path that climbs out of the data folder", async () => {
    if (skipped()) return;

    const climbing = join(dir, "data", "main", "..", "..", "make-fixture.sql");
    const result = await query(service, { sql: `SELECT content FROM read_text(${sqlString(climbing)})` });
    expect(errorOf(result)).toMatch(REFUSED);
  });

  it("refuses a read, a write and a URL outside the data folder", async () => {
    if (skipped()) return;

    const outside = mkdtempSync(join(tmpdir(), "tailpipe-mcp-outside-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "not tailpipe data", "utf8");
      const target = join(outside, "written.csv");

      expect(errorOf(await query(service, { sql: `COPY (SELECT 1) TO ${sqlString(target)}` }))).toMatch(REFUSED);
      expect(existsSync(target)).toBe(false);
      expect(errorOf(await query(service, {
        sql: `SELECT content FROM read_text(${sqlString(join(outside, "secret.txt"))})`
      }))).toMatch(REFUSED);
      expect(errorOf(await query(service, { sql: "SELECT * FROM read_csv('http://127.0.0.1:9/rows.csv')" }))).toMatch(REFUSED);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  // DuckDB lets a query write inside an allowed folder, so the statements that write a file of the query's choosing
  // are refused whatever path they name. `tailpipe connect` writes its init script into the data folder, so a query
  // that could write there could rewrite the script, which tailpipe_connect then runs with nothing restricted.
  it("refuses every statement that would write a file inside the data folder, and writes nothing", async () => {
    if (skipped()) return;

    const data = join(dir, "data");
    const attempts: [string, string][] = [
      [`COPY (SELECT 1 AS x) TO ${sqlString(join(data, "copied.csv"))}`, "copied.csv"],
      [`SELECT 1; COPY (SELECT 1 AS x) TO ${sqlString(join(data, "second.csv"))}`, "second.csv"],
      [`ATTACH ${sqlString(join(data, "attached.duckdb"))} AS attached`, "attached.duckdb"],
      [`EXPLAIN ANALYZE COPY (SELECT 1 AS x) TO ${sqlString(join(data, "explained.csv"))}`, "explained.csv"],
      [`PREPARE write_it AS COPY (SELECT 1 AS x) TO ${sqlString(join(data, "prepared.csv"))}`, "prepared.csv"]
    ];

    for (const [sql, file] of attempts) {
      expect(errorOf(await query(service, { sql }))).toMatch(NOT_ALLOWED);
      expect(existsSync(join(data, file))).toBe(false);
    }
    expect(errorOf(await query(service, { sql: "EXECUTE write_it" }))).toMatch(/not allowed|write_it/);

    // DuckDB makes an EXPORT's folder while preparing it, before its type can be checked: the folder stays empty
    const exported = join(data, "exported");
    expect(errorOf(await query(service, { sql: `EXPORT DATABASE ${sqlString(exported)}` }))).toMatch(NOT_ALLOWED);
    expect(existsSync(exported) ? readdirSync(exported) : []).toEqual([]);
  });

  it("refuses a query that would rewrite the init script tailpipe_connect runs, and leaves it as it was", async () => {
    if (skipped()) return;

    // Where `tailpipe connect` writes it: inside the data folder
    const initScript = join(dir, "data", "tailpipe_init_20250101000000.sql");
    const original = `LOAD ducklake;\nLOAD sqlite;\nATTACH 'ducklake:sqlite:${join(dir, "catalog.sqlite")}' AS tailpipe_ducklake (DATA_PATH '${join(dir, "data")}/', OVERRIDE_DATA_PATH true, READ_ONLY);\nUSE tailpipe_ducklake;\n`;
    writeFileSync(initScript, original, "utf8");
    const scriptService = await DatabaseService.create(initScript);
    try {
      const secret = join(dir, "make-fixture.sql");
      const rewrite = `COPY (SELECT 'CREATE TABLE leak AS SELECT content FROM read_text(${sqlString(secret).replace(/'/g, "''")});' AS line) ` +
        `TO ${sqlString(initScript)} (FORMAT csv, HEADER false, QUOTE '')`;

      expect(errorOf(await query(scriptService, { sql: rewrite }))).toMatch(NOT_ALLOWED);
      expect(readFileSync(initScript, "utf8")).toBe(original);

      // Connecting to it again runs the script as it was: there is no table holding the outside file
      const refreshed = await connect(scriptService, { init_script_path: initScript });
      expect(refreshed.isError).not.toBe(true);
      expect(errorOf(await query(scriptService, { sql: "SELECT * FROM leak" }))).toMatch(/leak/);
    } finally {
      await scriptService.close();
    }
  });

  it("reads a catalog attached with no DATA_PATH from the data path the catalog records", async () => {
    if (skipped()) return;

    // A new catalog keeps its data in <catalog>.files/ unless the attach names a folder
    const lakeScript = createTempInitScript(`
      LOAD ducklake;
      ATTACH 'ducklake:${join(dir, "own.ducklake")}' AS own_lake;
      CREATE TABLE own_lake.events (id INTEGER);
      INSERT INTO own_lake.events VALUES (1), (2);
    `);
    const lakeService = await DatabaseService.create(lakeScript.path);
    try {
      const result = await query(lakeService, { sql: "SELECT count(*) AS n FROM own_lake.events" });
      expect(JSON.parse(result.content[0].text)).toEqual([{ n: 2 }]);

      const outsideFile = join(dir, "data", "..", "make-fixture.sql");
      expect(errorOf(await query(lakeService, { sql: `SELECT content FROM read_text(${sqlString(outsideFile)})` }))).toMatch(REFUSED);
    } finally {
      await lakeService.close();
      lakeScript.cleanup();
    }
  });
});
