import { codedError, invalidArgument } from "./coded-errors.ts";
import { fileURLToPath } from "./url.ts";
import {
  sqliteOpen,
  sqliteConfigure,
  sqlitePrepare,
  sqliteText,
  sqliteNumber,
  sqliteInteger,
  sqliteBindText,
  sqliteBindBlob,
  sqliteCopyBlob,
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
type Value = null | number | bigint | string | Uint8Array;
type Row = Record<string, Value> | Value[];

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
function exactInteger(value: bigint, bigint: boolean): number | bigint {
  if (bigint) return value;
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw codedError(
      new RangeError(
        "Value is too large to be represented as a JavaScript number: " +
          String(value),
      ),
      "ERR_OUT_OF_RANGE",
    );
  return number;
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
    const [result, prepared] = resultPair(sqlitePrepare(db, sql));
    check(db, result ?? 1);
    if (prepared === undefined || prepared === 0)
      throw codedError(
        new TypeError("The SQL query contains no statements."),
        "ERR_INVALID_ARG_VALUE",
      );
    const statement = new StatementSync(
      db,
      prepared,
      this.#options,
      statementToken,
    );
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
  readonly #db: number;
  #address: number;
  #readBigInts: boolean;
  #returnArrays: boolean;
  #allowBare: boolean;
  #allowUnknown: boolean;
  #iterating = false;
  constructor(
    db: number,
    statement: number,
    options: DatabaseOptions,
    token?: symbol,
  ) {
    if (token !== statementToken)
      throw codedError(
        new TypeError("Illegal constructor"),
        "ERR_ILLEGAL_CONSTRUCTOR",
      );
    this.#db = db;
    this.#address = statement;
    this.#readBigInts = options.readBigInts === true;
    this.#returnArrays = options.returnArrays === true;
    this.#allowBare = options.allowBareNamedParameters !== false;
    this.#allowUnknown = options.allowUnknownNamedParameters === true;
  }
  #handle(): number {
    if (this.#address === 0) throw invalidState("statement has been finalized");
    return this.#address;
  }
  disposeStatement(): void {
    if (this.#address !== 0) status("finalize", this.#address);
    this.#address = 0;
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
  #integer(stmt: number, index: number, value: bigint): number {
    if (value < -9223372036854775808n || value > 9223372036854775807n)
      throw codedError(
        new TypeError("BigInt value is too large to bind."),
        "ERR_INVALID_ARG_VALUE",
      );
    const word = BigInt.asUintN(64, value);
    return sqliteInteger(
      stmt,
      index,
      Number(word & 4294967295n),
      Number(word >> 32n),
    );
  }
  #bind(stmt: number, index: number, value: unknown): void {
    let result: number;
    if (value === null || value === undefined)
      result = status("null", stmt, index);
    else if (typeof value === "bigint")
      result = this.#integer(stmt, index, value);
    else if (typeof value === "boolean")
      result = sqliteInteger(stmt, index, value ? 1 : 0, 0);
    else if (typeof value === "number")
      result = status("double", stmt, index, value);
    else if (typeof value === "string")
      result = sqliteBindText(stmt, index, value);
    else if (ArrayBuffer.isView(value))
      result = sqliteBindBlob(
        stmt,
        index,
        new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
      );
    else if (value instanceof ArrayBuffer)
      result = sqliteBindBlob(stmt, index, new Uint8Array(value));
    else
      throw codedError(
        new TypeError("Provided value cannot be bound to SQLite parameter"),
        "ERR_INVALID_ARG_TYPE",
      );
    check(this.#db, result);
  }
  #bindings(values: unknown[]): number {
    const stmt = this.#handle();
    if (this.#iterating) throw invalidState("statement is already in use");
    status("reset", stmt);
    check(this.#db, status("clear", stmt));
    const count = status("parameters", stmt);
    const first = values[0];
    const named =
      first !== null &&
      typeof first === "object" &&
      !ArrayBuffer.isView(first) &&
      !(first instanceof ArrayBuffer);
    if (named)
      for (const key of Object.keys(first)) {
        let target = 0;
        for (let index = 1; index <= count; index++) {
          const match = text("parameter", stmt, index);
          if (match === key) {
            target = index;
            break;
          }
          if (
            this.#allowBare &&
            match !== undefined &&
            match.slice(1) === key &&
            match[0] !== "?"
          ) {
            if (target !== 0)
              throw invalidState("Ambiguous named parameter '" + key + "'");
            target = index;
          }
        }
        if (target !== 0) this.#bind(stmt, target, Reflect.get(first, key));
        else if (!this.#allowUnknown)
          throw invalidState("Unknown named parameter '" + key + "'");
      }
    let position = named ? 1 : 0;
    for (let index = 1; index <= count && position < values.length; index++) {
      const parameter = text("parameter", stmt, index);
      if (parameter === undefined || parameter.startsWith("?"))
        this.#bind(stmt, index, values[position++]);
    }
    if (position < values.length) check(0, 25);
    return stmt;
  }
  #field(stmt: number, index: number): Value {
    switch (status("columnType", stmt, index)) {
      case 1:
        return exactInteger(
          BigInt(text("text", stmt, index) ?? "0"),
          this.#readBigInts,
        );
      case 2:
        return status("columnDouble", stmt, index);
      case 3:
        return text("text", stmt, index) ?? "";
      case 4: {
        const result = new Uint8Array(status("columnBytes", stmt, index));
        sqliteCopyBlob(stmt, index, result);
        return result;
      }
    }
    return null;
  }
  #row(stmt: number): Row {
    const count = status("columns", stmt);
    if (this.#returnArrays) {
      const row: Value[] = [];
      for (let index = 0; index < count; index++)
        row.push(this.#field(stmt, index));
      return row;
    }
    const row: Record<string, Value> = Object.create(null);
    for (let index = 0; index < count; index++)
      row[text("name", stmt, index) ?? ""] = this.#field(stmt, index);
    return row;
  }
  #step(stmt: number): boolean {
    const step = status("step", stmt);
    if (step === 100) return true;
    if (step !== 101) check(this.#db, step);
    return false;
  }
  #finish(stmt: number): void {
    if (this.#address !== 0) status("reset", stmt);
  }
  all(...values: unknown[]): Row[] {
    const stmt = this.#bindings(values);
    const output: Row[] = [];
    try {
      while (this.#step(stmt)) output.push(this.#row(stmt));
      return output;
    } finally {
      this.#finish(stmt);
    }
  }
  get(...values: unknown[]): Row | undefined {
    const stmt = this.#bindings(values);
    try {
      return this.#step(stmt) ? this.#row(stmt) : undefined;
    } finally {
      this.#finish(stmt);
    }
  }
  iterate(...values: unknown[]): IterableIterator<Row> {
    const stmt = this.#bindings(values);
    const statement = this;
    statement.#iterating = true;
    let complete = false;
    const finish = (): IteratorResult<Row> => {
      if (!complete) {
        complete = true;
        statement.#iterating = false;
        statement.#finish(stmt);
      }
      return { done: true, value: undefined };
    };
    return {
      [Symbol.iterator](): IterableIterator<Row> {
        return this;
      },
      next(): IteratorResult<Row> {
        if (complete) return { done: true, value: undefined };
        try {
          statement.#handle();
          if (statement.#step(stmt))
            return { done: false, value: statement.#row(stmt) };
          return finish();
        } catch (error) {
          finish();
          throw error;
        }
      },
      return(): IteratorResult<Row> {
        return finish();
      },
    };
  }
  run(...values: unknown[]): {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  } {
    const stmt = this.#bindings(values);
    try {
      while (this.#step(stmt)) {}
    } finally {
      this.#finish(stmt);
    }
    const [result, stats] = resultPair(
      sqlitePrepare(this.#db, "SELECT changes(), last_insert_rowid()"),
    );
    check(this.#db, result ?? 1);
    const handle = stats ?? 0;
    try {
      if (!this.#step(handle))
        throw invalidState("missing SQLite change counts");
      return {
        changes: exactInteger(
          BigInt(text("text", handle, 0) ?? "0"),
          this.#readBigInts,
        ),
        lastInsertRowid: exactInteger(
          BigInt(text("text", handle, 1) ?? "0"),
          this.#readBigInts,
        ),
      };
    } finally {
      status("finalize", handle);
    }
  }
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
