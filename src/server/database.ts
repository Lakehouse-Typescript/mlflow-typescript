import { AsyncLocalStorage } from "node:async_hooks";
import BetterSqlite3 from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import type { Pool as MysqlPool, PoolConnection as MysqlPoolConnection, ResultSetHeader } from "mysql2/promise";
import type * as mssql from "mssql";
import { Pool, types as pgTypes } from "pg";

const require = createRequire(import.meta.url);

export type SqlValue = null | undefined | string | number | bigint | boolean | Buffer | Uint8Array;

export interface SqlRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
  rows: Record<string, unknown>[];
}

export interface SqlStatement {
  all<T = any>(...values: any[]): Promise<T[]>;
  get<T = any>(...values: any[]): Promise<T | undefined>;
  run(...values: any[]): Promise<SqlRunResult>;
}

export type SqlTransaction<T> = (() => Promise<T>) & {
  immediate(): Promise<T>;
  deferred(): Promise<T>;
};

export interface MlflowDatabase {
  readonly dialect: "sqlite" | "postgresql" | "mysql" | "mssql";
  exec(sql: string): Promise<void>;
  prepare(sql: string): SqlStatement;
  registerRegexp(): Promise<void>;
  transaction<T>(callback: () => T | Promise<T>): SqlTransaction<T>;
  dropSchema?(): Promise<void>;
  close(): Promise<void>;
}

export function createMlflowDatabase(
  backendStoreUri: string,
  onError?: (error: Error) => void,
  schema?: string,
): MlflowDatabase {
  if (backendStoreUri.startsWith("postgres://") || backendStoreUri.startsWith("postgresql://")) {
    return new PostgresDatabase(backendStoreUri, onError, schema);
  }
  if (backendStoreUri.startsWith("mysql://")) return new MysqlDatabase(backendStoreUri, onError, schema);
  if (backendStoreUri.startsWith("mssql://") || backendStoreUri.startsWith("mssql+tedious://")) {
    return new MssqlDatabase(backendStoreUri, onError, schema);
  }
  if (schema !== undefined) throw new TypeError("Database schemas are supported only by PostgreSQL, MySQL, and SQL Server backends.");
  return new SqliteDatabase(sqlitePathFromUri(backendStoreUri));
}

export function sqlitePathFromUri(value: string): string {
  if (value === ":memory:") return value;
  if (value.startsWith("sqlite:////")) return `/${decodeURIComponent(value.slice("sqlite:////".length))}`;
  if (value.startsWith("sqlite:///")) return resolve(decodeURIComponent(value.slice("sqlite:///".length)));
  if (value.startsWith("sqlite://")) throw new Error("Use sqlite:///path for a local SQLite database.");
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) throw new Error(`Unsupported backend store URI scheme '${value.split(":", 1)[0]}'.`);
  return resolve(value);
}

interface SqliteConnectionLock {
  tail: Promise<void>;
  references: number;
}

const sqliteConnectionLocks = new Map<string, SqliteConnectionLock>();

class SqliteDatabase implements MlflowDatabase {
  readonly dialect = "sqlite" as const;
  private readonly database: BetterSqlite3.Database;
  private readonly transactionContext = new AsyncLocalStorage<boolean>();
  private readonly lock: SqliteConnectionLock;
  private readonly lockPath: string | undefined;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.database = new BetterSqlite3(path);
    this.lockPath = path === ":memory:" ? undefined : resolve(path);
    this.lock = (this.lockPath === undefined ? undefined : sqliteConnectionLocks.get(this.lockPath))
      ?? { tail: Promise.resolve(), references: 0 };
    this.lock.references++;
    if (this.lockPath !== undefined) sqliteConnectionLocks.set(this.lockPath, this.lock);
    this.database.pragma("foreign_keys = ON");
    this.database.pragma("case_sensitive_like = ON");
    this.database.pragma("journal_mode = WAL");
    this.database.pragma("busy_timeout = 5000");
  }

  exec(sql: string): Promise<void> {
    return this.access(() => {
      this.database.exec(sql);
    });
  }

  prepare(sql: string): SqlStatement {
    const statement = this.database.prepare(sql);
    return {
      all: async <T = any>(...values: any[]) => this.access(() => statement.all(...values) as unknown as T[]),
      get: async <T = any>(...values: any[]) => this.access(() => statement.get(...values) as unknown as T | undefined),
      run: (...values) => this.access(() => {
        const result = statement.run(...values);
        return { changes: result.changes, lastInsertRowid: result.lastInsertRowid, rows: [] };
      }),
    };
  }

  async registerRegexp(): Promise<void> {
    await this.access(() => {
      this.database.function("regexp", (pattern: string, value: string | null) => {
        if (value === null) return 0;
        return new RegExp(pattern).test(value) ? 1 : 0;
      });
    });
  }

  transaction<T>(callback: () => T | Promise<T>): SqlTransaction<T> {
    const execute = async (): Promise<T> => {
      if (this.transactionContext.getStore() === true) return await callback();
      return this.withLock(async () => {
        this.database.exec("BEGIN IMMEDIATE");
        try {
          const value = await this.transactionContext.run(true, callback);
          this.database.exec("COMMIT");
          return value;
        } catch (error) {
          this.database.exec("ROLLBACK");
          throw error;
        }
      });
    };
    const transaction = execute as SqlTransaction<T>;
    transaction.immediate = execute;
    transaction.deferred = execute;
    return transaction;
  }

  close(): Promise<void> {
    return this.withLock(() => {
      this.database.close();
      this.lock.references--;
      if (this.lockPath !== undefined && this.lock.references === 0) sqliteConnectionLocks.delete(this.lockPath);
    });
  }

  private access<T>(action: () => T): Promise<T> {
    if (this.transactionContext.getStore() === true) return Promise.resolve(action());
    return this.withLock(action);
  }

  private async withLock<T>(action: () => T | Promise<T>): Promise<T> {
    const previous = this.lock.tail;
    let release = (): void => undefined;
    this.lock.tail = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    await previous;
    try {
      return await action();
    } finally {
      release();
    }
  }
}

class PostgresDatabase implements MlflowDatabase {
  readonly dialect = "postgresql" as const;
  private readonly pool: Pool;
  private readonly schema: string | undefined;
  private readonly schemaReady: Promise<void>;
  private readonly transactionContext = new AsyncLocalStorage<import("pg").PoolClient>();
  private onError: ((error: Error) => void) | undefined;

  constructor(connectionString: string, onError?: (error: Error) => void, schema?: string) {
    this.onError = onError;
    if (schema !== undefined && !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) {
      throw new TypeError("PostgreSQL schema names must be lowercase identifiers containing letters, numbers, and underscores.");
    }
    this.schema = schema;
    this.schemaReady = schema === undefined ? Promise.resolve() : (async () => {
      const setupPool = new Pool({ connectionString });
      try {
        await setupPool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      } finally {
        await setupPool.end();
      }
    })();
    this.pool = new Pool({
      connectionString,
      ...(schema === undefined ? {} : { options: `-c search_path=${schema}` }),
    });
    this.pool.on("error", (error: Error) => this.onError?.(error));
  }

  async exec(sql: string): Promise<void> {
    await this.query(toPostgresSql(sql));
  }

  prepare(sql: string): SqlStatement {
    const queryText = toPostgresSql(sql);
    return {
      all: async <T = any>(...values: any[]) => (await this.query(queryText, values)).rows as unknown as T[],
      get: async <T = any>(...values: any[]) => (await this.query(queryText, values)).rows[0] as unknown as T | undefined,
      run: async (...values) => {
        const idColumn = insertIdColumn(queryText);
        const statement = idColumn === undefined || /\bRETURNING\b/i.test(queryText)
          ? queryText
          : `${queryText} RETURNING ${idColumn} AS __mlflow_insert_id`;
        const result = await this.query(statement, values);
        const returnedId = result.rows[0]?.__mlflow_insert_id ?? 0;
        return {
          changes: result.rowCount ?? 0,
          lastInsertRowid: typeof returnedId === "number" || typeof returnedId === "bigint" ? returnedId : 0,
          rows: result.rows as Record<string, unknown>[],
        };
      },
    };
  }

