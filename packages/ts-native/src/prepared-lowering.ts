import { decodeFloat64, encodeFloat64 } from "@tint/foundation/binary/bytes";
import {
  createKeyIndex,
  type KeyIndex,
} from "@tint/foundation/collections/key-index";
import type { FunctionIR, ReturnType, ScalarType } from "@tint/ir/scalar";
import {
  createByteReader,
  createByteWriter,
  createPackedVocabulary,
  decodeFunction,
  encodeFunction,
  readByte,
  readPackedVocabulary,
  readSigned,
  readString,
  readUnsigned,
  writeByte,
  writePackedVocabulary,
  writeSigned,
  writeString,
  writeUnsigned,
  writtenBytes,
  type ByteReader,
  type ByteWriter,
} from "@tint/ir/storage";
import type {
  CheckedFunction,
  ExpressionInfo,
  Local,
  NativeTypedArray,
} from "@tint/typescript/checker";
import {
  syntaxHash,
  type Binding,
  type BlockStatement,
  type CatchClause,
  type Expression,
  type IdentifierParameter,
  type ObjectProperty,
  type Parameter,
  type Span,
  type Statement,
  type SwitchClause,
  type TemplateExpression,
  type TypeNode,
} from "@tint/typescript/syntax";
import {
  lowerFunction,
  type BigIntRuntime,
  type CollectionElement,
  type ConstructionField,
  type FunctionSignature,
  type ListRuntime,
  type ListRuntimeBinding,
  type MapRuntime,
  type MapRuntimeBinding,
  type NodeErrorRecords,
  type OwnedCell,
  type DiscriminantCase,
  type DiscriminantDispatch,
  type DiscriminantSharedGroup,
  type OwnedConstructor,
  type OwnedEnvironmentPlan,
  type OwnedHoistedFunction,
  type PrimitiveRuntime,
  type RecordAccess,
  type RecordAccessChoice,
  type RecordConstruction,
  type RecordConstructionShape,
  type RecordOperations,
  type SetRuntime,
  type SetRuntimeBinding,
} from "./scalar.ts";

export const preparedLoweringFormatVersion: number = 1;
export const defaultMaxPreparedBodyBytes: number = 262144;
export const defaultMaxPreparedCohortBytes: number = 8388608;
export const defaultMaxPreparedCohortEntries: number = 2048;
export const preparedLoweringStatusOk: number = 1;
export const preparedLoweringStatusFailed: number = 2;

export interface PreparedLoweringShared {
  readonly signatures: readonly FunctionSignature[];
  readonly lists: readonly ListRuntimeBinding[] | undefined;
  readonly sets: readonly SetRuntimeBinding[] | undefined;
  readonly maps: readonly MapRuntimeBinding[] | undefined;
  readonly primitives: PrimitiveRuntime | undefined;
  readonly bigints: BigIntRuntime | undefined;
  readonly dynamicSignatures: readonly number[];
  readonly nodeErrors: NodeErrorRecords | undefined;
  readonly generalObjectViews: boolean;
  readonly sharedBlockCheck: number | undefined;
}

export interface PreparedLoweringEntryInput {
  readonly fn: CheckedFunction;
  readonly signatureCount: number;
  readonly records: RecordOperations | undefined;
  readonly owned: OwnedEnvironmentPlan | undefined;
}

export interface PreparedLoweringRequest {
  readonly sharedBytes: Uint8Array;
  readonly bodyBytes: Uint8Array;
  readonly offsets: Uint32Array;
  readonly weights: Uint32Array;
  readonly fnIds: Uint32Array;
  readonly totalWeight: number;
  readonly serialCount: number;
}

export interface PreparedLoweringResult {
  readonly functions: readonly (FunctionIR | undefined)[];
  readonly workerExecuted: number;
  readonly fallbackCount: number;
}

export type PreparedLoweringExecutor = (
  request: PreparedLoweringRequest,
) => PreparedLoweringResult | undefined;

export interface OpenedPreparedLoweringCohort {
  readonly count: number;
  readonly shared: PreparedLoweringShared;
  readonly lowerAt: (index: number) => FunctionIR | undefined;
}

function scalarTypeCode(type: ScalarType): number {
  switch (type) {
    case "number":
      return 0;
    case "boolean":
      return 1;
    case "string":
      return 2;
    case "reference":
      return 3;
    case "general":
      return 4;
    case "primitive":
      return 5;
    case "word64":
      return 6;
    case "optional-number":
      return 7;
    case "optional-boolean":
      return 8;
    case "optional-string":
      return 9;
    case "optional-reference":
      return 10;
    case "Uint8Array":
      return 11;
    case "Int8Array":
      return 12;
    case "Uint8ClampedArray":
      return 13;
    case "Uint16Array":
      return 14;
    case "Int16Array":
      return 15;
    case "Float16Array":
      return 16;
    case "Uint32Array":
      return 17;
    case "Int32Array":
      return 18;
    case "Float32Array":
      return 19;
    case "Float64Array":
      return 20;
    case "BigInt64Array":
      return 21;
    case "BigUint64Array":
      return 22;
  }
}

function scalarTypeFromCode(code: number): ScalarType {
  switch (code) {
    case 0:
      return "number";
    case 1:
      return "boolean";
    case 2:
      return "string";
    case 3:
      return "reference";
    case 4:
      return "general";
    case 5:
      return "primitive";
    case 6:
      return "word64";
    case 7:
      return "optional-number";
    case 8:
      return "optional-boolean";
    case 9:
      return "optional-string";
    case 10:
      return "optional-reference";
    case 11:
      return "Uint8Array";
    case 12:
      return "Int8Array";
    case 13:
      return "Uint8ClampedArray";
    case 14:
      return "Uint16Array";
    case 15:
      return "Int16Array";
    case 16:
      return "Float16Array";
    case 17:
      return "Uint32Array";
    case 18:
      return "Int32Array";
    case 19:
      return "Float32Array";
    case 20:
      return "Float64Array";
    case 21:
      return "BigInt64Array";
    case 22:
      return "BigUint64Array";
    default:
      throw "prepared lowering scalar type decode";
  }
}

function nativeTypedArrayCode(name: NativeTypedArray): number {
  switch (name) {
    case "Uint8Array":
      return 0;
    case "Int8Array":
      return 1;
    case "Uint8ClampedArray":
      return 2;
    case "Uint16Array":
      return 3;
    case "Int16Array":
      return 4;
    case "Float16Array":
      return 5;
    case "Uint32Array":
      return 6;
    case "Int32Array":
      return 7;
    case "Float32Array":
      return 8;
    case "Float64Array":
      return 9;
    case "BigInt64Array":
      return 10;
    case "BigUint64Array":
      return 11;
  }
}

function nativeTypedArrayFromCode(code: number): NativeTypedArray | undefined {
  switch (code) {
    case 0:
      return "Uint8Array";
    case 1:
      return "Int8Array";
    case 2:
      return "Uint8ClampedArray";
    case 3:
      return "Uint16Array";
    case 4:
      return "Int16Array";
    case 5:
      return "Float16Array";
    case 6:
      return "Uint32Array";
    case 7:
      return "Int32Array";
    case 8:
      return "Float32Array";
    case 9:
      return "Float64Array";
    case 10:
      return "BigInt64Array";
    case 11:
      return "BigUint64Array";
    default:
      return undefined;
  }
}

type ExpressionBuiltin = ExpressionInfo["builtin"];
function allExpressionBuiltins(): readonly ExpressionBuiltin[] {
  return [
    "function-call",
    "string-convert",
    "number-from-bigint",
    "bigint-identity",
    "bigint-from-number",
    "bigint-from-boolean",
    "bigint-from-string",
    "json-parse",
    "json-stringify",
    "date-now",
    "date-utc",
    "regexp-literal",
    "string-replace-regexp",
    "string-replace-all-regexp",
    "string-search-regexp",
    "string-split-regexp",
    "list-read",
    "list-write",
    "map-new",
    "map-get",
    "map-has",
    "map-set",
    "map-delete",
    "map-clear",
    "map-size",
    "set-new",
    "set-has",
    "set-add",
    "set-delete",
    "set-clear",
    "set-size",
    "gc-epoch",
    "reference-hash",
    "uses-address-hash",
    "list-length",
    "list-join",
    "list-to-string",
    "array-to-string",
    "list-sort",
    "list-sort-default",
    "list-new-length",
    "list-new-elements",
    "parse-int",
    "parse-float",
    "object-is",
    "list-filter",
    "list-map",
    "indexed-for-each",
    "indexed-some",
    "indexed-every",
    "indexed-find-last-index",
    "indexed-find-last",
    "indexed-find-index",
    "indexed-find",
    "indexed-reduce",
    "indexed-reduce-right",
    "list-splice",
    "list-slice",
    "list-concat",
    "list-index-of",
    "list-includes",
    "list-pop",
    "list-shift",
    "list-unshift",
    "list-push",
    "is-integer",
    "is-safe-integer",
    "is-finite",
    "is-nan",
    "ceil",
    "sqrt",
    "fround",
    "f16round",
    "round",
    "clz32",
    "trunc",
    "abs",
    "sign",
    "floor",
    "math-imul",
    "atomics-uint8",
    "atomics-int8",
    "atomics-uint16",
    "atomics-int16",
    "atomics-uint32",
    "atomics-int32",
    "atomics-bigint64",
    "atomics-biguint64",
    "atomics-wait-int32",
    "atomics-wait-bigint64",
    "atomics-notify-int32",
    "atomics-notify-bigint64",
    "math-min",
    "math-max",
    "math-hypot",
    "helper-call",
    "string-helper",
    "string-normalize",
    "number-to-string",
    "number-format",
    "data-view-new",
    "data-view-buffer",
    "data-view-byte-offset",
    "data-view-byte-length",
    "data-view-get",
    "data-view-set",
    "data-view-get-bigint64",
    "data-view-get-biguint64",
    "data-view-set-word64",
    "data-view-instanceof",
    "array-set",
    "array-subarray",
    "array-slice",
    "error-new",
    "error-is",
    "error-property",
    "literal-property-has",
    "property-delete",
    "flow-property-read",
    "flow-property-read-boxed",
    "speculative-property-read",
    "range-error-new",
    "range-error-is",
    "type-error-new",
    "type-error-is",
    "array-buffer",
    "array-byte-offset",
    "array-byte-length",
    "array-bytes-per-element",
    "array-new",
    "array-view-new",
    "array-buffer-new",
    "shared-array-buffer-new",
    "array-buffer-byte-length",
    "array-join",
    "array-at",
    "array-reverse",
    "list-reverse",
    "list-has",
    "list-resize",
    "list-at",
    "array-fill",
    "list-fill",
    "string-from-code-units",
    "string-from-code-points",
    "string-length",
    "array-length",
    "function-length",
    "string-starts-with",
    "string-ends-with",
    "string-includes",
    "string-index-of",
    "string-last-index-of",
    "string-split",
    "string-repeat",
    "string-pad-start",
    "string-pad-end",
    "string-concat",
    "string-trim",
    "string-trim-start",
    "string-trim-end",
    "string-substring",
    "string-slice",
    "string-read",
    "string-code-point",
    "string-char-at",
    "string-at",
    "string-code-unit",
    "super-call",
    "super-member",
  ];
}

function expressionBuiltinCode(
  name: string,
  list: readonly ExpressionBuiltin[],
): number {
  for (let i = 0; i < list.length; i++) {
    if (list[i] === name) return i;
  }
  return -1;
}

function writeScalarType(writer: ByteWriter, type: ScalarType): void {
  writeByte(writer, scalarTypeCode(type));
}

function readScalarType(reader: ByteReader): ScalarType {
  return scalarTypeFromCode(readByte(reader));
}

function writeReturnType(writer: ByteWriter, type: ReturnType): void {
  if (type === "void") {
    writeByte(writer, 255);
    return;
  }
  writeScalarType(writer, type);
}

function readReturnType(reader: ByteReader): ReturnType {
  const code = readByte(reader);
  if (code === 255) return "void";
  return scalarTypeFromCode(code);
}

function writeOptionalUnsigned(
  writer: ByteWriter,
  value: number | undefined,
): void {
  if (value === undefined) writeUnsigned(writer, 0);
  else writeUnsigned(writer, value + 1);
}

function readOptionalUnsigned(reader: ByteReader): number | undefined {
  const raw = readUnsigned(reader);
  return raw === 0 ? undefined : raw - 1;
}

function writeFloat64(writer: ByteWriter, value: number): void {
  if (
    Number.isSafeInteger(value) &&
    !(value === 0 && 1 / value < 0) &&
    value <= 4503599627370495 &&
    value >= -4503599627370496
  ) {
    writeByte(writer, 0);
    writeSigned(writer, value);
    return;
  }
  writeByte(writer, 1);
  const word = encodeFloat64(value);
  writeUnsigned(writer, word.lo);
  writeUnsigned(writer, word.hi);
}

function readFloat64(reader: ByteReader): number {
  const tag = readByte(reader);
  if (tag === 0) return readSigned(reader);
  if (tag !== 1) throw "prepared lowering float64 tag";
  const lo = readUnsigned(reader);
  const hi = readUnsigned(reader);
  const decoded = decodeFloat64({ lo, hi });
  if (!decoded.ok) throw "prepared lowering float64 decode";
  return decoded.value;
}

