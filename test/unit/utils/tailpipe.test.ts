import { buildTailpipeCommand, getTailpipeEnv, RESOURCE_NAME_PATTERN } from "../../../src/utils/tailpipe.js";

describe("buildTailpipeCommand", () => {
  it("constructs basic commands", () => {
    expect(buildTailpipeCommand(["source", "list"])).toEqual(["tailpipe", "source", "list"]);
  });

  it("appends output format when provided", () => {
    expect(buildTailpipeCommand(["source", "list"], { output: "json" })).toEqual([
      "tailpipe", "source", "list", "--output", "json"
    ]);
  });

  it("puts the name after \"--\", as one argument", () => {
    const name = "x; touch /tmp/MARKER #";
    expect(buildTailpipeCommand(["table", "show"], { output: "json", name })).toEqual([
      "tailpipe", "table", "show", "--output", "json", "--", name
    ]);
  });
});

describe("RESOURCE_NAME_PATTERN", () => {
  const pattern = new RegExp(RESOURCE_NAME_PATTERN, "u");

  // Names returned by "tailpipe <plugin|source|partition|table> list"
  it.each([
    "aws_cloudtrail_log",
    "aws_cloudtrail_log.prod",
    "git_commit_file.turbot_mods",
    "aws_s3_bucket",
    "file",
    "aws",
    "turbot/aws",
    "hub.tailpipe.io/plugins/turbot/aws@latest",
    "hub.tailpipe.io/plugins/turbot/aws@0.5.0",
    "my-partition"
  ])("accepts %s", (name) => {
    expect(pattern.test(name)).toBe(true);
  });

  it.each([
    "x; touch /tmp/MARKER #",
    "x && touch /tmp/MARKER",
    "x | touch /tmp/MARKER",
    "$(touch /tmp/MARKER)",
    "`touch /tmp/MARKER`",
    "x\ntouch /tmp/MARKER",
    "x\"; touch /tmp/MARKER; \"",
    "--output=yaml",
    "-h",
    "a b",
    ""
  ])("rejects %j", (name) => {
    expect(pattern.test(name)).toBe(false);
  });
});

describe("getTailpipeEnv", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, CUSTOM_VAR: "value" };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("includes existing environment variables and disables update checks", () => {
    const env = getTailpipeEnv();

    expect(env.CUSTOM_VAR).toBe("value");
    expect(env.TAILPIPE_UPDATE_CHECK).toBe("false");
  });
});

