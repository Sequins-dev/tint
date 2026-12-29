import { copyLatin1, latin1Text } from "@tint/foundation/text/latin1";
import { setScriptMap, syncScriptMapNumbers } from "./collection-data.ts";
import {
  adoptByteStorage,
  createByteStorage,
  byteStorageData,
  detachByteStorage,
  type ByteStorage,
} from "../bytes/index.ts";
import {
  allocGeneralRefs,
  arrayElementCount,
  ensureGeneralNumbers,
  firstCapacity,
  noGeneralRefs,
  noGeneralTags,
  noNumbers,
  readArrayElement,
  writeGeneralSlot,
  type ArrayElements,
} from "./array-elements.ts";
import { createArrayObject } from "./arrays.ts";
import {
  bigIntFromString,
  bigIntToString,
  viewBigIntValue,
} from "./bigints.ts";
import { bufferStorageWindow } from "./buffer-storage.ts";
import { toObjectValue } from "./boxing.ts";
import { stringValue } from "./coercion.ts";
import { createRuntimeError, type ErrorRealm } from "./errors.ts";
import {
  callObjectValueOrThrow,
  constructObjectValueOrThrow,
} from "./fused-results.ts";
import { builtinFunction, builtinProperty } from "./intrinsics.ts";
import {
  closeScriptIterator,
  getScriptIterator,
  stepScriptIterator,
} from "./iteration.ts";
import {
  allocOrdinaryObject0,
  ensurePrototypeChildShape,
  objectPrototype,
  sharedRareSlotsForMethods,
  createObjectLiteralSite,
  ensureExoticSlots,
  exoticSlots,
  createDataProperty,
  createObject,
  getOwnProperty,
  getProperty,
  hasProperty,
  ownKeys,
  promiseData,
  propertyAccessor,
  propertyEnumerable,
  propertyMapKeys,
  setFastValue,
  storedValue,
  type ObjectInternalMethods,
  type ObjectHooks,
  type ObjectLiteralSite,
  type OrdinaryObject,
  type OrdinaryPropertyShape,
  objectFlagArrayData,
  objectFlagDictionary,
  objectFlagExtensible,
  objectFlagUsedAsPrototype,
  objectFlagsPackedArray0,
} from "./operations.ts";
import { createRegExpLiteral } from "./regexp-runtime.ts";
import { createSetData } from "./set-data.ts";
import {
  registeredSymbol,
  scriptPropertyKeyOrder,
  symbolDescriptiveString,
  viewSymbolValue,
  wellKnownSymbol,
  type ScriptPropertyKey,
} from "./symbols.ts";
import {
  createTypedArrayView,
  typedArrayWindow,
  type TypedArrayData,
  type TypedArrayElementKind,
} from "./typed-array-data.ts";
import { viewObjectValue } from "./values.ts";
import { arrayLikeValues } from "./array-like.ts";

type ScriptObject = OrdinaryObject<ScriptPropertyKey, unknown>;
type ScriptShape = OrdinaryPropertyShape<ScriptPropertyKey, unknown>;

interface EncodedShape {
  readonly shape: ScriptShape;
  readonly id: number;
  readonly keys: readonly string[];
  readonly slots: readonly number[];
  readonly contiguous: boolean;
}

/** Guards temporary negative internalPropertyEpoch marks and pooled scratch
 * tables against re-entrant serialization triggered by a getter. */
let activeFastMark = false;
const fastMarkBase = 1000000000;
const recentStringSlots = 32;
const recentStringMaxUnits = 32;
const pooledMarkedObjects: ScriptObject[] = [];
const pooledMarkedEpochs: number[] = [];
const pooledMarkedIndices: number[] = [];
const pooledEncodedShapes: EncodedShape[] = [];
const pooledEncodeStrings: (string | undefined)[] = [];
let activeFastDecode = false;
const pooledDecodeObjects: (ScriptObject | undefined)[] = [];
const pooledDecodeKeys: string[] = [];
const pooledDecodeShapes: ObjectLiteralSite[] = [];
const pooledDecodeStrings: (string | undefined)[] = [];

function clearRecentStrings(table: (string | undefined)[]): void {
  if (table.length < recentStringSlots) {
    while (table.length < recentStringSlots) table.push(undefined);
    return;
  }
  for (let index = 0; index < recentStringSlots; index++)
    table[index] = undefined;
}

/** Fresh packed array when `prototype` is already marked as a prototype. */
function createMarkedPackedArrayObject(
  prototype: ScriptObject,
  shape: ScriptShape | undefined,
  elements: ArrayElements<ScriptPropertyKey, unknown>,
  methods: ObjectInternalMethods<ScriptPropertyKey, unknown>,
): ScriptObject {
  return allocOrdinaryObject0(
    shape ??
      ensurePrototypeChildShape<ScriptPropertyKey, unknown>(
        prototype,
        undefined,
      ),
    objectFlagsPackedArray0,
    elements,
    sharedRareSlotsForMethods<ScriptPropertyKey, unknown>(methods),
  );
}