  async registerRegexp(): Promise<void> {
  }

  transaction<T>(callback: () => T | Promise<T>): SqlTransaction<T> {
    const execute = async (): Promise<T> => {
      await this.schemaReady;
      const activeClient = this.transactionContext.getStore();
      if (activeClient !== undefined) return await callback();
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        const value = await this.transactionContext.run(client, callback);
        await client.query("COMMIT");
        return value;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    };
    const transaction = execute as SqlTransaction<T>;
    transaction.immediate = execute;
    transaction.deferred = execute;
    return transaction;
  }

  async dropSchema(): Promise<void> {
    if (this.schema === undefined) return;
    await this.schemaReady;
    await this.pool.query(`DROP SCHEMA IF EXISTS "${this.schema}" CASCADE`);
  }

  async close(): Promise<void> {
    await this.schemaReady.catch(() => undefined);
    await this.pool.end();
  }

  private async query(sql: string, values?: SqlValue[]): Promise<import("pg").QueryResult> {
    await this.schemaReady;
    const activeClient = this.transactionContext.getStore();
    if (activeClient !== undefined) return activeClient.query(sql, values);
    return this.pool.query(sql, values);
  }
}

class MysqlDatabase implements MlflowDatabase {
  readonly dialect = "mysql" as const;
  private readonly pool: MysqlPool;
  private readonly schema: string | undefined;
  private readonly schemaReady: Promise<void>;
  private readonly transactionContext = new AsyncLocalStorage<MysqlPoolConnection>();
  private onError: ((error: Error) => void) | undefined;

  constructor(connectionString: string, onError?: (error: Error) => void, schema?: string) {
    this.onError = onError;
    if (schema !== undefined && !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) {
      throw new TypeError("MySQL database names must be lowercase identifiers containing letters, numbers, and underscores.");
    }
    this.schema = schema;
    this.schemaReady = schema === undefined ? Promise.resolve() : this.ensureSchema(connectionString, schema);
    this.pool = createMysqlPool(databaseUriWithSchema(connectionString, schema));
  }

  async exec(sql: string): Promise<void> {
    await this.schemaReady;
    const statements = splitSqlStatements(sql);
    const indexedColumnLengths = indexedTextColumnLengths(statements);
    for (const statement of statements) {
      if (/^\s*CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+experiments_active_name_uq\b/i.test(statement)) {
        await this.createActiveExperimentNameIndex();
        continue;
      }
      const query = toMysqlSql(statement, indexedColumnLengths);
      if (query.length === 0) continue;
      try {
        await this.query(query);
      } catch (error) {
        if (isDuplicateIndexError(error) && /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(query)) continue;
        throw error;
      }
    }
  }

  prepare(sql: string): SqlStatement {
    const queryText = toMysqlSql(sql);
    return {
      all: async <T = any>(...values: any[]) => {
        const [rows] = await this.query(queryText, normalizeMysqlValues(values));
        return rows as T[];
      },
      get: async <T = any>(...values: any[]) => {
        const [rows] = await this.query(queryText, normalizeMysqlValues(values));
        return Array.isArray(rows) ? rows[0] as T | undefined : undefined;
      },
      run: async (...values) => {
        const [result] = await this.query(queryText, normalizeMysqlValues(values));
        const header = result as ResultSetHeader;
        return {
          changes: header.affectedRows ?? 0,
          lastInsertRowid: header.insertId ?? 0,
          rows: [],
        };
      },
    };
  }

  async registerRegexp(): Promise<void> {
  }

  transaction<T>(callback: () => T | Promise<T>): SqlTransaction<T> {
    const execute = async (): Promise<T> => {
      await this.schemaReady;
      if (this.transactionContext.getStore() !== undefined) return await callback();
      const connection = await this.pool.getConnection();
      try {
        await connection.beginTransaction();
        const value = await this.transactionContext.run(connection, callback);
        await connection.commit();
        return value;
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    };
    const transaction = execute as SqlTransaction<T>;
    transaction.immediate = execute;
    transaction.deferred = execute;
    return transaction;
  }

  async dropSchema(): Promise<void> {
    if (this.schema === undefined) return;
    await this.schemaReady;
    await this.query(`DROP DATABASE IF EXISTS ${quoteMysqlIdentifier(this.schema)}`);
  }

  async close(): Promise<void> {
    await this.schemaReady.catch(() => undefined);
    await this.pool.end();
  }

  private async ensureSchema(connectionString: string, schema: string): Promise<void> {
    const uri = new URL(connectionString);
    uri.pathname = "/";
    const setupPool = createMysqlPool(uri.toString());
    try {
      await setupPool.query(`CREATE DATABASE IF NOT EXISTS ${quoteMysqlIdentifier(schema)} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`);
    } finally {
      await setupPool.end();
    }
  }

  private async createActiveExperimentNameIndex(): Promise<void> {
    try {
      await this.query("ALTER TABLE experiments ADD COLUMN active_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin GENERATED ALWAYS AS (CASE WHEN lifecycle_stage = 'active' THEN name ELSE NULL END) STORED");
    } catch (error) {
      if (!isDuplicateColumnError(error)) throw error;
    }
    try {
      await this.query("CREATE UNIQUE INDEX experiments_active_name_uq ON experiments(active_name)");
    } catch (error) {
      if (!isDuplicateIndexError(error)) throw error;
    }
  }

  private async query(sql: string, values?: unknown[]): Promise<[unknown, unknown]> {
    await this.schemaReady;
    const connection = this.transactionContext.getStore();
    try {
      if (connection !== undefined) return await connection.query(sql, values as any[]);
      return await this.pool.query(sql, values as any[]);
    } catch (error) {
      if (error instanceof Error) {
        try {
          this.onError?.(error);
        } catch {
        }
      }
      throw error;
    }
  }
}

class MssqlDatabase implements MlflowDatabase {
  readonly dialect = "mssql" as const;
  private readonly driver: typeof mssql = require("mssql");
  private readonly pool: mssql.ConnectionPool;
  private readonly schema: string | undefined;
  private readonly schemaReady: Promise<void>;
  private readonly transactionContext = new AsyncLocalStorage<mssql.Transaction>();
  private readonly tableNames = new Set<string>();
  private readonly identityColumns = new Map<string, string>();
  private readonly uniqueKeys = new Map<string, string[][]>();
  private readonly indexedTextLengths = new Map<string, number>();
  private readonly onError: ((error: Error) => void) | undefined;

  constructor(connectionString: string, onError?: (error: Error) => void, schema?: string) {
    this.onError = onError;
    if (schema !== undefined && !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) {
      throw new TypeError("SQL Server schema names must be lowercase identifiers containing letters, numbers, and underscores.");
    }
    this.schema = schema;
    this.pool = new this.driver.ConnectionPool(parseMssqlConnectionUri(connectionString));
    this.pool.on("error", (error: Error) => this.reportError(error));
    this.schemaReady = this.pool.connect().then(async () => {
      if (schema === undefined) return;
      const quotedSchema = quoteMssqlIdentifier(schema);
      try {
        await this.pool.request().query(
          `IF SCHEMA_ID(N'${schema}') IS NULL EXEC(N'CREATE SCHEMA ${quotedSchema}')`,
        );
      } catch (error) {
        if (mssqlErrorNumber(error) !== 2714) throw error;
      }
    }).catch((error: unknown) => {
      if (error instanceof Error) this.reportError(error);
      throw error;
    });
  }

