import type { CScalar, CSignature, CType } from "@tint/abi/c";
import type {
  ForeignCall,
  ForeignMemoryAccess,
  ForeignOperand,
  ForeignResult,
} from "../scalar/foreign.ts";
import type { HostOperation } from "../scalar/host.ts";
import type { FunctionBodySource, FunctionIR } from "../scalar/model.ts";
import {
  createByteReader,
  createByteWriter,
  readByte,
  readString,
  readUnsigned,
  writeByte,
  writeString,
  writeUnsigned,
  writtenBytes,
  type ByteReader,
  type ByteWriter,
} from "./bytes.ts";
import {
  createPackedVocabulary,
  decodeFunction,
  encodeFunction,
  type PackedVocabulary,
} from "./codec.ts";

export const cohortFormatVersion: number = 1;
export const cohortStatusUnchanged: number = 0;
export const cohortStatusChanged: number = 1;
export const cohortStatusFailed: number = 2;

export interface CohortRange {
  /** Inclusive index into `selectedIds`. */
  readonly first: number;
  /** Exclusive index into `selectedIds`. */
  readonly end: number;
}

export interface PackedFunctionCohort {
  readonly header: Uint8Array;
  readonly bodies: Uint8Array;
  readonly selectedIds: Uint32Array;
  readonly offsets: Uint32Array;
  readonly weights: Uint32Array;
  readonly totalWeight: number;
  readonly maxBodyBytes: number;
  readonly vocabulary: PackedVocabulary;
}

export interface PackedCohortGeneration {
  readonly cohort: PackedFunctionCohort;
  readonly unselectedIds: Uint32Array;
  readonly unselectedOffsets: Uint32Array;
  readonly unselectedBodies: Uint8Array;
}

export interface OpenedFunctionCohort {
  readonly selectedIds: Uint32Array;
  readonly offsets: Uint32Array;
  readonly vocabulary: PackedVocabulary;
  readonly decode: (index: number) => FunctionIR;
  readonly encodeChecked: (writer: ByteWriter, fn: FunctionIR) => boolean;
}

export interface CohortKernelResult {
  readonly fn: FunctionIR;
  readonly visited: number;
  readonly rewritten: number;
}

export interface CohortBatchKernelResult {
  readonly fn: FunctionIR;
  readonly changed: boolean;
  readonly flags: number;
  readonly stageVisited: readonly number[];
  readonly stageRewritten: readonly number[];
}

function checkedCount(reader: ByteReader): number {
  const length = readUnsigned(reader);
  if (length > reader.end - reader.offset) throw "truncated cohort record";
  return length;
}

function readBool(reader: ByteReader): boolean {
  const value = readByte(reader);
  if (value > 1) throw "invalid cohort boolean";
  return value === 1;
}

function writeOptional(writer: ByteWriter, value: number | undefined): void {
  writeUnsigned(writer, value === undefined ? 0 : value + 1);
}

function readOptional(reader: ByteReader): number | undefined {
  const value = readUnsigned(reader);
  return value === 0 ? undefined : value - 1;
}

function tagOf<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw "invalid cohort " + label;
  return value;
}

function indexOf<T>(values: readonly T[], value: T, label: string): number {
  const index = values.indexOf(value);
  if (index < 0) throw "unknown cohort " + label;
  return index;
}

function writeBytes(writer: ByteWriter, bytes: Uint8Array): void {
  writeUnsigned(writer, bytes.length);
  const needed = writer.length + bytes.length;
  if (needed > writer.bytes.length) {
    let capacity = Math.max(64, writer.bytes.length);
    while (needed > capacity) capacity *= 2;
    const grown = new Uint8Array(capacity);
    grown.set(writer.bytes.subarray(0, writer.length));
    writer.bytes = grown;
  }
  writer.bytes.set(bytes, writer.length);
  writer.length = needed;
}

const cScalars: readonly CScalar[] = [
  "bool",
  "char",
  "i8",
  "u8",
  "i16",
  "u16",
  "i32",
  "u32",
  "i64",
  "u64",
  "isize",
  "usize",
  "f32",
  "f64",
];

function writeCType(writer: ByteWriter, type: CType): void {
  switch (type.kind) {
    case "void":
      writeByte(writer, 0);
      return;
    case "scalar":
      writeByte(writer, 1);
      writeUnsigned(
        writer,
        indexOf<CScalar>(cScalars, type.scalar, "C scalar"),
      );
      return;
    case "pointer":
      writeByte(writer, 2);
      writeCType(writer, type.pointee);
      return;
    case "array":
      writeByte(writer, 3);
      writeUnsigned(writer, type.length);
      writeCType(writer, type.element);
      return;
    case "record":
      writeByte(writer, 4);
      writeString(writer, type.name);
      writeByte(writer, type.union ? 1 : 0);
      writeByte(writer, type.packed ? 1 : 0);
      writeUnsigned(writer, type.alignment);
      writeUnsigned(writer, type.fields.length);
      for (const field of type.fields) {
        if (field === undefined) throw "missing C field";
        writeString(writer, field.name);
        writeCType(writer, field.type);
      }
      return;
  }
}

