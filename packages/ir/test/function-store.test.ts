import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  Block,
  FunctionIR,
  Instruction,
  Terminator,
} from "@tint/ir/scalar";
import {
  dynamicForeignCall,
  type ForeignMemoryAccess,
} from "../src/scalar/foreign.ts";
import {
  cohortStatusChanged,
  cohortStatusFailed,
  cohortStatusUnchanged,
  createByteWriter,
  createCohortGenerationBodySource,
  createFunctionStore,
  createMemorySpillBackend,
  createPackedVocabulary,
  decodeCohortRangeEntries,
  decodeFunction,
  encodeCohortRangeReply,
  encodeFunction,
  openFunctionCohort,
  packCohortGeneration,
  packFunctionCohort,
  writeByte,
  writtenBytes,
  type FunctionStore,
  type SpillPolicy,
} from "@tint/ir/storage";

/** Absent and undefined optional fields are the same field. */
export function withoutUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (value === null || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value))
    if (field !== undefined) result[key] = withoutUndefined(field);
  return result;
}
const span = { start: 3, end: 9 };
const call = dynamicForeignCall(true);
const access: ForeignMemoryAccess = {
  operation: "load",
  type: { kind: "scalar", scalar: "i16" },
  offset: 8,
  minimum: 12,
  stride: 4,
  length: 2,
};
/** One instance of every instruction kind, with and without optional fields. */
const instructions: Instruction[] = [
  { kind: "general-record-is", id: 1, value: 2, record: 3, ...span },
  { kind: "general-record-descriptor", id: 1, value: 2, record: 3, ...span },
  { kind: "function-address", id: 1, target: 4, part: "entry", ...span },
  { kind: "function-address", id: 1, target: 4, part: "signature", ...span },
  { kind: "record-descriptor-address", id: 1, record: 0, ...span },
  { kind: "general-kind", id: 1, value: 2, ...span },
  { kind: "general-is", id: 1, value: 2, type: "undefined", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Uint8Array", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Uint16Array", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Uint32Array", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Float64Array", ...span },
  { kind: "general-is", id: 1, value: 2, type: "object", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Int8Array", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Uint8ClampedArray", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Int16Array", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Int32Array", ...span },
  { kind: "general-is", id: 1, value: 2, type: "Float32Array", ...span },
  { kind: "general-is", id: 1, value: 2, type: "absent", ...span },
  { kind: "general-equal", id: 1, left: 2, right: 3, ...span },
  { kind: "general-none", id: 1, ...span },
  { kind: "general-null", id: 1, ...span, inline: 0 },
  { kind: "general-wrap", id: 1, value: 2, ...span },
  { kind: "general-value", id: 1, value: 2, type: "Uint8Array", ...span },
  { kind: "general-value", id: 1, value: 2, type: "Uint16Array", ...span },
  { kind: "general-value", id: 1, value: 2, type: "Uint32Array", ...span },
  { kind: "general-value", id: 1, value: 2, type: "Float64Array", ...span },
  { kind: "general-value", id: 1, value: 2, type: "Int32Array", ...span },
  { kind: "general-value", id: 1, value: 2, type: "Float16Array", ...span },
  { kind: "general-value", id: 1, value: 2, type: "Float32Array", ...span },
  { kind: "general-value", id: 1, value: 2, type: "BigInt64Array", ...span },
  { kind: "general-value", id: 1, value: 2, type: "BigUint64Array", ...span },
  {
    kind: "general-value",
    id: 1,
    value: 2,
    type: "number",
    unchecked: true,
    ...span,
  },
  { kind: "general-value", id: 1, value: 2, type: "boolean", ...span },
  { kind: "record-has", id: 1, object: 2, record: 3, field: 4, ...span },
  { kind: "record-read", id: 1, object: 2, record: 3, field: 4, ...span },
  {
    kind: "record-slot-read",
    id: 1,
    object: 2,
    record: 3,
    field: 4,
    count: 5,
    index: 6,
    ...span,
  },
  {
    kind: "record-slot-write",
    object: 2,
    record: 3,
    field: 4,
    count: 5,
    index: 6,
    value: 7,
    ...span,
  },
  {
    kind: "shape-match",
    id: 1,
    value: 2,
    shape: 3,
    record: 4,
    ...span,
  },
  {
    kind: "shape-dispatch",
    id: 1,
    receiver: 2,
    site: 3,
    objectRecord: 4,
    siteRecord: 5,
    epochRefField: 0,
    epochBoxRecord: 6,
    epochValueField: 0,
    epochField: 1,
    shape0Field: 2,
    ...span,
  },
  {
    kind: "shape-dispatch",
    id: 1,
    receiver: 2,
    site: 3,
    objectRecord: 4,
    siteRecord: 5,
    epochRefField: 0,
    epochBoxRecord: 6,
    epochValueField: 0,
    epochField: 1,
    shape0Field: 2,
    target0Field: 6,
    ...span,
  },
  {
    kind: "property-load",
    id: 1,
    object: 2,
    site: 3,
    record: 4,
    field: 5,
    count: 6,
    siteRecord: 8,
    siteField: 9,
    inherited: false,
    entries: 1,
    epochRecord: 10,
    epochField: 11,
    ...span,
  },
  {
    kind: "property-load",
    id: 1,
    object: 2,
    site: 3,
    record: 4,
    field: 5,
    count: 6,
    siteRecord: 8,
    siteField: 9,
    inherited: true,
    entries: 4,
    epochRecord: 10,
    epochField: 11,
    spillRecord: 12,
    spillField: 13,
    ...span,
    inline: 0,
  },
  {
    kind: "property-store",
    id: 1,
    object: 2,
    value: 7,
    site: 3,
    record: 4,
    field: 5,
    count: 6,
    siteRecord: 8,
    siteField: 9,
    epochRecord: 10,
    epochField: 11,
    ...span,
  },
  {
    kind: "property-store",
    id: 1,
    object: 2,
    value: 7,
    site: 3,
    record: 4,
    field: 5,
    count: 6,
    siteRecord: 8,
    siteField: 9,
    entries: 4,
    epochRecord: 10,
    epochField: 11,
    ...span,
  },
  {
    kind: "script-entry",
    id: 1,
    callee: 2,
    realm: 3,
    construct: false,
    realmRecord: 13,
    agentField: 14,
    agentRecord: 15,
    activeField: 16,
    objectRecord: 4,
    registerCallField: 5,
    entryRecord: 6,
    invokeField: 7,
    contextField: 8,
    constructibleField: 9,
    contextRecord: 10,
    realmField: 11,
    scriptOrModuleField: 12,
    ...span,
  },
  {
    kind: "script-entry",
    id: 1,
    callee: 2,
    realm: 3,
    construct: true,
    realmRecord: 13,
    agentField: 14,
    agentRecord: 15,
    activeField: 16,
    objectRecord: 4,
    registerCallField: 5,
    entryRecord: 6,
    invokeField: 7,
    contextField: 8,
    constructibleField: 9,
    contextRecord: 10,
    realmField: 11,
    scriptOrModuleField: 12,
    ...span,
    inline: 0,
  },
  {
    kind: "global-cell",
    id: 1,
    scope: 2,
    cache: 3,
    scopeRecord: 4,
    declarativeField: 5,
    objectField: 6,
    globalField: 7,
    globalRecord: 8,
    lexicalEpochField: 9,
    globalObjectField: 10,
    globalObjectRecord: 11,
    propertyEpochField: 12,
    cacheRecord: 13,
    cacheGlobalField: 14,
    cacheLexicalEpochField: 15,
    cacheObjectEpochField: 16,
    cacheCellField: 17,
    cellRecord: 18,
    ...span,
  },
  {
    kind: "global-chain",
    id: 1,
    site: 2,
    siteRecord: 3,
    epochRefField: 4,
    epochBoxRecord: 5,
    epochValueField: 6,
    epochField: 7,
    cellField: 8,
    cellRecord: 9,
    cellValueField: 10,
    rootField: 11,
    valueField: 12,
    ...span,
    inline: 0,
  },
  {
    kind: "element-load",
    id: 1,
    object: 2,
    index: 3,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    storageField: 8,
    ...span,
  },
  {
    kind: "element-store",
    id: 1,
    object: 2,
    index: 3,
    value: 9,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    storageField: 8,
    ...span,
    inline: 2,
  },
  {
    kind: "element-length",
    id: 1,
    object: 2,
    record: 4,
    field: 5,
    elementsRecord: 6,
    lengthField: 7,
    ...span,
  },
  {
    kind: "element-storage",
    id: 1,
    object: 2,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    storageField: 8,
    ...span,
  },
  {
    kind: "element-count",
    id: 1,
    object: 2,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    storageField: 8,
    ...span,
  },
  {
    kind: "general-element-load",
    id: 1,
    object: 2,
    index: 3,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    tagsField: 8,
    refsField: 9,
    numbersField: 10,
    ...span,
  },
  {
    kind: "general-element-load",
    id: 1,
    object: 2,
    index: 3,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    tagsField: 8,
    refsField: 9,
    numbersField: 10,
    numberCountField: 11,
    ...span,
  },
  {
    kind: "general-element-load",
    id: 1,
    object: 2,
    index: 3,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    tagsField: 8,
    refsField: 9,
    numbersField: 10,
    numberCountField: 11,
    inline: 2,
    ...span,
  },
  {
    kind: "general-element-store",
    id: 1,
    object: 2,
    index: 3,
    value: 11,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    tagsField: 8,
    refsField: 9,
    numbersField: 10,
    ...span,
  },
  {
    kind: "general-slot-load",
    id: 1,
    tags: 2,
    refs: 3,
    numbers: 4,
    index: 5,
    ...span,
  },
  {
    kind: "general-slot-store",
    id: 1,
    tags: 2,
    refs: 3,
    numbers: 4,
    index: 5,
    value: 6,
    ...span,
  },
  {
    kind: "element-load",
    id: 1,
    object: 2,
    index: 3,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    storageField: 8,
    cachedStorage: 9,
    cachedCount: 10,
    ...span,
  },
  {
    kind: "element-store",
    id: 1,
    object: 2,
    index: 3,
    value: 9,
    record: 4,
    field: 5,
    elementsRecord: 6,
    countField: 7,
    storageField: 8,
    cachedStorage: 10,
    cachedCount: 11,
    ...span,
  },
  { kind: "boolean-none", id: 1, ...span },
  { kind: "boolean-wrap", id: 1, value: 2, ...span },
  { kind: "boolean-value", id: 1, value: 2, ...span },
  { kind: "boolean-present", id: 1, value: 2, ...span },
  { kind: "primitive-wrap", id: 1, value: 2, ...span },
  { kind: "primitive-reference", id: 1, value: 2, ...span },
  { kind: "function-environment", id: 1, callee: 2, ...span },
  { kind: "function-new", id: 1, target: 2, ...span },
  { kind: "function-new", id: 1, target: 2, environment: 3, ...span },
  {
    kind: "call-indirect",
    id: undefined,
    target: 1,
    callee: 2,
    arguments: [],
    ...span,
  },
  {
    kind: "call-indirect",
    discardResult: true,
    id: undefined,
    target: 1,
    callee: 2,
    arguments: [4],
    ...span,
  },
  {
    kind: "call-indirect",
    receiver: 7,
    id: 9,
    target: 1,
    callee: 2,
    arguments: [3, 4, 300],
    ...span,
  },
  {
    kind: "call-indirect",
    id: 9,
    target: 1,
    callee: 2,
    arguments: [3, 4, 5, 6],
    scriptArguments: [300, 301],
    ...span,
  },
  {
    kind: "call-indirect",
    id: 1,
    target: 2,
    callee: 3,
    arguments: [4],
    scriptArguments: [5],
    tail: true,
    ...span,
  },
  { kind: "script-argument-count", id: 1, ...span },
  { kind: "activation-read", id: 1, field: "top", ...span },
  { kind: "activation-read", id: 1, field: "previous", record: 2, ...span },
  { kind: "activation-read", id: 1, field: "callee", record: 2, ...span },
  {
    kind: "activation-read",
    id: 1,
    field: "argument",
    record: 2,
    index: 3,
    ...span,
  },
  { kind: "script-argument", id: 1, index: 2, ...span },
  { kind: "closure-environment", id: 1, ...span },
  { kind: "string-none", id: 1, ...span },
  { kind: "string-wrap", id: 1, value: 2, ...span },
  { kind: "string-value", id: 1, value: 2, ...span },
  { kind: "string-present", id: 1, value: 2, ...span },
  { kind: "reference-none", id: 1, ...span },
  { kind: "string-reference", id: 1, value: 2, ...span },
  { kind: "reference-string", id: 1, value: 2, ...span },
  { kind: "reference-wrap", id: 1, value: 2, ...span },
  { kind: "reference-value", id: 1, value: 2, ...span },
  { kind: "reference-value", id: 1, value: 2, type: "Float64Array", ...span },
  { kind: "reference-value", id: 1, value: 2, type: "Int16Array", ...span },
  { kind: "reference-value", id: 1, value: 2, type: "reference", ...span },
  { kind: "string-literal", id: 1, value: "", ...span },
  { kind: "string-literal", id: 1, value: "a\u{1F600}\ud800é", ...span },
  { kind: "string-length", id: 1, string: 2, ...span },
  { kind: "string-two-byte", id: 1, string: 2, ...span },
  { kind: "string-from-latin1", id: 1, bytes: 2, begin: 3, limit: 4, ...span },
  { kind: "string-from-utf16", id: 1, bytes: 2, begin: 3, limit: 4, ...span },
  { kind: "bytes-ascii-prefix", id: 1, bytes: 2, begin: 3, limit: 4, ...span },
  { kind: "string-ascii-case", id: 1, string: 2, upper: true, ...span },
  { kind: "string-ascii-case", id: 1, string: 2, upper: false, ...span },
  { kind: "string-flat", id: 1, string: 2, ...span },
  {
    kind: "string-flatten-into",
    id: 1,
    address: 2,
    byteLength: 3,
    string: 4,
    ...span,
  },
  {
    kind: "string-ascii-prefix",
    id: 1,
    string: 2,
    begin: 3,
    limit: 4,
    ...span,
  },
  {
    kind: "string-copy-latin1",
    id: 1,
    string: 2,
    begin: 3,
    limit: 4,
    bytes: 5,
    offset: 6,
    ...span,
  },
  { kind: "string-utf8-length", id: 1, string: 2, begin: 3, limit: 4, ...span },
  {
    kind: "string-write-utf8",
    id: 1,
    string: 2,
    begin: 3,
    limit: 4,
    bytes: 5,
    offset: 6,
    ...span,
  },
  {
    kind: "string-write-utf8",
    id: 1,
    string: 2,
    begin: 3,
    limit: 4,
    bytes: 5,
    offset: 6,
    written: true,
    ...span,
  },
  { kind: "string-from-utf8", id: 1, bytes: 2, begin: 3, limit: 4, ...span },
  { kind: "number-string-cached", id: 1, value: 2, ...span },
  { kind: "number-string-cache", value: 2, string: 3, ...span },
  { kind: "string-index-cached", id: 1, string: 2, ...span },
  { kind: "string-index-cache", string: 2, value: 3, ...span },
  { kind: "string-hash", id: 1, string: 2, ...span },
  {
    kind: "string-split-cached",
    id: 1,
    string: 2,
    separator: 3,
    template: 4,
    ...span,
  },
  { kind: "string-split-cache", string: 2, separator: 3, value: 4, ...span },
  { kind: "gc-epoch", id: 1, ...span },
  { kind: "reference-hash", id: 1, value: 2, ...span },
  {
    kind: "string-from-utf8",
    id: 1,
    bytes: 2,
    begin: 3,
    limit: 4,
    whole: true,
    ...span,
  },
  {
    kind: "string-index-of",
    id: 1,
    string: 2,
    search: 3,
    position: 4,
    reverse: false,
    ...span,
  },
  {
    kind: "string-index-of",
    id: 1,
    string: 2,
    search: 3,
    position: 4,
    reverse: true,
    ...span,
  },
  { kind: "string-code-unit", id: 1, string: 2, index: 3, ...span },
  {
    kind: "string-code-unit",
    id: 1,
    string: 2,
    index: 3,
    inBounds: true,
    ...span,
  },
  {
    kind: "string-code-unit",
    id: 1,
    string: 2,
    index: 3,
    inBounds: false,
    ...span,
  },
  {
    kind: "string-code-unit",
    id: 1,
    string: 2,
    index: 3,
    inBounds: true,
    unitKind: "one-byte",
    ...span,
  },
  {
    kind: "string-code-unit",
    id: 1,
    string: 2,
    index: 3,
    unitKind: "two-byte",
    ...span,
  },
  {
    kind: "string-starts-with",
    id: 1,
    string: 2,
    search: 3,
    position: 4,
    ...span,
  },
  { kind: "string-slice", id: 1, string: 2, begin: 3, limit: 4, ...span },
  { kind: "string-from-code-units", id: 1, values: [2, 3], ...span },
  { kind: "string-concat", id: 1, left: 2, right: 3, ...span },
  { kind: "string-allocate", id: 1, length: 2, twoByte: 3, ...span },
  { kind: "string-write", target: 1, offset: 2, source: 3, ...span },
  {
    kind: "record-new",
    id: 1,
    record: 2,
    arguments: [3, undefined, 4],
    ...span,
  },
  {
    kind: "record-new",
    id: 1,
    record: 2,
    arguments: [3],
    presence: [undefined, 5],
    ...span,
  },
  { kind: "constant", id: 1, value: true, ...span },
  { kind: "constant", id: 1, value: false, ...span },
  { kind: "constant", id: 1, value: 0, ...span },
  { kind: "constant", id: 1, value: -0, ...span },
  { kind: "constant", id: 1, value: -7, ...span },
  { kind: "constant", id: 1, value: 0.1, ...span },
  { kind: "constant", id: 1, value: 1 / 0, ...span },
  { kind: "constant", id: 1, value: -1 / 0, ...span },
  { kind: "constant", id: 1, value: 2 ** 60, ...span },
  { kind: "constant", id: 1, value: 5e-324, ...span },
  { kind: "constant", id: 1, value: Number.MAX_SAFE_INTEGER, ...span },
  { kind: "error-new", error: "TypeError", id: 1, message: 2, ...span },
  { kind: "error-new", error: "Error", id: 1, message: 2, ...span },
  { kind: "error-message", id: 1, value: 2, ...span },
  { kind: "error-is", error: "RangeError", id: 1, value: 2, ...span },
  {
    kind: "host-call",
    operation: "monotonic-time",
    id: 1,
    arguments: [],
    ...span,
  },
  {
    kind: "host-call",
    operation: "write",
    id: undefined,
    arguments: [1, 2],
    ...span,
  },
  { kind: "c-call", call, id: undefined, arguments: [1, 2], ...span },
  { kind: "c-call", call, id: 3, arguments: [], ...span },
  { kind: "c-memory", access, id: 1, arguments: [2], ...span },
  { kind: "array-subarray", id: 1, array: 2, begin: 3, length: 4, ...span },
  {
    kind: "array-view",
    id: 1,
    type: "Uint16Array",
    buffer: 2,
    byteOffset: 3,
    length: 4,
    ...span,
  },
  { kind: "array-buffer-byte-length", id: 1, buffer: 2, ...span },
  {
    kind: "array-atomic",
    operation: "compare-exchange",
    id: 1,
    array: 2,
    index: 3,
    operands: [4, 5],
    ...span,
  },
  {
    kind: "array-atomic",
    operation: "store",
    id: undefined,
    array: 2,
    index: 3,
    operands: [4],
    ...span,
  },
  {
    kind: "array-word64-read",
    id: 1,
    array: 2,
    index: 3,
    scratch: 4,
    ...span,
  },
  {
    kind: "array-word64-write",
    array: 2,
    index: 3,
    scratch: 4,
    ...span,
  },
  {
    kind: "array-word64-fill",
    array: 2,
    scratch: 3,
    from: 4,
    to: 5,
    ...span,
  },
  {
    kind: "array-atomic-word64",
    operation: "compare-exchange",
    array: 2,
    index: 3,
    scratch: 4,
    ...span,
  },
  {
    kind: "bytes-load",
    id: 1,
    array: 2,
    offset: 3,
    element: "f64",
    littleEndian: 4,
    ...span,
  },
  {
    kind: "bytes-store",
    array: 2,
    offset: 3,
    value: 4,
    element: "i32",
    littleEndian: 5,
    ...span,
  },
  {
    kind: "bytes-word64-load",
    array: 2,
    offset: 3,
    scratch: 4,
    littleEndian: 5,
    ...span,
  },
  {
    kind: "bytes-word64-store",
    array: 2,
    offset: 3,
    scratch: 4,
    littleEndian: 5,
    ...span,
  },
  {
    kind: "word64-constant",
    id: 1,
    low: 0xdeadbeef,
    high: 0x12345678,
    ...span,
  },
  { kind: "word64-from-number", id: 1, value: 2, ...span },
  { kind: "word64-to-number", id: 1, value: 2, signed: true, ...span },
  { kind: "word64-to-number", id: 1, value: 2, signed: false, ...span },
  {
    kind: "word64-binary",
    id: 1,
    operator: "xor",
    left: 2,
    right: 3,
    ...span,
  },
  { kind: "word64-unary", id: 1, operator: "not", operand: 2, ...span },
  { kind: "word64-part", id: 1, value: 2, half: "high", ...span },
  { kind: "word64-from-parts", id: 1, low: 2, high: 3, ...span },
  { kind: "array-word64-element", id: 1, array: 2, index: 3, ...span },
  {
    kind: "array-word64-store",
    array: 2,
    index: 3,
    value: 4,
    unchecked: true,
    ...span,
  },
  { kind: "array-word64-store", array: 2, index: 3, value: 4, ...span },
  {
    kind: "weak-slot-new",
    id: 1,
    key: 2,
    value: 3,
    ephemeron: 4,
    ...span,
  },
  { kind: "weak-slot-key", id: 1, cell: 2, ...span },
  { kind: "weak-slot-value", id: 1, cell: 2, ...span },
  { kind: "weak-slot-set-value", cell: 1, value: 2, ...span },
  { kind: "weak-slot-clear", cell: 1, ...span },
  { kind: "reference-vector-new", id: 1, length: 2, ...span },
  { kind: "reference-vector-length", id: 1, vector: 2, ...span },
  { kind: "reference-vector-is", id: 1, vector: 2, ...span },
  { kind: "reference-vector-read", id: 1, vector: 2, index: 3, ...span },
  { kind: "reference-vector-write", vector: 1, index: 2, value: 3, ...span },
  {
    kind: "reference-vector-copy",
    source: 1,
    target: 2,
    count: 3,
    rebase: true,
    ...span,
  },
  {
    kind: "reference-vector-copy",
    source: 1,
    target: 2,
    count: 3,
    rebase: false,
    ...span,
  },
  { kind: "array-new", id: 1, type: "Uint16Array", length: 2, ...span },
  { kind: "array-fill", array: 1, value: 2, from: 3, to: 4, ...span },
  { kind: "array-new", id: 1, type: "Int8Array", length: 2, ...span },
  { kind: "array-new", id: 1, type: "Uint8ClampedArray", length: 2, ...span },
  { kind: "array-new", id: 1, type: "Int16Array", length: 2, ...span },
  { kind: "array-new", id: 1, type: "Int32Array", length: 2, ...span },
  { kind: "array-new", id: 1, type: "Float32Array", length: 2, ...span },
  { kind: "array-length", id: 1, array: 2, ...span },
  { kind: "array-buffer", id: 1, array: 2, ...span },
  { kind: "array-byte-offset", id: 1, array: 2, ...span },
  { kind: "array-byte-length", id: 1, array: 2, ...span },
  { kind: "array-valid", id: 1, array: 2, index: 3, ...span },
  { kind: "array-read", id: 1, array: 2, index: 3, ...span },
  { kind: "array-element", id: 1, array: 2, index: 3, ...span },
  { kind: "array-copy", id: 1, array: 2, source: 3, offset: 4, ...span },
  { kind: "array-write", array: 1, index: 2, value: 3, ...span },
  { kind: "array-store", array: 1, index: 2, value: 3, ...span },
  { kind: "undefined", id: 1, ...span },
  { kind: "optional-wrap", id: 1, value: 2, ...span },
  { kind: "optional-present", id: 1, value: 2, ...span },
  { kind: "optional-value", id: 1, value: 2, ...span },
  { kind: "optional-value-or", id: 1, value: 2, fallback: 3, ...span },
  { kind: "load", id: 1, slot: 2, ...span },
  { kind: "store", slot: 1, value: 2, ...span },
  { kind: "unary", id: 1, operator: "-", operand: 2, ...span },
  { kind: "binary", id: 1, operator: ">>>", left: 2, right: 3, ...span },
  { kind: "call", id: undefined, target: 1, arguments: [], ...span },
  {
    kind: "call",
    receiver: 5,
    id: 2,
    target: 1,
    environment: "inherit",
    arguments: [3],
    ...span,
    inline: 2,
  },
  {
    kind: "call",
    id: 2,
    target: 1,
    environment: "inherit",
    arguments: [3],
    ...span,
  },
  { kind: "call", receiver: 0, id: 2, target: 1, arguments: [3], ...span },
];
const terminators: Terminator[] = [
  {
    kind: "record",
    object: 1,
    record: 2,
    field: 3,
    operation: "write",
    slot: 4,
    consequent: 5,
    alternate: 6,
    ...span,
  },
  {
    kind: "record",
    object: 1,
    record: 2,
    field: 3,
    operation: "delete",
    slot: 4,
    consequent: 5,
    alternate: 6,
    ...span,
  },
  {
    kind: "record-cell",
    object: 1,
    record: 2,
    field: 3,
    operation: "initialize",
    slot: 4,
    consequent: 5,
    alternate: 6,
    initialized: true,
    ...span,
  },
  {
    kind: "record-cell",
    object: 1,
    record: 2,
    field: 3,
    operation: "read",
    slot: 4,
    consequent: 5,
    alternate: 6,
    ...span,
  },
  { kind: "trap", ...span },
  { kind: "throw-literal", value: "boom", ...span },
  { kind: "throw", value: 1, ...span, inline: 1 },
  { kind: "jump", target: 1, ...span },
  {
    kind: "cell",
    cell: 1,
    operation: "write",
    slot: 2,
    consequent: 3,
    alternate: 4,
    ...span,
  },
  { kind: "branch", condition: 1, consequent: 2, alternate: 3, ...span },
  { kind: "return", value: undefined, ...span },
  { kind: "return", value: 4, ...span },
];
/** Every kind of the IR: adding one fails to type-check until it is listed
 * here, and the round-trip test requires an instance of each. */