  async exec(sql: string): Promise<void> {
    await this.schemaReady;
    const statements = splitSqlStatements(sql);
    rememberMssqlSchema(statements, this.tableNames, this.identityColumns, this.uniqueKeys);
    for (const [column, length] of indexedTextColumnLengths(statements, 400, 400)) {
      this.indexedTextLengths.set(column, Math.min(this.indexedTextLengths.get(column) ?? length, length));
    }
    for (const statement of statements) {
      const query = toMssqlSql(statement, {
        schema: this.schema,
        tableNames: this.tableNames,
        identityColumns: this.identityColumns,
        uniqueKeys: this.uniqueKeys,
        indexedTextLengths: this.indexedTextLengths,
      });
      if (query.length === 0) continue;
      try {
        await this.query(query);
      } catch (error) {
        if (/^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/i.test(statement) && isDuplicateTableError(error)) continue;
        if (/^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\b/i.test(statement) && isDuplicateIndexError(error)) continue;
        throw error;
      }
    }
  }

  prepare(source: string): SqlStatement {
    const queryText = toMssqlSql(source, {
      schema: this.schema,
      tableNames: this.tableNames,
      identityColumns: this.identityColumns,
      uniqueKeys: this.uniqueKeys,
      indexedTextLengths: this.indexedTextLengths,
    });
    return {
      all: async <T = any>(...values: any[]) => ((await this.query<T>(queryText, values)).recordset ?? []) as T[],
      get: async <T = any>(...values: any[]) => (await this.query<T>(queryText, values)).recordset?.[0] as T | undefined,
      run: async (...values) => {
        const result = await this.query<Record<string, unknown>>(queryText, values);
        const rows = result.recordset ?? [];
        const identity = rows[0]?.__mlflow_insert_id;
        const numericIdentity = typeof identity === "number" || typeof identity === "bigint"
          ? identity
          : typeof identity === "string" && /^-?\d+$/.test(identity) ? BigInt(identity) : 0;
        return {
          changes: result.rowsAffected.reduce((total, count) => total + count, 0),
          lastInsertRowid: numericIdentity,
          rows: rows as Record<string, unknown>[],
        };
      },
    };
  }

  async registerRegexp(): Promise<void> {}

  transaction<T>(callback: () => T | Promise<T>): SqlTransaction<T> {
    const execute = async (): Promise<T> => {
      await this.schemaReady;
      if (this.transactionContext.getStore() !== undefined) return await callback();
      const transaction = new this.driver.Transaction(this.pool);
      await transaction.begin();
      try {
        const value = await this.transactionContext.run(transaction, callback);
        await transaction.commit();
        return value;
      } catch (error) {
        await transaction.rollback();
        throw error;
      }
    };
    const transaction = execute as SqlTransaction<T>;
    transaction.immediate = execute;
    transaction.deferred = execute;
    return transaction;
  }

  async dropSchema(): Promise<void> {
    if (this.schema === undefined) return;
    await this.schemaReady;
    const schemaLiteral = this.schema.replaceAll("'", "''");
    await this.pool.request().query(`
      DECLARE @drops NVARCHAR(MAX) = N'';
      SELECT @drops = @drops + N'ALTER TABLE ' + QUOTENAME(s.name) + N'.' + QUOTENAME(t.name)
        + N' DROP CONSTRAINT ' + QUOTENAME(f.name) + N';'
      FROM sys.foreign_keys f
      JOIN sys.tables t ON t.object_id = f.parent_object_id
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      WHERE s.name = N'${schemaLiteral}';
      IF LEN(@drops) > 0 EXEC sp_executesql @drops;
      SET @drops = N'';
      SELECT @drops = @drops + N'DROP TABLE ' + QUOTENAME(s.name) + N'.' + QUOTENAME(t.name) + N';'
      FROM sys.tables t
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      WHERE s.name = N'${schemaLiteral}';
      IF LEN(@drops) > 0 EXEC sp_executesql @drops;
      IF SCHEMA_ID(N'${schemaLiteral}') IS NOT NULL EXEC(N'DROP SCHEMA ${quoteMssqlIdentifier(this.schema)}');
    `);
  }

  async close(): Promise<void> {
    await this.schemaReady.catch(() => undefined);
    await this.pool.close();
  }

  private async query<T = any>(sql: string, values: unknown[] = []): Promise<mssql.IResult<T>> {
    await this.schemaReady;
    const transaction = this.transactionContext.getStore();
    const request = transaction === undefined ? this.pool.request() : transaction.request();
    values.forEach((value, index) => {
      const name = `mlflow_p${index + 1}`;
      const normalized = normalizeMssqlValue(value);
      if (typeof normalized === "number") {
        if (Number.isInteger(normalized) && !Number.isSafeInteger(normalized)) {
          throw new RangeError("SQL Server integer parameters must be within the JavaScript safe integer range.");
        }
        request.input(name, Number.isInteger(normalized) ? this.driver.BigInt : this.driver.Float,
          Number.isInteger(normalized) ? normalized.toString() : normalized);
      } else if (typeof normalized === "bigint") {
        request.input(name, this.driver.BigInt, normalized.toString());
      } else {
        request.input(name, normalized);
      }
    });
    try {
      const result = await request.query<T>(sql);
      normalizeMssqlBigIntRows(result.recordset);
      return result;
    } catch (error) {
      if (error instanceof Error) this.reportError(error);
      throw error;
    }
  }

  private reportError(error: Error): void {
    try {
      this.onError?.(error);
    } catch {
    }
  }
}

interface MssqlSqlContext {
  schema: string | undefined;
  tableNames: Set<string>;
  identityColumns: Map<string, string>;
  uniqueKeys: Map<string, string[][]>;
  indexedTextLengths: Map<string, number>;
}

function parseMssqlConnectionUri(connectionString: string): mssql.config {
  const normalized = connectionString.replace(/^mssql\+tedious:/i, "mssql:");
  const uri = new URL(normalized);
  const database = decodeURIComponent(uri.pathname.replace(/^\/+/, ""));
  if (uri.protocol !== "mssql:" || uri.hostname.length === 0 || database.length === 0) {
    throw new TypeError("SQL Server backend URIs must include a server and database, for example mssql://user:password@host/database.");
  }
  const queryBoolean = (name: string, fallback: boolean): boolean => {
    const value = uri.searchParams.get(name);
    if (value === null) return fallback;
    if (value === "true" || value === "1") return true;
    if (value === "false" || value === "0") return false;
    throw new TypeError(`SQL Server URI option '${name}' must be true or false.`);
  };
  const connectionTimeout = uri.searchParams.get("connectionTimeout");
  const requestTimeout = uri.searchParams.get("requestTimeout");
  const maxPoolSize = uri.searchParams.get("maxPoolSize");
  const port = uri.port === "" ? 1433 : Number(uri.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new TypeError("SQL Server URI port must be an integer from 1 to 65535.");
  const parsePositiveInteger = (value: string | null, name: string): number | undefined => {
    if (value === null) return undefined;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1) throw new TypeError(`SQL Server URI option '${name}' must be a positive integer.`);
    return parsed;
  };
  const user = uri.username === "" ? uri.searchParams.get("user") ?? undefined : decodeURIComponent(uri.username);
  const password = uri.password === "" ? uri.searchParams.get("password") ?? undefined : decodeURIComponent(uri.password);
  const instanceName = uri.searchParams.get("instanceName");
  return {
    server: decodeURIComponent(uri.hostname.replace(/^\[|\]$/g, "")),
    port,
    database,
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...(parsePositiveInteger(connectionTimeout, "connectionTimeout") === undefined
      ? {}
      : { connectionTimeout: parsePositiveInteger(connectionTimeout, "connectionTimeout") }),
    ...(parsePositiveInteger(requestTimeout, "requestTimeout") === undefined
      ? {}
      : { requestTimeout: parsePositiveInteger(requestTimeout, "requestTimeout") }),
    options: {
      encrypt: queryBoolean("encrypt", true),
      trustServerCertificate: queryBoolean("trustServerCertificate", false),
      enableArithAbort: true,
      ...(instanceName === null ? {} : { instanceName }),
    },
    pool: {
      min: 0,
      max: parsePositiveInteger(maxPoolSize, "maxPoolSize") ?? 10,
      idleTimeoutMillis: 30_000,
    },
  };
}

function normalizeMssqlValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Uint8Array && !Buffer.isBuffer(value)) return Buffer.from(value);
  return value;
}

