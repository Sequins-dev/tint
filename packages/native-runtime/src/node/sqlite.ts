import { codedError, invalidArgument } from "./coded-errors.ts";
import { fileURLToPath } from "./url.ts";
import {
  sqliteOpen,
  sqliteConfigure,
  sqlitePrepareStatement,
  sqliteFinalizeStatement,
  sqliteStatementHandle,
  sqliteRun,
  sqliteAll,
  sqliteGet,
  sqliteBeginIterate,
  sqliteNextRow,
  sqliteEndIterate,
  sqliteText,
  sqliteNumber,
} from "./sqlite-host.ts";

export interface DatabaseOptions {
  open?: boolean;
  readOnly?: boolean;
  enableForeignKeyConstraints?: boolean;
  enableDoubleQuotedStringLiterals?: boolean;
  allowExtension?: boolean;
  timeout?: number;
  defensive?: boolean;
  readBigInts?: boolean;
  returnArrays?: boolean;
  allowBareNamedParameters?: boolean;
  allowUnknownNamedParameters?: boolean;
}

function invalidState(message: string): Error {
  return codedError(new Error(message), "ERR_INVALID_STATE");
}
function validateString(value: string, name: string): void {
  if (typeof value !== "string") throw invalidArgument(name, "a string", value);
  if (value.includes(String.fromCharCode(0)))
    throw codedError(
      new TypeError(name + " contains a null byte"),
      "ERR_INVALID_ARG_VALUE",
    );
}
function status(
  operation: string,
  value: number,
  index = 0,
  data = 0,
  sql = "",
): number {
  return sqliteNumber(operation, value, index, data, sql);
}
function text(
  operation: string,
  value: number,
  index = 0,
  sql = "",
): string | undefined {
  return sqliteText(operation, value, index, sql);
}
function check(db: number, code: number): void {
  if (code === 0) return;
  const extended = db === 0 ? code : status("code", db);
  const errcode = extended !== 0 ? extended : code;
  const errstr = text("errstr", 0, errcode) ?? "SQLite error";
  const message =
    extended === 0 || db === 0 ? errstr : (text("errmsg", db) ?? errstr);
  throw Object.assign(codedError(new Error(message), "ERR_SQLITE_ERROR"), {
    errcode,
    errstr,
  });
}
function resultPair(result: string): number[] {
  return result.split(",").map((value) => Number(value));
}

