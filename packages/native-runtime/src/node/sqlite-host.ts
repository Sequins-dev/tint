import { TARGET_AAPCS64 } from "tint:c/dl";
import { external } from "tint:ffi";
import {
  TintSqliteCallbacks_authorizer,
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
  resultHigh,
  resultLow,
  resultNumber,
  setBytes,
  setNumber,
  setWords,
  type ForeignFunction,
  type ForeignType,
  type LibraryHandle,
} from "tint:ffi/unsafe";
import { integerFromDigits } from "@tint/foundation/numeric/big-integer";
import {
  asciiEndOfBytes,
  asciiEndOfText,
  copyLatin1,
  latin1Text,
} from "@tint/foundation/text/latin1";
import {
  createUTF8Decoder,
  decodeUTF8,
  encodeUTF8,
} from "@tint/foundation/text/text-encoding";
import { writeUTF8Bytes } from "@tint/foundation/text/utf8";
import { memcpy } from "tint:c/memory";
import { byteStorageData } from "@tint/js-runtime/bytes";
import {
  adoptArrayBuffer,
  callObjectValue,
  createArrayFromList,
  createBigIntValue,
  createCodedRuntimeError,
  createDataProperty,
  createLiteralObject2,
  createObject,
  createObjectLiteralSite,
  createRuntimeError,
  createTypedArrayView,
  exoticSlots,
  getOwnProperty,
  getProperty,
  installProgramTypedArrayIntrinsics,
  lengthOfArrayLike,
  ownKeys,
  packedAnyElement,
  programRealmCore,
  projectArrayBufferViewRange,
  stringValueOrThrow,
  typedArrayElementWidth,
  viewBigIntValue,
  viewObjectValue,
  type OrdinaryObject,
  type OrdinaryPropertyShape,
  type ProgramRealmCore,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";

type RealmObject = OrdinaryObject<ScriptPropertyKey, unknown>;
type RowShape = OrdinaryPropertyShape<ScriptPropertyKey, unknown>;

const i32: ForeignType = { kind: "scalar", scalar: "i32" };
const u32: ForeignType = { kind: "scalar", scalar: "u32" };
const i64: ForeignType = { kind: "scalar", scalar: "i64" };
const u64: ForeignType = { kind: "scalar", scalar: "u64" };
const voidType: ForeignType = { kind: "void" };
const pointer: ForeignType = { kind: "pointer", pointee: voidType };

interface Backend {
  readonly integer: ForeignFunction;
  readonly text: ForeignFunction;
  readonly blob: ForeignFunction;
  readonly config: ForeignFunction;
  readonly columnInt64: ForeignFunction;
  readonly changes64: ForeignFunction | undefined;
  readonly changes32: ForeignFunction;
  readonly lastInsertRowid: ForeignFunction;
  readonly stmtStatus: ForeignFunction;
  readonly setAuthorizer: ForeignFunction;
  readonly serialize: ForeignFunction | undefined;
  readonly deserialize: ForeignFunction | undefined;
  readonly malloc64: ForeignFunction | undefined;
}

interface SqliteStatement {
  readonly db: number;
  address: number;
  readonly paramCount: number;
  readonly allPositional: boolean;
  readonly positionalIndices: readonly number[];
  readonly exactParams: Map<string, number> | undefined;
  readonly bareParams: Map<string, number> | undefined;
  iterColumnNames: string[] | undefined;
  dirtyBindings: boolean;
}

const statements: (SqliteStatement | undefined)[] = [undefined];
const freeStatementIds: number[] = [];

function lookupStatement(core: ProgramRealmCore, id: number): SqliteStatement {
  const state = statements[id];
  if (state === undefined || state.address === 0)
    codedRealmError(
      core,
      "error",
      "statement has been finalized",
      "ERR_INVALID_STATE",
    );
  return state;
}

let backend: Backend | undefined = undefined;
let pointerSlot: Uint8Array | undefined = undefined;
const bindTextScratch = new Uint8Array(4096);
const readTextScratch = new Uint8Array(4096);
const emptyBindBytes = new Uint8Array(1);
const utf8Decoder = createUTF8Decoder(false, true);
const runResultSite = createObjectLiteralSite(["changes", "lastInsertRowid"]);

function bind(
  library: LibraryHandle,
  name: string,
  parameters: ForeignType[],
  fixed: number,
  result: ForeignType,
): ForeignFunction {
  return foreignFunction(findSymbol(library, name), {
    parameters,
    result,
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
      const handle = openLibrary(name);
      library = handle;
      findSymbol(handle, "sqlite3_open_v2");
      let changes64: ForeignFunction | undefined = undefined;
      try {
        changes64 = bind(handle, "sqlite3_changes64", [pointer], 1, i64);
      } catch {
        changes64 = undefined;
      }
      let serialize: ForeignFunction | undefined = undefined;
      let deserialize: ForeignFunction | undefined = undefined;
      let malloc64: ForeignFunction | undefined = undefined;
      try {
        serialize = bind(
          handle,
          "sqlite3_serialize",
          [pointer, pointer, pointer, u32],
          4,
          pointer,
        );
        deserialize = bind(
          handle,
          "sqlite3_deserialize",
          [pointer, pointer, pointer, i64, i64, u32],
          6,
          i32,
        );
        malloc64 = bind(handle, "sqlite3_malloc64", [u64], 1, pointer);
      } catch {
        serialize = undefined;
        deserialize = undefined;
        malloc64 = undefined;
      }
      const result: Backend = {
        integer: bind(
          handle,
          "sqlite3_bind_int64",
          [pointer, i32, i64],
          3,
          i32,
        ),
        text: bind(
          handle,
          "sqlite3_bind_text",
          [pointer, i32, pointer, i32, pointer],
          5,
          i32,
        ),
        blob: bind(
          handle,
          "sqlite3_bind_blob",
          [pointer, i32, pointer, i32, pointer],
          5,
          i32,
        ),
        config: bind(
          handle,
          "sqlite3_db_config",
          [pointer, i32, i32, pointer],
          2,
          i32,
        ),
        columnInt64: bind(
          handle,
          "sqlite3_column_int64",
          [pointer, i32],
          2,
          i64,
        ),
        changes64,
        changes32: bind(handle, "sqlite3_changes", [pointer], 1, i32),
        lastInsertRowid: bind(
          handle,
          "sqlite3_last_insert_rowid",
          [pointer],
          1,
          i64,
        ),
        stmtStatus: bind(
          handle,
          "sqlite3_stmt_status",
          [pointer, i32, i32],
          3,
          i32,
        ),
        setAuthorizer: bind(
          handle,
          "sqlite3_set_authorizer",
          [pointer, pointer, pointer],
          3,
          i32,
        ),
        serialize,
        deserialize,
        malloc64,
      };
      registerOptionalLibrary("tint:system-sqlite3", handle);
      backend = result;
      return result;
    } catch {
      if (library !== undefined) closeLibrary(library);
    }
  }
  throw new Error("Cannot load a system SQLite library");
}

function getPointerSlot(): Uint8Array {
  let slot = pointerSlot;
  if (slot === undefined) {
    slot = external(8);
    pointerSlot = slot;
  }
  for (let i = 0; i < 8; i++) slot[i] = 0;
  return slot;
}

function readSlotAddress(slot: Uint8Array): number {
  const low =
    (slot[0] ?? 0) +
    (slot[1] ?? 0) * 256 +
    (slot[2] ?? 0) * 65536 +
    (slot[3] ?? 0) * 16777216;
  const high =
    (slot[4] ?? 0) +
    (slot[5] ?? 0) * 256 +
    (slot[6] ?? 0) * 65536 +
    (slot[7] ?? 0) * 16777216;
  return low + high * 4294967296;
}

function stringAt(value: number): string | undefined {
  return value === 0 ? undefined : cStringAt(value);
}

function codedRealmError(
  core: ProgramRealmCore,
  kind: string,
  message: string,
  code: string,
): never {
  throw createCodedRuntimeError(
    core.realm,
    core.hooks,
    kind,
    message,
    code,
    undefined,
    false,
  );
}

function checkSqlite(core: ProgramRealmCore, db: number, code: number): void {
  if (code === 0) return;
  const extended = db === 0 ? code : sqlite3_extended_errcode(db);
  const errcode = extended !== 0 ? extended : code;
  const errstr = stringAt(sqlite3_errstr(errcode)) ?? "SQLite error";
  const message =
    extended === 0 || db === 0
      ? errstr
      : (stringAt(sqlite3_errmsg(db)) ?? errstr);
  const error = createCodedRuntimeError(
    core.realm,
    core.hooks,
    "error",
    message,
    "ERR_SQLITE_ERROR",
    undefined,
    false,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    error,
    "errcode",
    errcode,
    core.hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    error,
    "errstr",
    errstr,
    core.hooks,
  );
  throw error;
}

function readInt64Value(
  core: ProgramRealmCore,
  low: number,
  high: number,
  readBigInts: boolean,
): unknown {
  if (!readBigInts) {
    const hi = high >= 2147483648 ? high - 4294967296 : high;
    if ((hi >= -2097151 && hi <= 2097151) || (hi === -2097152 && low !== 0))
      return hi * 4294967296 + low;
  }
  const negative = high >= 2147483648;
  const magLow = negative ? (4294967296 - low) % 4294967296 : low;
  const magHigh = negative ? 4294967295 - high + (low === 0 ? 1 : 0) : high;
  const bigint = createBigIntValue(
    integerFromDigits(negative, [
      magLow % 67108864,
      Math.floor(magLow / 67108864) + (magHigh % 1048576) * 64,
      Math.floor(magHigh / 1048576),
    ]),
  );
  if (readBigInts) return bigint;
  const text = stringValueOrThrow(bigint, core.hooks, core.realm);
  return codedRealmError(
    core,
    "range",
    "Value is too large to be represented as a JavaScript number: " + text,
    "ERR_OUT_OF_RANGE",
  );
}

function readColumnInt64(
  core: ProgramRealmCore,
  ffi: Backend,
  stmt: number,
  index: number,
  readBigInts: boolean,
): unknown {
  const fn = ffi.columnInt64;
  setNumber(fn, 0, stmt);
  setNumber(fn, 1, index);
  invoke(fn);
  return readInt64Value(core, resultLow(fn), resultHigh(fn), readBigInts);
}

function readChanges(
  core: ProgramRealmCore,
  ffi: Backend,
  db: number,
  readBigInts: boolean,
): unknown {
  const fn64 = ffi.changes64;
  if (fn64 !== undefined) {
    setNumber(fn64, 0, db);
    invoke(fn64);
    return readInt64Value(core, resultLow(fn64), resultHigh(fn64), readBigInts);
  }
  const fn32 = ffi.changes32;
  setNumber(fn32, 0, db);
  invoke(fn32);
  const count = resultNumber(fn32);
  if (!readBigInts) return count;
  return readInt64Value(core, count >>> 0, count < 0 ? 4294967295 : 0, true);
}

function readLastInsertRowid(
  core: ProgramRealmCore,
  ffi: Backend,
  db: number,
  readBigInts: boolean,
): unknown {
  const fn = ffi.lastInsertRowid;
  setNumber(fn, 0, db);
  invoke(fn);
  return readInt64Value(core, resultLow(fn), resultHigh(fn), readBigInts);
}

function readColumnText(stmt: number, index: number): string {
  const ptr: number = sqlite3_column_text(stmt, index);
  const length = sqlite3_column_bytes(stmt, index);
  if (length === 0 || ptr === 0) return "";
  if (length <= readTextScratch.length) {
    memcpy(readTextScratch, ptr, length);
    if (asciiEndOfBytes(readTextScratch, 0, length) === length)
      return latin1Text(readTextScratch, 0, length);
    return decodeUTF8(utf8Decoder, readTextScratch.subarray(0, length)) ?? "";
  }
  return decodeUTF8(utf8Decoder, bytesAt(ptr, length)) ?? "";
}

function adoptUint8Array(
  core: ProgramRealmCore,
  data: Uint8Array,
): RealmObject {
  const realm = core.realm;
  let prototype = realm.typedArrayPrototypes.get("Uint8");
  if (prototype === undefined) {
    installProgramTypedArrayIntrinsics(core);
    prototype = realm.typedArrayPrototypes.get("Uint8");
  }
  const buffer = adoptArrayBuffer(data, realm);
  const storage = exoticSlots(buffer).internalArrayBufferData;
  if (prototype === undefined || storage === undefined)
    throw "SQLITE_BLOB_INVARIANT";
  return createTypedArrayView(
    prototype,
    {
      buffer,
      storage,
      byteOffset: 0,
      length: data.length,
      kind: "Uint8",
      endian: "little",
    },
    realm,
    core.hooks,
  );
}

function readColumnBlob(
  core: ProgramRealmCore,
  stmt: number,
  index: number,
): RealmObject {
  const ptr: number = sqlite3_column_blob(stmt, index);
  const length = sqlite3_column_bytes(stmt, index);
  const data = new Uint8Array(length);
  if (length > 0 && ptr !== 0) memcpy(data, ptr, length);
  return adoptUint8Array(core, data);
}

function readColumnValue(
  core: ProgramRealmCore,
  ffi: Backend,
  stmt: number,
  index: number,
  readBigInts: boolean,
): unknown {
  switch (sqlite3_column_type(stmt, index)) {
    case 1:
      return readColumnInt64(core, ffi, stmt, index, readBigInts);
    case 2:
      return sqlite3_column_double(stmt, index);
    case 3:
      return readColumnText(stmt, index);
    case 4:
      return readColumnBlob(core, stmt, index);
    default:
      return null;
  }
}

function readColumnNames(stmt: number, count: number): string[] {
  const names: string[] = [];
  for (let i = 0; i < count; i++)
    names.push(stringAt(sqlite3_column_name(stmt, i)) ?? "");
  return names;
}

function readInlineValue(object: RealmObject, slot: number): unknown {
  switch (slot) {
    case 0:
      return object.internalValue0;
    case 1:
      return object.internalValue1;
    case 2:
      return object.internalValue2;
    case 3:
      return object.internalValue3;
    case 4:
      return object.internalValue4;
    case 5:
      return object.internalValue5;
    case 6:
      return object.internalValue6;
    case 7:
      return object.internalValue7;
  }
  return undefined;
}

function readRowWithShape(
  core: ProgramRealmCore,
  ffi: Backend,
  stmt: number,
  count: number,
  readBigInts: boolean,
  shape: RowShape,
): RealmObject {
  const v0 =
    count > 0 ? readColumnValue(core, ffi, stmt, 0, readBigInts) : undefined;
  const v1 =
    count > 1 ? readColumnValue(core, ffi, stmt, 1, readBigInts) : undefined;
  const v2 =
    count > 2 ? readColumnValue(core, ffi, stmt, 2, readBigInts) : undefined;
  const v3 =
    count > 3 ? readColumnValue(core, ffi, stmt, 3, readBigInts) : undefined;
  const v4 =
    count > 4 ? readColumnValue(core, ffi, stmt, 4, readBigInts) : undefined;
  const v5 =
    count > 5 ? readColumnValue(core, ffi, stmt, 5, readBigInts) : undefined;
  const v6 =
    count > 6 ? readColumnValue(core, ffi, stmt, 6, readBigInts) : undefined;
  const v7 =
    count > 7 ? readColumnValue(core, ffi, stmt, 7, readBigInts) : undefined;
  return {
    internalShape: shape,
    prototype: undefined,
    internalFlags: 1,
    internalPropertyEpoch: count,
    internalValues: undefined,
    internalRegisterCall: undefined,
    internalArrayElements: undefined,
    internalMethods: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0: v0,
    internalValue1: v1,
    internalValue2: v2,
    internalValue3: v3,
    internalValue4: v4,
    internalValue5: v5,
    internalValue6: v6,
    internalValue7: v7,
  };
}

function readRow(
  core: ProgramRealmCore,
  ffi: Backend,
  stmt: number,
  count: number,
  returnArrays: boolean,
  readBigInts: boolean,
  names: readonly string[] | undefined,
): RealmObject {
  if (returnArrays) {
    const values: unknown[] = [];
    for (let i = 0; i < count; i++)
      values.push(readColumnValue(core, ffi, stmt, i, readBigInts));
    return createArrayFromList(
      values,
      0,
      core.realm.arrayPrototype,
      core.realm,
      core.hooks,
    );
  }
  const row = createObject<ScriptPropertyKey, unknown>(undefined);
  for (let i = 0; i < count; i++) {
    const name = names === undefined ? "" : (names[i] ?? "");
    createDataProperty<ScriptPropertyKey, unknown>(
      row,
      name,
      readColumnValue(core, ffi, stmt, i, readBigInts),
      core.hooks,
    );
  }
  return row;
}

function typedArrayBytes(object: RealmObject): Uint8Array | undefined {
  const exotic = object.internalRareSlots?.internalExoticSlots;
  const data = exotic === undefined ? undefined : exotic.internalTypedArrayData;
  if (data === undefined) return undefined;
  const storage = data.storage;
  const length = data.length;
  if (storage.kind !== "ordinary" || length === undefined) return undefined;
  const raw = storage.data;
  if (raw === undefined) return undefined;
  const start = data.byteOffset;
  const kind = data.kind;
  const width =
    kind === "Uint8" || kind === "Uint8Clamped" || kind === "Int8"
      ? 1
      : typedArrayElementWidth(kind);
  const end = start + length * width;
  if (end > raw.length) return undefined;
  return start === 0 && end === raw.length ? raw : raw.subarray(start, end);
}

function borrowBinaryBytes(object: RealmObject): Uint8Array | undefined {
  const direct = typedArrayBytes(object);
  if (direct !== undefined) return direct;
  const range = projectArrayBufferViewRange(object);
  if (range !== undefined) {
    const raw = range.bytes;
    if (raw !== undefined) {
      if (range.byteOffset === 0 && range.byteLength === raw.length) return raw;
      return raw.subarray(
        range.byteOffset,
        range.byteOffset + range.byteLength,
      );
    }
  }
  const storage = exoticSlots(object).internalArrayBufferData;
  if (storage !== undefined) {
    const raw = byteStorageData(storage);
    if (raw !== undefined) return raw;
  }
  return undefined;
}

function isBinaryObject(object: RealmObject): boolean {
  const exotic = object.internalRareSlots?.internalExoticSlots;
  if (exotic === undefined) return false;
  return (
    exotic.internalTypedArrayData !== undefined ||
    exotic.internalDataViewData !== undefined ||
    exotic.internalArrayBufferData !== undefined
  );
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
  try {
    invoke(fn);
    return resultNumber(fn);
  } finally {
    setNumber(fn, 2, 0);
  }
}

function bindTextFast(
  ffi: Backend,
  stmt: number,
  index: number,
  text: string,
): number {
  const length = text.length;
  if (length === 0) return bindBytes(ffi.text, stmt, index, emptyBindBytes, 0);
  if (
    length <= bindTextScratch.length &&
    asciiEndOfText(text, 0, length) === length
  ) {
    copyLatin1(text, 0, length, bindTextScratch, 0);
    return bindBytes(ffi.text, stmt, index, bindTextScratch, length);
  }
  if (length * 3 <= bindTextScratch.length) {
    const written = writeUTF8Bytes(text, 0, length, bindTextScratch, 0);
    return bindBytes(ffi.text, stmt, index, bindTextScratch, written);
  }
  const encoded = encodeUTF8(text);
  return bindBytes(ffi.text, stmt, index, encoded, encoded.length);
}

function bindInt64Fast(
  ffi: Backend,
  stmt: number,
  index: number,
  low: number,
  high: number,
): number {
  const fn = ffi.integer;
  setNumber(fn, 0, stmt);
  setNumber(fn, 1, index);
  setWords(fn, 2, low, high);
  invoke(fn);
  return resultNumber(fn);
}

function bindOneValue(
  core: ProgramRealmCore,
  ffi: Backend,
  db: number,
  stmt: number,
  index: number,
  value: unknown,
): void {
  let code: number;
  if (value === null || value === undefined)
    code = sqlite3_bind_null(stmt, index);
  else if (typeof value === "number")
    code = sqlite3_bind_double(stmt, index, value);
  else if (typeof value === "string")
    code = bindTextFast(ffi, stmt, index, value);
  else if (typeof value === "boolean")
    code = bindInt64Fast(ffi, stmt, index, value ? 1 : 0, 0);
  else {
    const bigint = viewBigIntValue(value);
    if (bigint !== undefined) {
      const negative = bigint.negative;
      const low = bigint.d0 + (bigint.d1 % 64) * 67108864;
      const high = Math.floor(bigint.d1 / 64) + bigint.d2 * 1048576;
      if (
        bigint.len > 3 ||
        bigint.d2 >= 4096 ||
        (high >= 2147483648 && (!negative || high !== 2147483648 || low !== 0))
      )
        codedRealmError(
          core,
          "type",
          "BigInt value is too large to bind.",
          "ERR_INVALID_ARG_VALUE",
        );
      const lo = negative ? (4294967296 - low) % 4294967296 : low;
      const hi = negative ? 4294967295 - high + (low === 0 ? 1 : 0) : high;
      code = bindInt64Fast(ffi, stmt, index, lo, hi);
    } else {
      const object = viewObjectValue(value, core.object);
      const binary =
        object === undefined ? undefined : borrowBinaryBytes(object);
      if (binary === undefined)
        codedRealmError(
          core,
          "type",
          "Provided value cannot be bound to SQLite parameter " +
            String(index) +
            ".",
          "ERR_INVALID_ARG_TYPE",
        );
      code =
        binary.length === 0
          ? sqlite3_bind_zeroblob(stmt, index, 0)
          : bindBytes(ffi.blob, stmt, index, binary, binary.length);
    }
  }
  checkSqlite(core, db, code);
}

function readArgElement(
  core: ProgramRealmCore,
  valuesObj: RealmObject,
  valuesArg: unknown,
  index: number,
): unknown {
  const fast = packedAnyElement(core.realm, valuesArg, index);
  if (fast !== core.realm) return fast;
  return getProperty<ScriptPropertyKey, unknown>(
    valuesObj,
    String(index),
    valuesObj,
    core.hooks,
  );
}

function scriptKeyOrder(key: ScriptPropertyKey): number {
  if (typeof key !== "string") return -2;
  const index = Number(key);
  return Number.isInteger(index) &&
    index >= 0 &&
    index <= 4294967294 &&
    String(index) === key
    ? index
    : -1;
}

function activeHandle(core: ProgramRealmCore, state: SqliteStatement): number {
  if (state.address === 0)
    codedRealmError(
      core,
      "error",
      "statement has been finalized",
      "ERR_INVALID_STATE",
    );
  return state.address;
}

function bindStatementValues(
  core: ProgramRealmCore,
  ffi: Backend,
  state: SqliteStatement,
  valuesArg: unknown,
  allowBare: boolean,
  allowUnknown: boolean,
): number {
  const stmt = activeHandle(core, state);
  sqlite3_reset(stmt);
  const valuesObj = viewObjectValue(valuesArg, core.object);
  const valuesElements =
    valuesObj === undefined ? undefined : valuesObj.internalArrayElements;
  const valuesLen =
    valuesObj === undefined
      ? 0
      : valuesElements !== undefined
        ? valuesElements.length
        : lengthOfArrayLike(valuesObj, core.realm, core.hooks);
  const count = state.paramCount;
  if (count === 0) {
    if (valuesLen === 0 || valuesObj === undefined) return stmt;
    const first = readArgElement(core, valuesObj, valuesArg, 0);
    const firstObj = viewObjectValue(first, core.object);
    if (firstObj !== undefined && !isBinaryObject(firstObj)) {
      if (!allowUnknown) {
        const keys = ownKeys<ScriptPropertyKey, unknown>(
          firstObj,
          scriptKeyOrder,
        );
        for (const key of keys) {
          if (typeof key !== "string") continue;
          const desc = getOwnProperty<ScriptPropertyKey, unknown>(
            firstObj,
            key,
          );
          if (desc !== undefined && desc.enumerable)
            codedRealmError(
              core,
              "error",
              "Unknown named parameter '" + key + "'",
              "ERR_INVALID_STATE",
            );
        }
      }
      if (valuesLen > 1) checkSqlite(core, 0, 25);
      return stmt;
    }
    checkSqlite(core, 0, 25);
    return stmt;
  }
  let named = false;
  let firstObj: RealmObject | undefined = undefined;
  if (valuesLen > 0 && valuesObj !== undefined) {
    const first = readArgElement(core, valuesObj, valuesArg, 0);
    const candidate = viewObjectValue(first, core.object);
    if (candidate !== undefined && !isBinaryObject(candidate)) {
      named = true;
      firstObj = candidate;
    }
  }
  const overwriteAll =
    !named &&
    state.allPositional &&
    valuesLen === count &&
    !state.dirtyBindings;
  if (!overwriteAll) {
    checkSqlite(core, state.db, sqlite3_clear_bindings(stmt));
    state.dirtyBindings = false;
  }
  state.dirtyBindings = true;
  if (named && firstObj !== undefined) {
    const exactParams = state.exactParams;
    const bareParams = state.bareParams;
    const fastPlain =
      (firstObj.internalFlags & 2) === 0 &&
      firstObj.internalMethods === undefined &&
      firstObj.internalArrayElements === undefined;
    if (fastPlain) {
      const shape = firstObj.internalShape;
      if (shape !== undefined) {
        const shapeKeys = shape.keys;
        const shapeKinds = shape.kinds;
        for (let k = 0; k < shapeKeys.length; k++) {
          const key = shapeKeys[k];
          if (typeof key !== "string") continue;
          const kind = shapeKinds[k] ?? 0;
          if ((kind & 2) === 0) continue;
          let target =
            exactParams === undefined ? undefined : exactParams.get(key);
          if (target === undefined && allowBare && bareParams !== undefined) {
            const bare = bareParams.get(key);
            if (bare === -1)
              codedRealmError(
                core,
                "error",
                "Ambiguous named parameter '" + key + "'",
                "ERR_INVALID_STATE",
              );
            target = bare;
          }
          if (target !== undefined) {
            const value =
              (kind & 8) === 0 && k < shape.inlineCapacity
                ? readInlineValue(firstObj, k)
                : getProperty<ScriptPropertyKey, unknown>(
                    firstObj,
                    key,
                    firstObj,
                    core.hooks,
                  );
            activeHandle(core, state);
            bindOneValue(core, ffi, state.db, stmt, target, value);
          } else if (!allowUnknown)
            codedRealmError(
              core,
              "error",
              "Unknown named parameter '" + key + "'",
              "ERR_INVALID_STATE",
            );
        }
      }
    } else {
      const keys = ownKeys<ScriptPropertyKey, unknown>(
        firstObj,
        scriptKeyOrder,
      );
      for (const key of keys) {
        if (typeof key !== "string") continue;
        const desc = getOwnProperty<ScriptPropertyKey, unknown>(firstObj, key);
        if (desc === undefined || !desc.enumerable) continue;
        let target =
          exactParams === undefined ? undefined : exactParams.get(key);
        if (target === undefined && allowBare && bareParams !== undefined) {
          const bare = bareParams.get(key);
          if (bare === -1)
            codedRealmError(
              core,
              "error",
              "Ambiguous named parameter '" + key + "'",
              "ERR_INVALID_STATE",
            );
          target = bare;
        }
        if (target !== undefined) {
          const value = getProperty<ScriptPropertyKey, unknown>(
            firstObj,
            key,
            firstObj,
            core.hooks,
          );
          activeHandle(core, state);
          bindOneValue(core, ffi, state.db, stmt, target, value);
        } else if (!allowUnknown)
          codedRealmError(
            core,
            "error",
            "Unknown named parameter '" + key + "'",
            "ERR_INVALID_STATE",
          );
      }
    }
  }
  let position = named ? 1 : 0;
  if (position < valuesLen && valuesObj !== undefined) {
    const positional = state.positionalIndices;
    for (let i = 0; i < positional.length && position < valuesLen; i++) {
      const target = positional[i];
      if (target === undefined) continue;
      bindOneValue(
        core,
        ffi,
        state.db,
        stmt,
        target,
        readArgElement(core, valuesObj, valuesArg, position++),
      );
    }
  }
  if (position < valuesLen) checkSqlite(core, 0, 25);
  if (overwriteAll) state.dirtyBindings = false;
  return stmt;
}

export function sqliteOpen(path: string, flags: number): string {
  initialize();
  const slot = getPointerSlot();
  const status = sqlite3_open_v2(path, slot, flags, 0);
  return String(status) + "," + String(readSlotAddress(slot));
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

const authorizers = new Map<number, unknown>();
let authorizerAddress = 0;

function realmError(
  core: ProgramRealmCore,
  kind: string,
  message: string,
): RealmObject {
  const error = createRuntimeError(core.realm, kind);
  createDataProperty<ScriptPropertyKey, unknown>(
    error,
    "message",
    message,
    core.hooks,
  );
  return error;
}

function ensureAuthorizerCallback(): number {
  if (authorizerAddress !== 0) return authorizerAddress;
  authorizerAddress = TintSqliteCallbacks_authorizer(
    (
      db: number,
      action: number,
      a1: number,
      a2: number,
      a3: number,
      a4: number,
    ): number => {
      const callback = authorizers.get(db);
      if (callback === undefined) return 0;
      const core = programRealmCore();
      const result = callObjectValue(
        callback,
        undefined,
        [
          action,
          a1 === 0 ? null : cStringAt(a1),
          a2 === 0 ? null : cStringAt(a2),
          a3 === 0 ? null : cStringAt(a3),
          a4 === 0 ? null : cStringAt(a4),
        ],
        core.object,
      );
      if (result.error !== "none")
        throw realmError(core, "type", "Authorizer callback is not callable");
      const code = result.value;
      if (typeof code !== "number" || !Number.isInteger(code))
        throw realmError(
          core,
          "type",
          "Authorizer callback must return an integer authorization code",
        );
      if (code !== 0 && code !== 1 && code !== 2)
        throw realmError(
          core,
          "range",
          "Authorizer callback returned a invalid authorization code",
        );
      return code;
    },
  );
  return authorizerAddress;
}

export function sqlitePrepareStatement(db: number, sql: string): number {
  initialize();
  const core = programRealmCore();
  const slot = getPointerSlot();
  const code = sqlite3_prepare_v2(db, sql, -1, slot, 0);
  checkSqlite(core, db, code);
  const stmt = readSlotAddress(slot);
  if (stmt === 0)
    codedRealmError(
      core,
      "type",
      "The SQL query contains no statements.",
      "ERR_INVALID_ARG_VALUE",
    );
  const paramCount = sqlite3_bind_parameter_count(stmt);
  const positionalIndices: number[] = [];
  let exactParams: Map<string, number> | undefined = undefined;
  let bareParams: Map<string, number> | undefined = undefined;
  let allPositional = true;
  for (let index = 1; index <= paramCount; index++) {
    const name = stringAt(sqlite3_bind_parameter_name(stmt, index));
    if (name === undefined) {
      positionalIndices.push(index);
      continue;
    }
    if (exactParams === undefined) exactParams = new Map<string, number>();
    exactParams.set(name, index);
    if (name.startsWith("?")) {
      positionalIndices.push(index);
    } else {
      allPositional = false;
      const bare = name.slice(1);
      if (bareParams === undefined) bareParams = new Map<string, number>();
      bareParams.set(bare, bareParams.has(bare) ? -1 : index);
    }
  }
  const state: SqliteStatement = {
    db,
    address: stmt,
    paramCount,
    allPositional,
    positionalIndices,
    exactParams,
    bareParams,
    iterColumnNames: undefined,
    dirtyBindings: false,
  };
  const reused = freeStatementIds.pop();
  if (reused !== undefined) {
    statements[reused] = state;
    return reused;
  }
  const id = statements.length;
  statements.push(state);
  return id;
}

export function sqliteFinalizeStatement(id: number): void {
  const state = statements[id];
  if (state === undefined) return;
  statements[id] = undefined;
  freeStatementIds.push(id);
  const addr = state.address;
  if (addr !== 0) {
    state.address = 0;
    state.iterColumnNames = undefined;
    sqlite3_finalize(addr);
  }
}

export function sqliteStatementHandle(id: number): number {
  return lookupStatement(programRealmCore(), id).address;
}

export function sqliteRun(
  id: number,
  values: unknown,
  readBigInts: boolean,
  allowBare: boolean,
  allowUnknown: boolean,
): unknown {
  const core = programRealmCore();
  const ffi = initialize();
  const state = lookupStatement(core, id);
  const stmt = bindStatementValues(
    core,
    ffi,
    state,
    values,
    allowBare,
    allowUnknown,
  );
  try {
    let step = sqlite3_step(stmt);
    while (step === 100) step = sqlite3_step(stmt);
    if (step !== 101) checkSqlite(core, state.db, step);
  } finally {
    if (state.address !== 0) sqlite3_reset(stmt);
  }
  const changes = readChanges(core, ffi, state.db, readBigInts);
  const lastInsertRowid = readLastInsertRowid(core, ffi, state.db, readBigInts);
  return createLiteralObject2(
    core.realm.objectPrototype,
    runResultSite,
    changes,
    lastInsertRowid,
    core.hooks,
  );
}

export function sqliteAll(
  id: number,
  values: unknown,
  returnArrays: boolean,
  readBigInts: boolean,
  allowBare: boolean,
  allowUnknown: boolean,
): unknown {
  const core = programRealmCore();
  const ffi = initialize();
  const state = lookupStatement(core, id);
  const stmt = bindStatementValues(
    core,
    ffi,
    state,
    values,
    allowBare,
    allowUnknown,
  );
  const rows: unknown[] = [];
  try {
    let step = sqlite3_step(stmt);
    if (step === 100) {
      const count = sqlite3_column_count(stmt);
      const names = returnArrays ? undefined : readColumnNames(stmt, count);
      const firstRow = readRow(
        core,
        ffi,
        stmt,
        count,
        returnArrays,
        readBigInts,
        names,
      );
      rows.push(firstRow);
      step = sqlite3_step(stmt);
      if (step === 100) {
        const firstShape = firstRow.internalShape;
        const canReuseShape =
          !returnArrays &&
          count >= 1 &&
          count <= 8 &&
          (firstRow.internalFlags & 2) === 0 &&
          firstShape !== undefined &&
          firstShape.inlineCapacity === 8 &&
          firstShape.keys.length === count;
        if (canReuseShape && firstShape !== undefined) {
          do {
            rows.push(
              readRowWithShape(core, ffi, stmt, count, readBigInts, firstShape),
            );
            step = sqlite3_step(stmt);
          } while (step === 100);
        } else {
          do {
            rows.push(
              readRow(core, ffi, stmt, count, returnArrays, readBigInts, names),
            );
            step = sqlite3_step(stmt);
          } while (step === 100);
        }
      }
    }
    if (step !== 101) checkSqlite(core, state.db, step);
  } finally {
    if (state.address !== 0) sqlite3_reset(stmt);
  }
  return createArrayFromList(
    rows,
    0,
    core.realm.arrayPrototype,
    core.realm,
    core.hooks,
  );
}

export function sqliteGet(
  id: number,
  values: unknown,
  returnArrays: boolean,
  readBigInts: boolean,
  allowBare: boolean,
  allowUnknown: boolean,
): unknown {
  const core = programRealmCore();
  const ffi = initialize();
  const state = lookupStatement(core, id);
  const stmt = bindStatementValues(
    core,
    ffi,
    state,
    values,
    allowBare,
    allowUnknown,
  );
  try {
    const step = sqlite3_step(stmt);
    if (step === 100) {
      const count = sqlite3_column_count(stmt);
      const names = returnArrays ? undefined : readColumnNames(stmt, count);
      return readRow(core, ffi, stmt, count, returnArrays, readBigInts, names);
    }
    if (step !== 101) checkSqlite(core, state.db, step);
    return undefined;
  } finally {
    if (state.address !== 0) sqlite3_reset(stmt);
  }
}

export function sqliteBeginIterate(
  id: number,
  values: unknown,
  allowBare: boolean,
  allowUnknown: boolean,
): void {
  const core = programRealmCore();
  const ffi = initialize();
  const state = lookupStatement(core, id);
  state.iterColumnNames = undefined;
  bindStatementValues(core, ffi, state, values, allowBare, allowUnknown);
}

export function sqliteNextRow(
  id: number,
  returnArrays: boolean,
  readBigInts: boolean,
): unknown {
  const core = programRealmCore();
  const ffi = initialize();
  const state = lookupStatement(core, id);
  const stmt = state.address;
  const step = sqlite3_step(stmt);
  if (step === 100) {
    const count = sqlite3_column_count(stmt);
    let names = state.iterColumnNames;
    if (!returnArrays && (names === undefined || names.length !== count)) {
      names = readColumnNames(stmt, count);
      state.iterColumnNames = names;
    }
    return readRow(
      core,
      ffi,
      stmt,
      count,
      returnArrays,
      readBigInts,
      returnArrays ? undefined : names,
    );
  }
  if (step !== 101) checkSqlite(core, state.db, step);
  return undefined;
}

export function sqliteEndIterate(id: number): void {
  const core = programRealmCore();
  const state = lookupStatement(core, id);
  state.iterColumnNames = undefined;
  sqlite3_reset(state.address);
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
  }
  return undefined;
}

export function sqliteStmtStat(id: number, op: number): number {
  const core = programRealmCore();
  const ffi = initialize();
  const state = lookupStatement(core, id);
  const fn = ffi.stmtStatus;
  setNumber(fn, 0, state.address);
  setNumber(fn, 1, op);
  setNumber(fn, 2, 0);
  invoke(fn);
  return resultNumber(fn);
}

export function sqliteResetStmtStats(id: number): void {
  const core = programRealmCore();
  const ffi = initialize();
  const state = lookupStatement(core, id);
  const fn = ffi.stmtStatus;
  for (let op = 1; op <= 8; op++) {
    setNumber(fn, 0, state.address);
    setNumber(fn, 1, op);
    setNumber(fn, 2, 1);
    invoke(fn);
  }
}

export function sqliteSetAuthorizer(db: number, callback: unknown): void {
  const core = programRealmCore();
  const ffi = initialize();
  const fn = ffi.setAuthorizer;
  if (callback === null) {
    authorizers.delete(db);
    setNumber(fn, 0, db);
    setNumber(fn, 1, 0);
    setNumber(fn, 2, 0);
    invoke(fn);
    checkSqlite(core, db, resultNumber(fn));
    return;
  }
  const address = ensureAuthorizerCallback();
  authorizers.set(db, callback);
  setNumber(fn, 0, db);
  setNumber(fn, 1, address);
  setNumber(fn, 2, db);
  invoke(fn);
  const code = resultNumber(fn);
  if (code !== 0) {
    authorizers.delete(db);
    checkSqlite(core, db, code);
  }
}

function encodeCStringBytes(text: string): Uint8Array {
  const encoded = encodeUTF8(text);
  const out = new Uint8Array(encoded.length + 1);
  if (encoded.length > 0) out.set(encoded, 0);
  return out;
}

export function sqliteSerialize(db: number, dbName: string): unknown {
  const core = programRealmCore();
  const ffi = initialize();
  const fn = ffi.serialize;
  if (fn === undefined)
    codedRealmError(
      core,
      "error",
      "The serialize method is not implemented",
      "ERR_METHOD_NOT_IMPLEMENTED",
    );
  const schema = encodeCStringBytes(dbName);
  const slot = getPointerSlot();
  setNumber(fn, 0, db);
  setBytes(fn, 1, schema);
  setBytes(fn, 2, slot);
  setNumber(fn, 3, 0);
  let ptr = 0;
  try {
    invoke(fn);
    ptr = resultNumber(fn);
  } finally {
    setNumber(fn, 1, 0);
    setNumber(fn, 2, 0);
  }
  if (ptr === 0) {
    const errcode = sqlite3_extended_errcode(db);
    const errstr = stringAt(sqlite3_errstr(errcode)) ?? "SQLite error";
    const message = stringAt(sqlite3_errmsg(db)) ?? errstr;
    const error = createCodedRuntimeError(
      core.realm,
      core.hooks,
      "error",
      message,
      "ERR_SQLITE_ERROR",
      undefined,
      false,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      error,
      "errcode",
      errcode,
      core.hooks,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      error,
      "errstr",
      errstr,
      core.hooks,
    );
    throw error;
  }
  try {
    const size = readSlotAddress(slot);
    const data = new Uint8Array(size);
    if (size > 0) memcpy(data, ptr, size);
    return adoptUint8Array(core, data);
  } finally {
    sqlite3_free(ptr);
  }
}

export function sqliteDeserialize(
  db: number,
  dbName: string,
  buffer: unknown,
): void {
  const core = programRealmCore();
  const ffi = initialize();
  const fn = ffi.deserialize;
  const malloc64 = ffi.malloc64;
  if (fn === undefined || malloc64 === undefined)
    codedRealmError(
      core,
      "error",
      "The deserialize method is not implemented",
      "ERR_METHOD_NOT_IMPLEMENTED",
    );
  const obj = viewObjectValue(buffer, core.object);
  const bytes = obj === undefined ? undefined : borrowBinaryBytes(obj);
  if (bytes === undefined)
    codedRealmError(
      core,
      "type",
      'The "buffer" argument must be a Uint8Array.',
      "ERR_INVALID_ARG_TYPE",
    );
  const length = bytes.length;
  if (length === 0)
    codedRealmError(
      core,
      "type",
      'The "buffer" argument must not be empty.',
      "ERR_INVALID_ARG_VALUE",
    );
  setNumber(malloc64, 0, length);
  invoke(malloc64);
  const ptr = resultNumber(malloc64);
  if (ptr === 0) checkSqlite(core, db, 7);
  bytesAt(ptr, length).set(bytes);
  const schema = encodeCStringBytes(dbName);
  setNumber(fn, 0, db);
  setBytes(fn, 1, schema);
  setNumber(fn, 2, ptr);
  setNumber(fn, 3, length);
  setNumber(fn, 4, length);
  // SQLITE_DESERIALIZE_FREEONCLOSE (1) | SQLITE_DESERIALIZE_RESIZEABLE (2)
  setNumber(fn, 5, 3);
  let code = 0;
  try {
    invoke(fn);
    code = resultNumber(fn);
  } finally {
    setNumber(fn, 1, 0);
  }
  checkSqlite(core, db, code);
}

export function sqliteNumber(
  operation: string,
  value: number,
  index: number,
  _data: number,
  sql: string,
): number {
  switch (operation) {
    case "close": {
      if (authorizers.has(value)) {
        authorizers.delete(value);
        const fn = initialize().setAuthorizer;
        setNumber(fn, 0, value);
        setNumber(fn, 1, 0);
        setNumber(fn, 2, 0);
        invoke(fn);
      }
      return sqlite3_close_v2(value);
    }
    case "code":
      return sqlite3_extended_errcode(value);
    case "autocommit":
      return sqlite3_get_autocommit(value);
    case "timeout":
      return sqlite3_busy_timeout(value, index);
    case "exec":
      return sqlite3_exec(value, sql, 0, 0, 0);
    case "columns":
      return sqlite3_column_count(value);
  }
  return -1;
}