const instructionKinds: { readonly [K in Instruction["kind"]]: true } = {
  "array-atomic": true,
  "array-atomic-word64": true,
  "array-buffer": true,
  "array-buffer-byte-length": true,
  "array-byte-length": true,
  "array-byte-offset": true,
  "array-copy": true,
  "array-element": true,
  "array-length": true,
  "array-new": true,
  "array-fill": true,
  "array-read": true,
  "array-store": true,
  "array-subarray": true,
  "array-valid": true,
  "array-view": true,
  "array-word64-element": true,
  "array-word64-fill": true,
  "array-word64-read": true,
  "array-word64-store": true,
  "array-word64-write": true,
  "array-write": true,
  binary: true,
  "boolean-none": true,
  "boolean-present": true,
  "boolean-value": true,
  "boolean-wrap": true,
  "bytes-load": true,
  "bytes-store": true,
  "bytes-word64-load": true,
  "bytes-word64-store": true,
  "c-call": true,
  "c-memory": true,
  call: true,
  "call-indirect": true,
  "activation-read": true,
  "script-argument-count": true,
  "script-argument": true,
  "closure-environment": true,
  constant: true,
  "error-is": true,
  "error-message": true,
  "error-new": true,
  "function-address": true,
  "function-environment": true,
  "function-new": true,
  "general-equal": true,
  "general-is": true,
  "general-kind": true,
  "general-none": true,
  "general-null": true,
  "general-record-descriptor": true,
  "general-record-is": true,
  "general-value": true,
  "general-wrap": true,
  "host-call": true,
  load: true,
  "optional-present": true,
  "optional-value": true,
  "optional-value-or": true,
  "optional-wrap": true,
  "primitive-reference": true,
  "primitive-wrap": true,
  "record-descriptor-address": true,
  "record-has": true,
  "record-new": true,
  "record-read": true,
  "record-slot-read": true,
  "record-slot-write": true,
  "shape-match": true,
  "shape-dispatch": true,
  "property-load": true,
  "property-store": true,
  "script-entry": true,
  "global-cell": true,
  "global-chain": true,
  "element-load": true,
  "element-store": true,
  "general-element-load": true,
  "general-element-store": true,
  "general-slot-load": true,
  "general-slot-store": true,
  "element-length": true,
  "element-storage": true,
  "element-count": true,
  "reference-none": true,
  "reference-string": true,
  "reference-value": true,
  "reference-vector-copy": true,
  "reference-vector-is": true,
  "reference-vector-length": true,
  "reference-vector-new": true,
  "reference-vector-read": true,
  "reference-vector-write": true,
  "reference-wrap": true,
  store: true,
  "string-allocate": true,
  "string-code-unit": true,
  "string-concat": true,
  "string-from-code-units": true,
  "string-length": true,
  "string-two-byte": true,
  "string-from-latin1": true,
  "string-from-utf16": true,
  "string-copy-latin1": true,
  "string-ascii-prefix": true,
  "string-utf8-length": true,
  "string-write-utf8": true,
  "string-from-utf8": true,
  "number-string-cached": true,
  "number-string-cache": true,
  "string-index-cached": true,
  "string-index-cache": true,
  "string-hash": true,
  "string-split-cached": true,
  "string-split-cache": true,
  "gc-epoch": true,
  "reference-hash": true,
  "bytes-ascii-prefix": true,
  "string-ascii-case": true,
  "string-flat": true,
  "string-flatten-into": true,
  "string-index-of": true,
  "string-literal": true,
  "string-none": true,
  "string-present": true,
  "string-reference": true,
  "string-slice": true,
  "string-starts-with": true,
  "string-value": true,
  "string-wrap": true,
  "string-write": true,
  unary: true,
  undefined: true,
  "weak-slot-clear": true,
  "weak-slot-key": true,
  "weak-slot-new": true,
  "weak-slot-set-value": true,
  "weak-slot-value": true,
  "word64-binary": true,
  "word64-constant": true,
  "word64-from-number": true,
  "word64-from-parts": true,
  "word64-part": true,
  "word64-to-number": true,
  "word64-unary": true,
};
const terminatorKinds: { readonly [K in Terminator["kind"]]: true } = {
  branch: true,
  cell: true,
  jump: true,
  record: true,
  "record-cell": true,
  return: true,
  throw: true,
  "throw-literal": true,
  trap: true,
};
function everyKind(id: number): FunctionIR {
  const blocks: Block[] = terminators.map((terminator, index) => ({
    id: index,
    instructions:
      index === 0 ? instructions : instructions.slice(index, index + 2),
    terminator,
    ...(index === 2 ? { exception: { target: 1, slot: 3 } } : {}),
  }));
  return {
    id,
    name: "every$kind" + id,
    exported: id % 2 === 0,
    parameters: [0, 1],
    slots: [
      "general",
      "number",
      "word64",
      "optional-string",
      "Float64Array",
      "Int8Array",
      "Uint8ClampedArray",
      "Int16Array",
      "Int32Array",
      "Float32Array",
    ],
    integerSlots: [1],
    // A round trip only: bounds reach 2^53 - 1.
    safeIntegerSlots: [1, 3],
    safeIntegerBounds: [0, 9007199254740991],
    returnType: "void",
    entry: 0,
    blocks,
    receiverSlot: 2,
    closureEnvironment: 1,
    environment: {
      byteLength: 32,
      cells: [
        { type: "number", stateOffset: 8, valueOffset: 16, mutable: true },
        {
          type: "reference",
          borrowed: true,
          stateOffset: 9,
          valueOffset: 24,
          mutable: false,
        },
      ],
    },
    debug: {
      variables: [
        { name: "a", start: 1, end: 2, parameter: true },
        { name: "b", start: 3, end: 4, parameter: false, record: 2 },
        { name: "c", start: 5, end: 6, parameter: false, inline: 0 },
        { name: "d", start: 5, end: 6, parameter: false, record: 1, inline: 0 },
      ],
      slots: [{ slot: 1, variable: 0 }],
      values: [{ variable: 1, value: 3, after: -1 }],
      inlineSites: [
        { callee: "f", start: 1, end: 9 },
        { callee: "g", start: 2, end: 3, parent: 0 },
      ],
    },
  };
}
function minimal(id: number): FunctionIR {
  return {
    id,
    name: "minimal",
    exported: false,
    parameters: [],
    slots: [],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "constant", id: 0, value: id, start: 0, end: 0 },
        ],
        terminator: { kind: "return", value: 0, start: 0, end: 0 },
      },
    ],
  };
}
function roundTrip(fn: FunctionIR): FunctionIR {
  const writer = createByteWriter(),
    vocabulary = createPackedVocabulary();
  encodeFunction(writer, vocabulary, fn);
  const copy = createByteWriter();
  encodeFunction(copy, vocabulary, fn);
  // Deterministic: the same body always encodes to the same bytes.
  assert.deepEqual(
    writer.bytes.subarray(0, writer.length),
    copy.bytes.subarray(0, copy.length),
  );
  return decodeFunction(writer.bytes, 0, writer.length, vocabulary);
}