function writeCollectionElement(
  writer: ByteWriter,
  element: CollectionElement,
): void {
  if (element === "number") writeByte(writer, 0);
  else if (element === "string") writeByte(writer, 1);
  else {
    writeByte(writer, 2);
    writeUnsigned(writer, element);
  }
}

function readCollectionElement(reader: ByteReader): CollectionElement {
  const tag = readByte(reader);
  if (tag === 0) return "number";
  if (tag === 1) return "string";
  if (tag === 2) return readUnsigned(reader);
  throw "prepared lowering collection element tag";
}

function writeOptionalCollectionElement(
  writer: ByteWriter,
  element: CollectionElement | undefined,
): void {
  if (element === undefined) writeByte(writer, 0);
  else {
    writeByte(writer, 1);
    writeCollectionElement(writer, element);
  }
}

function readOptionalCollectionElement(
  reader: ByteReader,
): CollectionElement | undefined {
  const tag = readByte(reader);
  if (tag === 0) return undefined;
  return readCollectionElement(reader);
}

function writeListRuntime(writer: ByteWriter, runtime: ListRuntime): void {
  writeOptionalUnsigned(writer, runtime.sort);
  writeOptionalUnsigned(writer, runtime.pop);
  writeOptionalUnsigned(writer, runtime.wrap);
  writeOptionalUnsigned(writer, runtime.empty);
  writeOptionalUnsigned(writer, runtime.isDense);
  writeOptionalUnsigned(writer, runtime.has);
  writeOptionalUnsigned(writer, runtime.delete);
  writeOptionalUnsigned(writer, runtime.resize);
  writeUnsigned(writer, runtime.create);
  writeUnsigned(writer, runtime.read);
  writeUnsigned(writer, runtime.write);
  writeUnsigned(writer, runtime.push);
  writeUnsigned(writer, runtime.length);
}

function readListRuntime(reader: ByteReader): ListRuntime {
  const sort = readOptionalUnsigned(reader);
  const pop = readOptionalUnsigned(reader);
  const wrap = readOptionalUnsigned(reader);
  const empty = readOptionalUnsigned(reader);
  const isDense = readOptionalUnsigned(reader);
  const has = readOptionalUnsigned(reader);
  const del = readOptionalUnsigned(reader);
  const resize = readOptionalUnsigned(reader);
  const create = readUnsigned(reader);
  const read = readUnsigned(reader);
  const write = readUnsigned(reader);
  const push = readUnsigned(reader);
  const length = readUnsigned(reader);
  return {
    ...(sort === undefined ? {} : { sort }),
    ...(pop === undefined ? {} : { pop }),
    ...(wrap === undefined ? {} : { wrap }),
    ...(empty === undefined ? {} : { empty }),
    ...(isDense === undefined ? {} : { isDense }),
    ...(has === undefined ? {} : { has }),
    ...(del === undefined ? {} : { delete: del }),
    ...(resize === undefined ? {} : { resize }),
    create,
    read,
    write,
    push,
    length,
  };
}

function writeSetRuntime(writer: ByteWriter, runtime: SetRuntime): void {
  writeOptionalUnsigned(writer, runtime.clone);
  const iter = runtime.iterator;
  if (iter === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeUnsigned(writer, iter.create);
    writeUnsigned(writer, iter.advance);
    writeUnsigned(writer, iter.read);
  }
  writeUnsigned(writer, runtime.create);
  writeUnsigned(writer, runtime.has);
  writeUnsigned(writer, runtime.add);
  writeUnsigned(writer, runtime.delete);
  writeUnsigned(writer, runtime.clear);
  writeUnsigned(writer, runtime.size);
}

function readSetRuntime(reader: ByteReader): SetRuntime {
  const clone = readOptionalUnsigned(reader);
  const hasIter = readByte(reader) === 1;
  const iterator = hasIter
    ? {
        create: readUnsigned(reader),
        advance: readUnsigned(reader),
        read: readUnsigned(reader),
      }
    : undefined;
  const create = readUnsigned(reader);
  const has = readUnsigned(reader);
  const add = readUnsigned(reader);
  const del = readUnsigned(reader);
  const clear = readUnsigned(reader);
  const size = readUnsigned(reader);
  return {
    ...(clone === undefined ? {} : { clone }),
    ...(iterator === undefined ? {} : { iterator }),
    create,
    has,
    add,
    delete: del,
    clear,
    size,
  };
}

function writeMapRuntime(writer: ByteWriter, runtime: MapRuntime): void {
  const iter = runtime.iterator;
  if (iter === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeUnsigned(writer, iter.create);
    writeUnsigned(writer, iter.advance);
    writeUnsigned(writer, iter.key);
    writeUnsigned(writer, iter.value);
  }
  writeUnsigned(writer, runtime.create);
  writeUnsigned(writer, runtime.get);
  writeUnsigned(writer, runtime.has);
  writeUnsigned(writer, runtime.set);
  writeUnsigned(writer, runtime.delete);
  writeUnsigned(writer, runtime.clear);
  writeUnsigned(writer, runtime.size);
}

function readMapRuntime(reader: ByteReader): MapRuntime {
  const hasIter = readByte(reader) === 1;
  const iterator = hasIter
    ? {
        create: readUnsigned(reader),
        advance: readUnsigned(reader),
        key: readUnsigned(reader),
        value: readUnsigned(reader),
      }
    : undefined;
  const create = readUnsigned(reader);
  const get = readUnsigned(reader);
  const has = readUnsigned(reader);
  const set = readUnsigned(reader);
  const del = readUnsigned(reader);
  const clear = readUnsigned(reader);
  const size = readUnsigned(reader);
  return {
    ...(iterator === undefined ? {} : { iterator }),
    create,
    get,
    has,
    set,
    delete: del,
    clear,
    size,
  };
}

function writePrimitiveRuntime(
  writer: ByteWriter,
  runtime: PrimitiveRuntime,
): void {
  writeUnsigned(writer, runtime.fromNull);
  writeUnsigned(writer, runtime.isNullish);
  writeUnsigned(writer, runtime.fromUndefined);
  writeUnsigned(writer, runtime.fromNumber);
  writeUnsigned(writer, runtime.fromBoolean);
  writeUnsigned(writer, runtime.fromString);
  writeUnsigned(writer, runtime.fromOptionalNumber);
  writeUnsigned(writer, runtime.fromOptionalString);
  writeUnsigned(writer, runtime.fromOptionalBoolean);
  writeUnsigned(writer, runtime.fromOptionalBox);
  writeUnsigned(writer, runtime.readNumber);
  writeUnsigned(writer, runtime.readBoolean);
  writeUnsigned(writer, runtime.readString);
  writeUnsigned(writer, runtime.readOptionalNumber);
  writeUnsigned(writer, runtime.readOptionalString);
  writeUnsigned(writer, runtime.readOptionalBoolean);
  writeUnsigned(writer, runtime.kindOf);
  writeUnsigned(writer, runtime.truthy);
  writeUnsigned(writer, runtime.strictEqual);
  writeUnsigned(writer, runtime.canonicalKey);
  writeUnsigned(writer, runtime.canonicalOptionalNumber);
}

function readPrimitiveRuntime(reader: ByteReader): PrimitiveRuntime {
  return {
    fromNull: readUnsigned(reader),
    isNullish: readUnsigned(reader),
    fromUndefined: readUnsigned(reader),
    fromNumber: readUnsigned(reader),
    fromBoolean: readUnsigned(reader),
    fromString: readUnsigned(reader),
    fromOptionalNumber: readUnsigned(reader),
    fromOptionalString: readUnsigned(reader),
    fromOptionalBoolean: readUnsigned(reader),
    fromOptionalBox: readUnsigned(reader),
    readNumber: readUnsigned(reader),
    readBoolean: readUnsigned(reader),
    readString: readUnsigned(reader),
    readOptionalNumber: readUnsigned(reader),
    readOptionalString: readUnsigned(reader),
    readOptionalBoolean: readUnsigned(reader),
    kindOf: readUnsigned(reader),
    truthy: readUnsigned(reader),
    strictEqual: readUnsigned(reader),
    canonicalKey: readUnsigned(reader),
    canonicalOptionalNumber: readUnsigned(reader),
  };
}

function writeBigIntRuntime(writer: ByteWriter, runtime: BigIntRuntime): void {
  writeUnsigned(writer, runtime.literal);
  writeUnsigned(writer, runtime.literalInline);
  writeUnsigned(writer, runtime.binary["+"]);
  writeUnsigned(writer, runtime.binary["-"]);
  writeUnsigned(writer, runtime.binary["*"]);
  writeUnsigned(writer, runtime.binary["/"]);
  writeUnsigned(writer, runtime.binary["%"]);
  writeUnsigned(writer, runtime.binary["**"]);
  writeUnsigned(writer, runtime.binary["&"]);
  writeUnsigned(writer, runtime.binary["|"]);
  writeUnsigned(writer, runtime.binary["^"]);
  writeUnsigned(writer, runtime.binary["<<"]);
  writeUnsigned(writer, runtime.binary[">>"]);
  writeUnsigned(writer, runtime.negate);
  writeUnsigned(writer, runtime.not);
  writeUnsigned(writer, runtime.compare);
  writeUnsigned(writer, runtime.compareNumber);
  writeUnsigned(writer, runtime.equal);
  writeUnsigned(writer, runtime.truthy);
  writeUnsigned(writer, runtime.toString);
  writeUnsigned(writer, runtime.toNumber);
  writeUnsigned(writer, runtime.fromNumber);
  writeUnsigned(writer, runtime.fromBoolean);
  writeUnsigned(writer, runtime.asWidth);
  writeUnsigned(writer, runtime.toWord64);
  writeUnsigned(writer, runtime.fromWord64);
  writeUnsigned(writer, runtime.hash);
}

function readBigIntRuntime(reader: ByteReader): BigIntRuntime {
  const literal = readUnsigned(reader);
  const literalInline = readUnsigned(reader);
  const binary = {
    "+": readUnsigned(reader),
    "-": readUnsigned(reader),
    "*": readUnsigned(reader),
    "/": readUnsigned(reader),
    "%": readUnsigned(reader),
    "**": readUnsigned(reader),
    "&": readUnsigned(reader),
    "|": readUnsigned(reader),
    "^": readUnsigned(reader),
    "<<": readUnsigned(reader),
    ">>": readUnsigned(reader),
  };
  return {
    literal,
    literalInline,
    binary,
    negate: readUnsigned(reader),
    not: readUnsigned(reader),
    compare: readUnsigned(reader),
    compareNumber: readUnsigned(reader),
    equal: readUnsigned(reader),
    truthy: readUnsigned(reader),
    toString: readUnsigned(reader),
    toNumber: readUnsigned(reader),
    fromNumber: readUnsigned(reader),
    fromBoolean: readUnsigned(reader),
    asWidth: readUnsigned(reader),
    toWord64: readUnsigned(reader),
    fromWord64: readUnsigned(reader),
    hash: readUnsigned(reader),
  };
}

/** Encode shared cohort tables (signatures, collection runtimes, primitives,
 * bigints, node errors) once per prepared lowering generation. */
export function encodePreparedLoweringShared(
  shared: PreparedLoweringShared,
): Uint8Array {
  const writer = createByteWriter(
    Math.max(4096, shared.signatures.length * 12 + 1024),
  );
  writeByte(writer, preparedLoweringFormatVersion);
  writeUnsigned(writer, shared.signatures.length);
  for (const sig of shared.signatures) {
    if (sig === undefined) throw "prepared lowering signature invariant";
    writeUnsigned(writer, sig.parameters.length);
    for (const p of sig.parameters) {
      if (p === undefined) throw "prepared lowering signature param invariant";
      writeScalarType(writer, p);
    }
    writeReturnType(writer, sig.returnType);
  }
  const lists = shared.lists;
  if (lists === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeUnsigned(writer, lists.length);
    for (const item of lists) {
      if (item === undefined) throw "prepared lowering list invariant";
      writeCollectionElement(writer, item.element);
      writeByte(writer, item.erasedRecords === true ? 1 : 0);
      writeListRuntime(writer, item.runtime);
    }
  }
  const sets = shared.sets;
  if (sets === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeUnsigned(writer, sets.length);
    for (const item of sets) {
      if (item === undefined) throw "prepared lowering set invariant";
      writeCollectionElement(writer, item.element);
      writeSetRuntime(writer, item.runtime);
    }
  }
  const maps = shared.maps;
  if (maps === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeUnsigned(writer, maps.length);
    for (const item of maps) {
      if (item === undefined) throw "prepared lowering map invariant";
      writeCollectionElement(writer, item.key);
      writeCollectionElement(writer, item.value);
      writeByte(writer, item.erasedRecords === true ? 1 : 0);
      writeMapRuntime(writer, item.runtime);
    }
  }
  const prims = shared.primitives;
  if (prims === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writePrimitiveRuntime(writer, prims);
  }
  const bigs = shared.bigints;
  if (bigs === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeBigIntRuntime(writer, bigs);
  }
  writeUnsigned(writer, shared.dynamicSignatures.length);
  for (const id of shared.dynamicSignatures) {
    if (id === undefined) throw "prepared lowering dynamic sig invariant";
    writeUnsigned(writer, id);
  }
  const ne = shared.nodeErrors;
  if (ne === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeOptionalUnsigned(writer, ne.coded);
    writeOptionalUnsigned(writer, ne.type);
    writeOptionalUnsigned(writer, ne.range);
    writeOptionalUnsigned(writer, ne.system);
    writeOptionalUnsigned(writer, ne.info);
  }
  writeByte(writer, shared.generalObjectViews ? 1 : 0);
  writeOptionalUnsigned(writer, shared.sharedBlockCheck);
  return writtenBytes(writer);
}