function normalizeMssqlBigIntRows(rows: mssql.IRecordSet<any> | undefined): void {
  if (rows === undefined) return;
  const mssql: typeof import("mssql") = require("mssql");
  const bigIntColumns = Object.entries(rows.columns)
    .filter(([, metadata]) => metadata.type === mssql.BigInt)
    .map(([column]) => column);
  for (const row of rows) {
    for (const column of bigIntColumns) {
      const value: unknown = row[column];
      if (typeof value !== "string" || !/^-?\d+$/.test(value)) continue;
      const number = Number(value);
      if (Number.isSafeInteger(number)) row[column] = number;
    }
  }
}

function quoteMssqlIdentifier(value: string): string {
  return `[${value.replaceAll("]", "]]")}]`;
}

function rememberMssqlSchema(
  statements: string[],
  tableNames: Set<string>,
  identityColumns: Map<string, string>,
  uniqueKeys: Map<string, string[][]>,
): void {
  for (const statement of statements) {
    const createTable = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\[([^\]]+)\]\.)?\[?([A-Za-z_][\w]*)\]?\s*\(/i.exec(statement);
    if (createTable?.[2] === undefined) continue;
    const table = createTable[2].toLowerCase();
    tableNames.add(table);
    const open = statement.indexOf("(", createTable.index);
    const close = matchingParenthesis(statement, open);
    if (close < 0) continue;
    const definitions = splitSqlList(statement.slice(open + 1, close));
    const keys = uniqueKeys.get(table) ?? [];
    for (const definition of definitions) {
      const identity = /^\s*([A-Za-z_][\w]*)\s+[^,]*\b(?:AUTOINCREMENT|IDENTITY)\b/i.exec(definition)?.[1];
      if (identity !== undefined) identityColumns.set(table, identity.toLowerCase());
      const tableKey = /\b(?:PRIMARY\s+KEY|UNIQUE(?:\s+KEY)?)\s*(?:\([^)]*\))?\s*\(([^)]*)\)/i.exec(definition)?.[1];
      const inlineKey = /^\s*([A-Za-z_][\w]*)\s+[^,]*\b(PRIMARY\s+KEY|UNIQUE)\b/i.exec(definition)?.[1];
      const columns = tableKey === undefined
        ? inlineKey === undefined ? undefined : [inlineKey.toLowerCase()]
        : splitSqlList(tableKey).map((column) => column.replace(/[\[\]`]/g, "").trim().toLowerCase());
      if (columns !== undefined && !keys.some((existing) => existing.join("\0") === columns.join("\0"))) keys.push(columns);
    }
    uniqueKeys.set(table, keys);
  }
  for (const statement of statements) {
    const index = /^\s*CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\[?[^\]]+\]?\s+)?(?:\[([^\]]+)\]\.)?\[?([A-Za-z_][\w]*)\]?\s+ON\s+(?:\[([^\]]+)\]\.)?\[?([A-Za-z_][\w]*)\]?\s*\(([^)]*)\)/i.exec(statement);
    const table = index?.[5]?.toLowerCase();
    if (table === undefined || index?.[6] === undefined) continue;
    tableNames.add(table);
    const columns = splitSqlList(index[6]).map((column) => column.replace(/[\[\]`]/g, "").trim().toLowerCase());
    const keys = uniqueKeys.get(table) ?? [];
    if (!keys.some((existing) => existing.join("\0") === columns.join("\0"))) keys.push(columns);
    uniqueKeys.set(table, keys);
  }
}

function toMssqlSql(source: string, context: MssqlSqlContext): string {
  const returning = /\s+RETURNING\s+([A-Za-z_][\w]*(?:\s*,\s*[A-Za-z_][\w]*)*)\s*;?\s*$/i.exec(source);
  const returningColumns = returning?.[1]?.split(",").map((column) => column.trim()) ?? [];
  let sql = returning === null ? source : source.slice(0, returning.index);
  const createTable = /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+/i.test(sql);
  if (createTable) sql = convertMssqlCreateTable(sql, context.indexedTextLengths);
  const createIndex = /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\b/i.test(sql);
  if (createIndex) sql = convertMssqlCreateIndex(sql, context.schema);
  sql = convertMssqlConflict(sql, context.uniqueKeys);
  sql = sql
    .replace(/json_type\(([^,]+),\s*'\$\.issue'\)\s*=\s*'object'/gi, "LEFT(LTRIM(JSON_QUERY($1, '$.issue')), 1) = '{'")
    .replace(/\bCOLLATE\s+NOCASE\b/gi, "COLLATE Latin1_General_100_CI_AS")
    .replace(/\bcurrent_schema\(\)/gi, context.schema === undefined ? "SCHEMA_NAME()" : `N'${context.schema.replaceAll("'", "''")}'`)
    .replace(/\s+NULLS\s+LAST\b/gi, "");
  sql = replaceQuestionMarks(sql, "mssql");
  sql = convertMssqlForUpdate(sql);
  sql = convertMssqlLimit(sql);
  sql = qualifyMssqlTables(sql, context.schema, context.tableNames);
  sql = quoteMssqlReservedIdentifiers(sql);
  const identity = insertIdentityColumn(sql, context.identityColumns);
  const explicitIdentity = identity !== undefined && insertIncludesColumn(sql, identity);
  const outputColumns = new Set<string>(returningColumns.map((column) => column.toLowerCase()));
  if (identity !== undefined && !explicitIdentity) outputColumns.add(`${identity}:__mlflow_insert_id`);
  if (outputColumns.size > 0) {
    const output = [...outputColumns].map((entry) => {
      const [column, alias] = entry.split(":");
      const quoted = `INSERTED.${quoteMssqlIdentifier(column!)}`;
      return alias === undefined ? `${quoted} AS ${quoteMssqlIdentifier(column!)}` : `${quoted} AS ${quoteMssqlIdentifier(alias)}`;
    }).join(", ");
    sql = addMssqlOutput(sql, output);
  }
  if (explicitIdentity && identity !== undefined) {
    const table = insertTableName(sql);
    if (table !== undefined) {
      const qualified = context.schema === undefined
        ? quoteMssqlIdentifier(table)
        : `${quoteMssqlIdentifier(context.schema)}.${quoteMssqlIdentifier(table)}`;
      const statement = sql.trim().replace(/;\s*$/, "");
      sql = `SET IDENTITY_INSERT ${qualified} ON; BEGIN TRY ${statement}; END TRY BEGIN CATCH SET IDENTITY_INSERT ${qualified} OFF; THROW; END CATCH; SET IDENTITY_INSERT ${qualified} OFF`;
    }
  }
  if (createTable) {
    const table = insertTableName(sql) ?? createTableNameFromSql(sql);
    if (table !== undefined) {
      const objectName = context.schema === undefined ? table : `${context.schema}.${table}`;
      sql = `IF OBJECT_ID(N'${objectName.replaceAll("'", "''")}', N'U') IS NULL BEGIN ${sql} END`;
    }
  }
  return sql;
}