test("packed functions round-trip every instruction kind and optional field", () => {
  assert.deepEqual(
    [...new Set(instructions.map((op) => op.kind))].sort(),
    Object.keys(instructionKinds).sort(),
  );
  assert.deepEqual(
    [...new Set(terminators.map((terminator) => terminator.kind))].sort(),
    Object.keys(terminatorKinds).sort(),
  );
  const fn = everyKind(4);
  const decoded = roundTrip(fn);
  assert.deepStrictEqual(withoutUndefined(decoded), withoutUndefined(fn));
  // Optional fields that were absent stay absent; present ones stay present.
  const block = decoded.blocks[0]!;
  const environmentFree = block.instructions.find(
    (op) => op.kind === "function-new" && op.environment === undefined,
  )!;
  assert.equal("environment" in environmentFree, false);
  const outOfBounds = block.instructions.find(
    (op) => op.kind === "string-code-unit" && op.inBounds === false,
  );
  assert.ok(outOfBounds);
  const zero = block.instructions.filter((op) => op.kind === "constant");
  assert.ok(zero.some((op) => Object.is(op.value, -0)));
  const c = block.instructions.find((op) => op.kind === "c-call")!;
  // Foreign descriptors are interned by reference, not serialized.
  assert.equal(c.kind === "c-call" && c.call, call);
  assert.deepStrictEqual(roundTrip(minimal(7)), minimal(7));
  assert.deepStrictEqual(
    withoutUndefined(roundTrip({ ...everyKind(1), import: true })),
    withoutUndefined({ ...everyKind(1), import: true }),
  );
  assert.deepStrictEqual(
    withoutUndefined(
      roundTrip({
        ...everyKind(2),
        scriptEntry: true,
        noLegacyArguments: true,
      }),
    ),
    withoutUndefined({
      ...everyKind(2),
      scriptEntry: true,
      noLegacyArguments: true,
    }),
  );
});