/** Fresh ordinary object when `prototype` is already marked as a prototype. */
function createMarkedOrdinaryObject(
  prototype: ScriptObject,
  shape: ScriptShape | undefined,
  epoch: number,
): ScriptObject {
  return {
    internalShape:
      shape ??
      ensurePrototypeChildShape<ScriptPropertyKey, unknown>(
        prototype,
        undefined,
      ),
    internalFlags: objectFlagExtensible,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0: undefined,
    internalValue1: undefined,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}

/** Native worker hosts prepare and validate grants before publishing a packet.
 * The codec only refers to grant indices. It never moves native ownership. */
export interface WorkerCloneAttachments {
  encode?(object: ScriptObject): number | undefined;
  /** The grant index of a transferable platform object (e.g. MessagePort or
   * ReadableStream) listed in structuredClone's transfer list. */
  encodePlatform?(object: ScriptObject): number | undefined;
  /** Attach an already-cloned realm object (e.g. CryptoKey) to the transfer/
   * attachment table and return its grant index. */
  attachObject?(object: ScriptObject): number;
  /** The grant index of the shared block that `buffer`, the buffer of a
   * typed program's native typed array (or a typed SharedArrayBuffer
   * itself), views; undefined for an ordinary buffer, which is copied. */
  encodeNativeBuffer?(buffer: unknown): number | undefined;
  decode?(index: number): ScriptObject | undefined;
  /** Strings of at least this many code units are offered to
   * encodeString. */
  readonly sharedStringUnits?: number;
  /** The grant index of a shared body holding `value` (a string of at least
   * sharedStringUnits units), or undefined to copy it into the message. */
  encodeString?(value: string): number | undefined;
  /** The string of a shared-body grant, or undefined for an invalid one. */
  decodeString?(index: number): string | undefined;
}

export function throwWorkerCloneError(
  realm: ErrorRealm,
  message: string,
): never {
  const constructor = realm.constructors.get("dom-exception");
  if (constructor !== undefined)
    throw constructObjectValueOrThrow(
      realm,
      constructor,
      [message, "DataCloneError"],
      realm.objectPrototype,
    );
  const error = createRuntimeError(realm, "error");
  builtinProperty(
    error,
    "name",
    "DataCloneError",
    true,
    false,
    realm.objectHooks,
  );
  builtinProperty(error, "message", message, true, false, realm.objectHooks);
  throw error;
}

function codedCloneTypeError(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  code: string,
  message: string,
): ScriptObject {
  const error = createRuntimeError(realm, "type");
  builtinProperty(error, "message", message, true, true, hooks);
  builtinProperty(error, "code", code, true, true, hooks);
  return error;
}
function unsupportedObjectMessage(object: ScriptObject): string {
  const rare = object.internalRareSlots;
  if (rare !== undefined) {
    if (
      rare.internalCall !== undefined ||
      rare.internalConstruct !== undefined
    ) {
      const exotic = rare.internalExoticSlots;
      const source = exotic?.internalSourceText;
      if (source !== undefined) return source + " could not be cloned.";
      const name = rare.internalInitialName;
      if (name !== undefined) {
        const cleaned = name.startsWith("[") && name.endsWith("]") ? "" : name;
        return (
          "function " + cleaned + "() { [native code] } could not be cloned."
        );
      }
      if (
        rare.internalColdSlots?.internalBoundTarget !== undefined ||
        exotic?.internalProxyData !== undefined
      )
        return "function () { [native code] } could not be cloned.";
      if (rare.internalConstruct === undefined)
        return "() => {} could not be cloned.";
      const ownName = getOwnProperty<ScriptPropertyKey, unknown>(
        object,
        "name",
      )?.value;
      const fnName = typeof ownName === "string" ? ownName : "";
      return "function " + fnName + "() {} could not be cloned.";
    }
    const exotic = rare.internalExoticSlots;
    if (exotic !== undefined) {
      const weak = exotic.internalWeakData;
      if (weak !== undefined) {
        if (weak.kind === "map") return "#<WeakMap> could not be cloned.";
        if (weak.kind === "set") return "#<WeakSet> could not be cloned.";
        if (weak.kind === "ref") return "#<WeakRef> could not be cloned.";
        return "#<FinalizationRegistry> could not be cloned.";
      }
      if (exotic.internalProxyData !== undefined)
        return "#<Proxy> could not be cloned.";
    }
  }
  if (promiseData(object) !== undefined)
    return "#<Promise> could not be cloned.";
  return "The object could not be cloned";
}

function unsupportedObject(object: ScriptObject): boolean {
  const rare = object.internalRareSlots;
  if (
    object.internalRareSlots?.internalCall !== undefined ||
    object.internalRareSlots?.internalConstruct !== undefined ||
    promiseData(object) !== undefined ||
    (rare !== undefined &&
      (rare.internalColdSlots?.internalArgumentsData ?? false))
  )
    return true;
  const exotic = object.internalRareSlots?.internalExoticSlots;
  if (exotic === undefined) return false;
  return (
    exotic.internalProxyData !== undefined ||
    exotic.internalURL !== undefined ||
    exotic.internalURLParameters !== undefined ||
    exotic.internalHeaders !== undefined ||
    exotic.internalHeadersIterator !== undefined ||
    exotic.internalWeakData !== undefined ||
    exotic.internalGeneratorData !== undefined ||
    exotic.internalAsyncGeneratorData !== undefined ||
    exotic.internalSyncIteratorData !== undefined ||
    exotic.internalIteratorHelperData !== undefined ||
    exotic.internalWrappedIteratorData !== undefined ||
    exotic.internalMapIteratorData !== undefined ||
    exotic.internalSetIteratorData !== undefined ||
    exotic.internalRegExpIteratorData !== undefined ||
    exotic.internalArrayIteratorData !== undefined ||
    exotic.internalStringIteratorData !== undefined ||
    exotic.internalSharedArrayBufferData !== undefined ||
    exotic.internalDisposableStack !== undefined ||
    exotic.internalAsyncDisposableStack !== undefined ||
    exotic.internalTemporalPlainYearMonth !== undefined ||
    exotic.internalTemporalPlainMonthDay !== undefined ||
    exotic.internalTemporalPlainDate !== undefined ||
    exotic.internalTemporalDuration !== undefined ||
    exotic.internalTemporalPlainTime !== undefined ||
    exotic.internalTemporalPlainDateTime !== undefined ||
    exotic.internalTemporalZonedDateTime !== undefined ||
    exotic.internalTemporalCalendar !== undefined ||
    exotic.internalTemporalInstant !== undefined ||
    exotic.internalLocaleData !== undefined ||
    exotic.internalListFormatData !== undefined ||
    exotic.internalSegmenterData !== undefined ||
    exotic.internalCollatorData !== undefined ||
    exotic.internalPluralRulesData !== undefined ||
    exotic.internalIntlFormatData !== undefined ||
    exotic.internalRelativeTimeData !== undefined ||
    exotic.internalNumberFormatData !== undefined ||
    exotic.internalShadowRealm !== undefined
  );
}

function errorKind(name: string): string {
  switch (name) {
    case "TypeError":
      return "type";
    case "RangeError":
      return "range";
    case "ReferenceError":
      return "reference";
    case "SyntaxError":
      return "syntax";
    case "EvalError":
      return "eval";
    case "URIError":
      return "uri";
    default:
      return "error";
  }
}

function errorConstructorName(
  object: ScriptObject,
  realm: ErrorRealm,
): string | undefined {
  const typeProto = realm.prototypes.get("type");
  const rangeProto = realm.prototypes.get("range");
  const referenceProto = realm.prototypes.get("reference");
  const syntaxProto = realm.prototypes.get("syntax");
  const evalProto = realm.prototypes.get("eval");
  const uriProto = realm.prototypes.get("uri");
  const errorProto = realm.prototypes.get("error");
  let proto = objectPrototype<ScriptPropertyKey, unknown>(object);
  while (proto !== undefined) {
    if (proto === typeProto) return "TypeError";
    if (proto === rangeProto) return "RangeError";
    if (proto === referenceProto) return "ReferenceError";
    if (proto === syntaxProto) return "SyntaxError";
    if (proto === evalProto) return "EvalError";
    if (proto === uriProto) return "URIError";
    if (proto === errorProto) return "Error";
    proto = objectPrototype<ScriptPropertyKey, unknown>(proto);
  }
  return undefined;
}

/** A growable output window for the binary clone codec. Offsets are relative
 * to `bytes`; native hosts back it with an external view of a message packet,
 * whose start is eight-byte aligned. */
export interface WorkerCloneSink {
  bytes: Uint8Array;
  /** Replace `bytes` with a window of at least `used + needed` bytes whose
   * first `used` bytes are unchanged. */
  grow(used: number, needed: number): void;
  /** A binary64 at an eight-byte-aligned offset within `bytes`. */
  writeFloat64(offset: number, value: number): void;
  /** Every UTF-16 code unit of `value`, two bytes each, at `offset`. */
  writeString(offset: number, value: string): void;
}
/** The input window of a received packet; offsets are relative to `bytes`. */
export interface WorkerCloneSource {
  readonly bytes: Uint8Array;
  readFloat64(offset: number): number;
  readString(offset: number, units: number): string;
}

// One-byte tags, after V8's ValueSerializer where one corresponds.
const tagUndefined = 95; // _
const tagNull = 48; // 0
const tagTrue = 84; // T
const tagFalse = 70; // F
const tagInt32 = 73; // I: zigzag varint
const tagDouble = 78; // N: padding to eight bytes, then binary64
const tagOneByteString = 34; // ": varint units, then Latin-1 bytes
const tagRecentString = 114; // r: 1-byte slot in the 32-entry short-string cache
const tagString = 99; // c: varint units, then UTF-16 units
const tagBigInt = 90; // Z: decimal digits as a string payload
const tagReference = 94; // ^: varint object index
const tagAttachment = 120; // x: varint grant index
const tagSharedString = 115; // s: varint grant index of a shared string body
const tagBoxed = 119; // w: the boxed primitive value
const tagDate = 68; // D: a double payload
const tagRegExp = 82; // R: source and flags string payloads
const tagError = 69; // E
const tagDOMException = 121; // y: name, message, stack flags
const tagBlob = 98; // b: type, byteLength, raw bytes
const tagFile = 102; // f: name, type, lastModified, byteLength, raw bytes
const tagHistogram = 104; // h: mode string, serialized Uint8Array bytes
const tagTypedArray = 86; // V
const tagDataView = 87; // W
const tagArrayBuffer = 66; // B
const tagResizableArrayBuffer = 126; // ~
const tagMap = 59; // ;
const tagSet = 39; // '
const tagDenseArray = 65; // A: elements by position, then properties, $
const tagNumberArray = 80; // P: packed binary64 elements, then properties, $
const tagSparseArray = 97; // a: properties, then @
const tagObject = 111; // o: properties, then {
const tagNewShape = 83; // S: varint count, count keys, then count values
const tagShapeObject = 113; // q: varint shape index, then count values
const tagOmitted = 127; // DEL: property removed before read by a nested getter
const tagHole = 45; // -
const tagNewKey = 107; // k: a one-byte property key's payload
const tagTwoByteKey = 108; // l: a UTF-16 property key's payload
const tagKeyReference = 75; // K: varint index of an earlier key
const endObject = 123; // {
const endDenseArray = 36; // $
const endSparseArray = 64; // @

const elementKinds: readonly TypedArrayElementKind[] = [
  "Int8",
  "Uint8",
  "Uint8Clamped",
  "Int16",
  "Uint16",
  "Int32",
  "Uint32",
  "Float16",
  "Float32",
  "Float64",
  "BigInt64",
  "BigUint64",
];
// Short strings copy inline; longer ones in one bulk copy.
const inlineStringUnits = 16;

/** Serialize `value` into `sink` from offset `start` and return the end
 * offset. The traversal, its property order and every getter call match the
 * HTML structured serialization algorithm. Only enumerable own string keys
 * participate in ordinary object and array cloning. */
export function serializeWorkerValue(
  value: unknown,
  realm: ErrorRealm,
  sink: WorkerCloneSink,
  start: number,
  attachments?: WorkerCloneAttachments,
): number {
  if (typeof value === "string" && start >= 0)
    return serializeWorkerString(value, sink, start, attachments);
  const end = serializeWorkerPrimitive(value, sink, start);
  return end >= 0
    ? end
    : serializeWorkerGraph(value, realm, sink, start, attachments);
}
/** A lone string's encoding, matching serializeWorkerGraph without allocating
 * the object, buffer and key reference tables. */
function serializeWorkerString(
  value: string,
  sink: WorkerCloneSink,
  start: number,
  attachments: WorkerCloneAttachments | undefined,
): number {
  const sharedStringUnits = attachments?.sharedStringUnits ?? Infinity;
  let bytes = sink.bytes,
    position = start;
  if (value.length >= sharedStringUnits) {
    const grant = attachments?.encodeString?.(value);
    if (grant !== undefined) {
      if (!Number.isSafeInteger(grant) || grant < 0)
        throw "WORKER_CLONE_COUNT_INVARIANT";
      if (position + 10 > bytes.length) {
        sink.grow(position, 10);
        bytes = sink.bytes;
      }
      bytes[position++] = tagSharedString;
      let remaining = grant;
      while (remaining >= 128) {
        bytes[position++] = (remaining % 128) + 128;
        remaining = Math.floor(remaining / 128);
      }
      bytes[position++] = remaining;
      return position;
    }
  }
  const units = value.length;
  const oneByteNeeded = 9 + units;
  if (position + oneByteNeeded > bytes.length) {
    sink.grow(position, oneByteNeeded);
    bytes = sink.bytes;
  }
  const tagAt = position;
  bytes[position++] = tagOneByteString;
  let remaining = units;
  while (remaining >= 128) {
    bytes[position++] = (remaining % 128) + 128;
    remaining = Math.floor(remaining / 128);
  }
  bytes[position++] = remaining;
  const copied = copyLatin1(value, 0, units, bytes, position);
  if (copied >= 0) return position + copied;
  const twoByteNeeded = units * 2;
  if (position + twoByteNeeded > bytes.length) {
    sink.grow(position, twoByteNeeded);
    bytes = sink.bytes;
  }
  bytes[tagAt] = tagString;
  if (units <= inlineStringUnits) {
    for (let index = 0; index < units; index++) {
      const unit = value.charCodeAt(index);
      bytes[position++] = unit % 256;
      bytes[position++] = Math.floor(unit / 256);
    }
  } else {
    sink.writeString(position, value);
    position += twoByteNeeded;
  }
  return position;
}
/** A lone primitive's encoding, the same bytes the graph encoder writes,
 * without the reference tables an object graph needs; -1 when the value is
 * not one or the sink lacks room. */
function serializeWorkerPrimitive(
  value: unknown,
  sink: WorkerCloneSink,
  start: number,
): number {
  const bytes = sink.bytes;
  // A tag, padding to eight bytes and a binary64, or a five-byte varint.
  if (start < 0 || start + 16 > bytes.length) return -1;
  if (value === undefined) bytes[start] = tagUndefined;
  else if (value === null) bytes[start] = tagNull;
  else if (typeof value === "boolean")
    bytes[start] = value ? tagTrue : tagFalse;
  else if (typeof value !== "number") return -1;
  else if ((value | 0) === value && (value !== 0 || 1 / value > 0)) {
    bytes[start] = tagInt32;
    let zigzag = value >= 0 ? value * 2 : -value * 2 - 1,
      position = start + 1;
    while (zigzag >= 128) {
      bytes[position++] = (zigzag % 128) + 128;
      zigzag = Math.floor(zigzag / 128);
    }
    bytes[position++] = zigzag;
    return position;
  } else {
    bytes[start] = tagDouble;
    let position = start + 1;
    while (position % 8 !== 0) bytes[position++] = 0;
    sink.writeFloat64(position, value);
    return position + 8;
  }
  return start + 1;
}
function serializeWorkerGraph(
  value: unknown,
  realm: ErrorRealm,
  sink: WorkerCloneSink,
  start: number,
  attachments?: WorkerCloneAttachments,
  includeErrorProperties: boolean = false,
  filterErrorProperties: boolean = false,
): number {
  let objects: Map<number, number> | undefined = undefined;
  const useFastMark = !activeFastMark;
  const markedObjects: ScriptObject[] = useFastMark ? pooledMarkedObjects : [];
  const markedEpochs: number[] = useFastMark ? pooledMarkedEpochs : [];
  const markedIndices: number[] = useFastMark ? pooledMarkedIndices : [];
  const encodedShapes: EncodedShape[] = useFastMark ? pooledEncodedShapes : [];
  const recentStrings: (string | undefined)[] = useFastMark
    ? pooledEncodeStrings
    : [];
  if (recentStrings.length < recentStringSlots)
    clearRecentStrings(recentStrings);
  // The decoder's object indices: one per object, and a native typed
  // array's view and buffer take one each.
  let objectCount = 0;
  // Object indices of the shared native buffers already serialized, by
  // grant.
  let nativeBuffers: Map<number, number> | undefined = undefined;
  let keyIndices: Map<string, number> | undefined = undefined;
  // Strings this long may be shared rather than copied (never, without a
  // host that shares them).
  const sharedStringUnits = attachments?.sharedStringUnits ?? Infinity;
  const hooks = realm.objectHooks;
  let bytes = sink.bytes,
    position = start;
  function reserve(count: number): void {
    if (position + count <= bytes.length) return;
    sink.grow(position, count);
    bytes = sink.bytes;
  }
  function tag(value: number): void {
    reserve(1);
    bytes[position++] = value;
  }
  function varint(value: number): void {
    if (value >= 0 && value < 128 && (value | 0) === value) {
      if (position >= bytes.length) reserve(1);
      bytes[position++] = value;
      return;
    }
    if (!Number.isSafeInteger(value) || value < 0)
      throw "WORKER_CLONE_COUNT_INVARIANT";
    reserve(8);
    while (value >= 128) {
      bytes[position++] = (value % 128) + 128;
      value = Math.floor(value / 128);
    }
    bytes[position++] = value;
  }
  function align(width: number): void {
    reserve(width);
    while (position % width !== 0) bytes[position++] = 0;
  }
  function float(value: number): void {
    if (position + 16 > bytes.length) reserve(16);
    while ((position & 7) !== 0) bytes[position++] = 0;
    sink.writeFloat64(position, value);
    position += 8;
  }
  function string(value: string): void {
    const units = value.length;
    varint(units);
    reserve(units * 2);
    if (units <= inlineStringUnits)
      for (let index = 0; index < units; index++) {
        const unit = value.charCodeAt(index);
        bytes[position++] = unit % 256;
        bytes[position++] = Math.floor(unit / 256);
      }
    else {
      sink.writeString(position, value);
      position += units * 2;
    }
  }
  function taggedString(
    value: string,
    oneByteTag: number,
    twoByteTag: number,
  ): void {
    const units = value.length;
    if (units < 128) {
      if (position + 2 + units > bytes.length) reserve(2 + units);
      const tagAt = position;
      bytes[position++] = oneByteTag;
      bytes[position++] = units;
      const copied = copyLatin1(value, 0, units, bytes, position);
      if (copied >= 0) {
        position += copied;
        return;
      }
      const twoByteNeeded = units * 2;
      if (position + twoByteNeeded > bytes.length) reserve(twoByteNeeded);
      bytes[tagAt] = twoByteTag;
      if (units <= inlineStringUnits)
        for (let index = 0; index < units; index++) {
          const unit = value.charCodeAt(index);
          bytes[position++] = unit % 256;
          bytes[position++] = Math.floor(unit / 256);
        }
      else {
        sink.writeString(position, value);
        position += twoByteNeeded;
      }
      return;
    }
    reserve(9 + units);
    const tagAt = position;
    bytes[position++] = oneByteTag;
    varint(units);
    reserve(units);
    const copied = copyLatin1(value, 0, units, bytes, position);
    if (copied >= 0) {
      position += copied;
      return;
    }
    const twoByteNeeded = units * 2;
    reserve(twoByteNeeded);
    bytes[tagAt] = twoByteTag;
    sink.writeString(position, value);
    position += twoByteNeeded;
  }
  function key(value: string): void {
    let table = keyIndices;
    if (table === undefined) {
      table = new Map<string, number>();
      keyIndices = table;
    }
    const known = table.get(value);
    if (known !== undefined) {
      tag(tagKeyReference);
      return varint(known);
    }
    table.set(value, table.size);
    taggedString(value, tagNewKey, tagTwoByteKey);
  }
  /** Enumerable own string properties from `keys`, re-checked as each is
   * visited because a getter may delete a later one. */
  function properties(
    object: ScriptObject,
    keys: readonly ScriptPropertyKey[],
  ): void {
    for (const name of keys) {
      if (typeof name !== "string") continue;
      const property = getOwnProperty<ScriptPropertyKey, unknown>(object, name);
      if (property === undefined || !property.enumerable) continue;
      key(name);
      // [[Get]] of an own data property is its value unless the object
      // overrides [[Get]]; accessors still run their getter.
      encode(
        !property.accessor &&
          object.internalRareSlots?.internalMethods?.get === undefined
          ? property.value
          : getProperty<ScriptPropertyKey, unknown>(
              object,
              name,
              object,
              hooks,
            ),
      );
    }
  }
  /** A typed program's native typed array or SharedArrayBuffer (a realm sees
   * it as an opaque reference): serialized as the realm typed array or
   * SharedArrayBuffer it reads as. A typed SharedArrayBuffer, or a view of
   * one, shares its block; any other buffer is copied whole, so the receiver
   * gets the same window. */
  function nativeTypedArray(value: unknown): boolean {
    const encodeNative = attachments?.encodeNativeBuffer;
    if (encodeNative !== undefined && value instanceof SharedArrayBuffer) {
      const grant = encodeNative(value);
      if (grant === undefined) return false;
      sharedBuffer(grant);
      return true;
    }
    let kind = -1,
      byteOffset = 0,
      length = 0,
      buffer: unknown = undefined,
      data: Uint8Array | undefined;
    if (value instanceof Uint8Array) {
      kind = 1;
      byteOffset = value.byteOffset;
      length = value.length;
      buffer = value.buffer;
      data = new Uint8Array(value.buffer);
    } else if (value instanceof Uint16Array) {
      kind = 4;
      byteOffset = value.byteOffset;
      length = value.length;
      buffer = value.buffer;
      data = new Uint8Array(value.buffer);
    } else if (value instanceof Uint32Array) {
      kind = 6;
      byteOffset = value.byteOffset;
      length = value.length;
      buffer = value.buffer;
      data = new Uint8Array(value.buffer);
    } else if (value instanceof Float64Array) {
      kind = 9;
      byteOffset = value.byteOffset;
      length = value.length;
      buffer = value.buffer;
      data = new Uint8Array(value.buffer);
    }
    if (data === undefined) return false;
    const grant = encodeNative?.(buffer);
    tag(tagTypedArray);
    tag(kind);
    tag(0);
    varint(byteOffset);
    varint(length + 1);
    objectCount++;
    if (grant !== undefined) {
      sharedBuffer(grant);
      return true;
    }
    objectCount++;
    tag(tagArrayBuffer);
    varint(data.length);
    varint(data.length);
    reserve(data.length);
    bytes.set(data, position);
    position += data.length;
    return true;
  }
  /** The realm SharedArrayBuffer of a typed program's shared block, once
   * per message. */
  function sharedBuffer(grant: number): void {
    let table = nativeBuffers;
    if (table === undefined) {
      table = new Map<number, number>();
      nativeBuffers = table;
    }
    const seen = table.get(grant);
    if (seen !== undefined) {
      tag(tagReference);
      varint(seen);
      return;
    }
    table.set(grant, objectCount++);
    tag(tagAttachment);
    varint(grant);
  }
  function encodeArray(object: ScriptObject): void {
    const elements = object.internalArrayElements;
    if (elements === undefined) {
      const length = getOwnProperty<ScriptPropertyKey, unknown>(
        object,
        "length",
      )?.value;
      if (typeof length !== "number") throw "WORKER_CLONE_ARRAY_LENGTH";
      tag(tagSparseArray);
      varint(length);
      properties(
        object,
        ownKeys<ScriptPropertyKey, unknown>(object, scriptPropertyKeyOrder),
      );
      return tag(endSparseArray);
    }
    // Packed: indices 0..count-1 precede every map key, as in
    // [[OwnPropertyKeys]], and none of them is created on the way.
    const length = elements.length;
    const count = arrayElementCount<ScriptPropertyKey, unknown>(elements);
    const arrayShape = object.internalShape;
    const hasExpando =
      (object.internalFlags & objectFlagDictionary) !== 0 ||
      object.internalRareSlots?.internalMethods !== undefined ||
      object.internalRareSlots?.properties !== undefined ||
      (arrayShape !== undefined && arrayShape.keys.length > 0);
    const rest = hasExpando
      ? propertyMapKeys<ScriptPropertyKey, unknown>(
          object,
          scriptPropertyKeyOrder,
        )
      : undefined;
    if (elements.generalCount === 0 && elements.queueMode === 0) {
      const numbers = elements.numbers;
      // Encoding numbers runs no script, so the run is one snapshot.
      tag(tagNumberArray);
      varint(length);
      varint(count);
      align(8);
      reserve(count * 8);
      for (let index = 0; index < count; index++) {
        sink.writeFloat64(position, numbers[index] ?? 0);
        position += 8;
      }
    } else {
      tag(tagDenseArray);
      varint(length);
      varint(count);
      for (let index = 0; index < count; index++) {
        // A getter met earlier may have removed or redefined this index.
        const current = object.internalArrayElements;
        if (
          current !== undefined &&
          index < arrayElementCount<ScriptPropertyKey, unknown>(current)
        ) {
          encode(readArrayElement<ScriptPropertyKey, unknown>(current, index));
          continue;
        }
        const name = realm.arrayHooks.indexKey(index);
        const property = getOwnProperty<ScriptPropertyKey, unknown>(
          object,
          name,
        );
        if (property === undefined || !property.enumerable) {
          tag(tagHole);
          continue;
        }
        encode(
          getProperty<ScriptPropertyKey, unknown>(object, name, object, hooks),
        );
      }
    }
    if (rest !== undefined) properties(object, rest);
    tag(endDenseArray);
  }
  function encodeOrdinaryObject(object: ScriptObject): void {
    const shape = object.internalShape;
    if (
      (object.internalFlags & objectFlagDictionary) === 0 &&
      object.internalRareSlots?.internalMethods === undefined &&
      object.internalRareSlots?.properties === undefined &&
      shape !== undefined
    ) {
      const shapeKeys = shape.keys;
      if (shapeKeys.length === 0) {
        tag(tagObject);
        return tag(endObject);
      }
      let entry: EncodedShape | undefined = undefined;
      for (let index = 0; index < encodedShapes.length; index++) {
        const candidate = encodedShapes[index];
        if (candidate !== undefined && candidate.shape === shape) {
          entry = candidate;
          break;
        }
      }
      if (entry === undefined) {
        const keys: string[] = [];
        const slots: number[] = [];
        const kinds = shape.kinds;
        let contiguous = true;
        for (let index = 0; index < shapeKeys.length; index++) {
          const name = shapeKeys[index];
          if (
            typeof name === "string" &&
            ((kinds[index] ?? 0) & propertyEnumerable) !== 0
          ) {
            if (slots.length !== index) contiguous = false;
            keys.push(name);
            slots.push(index);
          }
        }
        if (keys.length === 0) {
          tag(tagObject);
          return tag(endObject);
        }
        if (slots.length > shape.inlineCapacity) contiguous = false;
        entry = { shape, id: encodedShapes.length, keys, slots, contiguous };
        encodedShapes.push(entry);
        tag(tagNewShape);
        varint(keys.length);
        for (let index = 0; index < keys.length; index++) {
          const name = keys[index];
          if (name === undefined) throw "WORKER_CLONE_SHAPE_KEY";
          key(name);
        }
      } else {
        if (entry.id < 128) {
          if (position + 2 > bytes.length) reserve(2);
          bytes[position++] = tagShapeObject;
          bytes[position++] = entry.id;
        } else {
          tag(tagShapeObject);
          varint(entry.id);
        }
      }
      const slots = entry.slots;
      const keys = entry.keys;
      const slotCount = slots.length;
      if (entry.contiguous) {
        if (slotCount <= 4) {
          encode(object.internalValue0);
          if (slotCount >= 2) {
            if (
              object.internalShape === shape &&
              (object.internalFlags & objectFlagDictionary) === 0 &&
              object.internalRareSlots?.properties === undefined
            )
              encode(object.internalValue1);
            else encodeMutatedSlot(object, keys, 1);
          }
          if (slotCount >= 3) {
            if (
              object.internalShape === shape &&
              (object.internalFlags & objectFlagDictionary) === 0 &&
              object.internalRareSlots?.properties === undefined
            )
              encode(object.internalValue2);
            else encodeMutatedSlot(object, keys, 2);
          }
          if (slotCount === 4) {
            if (
              object.internalShape === shape &&
              (object.internalFlags & objectFlagDictionary) === 0 &&
              object.internalRareSlots?.properties === undefined
            )
              encode(object.internalValue3);
            else encodeMutatedSlot(object, keys, 3);
          }
          return;
        }
        for (let index = 0; index < slotCount; index++) {
          if (
            object.internalShape === shape &&
            (object.internalFlags & objectFlagDictionary) === 0 &&
            object.internalRareSlots?.properties === undefined
          ) {
            let raw: unknown;
            switch (index) {
              case 0:
                raw = object.internalValue0;
                break;
              case 1:
                raw = object.internalValue1;
                break;
              case 2:
                raw = object.internalValue2;
                break;
              case 3:
                raw = object.internalValue3;
                break;
              case 4:
                raw = object.internalValue4;
                break;
              case 5:
                raw = object.internalValue5;
                break;
              case 6:
                raw = object.internalValue6;
                break;
              default:
                raw = object.internalValue7;
                break;
            }
            encode(raw);
          } else {
            encodeMutatedSlot(object, keys, index);
          }
        }
        return;
      }
      for (let index = 0; index < slotCount; index++) {
        if (
          object.internalShape === shape &&
          (object.internalFlags & objectFlagDictionary) === 0 &&
          object.internalRareSlots?.properties === undefined
        ) {
          const slot = slots[index];
          if (slot === undefined) throw "WORKER_CLONE_SHAPE_SLOT";
          const raw = storedValue<ScriptPropertyKey, unknown>(object, slot);
          encode(raw === undefined ? shape.undefinedValue : raw);
        } else {
          encodeMutatedSlot(object, keys, index);
        }
      }
      return;
    }
    tag(tagObject);
    properties(
      object,
      ownKeys<ScriptPropertyKey, unknown>(object, scriptPropertyKeyOrder),
    );
    tag(endObject);
  }
  function encodeMutatedSlot(
    object: ScriptObject,
    keys: readonly string[],
    index: number,
  ): void {
    const name = keys[index];
    if (name === undefined) throw "WORKER_CLONE_SHAPE_KEY";
    const property = getOwnProperty<ScriptPropertyKey, unknown>(object, name);
    if (property === undefined || !property.enumerable) {
      tag(tagOmitted);
      return;
    }
    encode(
      !property.accessor
        ? property.value
        : getProperty<ScriptPropertyKey, unknown>(object, name, object, hooks),
    );
  }
  function encode(value: unknown): void {
    if (typeof value === "string") {
      const units = value.length;
      if (units >= sharedStringUnits) {
        const grant = attachments?.encodeString?.(value);
        if (grant !== undefined) {
          tag(tagSharedString);
          return varint(grant);
        }
      }
      if (units >= 1 && units <= recentStringMaxUnits) {
        const slot =
          ((units << 3) ^
            (value.charCodeAt(0) << 1) ^
            value.charCodeAt(units - 1)) &
          31;
        if (recentStrings[slot] === value) {
          if (position + 2 > bytes.length) reserve(2);
          bytes[position++] = tagRecentString;
          bytes[position++] = slot;
          return;
        }
        if (position + 2 + units > bytes.length) reserve(2 + units);
        const tagAt = position;
        bytes[position++] = tagOneByteString;
        bytes[position++] = units;
        const copied = copyLatin1(value, 0, units, bytes, position);
        if (copied >= 0) {
          position += copied;
          recentStrings[slot] = value;
          return;
        }
        const twoByteNeeded = units * 2;
        if (position + twoByteNeeded > bytes.length) reserve(twoByteNeeded);
        bytes[tagAt] = tagString;
        if (units <= inlineStringUnits)
          for (let index = 0; index < units; index++) {
            const unit = value.charCodeAt(index);
            bytes[position++] = unit % 256;
            bytes[position++] = Math.floor(unit / 256);
          }
        else {
          sink.writeString(position, value);
          position += twoByteNeeded;
        }
        return;
      }
      return taggedString(value, tagOneByteString, tagString);
    }
    if (typeof value === "number") {
      // int32 values other than -0 take a zigzag varint; the rest binary64.
      if ((value | 0) === value && (value !== 0 || 1 / value > 0)) {
        if (value >= 0 && value < 64) {
          if (position + 2 > bytes.length) reserve(2);
          bytes[position++] = tagInt32;
          bytes[position++] = value << 1;
          return;
        }
        tag(tagInt32);
        return varint(value >= 0 ? value * 2 : -value * 2 - 1);
      }
      tag(tagDouble);
      return float(value);
    }
    if (typeof value === "boolean") return tag(value ? tagTrue : tagFalse);
    if (value === undefined) return tag(tagUndefined);
    if (value === null) return tag(tagNull);
    const object = viewObjectValue(value, realm.objectPrototype);
    // A typed program's native typed array is opaque to the realm, so only a
    // value that is not a realm object pays for BigInt / instanceof tests.
    if (object === undefined) {
      const big = viewBigIntValue(value);
      if (big !== undefined) {
        const digits = bigIntToString(big, 10);
        if (digits === undefined) throw "WORKER_CLONE_BIGINT_RADIX";
        tag(tagBigInt);
        return string(digits);
      }
      if (nativeTypedArray(value)) return;
      const sym = viewSymbolValue(value);
      if (sym !== undefined)
        return throwWorkerCloneError(
          realm,
          symbolDescriptiveString(sym) + " could not be cloned.",
        );
      return throwWorkerCloneError(realm, "The value could not be cloned");
    }
    if (useFastMark) {
      const rareFast = object.internalRareSlots;
      if (rareFast !== undefined && !rareFast.internalShared) {
        const epoch = rareFast.internalPropertyEpoch;
        if (epoch <= -fastMarkBase) {
          const slot = -epoch - fastMarkBase;
          let seenIndex =
            markedObjects[slot] === object ? markedIndices[slot] : undefined;
          if (seenIndex === undefined) {
            for (let index = 0; index < markedObjects.length; index++) {
              if (markedObjects[index] === object) {
                seenIndex = markedIndices[index];
                break;
              }
            }
          }
          if (seenIndex !== undefined) {
            tag(tagReference);
            return varint(seenIndex);
          }
        }
        const exoticFast = rareFast.internalExoticSlots;
        if (
          exoticFast === undefined &&
          rareFast.internalColdSlots?.internalPrivateElements === undefined &&
          (object.internalFlags & objectFlagDictionary) === 0 &&
          (object.internalFlags & objectFlagUsedAsPrototype) === 0 &&
          epoch >= 0
        ) {
          const slot = markedObjects.length;
          const index = objectCount++;
          markedObjects.push(object);
          markedEpochs.push(epoch);
          markedIndices.push(index);
          rareFast.internalPropertyEpoch = -(fastMarkBase + slot);
          if (
            rareFast.internalCall !== undefined ||
            rareFast.internalConstruct !== undefined ||
            (rareFast.internalColdSlots?.internalArgumentsData ?? false)
          )
            return throwWorkerCloneError(
              realm,
              unsupportedObjectMessage(object),
            );
          if ((object.internalFlags & objectFlagArrayData) !== 0)
            return encodeArray(object);
          return encodeOrdinaryObject(object);
        }
      }
    }
    const existingExotic = object.internalRareSlots?.internalExoticSlots;
    let identity =
      existingExotic === undefined ? 0 : existingExotic.internalIdentity;
    if (identity === 0) {
      identity = realm.agent.nextObjectIdentity++;
      ensureExoticSlots(object).internalIdentity = identity;
    }
    let table = objects;
    if (table === undefined) {
      table = new Map<number, number>();
      objects = table;
    }
    const seen = table.get(identity);
    if (seen !== undefined) {
      tag(tagReference);
      return varint(seen);
    }
    table.set(identity, objectCount++);
    const platformGrant = attachments?.encodePlatform?.(object);
    if (platformGrant !== undefined) {
      tag(tagAttachment);
      return varint(platformGrant);
    }
    if (existingExotic !== undefined) {
      const grant = attachments?.encode?.(object);
      if (grant !== undefined) {
        tag(tagAttachment);
        return varint(grant);
      }
      if (existingExotic.internalUncloneable)
        return throwWorkerCloneError(
          realm,
          "Cannot clone object of unsupported type.",
        );
      if (unsupportedObject(object))
        return throwWorkerCloneError(realm, unsupportedObjectMessage(object));
      const webEvents = existingExotic.internalWebEvents;
      const webException =
        webEvents === undefined ? undefined : webEvents.exception;
      if (webException !== undefined) {
        tag(tagDOMException);
        string(webException.name);
        string(webException.message);
        const stack = existingExotic.internalErrorStack;
        tag(stack === undefined ? 0 : 1);
        if (stack !== undefined) string(stack);
        return;
      }
      const primitive = existingExotic.internalPrimitiveData;
      if (primitive !== undefined) {
        if (primitive.kind === "symbol")
          return throwWorkerCloneError(
            realm,
            "A boxed Symbol could not be cloned",
          );
        tag(tagBoxed);
        return encode(primitive.value);
      }
      const typed = existingExotic.internalTypedArrayData;
      if (typed !== undefined) {
        if (typedArrayWindow(typed) === undefined)
          return throwWorkerCloneError(
            realm,
            "The typed array is out of bounds",
          );
        const kind = elementKinds.indexOf(typed.kind);
        if (kind < 0) throw "WORKER_CLONE_ELEMENT_KIND";
        tag(tagTypedArray);
        tag(kind);
        tag(typed.endian === "little" ? 0 : 1);
        varint(typed.byteOffset);
        // Zero marks a length-tracking view; others store length + 1.
        varint(typed.length === undefined ? 0 : typed.length + 1);
        return encode(typed.buffer);
      }
      const view = existingExotic.internalDataViewData;
      if (view !== undefined) {
        if (
          bufferStorageWindow(
            view.storage,
            view.byteOffset,
            view.byteLength,
            1,
          ) === undefined
        )
          return throwWorkerCloneError(realm, "The DataView is out of bounds");
        tag(tagDataView);
        varint(view.byteOffset);
        varint(view.byteLength === undefined ? 0 : view.byteLength + 1);
        return encode(view.buffer);
      }
      if (existingExotic.internalErrorData) {
        tag(tagError);
        if (!includeErrorProperties) {
          const name = getProperty<ScriptPropertyKey, unknown>(
            object,
            "name",
            object,
            hooks,
          );
          string(typeof name === "string" ? name : "Error");
          const message = getOwnProperty<ScriptPropertyKey, unknown>(
            object,
            "message",
          );
          let text: string | undefined = undefined;
          if (message !== undefined && !message.accessor) {
            const coerced = stringValue(message.value, hooks, realm);
            if (coerced.error !== "none")
              throw createRuntimeError(realm, "type");
            text = coerced.value;
          }
          const stack = existingExotic.internalErrorStack;
          const cause = getOwnProperty<ScriptPropertyKey, unknown>(
            object,
            "cause",
          );
          const hasCause = cause !== undefined && !cause.accessor;
          tag(
            (text === undefined ? 0 : 1) +
              (stack === undefined ? 0 : 2) +
              (hasCause ? 4 : 0),
          );
          if (text !== undefined) string(text);
          if (stack !== undefined) string(stack);
          if (cause !== undefined && !cause.accessor) encode(cause.value);
          return;
        }
        let ctorName = errorConstructorName(object, realm);
        if (ctorName === undefined) {
          const fallbackName = getProperty<ScriptPropertyKey, unknown>(
            object,
            "name",
            object,
            hooks,
          );
          ctorName = typeof fallbackName === "string" ? fallbackName : "Error";
        }
        string(ctorName);
        const ownMessage = getOwnProperty<ScriptPropertyKey, unknown>(
          object,
          "message",
        );
        let text: string | undefined = undefined;
        if (
          ownMessage !== undefined &&
          !ownMessage.accessor &&
          !ownMessage.enumerable
        ) {
          const coerced = stringValue(ownMessage.value, hooks, realm);
          if (coerced.error !== "none") throw createRuntimeError(realm, "type");
          text = coerced.value;
        }
        const ownStack = getOwnProperty<ScriptPropertyKey, unknown>(
          object,
          "stack",
        );
        const ownStackValue =
          ownStack !== undefined && !ownStack.accessor
            ? ownStack.value
            : undefined;
        const hasOwnStringStack = typeof ownStackValue === "string";
        const stack =
          typeof ownStackValue === "string"
            ? ownStackValue
            : existingExotic.internalErrorStack;
        const ownCause = getOwnProperty<ScriptPropertyKey, unknown>(
          object,
          "cause",
        );
        let hasCause =
          ownCause !== undefined && !ownCause.accessor && !ownCause.enumerable;
        if (
          hasCause &&
          filterErrorProperties &&
          ownCause !== undefined &&
          ownCause.value !== object &&
          !isCloneableErrorProperty(ownCause.value, realm)
        )
          hasCause = false;
        const ownName = getOwnProperty<ScriptPropertyKey, unknown>(
          object,
          "name",
        );
        let customName: string | undefined = undefined;
        if (ownName !== undefined && !ownName.accessor && !ownName.enumerable) {
          const ownNameValue = ownName.value;
          if (typeof ownNameValue === "string") customName = ownNameValue;
        } else if (ownName === undefined) {
          let inheritedName: unknown = undefined;
          try {
            inheritedName = getProperty<ScriptPropertyKey, unknown>(
              object,
              "name",
              object,
              hooks,
            );
          } catch (readError) {
            if (typeof readError === "function" || !filterErrorProperties)
              throw readError;
          }
          if (typeof inheritedName === "string" && inheritedName !== ctorName)
            customName = inheritedName;
        }
        const keys = ownKeys<ScriptPropertyKey, unknown>(
          object,
          scriptPropertyKeyOrder,
        );
        const extraKeys: ScriptPropertyKey[] = [];
        for (let index = 0; index < keys.length; index++) {
          const propKey = keys[index];
          if (typeof propKey !== "string") continue;
          if (hasOwnStringStack && propKey === "stack") continue;
          const desc = getOwnProperty<ScriptPropertyKey, unknown>(
            object,
            propKey,
          );
          if (desc === undefined || !desc.enumerable) continue;
          if (filterErrorProperties) {
            let propVal: unknown;
            try {
              propVal =
                !desc.accessor &&
                object.internalRareSlots?.internalMethods?.get === undefined
                  ? desc.value
                  : getProperty<ScriptPropertyKey, unknown>(
                      object,
                      propKey,
                      object,
                      hooks,
                    );
            } catch (readError) {
              if (typeof readError === "function") throw readError;
              continue;
            }
            if (propVal !== object && !isCloneableErrorProperty(propVal, realm))
              continue;
          }
          extraKeys.push(propKey);
        }
        tag(
          (text === undefined ? 0 : 1) +
            (stack === undefined ? 0 : 2) +
            (hasCause ? 4 : 0) +
            (customName === undefined ? 0 : 8) +
            (extraKeys.length === 0 ? 0 : 16),
        );
        if (text !== undefined) string(text);
        if (stack !== undefined) string(stack);
        if (hasCause && ownCause !== undefined && !ownCause.accessor)
          encode(ownCause.value);
        if (customName !== undefined) string(customName);
        if (extraKeys.length !== 0) {
          properties(object, extraKeys);
          tag(endObject);
        }
        return;
      }
      const map = existingExotic.internalMapData;
      const set = existingExotic.internalSetData;
      if (map !== undefined || set !== undefined) {
        if (map !== undefined && map.numDirty) syncScriptMapNumbers(map);
        if (set !== undefined && set.numDirty) syncScriptMapNumbers(set);
        let head = map === undefined ? set?.head : map.head;
        const keys: unknown[] = [];
        const values: unknown[] = [];
        while (head !== undefined) {
          keys.push(head.key);
          if (map !== undefined) values.push(head.value);
          head = head.next;
        }
        tag(map === undefined ? tagSet : tagMap);
        varint(keys.length);
        for (let index = 0; index < keys.length; index++) {
          encode(keys[index]);
          if (map !== undefined) encode(values[index]);
        }
        return;
      }
      const date = existingExotic.internalDateValue;
      if (date !== undefined) {
        tag(tagDate);
        return float(date);
      }
      const expression = existingExotic.internalRegExpData;
      if (expression !== undefined) {
        tag(tagRegExp);
        string(expression.originalSource);
        return string(expression.originalFlags);
      }
      const storage = existingExotic.internalArrayBufferData;
      if (storage !== undefined) {
        const data = byteStorageData(storage);
        if (data === undefined)
          return throwWorkerCloneError(
            realm,
            "An ArrayBuffer is detached and could not be cloned.",
          );
        tag(storage.resizable ? tagResizableArrayBuffer : tagArrayBuffer);
        varint(storage.maxByteLength);
        varint(data.length);
        reserve(data.length);
        bytes.set(data, position);
        position += data.length;
        return;
      }
    } else {
      const rare = object.internalRareSlots;
      if (
        object.internalRareSlots?.internalCall !== undefined ||
        object.internalRareSlots?.internalConstruct !== undefined ||
        (rare?.internalColdSlots?.internalArgumentsData ?? false)
      )
        return throwWorkerCloneError(realm, unsupportedObjectMessage(object));
    }
    if (
      object.internalRareSlots?.internalColdSlots?.internalPrivateElements !==
        undefined ||
      (objectPrototype<ScriptPropertyKey, unknown>(object) !==
        realm.objectPrototype &&
        objectPrototype<ScriptPropertyKey, unknown>(object) !==
          realm.arrayPrototype &&
        objectPrototype<ScriptPropertyKey, unknown>(object) !== null)
    ) {
      const exportSym = registeredSymbol(
        realm.symbolRegistry,
        "tint.web.cloneExport",
      );
      const exporter = getProperty<ScriptPropertyKey, unknown>(
        object,
        exportSym,
        object,
        hooks,
      );
      if (exporter !== undefined) {
        const exported = viewObjectValue(
          callObjectValueOrThrow(
            exporter,
            object,
            [],
            realm.objectPrototype,
            realm,
          ),
          realm.objectPrototype,
        );
        if (exported !== undefined) {
          const kind = getProperty<ScriptPropertyKey, unknown>(
            exported,
            "0",
            exported,
            hooks,
          );
          const typeVal = getProperty<ScriptPropertyKey, unknown>(
            exported,
            "1",
            exported,
            hooks,
          );
          const bytesVal = getProperty<ScriptPropertyKey, unknown>(
            exported,
            "2",
            exported,
            hooks,
          );
          if (kind === "custom") {
            const customObj = viewObjectValue(typeVal, realm.objectPrototype);
            if (customObj !== undefined) {
              const grant = attachments?.attachObject?.(customObj);
              if (grant !== undefined) {
                tag(tagAttachment);
                return varint(grant);
              }
            }
          }
          if (typeof typeVal === "string" && bytesVal !== undefined) {
            if (kind === "uncloneable") {
              return throwWorkerCloneError(
                realm,
                unsupportedObjectMessage(object),
              );
            }
            if (kind === "histogram") {
              tag(tagHistogram);
              string(typeVal);
              encode(bytesVal);
              return;
            }
            if (kind === "blob") {
              tag(tagBlob);
              string(typeVal);
              encode(bytesVal);
              return;
            }
            if (kind === "file") {
              const nameVal = getProperty<ScriptPropertyKey, unknown>(
                exported,
                "3",
                exported,
                hooks,
              );
              const lastModVal = getProperty<ScriptPropertyKey, unknown>(
                exported,
                "4",
                exported,
                hooks,
              );
              if (
                typeof nameVal === "string" &&
                typeof lastModVal === "number"
              ) {
                tag(tagFile);
                string(nameVal);
                string(typeVal);
                float(lastModVal);
                encode(bytesVal);
                return;
              }
            }
          }
        }
      }
    }
    if ((object.internalFlags & objectFlagArrayData) !== 0)
      return encodeArray(object);
    encodeOrdinaryObject(object);
  }
  if (useFastMark) {
    activeFastMark = true;
    try {
      encode(value);
    } finally {
      for (let index = 0; index < markedObjects.length; index++) {
        const object = markedObjects[index];
        const saved = markedEpochs[index];
        if (object === undefined || saved === undefined) continue;
        const rareMarked = object.internalRareSlots;
        if (rareMarked === undefined) continue;
        rareMarked.internalPropertyEpoch =
          rareMarked.internalPropertyEpoch === -(fastMarkBase + index)
            ? saved
            : saved + 1;
      }
      markedObjects.length = 0;
      markedEpochs.length = 0;
      markedIndices.length = 0;
      encodedShapes.length = 0;
      clearRecentStrings(recentStrings);
      activeFastMark = false;
    }
  } else {
    encode(value);
  }
  return position;
}

export function deserializeWorkerValue(
  source: WorkerCloneSource,
  start: number,
  end: number,
  realm: ErrorRealm,
  attachments?: WorkerCloneAttachments,
): unknown {
  // A lone primitive decodes without the reference tables; anything else,
  // including a malformed payload, takes the graph decoder.
  const bytes = source.bytes;
  if (start >= 0 && end <= bytes.length && start < end) {
    const kind = bytes[start];
    if (end === start + 1) {
      if (kind === tagUndefined) return undefined;
      if (kind === tagNull) return null;
      if (kind === tagTrue) return true;
      if (kind === tagFalse) return false;
    } else if (kind === tagInt32 && end - start <= 6) {
      let zigzag = 0,
        scale = 1,
        position = start + 1;
      for (; position < end; position++) {
        const byte = bytes[position] ?? 0;
        zigzag += (byte % 128) * scale;
        scale *= 128;
        if (byte < 128) break;
      }
      if (position === end - 1 && zigzag <= 4294967295)
        return zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
    } else if (kind === tagDouble) {
      const value = Math.ceil((start + 1) / 8) * 8;
      if (end === value + 8) {
        let padded = true;
        for (let at = start + 1; at < value; at++)
          if (bytes[at] !== 0) padded = false;
        if (padded) return source.readFloat64(value);
      }
    } else if (kind === tagOneByteString) {
      let units = 0,
        scale = 1,
        position = start + 1;
      while (position < end) {
        const byte = bytes[position++] ?? 0;
        units += (byte % 128) * scale;
        if (byte < 128) {
          if (Number.isSafeInteger(units) && position + units === end)
            return latin1Text(bytes, position, end);
          break;
        }
        scale *= 128;
        if (scale > 9007199254740992) break;
      }
    } else if (kind === tagString) {
      let units = 0,
        scale = 1,
        position = start + 1;
      while (position < end) {
        const byte = bytes[position++] ?? 0;
        units += (byte % 128) * scale;
        if (byte < 128) {
          if (Number.isSafeInteger(units) && position + units * 2 === end)
            return source.readString(position, units);
          break;
        }
        scale *= 128;
        if (scale > 9007199254740992) break;
      }
    } else if (kind === tagSharedString) {
      let grant = 0,
        scale = 1,
        position = start + 1;
      while (position < end) {
        const byte = bytes[position++] ?? 0;
        grant += (byte % 128) * scale;
        if (byte < 128) {
          if (position === end && Number.isSafeInteger(grant)) {
            const decoded = attachments?.decodeString?.(grant);
            if (decoded !== undefined) return decoded;
          }
          break;
        }
        scale *= 128;
        if (scale > 9007199254740992) break;
      }
    }
  }
  return deserializeWorkerGraph(source, start, end, realm, attachments);
}
function deserializeWorkerGraph(
  source: WorkerCloneSource,
  start: number,
  end: number,
  realm: ErrorRealm,
  attachments?: WorkerCloneAttachments,
): unknown {
  const usePool = !activeFastDecode;
  const objects: (ScriptObject | undefined)[] = usePool
    ? pooledDecodeObjects
    : [];
  const keys: string[] = usePool ? pooledDecodeKeys : [];
  const shapes: ObjectLiteralSite[] = usePool ? pooledDecodeShapes : [];
  const recentStrings: (string | undefined)[] = usePool
    ? pooledDecodeStrings
    : [];
  if (recentStrings.length < recentStringSlots)
    clearRecentStrings(recentStrings);
  const hooks = realm.objectHooks;
  const objectPrototype = realm.objectPrototype;
  if ((objectPrototype.internalFlags & objectFlagUsedAsPrototype) === 0)
    createObject<ScriptPropertyKey, unknown>(objectPrototype);
  const arrayPrototype = realm.arrayPrototype;
  const arrayHooks = realm.arrayHooks;
  if (
    (arrayPrototype.internalFlags & objectFlagUsedAsPrototype) === 0 ||
    arrayHooks.internalMethods === undefined
  )
    createArrayObject<ScriptPropertyKey, unknown>(
      0,
      arrayPrototype,
      arrayHooks,
      hooks,
    );
  const maybeArrayMethods = arrayHooks.internalMethods;
  if (maybeArrayMethods === undefined)
    throw "WORKER_CLONE_ARRAY_METHODS_INVARIANT";
  const arrayMethods: ObjectInternalMethods<ScriptPropertyKey, unknown> =
    maybeArrayMethods;
  const arrayChildShape =
    arrayPrototype.internalRareSlots?.internalColdSlots
      ?.internalArrayChildShape;
  const bytes = source.bytes;
  if (start < 0 || end > bytes.length || start > end)
    throw "WORKER_CLONE_WINDOW_INVARIANT";
  let position = start;
  function invalid(): never {
    return throwWorkerCloneError(realm, "Invalid worker clone payload");
  }
  function next(): number {
    if (position >= end) return invalid();
    return bytes[position++] ?? 0;
  }
  function varint(): number {
    if (position >= end) return invalid();
    const first = bytes[position++] ?? 0;
    if (first < 128) return first;
    let value = first - 128,
      scale = 128;
    for (;;) {
      const byte = next();
      value += (byte % 128) * scale;
      if (byte < 128) break;
      scale *= 128;
      if (scale > 9007199254740992) return invalid();
    }
    return Number.isSafeInteger(value) ? value : invalid();
  }
  function align(width: number): void {
    while (position % width !== 0) if (next() !== 0) invalid();
  }
  function float(): number {
    align(8);
    if (end - position < 8) return invalid();
    const value = source.readFloat64(position);
    position += 8;
    return value;
  }
  function oneByteString(): string {
    const units = varint();
    if (units > end - position) return invalid();
    const value = latin1Text(bytes, position, position + units);
    position += units;
    return value;
  }
  function string(): string {
    const units = varint();
    if (units > (end - position) / 2) return invalid();
    const value = source.readString(position, units);
    position += units * 2;
    return value;
  }
  function key(): string {
    const kind = next();
    if (kind === tagNewKey) {
      const value = oneByteString();
      keys.push(value);
      return value;
    }
    if (kind === tagTwoByteKey) {
      const value = string();
      keys.push(value);
      return value;
    }
    if (kind !== tagKeyReference) return invalid();
    const value = keys[varint()];
    return value === undefined ? invalid() : value;
  }
  function remember(object: ScriptObject): ScriptObject {
    objects.push(object);
    return object;
  }
  function define(
    object: ScriptObject,
    name: ScriptPropertyKey,
    value: unknown,
  ): void {
    if (
      !createDataProperty<ScriptPropertyKey, unknown>(
        object,
        name,
        value,
        hooks,
      )
    )
      invalid();
  }
  /** Properties up to `terminator`. */
  function properties(object: ScriptObject, terminator: number): ScriptObject {
    for (;;) {
      if (position < end && bytes[position] === terminator) {
        position++;
        return object;
      }
      const name = key();
      define(object, name, decode());
    }
  }
  function decodeShapeObject(site: ObjectLiteralSite): ScriptObject {
    const shapeKeys = site.keys;
    const count = shapeKeys.length;
    const targetShape = site.shape;
    const root = site.root;
    if (
      targetShape !== undefined &&
      root !== undefined &&
      objectPrototype.internalRareSlots?.internalChildShape === root
    ) {
      const object = remember(
        createMarkedOrdinaryObject(objectPrototype, root, 0),
      );
      if (count <= 4) {
        if (count >= 1) {
          if (position < end && bytes[position] === tagOmitted) {
            position++;
            return finishOmittedShapeObject(object, shapeKeys, 0, count);
          }
          object.internalValue0 = decode();
        }
        if (count >= 2) {
          if (position < end && bytes[position] === tagOmitted) {
            position++;
            return finishOmittedShapeObject(object, shapeKeys, 1, count);
          }
          object.internalValue1 = decode();
        }
        if (count >= 3) {
          if (position < end && bytes[position] === tagOmitted) {
            position++;
            return finishOmittedShapeObject(object, shapeKeys, 2, count);
          }
          object.internalValue2 = decode();
        }
        if (count === 4) {
          if (position < end && bytes[position] === tagOmitted) {
            position++;
            return finishOmittedShapeObject(object, shapeKeys, 3, count);
          }
          object.internalValue3 = decode();
        }
        object.internalShape = targetShape;
        return object;
      }
      for (let index = 0; index < count; index++) {
        if (position < end && bytes[position] === tagOmitted) {
          position++;
          return finishOmittedShapeObject(object, shapeKeys, index, count);
        }
        const value = decode();
        switch (index) {
          case 0:
            object.internalValue0 = value;
            break;
          case 1:
            object.internalValue1 = value;
            break;
          case 2:
            object.internalValue2 = value;
            break;
          case 3:
            object.internalValue3 = value;
            break;
          case 4:
            object.internalValue4 = value;
            break;
          case 5:
            object.internalValue5 = value;
            break;
          case 6:
            object.internalValue6 = value;
            break;
          case 7:
            object.internalValue7 = value;
            break;
          default:
            setFastValue<ScriptPropertyKey, unknown>(object, index, value);
            break;
        }
      }
      object.internalShape = targetShape;
      return object;
    }
    const object = remember(
      createMarkedOrdinaryObject(
        objectPrototype,
        objectPrototype.internalRareSlots?.internalChildShape,
        0,
      ),
    );
    let omitted = false;
    for (let index = 0; index < count; index++) {
      if (position < end && bytes[position] === tagOmitted) {
        position++;
        omitted = true;
        continue;
      }
      const name = shapeKeys[index];
      if (name === undefined) return invalid();
      define(object, name, decode());
    }
    const reached = object.internalShape;
    if (
      !omitted &&
      (object.internalFlags & objectFlagDictionary) === 0 &&
      reached !== undefined &&
      reached.shared &&
      reached.keys.length === count
    ) {
      site.root = objectPrototype.internalRareSlots?.internalChildShape;
      site.shape = reached;
    }
    return object;
  }
  function finishOmittedShapeObject(
    object: ScriptObject,
    shapeKeys: readonly ScriptPropertyKey[],
    omittedIndex: number,
    count: number,
  ): ScriptObject {
    const filled: unknown[] = [];
    for (let prev = 0; prev < omittedIndex; prev++)
      filled.push(storedValue<ScriptPropertyKey, unknown>(object, prev));
    object.internalValue0 = undefined;
    object.internalValue1 = undefined;
    object.internalValue2 = undefined;
    object.internalValue3 = undefined;
    object.internalValue4 = undefined;
    object.internalValue5 = undefined;
    object.internalValue6 = undefined;
    object.internalValue7 = undefined;
    const omitRare = object.internalRareSlots;
    if (omitRare !== undefined && omitRare.internalValues !== undefined)
      omitRare.internalValues = undefined;
    for (let prev = 0; prev < omittedIndex; prev++) {
      const name = shapeKeys[prev];
      if (name === undefined) return invalid();
      define(object, name, filled[prev]);
    }
    for (let rest = omittedIndex + 1; rest < count; rest++) {
      if (position < end && bytes[position] === tagOmitted) {
        position++;
        continue;
      }
      const name = shapeKeys[rest];
      if (name === undefined) return invalid();
      define(object, name, decode());
    }
    return object;
  }
  function decode(): unknown {
    const kind = next();
    if (kind === tagShapeObject) {
      const site = shapes[varint()];
      return site === undefined ? invalid() : decodeShapeObject(site);
    }
    if (kind === tagRecentString) {
      const slot = next();
      if (slot >= recentStringSlots) return invalid();
      const cached = recentStrings[slot];
      return cached === undefined ? invalid() : cached;
    }
    if (kind === tagOneByteString) {
      const units = varint();
      if (units > end - position) return invalid();
      const startAt = position;
      const value = latin1Text(bytes, startAt, startAt + units);
      position = startAt + units;
      if (units >= 1 && units <= recentStringMaxUnits) {
        const slot =
          ((units << 3) ^
            ((bytes[startAt] ?? 0) << 1) ^
            (bytes[startAt + units - 1] ?? 0)) &
          31;
        recentStrings[slot] = value;
      }
      return value;
    }
    if (kind === tagInt32) {
      const zigzag = varint();
      if (zigzag > 4294967295) return invalid();
      return zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
    }
    if (kind === tagDouble) return float();
    if (kind === tagTrue) return true;
    if (kind === tagFalse) return false;
    if (kind === tagDenseArray || kind === tagNumberArray) {
      const length = varint(),
        count = varint();
      if (count > length || length > 4294967295) return invalid();
      const elements: ArrayElements<ScriptPropertyKey, unknown> = {
        keys: arrayHooks,
        undefinedValue: hooks.undefinedValue,
        numberCount: 0,
        numbers: noNumbers,
        generalCount: 0,
        generalTags: noGeneralTags,
        generalRefs: noGeneralRefs,
        length,
        lengthWritable: true,
        queueHead: 0,
        queueCount: 0,
        queueMode: 0,
      };
      const object = remember(
        createMarkedPackedArrayObject(
          arrayPrototype,
          arrayChildShape,
          elements,
          arrayMethods,
        ),
      );
      if (kind === tagNumberArray) {
        align(8);
        if (count > (end - position) / 8) return invalid();
        const numbers =
          count === 0
            ? noNumbers
            : new Float64Array(count < firstCapacity ? firstCapacity : count);
        for (let index = 0; index < count; index++) {
          numbers[index] = source.readFloat64(position);
          position += 8;
        }
        elements.numbers = numbers;
        elements.numberCount = count;
      } else if (count > 0) {
        // Elements append directly to packed general storage until the first
        // hole; later ones are ordinary index properties.
        const capacity = count < firstCapacity ? firstCapacity : count;
        elements.generalTags = new Uint8Array(capacity);
        elements.generalRefs = allocGeneralRefs(capacity);
        let packed = true;
        for (let index = 0; index < count; index++) {
          if (position < end && bytes[position] === tagHole) {
            position++;
            packed = false;
            continue;
          }
          const value = decode();
          if (
            packed &&
            object.internalArrayElements === elements &&
            elements.generalCount === index
          ) {
            if (
              !writeGeneralSlot(
                elements.generalTags,
                elements.generalRefs,
                elements.numbers,
                index,
                value,
              )
            ) {
              ensureGeneralNumbers<ScriptPropertyKey, unknown>(elements);
              writeGeneralSlot(
                elements.generalTags,
                elements.generalRefs,
                elements.numbers,
                index,
                value,
              );
            }
            elements.generalCount = index + 1;
          } else define(object, arrayHooks.indexKey(index), value);
        }
      }
      if (position < end && bytes[position] === endDenseArray) {
        position++;
        return object;
      }
      return properties(object, endDenseArray);
    }
    if (kind === tagUndefined) return undefined;
    if (kind === tagNull) return null;
    if (kind === tagNewShape) {
      const count = varint();
      if (count === 0) return invalid();
      const shapeKeys: ScriptPropertyKey[] = [];
      for (let index = 0; index < count; index++) shapeKeys.push(key());
      const site = createObjectLiteralSite(shapeKeys);
      shapes.push(site);
      return decodeShapeObject(site);
    }
    if (kind === tagString) return string();
    if (kind === tagSharedString) {
      const value = attachments?.decodeString?.(varint());
      return value === undefined ? invalid() : value;
    }
    if (kind === tagObject)
      return properties(
        remember(
          createMarkedOrdinaryObject(
            objectPrototype,
            objectPrototype.internalRareSlots?.internalChildShape,
            0,
          ),
        ),
        endObject,
      );
    if (kind === tagReference) {
      const value = objects[varint()];
      return value === undefined ? invalid() : value;
    }
    if (kind === tagBigInt) {
      const value = bigIntFromString(string());
      return value === undefined ? invalid() : value;
    }
    if (kind === tagAttachment) {
      const value = attachments?.decode?.(varint());
      return value === undefined ? invalid() : remember(value);
    }
    if (kind === tagDate) {
      const date = createObject<ScriptPropertyKey, unknown>(
        realm.datePrototype,
      );
      ensureExoticSlots(date).internalDateValue = float();
      return remember(date);
    }
    if (kind === tagBoxed) {
      const value = decode();
      if (
        typeof value !== "number" &&
        typeof value !== "boolean" &&
        typeof value !== "string" &&
        viewBigIntValue(value) === undefined
      )
        return invalid();
      return remember(toObjectValue(value, realm, hooks));
    }
    if (kind === tagRegExp)
      return remember(createRegExpLiteral(string(), string(), realm, hooks));
    if (kind === tagError) {
      const error = remember(createRuntimeError(realm, errorKind(string())));
      const flags = next();
      if (flags > 31) return invalid();
      if ((flags & 1) !== 0)
        builtinProperty(error, "message", string(), true, true, hooks);
      ensureExoticSlots(error).internalErrorStack =
        (flags & 2) !== 0 ? string() : undefined;
      if ((flags & 4) !== 0)
        builtinProperty(error, "cause", decode(), true, true, hooks);
      if ((flags & 8) !== 0)
        builtinProperty(error, "name", string(), true, true, hooks);
      if ((flags & 16) !== 0) return properties(error, endObject);
      return error;
    }
    if (kind === tagDOMException) {
      const name = string();
      const message = string();
      const flags = next();
      if (flags > 1) return invalid();
      const stack = (flags & 1) !== 0 ? string() : undefined;
      const domConstructor = realm.constructors.get("dom-exception");
      if (domConstructor === undefined) return invalid();
      const constructed = viewObjectValue(
        constructObjectValueOrThrow(
          realm,
          domConstructor,
          [message, name],
          realm.objectPrototype,
        ),
        realm.objectPrototype,
      );
      if (constructed === undefined) return invalid();
      const exception = remember(constructed);
      if (stack !== undefined)
        ensureExoticSlots(exception).internalErrorStack = stack;
      return exception;
    }
    if (kind === tagHistogram) {
      const index = objects.length;
      objects.push(undefined);
      const mode = string();
      const u8 = decode();
      const hostGlobal = realm.constructors.get("web-global");
      if (hostGlobal === undefined) return invalid();
      const factorySym = registeredSymbol(
        realm.symbolRegistry,
        "tint.perf.cloneHistogram",
      );
      const factoryProp = getOwnProperty<ScriptPropertyKey, unknown>(
        hostGlobal,
        factorySym,
      );
      if (factoryProp === undefined || factoryProp.accessor) return invalid();
      const created = viewObjectValue(
        callObjectValueOrThrow(
          factoryProp.value,
          undefined,
          [mode, u8],
          hostGlobal,
          realm,
        ),
        hostGlobal,
      );
      if (created === undefined) return invalid();
      objects[index] = created;
      return created;
    }
    if (kind === tagBlob || kind === tagFile) {
      const index = objects.length;
      objects.push(undefined);
      const name = kind === tagFile ? string() : "";
      const type = string();
      const lastModified = kind === tagFile ? float() : 0;
      const u8 = decode();
      const hostGlobal = realm.constructors.get("web-global");
      if (hostGlobal === undefined) return invalid();
      const factorySym = registeredSymbol(
        realm.symbolRegistry,
        kind === tagFile ? "tint.web.cloneFile" : "tint.web.cloneBlob",
      );
      const factoryProp = getOwnProperty<ScriptPropertyKey, unknown>(
        hostGlobal,
        factorySym,
      );
      if (factoryProp === undefined || factoryProp.accessor) return invalid();
      const created = viewObjectValue(
        callObjectValueOrThrow(
          factoryProp.value,
          undefined,
          kind === tagFile ? [type, u8, name, lastModified] : [type, u8],
          hostGlobal,
          realm,
        ),
        hostGlobal,
      );
      if (created === undefined) return invalid();
      objects[index] = created;
      return created;
    }
    if (kind === tagTypedArray || kind === tagDataView) {
      const index = objects.length;
      objects.push(undefined);
      const element = kind === tagTypedArray ? elementKinds[next()] : undefined;
      const order = kind === tagTypedArray ? next() : 0;
      if ((kind === tagTypedArray && element === undefined) || order > 1)
        return invalid();
      const byteOffset = varint();
      const size = varint();
      const length = size === 0 ? undefined : size - 1;
      const buffer = viewObjectValue(decode(), realm.objectPrototype);
      if (buffer === undefined) return invalid();
      const storage =
        exoticSlots(buffer).internalArrayBufferData ??
        exoticSlots(buffer).internalSharedArrayBufferData;
      if (storage === undefined) return invalid();
      let object: ScriptObject;
      if (element === undefined) {
        if (bufferStorageWindow(storage, byteOffset, length, 1) === undefined)
          return invalid();
        object = createObject<ScriptPropertyKey, unknown>(
          realm.dataViewPrototype,
        );
        ensureExoticSlots(object).internalArrayBufferView = true;
        ensureExoticSlots(object).internalDataViewData = {
          buffer,
          storage,
          byteOffset,
          byteLength: length,
        };
      } else {
        const data: TypedArrayData = {
          buffer,
          storage,
          byteOffset,
          length,
          kind: element,
          endian: order === 0 ? "little" : "big",
        };
        if (typedArrayWindow(data) === undefined) return invalid();
        object = createTypedArrayView(
          realm.typedArrayPrototypes.get(element),
          data,
          realm,
          hooks,
        );
      }
      objects[index] = object;
      return object;
    }
    if (kind === tagArrayBuffer || kind === tagResizableArrayBuffer) {
      const maximum = varint(),
        length = varint();
      if (length > end - position) return invalid();
      const storage = createByteStorage(
        length,
        maximum,
        kind === tagResizableArrayBuffer,
        realm.bufferMaxBytes,
        realm.bufferAllocator,
      );
      if (!storage.ok) return invalid();
      const data = byteStorageData(storage.value);
      if (data === undefined) return invalid();
      data.set(bytes.subarray(position, position + length));
      position += length;
      const buffer = createObject<ScriptPropertyKey, unknown>(
        realm.arrayBufferPrototype,
      );
      ensureExoticSlots(buffer).internalArrayBufferData = storage.value;
      return remember(buffer);
    }
    if (kind === tagSet || kind === tagMap) {
      const isMap = kind === tagMap;
      const object = remember(
        createObject<ScriptPropertyKey, unknown>(
          isMap ? realm.mapPrototype : realm.setPrototype,
        ),
      );
      const data = createSetData();
      if (isMap) ensureExoticSlots(object).internalMapData = data;
      else ensureExoticSlots(object).internalSetData = data;
      const length = varint();
      for (let index = 0; index < length; index++) {
        const key = decode();
        setScriptMap(data, key, isMap ? decode() : key);
      }
      return object;
    }
    if (kind === tagSparseArray)
      return properties(
        remember(
          createArrayObject<ScriptPropertyKey, unknown>(
            varint(),
            realm.arrayPrototype,
            realm.arrayHooks,
            hooks,
          ),
        ),
        endSparseArray,
      );
    return invalid();
  }
  if (usePool) {
    activeFastDecode = true;
    try {
      const result = decode();
      return position === end ? result : invalid();
    } finally {
      objects.length = 0;
      keys.length = 0;
      shapes.length = 0;
      clearRecentStrings(recentStrings);
      activeFastDecode = false;
    }
  }
  const result = decode();
  return position === end ? result : invalid();
}

/** Clone inside one realm using the same graph traversal as worker messages.
 * Transfer sources remain live until traversal and decoding both succeed. */
const fastCloneBail = {};
let activeDirectClone = false;
const pooledDirectCloneSeen = new Map<ScriptObject, ScriptObject>();

function clonePlainTypedArrayBuffer(
  sourceBuffer: ScriptObject,
  realm: ErrorRealm,
  seen: Map<ScriptObject, ScriptObject>,
): ScriptObject | undefined {
  const existing = seen.get(sourceBuffer);
  if (existing !== undefined) return existing;
  const bufShape = sourceBuffer.internalShape;
  if (
    objectPrototype<ScriptPropertyKey, unknown>(sourceBuffer) !==
      realm.arrayBufferPrototype ||
    sourceBuffer.internalRareSlots?.internalMethods !== undefined ||
    (bufShape !== undefined && bufShape.keys.length > 0)
  )
    return undefined;
  const rare = sourceBuffer.internalRareSlots;
  if (rare === undefined) return undefined;
  const rareProps = rare.properties;
  if (rareProps !== undefined && rareProps.size > 0) return undefined;
  const storage = rare.internalExoticSlots?.internalArrayBufferData;
  if (storage === undefined || storage.immutable || storage.resizable)
    return undefined;
  const storageData = storage.data;
  if (storageData === undefined) return undefined;
  const len = storageData.byteLength;
  const created = createByteStorage(
    len,
    len,
    false,
    realm.bufferMaxBytes,
    realm.bufferAllocator,
  );
  if (!created.ok) return undefined;
  const dst = byteStorageData(created.value);
  if (dst === undefined) return undefined;
  if (len > 0) dst.set(storageData.subarray(0, len));
  const target = createObject<ScriptPropertyKey, unknown>(
    realm.arrayBufferPrototype,
  );
  ensureExoticSlots(target).internalArrayBufferData = created.value;
  seen.set(sourceBuffer, target);
  return target;
}

function directCloneValue(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  seen: Map<ScriptObject, ScriptObject>,
): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  )
    return value;
  const object = viewObjectValue(value, realm.objectPrototype);
  if (object === undefined) return fastCloneBail;
  const already = seen.get(object);
  if (already !== undefined) return already;
  const rare = object.internalRareSlots;
  const packed = object.internalArrayElements;
  if (
    packed !== undefined &&
    objectPrototype<ScriptPropertyKey, unknown>(object) ===
      realm.arrayPrototype &&
    rare === undefined &&
    packed.queueMode === 0 &&
    arrayElementCount<ScriptPropertyKey, unknown>(packed) === packed.length
  ) {
    const length = packed.length;
    if (packed.generalCount === 0) {
      const numbers = length > 0 ? packed.numbers.slice(0, length) : noNumbers;
      const elements: ArrayElements<ScriptPropertyKey, unknown> = {
        keys: realm.arrayHooks,
        undefinedValue: undefined,
        numberCount: length,
        numbers,
        generalCount: 0,
        generalTags: noGeneralTags,
        generalRefs: noGeneralRefs,
        length,
        lengthWritable: true,
        queueHead: 0,
        queueCount: 0,
        queueMode: 0,
      };
      const target = createMarkedPackedArrayObject(
        realm.arrayPrototype,
        realm.arrayChildShape,
        elements,
        realm.arrayMethods,
      );
      seen.set(object, target);
      return target;
    }
    const capacity = length > firstCapacity ? length : firstCapacity;
    const generalTags = new Uint8Array(capacity);
    const generalRefs = allocGeneralRefs(capacity);
    let numbers: Float64Array = noNumbers;
    const elements: ArrayElements<ScriptPropertyKey, unknown> = {
      keys: realm.arrayHooks,
      undefinedValue: undefined,
      numberCount: 0,
      numbers,
      generalCount: length,
      generalTags,
      generalRefs,
      length,
      lengthWritable: true,
      queueHead: 0,
      queueCount: 0,
      queueMode: 0,
    };
    const target = createMarkedPackedArrayObject(
      realm.arrayPrototype,
      realm.arrayChildShape,
      elements,
      realm.arrayMethods,
    );
    seen.set(object, target);
    for (let i = 0; i < length; i++) {
      const elem = directCloneValue(
        readArrayElement<ScriptPropertyKey, unknown>(packed, i),
        realm,
        hooks,
        seen,
      );
      if (elem === fastCloneBail) return fastCloneBail;
      if (!writeGeneralSlot(generalTags, generalRefs, numbers, i, elem)) {
        numbers = ensureGeneralNumbers(elements);
        writeGeneralSlot(generalTags, generalRefs, numbers, i, elem);
      }
    }
    return target;
  }
  if (
    objectPrototype<ScriptPropertyKey, unknown>(object) ===
      realm.objectPrototype &&
    object.internalRareSlots?.internalMethods === undefined &&
    rare === undefined &&
    packed === undefined &&
    (object.internalFlags & objectFlagDictionary) === 0
  ) {
    const shape = object.internalShape;
    if (shape === undefined) {
      const target = createMarkedOrdinaryObject(
        realm.objectPrototype,
        undefined,
        0,
      );
      seen.set(object, target);
      return target;
    }
    const keys = shape.keys;
    const kinds = shape.kinds;
    const count = keys.length;
    if (count > 8) return fastCloneBail;
    for (let i = 0; i < count; i++) {
      if (typeof keys[i] !== "string") return fastCloneBail;
      if (
        ((kinds[i] ?? 0) & (propertyEnumerable | propertyAccessor)) !==
        propertyEnumerable
      )
        return fastCloneBail;
    }
    const target = createMarkedOrdinaryObject(realm.objectPrototype, shape, 0);
    seen.set(object, target);
    for (let i = 0; i < count; i++) {
      const raw = storedValue<ScriptPropertyKey, unknown>(object, i);
      const cloned = directCloneValue(
        raw === undefined ? shape.undefinedValue : raw,
        realm,
        hooks,
        seen,
      );
      if (cloned === fastCloneBail) return fastCloneBail;
      setFastValue<ScriptPropertyKey, unknown>(target, i, cloned);
    }
    return target;
  }
  if (rare === undefined) return fastCloneBail;
  const exotic = rare.internalExoticSlots;
  if (exotic === undefined) return fastCloneBail;
  const rareProps = rare.properties;
  const hasOwnProps = rareProps !== undefined && rareProps.size > 0;
  const objShape = object.internalShape;
  const hasOwnShapeKeys = objShape !== undefined && objShape.keys.length > 0;
  if (
    exotic.internalDateValue !== undefined &&
    objectPrototype<ScriptPropertyKey, unknown>(object) ===
      realm.datePrototype &&
    object.internalRareSlots?.internalMethods === undefined &&
    !hasOwnShapeKeys &&
    !hasOwnProps
  ) {
    const date = createObject<ScriptPropertyKey, unknown>(realm.datePrototype);
    ensureExoticSlots(date).internalDateValue = exotic.internalDateValue;
    seen.set(object, date);
    return date;
  }
  if (
    (exotic.internalMapData !== undefined ||
      exotic.internalSetData !== undefined) &&
    object.internalRareSlots?.internalMethods === undefined &&
    !hasOwnShapeKeys &&
    !hasOwnProps
  ) {
    const isMap = exotic.internalMapData !== undefined;
    const expectedProto = isMap ? realm.mapPrototype : realm.setPrototype;
    if (objectPrototype<ScriptPropertyKey, unknown>(object) !== expectedProto)
      return fastCloneBail;
    const sourceData = isMap ? exotic.internalMapData : exotic.internalSetData;
    if (sourceData === undefined) return fastCloneBail;
    const target = createObject<ScriptPropertyKey, unknown>(expectedProto);
    const data = createSetData();
    if (isMap) ensureExoticSlots(target).internalMapData = data;
    else ensureExoticSlots(target).internalSetData = data;
    seen.set(object, target);
    if (sourceData.flatMode) {
      const keys = sourceData.flatKeys;
      const vals = sourceData.flatVals;
      const len = sourceData.flatLen;
      for (let i = 0; i < len; i++) {
        const k = keys[i] ?? Number.NaN;
        if (k !== k) continue;
        setScriptMap(data, k, isMap ? (vals[i] ?? 0) : k);
      }
      return target;
    }
    if (sourceData.numDirty) syncScriptMapNumbers(sourceData);
    let entry = sourceData.head;
    while (entry !== undefined) {
      const k = directCloneValue(entry.key, realm, hooks, seen);
      if (k === fastCloneBail) return fastCloneBail;
      const v = isMap ? directCloneValue(entry.value, realm, hooks, seen) : k;
      if (v === fastCloneBail) return fastCloneBail;
      setScriptMap(data, k, v);
      entry = entry.next;
    }
    return target;
  }
  const taData = exotic.internalTypedArrayData;
  if (
    taData !== undefined &&
    objectPrototype<ScriptPropertyKey, unknown>(object) ===
      realm.typedArrayPrototypes.get(taData.kind) &&
    !hasOwnShapeKeys &&
    !hasOwnProps &&
    typedArrayWindow(taData) !== undefined
  ) {
    const clonedBuffer = clonePlainTypedArrayBuffer(taData.buffer, realm, seen);
    if (clonedBuffer === undefined) return fastCloneBail;
    const clonedStorage = exoticSlots(clonedBuffer).internalArrayBufferData;
    if (clonedStorage === undefined) return fastCloneBail;
    const clonedData: TypedArrayData = {
      buffer: clonedBuffer,
      storage: clonedStorage,
      byteOffset: taData.byteOffset,
      length: taData.length,
      kind: taData.kind,
      endian: taData.endian,
    };
    const target = createTypedArrayView(
      realm.typedArrayPrototypes.get(taData.kind),
      clonedData,
      realm,
      hooks,
    );
    seen.set(object, target);
    return target;
  }
  return fastCloneBail;
}

