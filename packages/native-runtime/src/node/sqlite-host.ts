import { TARGET_AAPCS64 } from "tint:c/dl";
import {
  sqlite3_open_v2,
  sqlite3_close_v2,
  sqlite3_extended_errcode,
  sqlite3_errmsg,
  sqlite3_errstr,
  sqlite3_get_autocommit,
  sqlite3_busy_timeout,
  sqlite3_exec,
  sqlite3_prepare_v2,
  sqlite3_finalize,
  sqlite3_reset,
  sqlite3_clear_bindings,
  sqlite3_step,
  sqlite3_bind_parameter_count,
  sqlite3_bind_parameter_name,
  sqlite3_bind_null,
  sqlite3_bind_double,
  sqlite3_bind_zeroblob,
  sqlite3_column_count,
  sqlite3_column_name,
  sqlite3_column_type,
  sqlite3_column_double,
  sqlite3_column_text,
  sqlite3_column_blob,
  sqlite3_column_bytes,
  sqlite3_column_database_name,
  sqlite3_column_table_name,
  sqlite3_column_origin_name,
  sqlite3_column_decltype,
  sqlite3_db_filename,
  sqlite3_sql,
  sqlite3_expanded_sql,
  sqlite3_free,
  has_sqlite3_column_database_name,
  has_sqlite3_column_origin_name,
  has_sqlite3_column_table_name,
} from "tint:c/sqlite3";
import {
  bytesAt,
  cStringAt,
  closeLibrary,
  findSymbol,
  foreignFunction,
  invoke,
  openLibrary,
  registerOptionalLibrary,
  resultNumber,
  setBytes,
  setNumber,
  setWords,
  type ForeignFunction,
  type ForeignType,
  type LibraryHandle,
} from "tint:ffi/unsafe";
import { bytes } from "./fs-syscalls.ts";
import {
  createUTF8Decoder,
  decodeUTF8,
  encodeUTF8,
} from "@tint/foundation/text/text-encoding";

const i32: ForeignType = { kind: "scalar", scalar: "i32" };
const i64: ForeignType = { kind: "scalar", scalar: "i64" };
const voidType: ForeignType = { kind: "void" };
const pointer: ForeignType = { kind: "pointer", pointee: voidType };
interface Backend {
  readonly integer: ForeignFunction;
  readonly text: ForeignFunction;
  readonly blob: ForeignFunction;
  readonly config: ForeignFunction;
}
let backend: Backend | undefined = undefined;

function bind(
  library: LibraryHandle,
  name: string,
  parameters: ForeignType[],
  fixed: number,
): ForeignFunction {
  return foreignFunction(findSymbol(library, name), {
    parameters,
    result: i32,
    fixedParameters: fixed,
    callClass: "leaf",
    errno: "none",
  });
}
function initialize(): Backend {
  const existing = backend;
  if (existing !== undefined) return existing;
  const candidates =
    TARGET_AAPCS64 === 0
      ? [
          "/usr/lib/libsqlite3.dylib",
          "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib",
          "/usr/local/opt/sqlite/lib/libsqlite3.dylib",
        ]
      : ["libsqlite3.so.0", "libsqlite3.so"];
  for (const name of candidates) {
    let library: LibraryHandle | undefined;
    try {
      library = openLibrary(name);
      findSymbol(library, "sqlite3_open_v2");
      const result: Backend = {
        integer: bind(library, "sqlite3_bind_int64", [pointer, i32, i64], 3),
        text: bind(
          library,
          "sqlite3_bind_text",
          [pointer, i32, pointer, i32, pointer],
          5,
        ),
        blob: bind(
          library,
          "sqlite3_bind_blob",
          [pointer, i32, pointer, i32, pointer],
          5,
        ),
        config: bind(
          library,
          "sqlite3_db_config",
          [pointer, i32, i32, pointer],
          2,
        ),
      };
      registerOptionalLibrary("tint:system-sqlite3", library);
      backend = result;
      return result;
    } catch {
      if (library !== undefined) closeLibrary(library);
    }
  }
  throw new Error("Cannot load a system SQLite library");
}
function address(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer);
  return view.getUint32(0, true) + view.getUint32(4, true) * 4294967296;
}
function stringAt(value: number): string | undefined {
  return value === 0 ? undefined : cStringAt(value);
}