/** Decode shared cohort tables once per worker isolate. */
export function decodePreparedLoweringShared(
  bytes: Uint8Array,
): PreparedLoweringShared {
  const reader = createByteReader(bytes);
  if (readByte(reader) !== preparedLoweringFormatVersion)
    throw "unknown prepared lowering shared version";
  const sigCount = readUnsigned(reader);
  const signatures: FunctionSignature[] = [];
  for (let i = 0; i < sigCount; i++) {
    const paramCount = readUnsigned(reader);
    const parameters: ScalarType[] = [];
    for (let j = 0; j < paramCount; j++)
      parameters.push(readScalarType(reader));
    signatures.push({ parameters, returnType: readReturnType(reader) });
  }
  let lists: ListRuntimeBinding[] | undefined;
  if (readByte(reader) === 1) {
    const count = readUnsigned(reader);
    lists = [];
    for (let i = 0; i < count; i++) {
      const element = readCollectionElement(reader);
      const erasedRecords = readByte(reader) === 1;
      const runtime = readListRuntime(reader);
      lists.push({
        element,
        runtime,
        ...(erasedRecords ? { erasedRecords: true } : {}),
      });
    }
  }
  let sets: SetRuntimeBinding[] | undefined;
  if (readByte(reader) === 1) {
    const count = readUnsigned(reader);
    sets = [];
    for (let i = 0; i < count; i++) {
      const element = readCollectionElement(reader);
      const runtime = readSetRuntime(reader);
      sets.push({ element, runtime });
    }
  }
  let maps: MapRuntimeBinding[] | undefined;
  if (readByte(reader) === 1) {
    const count = readUnsigned(reader);
    maps = [];
    for (let i = 0; i < count; i++) {
      const key = readCollectionElement(reader);
      const value = readCollectionElement(reader);
      const erasedRecords = readByte(reader) === 1;
      const runtime = readMapRuntime(reader);
      maps.push({
        key,
        value,
        runtime,
        ...(erasedRecords ? { erasedRecords: true } : {}),
      });
    }
  }
  const primitives =
    readByte(reader) === 1 ? readPrimitiveRuntime(reader) : undefined;
  const bigints =
    readByte(reader) === 1 ? readBigIntRuntime(reader) : undefined;
  const dynCount = readUnsigned(reader);
  const dynamicSignatures: number[] = [];
  for (let i = 0; i < dynCount; i++)
    dynamicSignatures.push(readUnsigned(reader));
  let nodeErrors: NodeErrorRecords | undefined;
  if (readByte(reader) === 1) {
    const coded = readOptionalUnsigned(reader);
    const type = readOptionalUnsigned(reader);
    const range = readOptionalUnsigned(reader);
    const system = readOptionalUnsigned(reader);
    const info = readOptionalUnsigned(reader);
    nodeErrors = {
      ...(coded === undefined ? {} : { coded }),
      ...(type === undefined ? {} : { type }),
      ...(range === undefined ? {} : { range }),
      ...(system === undefined ? {} : { system }),
      ...(info === undefined ? {} : { info }),
    };
  }
  const generalObjectViews = readByte(reader) === 1;
  const sharedBlockCheck = readOptionalUnsigned(reader);
  return {
    signatures,
    lists,
    sets,
    maps,
    primitives,
    bigints,
    dynamicSignatures,
    nodeErrors,
    generalObjectViews,
    sharedBlockCheck,
  };
}

// Per-entry AST node tags (statements).
const stmtBlock = 1;
const stmtVariable = 2;
const stmtReturn = 3;
const stmtExpression = 4;
const stmtIf = 5;
const stmtWhile = 6;
const stmtDoWhile = 7;
const stmtFor = 8;
const stmtForOf = 9;
const stmtSwitch = 10;
const stmtTry = 11;
const stmtThrow = 12;
const stmtLabel = 13;
const stmtBreak = 14;
const stmtContinue = 15;
const stmtEmpty = 16;
const stmtDebugger = 17;

// Per-entry AST node tags (expressions).
const exprIdentifier = 1;
const exprNumber = 2;
const exprString = 3;
const exprBoolean = 4;
const exprNull = 5;
const exprThis = 6;
const exprUnary = 7;
const exprBinary = 8;
const exprUpdate = 9;
const exprCompound = 10;
const exprAssignment = 11;
const exprConditional = 12;
const exprCall = 13;
const exprMember = 14;
const exprIndex = 15;
const exprArray = 16;
const exprObject = 17;
const exprGroup = 18;
const exprSatisfies = 19;
const exprNew = 20;
const exprSpread = 21;
const exprTemplate = 22;
const exprElision = 23;
const exprBigInt = 24;

// ExpressionInfo bitmask flags (low 22 bits).
const infoHasLocal = 1;
const infoHasCallee = 2;
const infoHasBuiltin = 4;
const infoUndefinedValue = 8;
const infoNullValue = 16;
const infoHasConstant = 32;
const infoHasFunctionTarget = 64;
const infoIndirect = 128;
const infoMethodReceiver = 256;
const infoDiscardCallResult = 512;
const infoNever = 1024;
const infoVoidValueCall = 2048;
const infoHasVoidCallResults = 4096;
const infoHasListElement = 8192;
const infoHasSetElement = 16384;
const infoHasMapKeyValue = 32768;
const infoHoleCheck = 65536;
const infoHasChainType = 131072;
const infoHasChainReceiverType = 262144;
const infoHasArraySetSource = 524288;
const infoHasBigIntRecord = 1048576;
const infoHasPropertyKey = 2097152;
const infoPrefixArityCall = 4194304;

function hasUnsupportedExpressionInfo(info: ExpressionInfo): boolean {
  return (
    info.speculative === true ||
    info.nonNullAssertion === true ||
    info.realmGlobal !== undefined ||
    info.realmInstaller !== undefined ||
    info.realmMember === true ||
    info.realmInstanceOf !== undefined ||
    info.arrayInstance !== undefined ||
    info.sharedBufferInstance === true ||
    info.sharedBufferFlow === true ||
    info.arrayReceiver !== undefined ||
    info.arrayMethod !== undefined ||
    info.dynamicObject !== undefined ||
    info.dynamicContract !== undefined ||
    info.dynamicEnrollment !== undefined ||
    info.realmArrayElementContract !== undefined ||
    info.downcast !== undefined ||
    info.cView !== undefined ||
    info.typeofFunction === true ||
    info.bigint === true ||
    info.dataViewRecord !== undefined ||
    info.dataViewElement !== undefined ||
    info.dataViewBytes !== undefined ||
    info.realmTypeof !== undefined ||
    info.generalCall !== undefined ||
    info.fixedFfiCall !== undefined ||
    info.rest !== undefined
  );
}

function writeSpan(writer: ByteWriter, span: Span): void {
  writeUnsigned(writer, span.start);
  writeUnsigned(writer, span.end);
}

function readSpan(reader: ByteReader): Span {
  const start = readUnsigned(reader);
  const end = readUnsigned(reader);
  return { start, end };
}

function hasUnsupportedRecordAccess(access: RecordAccess): boolean {
  if (access.constructorFallback !== undefined) return true;
  for (const choice of access.choices) {
    if (
      choice === undefined ||
      choice.prototype !== undefined ||
      choice.accessor !== undefined
    )
      return true;
  }
  return false;
}

function writeRecordAccess(writer: ByteWriter, access: RecordAccess): void {
  writeByte(writer, access.functionEnvironment === true ? 1 : 0);
  writeScalarType(writer, access.type);
  writeUnsigned(writer, access.choices.length);
  for (const choice of access.choices) {
    if (choice === undefined) throw "prepared lowering access choice invariant";
    writeUnsigned(writer, choice.record);
    writeUnsigned(writer, choice.field);
    writeScalarType(writer, choice.type);
    const flags =
      (choice.primitive === true ? 1 : 0) |
      (choice.initialized === true ? 2 : 0);
    writeByte(writer, flags);
  }
}

function readRecordAccess(reader: ByteReader): RecordAccess {
  const functionEnvironment = readByte(reader) === 1;
  const type = readScalarType(reader);
  const count = readUnsigned(reader);
  const choices: RecordAccessChoice[] = [];
  for (let i = 0; i < count; i++) {
    const record = readUnsigned(reader);
    const field = readUnsigned(reader);
    const choiceType = readScalarType(reader);
    const flags = readByte(reader);
    choices.push({
      record,
      field,
      type: choiceType,
      ...((flags & 1) !== 0 ? { primitive: true } : {}),
      ...((flags & 2) !== 0 ? { initialized: true } : {}),
    });
  }
  return {
    ...(functionEnvironment ? { functionEnvironment: true } : {}),
    type,
    choices,
  };
}

function writeConstructionShape(
  writer: ByteWriter,
  intern: (text: string) => number,
  shape: RecordConstructionShape,
): void {
  writeUnsigned(writer, shape.record);
  writeUnsigned(writer, shape.fields.length);
  for (const field of shape.fields) {
    if (field === undefined) throw "prepared lowering construction field";
    writeUnsigned(writer, intern(field.name));
    writeScalarType(writer, field.type);
    const flags =
      (field.optional === true ? 1 : 0) | (field.primitive === true ? 2 : 0);
    writeByte(writer, flags);
  }
}

function readConstructionShape(
  reader: ByteReader,
  strings: readonly string[],
): RecordConstructionShape {
  const record = readUnsigned(reader);
  const count = readUnsigned(reader);
  const fields: ConstructionField[] = [];
  for (let i = 0; i < count; i++) {
    const name = strings[readUnsigned(reader)] ?? "";
    const type = readScalarType(reader);
    const flags = readByte(reader);
    fields.push({
      name,
      type,
      ...((flags & 1) !== 0 ? { optional: true } : {}),
      ...((flags & 2) !== 0 ? { primitive: true } : {}),
    });
  }
  return { record, fields };
}

function writeRecordConstruction(
  writer: ByteWriter,
  intern: (text: string) => number,
  construction: RecordConstruction,
): void {
  writeConstructionShape(writer, intern, construction);
  const disc = construction.discriminant;
  if (disc === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeUnsigned(writer, intern(disc));
  }
  const variants = construction.variants;
  if (variants === undefined) {
    writeByte(writer, 0);
  } else {
    writeByte(writer, 1);
    writeUnsigned(writer, variants.length);
    for (const variant of variants) {
      if (variant === undefined) throw "prepared lowering variant invariant";
      writeConstructionShape(writer, intern, variant);
      const tag = variant.tag;
      if (tag === undefined) {
        writeByte(writer, 0);
      } else if (typeof tag === "string") {
        writeByte(writer, 1);
        writeUnsigned(writer, intern(tag));
      } else if (typeof tag === "number") {
        writeByte(writer, 2);
        writeFloat64(writer, tag);
      } else {
        writeByte(writer, tag ? 3 : 4);
      }
    }
  }
}

function readRecordConstruction(
  reader: ByteReader,
  strings: readonly string[],
): RecordConstruction {
  const shape = readConstructionShape(reader, strings);
  const discriminant =
    readByte(reader) === 1 ? (strings[readUnsigned(reader)] ?? "") : undefined;
  let variants:
    | (RecordConstructionShape & {
        readonly tag: string | number | boolean | undefined;
      })[]
    | undefined;
  if (readByte(reader) === 1) {
    const count = readUnsigned(reader);
    variants = [];
    for (let i = 0; i < count; i++) {
      const vShape = readConstructionShape(reader, strings);
      const tagKind = readByte(reader);
      let tag: string | number | boolean | undefined;
      if (tagKind === 0) tag = undefined;
      else if (tagKind === 1) tag = strings[readUnsigned(reader)] ?? "";
      else if (tagKind === 2) tag = readFloat64(reader);
      else if (tagKind === 3) tag = true;
      else if (tagKind === 4) tag = false;
      else throw "prepared lowering variant tag decode";
      variants.push({ ...vShape, tag });
    }
  }
  return {
    ...shape,
    ...(discriminant === undefined ? {} : { discriminant }),
    ...(variants === undefined ? {} : { variants }),
  };
}

/** Encode one already-prepared ordinary typed entry into `outWriter`. Returns
 * `false` (leaving `outWriter.length` unchanged) if any AST construct, side
 * table, or encoded byte size falls outside the verified compact pilot
 * envelope so the caller can leave the entry serial in its reserved slot. */
