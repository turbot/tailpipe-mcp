import { resolve } from "path";
import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { logger } from "./logger.js";
import { DuckDBInstance, DuckDBConnection, StatementType, type DuckDBResultReader } from '@duckdb/node-api';
import { executeCommand } from "../utils/command.js";
import nodeSqlParser from "node-sql-parser";
import { readRowObjects } from "../utils/duckdb-values.js";
import { buildTailpipeCommand, getTailpipeEnv } from "../utils/tailpipe.js";

export type DatabaseSourceType = 'cli-arg' | 'tailpipe';

export interface DatabaseConfig {
  initScriptPath: string;
  sourceType: DatabaseSourceType;
}

export interface InitScriptInfo {
  initScriptPath: string;
  source: string;
  sourceType: DatabaseSourceType;
}

const { Parser } = nodeSqlParser as typeof import("node-sql-parser");
const sqlParser = new Parser();
const parserOptions = { database: 'Postgresql' as const };

export function parseSqlStatements(script: string): string[] {
  const trimmedScript = script.trim();

  if (!trimmedScript) {
    return [];
  }

  try {
    const ast = sqlParser.astify(trimmedScript, parserOptions);
    const astArray = Array.isArray(ast) ? ast : [ast];

    return astArray
      .map(statementAst => sqlParser.sqlify(statementAst, parserOptions).trim())
      .filter(statement => statement.length > 0);
  } catch (error) {
    logger.warn(
      "Failed to parse init script with SQL parser, falling back to regex split",
      error instanceof Error ? error.message : String(error)
    );

    return trimmedScript
      .split(/;\s*\n|;\s*$/m)
      .map(statement => statement.trim())
      .filter(statement => statement.length > 0);
  }
}

/** A SQL string literal holding `value`. */
function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * A data path as DuckDB reads it: a URL (s3://, https://) as written, a local path made absolute against the
 * working directory, as DuckDB resolves a relative one, with a leading ~ for the home folder.
 */
export function resolveDataPath(path: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    return path;
  }
  if (path === '~' || path.startsWith('~/')) {
    return resolve(homedir(), path.slice(2));
  }
  return resolve(path);
}

/** The DATA_PATH each ATTACH statement of an init script gives, resolved as DuckDB reads it. */
export function attachedDataPaths(statements: string[]): string[] {
  const paths: string[] = [];
  for (const statement of statements) {
    if (!/^\s*attach\b/i.test(statement)) {
      continue;
    }
    for (const match of statement.matchAll(/\bdata_path\s*=?\s*'((?:[^']|'')*)'/gi)) {
      const path = match[1].replace(/''/g, "'");
      if (path.length > 0) {
        paths.push(resolveDataPath(path));
      }
    }
  }
  return paths;
}

// Statements that write a file whose path and content the query chooses (COPY, EXPORT, an ATTACH that creates a
// database), or that run a statement prepared earlier, which may be one of those. The session allows writes inside
// the data folder, where Tailpipe keeps its catalog, its Parquet files and the init script `tailpipe connect` writes,
// so these are refused whatever path they name.
const REFUSED_STATEMENT_TYPES: ReadonlySet<StatementType> = new Set([
  StatementType.COPY,
  StatementType.EXPORT,
  StatementType.ATTACH,
  StatementType.PREPARE,
  StatementType.EXECUTE
]);

/** Throws for a statement a query may not run: one of REFUSED_STATEMENT_TYPES, or an EXPLAIN ANALYZE, which runs the statement it explains. */
function refuseWriting(type: StatementType, sql: string): void {
  const explainAnalyze = type === StatementType.EXPLAIN && /\banaly[sz]e\b/i.test(sql);
  if (REFUSED_STATEMENT_TYPES.has(type) || explainAnalyze) {
    const name = explainAnalyze ? 'EXPLAIN ANALYZE' : StatementType[type];
    throw new Error(`${name} statements are not allowed: a query can only read Tailpipe data`);
  }
}

/**
 * Runs each statement of `sql` in turn and returns the last one's result, as the previous driver did, with `params`
 * bound to the last. Each statement is prepared once the ones before it have run, so it can name what they made.
 */
async function runStatements(connection: DuckDBConnection, sql: string, params: any[]): Promise<DuckDBResultReader> {
  const extracted = await connection.extractStatements(sql);
  if (extracted.count === 0) {
    return connection.runAndReadAll(sql);
  }

  let reader: DuckDBResultReader | undefined;
  for (let index = 0; index < extracted.count; index++) {
    const prepared = await extracted.prepare(index);
    try {
      refuseWriting(prepared.statementType, sql);
      if (index < extracted.count - 1) {
        await prepared.run();
      } else {
        if (params.length > 0) {
          prepared.bind(params);
        }
        reader = await prepared.runAndReadAll();
      }
    } finally {
      prepared.destroySync();
    }
  }
  return reader!;
}