function convertMssqlCreateTable(source: string, indexedTextLengths: Map<string, number>): string {
  const match = /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([A-Za-z_][\w]*)\s*\(/i.exec(source);
  if (match?.[1] === undefined || match.index === undefined) return source;
  const open = source.indexOf("(", match.index);
  const close = matchingParenthesis(source, open);
  if (close < 0) return source;
  const table = match[1];
  const definitions = splitSqlList(source.slice(open + 1, close)).map((definition) => {
    const column = /^\s*([A-Za-z_][\w]*)\s+TEXT\b/i.exec(definition)?.[1];
    let converted = definition
      .replace(/\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, "BIGINT IDENTITY(1,1) PRIMARY KEY")
      .replace(/\bAUTOINCREMENT\b/gi, "IDENTITY(1,1)")
      .replace(/\bINTEGER\b/gi, "BIGINT")
      .replace(/\bREAL\b/gi, "FLOAT")
      .replace(/\bBLOB\b/gi, "VARBINARY(MAX)");
    if (column === undefined) return converted;
    const length = indexedTextLengths.get(`${table.toLowerCase()}.${column.toLowerCase()}`);
    return converted.replace(/\bTEXT\b/i, length === undefined ? "NVARCHAR(MAX)" : `NVARCHAR(${length})`);
  });
  const body = source.slice(0, open + 1) + definitions.join(",") + source.slice(close);
  return body.replace(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([A-Za-z_][\w]*)/i, "CREATE TABLE $1");
}

function convertMssqlCreateIndex(source: string, schema: string | undefined): string {
  const match = /^\s*CREATE\s+(UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+([A-Za-z_][\w]*)\s+ON\s+([A-Za-z_][\w]*)([\s\S]*)$/i.exec(source);
  if (match?.[2] === undefined || match[3] === undefined || match[4] === undefined) return source;
  const unique = match[1] === undefined ? "" : "UNIQUE ";
  const indexName = match[2];
  const table = match[3];
  const target = schema === undefined ? quoteMssqlIdentifier(table) : `${quoteMssqlIdentifier(schema)}.${quoteMssqlIdentifier(table)}`;
  const indexLiteral = indexName.replaceAll("'", "''");
  const objectId = schema === undefined
    ? `SCHEMA_NAME() + N'.${table.replaceAll("'", "''")}'`
    : `N'${`${schema}.${table}`.replaceAll("'", "''")}'`;
  const indexColumns = match[4].trim().replace(/\s+COLLATE\s+NOCASE\b/gi, "");
  return `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'${indexLiteral}' AND object_id = OBJECT_ID(${objectId})) BEGIN CREATE ${unique}INDEX ${quoteMssqlIdentifier(indexName)} ON ${target} ${indexColumns} END`;
}

function convertMssqlConflict(source: string, uniqueKeys: Map<string, string[][]>): string {
  const insert = /^\s*INSERT(\s+OR\s+IGNORE)?\s+INTO\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)\s*VALUES\s*\(([^)]*)\)\s*(?:ON\s+CONFLICT(?:\s*\(([^)]*)\))?\s+DO\s+(UPDATE\s+SET\s+([\s\S]*?)|NOTHING))\s*;?\s*$/i.exec(source);
  const ignore = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)\s*VALUES\s*\(([^)]*)\)\s*;?\s*$/i.exec(source);
  if (insert !== null && insert[1] === undefined && !/\bON\s+CONFLICT\b/i.test(source)) return source;
  const matched = insert ?? ignore;
  if (matched === null) return source;
  const table = (insert === null ? ignore![1] : insert[2])!;
  const columnsRaw = insert === null ? ignore![2]! : insert[3]!;
  const valuesRaw = insert === null ? ignore![3]! : insert[4]!;
  const columns = splitSqlList(columnsRaw).map((column) => column.trim());
  const values = splitSqlList(valuesRaw);
  if (columns.length !== values.length) return source;
  const conflictColumnsRaw = insert?.[5];
  const insertColumnNames = new Set(columns.map((column) => column.replace(/[\[\]`]/g, "").trim().toLowerCase()));
  const conflictColumnSets = conflictColumnsRaw === undefined
    ? (uniqueKeys.get(table.toLowerCase()) ?? []).filter((key) => key.length > 0 && key.every((column) => insertColumnNames.has(column)))
    : [splitSqlList(conflictColumnsRaw).map((column) => column.replace(/[\[\]`]/g, "").trim().toLowerCase())];
  if (conflictColumnSets.length === 0) {
    return source
      .replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i, "INSERT INTO")
      .replace(/\s+ON\s+CONFLICT(?:\s*\([^)]*\))?\s+DO\s+NOTHING\s*;?\s*$/i, "");
  }
  const conditions = conflictColumnSets.map((conflictColumns) => `(${conflictColumns.map((column) =>
    `(target.${quoteMssqlIdentifier(column)} = source.${quoteMssqlIdentifier(column)} OR (target.${quoteMssqlIdentifier(column)} IS NULL AND source.${quoteMssqlIdentifier(column)} IS NULL))`,
  ).join(" AND ")})`).join(" OR ");
  const updateAssignments = insert?.[7]?.trim();
  const update = updateAssignments === undefined ? "" : ` WHEN MATCHED THEN UPDATE SET ${splitSqlList(updateAssignments).map((assignment) => {
    const normalized = assignment.trim().replace(/\bexcluded\.([A-Za-z_][\w]*)/gi, (_, column: string) => `source.${quoteMssqlIdentifier(column)}`);
    return normalized.replace(/^([A-Za-z_][\w]*)\s*=/, (_, column: string) => `target.${quoteMssqlIdentifier(column)} =`);
  }).join(", ")}`;
  const insertColumns = columns.map((column) => quoteMssqlIdentifier(column.replace(/[\[\]`]/g, "").trim()));
  const insertValues = columns.map((column) => `source.${quoteMssqlIdentifier(column.replace(/[\[\]`]/g, "").trim())}`);
  return `MERGE ${quoteMssqlIdentifier(table)} WITH (HOLDLOCK) AS target USING (VALUES (${values.join(", ")})) AS source (${insertColumns.join(", ")}) ON ${conditions}${update} WHEN NOT MATCHED THEN INSERT (${insertColumns.join(", ")}) VALUES (${insertValues.join(", ")});`;
}

function convertMssqlLimit(source: string): string {
  const pattern = /\bLIMIT\s+(@mlflow_p\d+|\d+)(?:\s+OFFSET\s+(@mlflow_p\d+|\d+))?/gi;
  return source.replace(pattern, (_match, limit: string, offset: string | undefined, index: number) => {
    const selectIndex = source.toUpperCase().lastIndexOf("SELECT", index);
    const hasOrder = selectIndex >= 0 && /\bORDER\s+BY\b/i.test(source.slice(selectIndex, index));
    if (offset !== undefined) return `${hasOrder ? "" : "ORDER BY (SELECT NULL) " }OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`;
    if (hasOrder) return `OFFSET 0 ROWS FETCH NEXT ${limit} ROWS ONLY`;
    return `ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT ${limit} ROWS ONLY`;
  });
}

function convertMssqlForUpdate(source: string): string {
  const lock = /\s+FOR\s+UPDATE(?:\s+OF\s+([A-Za-z_][\w]*))?\s*;?\s*$/i.exec(source);
  if (lock?.index === undefined) return source;
  const hadSemicolon = /;\s*$/.test(source);
  let sql = source.slice(0, lock.index).trimEnd();
  const alias = lock[1];
  if (alias !== undefined) {
    const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const target = new RegExp(`(\\b(?:FROM|JOIN)\\s+(?:\\[[^\\]]+\\]|[A-Za-z_][\\w]*)(?:\\.(?:\\[[^\\]]+\\]|[A-Za-z_][\\w]*))?\\s+(?:AS\\s+)?\\[?${escapedAlias}\\]?\\b)`, "i");
    sql = sql.replace(target, "$1 WITH (UPDLOCK, ROWLOCK)");
  } else {
    const target = /(\bFROM\s+(?:\[[^\]]+\]|[A-Za-z_][\w]*)(?:\.(?:\[[^\]]+\]|[A-Za-z_][\w]*))?)/i;
    sql = sql.replace(target, "$1 WITH (UPDLOCK, ROWLOCK)");
  }
  return hadSemicolon ? `${sql};` : sql;
}

function qualifyMssqlTables(source: string, schema: string | undefined, tableNames: Set<string>): string {
  if (schema === undefined) return source;
  let sql = source;
  const qualifiedSchema = quoteMssqlIdentifier(schema);
  for (const table of [...tableNames].sort((left, right) => right.length - left.length)) {
    const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const expression = new RegExp(`(\\b(?:FROM|JOIN|INTO|UPDATE|REFERENCES|TABLE|MERGE)\\s+)(?:(?:\\[[^\\]]+\\]|[A-Za-z_][\\w]*)\\.)?\\[?${escaped}\\]?\\b`, "gi");
    sql = sql.replace(expression, `$1${qualifiedSchema}.${quoteMssqlIdentifier(table)}`);
    const indexExpression = new RegExp(`(\\bON\\s+)(?:\\[[^\\]]+\\]\\.)?\\[?${escaped}\\]?\\s*(?=\\()`, "gi");
    sql = sql.replace(indexExpression, `$1${qualifiedSchema}.${quoteMssqlIdentifier(table)} `);
  }
  return sql;
}

function quoteMssqlReservedIdentifiers(source: string): string {
  let result = "";
  let quote: "single" | "double" | "backtick" | "bracket" | undefined;
  let previousWord: string | undefined;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    const next = source[index + 1];
    if (quote !== undefined) {
      result += character;
      if ((quote === "single" && character === "'" && next === "'")
        || (quote === "double" && character === '"' && next === '"')
        || (quote === "backtick" && character === "`" && next === "`")
        || (quote === "bracket" && character === "]" && next === "]")) {
        result += next;
        index += 1;
      } else if ((quote === "single" && character === "'")
        || (quote === "double" && character === '"')
        || (quote === "backtick" && character === "`")
        || (quote === "bracket" && character === "]")) {
        quote = undefined;
      }
      continue;
    }
    if ((character === "-" && next === "-") || character === "#") {
      const end = source.indexOf("\n", index);
      if (end === -1) return result + source.slice(index);
      result += source.slice(index, end + 1);
      index = end;
      continue;
    }
    if (character === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      if (end === -1) return result + source.slice(index);
      result += source.slice(index, end + 2);
      index = end + 1;
      continue;
    }
    if (character === "'" || character === '"' || character === "`" || character === "[") {
      quote = character === "'" ? "single" : character === '"' ? "double" : character === "`" ? "backtick" : "bracket";
      result += character;
      continue;
    }
    if (/[A-Za-z_]/.test(character)) {
      let end = index + 1;
      while (/[A-Za-z0-9_$]/.test(source[end] ?? "")) end += 1;
      const word = source.slice(index, end);
      if (word.toLowerCase() === "key" && !["PRIMARY", "FOREIGN", "UNIQUE", "DUPLICATE"].includes(previousWord ?? "")) {
        result += "`key`";
      } else {
        result += word;
      }
      previousWord = word.toUpperCase();
      index = end - 1;
      continue;
    }
    result += character;
    if (character === ";") previousWord = undefined;
  }
  return result.replace(/`([^`]+)`/g, "[$1]");
}

function insertIdentityColumn(sql: string, identityColumns: Map<string, string>): string | undefined {
  const table = insertTableName(sql);
  return table === undefined ? undefined : identityColumns.get(table.toLowerCase());
}

function insertTableName(sql: string): string | undefined {
  return /^\s*(?:INSERT\s+INTO|MERGE)\s+(?:\[[^\]]+\]\.)?\[?([A-Za-z_][\w]*)\]?/i.exec(sql)?.[1];
}

function insertIncludesColumn(sql: string, column: string): boolean {
  const columns = /^\s*INSERT\s+INTO\s+(?:\[[^\]]+\]\.)?\[?[A-Za-z_][\w]*\]?\s*\(([^)]*)\)/i.exec(sql)?.[1]
    ?? /^\s*MERGE\s+(?:\[[^\]]+\]\.)?\[?[A-Za-z_][\w]*\]?\s+WITH\s*\([^)]*\)[\s\S]*?WHEN\s+NOT\s+MATCHED\s+THEN\s+INSERT\s*\(([^)]*)\)/i.exec(sql)?.[1];
  return columns !== undefined && splitSqlList(columns).some((entry) => entry.replace(/[\[\]`]/g, "").trim().toLowerCase() === column.toLowerCase());
}

