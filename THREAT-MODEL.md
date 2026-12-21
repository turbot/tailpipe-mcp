# Threat model

This file says what the Tailpipe MCP server protects, who can reach it, where each boundary is and which control holds it. A control that is planned but not in the code is marked that way. Check each control here against the code when the code changes.

## What the server is

A local process that an MCP client (an AI assistant) starts and talks to over stdio. It has no network listener. It does two things for the client:

- It runs SQL against a local, in-memory DuckDB session that an init script has set up. The init script comes from `tailpipe connect`, or from the user, or, through `tailpipe_connect`, from the model.
- It runs the `tailpipe` command-line tool for the list and show tools and reads its JSON output.

The server runs as the user who started it, with that user's files, network and environment.

## Assets

| Asset | Why it matters |
|---|---|
| The user's local Tailpipe log data (CloudTrail, Kubernetes and other service logs) | It is the data the server exists to expose, and it can hold account IDs, IP addresses, user names and secrets that ended up in a log. |
| The files and the network the server process can reach | The process has the user's permissions. A statement that reads or writes a file, or fetches a URL, does so as the user. |
| The cloud credentials the `tailpipe` command uses | The server passes its whole environment to `tailpipe`, so credentials set in that environment reach that command. The server does not read them itself. |
| The MCP client session | What the server returns is read by a model and can steer it. |

## Who reaches the code

- **The MCP client and its model.** The only caller. It chooses which tool runs and every argument. The server treats the model as untrusted: a model can be steered by text it has read, and a user may approve a tool call without reading it.
- **People who write log content.** An outsider cannot call the server, but can put text in the logs it reads (a user agent, an object name, a request parameter). That text comes back to the model in `tailpipe_query` results. This is how an outsider reaches the model, and so reaches every tool the model can call.
- **The user.** Trusted. The user starts the server, picks the init script and owns the `tailpipe` command, the `PATH` that finds it and the environment variables listed below.

Not an actor: any other process on the machine. The server trusts the operating system's own user separation and the permissions on the init script and the Tailpipe data folder.

## Boundaries and controls

### 1. Tool arguments, from the model to the server

Every tool call is checked in `src/tools/index.ts` against the tool's `inputSchema` with Ajv before its handler runs. A call that fails the check gets an error result and runs nothing.

- Every schema sets `additionalProperties: false`, so an argument the tool does not define is refused.
- The four show tools (`tailpipe_table_show`, `tailpipe_partition_show`, `tailpipe_source_show`, `tailpipe_plugin_show`) require `name` to match `RESOURCE_NAME_PATTERN` in `src/utils/tailpipe.ts`: it starts with a letter, a digit or `_` and has no whitespace, so a name can never become a command-line flag.
- The list tools take no arguments.
- `tailpipe_query` takes `sql`, a string with no further check. Its limits are in boundary 2.
- `tailpipe_connect` takes an optional `init_script_path`, a string with no further check. Its limits are in boundary 3.

### 2. SQL from the model, to DuckDB

`tailpipe_query` runs the model's SQL on the in-memory DuckDB session built by `DatabaseService.connect` in `src/services/database.ts`. The tool describes itself as read-only, but nothing checks the statement type.