export function encodePreparedLoweringEntry(
  outWriter: ByteWriter,
  input: PreparedLoweringEntryInput,
  maxBytes: number = defaultMaxPreparedBodyBytes,
): boolean {
  const fn = input.fn;
  if (fn.bindingPrologue !== undefined) return false;
  const iterLocals = fn.bindingIterationLocals;
  if (iterLocals !== undefined) {
    let hasIterLocals = false;
    iterLocals.forEach((_v, _k): void => {
      hasIterLocals = true;
    });
    if (hasIterLocals) return false;
  }
  const bindingInits = fn.bindingInitializations;
  const owned = input.owned;
  if (
    owned !== undefined &&
    ((owned.classes !== undefined && owned.classes.length > 0) ||
      owned.constructorContext !== undefined)
  )
    return false;
  const records = input.records;
  if (records !== undefined) {
    let unsupportedRec = false;
    const ctors = records.constructors;
    if (ctors !== undefined)
      ctors.forEach((_v, _k): void => {
        unsupportedRec = true;
      });
    const instTests = records.classInstanceTests;
    if (!unsupportedRec && instTests !== undefined)
      instTests.forEach((_v, _k): void => {
        unsupportedRec = true;
      });
    const privAcc = records.privateAccesses;
    if (!unsupportedRec && privAcc !== undefined)
      privAcc.forEach((_v, _k): void => {
        unsupportedRec = true;
      });
    const privBrand = records.privateBrandChecks;
    if (!unsupportedRec && privBrand !== undefined)
      privBrand.forEach((_v, _k): void => {
        unsupportedRec = true;
      });
    const finAcc = records.finiteAccesses;
    if (!unsupportedRec && finAcc !== undefined)
      finAcc.forEach((_v, _k): void => {
        unsupportedRec = true;
      });
    if (unsupportedRec) return false;
  }

  const stringIndex = new Map<string, number>();
  const strings: string[] = [];
  function intern(text: string): number {
    const existing = stringIndex.get(text);
    if (existing !== undefined) return existing;
    const id = strings.length;
    strings.push(text);
    stringIndex.set(text, id);
    return id;
  }

  const exprIds = new Map<Span, number>();
  const stmtIds = new Map<Span, number>();
  const declIds = new Map<Span, number>();
  const switchStmts: Statement[] = [];
  const switchStmtIds: number[] = [];
  let nextExprId = 0;
  let nextStmtId = 0;
  let nextDeclId = 0;

  const body = createByteWriter(2048);

  function writeParam(param: Parameter): boolean {
    if (
      param.kind === "pattern-parameter" ||
      bindingInits?.get(param) !== undefined
    )
      return false;
    const id = nextDeclId++;
    declIds.set(param, id);
    writeSpan(body, param);
    writeUnsigned(body, intern(param.name));
    const init = param.initializer;
    const flags =
      (param.rest === true ? 1 : 0) |
      (param.optional === true ? 2 : 0) |
      (init !== undefined ? 4 : 0);
    writeByte(body, flags);
    if (init !== undefined) {
      if (!writeExpr(init)) return false;
    }
    return true;
  }

  function writeBinding(binding: Binding): boolean {
    if (bindingInits?.get(binding) !== undefined) return false;
    const id = nextDeclId++;
    declIds.set(binding, id);
    writeSpan(body, binding);
    writeUnsigned(body, intern(binding.name));
    const init = binding.initializer;
    const flags =
      (binding.capture === "reference"
        ? 1
        : binding.capture === "value"
          ? 2
          : 0) | (init !== undefined ? 4 : 0);
    writeByte(body, flags);
    if (init !== undefined) {
      if (!writeExpr(init)) return false;
    }
    return true;
  }

  function writeExpr(expr: Expression): boolean {
    if (body.length > maxBytes || bindingInits?.get(expr) !== undefined)
      return false;
    const id = nextExprId++;
    exprIds.set(expr, id);
    switch (expr.kind) {
      case "identifier":
        writeByte(body, exprIdentifier);
        writeSpan(body, expr);
        writeUnsigned(body, intern(expr.name));
        return true;
      case "number":
        writeByte(body, exprNumber);
        writeSpan(body, expr);
        writeFloat64(body, expr.value);
        writeUnsigned(body, intern(expr.raw));
        return true;
      case "bigint":
        writeByte(body, exprBigInt);
        writeSpan(body, expr);
        writeUnsigned(body, intern(expr.value));
        writeUnsigned(body, intern(expr.raw));
        return true;
      case "string":
        writeByte(body, exprString);
        writeSpan(body, expr);
        writeUnsigned(body, intern(expr.value));
        writeByte(body, expr.template === true ? 1 : 0);
        return true;
      case "boolean":
        writeByte(body, exprBoolean);
        writeSpan(body, expr);
        writeByte(body, expr.value ? 1 : 0);
        return true;
      case "null":
        writeByte(body, exprNull);
        writeSpan(body, expr);
        return true;
      case "this":
        writeByte(body, exprThis);
        writeSpan(body, expr);
        return true;
      case "elision":
        writeByte(body, exprElision);
        writeSpan(body, expr);
        return true;
      case "spread":
        writeByte(body, exprSpread);
        writeSpan(body, expr);
        return writeExpr(expr.value);
      case "unary":
        writeByte(body, exprUnary);
        writeSpan(body, expr);
        writeByte(body, expr.generalTag === true ? 1 : 0);
        writeUnsigned(body, intern(expr.operator));
        return writeExpr(expr.operand);
      case "binary":
        writeByte(body, exprBinary);
        writeSpan(body, expr);
        writeUnsigned(body, intern(expr.operator));
        return writeExpr(expr.left) && writeExpr(expr.right);
      case "update":
        writeByte(body, exprUpdate);
        writeSpan(body, expr);
        writeByte(
          body,
          (expr.operator === "++" ? 1 : 0) | (expr.prefix ? 2 : 0),
        );
        return writeExpr(expr.target);
      case "compound":
        writeByte(body, exprCompound);
        writeSpan(body, expr);
        writeUnsigned(body, intern(expr.operator));
        return writeExpr(expr.target) && writeExpr(expr.value);
      case "assignment":
        writeByte(body, exprAssignment);
        writeSpan(body, expr);
        return writeExpr(expr.target) && writeExpr(expr.value);
      case "conditional":
        writeByte(body, exprConditional);
        writeSpan(body, expr);
        return (
          writeExpr(expr.test) &&
          writeExpr(expr.consequent) &&
          writeExpr(expr.alternate)
        );
      case "call": {
        if (
          expr.scriptCall === true ||
          expr.scriptTail === true ||
          expr.scriptArgument !== undefined
        )
          return false;
        writeByte(body, exprCall);
        writeSpan(body, expr);
        writeByte(body, expr.optional === true ? 1 : 0);
        if (!writeExpr(expr.callee)) return false;
        writeUnsigned(body, expr.arguments.length);
        for (const arg of expr.arguments) {
          if (arg === undefined || !writeExpr(arg)) return false;
        }
        return true;
      }
      case "new": {
        writeByte(body, exprNew);
        writeSpan(body, expr);
        if (!writeExpr(expr.callee)) return false;
        writeUnsigned(body, expr.arguments.length);
        for (const arg of expr.arguments) {
          if (arg === undefined || !writeExpr(arg)) return false;
        }
        return true;
      }
      case "member": {
        if (expr.private === true) return false;
        writeByte(body, exprMember);
        writeSpan(body, expr);
        writeByte(body, expr.optional === true ? 1 : 0);
        writeUnsigned(body, intern(expr.property));
        return writeExpr(expr.object);
      }
      case "index":
        writeByte(body, exprIndex);
        writeSpan(body, expr);
        writeByte(body, expr.optional === true ? 1 : 0);
        return writeExpr(expr.object) && writeExpr(expr.index);
      case "array":
        writeByte(body, exprArray);
        writeSpan(body, expr);
        writeUnsigned(body, expr.elements.length);
        for (const el of expr.elements) {
          if (el === undefined || !writeExpr(el)) return false;
        }
        return true;
      case "object": {
        writeByte(body, exprObject);
        writeSpan(body, expr);
        writeUnsigned(body, expr.properties.length);
        for (const prop of expr.properties) {
          if (prop === undefined) return false;
          if (prop.kind === "spread") {
            writeByte(body, 1);
            writeSpan(body, prop);
            if (!writeExpr(prop.value)) return false;
          } else {
            if (
              prop.keyExpression !== undefined ||
              prop.prototypeSetter === true ||
              prop.accessor !== undefined ||
              prop.computed === true ||
              prop.method === true
            )
              return false;
            writeByte(body, 0);
            writeSpan(body, prop);
            writeUnsigned(body, intern(prop.name));
            writeByte(body, prop.shorthand ? 1 : 0);
            if (!writeExpr(prop.value)) return false;
          }
        }
        return true;
      }
      case "group":
        writeByte(body, exprGroup);
        writeSpan(body, expr);
        return writeExpr(expr.expression);
      case "satisfies":
        writeByte(body, exprSatisfies);
        writeSpan(body, expr);
        writeByte(
          body,
          expr.assertion === "as" ? 1 : expr.assertion === "non-null" ? 2 : 0,
        );
        return writeExpr(expr.expression);
      case "template-expression": {
        writeByte(body, exprTemplate);
        writeSpan(body, expr);
        writeUnsigned(body, expr.parts.length);
        for (const part of expr.parts) {
          if (part === undefined) {
            writeByte(body, 0);
          } else {
            writeByte(body, 1);
            writeUnsigned(body, intern(part));
          }
        }
        writeUnsigned(body, expr.raw.length);
        for (const rawPart of expr.raw) {
          if (rawPart === undefined) return false;
          writeUnsigned(body, intern(rawPart));
        }
        writeUnsigned(body, expr.substitutions.length);
        for (const sub of expr.substitutions) {
          if (sub === undefined || !writeExpr(sub)) return false;
        }
        return true;
      }
      default:
        return false;
    }
  }

  function writeBlock(block: BlockStatement): boolean {
    const id = nextStmtId++;
    stmtIds.set(block, id);
    writeSpan(body, block);
    writeUnsigned(body, block.statements.length);
    for (const child of block.statements) {
      if (child === undefined || !writeStmt(child)) return false;
    }
    return true;
  }

  function writeStmt(stmt: Statement): boolean {
    if (body.length > maxBytes) return false;
    switch (stmt.kind) {
      case "block":
        writeByte(body, stmtBlock);
        return writeBlock(stmt);
      case "variable": {
        if (stmt.disposal !== undefined) return false;
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtVariable);
        writeSpan(body, stmt);
        const modeCode =
          stmt.mode === "const" ? 0 : stmt.mode === "let" ? 1 : 2;
        writeByte(body, modeCode | (stmt.exported ? 4 : 0));
        writeUnsigned(body, stmt.declarations.length);
        for (const decl of stmt.declarations) {
          if (
            decl === undefined ||
            decl.kind === "object-binding" ||
            decl.kind === "array-binding"
          )
            return false;
          if (!writeBinding(decl)) return false;
        }
        return true;
      }
      case "return": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtReturn);
        writeSpan(body, stmt);
        const expr = stmt.expression;
        if (expr === undefined) {
          writeByte(body, 0);
          return true;
        }
        writeByte(body, 1);
        return writeExpr(expr);
      }
      case "expression": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtExpression);
        writeSpan(body, stmt);
        return writeExpr(stmt.expression);
      }
      case "if": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtIf);
        writeSpan(body, stmt);
        const alt = stmt.alternate;
        writeByte(body, alt !== undefined ? 1 : 0);
        if (!writeExpr(stmt.test) || !writeStmt(stmt.consequent)) return false;
        if (alt !== undefined && !writeStmt(alt)) return false;
        return true;
      }
      case "while": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtWhile);
        writeSpan(body, stmt);
        return writeExpr(stmt.test) && writeStmt(stmt.body);
      }
      case "do-while": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtDoWhile);
        writeSpan(body, stmt);
        return writeExpr(stmt.test) && writeStmt(stmt.body);
      }
      case "for": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtFor);
        writeSpan(body, stmt);
        const init = stmt.initializer;
        const test = stmt.test;
        const update = stmt.update;
        const flags =
          (init !== undefined ? 1 : 0) |
          (test !== undefined ? 2 : 0) |
          (update !== undefined ? 4 : 0);
        writeByte(body, flags);
        if (init !== undefined && !writeStmt(init)) return false;
        if (test !== undefined && !writeExpr(test)) return false;
        if (update !== undefined && !writeExpr(update)) return false;
        return writeStmt(stmt.body);
      }
      case "for-of": {
        if (stmt.await === true || stmt.disposal !== undefined) return false;
        const binding = stmt.binding;
        if (
          binding.kind === "object-binding" ||
          binding.kind === "array-binding"
        )
          return false;
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtForOf);
        writeSpan(body, stmt);
        writeByte(
          body,
          stmt.mode === "const" ? 0 : stmt.mode === "let" ? 1 : 2,
        );
        return (
          writeBinding(binding) &&
          writeExpr(stmt.iterable) &&
          writeStmt(stmt.body)
        );
      }
      case "switch": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        switchStmts.push(stmt);
        switchStmtIds.push(id);
        writeByte(body, stmtSwitch);
        writeSpan(body, stmt);
        if (!writeExpr(stmt.expression)) return false;
        writeUnsigned(body, stmt.clauses.length);
        for (const clause of stmt.clauses) {
          if (clause === undefined) return false;
          writeSpan(body, clause);
          const cTest = clause.test;
          if (cTest === undefined) {
            writeByte(body, 0);
          } else {
            writeByte(body, 1);
            if (!writeExpr(cTest)) return false;
          }
          writeUnsigned(body, clause.statements.length);
          for (const child of clause.statements) {
            if (child === undefined || !writeStmt(child)) return false;
          }
        }
        return true;
      }
      case "try": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtTry);
        writeSpan(body, stmt);
        const handler = stmt.handler;
        const finalizer = stmt.finalizer;
        const flags =
          (handler !== undefined ? 1 : 0) | (finalizer !== undefined ? 2 : 0);
        writeByte(body, flags);
        if (!writeBlock(stmt.body)) return false;
        if (handler !== undefined) {
          writeSpan(body, handler);
          const hb = handler.binding;
          if (hb === undefined) {
            writeByte(body, 0);
          } else if (
            hb.kind === "object-binding" ||
            hb.kind === "array-binding"
          ) {
            return false;
          } else {
            writeByte(body, 1);
            if (!writeBinding(hb)) return false;
          }
          if (!writeBlock(handler.body)) return false;
        }
        if (finalizer !== undefined && !writeBlock(finalizer)) return false;
        return true;
      }
      case "throw": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtThrow);
        writeSpan(body, stmt);
        return writeExpr(stmt.expression);
      }
      case "label": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtLabel);
        writeSpan(body, stmt);
        writeUnsigned(body, intern(stmt.name));
        return writeStmt(stmt.body);
      }
      case "break": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtBreak);
        writeSpan(body, stmt);
        const lbl = stmt.label;
        if (lbl === undefined) {
          writeByte(body, 0);
        } else {
          writeByte(body, 1);
          writeUnsigned(body, intern(lbl));
        }
        return true;
      }
      case "continue": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtContinue);
        writeSpan(body, stmt);
        const lbl = stmt.label;
        if (lbl === undefined) {
          writeByte(body, 0);
        } else {
          writeByte(body, 1);
          writeUnsigned(body, intern(lbl));
        }
        return true;
      }
      case "empty": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtEmpty);
        writeSpan(body, stmt);
        return true;
      }
      case "debugger": {
        const id = nextStmtId++;
        stmtIds.set(stmt, id);
        writeByte(body, stmtDebugger);
        writeSpan(body, stmt);
        return true;
      }
      default:
        return false;
    }
  }

  // 1. Encode function header, parameters, and body AST.
  writeUnsigned(body, fn.id);
  writeUnsigned(body, input.signatureCount);
  writeUnsigned(body, intern(fn.node.name));
  writeSpan(body, fn.node);
  const recvLocal = fn.receiverLocal;
  const fnFlags =
    (fn.node.exported ? 1 : 0) |
    (fn.receiver === true ? 2 : 0) |
    (fn.receiverReference === true ? 4 : 0) |
    (recvLocal !== undefined ? 8 : 0);
  writeByte(body, fnFlags);
  if (recvLocal !== undefined) writeUnsigned(body, recvLocal);
  writeReturnType(body, fn.returnType);
  writeUnsigned(body, fn.parameters.length);
  for (const pType of fn.parameters) {
    if (pType === undefined) return false;
    writeScalarType(body, pType);
  }
  writeUnsigned(body, fn.locals.length);
  for (const local of fn.locals) {
    if (local === undefined) return false;
    writeUnsigned(body, local.id);
    writeUnsigned(body, intern(local.name));
    writeScalarType(body, local.type);
    const dispName = local.displayName;
    const lFlags =
      (local.hoisted === true ? 1 : 0) |
      (local.mutable ? 2 : 0) |
      (local.parameter ? 4 : 0) |
      (dispName !== undefined ? 8 : 0);
    writeByte(body, lFlags);
    if (dispName !== undefined) writeUnsigned(body, intern(dispName));
    writeSpan(body, local.span);
  }
  writeUnsigned(body, fn.node.parameters.length);
  for (const param of fn.node.parameters) {
    if (param === undefined || !writeParam(param)) return false;
  }
  if (!writeStmt(fn.node.body)) return false;
  if (body.length > maxBytes) return false;

  // 2. Encode declarations side table in exact iteration order.
  const declRows: number[] = [];
  let declValid = true;
  fn.declarations.forEach((local: Local, node: Binding | Parameter): void => {
    if (!declValid) return;
    const declId = declIds.get(node);
    if (declId === undefined) {
      declValid = false;
      return;
    }
    declRows.push(declId, local.id);
  });
  if (!declValid) return false;
  writeUnsigned(body, declRows.length / 2);
  for (let i = 0; i < declRows.length; i += 2) {
    writeUnsigned(body, declRows[i] ?? 0);
    writeUnsigned(body, declRows[i + 1] ?? 0);
  }

  // 3. Encode expressions side table in exact iteration order.
  const exprNodes: Expression[] = [];
  const exprInfos: ExpressionInfo[] = [];
  let exprValid = true;
  fn.expressions.forEach((info: ExpressionInfo, node: Expression): void => {
    if (!exprValid) return;
    if (!exprIds.has(node) || hasUnsupportedExpressionInfo(info)) {
      exprValid = false;
      return;
    }
    exprNodes.push(node);
    exprInfos.push(info);
  });
  if (!exprValid) return false;
  const builtins = allExpressionBuiltins();
  writeUnsigned(body, exprNodes.length);
  for (let i = 0; i < exprNodes.length; i++) {
    const node = exprNodes[i];
    const info = exprInfos[i];
    if (node === undefined || info === undefined) return false;
    const exprId = exprIds.get(node);
    if (exprId === undefined) return false;
    writeUnsigned(body, exprId);
    writeReturnType(body, info.type);
    const iLocal = info.local;
    const iCallee = info.callee;
    const iBuiltin = info.builtin;
    const iConstant = info.constant;
    const iFnTarget = info.functionTarget;
    const iVoidResults = info.voidCallResults;
    const iListEl = info.listElement;
    const iSetEl = info.setElement;
    const iMapKey = info.mapKey;
    const iMapValue = info.mapValue;
    const iChainType = info.chainType;
    const iChainRecv = info.chainReceiverType;
    const iArrSetSrc = info.arraySetSource;
    const iBigIntRec = info.bigIntRecord;
    const iPropKey = info.propertyKey;
    let mask = 0;
    if (iLocal !== undefined) mask |= infoHasLocal;
    if (iCallee !== undefined) mask |= infoHasCallee;
    if (iBuiltin !== undefined) mask |= infoHasBuiltin;
    if (info.undefinedValue === true) mask |= infoUndefinedValue;
    if (info.nullValue === true) mask |= infoNullValue;
    if (iConstant !== undefined) mask |= infoHasConstant;
    if (iFnTarget !== undefined) mask |= infoHasFunctionTarget;
    if (info.indirect === true) mask |= infoIndirect;
    if (info.methodReceiver === true) mask |= infoMethodReceiver;
    if (info.discardCallResult === true) mask |= infoDiscardCallResult;
    if (info.prefixArityCall === true) mask |= infoPrefixArityCall;
    if (info.never === true) mask |= infoNever;
    if (info.voidValueCall === true) mask |= infoVoidValueCall;
    if (iVoidResults !== undefined) mask |= infoHasVoidCallResults;
    if (iListEl !== undefined) mask |= infoHasListElement;
    if (iSetEl !== undefined) mask |= infoHasSetElement;
    if (iMapKey !== undefined || iMapValue !== undefined)
      mask |= infoHasMapKeyValue;
    if (info.holeCheck === true) mask |= infoHoleCheck;
    if (iChainType !== undefined) mask |= infoHasChainType;
    if (iChainRecv !== undefined) mask |= infoHasChainReceiverType;
    if (iArrSetSrc !== undefined) mask |= infoHasArraySetSource;
    if (iBigIntRec !== undefined) mask |= infoHasBigIntRecord;
    if (iPropKey !== undefined) mask |= infoHasPropertyKey;
    writeUnsigned(body, mask);
    if (iLocal !== undefined) writeUnsigned(body, iLocal);
    if (iCallee !== undefined) writeUnsigned(body, iCallee);
    if (iBuiltin !== undefined) {
      const bCode = expressionBuiltinCode(iBuiltin, builtins);
      if (bCode < 0) return false;
      writeUnsigned(body, bCode);
    }
    if (iConstant !== undefined) {
      if (typeof iConstant === "number") {
        writeByte(body, 0);
        writeFloat64(body, iConstant);
      } else if (typeof iConstant === "boolean") {
        writeByte(body, iConstant ? 1 : 2);
      } else {
        writeByte(body, 3);
        writeUnsigned(body, intern(iConstant));
      }
    }
    if (iFnTarget !== undefined) writeUnsigned(body, iFnTarget);
    if (iVoidResults !== undefined) {
      writeUnsigned(body, iVoidResults.length);
      for (const r of iVoidResults) {
        if (r === undefined) return false;
        writeUnsigned(body, r);
      }
    }
    if (iListEl !== undefined) writeCollectionElement(body, iListEl);
    if (iSetEl !== undefined) writeCollectionElement(body, iSetEl);
    if (iMapKey !== undefined || iMapValue !== undefined) {
      writeOptionalCollectionElement(body, iMapKey);
      writeOptionalCollectionElement(body, iMapValue);
    }
    if (iChainType !== undefined) writeReturnType(body, iChainType);
    if (iChainRecv !== undefined) writeScalarType(body, iChainRecv);
    if (iArrSetSrc !== undefined) {
      const code = nativeTypedArrayCode(iArrSetSrc);
      if (code < 0) return false;
      writeByte(body, code);
    }
    if (iBigIntRec !== undefined) writeUnsigned(body, iBigIntRec);
    if (iPropKey !== undefined) writeUnsigned(body, intern(iPropKey));
    if (body.length > maxBytes) return false;
  }

  // 4. Encode exhaustiveSwitches subset for statements in this function.
  const exhaustiveIds: number[] = [];
  const exSet = fn.exhaustiveSwitches;
  if (exSet !== undefined) {
    for (let i = 0; i < switchStmts.length; i++) {
      const sw = switchStmts[i];
      const swId = switchStmtIds[i];
      if (sw !== undefined && swId !== undefined && exSet.has(sw))
        exhaustiveIds.push(swId);
    }
  }
  writeUnsigned(body, exhaustiveIds.length);
  for (const sid of exhaustiveIds) writeUnsigned(body, sid);

  // 5. Encode RecordOperations (constructions, accesses, spreads).
  if (records === undefined) {
    writeByte(body, 0);
  } else {
    writeByte(body, 1);
    const conExprIds: number[] = [];
    const conValues: RecordConstruction[] = [];
    let recValid = true;
    records.constructions.forEach(
      (c: RecordConstruction, expr: Expression): void => {
        if (!recValid) return;
        const eid = exprIds.get(expr);
        if (eid === undefined) {
          recValid = false;
          return;
        }
        conExprIds.push(eid);
        conValues.push(c);
      },
    );
    if (!recValid) return false;
    writeUnsigned(body, conExprIds.length);
    for (let i = 0; i < conExprIds.length; i++) {
      const val = conValues[i];
      if (val === undefined) return false;
      writeUnsigned(body, conExprIds[i] ?? 0);
      writeRecordConstruction(body, intern, val);
    }

    const accExprIds: number[] = [];
    const accValues: RecordAccess[] = [];
    records.accesses.forEach((a: RecordAccess, expr: Expression): void => {
      if (!recValid) return;
      const eid = exprIds.get(expr);
      if (eid === undefined || hasUnsupportedRecordAccess(a)) {
        recValid = false;
        return;
      }
      accExprIds.push(eid);
      accValues.push(a);
    });
    if (!recValid) return false;
    writeUnsigned(body, accExprIds.length);
    for (let i = 0; i < accExprIds.length; i++) {
      const val = accValues[i];
      if (val === undefined) return false;
      writeUnsigned(body, accExprIds[i] ?? 0);
      writeRecordAccess(body, val);
    }

    const spreadMap = records.spreads;
    if (spreadMap === undefined || spreadMap.size === 0) {
      writeUnsigned(body, 0);
    } else {
      writeUnsigned(body, spreadMap.size);
      for (const [expr, rows] of spreadMap) {
        const eid = exprIds.get(expr);
        if (eid === undefined) return false;
        writeUnsigned(body, eid);
        writeUnsigned(body, rows.length);
        for (const row of rows) {
          if (row === undefined || hasUnsupportedRecordAccess(row.access))
            return false;
          writeUnsigned(body, intern(row.name));
          writeByte(body, row.alwaysPresent ? 1 : 0);
          writeRecordAccess(body, row.access);
        }
      }
    }

    const discExprIds: number[] = [];
    const discValues: DiscriminantDispatch[] = [];
    const discMap = records.discriminants;
    if (discMap !== undefined) {
      discMap.forEach((d: DiscriminantDispatch, expr: Expression): void => {
        if (!recValid) return;
        const eid = exprIds.get(expr);
        if (eid === undefined) {
          recValid = false;
          return;
        }
        discExprIds.push(eid);
        discValues.push(d);
      });
    }
    if (!recValid) return false;
    writeUnsigned(body, discExprIds.length);
    for (let i = 0; i < discExprIds.length; i++) {
      const val = discValues[i];
      if (val === undefined) return false;
      writeUnsigned(body, discExprIds[i] ?? 0);
      writeByte(body, val.complete ? 1 : 0);
      writeUnsigned(body, val.cases.length);
      for (const c of val.cases) {
        if (c === undefined) return false;
        const cv = c.value;
        if (typeof cv === "string") {
          writeByte(body, 1);
          writeUnsigned(body, intern(cv));
        } else if (typeof cv === "number") {
          writeByte(body, 2);
          writeFloat64(body, cv);
        } else {
          writeByte(body, 3);
          writeByte(body, cv ? 1 : 0);
        }
        writeUnsigned(body, c.records.length);
        for (let j = 0; j < c.records.length; j++) {
          writeUnsigned(body, c.records[j] ?? 0);
          writeUnsigned(body, c.fields[j] ?? 0);
        }
      }
      writeUnsigned(body, val.shared.length);
      for (const g of val.shared) {
        if (g === undefined) return false;
        writeUnsigned(body, g.record);
        writeUnsigned(body, g.field);
        writeScalarType(body, g.type);
        writeUnsigned(body, g.values.length);
        for (const gv of g.values) {
          if (gv === undefined) return false;
          if (typeof gv === "string") {
            writeByte(body, 1);
            writeUnsigned(body, intern(gv));
          } else if (typeof gv === "number") {
            writeByte(body, 2);
            writeFloat64(body, gv);
          } else {
            writeByte(body, 3);
            writeByte(body, gv ? 1 : 0);
          }
        }
      }
    }
  }
  if (body.length > maxBytes) return false;

  // 6. Encode OwnedEnvironmentPlan (preserving exact Span reference identity,
  // including shared external spans such as erased hoisted function declarations).
  const externalSpanIds = new Map<Span, number>();
  const externalSpans: Span[] = [];
  function registerExternalSpan(span: Span | undefined): void {
    if (
      span === undefined ||
      stmtIds.has(span) ||
      declIds.has(span) ||
      exprIds.has(span) ||
      externalSpanIds.has(span)
    )
      return;
    externalSpanIds.set(span, externalSpans.length);
    externalSpans.push(span);
  }
  function writeSpanRef(span: Span | undefined): void {
    if (span === undefined) {
      writeByte(body, 0);
      return;
    }
    const sid = stmtIds.get(span);
    if (sid !== undefined) {
      writeByte(body, 1);
      writeUnsigned(body, sid);
      return;
    }
    const did = declIds.get(span);
    if (did !== undefined) {
      writeByte(body, 2);
      writeUnsigned(body, did);
      return;
    }
    const eid = exprIds.get(span);
    if (eid !== undefined) {
      writeByte(body, 3);
      writeUnsigned(body, eid);
      return;
    }
    const xid = externalSpanIds.get(span);
    if (xid === undefined) throw "prepared lowering external span invariant";
    writeByte(body, 4);
    writeUnsigned(body, xid);
  }

  if (owned === undefined) {
    writeByte(body, 0);
  } else {
    const hoisted = owned.hoisted ?? [];
    for (const h of hoisted) {
      if (h === undefined) return false;
      registerExternalSpan(h.scope);
      registerExternalSpan(h.declaration);
      registerExternalSpan(h.after);
    }
    for (const cell of owned.cells) {
      if (cell === undefined) return false;
      registerExternalSpan(cell.scope);
      registerExternalSpan(cell.declaration);
    }
    writeByte(body, 1);
    writeUnsigned(body, externalSpans.length);
    for (const ext of externalSpans) {
      if (ext === undefined) return false;
      writeSpan(body, ext);
    }
    writeOptionalUnsigned(body, owned.record);
    writeUnsigned(body, hoisted.length);
    for (const h of hoisted) {
      if (h === undefined) return false;
      writeUnsigned(body, h.local);
      writeUnsigned(body, h.target);
      writeSpanRef(h.scope);
      writeSpanRef(h.declaration);
      writeSpanRef(h.after);
    }
    writeUnsigned(body, owned.cells.length);
    for (const cell of owned.cells) {
      if (cell === undefined) return false;
      writeUnsigned(body, cell.local);
      writeUnsigned(body, cell.record);
      const cFlags =
        (cell.byValue === true ? 1 : 0) | (cell.perIteration === true ? 2 : 0);
      writeByte(body, cFlags);
      writeOptionalUnsigned(body, cell.incoming);
      writeSpanRef(cell.scope);
      writeSpanRef(cell.declaration);
    }
    writeUnsigned(body, owned.constructors.size);
    for (const [target, ctor] of owned.constructors) {
      writeUnsigned(body, target);
      writeUnsigned(body, ctor.record);
      writeUnsigned(body, ctor.locals.length);
      for (const loc of ctor.locals) {
        if (loc === undefined) return false;
        writeUnsigned(body, loc);
      }
    }
  }

  // Finalize: emit string table + body payload into outWriter within maxBytes.
  const checkpoint = outWriter.length;
  writeUnsigned(outWriter, strings.length);
  for (const s of strings) {
    if (s === undefined) {
      outWriter.length = checkpoint;
      return false;
    }
    writeString(outWriter, s);
  }
  const bodySlice = body.bytes.subarray(0, body.length);
  if (outWriter.length - checkpoint + bodySlice.length > maxBytes) {
    outWriter.length = checkpoint;
    return false;
  }
  const needed = outWriter.length + bodySlice.length;
  if (needed > outWriter.bytes.length) {
    let capacity = outWriter.bytes.length * 2;
    while (capacity < needed) capacity *= 2;
    const grown = new Uint8Array(capacity);
    grown.set(outWriter.bytes.subarray(0, outWriter.length));
    outWriter.bytes = grown;
  }
  outWriter.bytes.set(bodySlice, outWriter.length);
  outWriter.length += bodySlice.length;
  return true;
}