function readCType(reader: ByteReader): CType {
  const kind = readByte(reader);
  if (kind === 0) return { kind: "void" };
  if (kind === 1)
    return {
      kind: "scalar",
      scalar: tagOf<CScalar>(cScalars, readUnsigned(reader), "C scalar"),
    };
  if (kind === 2) return { kind: "pointer", pointee: readCType(reader) };
  if (kind === 3)
    return {
      kind: "array",
      length: readUnsigned(reader),
      element: readCType(reader),
    };
  if (kind === 4) {
    const name = readString(reader);
    const union = readBool(reader);
    const packed = readBool(reader);
    const alignment = readUnsigned(reader);
    const fieldCount = checkedCount(reader);
    const fields: { readonly name: string; readonly type: CType }[] = [];
    for (let i = 0; i < fieldCount; i++)
      fields.push({ name: readString(reader), type: readCType(reader) });
    return { kind: "record", name, union, packed, alignment, fields };
  }
  throw "invalid cohort C type";
}

const callClasses: readonly CSignature["callClass"][] = [
  "leaf",
  "may-callback",
  "async",
];

function writeCSignature(writer: ByteWriter, signature: CSignature): void {
  writeUnsigned(writer, signature.parameters.length);
  for (const param of signature.parameters) {
    if (param === undefined) throw "missing C parameter";
    writeCType(writer, param);
  }
  writeCType(writer, signature.result);
  writeUnsigned(writer, signature.fixedParameters);
  writeUnsigned(
    writer,
    indexOf<CSignature["callClass"]>(
      callClasses,
      signature.callClass,
      "call class",
    ),
  );
  writeByte(writer, signature.errno === "negated-result" ? 1 : 0);
}

function readCSignature(reader: ByteReader): CSignature {
  const paramCount = checkedCount(reader);
  const parameters: CType[] = [];
  for (let i = 0; i < paramCount; i++) parameters.push(readCType(reader));
  const result = readCType(reader);
  const fixedParameters = readUnsigned(reader);
  const callClass = tagOf<CSignature["callClass"]>(
    callClasses,
    readUnsigned(reader),
    "call class",
  );
  const errno = readBool(reader) ? "negated-result" : "none";
  return { parameters, result, fixedParameters, callClass, errno };
}

const foreignOperands: readonly ForeignOperand[] = [
  "number",
  "boolean",
  "bytes",
  "terminated-bytes",
  "record",
  "callback",
];

const foreignResults: readonly ForeignResult[] = [
  "void",
  "number",
  "boolean",
  "record",
];

const foreignAccessOps: readonly ForeignMemoryAccess["operation"][] = [
  "load",
  "store",
  "fits",
  "address",
  "address-into",
  "adopt",
  "adopt-words",
  "retarget",
  "available",
  "callback-key",
  "callback-address",
  "runtime-callback-address",
  "stable",
];

function writeForeignCall(writer: ByteWriter, call: ForeignCall): void {
  writeString(writer, call.symbol);
  writeCSignature(writer, call.signature);
  writeUnsigned(writer, call.operands.length);
  for (const operand of call.operands) {
    if (operand === undefined) throw "missing foreign operand";
    writeUnsigned(
      writer,
      indexOf<ForeignOperand>(foreignOperands, operand, "foreign operand"),
    );
  }
  writeUnsigned(
    writer,
    indexOf<ForeignResult>(foreignResults, call.result, "foreign result"),
  );
  const target = call.dynamic === true ? 1 : call.indirect === true ? 2 : 0;
  writeByte(writer, target);
  const flags =
    (call.dynamicScalar === true ? 1 : 0) |
    (call.staticScalar !== undefined ? 2 : 0) |
    (call.mayCallback === true ? 4 : 0) |
    (call.callbacks !== undefined ? 8 : 0) |
    (call.directCallbacks !== undefined ? 16 : 0);
  writeByte(writer, flags);
  const staticScalar = call.staticScalar;
  if (staticScalar !== undefined) writeCSignature(writer, staticScalar);
  const callbacks = call.callbacks;
  if (callbacks !== undefined) {
    writeUnsigned(writer, callbacks.length);
    for (const cb of callbacks) {
      writeByte(writer, cb === undefined ? 0 : 1);
      if (cb !== undefined) writeCSignature(writer, cb);
    }
  }
  const directCallbacks = call.directCallbacks;
  if (directCallbacks !== undefined) {
    writeUnsigned(writer, directCallbacks.length);
    for (const entry of directCallbacks) {
      if (entry === undefined) {
        writeByte(writer, 0);
        continue;
      }
      writeByte(writer, 1);
      writeUnsigned(writer, entry.length);
      for (const idx of entry) {
        if (idx === undefined) throw "missing direct callback index";
        writeUnsigned(writer, idx);
      }
    }
  }
}