export class DatabaseService {
  private db: DuckDBInstance | null = null;
  private connection: DuckDBConnection | null = null;
  // A second connection for DuckDB to write MAP, UNION and ARRAY values as text, in UTC (see readRowObjects)
  private textConnection: DuckDBConnection | null = null;
  private config: DatabaseConfig;
  private isConnecting: boolean = false;
  // Queries that use prepared statements run one at a time: the driver fails two of them overlapping on one connection
  private preparedQueue: Promise<unknown> = Promise.resolve();
  // Queries running now, so close() can interrupt them and wait: closing a connection under a running query leaves the process unable to exit
  private runningQueries = new Set<Promise<void>>();

  private constructor(config: DatabaseConfig) {
    this.config = config;
  }

  get initScriptPath(): string {
    return this.config.initScriptPath;
  }

  get sourceType(): DatabaseSourceType {
    return this.config.sourceType;
  }

  /**
   * Create a new DatabaseService instance and initialize the connection
   */
  static async create(providedInitScriptPath?: string): Promise<DatabaseService> {
    const scriptInfo = await DatabaseService.resolveInitScriptPath(providedInitScriptPath);
    logger.info(`Init script path resolved to: ${scriptInfo.initScriptPath}`);
    logger.info(`Init script source type: ${scriptInfo.sourceType}`);

    const service = new DatabaseService({
      initScriptPath: scriptInfo.initScriptPath,
      sourceType: scriptInfo.sourceType
    });

    await service.initialize();
    await service.testConnection();

    return service;
  }