test("packed functions preserve every NativeErrorKind in error-new and error-is", () => {
  const errorKinds = [
    "TypeError",
    "RangeError",
    "Error",
    "ReferenceError",
  ] as const;
  const fn: FunctionIR = {
    ...minimal(9),
    blocks: [
      {
        id: 0,
        instructions: [
          ...errorKinds.map((error, index) => ({
            kind: "error-new" as const,
            error,
            id: index + 1,
            message: 0,
            ...span,
          })),
          ...errorKinds.map((error, index) => ({
            kind: "error-is" as const,
            error,
            id: errorKinds.length + index + 1,
            value: index + 1,
            ...span,
          })),
        ],
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  assert.deepStrictEqual(withoutUndefined(roundTrip(fn)), withoutUndefined(fn));
});

function filled(
  policy: SpillPolicy,
  chunkBytes: number,
): {
  store: FunctionStore;
  originals: FunctionIR[];
} {
  const store = createFunctionStore({
    policy,
    residentBytes: policy === "budget" ? 4096 : Number.MAX_SAFE_INTEGER,
    packedBytes: policy === "budget" ? 2048 : Number.MAX_SAFE_INTEGER,
    chunkBytes,
    backend: policy === "memory" ? undefined : createMemorySpillBackend(),
  });
  const originals: FunctionIR[] = [];
  for (let id = 0; id < 64; id++) {
    const fn = id % 3 === 0 ? everyKind(id) : minimal(id);
    originals.push(fn);
    store.put(fn);
  }
  return { store, originals };
}

for (const policy of ["memory", "budget", "all"] as const)
  test(`function store returns every body under the ${policy} policy`, () => {
    const { store, originals } = filled(policy, 512);
    // Replace a third of the bodies twice: superseded records are compacted.
    for (let round = 0; round < 2; round++)
      for (let id = 0; id < 64; id += 3) {
        const fn = minimal(id);
        originals[id] = fn;
        store.put(fn);
      }
    for (let pass = 0; pass < 2; pass++)
      for (let id = 0; id < 64; id++) {
        const fn = store.get(id);
        assert.deepStrictEqual(
          withoutUndefined(fn),
          withoutUndefined(originals[id]),
        );
        store.release(id);
      }
    const statistics = store.statistics();
    if (policy === "memory") {
      assert.equal(statistics.spilledChunks, 0);
      // Resident bodies are returned as stored.
      const fresh = minimal(5);
      store.put(fresh);
      assert.equal(store.get(5), fresh);
    } else {
      assert.ok(statistics.spilledChunks > 0);
      assert.ok(statistics.reloadedChunks > 0);
      assert.ok(statistics.decoded > 0);
    }
    if (policy === "all") assert.equal(statistics.peakResidentBytes, 0);
    store.close();
    assert.throws(() => store.put(minimal(0)));
  });

test("the store bounds packed memory under the budget policy", () => {
  const { store } = filled("budget", 256);
  const statistics = store.statistics();
  // One open chunk plus the chunk being sealed may exceed the budget.
  assert.ok(statistics.peakPackedBytes < 2048 + 5 * 512);
  for (let id = 0; id < 64; id++) store.get(id);
  assert.ok(store.statistics().peakResidentBytes <= 4096 + 40000);
  store.close();
});

test("function cohort packs with sealed vocabulary, preserves foreign/debug fidelity, releases selected bodies, and rejects unsealed vocab writes", () => {
  const originals: FunctionIR[] = [
    everyKind(0),
    minimal(1),
    everyKind(2),
    minimal(3),
  ];
  const retained: (FunctionIR | undefined)[] = originals.slice();
  // Select functions 0 and 2 (both have every foreign/host/debug construct).
  const selected = new Uint8Array([1, 0, 1, 0]);
  const packed = packFunctionCohort(retained, selected, true);
  // Selected bodies are progressively released; unselected remain intact.
  assert.equal(retained[0], undefined);
  assert.equal(retained[1], originals[1]);
  assert.equal(retained[2], undefined);
  assert.equal(retained[3], originals[3]);
  assert.deepEqual([...packed.selectedIds], [0, 2]);

  const opened = openFunctionCohort(packed.header, packed.bodies);
  // Decode both selected functions inside the worker and verify exact fidelity.
  assert.deepStrictEqual(
    withoutUndefined(opened.decode(0)),
    withoutUndefined(originals[0]),
  );
  assert.deepStrictEqual(
    withoutUndefined(opened.decode(1)),
    withoutUndefined(originals[2]),
  );

  // Encode a range reply: index 0 changed (re-encoded through sealed vocab),
  // index 1 unchanged (omits body bytes).
  const reply = encodeCohortRangeReply({ first: 0, end: 2 }, opened, (fn) =>
    fn.id === 0
      ? { fn: { ...fn, name: "rewritten_0" }, visited: 11, rewritten: 1 }
      : { fn, visited: 7, rewritten: 0 },
  );
  const entries: {
    fnId: number;
    status: number;
    visited: number;
    rewritten: number;
    decoded?: FunctionIR;
  }[] = [];
  decodeCohortRangeEntries(
    reply,
    (fnId, status, visited, rewritten, bStart, bEnd) => {
      entries.push({
        fnId,
        status,
        visited,
        rewritten,
        ...(status === cohortStatusChanged
          ? {
              decoded: decodeFunction(reply, bStart, bEnd, packed.vocabulary),
            }
          : {}),
      });
    },
  );
  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.fnId, 0);
  assert.equal(entries[0]?.status, cohortStatusChanged);
  assert.equal(entries[0]?.visited, 11);
  assert.equal(entries[0]?.rewritten, 1);
  assert.deepStrictEqual(withoutUndefined(entries[0]?.decoded), {
    ...(withoutUndefined(originals[0]) as Record<string, unknown>),
    name: "rewritten_0",
  });
  assert.equal(entries[1]?.fnId, 2);
  assert.equal(entries[1]?.status, cohortStatusUnchanged);
  assert.equal(entries[1]?.visited, 7);
  assert.equal(entries[1]?.rewritten, 0);

  // Sealed vocabulary must reject a worker output introducing a new operator.
  const minOnly = packFunctionCohort([minimal(0)], undefined, false);
  const minOpened = openFunctionCohort(minOnly.header, minOnly.bodies);
  const badReply = encodeCohortRangeReply(
    { first: 0, end: 1 },
    minOpened,
    (fn) => ({
      fn: {
        ...fn,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 1, ...span },
              {
                kind: "binary",
                id: 1,
                operator: "+",
                left: 0,
                right: 0,
                ...span,
              },
            ],
            terminator: { kind: "return", value: undefined, ...span },
          },
        ],
      },
      visited: 2,
      rewritten: 1,
    }),
  );
  let badStatus = -1;
  decodeCohortRangeEntries(badReply, (_id, status) => {
    badStatus = status;
  });
  assert.equal(badStatus, cohortStatusFailed);
});