export function sqliteOpen(path: string, flags: number): string {
  initialize();
  const slot = new Uint8Array(8);
  const status = sqlite3_open_v2(path, slot, flags, 0);
  return String(status) + "," + String(address(slot));
}
export function sqliteConfigure(
  db: number,
  key: number,
  value: number,
): number {
  const fn = initialize().config;
  setNumber(fn, 0, db);
  setNumber(fn, 1, key);
  setNumber(fn, 2, value);
  setNumber(fn, 3, 0);
  invoke(fn);
  return resultNumber(fn);
}
export function sqlitePrepare(db: number, sql: string): string {
  const slot = new Uint8Array(8);
  const result = sqlite3_prepare_v2(db, sql, -1, slot, 0);
  return String(result) + "," + String(address(slot));
}
export function sqliteText(
  operation: string,
  value: number,
  index: number,
  sql: string,
): string | undefined {
  switch (operation) {
    case "errmsg":
      return stringAt(sqlite3_errmsg(value));
    case "errstr":
      return stringAt(sqlite3_errstr(index));
    case "location":
      return stringAt(sqlite3_db_filename(value, sql));
    case "parameter":
      return stringAt(sqlite3_bind_parameter_name(value, index));
    case "name":
      return stringAt(sqlite3_column_name(value, index));
    case "database":
      return has_sqlite3_column_database_name()
        ? stringAt(sqlite3_column_database_name(value, index))
        : undefined;
    case "table":
      return has_sqlite3_column_table_name()
        ? stringAt(sqlite3_column_table_name(value, index))
        : undefined;
    case "origin":
      return has_sqlite3_column_origin_name()
        ? stringAt(sqlite3_column_origin_name(value, index))
        : undefined;
    case "type":
      return stringAt(sqlite3_column_decltype(value, index));
    case "source":
      return stringAt(sqlite3_sql(value));
    case "expanded": {
      const expanded: number = sqlite3_expanded_sql(value);
      if (expanded === 0) return undefined;
      try {
        return cStringAt(expanded);
      } finally {
        sqlite3_free(expanded);
      }
    }
    case "text": {
      const text = sqlite3_column_text(value, index);
      const length = sqlite3_column_bytes(value, index);
      return length === 0
        ? ""
        : decodeUTF8(createUTF8Decoder(false, true), bytesAt(text, length));
    }
  }
  return undefined;
}
export function sqliteNumber(
  operation: string,
  value: number,
  index: number,
  data: number,
  sql: string,
): number {
  switch (operation) {
    case "close":
      return sqlite3_close_v2(value);
    case "code":
      return sqlite3_extended_errcode(value);
    case "autocommit":
      return sqlite3_get_autocommit(value);
    case "timeout":
      return sqlite3_busy_timeout(value, index);
    case "exec":
      return sqlite3_exec(value, sql, 0, 0, 0);
    case "finalize":
      return sqlite3_finalize(value);
    case "reset":
      return sqlite3_reset(value);
    case "clear":
      return sqlite3_clear_bindings(value);
    case "step":
      return sqlite3_step(value);
    case "parameters":
      return sqlite3_bind_parameter_count(value);
    case "null":
      return sqlite3_bind_null(value, index);
    case "double":
      return sqlite3_bind_double(value, index, data);
    case "columns":
      return sqlite3_column_count(value);
    case "columnType":
      return sqlite3_column_type(value, index);
    case "columnDouble":
      return sqlite3_column_double(value, index);
    case "columnBytes": {
      sqlite3_column_blob(value, index);
      return sqlite3_column_bytes(value, index);
    }
  }
  return -1;
}
export function sqliteInteger(
  stmt: number,
  index: number,
  low: number,
  high: number,
): number {
  const fn = initialize().integer;
  setNumber(fn, 0, stmt);
  setNumber(fn, 1, index);
  setWords(fn, 2, low, high);
  invoke(fn);
  return resultNumber(fn);
}
function bindBytes(
  fn: ForeignFunction,
  stmt: number,
  index: number,
  data: Uint8Array,
  length: number,
): number {
  setNumber(fn, 0, stmt);
  setNumber(fn, 1, index);
  setBytes(fn, 2, data);
  setNumber(fn, 3, length);
  // SQLITE_TRANSIENT: SQLite copies the bytes before returning.
  setWords(fn, 4, 4294967295, 4294967295);
  invoke(fn);
  return resultNumber(fn);
}
export function sqliteBindText(
  stmt: number,
  index: number,
  text: string,
): number {
  const data = encodeUTF8(text + String.fromCharCode(0));
  return bindBytes(initialize().text, stmt, index, data, data.length - 1);
}
export function sqliteBindBlob(
  stmt: number,
  index: number,
  value: unknown,
): number {
  const data = bytes(value);
  return data.length === 0
    ? sqlite3_bind_zeroblob(stmt, index, 0)
    : bindBytes(initialize().blob, stmt, index, data, data.length);
}
export function sqliteCopyBlob(
  stmt: number,
  index: number,
  target: unknown,
): void {
  const data = bytes(target);
  if (data.length > 0)
    data.set(bytesAt(sqlite3_column_blob(stmt, index), data.length));
}