/** Decode one prepared entry back into exact `CheckedFunction`, `RecordOperations`,
 * `OwnedEnvironmentPlan`, and frozen `signatureCount` with preserved object
 * identity and iteration order. */
export function decodePreparedLoweringEntry(
  bytes: Uint8Array,
  start: number,
  end: number,
): PreparedLoweringEntryInput {
  const reader = createByteReader(bytes, start, end);
  const strCount = readUnsigned(reader);
  const strings: string[] = [];
  for (let i = 0; i < strCount; i++) strings.push(readString(reader));

  const exprs: (Expression | undefined)[] = [];
  const stmts: (Statement | undefined)[] = [];
  const decls: (Binding | Parameter | undefined)[] = [];

  function str(): string {
    return strings[readUnsigned(reader)] ?? "";
  }

  function readParam(): IdentifierParameter {
    const idx = decls.length;
    decls.push(undefined);
    const sp = readSpan(reader);
    const name = str();
    const flags = readByte(reader);
    const initializer = (flags & 4) !== 0 ? readExpr() : undefined;
    const param: IdentifierParameter = {
      start: sp.start,
      end: sp.end,
      name,
      type: undefined,
      ...((flags & 1) !== 0 ? { rest: true } : {}),
      ...((flags & 2) !== 0 ? { optional: true } : {}),
      ...(initializer === undefined ? {} : { initializer }),
    };
    decls[idx] = param;
    return param;
  }

  function readBinding(): Binding {
    const idx = decls.length;
    decls.push(undefined);
    const sp = readSpan(reader);
    const name = str();
    const flags = readByte(reader);
    const captureTag = flags & 3;
    const initializer = (flags & 4) !== 0 ? readExpr() : undefined;
    const capture: "reference" | "value" | undefined =
      captureTag === 1 ? "reference" : captureTag === 2 ? "value" : undefined;
    const binding: Binding = {
      start: sp.start,
      end: sp.end,
      ...(capture === undefined ? {} : { capture }),
      name,
      type: undefined,
      initializer,
    };
    decls[idx] = binding;
    return binding;
  }

  function readExpr(): Expression {
    const idx = exprs.length;
    exprs.push(undefined);
    const tag = readByte(reader);
    const sp = readSpan(reader);
    let node: Expression;
    switch (tag) {
      case exprIdentifier:
        node = {
          start: sp.start,
          end: sp.end,
          kind: "identifier",
          name: str(),
        };
        break;
      case exprNumber: {
        const value = readFloat64(reader);
        const raw = str();
        node = { start: sp.start, end: sp.end, kind: "number", value, raw };
        break;
      }
      case exprBigInt: {
        const value = str();
        const raw = str();
        node = { start: sp.start, end: sp.end, kind: "bigint", value, raw };
        break;
      }
      case exprString: {
        const value = str();
        const template = readByte(reader) === 1;
        node = template
          ? {
              start: sp.start,
              end: sp.end,
              kind: "string",
              value,
              template: true,
            }
          : { start: sp.start, end: sp.end, kind: "string", value };
        break;
      }
      case exprBoolean:
        node = {
          start: sp.start,
          end: sp.end,
          kind: "boolean",
          value: readByte(reader) === 1,
        };
        break;
      case exprNull:
        node = { start: sp.start, end: sp.end, kind: "null" };
        break;
      case exprThis:
        node = { start: sp.start, end: sp.end, kind: "this" };
        break;
      case exprElision:
        node = { start: sp.start, end: sp.end, kind: "elision" };
        break;
      case exprSpread:
        node = {
          start: sp.start,
          end: sp.end,
          kind: "spread",
          value: readExpr(),
        };
        break;
      case exprUnary: {
        const generalTag = readByte(reader) === 1;
        const operator = str();
        const operand = readExpr();
        node = generalTag
          ? {
              start: sp.start,
              end: sp.end,
              kind: "unary",
              generalTag: true,
              operator,
              operand,
            }
          : { start: sp.start, end: sp.end, kind: "unary", operator, operand };
        break;
      }
      case exprBinary: {
        const operator = str();
        const left = readExpr();
        const right = readExpr();
        node = {
          start: sp.start,
          end: sp.end,
          kind: "binary",
          operator,
          left,
          right,
        };
        break;
      }
      case exprUpdate: {
        const flags = readByte(reader);
        const target = readExpr();
        node = {
          start: sp.start,
          end: sp.end,
          kind: "update",
          target,
          operator: (flags & 1) !== 0 ? "++" : "--",
          prefix: (flags & 2) !== 0,
        };
        break;
      }
      case exprCompound: {
        const operator = str();
        const target = readExpr();
        const value = readExpr();
        node = {
          start: sp.start,
          end: sp.end,
          kind: "compound",
          target,
          operator,
          value,
        };
        break;
      }
      case exprAssignment: {
        const target = readExpr();
        const value = readExpr();
        node = {
          start: sp.start,
          end: sp.end,
          kind: "assignment",
          target,
          value,
        };
        break;
      }
      case exprConditional: {
        const test = readExpr();
        const consequent = readExpr();
        const alternate = readExpr();
        node = {
          start: sp.start,
          end: sp.end,
          kind: "conditional",
          test,
          consequent,
          alternate,
        };
        break;
      }
      case exprCall: {
        const optional = readByte(reader) === 1;
        const callee = readExpr();
        const argCount = readUnsigned(reader);
        const args: Expression[] = [];
        for (let i = 0; i < argCount; i++) args.push(readExpr());
        node = optional
          ? {
              start: sp.start,
              end: sp.end,
              kind: "call",
              optional: true,
              callee,
              arguments: args,
            }
          : {
              start: sp.start,
              end: sp.end,
              kind: "call",
              callee,
              arguments: args,
            };
        break;
      }
      case exprNew: {
        const callee = readExpr();
        const argCount = readUnsigned(reader);
        const args: Expression[] = [];
        for (let i = 0; i < argCount; i++) args.push(readExpr());
        node = {
          start: sp.start,
          end: sp.end,
          kind: "new",
          callee,
          typeArguments: [],
          arguments: args,
        };
        break;
      }
      case exprMember: {
        const optional = readByte(reader) === 1;
        const property = str();
        const object = readExpr();
        node = optional
          ? {
              start: sp.start,
              end: sp.end,
              kind: "member",
              optional: true,
              object,
              property,
            }
          : {
              start: sp.start,
              end: sp.end,
              kind: "member",
              object,
              property,
            };
        break;
      }
      case exprIndex: {
        const optional = readByte(reader) === 1;
        const object = readExpr();
        const index = readExpr();
        node = optional
          ? {
              start: sp.start,
              end: sp.end,
              kind: "index",
              optional: true,
              object,
              index,
            }
          : {
              start: sp.start,
              end: sp.end,
              kind: "index",
              object,
              index,
            };
        break;
      }
      case exprArray: {
        const count = readUnsigned(reader);
        const elements: Expression[] = [];
        for (let i = 0; i < count; i++) elements.push(readExpr());
        node = { start: sp.start, end: sp.end, kind: "array", elements };
        break;
      }
      case exprObject: {
        const count = readUnsigned(reader);
        const properties: ObjectProperty[] = [];
        for (let i = 0; i < count; i++) {
          const pKind = readByte(reader);
          const pSpan = readSpan(reader);
          if (pKind === 1) {
            properties.push({
              start: pSpan.start,
              end: pSpan.end,
              kind: "spread",
              value: readExpr(),
            });
          } else {
            const name = str();
            const shorthand = readByte(reader) === 1;
            const value = readExpr();
            properties.push({
              start: pSpan.start,
              end: pSpan.end,
              name,
              shorthand,
              value,
            });
          }
        }
        node = { start: sp.start, end: sp.end, kind: "object", properties };
        break;
      }
      case exprGroup:
        node = {
          start: sp.start,
          end: sp.end,
          kind: "group",
          expression: readExpr(),
        };
        break;
      case exprSatisfies: {
        const aCode = readByte(reader);
        const expression = readExpr();
        const type: TypeNode = {
          kind: "named",
          name: "unknown",
          start: sp.start,
          end: sp.end,
        };
        node =
          aCode === 1
            ? {
                start: sp.start,
                end: sp.end,
                kind: "satisfies",
                assertion: "as",
                expression,
                type,
              }
            : aCode === 2
              ? {
                  start: sp.start,
                  end: sp.end,
                  kind: "satisfies",
                  assertion: "non-null",
                  expression,
                  type,
                }
              : {
                  start: sp.start,
                  end: sp.end,
                  kind: "satisfies",
                  expression,
                  type,
                };
        break;
      }
      case exprTemplate: {
        const partCount = readUnsigned(reader);
        const parts: (string | undefined)[] = [];
        for (let i = 0; i < partCount; i++) {
          parts.push(readByte(reader) === 1 ? str() : undefined);
        }
        const rawCount = readUnsigned(reader);
        const raw: string[] = [];
        for (let i = 0; i < rawCount; i++) raw.push(str());
        const subCount = readUnsigned(reader);
        const substitutions: Expression[] = [];
        for (let i = 0; i < subCount; i++) substitutions.push(readExpr());
        const tmpl: TemplateExpression = {
          start: sp.start,
          end: sp.end,
          kind: "template-expression",
          parts,
          raw,
          substitutions,
        };
        node = tmpl;
        break;
      }
      default:
        throw "prepared lowering unknown expr tag";
    }
    exprs[idx] = node;
    return node;
  }

  function readBlock(): BlockStatement {
    const idx = stmts.length;
    stmts.push(undefined);
    const sp = readSpan(reader);
    const count = readUnsigned(reader);
    const statements: Statement[] = [];
    for (let i = 0; i < count; i++) statements.push(readStmt());
    const block: BlockStatement = {
      start: sp.start,
      end: sp.end,
      kind: "block",
      statements,
    };
    stmts[idx] = block;
    return block;
  }

  function readStmt(): Statement {
    const tag = readByte(reader);
    if (tag === stmtBlock) return readBlock();
    const idx = stmts.length;
    stmts.push(undefined);
    const sp = readSpan(reader);
    let node: Statement;
    switch (tag) {
      case stmtVariable: {
        const flags = readByte(reader);
        const modeCode = flags & 3;
        const mode: "const" | "let" | "var" =
          modeCode === 0 ? "const" : modeCode === 1 ? "let" : "var";
        const exported = (flags & 4) !== 0;
        const count = readUnsigned(reader);
        const declarations: Binding[] = [];
        for (let i = 0; i < count; i++) declarations.push(readBinding());
        node = {
          start: sp.start,
          end: sp.end,
          kind: "variable",
          mode,
          exported,
          declarations,
        };
        break;
      }
      case stmtReturn: {
        const hasExpr = readByte(reader) === 1;
        node = {
          start: sp.start,
          end: sp.end,
          kind: "return",
          expression: hasExpr ? readExpr() : undefined,
        };
        break;
      }
      case stmtExpression:
        node = {
          start: sp.start,
          end: sp.end,
          kind: "expression",
          expression: readExpr(),
        };
        break;
      case stmtIf: {
        const hasAlt = readByte(reader) === 1;
        const test = readExpr();
        const consequent = readStmt();
        const alternate = hasAlt ? readStmt() : undefined;
        node = {
          start: sp.start,
          end: sp.end,
          kind: "if",
          test,
          consequent,
          alternate,
        };
        break;
      }
      case stmtWhile: {
        const test = readExpr();
        const body = readStmt();
        node = { start: sp.start, end: sp.end, kind: "while", test, body };
        break;
      }
      case stmtDoWhile: {
        const test = readExpr();
        const body = readStmt();
        node = { start: sp.start, end: sp.end, kind: "do-while", test, body };
        break;
      }
      case stmtFor: {
        const flags = readByte(reader);
        const initializer = (flags & 1) !== 0 ? readStmt() : undefined;
        const test = (flags & 2) !== 0 ? readExpr() : undefined;
        const update = (flags & 4) !== 0 ? readExpr() : undefined;
        const body = readStmt();
        node = {
          start: sp.start,
          end: sp.end,
          kind: "for",
          initializer,
          test,
          update,
          body,
        };
        break;
      }
      case stmtForOf: {
        const modeCode = readByte(reader);
        const mode: "const" | "let" | "var" =
          modeCode === 0 ? "const" : modeCode === 1 ? "let" : "var";
        const binding = readBinding();
        const iterable = readExpr();
        const body = readStmt();
        node = {
          start: sp.start,
          end: sp.end,
          kind: "for-of",
          mode,
          binding,
          iterable,
          body,
        };
        break;
      }
      case stmtSwitch: {
        const expression = readExpr();
        const clauseCount = readUnsigned(reader);
        const clauses: SwitchClause[] = [];
        for (let i = 0; i < clauseCount; i++) {
          const cSpan = readSpan(reader);
          const test = readByte(reader) === 1 ? readExpr() : undefined;
          const sCount = readUnsigned(reader);
          const statements: Statement[] = [];
          for (let j = 0; j < sCount; j++) statements.push(readStmt());
          clauses.push({
            start: cSpan.start,
            end: cSpan.end,
            test,
            statements,
          });
        }
        node = {
          start: sp.start,
          end: sp.end,
          kind: "switch",
          expression,
          clauses,
        };
        break;
      }
      case stmtTry: {
        const flags = readByte(reader);
        const body = readBlock();
        let handler: CatchClause | undefined;
        if ((flags & 1) !== 0) {
          const hSpan = readSpan(reader);
          const binding = readByte(reader) === 1 ? readBinding() : undefined;
          const hBody = readBlock();
          handler = {
            start: hSpan.start,
            end: hSpan.end,
            binding,
            body: hBody,
          };
        }
        const finalizer = (flags & 2) !== 0 ? readBlock() : undefined;
        node = {
          start: sp.start,
          end: sp.end,
          kind: "try",
          body,
          handler,
          finalizer,
        };
        break;
      }
      case stmtThrow:
        node = {
          start: sp.start,
          end: sp.end,
          kind: "throw",
          expression: readExpr(),
        };
        break;
      case stmtLabel: {
        const name = str();
        const body = readStmt();
        node = { start: sp.start, end: sp.end, kind: "label", name, body };
        break;
      }
      case stmtBreak: {
        const label = readByte(reader) === 1 ? str() : undefined;
        node =
          label === undefined
            ? { start: sp.start, end: sp.end, kind: "break" }
            : { start: sp.start, end: sp.end, kind: "break", label };
        break;
      }
      case stmtContinue: {
        const label = readByte(reader) === 1 ? str() : undefined;
        node =
          label === undefined
            ? { start: sp.start, end: sp.end, kind: "continue" }
            : { start: sp.start, end: sp.end, kind: "continue", label };
        break;
      }
      case stmtEmpty:
        node = { start: sp.start, end: sp.end, kind: "empty" };
        break;
      case stmtDebugger:
        node = { start: sp.start, end: sp.end, kind: "debugger" };
        break;
      default:
        throw "prepared lowering unknown stmt tag";
    }
    stmts[idx] = node;
    return node;
  }

  // 1. Decode function header, locals, parameters, body AST.
  const fnId = readUnsigned(reader);
  const signatureCount = readUnsigned(reader);
  const fnName = str();
  const fnSpan = readSpan(reader);
  const fnFlags = readByte(reader);
  const exported = (fnFlags & 1) !== 0;
  const receiver = (fnFlags & 2) !== 0;
  const receiverReference = (fnFlags & 4) !== 0;
  const receiverLocal = (fnFlags & 8) !== 0 ? readUnsigned(reader) : undefined;
  const returnType = readReturnType(reader);
  const paramTypeCount = readUnsigned(reader);
  const parameterTypes: ScalarType[] = [];
  for (let i = 0; i < paramTypeCount; i++)
    parameterTypes.push(readScalarType(reader));
  const localCount = readUnsigned(reader);
  const locals: Local[] = [];
  for (let i = 0; i < localCount; i++) {
    const id = readUnsigned(reader);
    const name = str();
    const type = readScalarType(reader);
    const lFlags = readByte(reader);
    const displayName = (lFlags & 8) !== 0 ? str() : undefined;
    const span = readSpan(reader);
    locals.push({
      ...((lFlags & 1) !== 0 ? { hoisted: true } : {}),
      id,
      name,
      ...(displayName === undefined ? {} : { displayName }),
      type,
      mutable: (lFlags & 2) !== 0,
      parameter: (lFlags & 4) !== 0,
      span,
    });
  }
  const astParamCount = readUnsigned(reader);
  const astParams: Parameter[] = [];
  for (let i = 0; i < astParamCount; i++) astParams.push(readParam());
  const astBody = readStmt();
  const fnDecl: CheckedFunction["node"] = {
    start: fnSpan.start,
    end: fnSpan.end,
    kind: "function",
    name: fnName,
    exported,
    parameters: astParams,
    returnType: undefined,
    body: astBody,
  };

  // 2. Decode declarations table in exact iteration order.
  const declarations: KeyIndex<Binding | Parameter, Local> = createKeyIndex<
    Binding | Parameter,
    Local
  >(syntaxHash);
  const declRowCount = readUnsigned(reader);
  for (let i = 0; i < declRowCount; i++) {
    const declId = readUnsigned(reader);
    const localId = readUnsigned(reader);
    const declNode = decls[declId];
    const local = locals[localId];
    if (declNode === undefined || local === undefined)
      throw "prepared lowering declaration row decode";
    declarations.set(declNode, local);
  }

  // 3. Decode expressions table in exact iteration order.
  const builtins = allExpressionBuiltins();
  const expressions: KeyIndex<Expression, ExpressionInfo> = createKeyIndex<
    Expression,
    ExpressionInfo
  >(syntaxHash);
  const exprRowCount = readUnsigned(reader);
  for (let i = 0; i < exprRowCount; i++) {
    const exprId = readUnsigned(reader);
    const exprNode = exprs[exprId];
    if (exprNode === undefined) throw "prepared lowering expression row decode";
    const type = readReturnType(reader);
    const mask = readUnsigned(reader);
    const local =
      (mask & infoHasLocal) !== 0 ? readUnsigned(reader) : undefined;
    const callee =
      (mask & infoHasCallee) !== 0 ? readUnsigned(reader) : undefined;
    const builtin =
      (mask & infoHasBuiltin) !== 0
        ? builtins[readUnsigned(reader)]
        : undefined;
    let constant: number | boolean | string | undefined;
    if ((mask & infoHasConstant) !== 0) {
      const cTag = readByte(reader);
      if (cTag === 0) constant = readFloat64(reader);
      else if (cTag === 1) constant = true;
      else if (cTag === 2) constant = false;
      else constant = str();
    }
    const functionTarget =
      (mask & infoHasFunctionTarget) !== 0 ? readUnsigned(reader) : undefined;
    let voidCallResults: number[] | undefined;
    if ((mask & infoHasVoidCallResults) !== 0) {
      const rCount = readUnsigned(reader);
      voidCallResults = [];
      for (let j = 0; j < rCount; j++)
        voidCallResults.push(readUnsigned(reader));
    }
    const listElement =
      (mask & infoHasListElement) !== 0
        ? readCollectionElement(reader)
        : undefined;
    const setElement =
      (mask & infoHasSetElement) !== 0
        ? readCollectionElement(reader)
        : undefined;
    let mapKey: CollectionElement | undefined;
    let mapValue: CollectionElement | undefined;
    if ((mask & infoHasMapKeyValue) !== 0) {
      mapKey = readOptionalCollectionElement(reader);
      mapValue = readOptionalCollectionElement(reader);
    }
    const chainType =
      (mask & infoHasChainType) !== 0 ? readReturnType(reader) : undefined;
    const chainReceiverType =
      (mask & infoHasChainReceiverType) !== 0
        ? readScalarType(reader)
        : undefined;
    const arraySetSource =
      (mask & infoHasArraySetSource) !== 0
        ? nativeTypedArrayFromCode(readByte(reader))
        : undefined;
    const bigIntRecord =
      (mask & infoHasBigIntRecord) !== 0 ? readUnsigned(reader) : undefined;
    const propertyKey = (mask & infoHasPropertyKey) !== 0 ? str() : undefined;
    expressions.set(exprNode, {
      type,
      local,
      callee,
      builtin,
      undefinedValue: (mask & infoUndefinedValue) !== 0,
      nullValue: (mask & infoNullValue) !== 0,
      constant,
      functionTarget,
      indirect: (mask & infoIndirect) !== 0 ? true : undefined,
      methodReceiver: (mask & infoMethodReceiver) !== 0 ? true : undefined,
      discardCallResult:
        (mask & infoDiscardCallResult) !== 0 ? true : undefined,
      prefixArityCall: (mask & infoPrefixArityCall) !== 0 ? true : undefined,
      never: (mask & infoNever) !== 0,
      voidValueCall: (mask & infoVoidValueCall) !== 0 ? true : undefined,
      voidCallResults,
      listElement,
      setElement,
      mapKey,
      mapValue,
      holeCheck: (mask & infoHoleCheck) !== 0 ? true : undefined,
      chainType,
      chainReceiverType,
      arraySetSource,
      bigIntRecord,
      propertyKey,
    });
  }

  // 4. Decode exhaustiveSwitches.
  const exCount = readUnsigned(reader);
  let exhaustiveSwitches: Set<Statement> | undefined;
  if (exCount > 0) {
    exhaustiveSwitches = new Set<Statement>();
    for (let i = 0; i < exCount; i++) {
      const s = stmts[readUnsigned(reader)];
      if (s !== undefined) exhaustiveSwitches.add(s);
    }
  }

  // 5. Decode RecordOperations.
  let records: RecordOperations | undefined;
  if (readByte(reader) === 1) {
    const constructions = createKeyIndex<Expression, RecordConstruction>(
      syntaxHash,
    );
    const conCount = readUnsigned(reader);
    for (let i = 0; i < conCount; i++) {
      const expr = exprs[readUnsigned(reader)];
      if (expr === undefined) throw "prepared lowering construction expr";
      constructions.set(expr, readRecordConstruction(reader, strings));
    }
    const accesses = createKeyIndex<Expression, RecordAccess>(syntaxHash);
    const accCount = readUnsigned(reader);
    for (let i = 0; i < accCount; i++) {
      const expr = exprs[readUnsigned(reader)];
      if (expr === undefined) throw "prepared lowering access expr";
      accesses.set(expr, readRecordAccess(reader));
    }
    const spreadCount = readUnsigned(reader);
    let spreads:
      | Map<
          Expression,
          readonly {
            readonly name: string;
            readonly access: RecordAccess;
            readonly alwaysPresent: boolean;
          }[]
        >
      | undefined;
    if (spreadCount > 0) {
      spreads = new Map<
        Expression,
        readonly {
          readonly name: string;
          readonly access: RecordAccess;
          readonly alwaysPresent: boolean;
        }[]
      >();
      for (let i = 0; i < spreadCount; i++) {
        const expr = exprs[readUnsigned(reader)];
        if (expr === undefined) throw "prepared lowering spread expr";
        const rowCount = readUnsigned(reader);
        const rows: {
          readonly name: string;
          readonly access: RecordAccess;
          readonly alwaysPresent: boolean;
        }[] = [];
        for (let j = 0; j < rowCount; j++) {
          const name = str();
          const alwaysPresent = readByte(reader) === 1;
          const access = readRecordAccess(reader);
          rows.push({ name, alwaysPresent, access });
        }
        spreads.set(expr, rows);
      }
    }
    const discCount = readUnsigned(reader);
    let discriminants: KeyIndex<Expression, DiscriminantDispatch> | undefined;
    if (discCount > 0) {
      discriminants = createKeyIndex<Expression, DiscriminantDispatch>(
        syntaxHash,
      );
      for (let i = 0; i < discCount; i++) {
        const expr = exprs[readUnsigned(reader)];
        if (expr === undefined) throw "prepared lowering discriminant expr";
        const complete = readByte(reader) === 1;
        const caseCount = readUnsigned(reader);
        const cases: DiscriminantCase[] = [];
        for (let j = 0; j < caseCount; j++) {
          const tag = readByte(reader);
          let value: string | number | boolean;
          if (tag === 1) value = str();
          else if (tag === 2) value = readFloat64(reader);
          else if (tag === 3) value = readByte(reader) === 1;
          else throw "prepared lowering discriminant tag";
          const recCount = readUnsigned(reader);
          const recs: number[] = [];
          const flds: number[] = [];
          for (let k = 0; k < recCount; k++) {
            recs.push(readUnsigned(reader));
            flds.push(readUnsigned(reader));
          }
          cases.push({ value, records: recs, fields: flds });
        }
        const sharedCount = readUnsigned(reader);
        const shared: DiscriminantSharedGroup[] = [];
        for (let j = 0; j < sharedCount; j++) {
          const rec = readUnsigned(reader);
          const fld = readUnsigned(reader);
          const type = readScalarType(reader);
          const valCount = readUnsigned(reader);
          const values: (string | number | boolean)[] = [];
          for (let k = 0; k < valCount; k++) {
            const tag = readByte(reader);
            if (tag === 1) values.push(str());
            else if (tag === 2) values.push(readFloat64(reader));
            else if (tag === 3) values.push(readByte(reader) === 1);
            else throw "prepared lowering discriminant shared tag";
          }
          shared.push({ record: rec, field: fld, type, values });
        }
        discriminants.set(expr, { cases, shared, complete });
      }
    }
    records = {
      constructions,
      accesses,
      ...(spreads === undefined ? {} : { spreads }),
      ...(discriminants === undefined ? {} : { discriminants }),
    };
  }

  // 6. Decode OwnedEnvironmentPlan with exact Span reference identity.
  const externalSpans: Span[] = [];
  function readSpanRef(): Span | undefined {
    const tag = readByte(reader);
    if (tag === 0) return undefined;
    if (tag === 1) return stmts[readUnsigned(reader)];
    if (tag === 2) return decls[readUnsigned(reader)];
    if (tag === 3) return exprs[readUnsigned(reader)];
    if (tag === 4) return externalSpans[readUnsigned(reader)];
    throw "prepared lowering span ref tag";
  }

  let owned: OwnedEnvironmentPlan | undefined;
  if (readByte(reader) === 1) {
    const extCount = readUnsigned(reader);
    for (let i = 0; i < extCount; i++) externalSpans.push(readSpan(reader));
    const record = readOptionalUnsigned(reader);
    const hoistedCount = readUnsigned(reader);
    const hoisted: OwnedHoistedFunction[] = [];
    for (let i = 0; i < hoistedCount; i++) {
      const local = readUnsigned(reader);
      const target = readUnsigned(reader);
      const scope = readSpanRef();
      const declaration = readSpanRef();
      if (declaration === undefined) throw "prepared lowering hoisted decl";
      const after = readSpanRef();
      hoisted.push({
        local,
        target,
        scope,
        declaration,
        ...(after === undefined ? {} : { after }),
      });
    }
    const cellCount = readUnsigned(reader);
    const cells: OwnedCell[] = [];
    for (let i = 0; i < cellCount; i++) {
      const local = readUnsigned(reader);
      const cellRecord = readUnsigned(reader);
      const cFlags = readByte(reader);
      const incoming = readOptionalUnsigned(reader);
      const scope = readSpanRef();
      const declaration = readSpanRef();
      if (declaration === undefined) throw "prepared lowering cell decl";
      cells.push({
        local,
        record: cellRecord,
        byValue: (cFlags & 1) !== 0,
        incoming,
        perIteration: (cFlags & 2) !== 0,
        scope,
        declaration,
      });
    }
    const ctorCount = readUnsigned(reader);
    const constructors = new Map<number, OwnedConstructor>();
    for (let i = 0; i < ctorCount; i++) {
      const target = readUnsigned(reader);
      const ctorRecord = readUnsigned(reader);
      const locCount = readUnsigned(reader);
      const ctorLocals: number[] = [];
      for (let j = 0; j < locCount; j++) ctorLocals.push(readUnsigned(reader));
      constructors.set(target, { record: ctorRecord, locals: ctorLocals });
    }
    owned = {
      hoisted,
      record,
      cells,
      constructors,
    };
  }

  const fn: CheckedFunction = {
    ...(receiverLocal === undefined ? {} : { receiverLocal }),
    receiver,
    ...(receiverReference ? { receiverReference: true } : {}),
    ...(exhaustiveSwitches === undefined ? {} : { exhaustiveSwitches }),
    id: fnId,
    node: fnDecl,
    parameters: parameterTypes,
    returnType,
    locals,
    expressions,
    declarations,
  };
  return { fn, signatureCount, records, owned };
}

