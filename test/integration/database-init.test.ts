import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { DatabaseService } from "../../src/services/database.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const fixturesDir = join(__dirname, "..", "fixtures", "init-scripts");

describe("DatabaseService integration", () => {
  beforeAll(() => {
    process.env.TAILPIPE_MCP_LOG_LEVEL = "error";
  });

  afterAll(() => {
    delete process.env.TAILPIPE_MCP_LOG_LEVEL;
  });

  it("executes init scripts containing semicolons inside string literals", async () => {
    const scriptPath = join(fixturesDir, "with-string-semicolons.sql");
    const service = await DatabaseService.create(scriptPath);

    const rows = await service.executeQuery(
      "SELECT body FROM message_test ORDER BY body"
    );

    expect(rows).toEqual([
      { body: "hello; world" },
      { body: "path;to;resource" }
    ]);

    await service.close();
  });

  it("processes init scripts with line and block comments", async () => {
    const scriptPath = join(fixturesDir, "with-comments.sql");
    const service = await DatabaseService.create(scriptPath);

    const rows = await service.executeQuery("SELECT value FROM comment_test");

    expect(rows).toEqual([{ value: "ok" }]);

    await service.close();
  });

  it("interrupts a running query when the connection is closed, and answers later queries", async () => {
    const scriptPath = join(fixturesDir, "simple.sql");
    const service = await DatabaseService.create(scriptPath);

    // A query of several statements that runs for seconds, then a reconnect (as tailpipe_connect does) while it runs
    const slow = service.executeQuery(
      "SELECT 1 AS a; SELECT count(*) AS n FROM range(40000) a(i), range(40000) b(j) WHERE (i * j) % 7 = 3"
    );
    const outcome = slow.then(() => "finished", () => "interrupted");
    await new Promise(resolve => setTimeout(resolve, 200));
    const started = Date.now();
    await service.setDatabaseConfig({ initScriptPath: scriptPath });

    expect(await outcome).toBe("interrupted");
    expect(Date.now() - started).toBeLessThan(4000);
    await expect(service.executeQuery("SELECT 1 AS a; SELECT 2 AS b")).resolves.toEqual([{ b: 2 }]);

    await service.close();
  }, 30000);

  it("interrupts every query in flight when the connection is closed, so the process can exit", async () => {
    const scriptPath = join(fixturesDir, "simple.sql");
    const service = await DatabaseService.create(scriptPath);

    const slowSql = "SELECT 1 AS a; SELECT count(*) AS n FROM range(40000) a(i), range(40000) b(j) WHERE (i * j) % 7 = 3";
    const outcomes = [service.executeQuery(slowSql), service.executeQuery(slowSql), service.executeQuery(slowSql)]
      .map(query => query.then(() => "finished", () => "interrupted"));
    await new Promise(resolve => setTimeout(resolve, 200));
    const started = Date.now();
    await service.close();

    expect(await Promise.all(outcomes)).toEqual(["interrupted", "interrupted", "interrupted"]);
    expect(Date.now() - started).toBeLessThan(3000);
  }, 30000);
});