  /**
   * Get init script path from various sources in order of precedence:
   * 1. Provided path argument
   * 2. Environment variable TAILPIPE_MCP_INIT_SCRIPT_PATH
   * 3. Command line argument
   * 4. Tailpipe CLI
   */
  private static async resolveInitScriptPath(providedPath?: string): Promise<InitScriptInfo> {
    // Check explicit path argument
    const pathToUse = providedPath || process.env.TAILPIPE_MCP_INIT_SCRIPT_PATH || (process.argv.length > 2 ? process.argv[2] : undefined);

    if (pathToUse) {
      const source = providedPath ? 'provided argument' :
                    process.env.TAILPIPE_MCP_INIT_SCRIPT_PATH ? 'environment variable' :
                    'command line argument';

      logger.info(`Init script path provided via ${source}: ${pathToUse}`);
      const resolvedPath = resolve(pathToUse);
      logger.info(`Resolved init script path to: ${resolvedPath}`);

      if (!existsSync(resolvedPath)) {
        throw new Error(`Init script file does not exist: ${resolvedPath}`);
      }

      return {
        initScriptPath: resolvedPath,
        source,
        sourceType: 'cli-arg'
      };
    }

    // Fall back to Tailpipe CLI
    try {
      logger.info('No database path provided, attempting to use Tailpipe CLI...');
      
      // Debug Tailpipe CLI environment if needed
      logger.debug('PATH environment variable:', process.env.PATH);
      
      const cmd = buildTailpipeCommand(['connect'], { output: 'json' });
      const output = executeCommand(cmd, { env: getTailpipeEnv() });
      
      const result = JSON.parse(output);

      if (!result?.init_script_path) {
        logger.error('Tailpipe connect output JSON:', JSON.stringify(result));
        throw new Error('Tailpipe connect output missing init_script_path field');
      }

      const scriptPath = resolve(result.init_script_path);
      logger.info(`Using Tailpipe init script path: ${scriptPath}`);

      if (!existsSync(scriptPath)) {
        throw new Error(`Tailpipe init script file does not exist: ${scriptPath}`);
      }

      return {
        initScriptPath: scriptPath,
        source: 'tailpipe CLI connection',
        sourceType: 'tailpipe'
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Failed to get database path from Tailpipe CLI:', message);
      throw new Error('Failed to get database path. Please install Tailpipe CLI or provide a database path directly.');
    }
  }

  /**
   * Initialize the database connection
   */
  async initialize(): Promise<void> {
    if (this.isConnecting) {
      throw new Error('Database connection already in progress');
    }
    
    try {
      this.isConnecting = true;
      await this.connect();
    } finally {
      this.isConnecting = false;
    }
  }

  /**
   * Test the database connection with a simple query
   */
  async testConnection(): Promise<void> {
    try {
      logger.info("Testing database connection...");
      await this.executeQuery("SELECT 1 as test");
      logger.info("Database connection verified successfully");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error("Database connection test failed:", message);
      throw error;
    }
  }

  async setDatabaseConfig(newConfig: Partial<DatabaseConfig>): Promise<void> {
    this.config = {
      ...this.config,
      ...newConfig
    };
    await this.initialize();
    await this.testConnection();
  }

  private async connect(): Promise<void> {
    // Clean up any existing connections
    await this.close();
    this.preparedQueue = Promise.resolve();
      
    try {
      logger.debug(`Initializing DuckDB with init script: ${this.config.initScriptPath}`);
      // Use in-memory database and execute init script to bootstrap session
      this.db = await DuckDBInstance.create(':memory:');
      this.connection = await this.db.connect();

      // Read and execute the init script sequentially
      const script = readFileSync(this.config.initScriptPath, 'utf8');
      const statements = parseSqlStatements(script);

      for (const statement of statements) {
        await this.connection.run(statement);
      }

      this.textConnection = await this.db.connect();
      await this.textConnection.run("SET TimeZone = 'UTC'");

      // Last, once both connections are set up: the lock refuses every SET after it, the TimeZone above too
      await this.restrictSession(this.connection, statements);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to initialize DuckDB with init script: ${message}`);
      throw error;
    }
  }

  /**
   * Limits what the session's queries can reach to the data the init script attached. With external access off,
   * DuckDB refuses every file outside the allowed folders (reads and writes, COPY TO and ATTACH among them), every
   * URL and every extension install or load; it still reaches the database files already attached and its own temp
   * folder. The DuckLake data folders are allowed, so queries can read the Parquet files under them; DuckDB would let
   * a query write there too, so runStatements refuses the statements that write a file of the query's choosing. The
   * lock keeps a query from turning any of this back on. The settings are the database's, so they hold on both
   * connections.
   */
  private async restrictSession(connection: DuckDBConnection, initStatements: string[]): Promise<void> {
    const dataPaths = new Set(attachedDataPaths(initStatements));

    // A DuckLake catalog attached without a DATA_PATH reads its data from the path the catalog itself records
    const catalogs = await connection.runAndReadAll("SELECT database_name FROM duckdb_databases() WHERE type = 'ducklake'");
    for (const [catalog] of catalogs.getRows()) {
      const options = await connection.runAndReadAll(
        `SELECT value FROM ducklake_options(${sqlString(String(catalog))}) WHERE option_name = 'data_path'`
      );
      for (const [value] of options.getRows()) {
        if (typeof value === 'string' && value.length > 0) {
          dataPaths.add(resolveDataPath(value));
        }
      }
    }

    logger.debug(`Queries may reach these data folders: ${[...dataPaths].join(', ') || '(none)'}`);
    await connection.run(`SET allowed_directories = [${[...dataPaths].map(sqlString).join(', ')}]`);
    await connection.run("SET enable_external_access = false");
    await connection.run("SET lock_configuration = true");
  }

  async executeQuery(sql: string, params: any[] = []): Promise<any[]> {
    if (!this.connection) {
      await this.initialize();
    }
    
    return this.runQuery(sql, params);
  }

  private runQuery(sql: string, params: any[]): Promise<any[]> {
    const query = this.runQueryOnConnection(sql, params);
    const settled = query.then(() => undefined, () => undefined);
    this.runningQueries.add(settled);
    void settled.then(() => this.runningQueries.delete(settled));
    return query;
  }

  private async runQueryOnConnection(sql: string, params: any[]): Promise<any[]> {
    const connection = this.connection!;

    // Each statement is prepared, so its type is checked before it runs. Prepared statements fail when two overlap on
    // one connection, so queries run one at a time.
    const run = this.preparedQueue.then(() => runStatements(connection, sql, params));
    this.preparedQueue = run.catch(() => undefined);
    const reader = await run;

    // Read every row, converting each value to plain JavaScript as the previous driver returned it
    return readRowObjects(reader, this.textConnection!);
  }

  async close(): Promise<void> {
    const errors: Error[] = [];

    // Running queries are interrupted, again for each one that starts behind another, and given up to five seconds
    // to end before their connections are closed
    const deadline = Date.now() + 5000;
    while (this.runningQueries.size > 0 && Date.now() < deadline) {
      this.connection?.interrupt();
      this.textConnection?.interrupt();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all([...this.runningQueries]),
        new Promise<void>(resolve => { timer = setTimeout(resolve, 50); })
      ]);
      clearTimeout(timer);
    }

    try {
      if (this.textConnection) {
        this.textConnection.closeSync();
        this.textConnection = null;
      }
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error(String(error)));
    }

    try {
      if (this.connection) {
        logger.debug('Closing database connection');
        this.connection.closeSync();
        this.connection = null;
      }
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error(String(error)));
    }
    
    try {
      if (this.db) {
        logger.debug('Closing database');
        this.db.closeSync();
        this.db = null;
      }
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error(String(error)));
    }
    
    if (errors.length > 0) {
      logger.error('Errors occurred while closing database:', errors);
      throw new AggregateError(errors, 'Failed to close database cleanly');
    }
  }
}