function addMssqlOutput(sql: string, output: string): string {
  if (/^\s*MERGE\b/i.test(sql)) {
    const semicolon = sql.lastIndexOf(";");
    return semicolon < 0 ? `${sql} OUTPUT ${output}` : `${sql.slice(0, semicolon)} OUTPUT ${output}${sql.slice(semicolon)}`;
  }
  return sql.replace(/\b(VALUES|SELECT)\b/i, `OUTPUT ${output} $1`);
}

function createTableNameFromSql(sql: string): string | undefined {
  return /\bCREATE\s+TABLE\s+(?:\[[^\]]+\]\.\s*)?\[?([A-Za-z_][\w]*)\]?/i.exec(sql)?.[1];
}

function toPostgresSql(source: string): string {
  const ignoreConflicts = /\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(source);
  let sql = source
    .replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, "INSERT INTO")
    .replace(/\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, "BIGSERIAL PRIMARY KEY")
    .replace(/\bINTEGER\b/gi, "BIGINT")
    .replace(/\bREAL\b/gi, "DOUBLE PRECISION")
    .replace(/\bBLOB\b/gi, "BYTEA")
    .replace(/\bjson_type\(([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)?),\s*'\$\.issue'\)/gi, "jsonb_typeof($1::jsonb -> 'issue')")
    .replace(/([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)?)\s+COLLATE\s+NOCASE/gi, "LOWER($1)")
    .replace(/LOWER\(([^()]+)\)\s*(=|!=|<>|LIKE)\s*(\?)/gi, "LOWER($1) $2 LOWER($3)")
    .replace(/([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)?)\s+REGEXP\s+(\?)/gi, "($2 ~ $1)");
  if (ignoreConflicts && !/\bON\s+CONFLICT\b/i.test(sql)) {
    sql = sql.trim().replace(/;$/, "");
    sql += " ON CONFLICT DO NOTHING";
  }
  return replaceQuestionMarks(sql);
}