test("cohort packing returns zero-copy used-prefix views while writtenBytes keeps snapshot semantics", () => {
  // writtenBytes must retain snapshot isolation for mutable ByteWriter callers.
  const writer = createByteWriter(32);
  writeByte(writer, 11);
  writeByte(writer, 22);
  const snapshot = writtenBytes(writer);
  assert.equal(snapshot.byteLength, 2);
  assert.equal(snapshot.buffer.byteLength, 2);
  writer.bytes[0] = 99;
  writeByte(writer, 33);
  assert.deepEqual([...snapshot], [11, 22]);

  // packFunctionCohort returns used-prefix views over the retired writer
  // backing (byteOffset === 0, byteLength === length < buffer.byteLength when
  // writer capacity has slack) and copies cleanly into exact-length wire views.
  const fns: FunctionIR[] = [everyKind(0), minimal(1), minimal(2)];
  const packed = packFunctionCohort(fns.slice(), undefined, true);
  assert.equal(packed.bodies.byteOffset, 0);
  assert.equal(packed.bodies.byteLength, packed.bodies.length);
  assert.ok(packed.bodies.buffer.byteLength > packed.bodies.byteLength);
  assert.equal(packed.header.byteOffset, 0);
  assert.equal(packed.header.byteLength, packed.header.length);
  assert.ok(packed.header.buffer.byteLength > packed.header.byteLength);

  // Poison spare capacity beyond logical length to prove no consumer reads it.
  const bodyBacking = new Uint8Array(packed.bodies.buffer);
  bodyBacking.fill(0xff, packed.bodies.length);
  const headerBacking = new Uint8Array(packed.header.buffer);
  headerBacking.fill(0xff, packed.header.length);

  // Copy into an exact-length wire buffer (matching coordinator mapMemory handoff).
  const wire = new Uint8Array(packed.header.length + packed.bodies.length);
  wire.set(packed.header, 0);
  wire.set(packed.bodies, packed.header.length);
  const openedFromView = openFunctionCohort(packed.header, packed.bodies);
  const openedFromWire = openFunctionCohort(
    wire.subarray(0, packed.header.length),
    wire.subarray(packed.header.length),
  );
  for (let i = 0; i < fns.length; i++) {
    assert.deepStrictEqual(
      withoutUndefined(openedFromView.decode(i)),
      withoutUndefined(fns[i]),
    );
    assert.deepStrictEqual(
      withoutUndefined(openedFromWire.decode(i)),
      withoutUndefined(fns[i]),
    );
  }

  // Empty cohort releases its backing completely (length === 0, backing 0).
  const emptyPacked = packFunctionCohort(
    fns.slice(),
    new Uint8Array([0, 0, 0]),
    true,
  );
  assert.equal(emptyPacked.bodies.length, 0);
  assert.equal(emptyPacked.bodies.buffer.byteLength, 0);

  // packCohortGeneration also uses zero-copy views for selected and unselected
  // bodies, respects logical length, and releases empty unselected backing.
  const gen = packCohortGeneration(
    fns.slice(),
    new Uint8Array([1, 0, 1]),
    true,
  );
  assert.equal(gen.cohort.bodies.byteOffset, 0);
  assert.ok(gen.cohort.bodies.buffer.byteLength > gen.cohort.bodies.byteLength);
  assert.equal(gen.unselectedBodies.byteOffset, 0);
  assert.ok(
    gen.unselectedBodies.buffer.byteLength > gen.unselectedBodies.byteLength,
  );
  new Uint8Array(gen.cohort.bodies.buffer).fill(0xee, gen.cohort.bodies.length);
  new Uint8Array(gen.unselectedBodies.buffer).fill(
    0xdd,
    gen.unselectedBodies.length,
  );
  const source = createCohortGenerationBodySource(fns.length, gen);
  for (let i = 0; i < fns.length; i++) {
    assert.deepStrictEqual(
      withoutUndefined(source.get(i)),
      withoutUndefined(fns[i]),
    );
  }
  const allSelectedGen = packCohortGeneration(
    fns.slice(),
    new Uint8Array([1, 1, 1]),
    true,
  );
  assert.equal(allSelectedGen.unselectedBodies.length, 0);
  assert.equal(allSelectedGen.unselectedBodies.buffer.byteLength, 0);
});