function readForeignCall(reader: ByteReader): ForeignCall {
  const symbol = readString(reader);
  const signature = readCSignature(reader);
  const operandCount = checkedCount(reader);
  const operands: ForeignOperand[] = [];
  for (let i = 0; i < operandCount; i++)
    operands.push(
      tagOf<ForeignOperand>(
        foreignOperands,
        readUnsigned(reader),
        "foreign operand",
      ),
    );
  const result = tagOf<ForeignResult>(
    foreignResults,
    readUnsigned(reader),
    "foreign result",
  );
  const target = readByte(reader);
  const flags = readByte(reader);
  const staticScalar = (flags & 2) !== 0 ? readCSignature(reader) : undefined;
  let callbacks: (CSignature | undefined)[] | undefined;
  if ((flags & 8) !== 0) {
    const count = checkedCount(reader);
    callbacks = [];
    for (let i = 0; i < count; i++)
      callbacks.push(readBool(reader) ? readCSignature(reader) : undefined);
  }
  let directCallbacks: (number[] | undefined)[] | undefined;
  if ((flags & 16) !== 0) {
    const count = checkedCount(reader);
    directCallbacks = [];
    for (let i = 0; i < count; i++) {
      if (!readBool(reader)) {
        directCallbacks.push(undefined);
        continue;
      }
      const len = checkedCount(reader);
      const list: number[] = [];
      for (let j = 0; j < len; j++) list.push(readUnsigned(reader));
      directCallbacks.push(list);
    }
  }
  let call: ForeignCall = { symbol, signature, operands, result };
  if (target === 1) call = { ...call, dynamic: true };
  else if (target === 2) call = { ...call, indirect: true };
  else if (target !== 0) throw "invalid cohort foreign target";
  if ((flags & 1) !== 0) call = { ...call, dynamicScalar: true };
  if (staticScalar !== undefined) call = { ...call, staticScalar };
  if ((flags & 4) !== 0) call = { ...call, mayCallback: true };
  if (callbacks !== undefined) call = { ...call, callbacks };
  if (directCallbacks !== undefined) call = { ...call, directCallbacks };
  return call;
}

function writeForeignAccess(
  writer: ByteWriter,
  access: ForeignMemoryAccess,
): void {
  writeUnsigned(
    writer,
    indexOf<ForeignMemoryAccess["operation"]>(
      foreignAccessOps,
      access.operation,
      "foreign access",
    ),
  );
  writeCType(writer, access.type);
  writeUnsigned(writer, access.offset);
  writeUnsigned(writer, access.minimum);
  const symbol = access.symbol;
  writeByte(writer, symbol === undefined ? 0 : 1);
  if (symbol !== undefined) writeString(writer, symbol);
  writeOptional(writer, access.stride);
  writeOptional(writer, access.length);
  writeOptional(writer, access.slot);
  const callback = access.callback;
  writeByte(writer, callback === undefined ? 0 : 1);
  if (callback !== undefined) writeCSignature(writer, callback);
}

function readForeignAccess(reader: ByteReader): ForeignMemoryAccess {
  const operation = tagOf<ForeignMemoryAccess["operation"]>(
    foreignAccessOps,
    readUnsigned(reader),
    "foreign access",
  );
  const type = readCType(reader);
  const offset = readUnsigned(reader);
  const minimum = readUnsigned(reader);
  const symbol = readBool(reader) ? readString(reader) : undefined;
  const stride = readOptional(reader);
  const length = readOptional(reader);
  const slot = readOptional(reader);
  const callback = readBool(reader) ? readCSignature(reader) : undefined;
  let access: ForeignMemoryAccess = { operation, type, offset, minimum };
  if (symbol !== undefined) access = { ...access, symbol };
  if (stride !== undefined) access = { ...access, stride };
  if (length !== undefined) access = { ...access, length };
  if (slot !== undefined) access = { ...access, slot };
  if (callback !== undefined) access = { ...access, callback };
  return access;
}