function toMysqlSql(source: string, indexedColumnLengths = new Map<string, number>()): string {
  const ignoresConflicts = /\bON\s+CONFLICT(?:\s*\([^)]*\))?\s+DO\s+NOTHING\b/i.test(source);
  let sql = /^\s*CREATE\s+TABLE\b/i.test(source)
    ? convertMysqlCreateTable(source, indexedColumnLengths)
    : source;
  if (/^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(sql)) {
    sql = sql.replace(/\s+COLLATE\s+NOCASE\b/gi, "");
    sql = sql.replace(/\bON\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)/i, (match, table: string, columns: string) => {
      if (!mysqlLongTextIndexTables.has(table.toLowerCase())) return match;
      const length = indexedColumnLengths.get(`${table.toLowerCase()}.value`) ?? 191;
      return `ON ${table}(${columns.replace(/\bvalue\b/gi, `value(${length})`)})`;
    });
  }
  if (ignoresConflicts && /^\s*INSERT\s+INTO\b/i.test(sql)) {
    sql = sql.replace(/\bINSERT\s+INTO\b/i, "INSERT IGNORE INTO");
  }
  sql = sql
    .replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, "INSERT IGNORE INTO")
    .replace(/\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, "BIGINT PRIMARY KEY AUTO_INCREMENT")
    .replace(/\bAUTOINCREMENT\b/gi, "AUTO_INCREMENT")
    .replace(/\bINTEGER\b/gi, "BIGINT")
    .replace(/\bREAL\b/gi, "DOUBLE")
    .replace(/\bBLOB\b/gi, "LONGBLOB")
    .replace(/\bCREATE\s+(UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\b/gi, "CREATE $1INDEX")
    .replace(/\bON\s+CONFLICT\s*\([^)]*\)\s*DO\s+UPDATE\s+SET\b/gi, "ON DUPLICATE KEY UPDATE")
    .replace(/\bON\s+CONFLICT(?:\s*\([^)]*\))?\s+DO\s+NOTHING\b/gi, "")
    .replace(/\bexcluded\.([A-Za-z_][\w]*)/gi, "VALUES($1)")
    .replace(/\bjson_type\(([^,]+),\s*'\$\.issue'\)/gi, "JSON_TYPE(JSON_EXTRACT($1, '$.issue'))")
    .replace(/\bcurrent_schema\(\)/gi, "DATABASE()")
    .replace(/\bCOLLATE\s+NOCASE\b/gi, "COLLATE utf8mb4_unicode_ci")
    .replace(/((?:[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)?|`[^`]+`))\s+LIKE\s+(\?)/gi, "$1 LIKE BINARY $2")
    .replace(/\s+WHERE\s+idempotency_key\s+IS\s+NOT\s+NULL\s*;?$/i, "");
  return quoteMysqlReservedIdentifiers(sql);
}

const mysqlLongTextIndexTables = new Set([
  "trace_tags",
  "trace_metadata",
  "logged_model_tags",
  "evaluation_dataset_tags",
]);

function convertMysqlCreateTable(source: string, indexedColumnLengths: Map<string, number>): string {
  const match = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)\s*\(/i.exec(source);
  if (match?.[1] === undefined || match.index === undefined) return source;
  const openParenthesis = source.indexOf("(", match.index);
  const closeParenthesis = matchingParenthesis(source, openParenthesis);
  if (closeParenthesis === -1) return source;
  const tableName = match[1].toLowerCase();
  const body = source.slice(openParenthesis + 1, closeParenthesis);
  const definitions = splitSqlList(body).map((definition) => {
    const columnMatch = /^\s*([A-Za-z_][\w]*)\s+TEXT\b/i.exec(definition);
    if (columnMatch?.[1] === undefined) return definition;
    const columnName = columnMatch[1].toLowerCase();
    const columnLength = columnName === "value" && mysqlLongTextIndexTables.has(tableName)
      ? undefined
      : indexedColumnLengths.get(`${tableName}.${columnName}`);
    const mysqlType = columnLength === undefined
      ? "LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin"
      : `VARCHAR(${columnLength}) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`;
    let converted = definition.replace(/\bTEXT\b/i, mysqlType);
    if (columnLength === undefined) {
      converted = converted.replace(/\bDEFAULT\s+('(?:''|[^'])*')/gi, "DEFAULT ($1)");
    }
    return converted;
  });
  return source.slice(0, openParenthesis + 1) + definitions.join(",") + source.slice(closeParenthesis);
}

function indexedTextColumnLengths(
  statements: string[],
  indexCharacterBudget = 700,
  maxColumnLength = 255,
): Map<string, number> {
  const textColumns = new Map<string, Set<string>>();
  const indexes: Array<{ table: string; columns: string[] }> = [];
  const foreignKeys: Array<{ table: string; columns: string[]; referencedTable: string; referencedColumns: string[] }> = [];
  for (const statement of statements) {
    const createTable = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)\s*\(/i.exec(statement);
    if (createTable?.[1] !== undefined) {
      const openParenthesis = statement.indexOf("(", createTable.index);
      const closeParenthesis = matchingParenthesis(statement, openParenthesis);
      if (closeParenthesis === -1) continue;
      const table = createTable[1].toLowerCase();
      const definitions = splitSqlList(statement.slice(openParenthesis + 1, closeParenthesis));
      const columns = new Set<string>();
      for (const definition of definitions) {
        const column = /^\s*([A-Za-z_][\w]*)\s+TEXT\b/i.exec(definition)?.[1]?.toLowerCase();
        if (column !== undefined) columns.add(column);
      }
      textColumns.set(table, columns);
      for (const definition of definitions) {
        const constraints = [
          /\bPRIMARY\s+KEY\s*\(([^)]*)\)/gi,
          /\bUNIQUE(?:\s+KEY)?(?:\s+[A-Za-z_][\w]*)?\s*\(([^)]*)\)/gi,
          /\bFOREIGN\s+KEY\s*\(([^)]*)\)/gi,
        ];
        for (const constraint of constraints) {
          for (const constraintMatch of definition.matchAll(constraint)) {
            indexes.push({ table, columns: parseMysqlColumnList(constraintMatch[1] ?? "") });
          }
        }
        const inline = /^\s*([A-Za-z_][\w]*)\s+TEXT\b/i.exec(definition);
        if (inline !== null && /\b(?:PRIMARY\s+KEY|UNIQUE)\b/i.test(definition)) {
          indexes.push({ table, columns: [inline[1]!.toLowerCase()] });
        }
        const inlineReference = /\bREFERENCES\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)/i.exec(definition);
        if (inline !== null && inlineReference?.[1] !== undefined) {
          foreignKeys.push({
            table,
            columns: [inline[1]!.toLowerCase()],
            referencedTable: inlineReference[1].toLowerCase(),
            referencedColumns: parseMysqlColumnList(inlineReference[2] ?? ""),
          });
        }
        const constraintReference = /\bFOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)/gi;
        for (const constraintMatch of definition.matchAll(constraintReference)) {
          foreignKeys.push({
            table,
            columns: parseMysqlColumnList(constraintMatch[1] ?? ""),
            referencedTable: (constraintMatch[2] ?? "").toLowerCase(),
            referencedColumns: parseMysqlColumnList(constraintMatch[3] ?? ""),
          });
        }
      }
    }
    const indexMatch = /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[A-Za-z_][\w]*\s+ON\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)/i.exec(statement);
    if (indexMatch?.[1] !== undefined) {
      indexes.push({ table: indexMatch[1].toLowerCase(), columns: parseMysqlColumnList(indexMatch[2] ?? "") });
    }
  }

  const lengths = new Map<string, number>();
  for (const index of indexes) {
    const tableTextColumns = textColumns.get(index.table);
    if (tableTextColumns === undefined) continue;
    const indexedTextColumns = index.columns.filter((column) => tableTextColumns.has(column));
    if (indexedTextColumns.length === 0) continue;
    const length = Math.max(1, Math.min(maxColumnLength, Math.floor(indexCharacterBudget / indexedTextColumns.length)));
    for (const column of indexedTextColumns) {
      const key = `${index.table}.${column}`;
        lengths.set(key, Math.min(lengths.get(key) ?? maxColumnLength, length));
    }
  }
  let changed: boolean;
  do {
    changed = false;
    for (const foreignKey of foreignKeys) {
      const localTextColumns = textColumns.get(foreignKey.table);
      const referencedTextColumns = textColumns.get(foreignKey.referencedTable);
      if (localTextColumns === undefined) continue;
      for (let index = 0; index < Math.min(foreignKey.columns.length, foreignKey.referencedColumns.length); index += 1) {
        const localColumn = foreignKey.columns[index]!;
        const referencedColumn = foreignKey.referencedColumns[index]!;
        if (!localTextColumns.has(localColumn)) continue;
        const localKey = `${foreignKey.table}.${localColumn}`;
        const referencedKey = `${foreignKey.referencedTable}.${referencedColumn}`;
        const localLength = lengths.get(localKey) ?? maxColumnLength;
        const referencedLength = lengths.get(referencedKey) ?? maxColumnLength;
        const length = Math.min(localLength, referencedLength);
        if (lengths.get(localKey) !== length) {
          lengths.set(localKey, length);
          changed = true;
        }
        if (referencedTextColumns?.has(referencedColumn) && lengths.get(referencedKey) !== length) {
          lengths.set(referencedKey, length);
          changed = true;
        }
      }
    }
  } while (changed);
  return lengths;
}

function quoteMysqlReservedIdentifiers(source: string): string {
  let result = "";
  let quote: "single" | "double" | "backtick" | undefined;
  let previousWord: string | undefined;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    const next = source[index + 1];
    if (quote !== undefined) {
      result += character;
      if (character === "\\" && quote !== "backtick" && next !== undefined) {
        result += next;
        index += 1;
      } else if ((quote === "single" && character === "'" && next === "'")
        || (quote === "double" && character === '"' && next === '"')
        || (quote === "backtick" && character === "`" && next === "`")) {
        result += next;
        index += 1;
      } else if ((quote === "single" && character === "'")
        || (quote === "double" && character === '"')
        || (quote === "backtick" && character === "`")) {
        quote = undefined;
      }
      continue;
    }
    if ((character === "-" && next === "-") || character === "#") {
      const end = source.indexOf("\n", index);
      if (end === -1) return result + source.slice(index);
      result += source.slice(index, end + 1);
      index = end;
      continue;
    }
    if (character === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      if (end === -1) return result + source.slice(index);
      result += source.slice(index, end + 2);
      index = end + 1;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character === "'" ? "single" : character === '"' ? "double" : "backtick";
      result += character;
      continue;
    }
    if (/[A-Za-z_]/.test(character)) {
      let end = index + 1;
      while (/[A-Za-z0-9_$]/.test(source[end] ?? "")) end += 1;
      const word = source.slice(index, end);
      if (word.toLowerCase() === "key" && !["PRIMARY", "FOREIGN", "UNIQUE", "DUPLICATE"].includes(previousWord ?? "")) {
        result += "`key`";
      } else {
        result += word;
      }
      previousWord = word.toUpperCase();
      index = end - 1;
      continue;
    }
    result += character;
    if (character === ";") previousWord = undefined;
  }
  return result;
}