export class DatabaseSync {
  readonly #path: string;
  readonly #options: DatabaseOptions;
  #address = 0;
  readonly #statements = new Set<StatementSync>();
  constructor(path: string | URL | Uint8Array, options: DatabaseOptions = {}) {
    const filename =
      path instanceof URL
        ? fileURLToPath(path)
        : path instanceof Uint8Array
          ? new TextDecoder().decode(path)
          : path;
    validateString(filename, "path");
    if (options === null || typeof options !== "object")
      throw invalidArgument("options", "an object", options);
    for (const key of [
      "open",
      "readOnly",
      "enableForeignKeyConstraints",
      "enableDoubleQuotedStringLiterals",
      "allowExtension",
      "defensive",
      "readBigInts",
      "returnArrays",
      "allowBareNamedParameters",
      "allowUnknownNamedParameters",
    ]) {
      const value: unknown = Reflect.get(options, key);
      if (value !== undefined && typeof value !== "boolean")
        throw invalidArgument("options." + key, "a boolean", value);
    }
    const timeout = options.timeout;
    if (
      timeout !== undefined &&
      (!Number.isInteger(timeout) ||
        timeout < -2147483648 ||
        timeout > 2147483647)
    )
      throw invalidArgument("options.timeout", "an integer", timeout);
    this.#path = filename;
    this.#options = { ...options };
    if (options.open !== false) this.open();
  }
  get isOpen(): boolean {
    return this.#address !== 0;
  }
  get isTransaction(): boolean {
    return status("autocommit", this.#handle()) === 0;
  }
  #handle(): number {
    if (!this.isOpen) throw invalidState("database is not open");
    return this.#address;
  }
  open(): void {
    if (this.isOpen) throw invalidState("database is already open");
    const options = this.#options;
    const timeout = options.timeout ?? 0;
    const [result, handle] = resultPair(
      sqliteOpen(this.#path, options.readOnly === true ? 1 : 6),
    );
    const db = handle ?? 0;
    try {
      check(db, result ?? 1);
      check(db, status("timeout", db, timeout));
      check(
        db,
        status(
          "exec",
          db,
          0,
          0,
          options.enableForeignKeyConstraints === false
            ? "PRAGMA foreign_keys=OFF"
            : "PRAGMA foreign_keys=ON",
        ),
      );
      const doubleQuoted =
        options.enableDoubleQuotedStringLiterals === true ? 1 : 0;
      // sqlite3_db_config has a stable numeric ABI. Older SQLite releases
      // can reject an unsupported setting with SQLITE_ERROR.
      sqliteConfigure(db, 1013, doubleQuoted);
      sqliteConfigure(db, 1014, doubleQuoted);
      sqliteConfigure(db, 1010, options.defensive === false ? 0 : 1);
      this.#address = db;
    } catch (error) {
      if (db !== 0) status("close", db);
      throw error;
    }
  }
  close(): void {
    const db = this.#handle();
    for (const statement of this.#statements) statement.disposeStatement();
    this.#statements.clear();
    check(db, status("close", db));
    this.#address = 0;
  }
  [Symbol.dispose](): void {
    if (this.isOpen) this.close();
  }
  location(database = "main"): string | null {
    const db = this.#handle();
    validateString(database, "dbName");
    return text("location", db, 0, database) || null;
  }
  exec(sql: string): void {
    const db = this.#handle();
    validateString(sql, "sql");
    check(db, status("exec", db, 0, 0, sql));
  }
  prepare(sql: string): StatementSync {
    const db = this.#handle();
    validateString(sql, "sql");
    const state = sqlitePrepareStatement(db, sql);
    const statement = new StatementSync(state, this.#options, statementToken);
    this.#statements.add(statement);
    return statement;
  }
  enableLoadExtension(_enabled: boolean): void {
    this.#handle();
    throw invalidState("extension loading is not allowed");
  }
  loadExtension(_path: string): void {
    this.enableLoadExtension(true);
  }
}

const statementToken = Symbol("SQLite statement");
export class StatementSync {
  #state: number;
  #readBigInts: boolean;
  #returnArrays: boolean;
  #allowBare: boolean;
  #allowUnknown: boolean;
  #executionId = 0;
  #executing = false;
  constructor(state: number, options: DatabaseOptions, token?: symbol) {
    if (token !== statementToken)
      throw codedError(
        new TypeError("Illegal constructor"),
        "ERR_ILLEGAL_CONSTRUCTOR",
      );
    this.#state = state;
    this.#readBigInts = options.readBigInts === true;
    this.#returnArrays = options.returnArrays === true;
    this.#allowBare = options.allowBareNamedParameters !== false;
    this.#allowUnknown = options.allowUnknownNamedParameters === true;
  }
  #handle(): number {
    return sqliteStatementHandle(this.#state);
  }
  #beginExecution(): number {
    this.#handle();
    if (this.#executing)
      throw invalidState("statement is already being executed");
    this.#executionId += 1;
    return this.#executionId;
  }
  disposeStatement(): void {
    const state = this.#state;
    if (state === 0) return;
    this.#state = 0;
    sqliteFinalizeStatement(state);
  }
  get expandedSQL(): string {
    return text("expanded", this.#handle()) ?? "";
  }
  get sourceSQL(): string {
    return text("source", this.#handle()) ?? "";
  }
  setAllowBareNamedParameters(enabled: boolean): void {
    this.#handle();
    this.#allowBare = flag(enabled);
  }
  setAllowUnknownNamedParameters(enabled: boolean): void {
    this.#handle();
    this.#allowUnknown = flag(enabled);
  }
  setReadBigInts(enabled: boolean): void {
    this.#handle();
    this.#readBigInts = flag(enabled);
  }
  setReturnArrays(enabled: boolean): void {
    this.#handle();
    this.#returnArrays = flag(enabled);
  }
  columns(): {
    name: string;
    column: string | null;
    database: string | null;
    table: string | null;
    type: string | null;
  }[] {
    const stmt = this.#handle();
    const output: {
      name: string;
      column: string | null;
      database: string | null;
      table: string | null;
      type: string | null;
    }[] = [];
    const count = status("columns", stmt);
    for (let index = 0; index < count; index++)
      output.push({
        name: text("name", stmt, index) ?? "",
        column: text("origin", stmt, index) ?? null,
        database: text("database", stmt, index) ?? null,
        table: text("table", stmt, index) ?? null,
        type: text("type", stmt, index) ?? null,
      });
    return output;
  }
  all(...values: unknown[]): unknown[] {
    this.#beginExecution();
    this.#executing = true;
    try {
      const result = sqliteAll(
        this.#state,
        values,
        this.#returnArrays,
        this.#readBigInts,
        this.#allowBare,
        this.#allowUnknown,
      );
      if (!Array.isArray(result)) throw new Error("Invalid SQLite result");
      return result;
    } finally {
      this.#executing = false;
    }
  }
  get(...values: unknown[]): unknown {
    this.#beginExecution();
    this.#executing = true;
    try {
      return sqliteGet(
        this.#state,
        values,
        this.#returnArrays,
        this.#readBigInts,
        this.#allowBare,
        this.#allowUnknown,
      );
    } finally {
      this.#executing = false;
    }
  }
  iterate(...values: unknown[]): IterableIterator<unknown> {
    const executionId = this.#beginExecution();
    this.#executing = true;
    try {
      sqliteBeginIterate(
        this.#state,
        values,
        this.#allowBare,
        this.#allowUnknown,
      );
    } finally {
      this.#executing = false;
    }
    const statement = this;
    let complete = false;
    return {
      [Symbol.iterator](): IterableIterator<unknown> {
        return this;
      },
      next(): IteratorResult<unknown> {
        statement.#handle();
        if (statement.#executing)
          throw invalidState("statement is already being executed");
        if (complete) return iteratorResult(true, null);
        if (statement.#executionId !== executionId)
          throw invalidState("iterator was invalidated");
        statement.#executing = true;
        try {
          const row = sqliteNextRow(
            statement.#state,
            statement.#returnArrays,
            statement.#readBigInts,
          );
          if (row !== undefined) return iteratorResult(false, row);
          complete = true;
          sqliteEndIterate(statement.#state);
          return iteratorResult(true, null);
        } finally {
          statement.#executing = false;
        }
      },
      return(): IteratorResult<unknown> {
        statement.#handle();
        if (statement.#executing)
          throw invalidState("statement is already being executed");
        if (!complete) {
          complete = true;
          statement.#executing = true;
          try {
            sqliteEndIterate(statement.#state);
          } finally {
            statement.#executing = false;
          }
        }
        return iteratorResult(true, null);
      },
    };
  }
  run(...values: unknown[]): unknown {
    this.#beginExecution();
    this.#executing = true;
    try {
      return sqliteRun(
        this.#state,
        values,
        this.#readBigInts,
        this.#allowBare,
        this.#allowUnknown,
      );
    } finally {
      this.#executing = false;
    }
  }
}
function iteratorResult(
  done: boolean,
  value: unknown,
): IteratorResult<unknown> {
  const result: IteratorResult<unknown> = done
    ? { done: true, value }
    : { done: false, value };
  Object.setPrototypeOf(result, null);
  return result;
}
function flag(value: boolean): boolean {
  if (typeof value !== "boolean")
    throw invalidArgument("enabled", "a boolean", value);
  return value;
}

const actions = [
  "CREATE_INDEX",
  "CREATE_TABLE",
  "CREATE_TEMP_INDEX",
  "CREATE_TEMP_TABLE",
  "CREATE_TEMP_TRIGGER",
  "CREATE_TEMP_VIEW",
  "CREATE_TRIGGER",
  "CREATE_VIEW",
  "DELETE",
  "DROP_INDEX",
  "DROP_TABLE",
  "DROP_TEMP_INDEX",
  "DROP_TEMP_TABLE",
  "DROP_TEMP_TRIGGER",
  "DROP_TEMP_VIEW",
  "DROP_TRIGGER",
  "DROP_VIEW",
  "INSERT",
  "PRAGMA",
  "READ",
  "SELECT",
  "TRANSACTION",
  "UPDATE",
  "ATTACH",
  "DETACH",
  "ALTER_TABLE",
  "REINDEX",
  "ANALYZE",
  "CREATE_VTABLE",
  "DROP_VTABLE",
  "FUNCTION",
  "SAVEPOINT",
  "RECURSIVE",
];
const codes: Record<string, number> = {
  SQLITE_CHANGESET_OMIT: 0,
  SQLITE_CHANGESET_REPLACE: 1,
  SQLITE_CHANGESET_ABORT: 2,
  SQLITE_CHANGESET_DATA: 1,
  SQLITE_CHANGESET_NOTFOUND: 2,
  SQLITE_CHANGESET_CONFLICT: 3,
  SQLITE_CHANGESET_CONSTRAINT: 4,
  SQLITE_CHANGESET_FOREIGN_KEY: 5,
  SQLITE_OK: 0,
  SQLITE_DENY: 1,
  SQLITE_IGNORE: 2,
  SQLITE_COPY: 0,
};
for (let index = 0; index < actions.length; index++)
  codes["SQLITE_" + actions[index]] = index + 1;
export const constants = Object.freeze(codes);
export default { DatabaseSync, StatementSync, constants };