const hostOps: readonly HostOperation[] = [
  "hosted-thread-entry",
  "word-park",
  "word-wake",
  "thread-start",
  "thread-join",
  "cpu-pause",
  "collect-garbage",
  "idle-collect",
  "set-managed-soft-limit",
  "monotonic-time",
  "wall-clock-time",
  "random-word",
  "open-read",
  "open-exclusive",
  "read",
  "write",
  "close",
  "chmod",
  "rename",
  "unlink",
  "read-link",
  "argument-count",
  "argument-length",
  "argument-copy",
  "environment-copy",
  "native-function-descriptor",
  "native-function-signature",
  "native-function-length",
  "native-value-function-descriptor",
  "native-value-function-signature",
  "native-array-detach",
  "root-head",
  "context-domain",
  "stack-overflow-is",
  "engine-range-error",
  "generational-state",
  "external-memory-configure",
  "external-memory-register",
  "stack-maps-register",
  "memory-map",
  "executable-callback-map",
  "executable-callback-write",
  "executable-callback-unmap",
  "executable-map",
  "executable-write",
  "executable-call-number",
  "executable-call-value",
  "executable-call-managed",
  "executable-unmap",
  "memory-unmap",
  "memory-release",
  "memory-read-word",
  "memory-write-word",
  "memory-move",
  "memory-write-bytes",
  "memory-read-float64",
  "memory-write-float64",
  "memory-write-string",
  "memory-read-string",
  "string-address",
  "string-at",
  "string-copy",
  "jit-debug-descriptor",
  "jit-debug-register",
  "process-id",
  "memory-page-bytes",
  "processor-count",
  "cpu-sha256",
  "target-os",
  "target-architecture",
  "memory-compare-exchange-word",
  "memory-fetch-add-word",
  "memory-load-acquire-word",
  "memory-store-release-word",
  "collector-worker-entry",
  "permanent-function-address",
  "permanent-array-address",
  "shared-read-unsigned",
  "shared-write-unsigned",
  "shared-read-word64",
  "shared-write-word64",
  "shared-compare-exchange-unsigned",
  "shared-compare-exchange-word64",
  "sha256-rounds",
  "string-from-latin1",
  "string-from-utf16",
  "string-copy-latin1",
  "string-ascii-prefix",
  "bytes-ascii-prefix",
  "string-ascii-upper",
  "string-ascii-lower",
  "string-utf8-length",
  "string-write-utf8",
  "string-write-utf8-bytes",
  "string-from-utf8",
  "string-from-utf8-whole",
  "number-string-cached",
  "number-string-cache",
  "string-index-cached",
  "string-index-cache",
  "string-hash",
  "string-flat",
  "string-flatten-into",
];

/** Serialize a sealed `PackedVocabulary` so a worker can both decode input
 * bodies and re-encode transformed bodies against the exact same index tables. */
export function writePackedVocabulary(
  writer: ByteWriter,
  vocabulary: PackedVocabulary,
): void {
  writeUnsigned(writer, vocabulary.hostOperations.length);
  for (const op of vocabulary.hostOperations) {
    if (op === undefined) throw "missing cohort host operation";
    writeUnsigned(
      writer,
      indexOf<HostOperation>(hostOps, op, "host operation"),
    );
  }
  writeUnsigned(writer, vocabulary.operators.length);
  for (const operator of vocabulary.operators) {
    if (operator === undefined) throw "missing cohort operator";
    writeString(writer, operator);
  }
  writeUnsigned(writer, vocabulary.foreignCalls.length);
  for (const call of vocabulary.foreignCalls) {
    if (call === undefined) throw "missing cohort foreign call";
    writeForeignCall(writer, call);
  }
  writeUnsigned(writer, vocabulary.foreignAccesses.length);
  for (const access of vocabulary.foreignAccesses) {
    if (access === undefined) throw "missing cohort foreign access";
    writeForeignAccess(writer, access);
  }
}

/** Deserialize a sealed `PackedVocabulary`, populating both forward arrays
 * and reverse index maps for encode/decode parity inside workers. */
export function readPackedVocabulary(reader: ByteReader): PackedVocabulary {
  const tables = createPackedVocabulary();
  const hostCount = checkedCount(reader);
  for (let i = 0; i < hostCount; i++) {
    const op = tagOf<HostOperation>(
      hostOps,
      readUnsigned(reader),
      "host operation",
    );
    tables.hostOperations.push(op);
    tables.hostOperationIndexes.set(op, i);
  }
  const opCount = checkedCount(reader);
  for (let i = 0; i < opCount; i++) {
    const operator = readString(reader);
    tables.operators.push(operator);
    tables.operatorIndexes.set(operator, i);
  }
  const callCount = checkedCount(reader);
  for (let i = 0; i < callCount; i++) {
    const call = readForeignCall(reader);
    tables.foreignCalls.push(call);
    tables.foreignCallIndexes.set(call, i);
  }
  const accessCount = checkedCount(reader);
  for (let i = 0; i < accessCount; i++) {
    const access = readForeignAccess(reader);
    tables.foreignAccesses.push(access);
    tables.foreignAccessIndexes.set(access, i);
  }
  return tables;
}

function functionWeight(fn: FunctionIR): number {
  let weight = 1;
  for (const block of fn.blocks)
    if (block !== undefined) weight += 1 + block.instructions.length;
  return weight;
}

