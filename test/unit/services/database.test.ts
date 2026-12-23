import { homedir } from "os";
import { resolve } from "path";
import { attachedDataPaths, parseSqlStatements, resolveDataPath } from "../../../src/services/database.js";

describe("parseSqlStatements", () => {
  it("splits simple statements into separate queries", () => {
    const script = `
      CREATE TABLE foo (id INT);
      INSERT INTO foo VALUES (1);
    `;

    const statements = parseSqlStatements(script);

    expect(statements).toEqual([
      'CREATE TABLE "foo" (id INT)',
      'INSERT INTO "foo" VALUES (1)'
    ]);
  });

  it("preserves semicolons within string literals", () => {
    const script = `
      INSERT INTO messages (body) VALUES ('text; with semicolon');
      SELECT * FROM messages;
    `;

    const statements = parseSqlStatements(script);

    expect(statements).toEqual([
      'INSERT INTO "messages" (body) VALUES (\'text; with semicolon\')',
      'SELECT * FROM "messages"'
    ]);
  });

  it("ignores semicolons within comments", () => {
    const script = `
      -- this comment has a semicolon;
      CREATE TABLE foo (id INT);
      /* another comment; with semicolon */
      INSERT INTO foo VALUES (2);
    `;

    const statements = parseSqlStatements(script);

    expect(statements).toEqual([
      'CREATE TABLE "foo" (id INT)',
      'INSERT INTO "foo" VALUES (2)'
    ]);
  });

  it("falls back to regex splitting for unsupported statements", () => {
    const script = `
      INSTALL httpfs;
      LOAD httpfs;
    `;

    const statements = parseSqlStatements(script);

    expect(statements).toEqual([
      "INSTALL httpfs",
      "LOAD httpfs"
    ]);
  });

  it("returns an empty array for empty scripts", () => {
    const statements = parseSqlStatements("   \n  ");
    expect(statements).toEqual([]);
  });
});

describe("attachedDataPaths", () => {
  it("returns the DATA_PATH of each ATTACH statement, whatever its case and quoting", () => {
    const statements = [
      "install ducklake",
      "attach 'ducklake:sqlite:/data/metadata.sqlite' AS tailpipe_ducklake (\n\tdata_path '/data/default/',\n\tmeta_journal_mode 'WAL',\n\tREAD_ONLY)",
      "ATTACH 'ducklake:other.ducklake' AS other (DATA_PATH '/srv/it''s here', OVERRIDE_DATA_PATH true)"
    ];

    expect(attachedDataPaths(statements)).toEqual(["/data/default", "/srv/it's here"]);
  });

  it("resolves a relative DATA_PATH against the working directory, as DuckDB does", () => {
    expect(attachedDataPaths(["ATTACH 'ducklake:m.ducklake' AS m (DATA_PATH 'data/')"])).toEqual([resolve("data")]);
  });

  it("ignores a data_path that is not an ATTACH option, and an empty one", () => {
    const statements = [
      "CREATE VIEW v AS SELECT 'data_path ''/etc''' AS note",
      "ATTACH '/tmp/plain.duckdb' AS plain",
      "ATTACH 'ducklake:m.ducklake' AS m (DATA_PATH '')"
    ];

    expect(attachedDataPaths(statements)).toEqual([]);
  });
});

describe("resolveDataPath", () => {
  it("keeps a URL as written", () => {
    expect(resolveDataPath("s3://bucket/tailpipe/")).toBe("s3://bucket/tailpipe/");
  });

  it("expands a leading ~ to the home folder", () => {
    expect(resolveDataPath("~/.tailpipe/data/default")).toBe(resolve(homedir(), ".tailpipe/data/default"));
  });

  it("makes a local path absolute", () => {
    expect(resolveDataPath("/var/../data/./default/")).toBe("/data/default");
  });
});