/** Open an immutable prepared-lowering cohort inside a worker isolate, decoding
 * the shared signature/runtime tables once and lowering individual entries on
 * demand with their frozen signature prefix. */
export function openPreparedLoweringCohort(
  sharedBytes: Uint8Array,
  bodyBytes: Uint8Array,
  offsets: Uint32Array,
): OpenedPreparedLoweringCohort {
  const shared = decodePreparedLoweringShared(sharedBytes);
  const count = Math.floor(offsets.length / 2);
  const fullSignatures = shared.signatures;
  return {
    count,
    shared,
    lowerAt: (index: number): FunctionIR | undefined => {
      const first = offsets[index * 2];
      const end = offsets[index * 2 + 1];
      if (first === undefined || end === undefined || first > end)
        return undefined;
      try {
        const entry = decodePreparedLoweringEntry(bodyBytes, first, end);
        const sigs =
          entry.signatureCount === fullSignatures.length
            ? fullSignatures
            : fullSignatures.slice(0, entry.signatureCount);
        return lowerFunction(
          entry.fn,
          sigs,
          entry.records,
          shared.lists,
          shared.sets,
          shared.maps,
          entry.owned,
          shared.primitives,
          shared.bigints,
          undefined,
          shared.dynamicSignatures,
          undefined,
          shared.nodeErrors,
          shared.generalObjectViews,
          shared.sharedBlockCheck,
        );
      } catch (_error) {
        return undefined;
      }
    },
  };
}