/** Return a used-prefix view over a retired `ByteWriter`'s backing buffer
 * without materializing a second copy, detaching the writer so later writes
 * cannot alias the returned view. Consumers must respect `.length` (never
 * spare backing capacity) and release the view after transient handoff. */
function retiredWrittenView(writer: ByteWriter): Uint8Array {
  const length = writer.length;
  const bytes = writer.bytes;
  writer.bytes = new Uint8Array(0);
  writer.length = 0;
  return length === 0 ? writer.bytes : bytes.subarray(0, length);
}

/** Progressively pack selected function bodies into an immutable indexed
 * generation with a sealed vocabulary. When `releaseSelected` is true, each
 * selected entry in `functions` is cleared as soon as its packed bytes are
 * written so old decoded bodies become collectable before workers start.
 * Returned `header` and `bodies` are zero-copy used-prefix views over the
 * retired writer buffers; callers should copy/map them using `.length` and
 * drop references promptly so any capacity slack is collected. */
export function packFunctionCohort(
  functions: (FunctionIR | undefined)[],
  selected: Uint8Array | undefined,
  releaseSelected: boolean,
  weightOf?: (fn: FunctionIR) => number,
): PackedFunctionCohort {
  const selectedList: number[] = [];
  for (let id = 0; id < functions.length; id++) {
    if (selected !== undefined && selected[id] !== 1) continue;
    selectedList.push(id);
  }
  const count = selectedList.length;
  const selectedIds = new Uint32Array(count);
  const offsets = new Uint32Array(count * 2);
  const weights = new Uint32Array(count);
  const vocabulary = createPackedVocabulary();
  const bodyWriter = createByteWriter(
    Math.min(16 * 1048576, Math.max(4096, count * 256)),
  );
  let totalWeight = 0,
    maxBodyBytes = 0;
  for (let index = 0; index < count; index++) {
    const id = selectedList[index] ?? 0;
    const fn = functions[id];
    if (fn === undefined) throw "cohort function invariant";
    selectedIds[index] = id;
    const rawWeight =
      weightOf !== undefined ? weightOf(fn) : functionWeight(fn);
    const weight =
      rawWeight < 1 ? 1 : rawWeight > 2147483647 ? 2147483647 : rawWeight;
    weights[index] = weight;
    totalWeight += weight;
    const start = bodyWriter.length;
    encodeFunction(bodyWriter, vocabulary, fn);
    const end = bodyWriter.length;
    offsets[index * 2] = start;
    offsets[index * 2 + 1] = end;
    const size = end - start;
    if (size > maxBodyBytes) maxBodyBytes = size;
    if (releaseSelected) functions[id] = undefined;
  }
  const headerWriter = createByteWriter(Math.max(1024, count * 12 + 256));
  writeByte(headerWriter, cohortFormatVersion);
  writeUnsigned(headerWriter, count);
  for (let index = 0; index < count; index++) {
    writeUnsigned(headerWriter, selectedIds[index] ?? 0);
    writeUnsigned(headerWriter, offsets[index * 2] ?? 0);
    writeUnsigned(headerWriter, offsets[index * 2 + 1] ?? 0);
  }
  writePackedVocabulary(headerWriter, vocabulary);
  return {
    header: retiredWrittenView(headerWriter),
    bodies: retiredWrittenView(bodyWriter),
    selectedIds,
    offsets,
    weights,
    totalWeight,
    maxBodyBytes,
    vocabulary,
  };
}

/** Progressively pack an entire module generation against one shared sealed
 * vocabulary, partitioning selected functions into a worker-ready
 * `PackedFunctionCohort` and unselected functions into a separate contiguous
 * buffer so whole-module analyses (such as `summarizeEffects`) can read all
 * bodies through a `FunctionBodySource` without retaining decoded IR, and the
 * unselected buffer can be spilled before worker admission. */