export function installStructuredClone(
  global: ScriptObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  realm.constructors.set("web-global", global);
  const transferCheckSym = registeredSymbol(
    realm.symbolRegistry,
    "tint.web.transferCheck",
  );
  const transferDetachSym = registeredSymbol(
    realm.symbolRegistry,
    "tint.web.transferDetach",
  );
  const clone = builtinFunction(
    realm.functionPrototype,
    "structuredClone",
    1,
    (_receiver, args): unknown => {
      if (args.length === 0)
        throw codedCloneTypeError(
          realm,
          hooks,
          "ERR_MISSING_ARGS",
          'The "value" argument must be specified',
        );
      const options = args[1];
      if ((options === undefined || options === null) && !activeDirectClone) {
        activeDirectClone = true;
        try {
          const direct = directCloneValue(
            args[0],
            realm,
            hooks,
            pooledDirectCloneSeen,
          );
          if (direct !== fastCloneBail) return direct;
        } finally {
          pooledDirectCloneSeen.clear();
          activeDirectClone = false;
        }
      }
      const transfers: ByteStorage[] = [];
      const platformTransfers: ScriptObject[] = [];
      if (options !== undefined && options !== null) {
        const object = viewObjectValue(options, global);
        if (object === undefined)
          throw codedCloneTypeError(
            realm,
            hooks,
            "ERR_INVALID_ARG_TYPE",
            "Failed to execute 'structuredClone': Options cannot be converted to a dictionary",
          );
        const transfer = getProperty<ScriptPropertyKey, unknown>(
          object,
          "transfer",
          object,
          hooks,
        );
        if (transfer !== undefined) {
          const list = viewObjectValue(transfer, global);
          if (list === undefined)
            throw codedCloneTypeError(
              realm,
              hooks,
              "ERR_INVALID_ARG_TYPE",
              "Failed to execute 'structuredClone': transfer in Options can not be converted to sequence.",
            );
          const transferValues: unknown[] = [];
          const iterSym = wellKnownSymbol(realm.symbolRegistry, "iterator");
          const iterMethod = getProperty<ScriptPropertyKey, unknown>(
            list,
            iterSym,
            list,
            hooks,
          );
          if (iterMethod !== undefined && iterMethod !== null) {
            const iterator = getScriptIterator(list, realm, hooks);
            try {
              for (;;) {
                const step = stepScriptIterator(iterator);
                if (step.done) break;
                transferValues.push(step.value);
              }
            } catch (error) {
              closeScriptIterator(iterator, true);
              throw error;
            }
          } else if (
            iterMethod === undefined &&
            (list.internalFlags & objectFlagArrayData) !== 0 &&
            !hasProperty<ScriptPropertyKey, unknown>(
              realm.arrayPrototype,
              iterSym,
            )
          ) {
            for (const value of arrayLikeValues(list, realm, hooks))
              transferValues.push(value);
          } else {
            throw codedCloneTypeError(
              realm,
              hooks,
              "ERR_INVALID_ARG_TYPE",
              "Failed to execute 'structuredClone': transfer in Options can not be converted to sequence.",
            );
          }
          for (const value of transferValues) {
            const item = viewObjectValue(value, global);
            if (item !== undefined && exoticSlots(item).internalUntransferable)
              return throwWorkerCloneError(
                realm,
                "Cannot transfer object of unsupported type.",
              );
            const storage =
              item === undefined
                ? undefined
                : exoticSlots(item).internalArrayBufferData;
            if (storage !== undefined) {
              if (storage.immutable || storage.data === undefined)
                return throwWorkerCloneError(
                  realm,
                  "The object cannot be transferred",
                );
              if (transfers.includes(storage))
                return throwWorkerCloneError(
                  realm,
                  "Transfer list contains duplicate ArrayBuffer",
                );
              transfers.push(storage);
              continue;
            }
            if (item !== undefined) {
              const checker = getProperty<ScriptPropertyKey, unknown>(
                item,
                transferCheckSym,
                item,
                hooks,
              );
              if (checker !== undefined) {
                if (platformTransfers.includes(item))
                  return throwWorkerCloneError(
                    realm,
                    "Transfer list contains duplicate object",
                  );
                const ok = callObjectValueOrThrow(
                  checker,
                  item,
                  [],
                  realm.objectPrototype,
                  realm,
                );
                if (ok !== true)
                  return throwWorkerCloneError(
                    realm,
                    "The object cannot be transferred",
                  );
                platformTransfers.push(item);
                continue;
              }
            }
            return throwWorkerCloneError(
              realm,
              "The object cannot be transferred",
            );
          }
        }
      }
      const float = new Float64Array(1);
      const floatBytes = new Uint8Array(float.buffer);
      const sideStrings: string[] = [];
      const sink: WorkerCloneSink = {
        bytes: new Uint8Array(128),
        grow: (used, needed): void => {
          const bytes = new Uint8Array(
            Math.max(used + needed, sink.bytes.length * 2),
          );
          bytes.set(sink.bytes.subarray(0, used));
          sink.bytes = bytes;
        },
        writeFloat64: (offset, value): void => {
          float[0] = value;
          sink.bytes.set(floatBytes, offset);
        },
        writeString: (offset, value): void => {
          const index = sideStrings.length;
          sideStrings.push(value);
          sink.bytes[offset] = index & 255;
          sink.bytes[offset + 1] = (index >>> 8) & 255;
          sink.bytes[offset + 2] = (index >>> 16) & 255;
          sink.bytes[offset + 3] = (index >>> 24) & 255;
        },
      };
      const attached: (ScriptObject | undefined)[] = [];
      const pendingTransfers: {
        readonly grant: number;
        readonly storage: ByteStorage;
      }[] = [];
      const pendingPlatformTransfers: {
        readonly grant: number;
        readonly source: ScriptObject;
      }[] = [];
      const sharedStrings: string[] = [];
      const attachments: WorkerCloneAttachments = {
        sharedStringUnits: 0,
        encodeString: (value): number | undefined => {
          const index = sharedStrings.length;
          sharedStrings.push(value);
          return index;
        },
        decodeString: (index): string | undefined => sharedStrings[index],
        encodePlatform: (object: ScriptObject): number | undefined => {
          if (platformTransfers.length === 0) return undefined;
          if (!platformTransfers.includes(object)) return undefined;
          const grant = attached.length;
          attached.push(undefined);
          pendingPlatformTransfers.push({ grant, source: object });
          return grant;
        },
        attachObject: (object: ScriptObject): number => {
          attached.push(object);
          return attached.length - 1;
        },
        encode: (object): number | undefined => {
          const slots = exoticSlots(object);
          const sharedStorage = slots.internalSharedArrayBufferData;
          if (sharedStorage !== undefined) {
            if (slots.internalUncloneable)
              return throwWorkerCloneError(
                realm,
                "Cannot clone object of unsupported type.",
              );
            const buffer = createObject<ScriptPropertyKey, unknown>(
              realm.sharedArrayBufferPrototype,
            );
            ensureExoticSlots(buffer).internalSharedArrayBufferData =
              sharedStorage;
            attached.push(buffer);
            return attached.length - 1;
          }
          const storage = slots.internalArrayBufferData;
          if (storage === undefined) return undefined;
          const data = byteStorageData(storage);
          if (data === undefined)
            return throwWorkerCloneError(
              realm,
              "An ArrayBuffer is detached and could not be cloned.",
            );
          if (transfers.length > 0 && transfers.includes(storage)) {
            const grant = attached.length;
            attached.push(undefined);
            pendingTransfers.push({ grant, storage });
            return grant;
          }
          if (slots.internalUncloneable)
            return throwWorkerCloneError(
              realm,
              "Cannot clone object of unsupported type.",
            );
          const copied = createByteStorage(
            data.length,
            storage.maxByteLength,
            storage.resizable,
            realm.bufferMaxBytes,
            realm.bufferAllocator,
          );
          if (!copied.ok)
            return throwWorkerCloneError(
              realm,
              "The ArrayBuffer could not be cloned",
            );
          const target = byteStorageData(copied.value);
          if (target === undefined)
            return throwWorkerCloneError(
              realm,
              "The ArrayBuffer could not be cloned",
            );
          target.set(data);
          const buffer = createObject<ScriptPropertyKey, unknown>(
            realm.arrayBufferPrototype,
          );
          ensureExoticSlots(buffer).internalArrayBufferData = copied.value;
          attached.push(buffer);
          return attached.length - 1;
        },
        decode: (index): ScriptObject | undefined => attached[index],
      };
      const end = serializeWorkerValue(args[0], realm, sink, 0, attachments);
      for (const storage of transfers)
        if (storage.data === undefined)
          return throwWorkerCloneError(
            realm,
            "The ArrayBuffer was detached during cloning",
          );
      for (let i = 0; i < pendingTransfers.length; i++) {
        const item = pendingTransfers[i];
        if (item === undefined) continue;
        const data = item.storage.data;
        if (data === undefined)
          return throwWorkerCloneError(
            realm,
            "The ArrayBuffer was detached during cloning",
          );
        const adopted = adoptByteStorage(
          data,
          item.storage.maxByteLength,
          item.storage.resizable,
          item.storage.allocationLimit,
          item.storage.allocator,
        );
        if (!adopted.ok)
          return throwWorkerCloneError(
            realm,
            "The ArrayBuffer could not be transferred",
          );
        const buffer = createObject<ScriptPropertyKey, unknown>(
          realm.arrayBufferPrototype,
        );
        ensureExoticSlots(buffer).internalArrayBufferData = adopted.value;
        attached[item.grant] = buffer;
      }
      if (platformTransfers.length > 0) {
        const transferredObjects = new Map<ScriptObject, ScriptObject>();
        for (let i = 0; i < platformTransfers.length; i++) {
          const sourceObj = platformTransfers[i];
          if (sourceObj === undefined) continue;
          const checker = getProperty<ScriptPropertyKey, unknown>(
            sourceObj,
            transferCheckSym,
            sourceObj,
            hooks,
          );
          if (
            checker === undefined ||
            callObjectValueOrThrow(
              checker,
              sourceObj,
              [],
              realm.objectPrototype,
              realm,
            ) !== true
          )
            return throwWorkerCloneError(
              realm,
              "The object was detached during cloning",
            );
        }
        for (let i = 0; i < platformTransfers.length; i++) {
          const sourceObj = platformTransfers[i];
          if (sourceObj === undefined) continue;
          const detacher = getProperty<ScriptPropertyKey, unknown>(
            sourceObj,
            transferDetachSym,
            sourceObj,
            hooks,
          );
          if (detacher === undefined)
            return throwWorkerCloneError(
              realm,
              "The object cannot be transferred",
            );
          const created = viewObjectValue(
            callObjectValueOrThrow(
              detacher,
              sourceObj,
              [],
              realm.objectPrototype,
              realm,
            ),
            global,
          );
          if (created === undefined)
            return throwWorkerCloneError(
              realm,
              "The object cannot be transferred",
            );
          transferredObjects.set(sourceObj, created);
        }
        for (let i = 0; i < pendingPlatformTransfers.length; i++) {
          const entry = pendingPlatformTransfers[i];
          if (entry === undefined) continue;
          attached[entry.grant] = transferredObjects.get(entry.source);
        }
      }
      const source: WorkerCloneSource = {
        bytes: sink.bytes,
        readFloat64: (offset): number => {
          floatBytes.set(sink.bytes.subarray(offset, offset + 8));
          return float[0] ?? 0;
        },
        readString: (offset, units): string => {
          if (units > inlineStringUnits) {
            const index =
              (sink.bytes[offset] ?? 0) |
              ((sink.bytes[offset + 1] ?? 0) << 8) |
              ((sink.bytes[offset + 2] ?? 0) << 16) |
              ((sink.bytes[offset + 3] ?? 0) << 24);
            return sideStrings[index >>> 0] ?? "";
          }
          let value = "";
          for (let i = 0; i < units; i++)
            value += String.fromCharCode(
              (sink.bytes[offset + i * 2] ?? 0) +
                256 * (sink.bytes[offset + i * 2 + 1] ?? 0),
            );
          return value;
        },
      };
      const result = deserializeWorkerValue(source, 0, end, realm, attachments);
      for (const storage of transfers) detachByteStorage(storage);
      return result;
    },
    hooks,
  );
  builtinProperty(global, "structuredClone", clone, true, true, hooks);
}