- The session is in memory, and the init script attaches the DuckLake catalog `READ_ONLY`, as the one from `tailpipe connect` does. That refuses a plain `INSERT` or `DELETE`, but it is not a barrier: with external access on, one query string can `DETACH` the catalog, attach it again read-write and then change its rows. Treat the log data as changeable through this tool until #40 lands.
- **Planned, not yet in the code (#40):** after the init script has run, `connect` sets `allowed_directories` to the data paths the init script attached, sets `enable_external_access` to false and then locks the configuration, on both connections. Until that lands, the session's external access stays on, so a statement can read a local file, write a file (`COPY ... TO`) or fetch a URL, as the user. This is the largest gap in this model, and it is why log content reaching the model (see above) matters.
- Results go back to the model as JSON (`stringifyResponse` in `src/utils/format.ts`). The server does not filter or redact them.

### 3. The init script path, from the user to the server

The init script is SQL that the server runs in full, with no restriction, to set up the session. The path comes from:

- **At start-up:** the first command-line argument, else `TAILPIPE_MCP_INIT_SCRIPT_PATH`, else the `init_script_path` in the JSON that `tailpipe connect` prints.
- **A `tailpipe_connect` call with a path:** that path, which the model supplies.
- **A `tailpipe_connect` call with no path:** `TAILPIPE_MCP_INIT_SCRIPT_PATH`, else the first command-line argument, else `tailpipe connect`, as at start-up.

The command-line argument, the environment variable and the `tailpipe connect` output are the user's own configuration and are trusted. Control: the file must exist, else the server refuses to start or to reconnect.

A path in a `tailpipe_connect` call is the exception: the model supplies it, and the file's SQL then runs with no restriction. Today that gives the model no more than `tailpipe_query` already can (boundary 2). Once #40 lands it would give more, because that restriction starts after the init script has run. This model records that and does not fix it.

### 4. The `tailpipe` command, from the server to the CLI

The list and show tools, `tailpipe connect` (at start-up, and in `tailpipe_connect` with no path) and the status resource (`tailpipe --version`) run the `tailpipe` command.

- `src/utils/command.ts` runs it with `execFileSync` and an argument list, never a shell, so no argument is read as shell syntax.
- `buildTailpipeCommand` in `src/utils/tailpipe.ts` puts `--` before the resource name, so the command always reads the name as a name. With the name pattern in boundary 1, the name is checked twice.
- The command is found by `PATH`. The user owns `PATH`; a `tailpipe` earlier on `PATH` than the real one would run instead.
- The environment passed on is the server's own, plus `TAILPIPE_UPDATE_CHECK=false` for every run except `tailpipe --version`, which passes the environment unchanged.
- Output is limited to `TAILPIPE_MCP_MEMORY_MAX_MB` megabytes (100 by default).
- A failed command returns its standard error, its exit code and the command line to the model (`formatCommandError`), so a message from the CLI, such as a file path, can reach the model.

### 5. `tailpipe` output, from the CLI to the server

The server parses the output of the list, show and connect runs as JSON and nothing else (`validateAndFormat` and the list tools' parsers). It never runs it, never uses it as a command, and returns it to the model as data. The one value used as a path is `init_script_path` from `tailpipe connect` (boundary 3). An output that is not JSON becomes an error result.

The exception is `tailpipe --version`, read by the status resource as plain text: a regex takes the version out, and when the regex finds none the raw output goes to the model as the version.

### 6. Resources, prompts and the transport

- The only resource is `tailpipe://status`. It gives the model the init script path, the connection state, the `tailpipe` version and the start time. It takes no input.
- The server registers no prompts and no resource templates.
- The transport is stdio only. There is no port to attack and no login: whoever can write to the server's standard input is the client.
- Logs go to standard error (`src/services/logger.ts`), never standard output, so they cannot corrupt the protocol. The `command.ts` error log writes a failed command's standard output and error there. Standard error belongs to the client that started the server.

## Known gaps

- The SQL session is not restricted: file reads and writes and network reads work as the user, and the `READ_ONLY` attach can be undone by a query (#40).
- `tailpipe_connect` takes a path from the model (boundary 3).
- Log text is returned to the model unfiltered, so a model can be steered by what an outsider put in a log. The server cannot tell such text from data. The user's own approval of tool calls in the client, and the restriction in #40, are what limit the harm.

## Not covered here

The npm package's dependencies and its release workflow. Dependabot watches the dependencies, and the release workflow is part of the repository's CI setup, not of the running server.

## Keeping this file true

The security audit re-checks this file against the code. A change that adds a tool, an argument, a way to run a command or a place the server reads from should change this file in the same pull request.