export function packCohortGeneration(
  functions: (FunctionIR | undefined)[],
  selected: Uint8Array,
  releaseAll: boolean,
  weightOf?: (fn: FunctionIR) => number,
): PackedCohortGeneration {
  const selectedList: number[] = [];
  const unselectedList: number[] = [];
  for (let id = 0; id < functions.length; id++) {
    if (selected[id] === 1) selectedList.push(id);
    else unselectedList.push(id);
  }
  const selectedCount = selectedList.length;
  const unselectedCount = unselectedList.length;
  const selectedIds = new Uint32Array(selectedCount);
  const offsets = new Uint32Array(selectedCount * 2);
  const weights = new Uint32Array(selectedCount);
  const unselectedIds = new Uint32Array(unselectedCount);
  const unselectedOffsets = new Uint32Array(unselectedCount * 2);
  const vocabulary = createPackedVocabulary();
  const bodyWriter = createByteWriter(
    Math.min(16 * 1048576, Math.max(4096, selectedCount * 256)),
  );
  const unselectedWriter = createByteWriter(
    Math.min(16 * 1048576, Math.max(1024, unselectedCount * 256)),
  );
  let totalWeight = 0,
    maxBodyBytes = 0,
    selIndex = 0,
    unselIndex = 0;
  for (let id = 0; id < functions.length; id++) {
    const fn = functions[id];
    if (fn === undefined) throw "cohort generation function invariant";
    if (selected[id] === 1) {
      selectedIds[selIndex] = id;
      const rawWeight =
        weightOf !== undefined ? weightOf(fn) : functionWeight(fn);
      const weight =
        rawWeight < 1 ? 1 : rawWeight > 2147483647 ? 2147483647 : rawWeight;
      weights[selIndex] = weight;
      totalWeight += weight;
      const start = bodyWriter.length;
      encodeFunction(bodyWriter, vocabulary, fn);
      const end = bodyWriter.length;
      offsets[selIndex * 2] = start;
      offsets[selIndex * 2 + 1] = end;
      const size = end - start;
      if (size > maxBodyBytes) maxBodyBytes = size;
      selIndex++;
    } else {
      unselectedIds[unselIndex] = id;
      const start = unselectedWriter.length;
      encodeFunction(unselectedWriter, vocabulary, fn);
      const end = unselectedWriter.length;
      unselectedOffsets[unselIndex * 2] = start;
      unselectedOffsets[unselIndex * 2 + 1] = end;
      unselIndex++;
    }
    if (releaseAll) functions[id] = undefined;
  }
  const headerWriter = createByteWriter(
    Math.max(1024, selectedCount * 12 + 256),
  );
  writeByte(headerWriter, cohortFormatVersion);
  writeUnsigned(headerWriter, selectedCount);
  for (let index = 0; index < selectedCount; index++) {
    writeUnsigned(headerWriter, selectedIds[index] ?? 0);
    writeUnsigned(headerWriter, offsets[index * 2] ?? 0);
    writeUnsigned(headerWriter, offsets[index * 2 + 1] ?? 0);
  }
  writePackedVocabulary(headerWriter, vocabulary);
  return {
    cohort: {
      header: retiredWrittenView(headerWriter),
      bodies: retiredWrittenView(bodyWriter),
      selectedIds,
      offsets,
      weights,
      totalWeight,
      maxBodyBytes,
      vocabulary,
    },
    unselectedIds,
    unselectedOffsets,
    unselectedBodies: retiredWrittenView(unselectedWriter),
  };
}

/** Indexed `FunctionBodySource` over a packed cohort generation's selected and
 * unselected byte buffers, decoding on demand with zero body retention. */
export function createCohortGenerationBodySource(
  moduleFunctionCount: number,
  generation: PackedCohortGeneration,
): FunctionBodySource {
  const selectedIds = generation.cohort.selectedIds;
  const selectedOffsets = generation.cohort.offsets;
  const selectedBodies = generation.cohort.bodies;
  const unselectedIds = generation.unselectedIds;
  const unselectedOffsets = generation.unselectedOffsets;
  const unselectedBodies = generation.unselectedBodies;
  const vocabulary = generation.cohort.vocabulary;
  const selectedIndexById = new Int32Array(moduleFunctionCount).fill(-1);
  for (let idx = 0; idx < selectedIds.length; idx++) {
    const id = selectedIds[idx];
    if (id !== undefined && id < moduleFunctionCount)
      selectedIndexById[id] = idx;
  }
  const unselectedIndexById = new Int32Array(moduleFunctionCount).fill(-1);
  for (let idx = 0; idx < unselectedIds.length; idx++) {
    const id = unselectedIds[idx];
    if (id !== undefined && id < moduleFunctionCount)
      unselectedIndexById[id] = idx;
  }
  return {
    get: (id: number): FunctionIR => {
      if (!Number.isInteger(id) || id < 0 || id >= moduleFunctionCount)
        throw "missing cohort generation body";
      const selIdx = selectedIndexById[id] ?? -1;
      if (selIdx >= 0) {
        const first = selectedOffsets[selIdx * 2],
          end = selectedOffsets[selIdx * 2 + 1];
        if (first === undefined || end === undefined)
          throw "missing selected cohort generation body";
        return decodeFunction(selectedBodies, first, end, vocabulary);
      }
      const unselIdx = unselectedIndexById[id] ?? -1;
      if (unselIdx >= 0) {
        const first = unselectedOffsets[unselIdx * 2],
          end = unselectedOffsets[unselIdx * 2 + 1];
        if (first === undefined || end === undefined)
          throw "missing unselected cohort generation body";
        return decodeFunction(unselectedBodies, first, end, vocabulary);
      }
      throw "missing cohort generation body";
    },
    release: (_id: number): void => {},
  };
}