function createBufferCloneSink(): WorkerCloneSink {
  const float = new Float64Array(1);
  const floatBytes = new Uint8Array(float.buffer);
  const sink: WorkerCloneSink = {
    bytes: new Uint8Array(128),
    grow: (used, needed): void => {
      const next = new Uint8Array(
        Math.max(used + needed, sink.bytes.length * 2),
      );
      next.set(sink.bytes.subarray(0, used));
      sink.bytes = next;
    },
    writeFloat64: (offset, value): void => {
      float[0] = value;
      sink.bytes.set(floatBytes, offset);
    },
    writeString: (offset, value): void => {
      for (let index = 0; index < value.length; index++) {
        const unit = value.charCodeAt(index);
        sink.bytes[offset + index * 2] = unit & 255;
        sink.bytes[offset + index * 2 + 1] = (unit >>> 8) & 255;
      }
    },
  };
  return sink;
}

function isCloneableErrorProperty(value: unknown, realm: ErrorRealm): boolean {
  try {
    const sink = createBufferCloneSink();
    serializeWorkerGraph(value, realm, sink, 0, undefined, true, false);
    return true;
  } catch (error) {
    if (typeof error === "function") throw error;
    return false;
  }
}

/** Serialize an uncaught worker error or rejection value into a self-contained
 * byte buffer, preserving built-in Error subclasses, `name`, `message`, `stack`,
 * `cause`, and own enumerable properties (Node `error_serdes` semantics).
 * Returns `undefined` when the value cannot be serialized. */