test("packed functions round-trip large UTF-16 string literals across chunk boundaries", () => {
  const literals = [
    "",
    "a".repeat(31),
    "b".repeat(32),
    "c".repeat(33),
    "d".repeat(64),
    "e".repeat(65),
    ("a\u{1F600}\ud800é" + "0123456789abcdef").repeat(4096),
  ];
  const fn: FunctionIR = {
    id: 0,
    name: "large-strings",
    exported: false,
    parameters: [],
    returnType: "void",
    slots: [],
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: literals.map((value, id) => ({
          kind: "string-literal" as const,
          id,
          value,
          ...span,
        })),
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  assert.deepStrictEqual(withoutUndefined(roundTrip(fn)), withoutUndefined(fn));
});

test("packed functions round-trip declaredLength and prefixArity call-indirect metadata", () => {
  const fn: FunctionIR = {
    id: 0,
    name: "padded-callback",
    exported: false,
    parameters: [0, 1],
    declaredLength: 1,
    returnType: "number",
    slots: ["number", "number"],
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...span },
          {
            kind: "call-indirect",
            prefixArity: true,
            id: 1,
            target: 1,
            callee: 2,
            arguments: [0, 3],
            ...span,
          },
          {
            kind: "call-indirect",
            discardResult: true,
            prefixArity: true,
            id: undefined,
            target: 1,
            callee: 2,
            arguments: [0, 3],
            ...span,
          },
        ],
        terminator: { kind: "return", value: 1, ...span },
      },
    ],
  };
  assert.deepStrictEqual(withoutUndefined(roundTrip(fn)), withoutUndefined(fn));
});

test("packed functions preserve record-new variant index", () => {
  const fn: FunctionIR = {
    ...minimal(10),
    blocks: [
      {
        id: 0,
        instructions: [
          {
            kind: "record-new",
            id: 1,
            record: 2,
            variant: 3,
            arguments: [0],
            ...span,
          },
        ],
        terminator: { kind: "return", value: undefined, ...span },
      },
    ],
  };
  assert.deepStrictEqual(withoutUndefined(roundTrip(fn)), withoutUndefined(fn));
});