/** Open an immutable packed cohort generation inside a worker isolate. */
export function openFunctionCohort(
  headerBytes: Uint8Array,
  bodyBytes: Uint8Array,
): OpenedFunctionCohort {
  const reader = createByteReader(headerBytes);
  if (readByte(reader) !== cohortFormatVersion)
    throw "unknown cohort format version";
  const count = checkedCount(reader);
  const selectedIds = new Uint32Array(count);
  const offsets = new Uint32Array(count * 2);
  let previous = 0;
  for (let index = 0; index < count; index++) {
    selectedIds[index] = readUnsigned(reader);
    const first = readUnsigned(reader);
    const end = readUnsigned(reader);
    if (first !== previous || first >= end || end > bodyBytes.length)
      throw "invalid cohort body extent";
    offsets[index * 2] = first;
    offsets[index * 2 + 1] = end;
    previous = end;
  }
  if (previous !== bodyBytes.length) throw "trailing cohort bodies";
  const vocabulary = readPackedVocabulary(reader);
  if (reader.offset !== reader.end) throw "trailing cohort header bytes";
  const sealedHosts = vocabulary.hostOperations.length;
  const sealedOps = vocabulary.operators.length;
  const sealedCalls = vocabulary.foreignCalls.length;
  const sealedAccesses = vocabulary.foreignAccesses.length;
  return {
    selectedIds,
    offsets,
    vocabulary,
    decode: (index: number): FunctionIR => {
      const first = offsets[index * 2],
        end = offsets[index * 2 + 1];
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        first === undefined ||
        end === undefined ||
        end > bodyBytes.length
      )
        throw "missing cohort body";
      return decodeFunction(bodyBytes, first, end, vocabulary);
    },
    encodeChecked: (writer: ByteWriter, fn: FunctionIR): boolean => {
      encodeFunction(writer, vocabulary, fn);
      if (
        vocabulary.hostOperations.length !== sealedHosts ||
        vocabulary.operators.length !== sealedOps ||
        vocabulary.foreignCalls.length !== sealedCalls ||
        vocabulary.foreignAccesses.length !== sealedAccesses
      )
        return false;
      return true;
    },
  };
}

/** Run `kernel` over every function in `range`, encoding only changed bodies
 * against the sealed vocabulary so worker decoded scratch stays O(1 function). */
export function encodeCohortRangeReply(
  range: CohortRange,
  opened: OpenedFunctionCohort,
  kernel: (fn: FunctionIR) => CohortKernelResult | undefined,
): Uint8Array {
  const count = range.end - range.first;
  const writer = createByteWriter(Math.max(256, count * 16));
  const bodyScratch = createByteWriter(4096);
  writeByte(writer, cohortFormatVersion);
  writeUnsigned(writer, count);
  for (let index = range.first; index < range.end; index++) {
    const fnId = opened.selectedIds[index] ?? 0;
    const fn = opened.decode(index);
    const result = kernel(fn);
    if (result === undefined) {
      writeUnsigned(writer, fnId);
      writeByte(writer, cohortStatusFailed);
      writeUnsigned(writer, 0);
      writeUnsigned(writer, 0);
      continue;
    }
    if (result.rewritten === 0 || result.fn === fn) {
      writeUnsigned(writer, fnId);
      writeByte(writer, cohortStatusUnchanged);
      writeUnsigned(writer, result.visited);
      writeUnsigned(writer, 0);
      continue;
    }
    bodyScratch.length = 0;
    if (!opened.encodeChecked(bodyScratch, result.fn)) {
      writeUnsigned(writer, fnId);
      writeByte(writer, cohortStatusFailed);
      writeUnsigned(writer, 0);
      writeUnsigned(writer, 0);
      continue;
    }
    writeUnsigned(writer, fnId);
    writeByte(writer, cohortStatusChanged);
    writeUnsigned(writer, result.visited);
    writeUnsigned(writer, result.rewritten);
    writeBytes(writer, bodyScratch.bytes.subarray(0, bodyScratch.length));
  }
  return writtenBytes(writer);
}

/** Stream entries from one range reply without decoding function bodies. */
export function decodeCohortRangeEntries(
  replyBytes: Uint8Array,
  onEntry: (
    fnId: number,
    status: number,
    visited: number,
    rewritten: number,
    bodyStart: number,
    bodyEnd: number,
  ) => void,
): number {
  const reader = createByteReader(replyBytes);
  if (readByte(reader) !== cohortFormatVersion)
    throw "unknown cohort reply version";
  const count = checkedCount(reader);
  for (let i = 0; i < count; i++) {
    const fnId = readUnsigned(reader);
    const status = readByte(reader);
    const visited = readUnsigned(reader);
    const rewritten = readUnsigned(reader);
    let bodyStart = 0,
      bodyEnd = 0;
    if (status === cohortStatusChanged) {
      const length = checkedCount(reader);
      bodyStart = reader.offset;
      bodyEnd = bodyStart + length;
      reader.offset = bodyEnd;
    } else if (
      status !== cohortStatusUnchanged &&
      status !== cohortStatusFailed
    )
      throw "invalid cohort entry status";
    onEntry(fnId, status, visited, rewritten, bodyStart, bodyEnd);
  }
  if (reader.offset !== reader.end) throw "trailing cohort reply bytes";
  return count;
}

