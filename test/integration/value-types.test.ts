import { DatabaseService } from "../../src/services/database.js";
import { tool as tailpipeQuery } from "../../src/tools/tailpipe_query.js";
import { createTempInitScript } from "../helpers/init-script.js";

const handler = tailpipeQuery.handler as (db: any, args: { sql: string }) => Promise<any>;

// What a person sees from tailpipe_query for the column types Tailpipe tables use, written as JSON.
describe("tailpipe_query result values", () => {
  let service: DatabaseService;
  let cleanup: () => void;

  beforeAll(async () => {
    process.env.TAILPIPE_MCP_LOG_LEVEL = "error";
    const script = createTempInitScript("CREATE TABLE seed (id INTEGER); INSERT INTO seed VALUES (1);");
    cleanup = script.cleanup;
    service = await DatabaseService.create(script.path);
  });

  afterAll(async () => {
    await service.close();
    cleanup();
    delete process.env.TAILPIPE_MCP_LOG_LEVEL;
  });

  async function query(sql: string): Promise<any> {
    const result = await handler(service, { sql });
    expect(result.isError).toBe(false);
    return JSON.parse(result.content[0].text);
  }

  it("returns numbers, text, booleans, nulls, decimals and timestamps", async () => {
    const rows = await query(`SELECT 1::INTEGER AS i, 2::BIGINT AS b, 1.50::DECIMAL(10,2) AS d, 'x' AS s,
      true AS t, NULL AS n, TIMESTAMP '2025-01-02 03:04:05' AS ts, DATE '2025-01-02' AS dt`);

    expect(rows).toEqual([{
      i: 1, b: 2, d: 1.5, s: "x", t: true, n: null,
      ts: "2025-01-02T03:04:05.000Z", dt: "2025-01-02T00:00:00.000Z"
    }]);
  });

  it("returns lists, structs and a bigint inside them as JSON", async () => {
    const rows = await query(`SELECT [1, 2]::BIGINT[] AS l, {'a': 1::BIGINT, 'b': ['x']} AS s,
      9007199254740993::BIGINT AS big, [9007199254740993::BIGINT] AS big_list`);

    expect(rows).toEqual([{
      l: [1, 2], s: { a: 1, b: ["x"] }, big: "9007199254740993", big_list: ["9007199254740993"]
    }]);
  });

  it("returns a TIME, a TIMETZ and a MAP as DuckDB's text", async () => {
    const rows = await query(`SELECT TIME '03:04:05' AS t, TIMETZ '03:04:05+02' AS tz, MAP {'env': 5, 'tier': 7} AS m,
      MAP {'k': 'v'} AS ms, MAP {} AS empty`);

    expect(rows).toEqual([{ t: "03:04:05", tz: "03:04:05+02", m: "{env=5, tier=7}", ms: "{k=v}", empty: "{}" }]);
  });

  it("writes a MAP column as DuckDB does, with NULL, quoting and timestamps", async () => {
    const rows = await query(`SELECT MAP {'a,b': 'x=y', 'c': NULL, 'd': ''} AS m, MAP {'t': TIMESTAMP '2024-01-02 03:04:05'} AS mt,
      CAST(NULL AS MAP(VARCHAR, INTEGER)) AS nothing, MAP {'k': 1} AS dup, MAP {'k': 2} AS dup2`);

    expect(rows).toEqual([{
      m: "{'a,b'='x=y', c=NULL, d=''}", mt: "{t='2024-01-02 03:04:05'}", nothing: null, dup: "{k=1}", dup2: "{k=2}"
    }]);
  });

  it("writes a MAP inside a list or a struct as DuckDB does, with NULL and quoting", async () => {
    const rows = await query(`SELECT [MAP {'a,b': 'x=y', 'c': NULL}, NULL, MAP {'k': 'v'}] AS l,
      {'s': MAP {'q=r': NULL, 't': TIMESTAMP '2024-01-02 03:04:05'}, 'n': 1} AS st,
      [{'inner': [MAP {'it''s': 1}]}] AS deep`);

    expect(rows).toEqual([{
      l: ["{'a,b'='x=y', c=NULL}", null, "{k=v}"],
      st: { s: "{'q=r'=NULL, t='2024-01-02 03:04:05'}", n: 1 },
      deep: [{ inner: ["{'it\\'s'=1}"] }]
    }]);
  });

  it("writes every row's MAPs, of more than one MAP type, each in its own place", async () => {
    const rows = await query(`SELECT i, MAP {'row': i} AS m, [MAP {'k,' || i: NULL}] AS l
      FROM range(3) t(i) ORDER BY i`);

    expect(rows).toEqual([
      { i: 0, m: "{row=0}", l: ["{'k,0'=NULL}"] },
      { i: 1, m: "{row=1}", l: ["{'k,1'=NULL}"] },
      { i: 2, m: "{row=2}", l: ["{'k,2'=NULL}"] }
    ]);
  });

  it("returns a BIT as its bit string, not as bytes", async () => {
    const rows = await query(`SELECT '101'::BIT AS b, ['0110'::BIT, NULL] AS l`);

    expect(rows).toEqual([{ b: "101", l: ["0110", null] }]);
  });

  it("returns a UNION as the text of the value it holds, in a column, a list or a struct", async () => {
    const rows = await query(`SELECT union_value(num := 2) AS u, union_value(str := 'a,b') AS us,
      [union_value(num := 3), NULL::UNION(num INTEGER, str VARCHAR)] AS l, {'u': union_value(num := 4)} AS st`);

    expect(rows).toEqual([{ u: "2", us: "a,b", l: ["3", null], st: { u: "4" } }]);
  });

  it("returns a fixed-size ARRAY as DuckDB's text, in a column, a list or a struct", async () => {
    const rows = await query(`SELECT [1, 2]::INTEGER[2] AS a, ['x', NULL]::VARCHAR[2] AS astr,
      [[3, 4]::INTEGER[2]] AS l, {'a': [5, 6]::INTEGER[2]} AS st`);

    expect(rows).toEqual([{ a: "[1, 2]", astr: "[x, NULL]", l: ["[3, 4]"], st: { a: "[5, 6]" } }]);
  });

  it("answers queries that overlap, each with its own rows", async () => {
    for (let round = 0; round < 20; round++) {
      const results = await Promise.all(Array.from({ length: 6 }, (_, n) => query(`SELECT ${n} AS n, MAP {'k': ${n}} AS m`)));

      expect(results).toEqual(Array.from({ length: 6 }, (_, n) => [{ n, m: `{k=${n}}` }]));
    }
  });

  it("answers overlapping queries of several statements, each with its own last result", async () => {
    for (let round = 0; round < 20; round++) {
      const results = await Promise.all(Array.from({ length: 5 }, (_, n) => query(`SELECT -1 AS first; SELECT ${n} AS n`)));

      expect(results).toEqual(Array.from({ length: 5 }, (_, n) => [{ n }]));
    }
  });

  // A query cannot change a setting (the session is locked once the init script has run), so the init script sets the zone
  describe("on a session whose init script sets another time zone", () => {
    let zoned: DatabaseService;
    let zonedCleanup: () => void;

    beforeAll(async () => {
      const script = createTempInitScript("SET TimeZone = 'Asia/Tokyo';");
      zonedCleanup = script.cleanup;
      zoned = await DatabaseService.create(script.path);
    });

    afterAll(async () => {
      await zoned.close();
      zonedCleanup();
    });

    async function zonedQuery(sql: string): Promise<any> {
      const result = await handler(zoned, { sql });
      expect(result.isError).toBe(false);
      return JSON.parse(result.content[0].text);
    }

    it("writes a TIMESTAMPTZ inside a MAP, UNION or ARRAY in UTC, and leaves the session's time zone alone", async () => {
      const rows = await zonedQuery(`SELECT MAP {'t': TIMESTAMPTZ '2024-01-02 03:04:05+00'} AS m,
        [TIMESTAMPTZ '2024-01-02 03:04:05+00']::TIMESTAMPTZ[1] AS a, union_value(t := TIMESTAMPTZ '2024-01-02 03:04:05+00') AS u`);

      expect(rows).toEqual([{ m: "{t='2024-01-02 03:04:05+00'}", a: "[2024-01-02 03:04:05+00]", u: "2024-01-02 03:04:05+00" }]);
      expect(await zonedQuery("SELECT current_setting('TimeZone') AS zone")).toEqual([{ zone: "Asia/Tokyo" }]);
    });

    it("keeps the session's time zone when queries that write a TIMESTAMPTZ in a MAP overlap", async () => {
      const sql = "SELECT MAP {'t': TIMESTAMPTZ '2024-01-02 03:04:05+00'} AS m";

      for (let round = 0; round < 20; round++) {
        const first = zonedQuery(sql);
        await new Promise(resolve => setImmediate(resolve));
        const results = await Promise.all([first, zonedQuery(sql), zonedQuery(sql)]);
        expect(results).toEqual(Array(3).fill([{ m: "{t='2024-01-02 03:04:05+00'}" }]));
      }

      expect(await zonedQuery("SELECT current_setting('TimeZone') AS zone")).toEqual([{ zone: "Asia/Tokyo" }]);
    });
  });

  it("returns the result of the last statement of several, as DuckDB's earlier driver did", async () => {
    const rows = await query("SELECT 1 AS a; SELECT 2 AS b");

    expect(rows).toEqual([{ b: 2 }]);
  });

  it("runs the earlier statements of several before the last one", async () => {
    const rows = await query("CREATE TEMP TABLE steps (n INTEGER); INSERT INTO steps VALUES (7); SELECT n FROM steps");

    expect(rows).toEqual([{ n: 7 }]);
  });

  it("returns an INTERVAL as months, days and micros", async () => {
    const rows = await query(`SELECT INTERVAL 3 DAY + INTERVAL 2 HOUR AS iv`);

    expect(rows).toEqual([{ iv: { months: 0, days: 3, micros: 7200000000 } }]);
  });

  it("returns null for a timestamp or date JavaScript cannot hold, instead of failing the query", async () => {
    const rows = await query(`SELECT 'infinity'::TIMESTAMP AS ts, 'infinity'::DATE AS dt, 1 AS ok`);

    expect(rows).toEqual([{ ts: null, dt: null, ok: 1 }]);
  });

  it("still reports an error for a query that fails", async () => {
    const result = await handler(service, { sql: "SELECT nope FROM seed" });

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).error).toMatch(/nope/);
  });
});