function createMysqlPool(connectionUri: string): MysqlPool {
  const uri = new URL(connectionUri);
  uri.searchParams.set("supportBigNumbers", "true");
  uri.searchParams.set("bigNumberStrings", "false");
  const { createPool }: typeof import("mysql2/promise") = require("mysql2/promise");
  return createPool(uri.toString());
}

function parseMysqlColumnList(value: string): string[] {
  return value.split(",").map((part) => /^\s*`?([A-Za-z_][\w]*)`?/i.exec(part)?.[1]?.toLowerCase()).filter((column): column is string => column !== undefined);
}

function splitSqlStatements(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quote: "single" | "double" | "backtick" | undefined;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    const next = source[index + 1];
    if (quote !== undefined) {
      if ((quote === "single" && character === "'" && next === "'")
        || (quote === "double" && character === '"' && next === '"')
        || (quote === "backtick" && character === "`" && next === "`")) {
        index += 1;
      } else if ((quote === "single" && character === "'")
        || (quote === "double" && character === '"')
        || (quote === "backtick" && character === "`")) {
        quote = undefined;
      }
    } else if (character === "'") quote = "single";
    else if (character === '"') quote = "double";
    else if (character === "`") quote = "backtick";
    else if (character === ";") {
      const statement = source.slice(start, index).trim();
      if (statement.length > 0) result.push(statement);
      start = index + 1;
    }
  }
  const last = source.slice(start).trim();
  if (last.length > 0) result.push(last);
  return result;
}

function splitSqlList(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: "single" | "double" | "backtick" | undefined;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    const next = source[index + 1];
    if (quote !== undefined) {
      if ((quote === "single" && character === "'" && next === "'")
        || (quote === "double" && character === '"' && next === '"')
        || (quote === "backtick" && character === "`" && next === "`")) {
        index += 1;
      } else if ((quote === "single" && character === "'")
        || (quote === "double" && character === '"')
        || (quote === "backtick" && character === "`")) {
        quote = undefined;
      }
    } else if (character === "'") quote = "single";
    else if (character === '"') quote = "double";
    else if (character === "`") quote = "backtick";
    else if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === "," && depth === 0) {
      result.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }
  result.push(source.slice(start).trim());
  return result.filter((value) => value.length > 0);
}

function matchingParenthesis(source: string, open: number): number {
  if (open < 0) return -1;
  let depth = 0;
  let quote: "single" | "double" | "backtick" | undefined;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index]!;
    const next = source[index + 1];
    if (quote !== undefined) {
      if ((quote === "single" && character === "'" && next === "'")
        || (quote === "double" && character === '"' && next === '"')
        || (quote === "backtick" && character === "`" && next === "`")) {
        index += 1;
      } else if ((quote === "single" && character === "'")
        || (quote === "double" && character === '"')
        || (quote === "backtick" && character === "`")) {
        quote = undefined;
      }
    } else if (character === "'") quote = "single";
    else if (character === '"') quote = "double";
    else if (character === "`") quote = "backtick";
    else if (character === "(") depth += 1;
    else if (character === ")" && --depth === 0) return index;
  }
  return -1;
}

function databaseUriWithSchema(connectionString: string, schema?: string): string {
  if (schema === undefined) return connectionString;
  const uri = new URL(connectionString);
  uri.pathname = `/${schema}`;
  return uri.toString();
}

function quoteMysqlIdentifier(value: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(value)) throw new TypeError("MySQL identifiers must contain lowercase letters, numbers, and underscores.");
  return `\`${value}\``;
}

function normalizeMysqlValues(values: unknown[]): unknown[] {
  return values.map((value) => value === undefined ? null : value);
}

function isDuplicateIndexError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const value = error as { code?: unknown; errno?: unknown };
  return value.code === "ER_DUP_KEYNAME" || value.errno === 1061 || mssqlErrorNumber(error) === 1913;
}

function isDuplicateColumnError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const value = error as { code?: unknown; errno?: unknown };
  return value.code === "ER_DUP_FIELDNAME" || value.code === "42701"
    || value.errno === 1060 || mssqlErrorNumber(error) === 2705;
}

function isDuplicateTableError(error: unknown): boolean {
  return mssqlErrorNumber(error) === 2714;
}

function mssqlErrorNumber(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("number" in error)) return undefined;
  const value = (error as { number?: unknown }).number;
  return typeof value === "number" ? value : undefined;
}

function insertIdColumn(sql: string): "experiment_id" | "version_id" | undefined {
  const match = /^\s*INSERT\s+INTO\s+(experiments|model_versions)\b/i.exec(sql);
  if (match?.[1]?.toLowerCase() === "experiments") return "experiment_id";
  if (match?.[1]?.toLowerCase() === "model_versions") return "version_id";
  return undefined;
}

function replaceQuestionMarks(sql: string, dialect: "postgresql" | "mssql" = "postgresql"): string {
  let result = "";
  let parameter = 0;
  let quote: "single" | "double" | undefined;
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index]!;
    const next = sql[index + 1];
    if (quote !== undefined) {
      result += character;
      if ((quote === "single" && character === "'" && next === "'") || (quote === "double" && character === '"' && next === '"')) {
        result += next;
        index += 1;
      } else if ((quote === "single" && character === "'") || (quote === "double" && character === '"')) {
        quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character === "'" ? "single" : "double";
      result += character;
      continue;
    }
    if (character === "-" && next === "-") {
      const end = sql.indexOf("\n", index);
      if (end === -1) return result + sql.slice(index);
      result += sql.slice(index, end + 1);
      index = end;
      continue;
    }
    if (character === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2);
      if (end === -1) return result + sql.slice(index);
      result += sql.slice(index, end + 2);
      index = end + 1;
      continue;
    }
    if (character === "?") {
      parameter += 1;
      result += dialect === "mssql" ? `@mlflow_p${parameter}` : `$${parameter}`;
    } else {
      result += character;
    }
  }
  return result;
}

pgTypes.setTypeParser(20, (value) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new RangeError("PostgreSQL BIGINT value exceeds JavaScript's safe integer range.");
  return parsed;
});