/** Run `lowerFunction` over prepared entries `[first, end)` inside a worker
 * isolate and encode the resulting `FunctionIR` bodies as a compact packed-IR
 * range reply with a per-range vocabulary. */
export function encodePreparedLoweringRangeReply(
  first: number,
  end: number,
  cohort: OpenedPreparedLoweringCohort,
): Uint8Array {
  const count = end - first;
  const vocabulary = createPackedVocabulary();
  const bodyWriter = createByteWriter(Math.max(4096, count * 512));
  const statuses = new Uint8Array(count);
  const starts = new Uint32Array(count);
  const ends = new Uint32Array(count);
  for (let idx = 0; idx < count; idx++) {
    const fn = cohort.lowerAt(first + idx);
    if (fn === undefined) {
      statuses[idx] = preparedLoweringStatusFailed;
      continue;
    }
    statuses[idx] = preparedLoweringStatusOk;
    const s = bodyWriter.length;
    encodeFunction(bodyWriter, vocabulary, fn);
    starts[idx] = s;
    ends[idx] = bodyWriter.length;
  }
  const reply = createByteWriter(bodyWriter.length + count * 12 + 512);
  writeByte(reply, preparedLoweringFormatVersion);
  writeUnsigned(reply, count);
  writePackedVocabulary(reply, vocabulary);
  for (let idx = 0; idx < count; idx++) {
    const st = statuses[idx] ?? preparedLoweringStatusFailed;
    writeByte(reply, st);
    if (st === preparedLoweringStatusOk) {
      writeUnsigned(reply, starts[idx] ?? 0);
      writeUnsigned(reply, ends[idx] ?? 0);
    }
  }
  const bodySlice = bodyWriter.bytes.subarray(0, bodyWriter.length);
  const needed = reply.length + bodySlice.length;
  if (needed > reply.bytes.length) {
    let capacity = reply.bytes.length * 2;
    while (capacity < needed) capacity *= 2;
    const grown = new Uint8Array(capacity);
    grown.set(reply.bytes.subarray(0, reply.length));
    reply.bytes = grown;
  }
  reply.bytes.set(bodySlice, reply.length);
  reply.length += bodySlice.length;
  return reply.bytes.subarray(0, reply.length);
}