/** Run a multi-stage function-local batch `kernel` over every function in
 * `range`, encoding per-stage counters and only changed final bodies against
 * the sealed vocabulary so worker decoded scratch stays O(1 function). */
export function encodeCohortBatchRangeReply(
  range: CohortRange,
  opened: OpenedFunctionCohort,
  stageCount: number,
  kernel: (
    fn: FunctionIR,
    selectedIndex: number,
  ) => CohortBatchKernelResult | undefined,
): Uint8Array {
  const count = range.end - range.first;
  const writer = createByteWriter(Math.max(256, count * (16 + stageCount * 4)));
  const bodyScratch = createByteWriter(4096);
  writeByte(writer, cohortFormatVersion);
  writeUnsigned(writer, stageCount);
  writeUnsigned(writer, count);
  for (let index = range.first; index < range.end; index++) {
    const fnId = opened.selectedIds[index] ?? 0;
    const fn = opened.decode(index);
    const result = kernel(fn, index);
    if (
      result === undefined ||
      result.stageVisited.length !== stageCount ||
      result.stageRewritten.length !== stageCount
    ) {
      writeUnsigned(writer, fnId);
      writeByte(writer, cohortStatusFailed);
      continue;
    }
    if (!result.changed) {
      writeUnsigned(writer, fnId);
      writeByte(writer, cohortStatusUnchanged);
      writeByte(writer, result.flags & 0xff);
      for (let s = 0; s < stageCount; s++) {
        writeUnsigned(writer, result.stageVisited[s] ?? 0);
        writeUnsigned(writer, result.stageRewritten[s] ?? 0);
      }
      continue;
    }
    bodyScratch.length = 0;
    if (!opened.encodeChecked(bodyScratch, result.fn)) {
      writeUnsigned(writer, fnId);
      writeByte(writer, cohortStatusFailed);
      continue;
    }
    writeUnsigned(writer, fnId);
    writeByte(writer, cohortStatusChanged);
    writeByte(writer, result.flags & 0xff);
    for (let s = 0; s < stageCount; s++) {
      writeUnsigned(writer, result.stageVisited[s] ?? 0);
      writeUnsigned(writer, result.stageRewritten[s] ?? 0);
    }
    writeBytes(writer, bodyScratch.bytes.subarray(0, bodyScratch.length));
  }
  return writtenBytes(writer);
}

/** Stream multi-stage batch entries from one range reply without decoding
 * function bodies. */
export function decodeCohortBatchRangeEntries(
  replyBytes: Uint8Array,
  expectedStageCount: number,
  onEntry: (
    fnId: number,
    status: number,
    flags: number,
    stageVisited: readonly number[],
    stageRewritten: readonly number[],
    bodyStart: number,
    bodyEnd: number,
  ) => void,
): number {
  const reader = createByteReader(replyBytes);
  if (readByte(reader) !== cohortFormatVersion)
    throw "unknown cohort batch reply version";
  const stageCount = readUnsigned(reader);
  if (stageCount !== expectedStageCount)
    throw "unexpected cohort batch stage count";
  const count = checkedCount(reader);
  const visited: number[] = [];
  const rewritten: number[] = [];
  for (let s = 0; s < stageCount; s++) {
    visited.push(0);
    rewritten.push(0);
  }
  for (let i = 0; i < count; i++) {
    const fnId = readUnsigned(reader);
    const status = readByte(reader);
    if (status === cohortStatusFailed) {
      for (let s = 0; s < stageCount; s++) {
        visited[s] = 0;
        rewritten[s] = 0;
      }
      onEntry(fnId, status, 0, visited, rewritten, 0, 0);
      continue;
    }
    if (status !== cohortStatusUnchanged && status !== cohortStatusChanged)
      throw "invalid cohort batch entry status";
    const flags = readByte(reader);
    for (let s = 0; s < stageCount; s++) {
      visited[s] = readUnsigned(reader);
      rewritten[s] = readUnsigned(reader);
    }
    let bodyStart = 0,
      bodyEnd = 0;
    if (status === cohortStatusChanged) {
      const length = checkedCount(reader);
      bodyStart = reader.offset;
      bodyEnd = bodyStart + length;
      reader.offset = bodyEnd;
    }
    onEntry(fnId, status, flags, visited, rewritten, bodyStart, bodyEnd);
  }
  if (reader.offset !== reader.end) throw "trailing cohort batch reply bytes";
  return count;
}