export function serializeWorkerError(
  value: unknown,
  realm: ErrorRealm,
): Uint8Array | undefined {
  try {
    const sink = createBufferCloneSink();
    const end = serializeWorkerGraph(
      value,
      realm,
      sink,
      0,
      undefined,
      true,
      false,
    );
    return sink.bytes.slice(0, end);
  } catch (firstError) {
    if (typeof firstError === "function") throw firstError;
    const obj = viewObjectValue(value, realm.objectPrototype);
    if (obj !== undefined && exoticSlots(obj).internalErrorData) {
      try {
        const sink = createBufferCloneSink();
        const end = serializeWorkerGraph(
          value,
          realm,
          sink,
          0,
          undefined,
          true,
          true,
        );
        return sink.bytes.slice(0, end);
      } catch (secondError) {
        if (typeof secondError === "function") throw secondError;
        return undefined;
      }
    }
    return undefined;
  }
}

/** Deserialize a buffer produced by `serializeWorkerError` into `realm`. */
export function deserializeWorkerError(
  bytes: Uint8Array,
  realm: ErrorRealm,
): unknown {
  const float = new Float64Array(1);
  const floatBytes = new Uint8Array(float.buffer);
  const source: WorkerCloneSource = {
    bytes,
    readFloat64: (offset): number => {
      floatBytes.set(bytes.subarray(offset, offset + 8));
      return float[0] ?? 0;
    },
    readString: (offset, units): string => {
      let text = "";
      for (let index = 0; index < units; index++)
        text += String.fromCharCode(
          (bytes[offset + index * 2] ?? 0) +
            256 * (bytes[offset + index * 2 + 1] ?? 0),
        );
      return text;
    },
  };
  return deserializeWorkerValue(source, 0, bytes.length, realm);
}