/** Decode a packed `FunctionIR` range reply returned by a prepared-lowering
 * worker isolate. Returns `undefined` if the reply is malformed. */
export function decodePreparedLoweringRangeReply(
  replyBytes: Uint8Array,
  expectedCount: number,
): (FunctionIR | undefined)[] | undefined {
  const reader = createByteReader(replyBytes);
  if (readByte(reader) !== preparedLoweringFormatVersion) return undefined;
  const count = readUnsigned(reader);
  if (count !== expectedCount) return undefined;
  const vocabulary = readPackedVocabulary(reader);
  const statuses = new Uint8Array(count);
  const starts = new Uint32Array(count);
  const ends = new Uint32Array(count);
  for (let idx = 0; idx < count; idx++) {
    const st = readByte(reader);
    statuses[idx] = st;
    if (st === preparedLoweringStatusOk) {
      starts[idx] = readUnsigned(reader);
      ends[idx] = readUnsigned(reader);
    } else if (st !== preparedLoweringStatusFailed) {
      return undefined;
    }
  }
  const bodyBase = reader.offset;
  const out: (FunctionIR | undefined)[] = [];
  for (let idx = 0; idx < count; idx++) {
    if (statuses[idx] !== preparedLoweringStatusOk) {
      out.push(undefined);
      continue;
    }
    const s = bodyBase + (starts[idx] ?? 0);
    const e = bodyBase + (ends[idx] ?? 0);
    if (s > e || e > replyBytes.length) return undefined;
    out.push(decodeFunction(replyBytes, s, e, vocabulary));
  }
  return out;
}
