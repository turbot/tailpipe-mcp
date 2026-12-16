import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { delimiter, join } from "path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { DatabaseService } from "../../src/services/database.js";
import { setupTools, tools } from "../../src/tools/index.js";
import { executeCommand } from "../../src/utils/command.js";
import { RESOURCE_NAME_PATTERN } from "../../src/utils/tailpipe.js";

// These tests run the real execFileSync against a fake "tailpipe" program.
// The fake writes its arguments, one JSON array per call, to a log file, then
// prints them as JSON. It uses no other program, so it cannot call itself
// through PATH.

const showTools = ["tailpipe_partition_show", "tailpipe_plugin_show", "tailpipe_source_show", "tailpipe_table_show"] as const;

const rejectedNames = (marker: string) => [
  `x; touch ${marker} #`,
  `x && touch ${marker}`,
  `x | touch ${marker}`,
  `$(touch ${marker})`,
  `\`touch ${marker}\``,
  `x\ntouch ${marker}`,
  `x"; touch ${marker}; "`,
  "--output=yaml",
  "-h",
  "a b",
  ""
];

describe("Tailpipe CLI calls run without a shell", () => {
  let dir: string;
  let marker: string;
  let log: string;
  let savedPath: string | undefined;
  let client: Client;

  const calls = (): string[][] =>
    existsSync(log) ? readFileSync(log, "utf-8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];

  beforeAll(async () => {
    process.env.TAILPIPE_MCP_LOG_LEVEL = "silent";
    dir = mkdtempSync(join(tmpdir(), "tailpipe-mcp-test-"));
    marker = join(dir, "MARKER");
    log = join(dir, "calls.log");
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const stub = join(binDir, "tailpipe");
    writeFileSync(stub, `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + "\\n");
process.stdout.write(JSON.stringify(argv));
`);
    chmodSync(stub, 0o755);
    savedPath = process.env.PATH;
    process.env.PATH = `${binDir}${delimiter}${savedPath}`;

    const server = new Server({ name: "tailpipe-test", version: "0.0.0" }, { capabilities: { tools: {} } });
    setupTools(server, {} as DatabaseService);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "tailpipe-test-client", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterAll(async () => {
    await client.close();
    process.env.PATH = savedPath;
    delete process.env.TAILPIPE_MCP_LOG_LEVEL;
    rmSync(dir, { recursive: true, force: true });
  });

  it("executeCommand passes shell metacharacters to the program as data", () => {
    const value = `x; touch ${marker} # $(touch ${marker}) \`touch ${marker}\``;
    const output = executeCommand(["tailpipe", "table", "show", "--", value]);
    expect(JSON.parse(output)).toEqual(["table", "show", "--", value]);
    expect(existsSync(marker)).toBe(false);
  });

  it.each(showTools)("%s uses the shared name pattern", (name) => {
    expect((tools[name].inputSchema.properties as any).name.pattern).toBe(RESOURCE_NAME_PATTERN);
  });

  it.each(showTools)("%s rejects names that are not resource names, and flags, before tailpipe runs", async (name) => {
    const before = calls().length;
    for (const value of rejectedNames(marker)) {
      const result = await client.callTool({ name, arguments: { name: value } });
      expect(result.isError).toBe(true);
      expect((result.content as any)[0].text).toMatch(/name/);
    }
    expect(existsSync(marker)).toBe(false);
    expect(calls().length).toBe(before);
  });

  it.each(showTools)("%s, called directly so the schema check is skipped, passes an unchecked value as one argument", async (name) => {
    const value = `x"; touch ${marker} #`;
    const before = calls().length;
    await (tools[name].handler as (args: { name: string }) => Promise<unknown>)({ name: value });
    expect(calls()[before].slice(-2)).toEqual(["--", value]);
    expect(existsSync(marker)).toBe(false);
  });

  it.each([
    ["tailpipe_plugin_show", "hub.tailpipe.io/plugins/turbot/aws@latest", "plugin"],
    ["tailpipe_plugin_show", "aws", "plugin"],
    ["tailpipe_partition_show", "aws_cloudtrail_log.prod", "partition"],
    ["tailpipe_source_show", "aws_s3_bucket", "source"],
    ["tailpipe_table_show", "aws_cloudtrail_log", "table"]
  ])("%s accepts %s and passes it after \"--\"", async (tool, name, key) => {
    const result = await client.callTool({ name: tool, arguments: { name } });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse((result.content as any)[0].text);
    expect(body[key]).toEqual([key, "show", "--output", "json", "--", name]);
    expect(body.debug.command).toBe(`tailpipe ${key} show --output json -- ${name}`);
  });
});
