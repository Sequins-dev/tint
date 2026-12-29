import {
  pushJSONPropertyKey,
  pushQuotedJSONString,
  quoteJSONString,
} from "./json-string.ts";
import { latin1Text } from "@tint/foundation/text/latin1";
import {
  viewObjectValue,
  getObjectValueProperty,
  callObjectValue,
  isArrayValue,
} from "./values.ts";
import { viewBigIntValue } from "./bigints.ts";
import { isCallableObject } from "./call.ts";
import { numberValue, stringValue } from "./coercion.ts";
import { lengthOfArrayLike } from "./array-like.ts";
import { arrayElementCount, readArrayElement } from "./array-elements.ts";
import { canonicalNumericIndex } from "./integer-index.ts";
import {
  exoticSlots,
  createObject,
  createDataProperty,
  ownKeys,
  getOwnProperty,
  shapeKeyIndex,
  storedValue,
  propertyEpoch,
  propertyEnumerable,
  propertyAccessor,
  objectFlagDictionary,
  objectPrototype,
  type OrdinaryObject,
  type OrdinaryPropertyShape,
  type ObjectHooks,
} from "./operations.ts";
import { scriptPropertyKeyOrder, type ScriptPropertyKey } from "./symbols.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";

type ScriptObject = OrdinaryObject<ScriptPropertyKey, unknown>;
type ScriptShape = OrdinaryPropertyShape<ScriptPropertyKey, unknown>;

const jsonBufCapacity = 262144;
let jsonBufScratch: Uint8Array | undefined = undefined;
let jsonBufInUse = false;
const jsonHexBytes = [
  48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 97, 98, 99, 100, 101, 102,
];

interface StringifyState {
  realm: ErrorRealm;
  hooks: ObjectHooks<unknown>;
  replacer: unknown;
  hasReplacer: boolean;
  propertyList: string[] | undefined;
  gap: string;
  initialEpoch: number;
  objectProtoClean: boolean;
  arrayProtoClean: boolean;
  out: string[];
  stack: ScriptObject[];
  cleanShape0: ScriptShape | undefined;
  cleanShape1: ScriptShape | undefined;
  buf: Uint8Array;
  bufLen: number;
  useBuf: boolean;
}

interface ShapeJSONPlan {
  readonly shape: ScriptShape;
  readonly count: number;
  readonly keyBytes: Uint8Array;
  readonly keyOffsets: Uint32Array;
  readonly totalKeyBytes: number;
  readonly keys: readonly string[];
}

const maxShapePlans = 8;
const shapePlanCache: ShapeJSONPlan[] = [];
let shapePlanNextSlot = 0;

function findShapeJSONPlan(shape: ScriptShape): ShapeJSONPlan | undefined {
  for (let i = 0; i < shapePlanCache.length; i++) {
    const entry = shapePlanCache[i];
    if (entry !== undefined && entry.shape === shape) return entry;
  }
  return undefined;
}

function buildShapeJSONPlan(shape: ScriptShape): ShapeJSONPlan | undefined {
  const keys = shape.keys;
  const kinds = shape.kinds;
  const count = keys.length;
  if (count === 0 || count > 32) return undefined;
  let totalBytes = 0;
  const stringKeys: string[] = [];
  for (let i = 0; i < count; i++) {
    const key = keys[i];
    if (typeof key !== "string") return undefined;
    const kind = kinds[i] ?? 0;
    if ((kind & propertyEnumerable) === 0 || (kind & propertyAccessor) !== 0)
      return undefined;
    const len = key.length;
    for (let j = 0; j < len; j++) {
      const u = key.charCodeAt(j);
      if (u < 32 || u > 0xff || u === 34 || u === 92) return undefined;
    }
    stringKeys.push(key);
    // Format per key: `,"<key>":` (length + 4 bytes; skip leading comma when first)
    totalBytes += len + 4;
  }
  const keyBytes = new Uint8Array(totalBytes);
  const keyOffsets = new Uint32Array(count + 1);
  let p = 0;
  for (let i = 0; i < count; i++) {
    keyOffsets[i] = p;
    const key = stringKeys[i];
    if (key === undefined) throw "JSON_KEY_INVARIANT";
    keyBytes[p++] = 44; // ','
    keyBytes[p++] = 34; // '"'
    for (let j = 0; j < key.length; j++) keyBytes[p++] = key.charCodeAt(j);
    keyBytes[p++] = 34; // '"'
    keyBytes[p++] = 58; // ':'
  }
  keyOffsets[count] = p;
  const plan: ShapeJSONPlan = {
    shape,
    count,
    keyBytes,
    keyOffsets,
    totalKeyBytes: totalBytes,
    keys: stringKeys,
  };
  if (shapePlanCache.length < maxShapePlans) {
    shapePlanCache.push(plan);
  } else {
    shapePlanCache[shapePlanNextSlot] = plan;
    shapePlanNextSlot = (shapePlanNextSlot + 1) & (maxShapePlans - 1);
  }
  return plan;
}

function readInlineSlot(
  object: ScriptObject,
  index: number,
  inlineCap: number,
  undefinedValue: unknown,
): unknown {
  if (index < inlineCap) {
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
    return raw === undefined ? undefinedValue : raw;
  }
  const raw = storedValue<ScriptPropertyKey, unknown>(object, index);
  return raw === undefined ? undefinedValue : raw;
}

let cachedStringifyState: StringifyState | undefined = undefined;

function getJsonBufScratch(): Uint8Array {
  const existing = jsonBufScratch;
  if (existing !== undefined) return existing;
  const created = new Uint8Array(jsonBufCapacity);
  jsonBufScratch = created;
  return created;
}

function isCallable(value: unknown, realm: ErrorRealm): boolean {
  return isCallableObject<ScriptPropertyKey, unknown>(
    viewObjectValue(value, realm.objectPrototype),
  );
}

function getPropertyChecked(
  value: unknown,
  key: string,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): unknown {
  const result = getObjectValueProperty(value, key, hooks, realm);
  if (result.error === "unsupported") return rejectUnsupportedExecution(realm);
  if (result.error !== "none") throw createRuntimeError(realm, "type");
  return result.value;
}

function callChecked(
  method: unknown,
  receiver: unknown,
  args: readonly unknown[],
  realm: ErrorRealm,
): unknown {
  const result = callObjectValue(method, receiver, args, realm.objectPrototype);
  if (result.error !== "none") throw createRuntimeError(realm, "type");
  return result.value;
}

function toStringChecked(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): string {
  const result = stringValue(value, hooks, realm);
  if (result.error === "unsupported") return rejectUnsupportedExecution(realm);
  if (result.error !== "none") throw createRuntimeError(realm, "type");
  return result.value;
}

function toNumberChecked(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): number {
  const result = numberValue(value, hooks, realm);
  if (result.error === "unsupported") return rejectUnsupportedExecution(realm);
  if (result.error !== "none") throw createRuntimeError(realm, "type");
  return result.value;
}

let cachedToJSONRealm: ErrorRealm | undefined = undefined;
let cachedToJSONEpoch = -1;
let cachedObjectProtoClean = false;
let cachedArrayProtoClean = false;

function prototypeChainHasToJSON(start: ScriptObject | undefined): boolean {
  let cursor = start;
  while (cursor !== undefined) {
    if (
      getOwnProperty<ScriptPropertyKey, unknown>(cursor, "toJSON") !== undefined
    )
      return true;
    cursor = objectPrototype<ScriptPropertyKey, unknown>(cursor);
  }
  return false;
}

function shapeHasToJSON(shape: ScriptShape): boolean {
  const keys = shape.keys;
  if (keys.length <= 8) {
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] === "toJSON") return true;
    }
    return false;
  }
  const existing = shape.index;
  if (existing !== undefined) return existing.has("toJSON");
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] === "toJSON") return true;
  }
  return false;
}

function objectSkipsToJSON(
  object: ScriptObject,
  realm: ErrorRealm,
  objectProtoClean: boolean,
  arrayProtoClean: boolean,
  initialEpoch: number,
): boolean {
  if (propertyEpoch.propertyEpochTick !== initialEpoch) return false;
  const rare = object.internalRareSlots;
  if (
    rare !== undefined &&
    rare.internalColdSlots?.internalDataAliases !== undefined
  )
    return false;
  if (
    object.internalArrayElements !== undefined ||
    rare?.internalColdSlots?.internalContractedElements !== undefined
  ) {
    if (
      !arrayProtoClean ||
      objectPrototype<ScriptPropertyKey, unknown>(object) !==
        realm.arrayPrototype
    )
      return false;
    const props = rare?.properties;
    return props === undefined || !props.has("toJSON");
  }
  const methods = object.internalRareSlots?.internalMethods;
  if (methods !== undefined) {
    if (methods.recordViewNoToJSON === true) {
      if (
        !objectProtoClean ||
        objectPrototype<ScriptPropertyKey, unknown>(object) !==
          realm.objectPrototype
      )
        return false;
      const shape = object.internalShape;
      if (shape !== undefined && shapeHasToJSON(shape)) return false;
      const props = rare?.properties;
      return props === undefined || !props.has("toJSON");
    }
    if (methods.nativeListAccess !== undefined) {
      if (
        !arrayProtoClean ||
        objectPrototype<ScriptPropertyKey, unknown>(object) !==
          realm.arrayPrototype
      )
        return false;
      const shape = object.internalShape;
      if (shape !== undefined && shapeHasToJSON(shape)) return false;
      const props = rare?.properties;
      return props === undefined || !props.has("toJSON");
    }
    return false;
  }
  if (
    !objectProtoClean ||
    objectPrototype<ScriptPropertyKey, unknown>(object) !==
      realm.objectPrototype
  )
    return false;
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    return shape === undefined || !shapeHasToJSON(shape);
  }
  const props = object.internalRareSlots?.properties;
  return props === undefined || !props.has("toJSON");
}

const smallIndexKeys: readonly string[] = [
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "11",
  "12",
  "13",
  "14",
  "15",
  "16",
  "17",
  "18",
  "19",
  "20",
  "21",
  "22",
  "23",
  "24",
  "25",
  "26",
  "27",
  "28",
  "29",
  "30",
  "31",
];

function indexKey(index: number): string {
  return index < 32 ? (smallIndexKeys[index] ?? String(index)) : String(index);
}

function isSimplePrimitive(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  );
}

function flushBuf(s: StringifyState): void {
  if (s.bufLen > 0) {
    s.out.push(latin1Text(s.buf, 0, s.bufLen));
    s.bufLen = 0;
  }
}

function emitByte(s: StringifyState, byte: number): void {
  if (s.useBuf) {
    if (s.bufLen >= jsonBufCapacity) flushBuf(s);
    s.buf[s.bufLen++] = byte;
    return;
  }
  s.out.push(String.fromCharCode(byte));
}

function emitAscii(s: StringifyState, text: string): void {
  const len = text.length;
  if (s.useBuf) {
    if (s.bufLen + len > jsonBufCapacity) flushBuf(s);
    if (len <= jsonBufCapacity) {
      const buf = s.buf;
      let p = s.bufLen;
      for (let i = 0; i < len; i++) buf[p++] = text.charCodeAt(i);
      s.bufLen = p;
      return;
    }
  }
  s.out.push(text);
}

function emitText(s: StringifyState, text: string): void {
  const len = text.length;
  if (s.useBuf) {
    if (s.bufLen + len > jsonBufCapacity) flushBuf(s);
    if (len <= jsonBufCapacity) {
      const buf = s.buf;
      let p = s.bufLen;
      let ok = true;
      for (let i = 0; i < len; i++) {
        const c = text.charCodeAt(i);
        if (c > 0xff) {
          ok = false;
          break;
        }
        buf[p++] = c;
      }
      if (ok) {
        s.bufLen = p;
        return;
      }
    }
    flushBuf(s);
  }
  s.out.push(text);
}

function emitQuoted(s: StringifyState, text: string): void {
  const len = text.length;
  if (s.useBuf) {
    const worst = len * 6 + 2;
    if (s.bufLen + worst > jsonBufCapacity) flushBuf(s);
    if (worst <= jsonBufCapacity) {
      const buf = s.buf;
      const startPos = s.bufLen;
      let p = startPos;
      buf[p++] = 34;
      let ok = true;
      for (let i = 0; i < len; i++) {
        const u = text.charCodeAt(i);
        if (u > 0xff) {
          ok = false;
          break;
        }
        if (u >= 32 && u !== 34 && u !== 92) {
          buf[p++] = u;
        } else if (u === 34) {
          buf[p++] = 92;
          buf[p++] = 34;
        } else if (u === 92) {
          buf[p++] = 92;
          buf[p++] = 92;
        } else if (u === 8) {
          buf[p++] = 92;
          buf[p++] = 98;
        } else if (u === 9) {
          buf[p++] = 92;
          buf[p++] = 116;
        } else if (u === 10) {
          buf[p++] = 92;
          buf[p++] = 110;
        } else if (u === 12) {
          buf[p++] = 92;
          buf[p++] = 102;
        } else if (u === 13) {
          buf[p++] = 92;
          buf[p++] = 114;
        } else {
          buf[p++] = 92;
          buf[p++] = 117;
          buf[p++] = 48;
          buf[p++] = 48;
          buf[p++] = jsonHexBytes[(u >>> 4) & 15] ?? 48;
          buf[p++] = jsonHexBytes[u & 15] ?? 48;
        }
      }
      if (ok) {
        buf[p++] = 34;
        s.bufLen = p;
        return;
      }
      s.bufLen = startPos;
    }
    flushBuf(s);
  }
  pushQuotedJSONString(s.out, text);
}

function emitUintBelow10000(s: StringifyState, val: number): void {
  const buf = s.buf;
  let p = s.bufLen;
  if (val < 10) {
    buf[p++] = 48 + val;
  } else if (val < 100) {
    const tens = (val / 10) | 0;
    buf[p++] = 48 + tens;
    buf[p++] = 48 + (val - tens * 10);
  } else if (val < 1000) {
    const h = (val / 100) | 0;
    const r = val - h * 100;
    const t = (r / 10) | 0;
    buf[p++] = 48 + h;
    buf[p++] = 48 + t;
    buf[p++] = 48 + (r - t * 10);
  } else {
    const th = (val / 1000) | 0;
    const r1 = val - th * 1000;
    const h = (r1 / 100) | 0;
    const r2 = r1 - h * 100;
    const t = (r2 / 10) | 0;
    buf[p++] = 48 + th;
    buf[p++] = 48 + h;
    buf[p++] = 48 + t;
    buf[p++] = 48 + (r2 - t * 10);
  }
  s.bufLen = p;
}

function emitNumber(s: StringifyState, n: number): void {
  const intVal = n | 0;
  if (s.useBuf) {
    if (intVal === n) {
      if (s.bufLen + 12 > jsonBufCapacity) flushBuf(s);
      if (intVal === 0) {
        s.buf[s.bufLen++] = 48;
        return;
      }
      if (intVal > 0 && intVal < 10000) {
        emitUintBelow10000(s, intVal);
        return;
      }
      if (intVal < 0 && intVal > -10000) {
        s.buf[s.bufLen++] = 45;
        emitUintBelow10000(s, -intVal);
        return;
      }
    } else if (n > 0 && n < 10000) {
      // Fast direct-to-buffer formatting for 1- and 2-decimal positive
      // floats (scores, latencies, prices) without intermediate strings.
      const r1 = Math.round(n * 10);
      if (r1 % 10 !== 0 && r1 / 10 === n) {
        if (s.bufLen + 12 > jsonBufCapacity) flushBuf(s);
        const whole = Math.floor(n);
        emitUintBelow10000(s, whole);
        let p = s.bufLen;
        s.buf[p++] = 46;
        s.buf[p++] = 48 + (r1 - whole * 10);
        s.bufLen = p;
        return;
      }
      const r2 = Math.round(n * 100);
      if (r2 % 10 !== 0 && r2 / 100 === n) {
        if (s.bufLen + 12 > jsonBufCapacity) flushBuf(s);
        const whole = Math.floor(n);
        const frac = r2 - whole * 100;
        const tens = (frac / 10) | 0;
        emitUintBelow10000(s, whole);
        let p = s.bufLen;
        s.buf[p++] = 46;
        s.buf[p++] = 48 + tens;
        s.buf[p++] = 48 + (frac - tens * 10);
        s.bufLen = p;
        return;
      }
    }
  }
  if (intVal === n && intVal >= 0 && intVal < 256)
    emitAscii(s, indexKey(intVal));
  else emitAscii(s, Number.isFinite(n) ? String(n) : "null");
}

function emitPropertyKey(
  s: StringifyState,
  key: string,
  written: boolean,
  nested: string,
): void {
  if (s.useBuf) {
    if (s.gap === "") {
      const len = key.length;
      const worst = len * 6 + 4;
      if (s.bufLen + worst > jsonBufCapacity) flushBuf(s);
      if (worst <= jsonBufCapacity) {
        const buf = s.buf;
        const startPos = s.bufLen;
        let p = startPos;
        if (written) buf[p++] = 44;
        buf[p++] = 34;
        let ok = true;
        for (let i = 0; i < len; i++) {
          const u = key.charCodeAt(i);
          if (u > 0xff) {
            ok = false;
            break;
          }
          if (u >= 32 && u !== 34 && u !== 92) {
            buf[p++] = u;
          } else if (u === 34) {
            buf[p++] = 92;
            buf[p++] = 34;
          } else if (u === 92) {
            buf[p++] = 92;
            buf[p++] = 92;
          } else if (u === 8) {
            buf[p++] = 92;
            buf[p++] = 98;
          } else if (u === 9) {
            buf[p++] = 92;
            buf[p++] = 116;
          } else if (u === 10) {
            buf[p++] = 92;
            buf[p++] = 110;
          } else if (u === 12) {
            buf[p++] = 92;
            buf[p++] = 102;
          } else if (u === 13) {
            buf[p++] = 92;
            buf[p++] = 114;
          } else {
            buf[p++] = 92;
            buf[p++] = 117;
            buf[p++] = 48;
            buf[p++] = 48;
            buf[p++] = jsonHexBytes[(u >>> 4) & 15] ?? 48;
            buf[p++] = jsonHexBytes[u & 15] ?? 48;
          }
        }
        if (ok) {
          buf[p++] = 34;
          buf[p++] = 58;
          s.bufLen = p;
          return;
        }
        s.bufLen = startPos;
      }
      flushBuf(s);
      pushJSONPropertyKey(s.out, written ? ',"' : '"', key, '":');
      return;
    }
    emitAscii(s, written ? ",\n" : "\n");
    emitText(s, nested);
    emitQuoted(s, key);
    emitAscii(s, ": ");
    return;
  }
  if (s.gap === "") {
    pushJSONPropertyKey(s.out, written ? ',"' : '"', key, '":');
  } else {
    pushJSONPropertyKey(
      s.out,
      (written ? ",\n" : "\n") + nested + '"',
      key,
      '": ',
    );
  }
}

function emitNull(s: StringifyState): void {
  if (s.useBuf) {
    if (s.bufLen + 4 > jsonBufCapacity) flushBuf(s);
    const buf = s.buf;
    let p = s.bufLen;
    buf[p++] = 110;
    buf[p++] = 117;
    buf[p++] = 108;
    buf[p++] = 108;
    s.bufLen = p;
    return;
  }
  s.out.push("null");
}

function emitBoolean(s: StringifyState, value: boolean): void {
  if (s.useBuf) {
    if (s.bufLen + 5 > jsonBufCapacity) flushBuf(s);
    const buf = s.buf;
    let p = s.bufLen;
    if (value) {
      buf[p++] = 116;
      buf[p++] = 114;
      buf[p++] = 117;
      buf[p++] = 101;
    } else {
      buf[p++] = 102;
      buf[p++] = 97;
      buf[p++] = 108;
      buf[p++] = 115;
      buf[p++] = 101;
    }
    s.bufLen = p;
    return;
  }
  s.out.push(value ? "true" : "false");
}

function appendPrimitive(s: StringifyState, current: unknown): boolean {
  if (current === null) {
    emitNull(s);
    return true;
  }
  if (typeof current === "boolean") {
    emitBoolean(s, current);
    return true;
  }
  if (typeof current === "string") {
    emitQuoted(s, current);
    return true;
  }
  if (typeof current === "number") {
    emitNumber(s, current);
    return true;
  }
  return false;
}

function skipsToJSONFast(s: StringifyState, object: ScriptObject): boolean {
  if (
    s.objectProtoClean &&
    propertyEpoch.propertyEpochTick === s.initialEpoch &&
    object.internalRareSlots?.internalMethods === undefined &&
    object.internalArrayElements === undefined &&
    object.internalRareSlots === undefined &&
    objectPrototype<ScriptPropertyKey, unknown>(object) ===
      s.realm.objectPrototype &&
    (object.internalFlags & objectFlagDictionary) === 0
  ) {
    const shape = object.internalShape;
    if (
      shape === undefined ||
      shape === s.cleanShape0 ||
      shape === s.cleanShape1
    )
      return true;
    if (!shapeHasToJSON(shape)) {
      s.cleanShape1 = s.cleanShape0;
      s.cleanShape0 = shape;
      return true;
    }
    return false;
  }
  return objectSkipsToJSON(
    object,
    s.realm,
    s.objectProtoClean,
    s.arrayProtoClean,
    s.initialEpoch,
  );
}

function serializeValue(
  s: StringifyState,
  key: string,
  initial: unknown,
  holder: ScriptObject | undefined,
  indent: string,
): boolean {
  let current = initial;
  if (!s.hasReplacer && isSimplePrimitive(current)) {
    if (current === undefined) return false;
    return appendPrimitive(s, current);
  }
  const realm = s.realm;
  const hooks = s.hooks;
  const initialObject = viewObjectValue(current, realm.objectPrototype);
  if (initialObject !== undefined) {
    if (!skipsToJSONFast(s, initialObject)) {
      const method = getPropertyChecked(current, "toJSON", realm, hooks);
      if (isCallable(method, realm))
        current = callChecked(method, current, [key], realm);
    }
  } else if (viewBigIntValue(current) !== undefined) {
    const method = getPropertyChecked(current, "toJSON", realm, hooks);
    if (isCallable(method, realm))
      current = callChecked(method, current, [key], realm);
  }
  if (s.hasReplacer) {
    if (holder === undefined) throw "JSON_HOLDER_INVARIANT";
    current = callChecked(s.replacer, holder, [key, current], realm);
  }
  let object = viewObjectValue(current, realm.objectPrototype);
  if (object !== undefined) {
    const exotic = object.internalRareSlots?.internalExoticSlots;
    const data =
      exotic === undefined ? undefined : exotic.internalPrimitiveData;
    if (data !== undefined) {
      if (data.kind === "number")
        current = toNumberChecked(current, realm, hooks);
      else if (data.kind === "string")
        current = toStringChecked(current, realm, hooks);
      else if (data.kind === "boolean" || data.kind === "bigint")
        current = data.value;
      object = viewObjectValue(current, realm.objectPrototype);
    }
  }
  if (current === null) {
    emitNull(s);
    return true;
  }
  if (typeof current === "boolean") {
    emitBoolean(s, current);
    return true;
  }
  if (typeof current === "string") {
    emitQuoted(s, current);
    return true;
  }
  if (typeof current === "number") {
    emitNumber(s, current);
    return true;
  }
  if (object === undefined) {
    if (viewBigIntValue(current) !== undefined)
      throw createRuntimeError(
        realm,
        "type",
        "Do not know how to serialize a BigInt",
      );
    return false;
  }
  const exotic = object.internalRareSlots?.internalExoticSlots;
  const raw = exotic === undefined ? undefined : exotic.internalRawJSON;
  if (raw !== undefined) {
    emitText(s, raw);
    return true;
  }
  if (isCallableObject<ScriptPropertyKey, unknown>(object)) return false;
  const stack = s.stack;
  for (let i = 0; i < stack.length; i++) {
    if (stack[i] === object)
      throw createRuntimeError(
        realm,
        "type",
        "Converting circular structure to JSON",
      );
  }
  stack.push(object);
  const isArray = isArrayValue(current, realm);
  const nested = s.gap === "" ? "" : indent + s.gap;
  if (isArray) {
    serializeArray(s, object, indent, nested);
  } else {
    serializeObject(s, object, indent, nested);
  }
  stack.pop();
  return true;
}

function serializeArray(
  s: StringifyState,
  object: ScriptObject,
  indent: string,
  nested: string,
): void {
  const realm = s.realm;
  const hooks = s.hooks;
  const gap = s.gap;
  const packed =
    object.internalArrayElements ??
    object.internalRareSlots?.internalColdSlots?.internalContractedElements;
  if (
    !s.hasReplacer &&
    packed !== undefined &&
    objectPrototype<ScriptPropertyKey, unknown>(object) ===
      realm.arrayPrototype &&
    s.arrayProtoClean &&
    propertyEpoch.propertyEpochTick === s.initialEpoch &&
    arrayElementCount<ScriptPropertyKey, unknown>(packed) === packed.length
  ) {
    const length = packed.length;
    if (length === 0) {
      emitAscii(s, "[]");
      return;
    }
    if (gap === "") emitByte(s, 91);
    else {
      emitAscii(s, "[\n");
      emitText(s, nested);
    }
    if (packed.generalCount === 0 && packed.queueMode === 0) {
      const numbers = packed.numbers;
      for (let i = 0; i < length; i++) {
        if (i > 0) {
          if (gap === "") emitByte(s, 44);
          else {
            emitAscii(s, ",\n");
            emitText(s, nested);
          }
        }
        const n = numbers[i];
        if (n === undefined) emitNull(s);
        else emitNumber(s, n);
      }
    } else {
      for (let i = 0; i < length; i++) {
        if (i > 0) {
          if (gap === "") emitByte(s, 44);
          else {
            emitAscii(s, ",\n");
            emitText(s, nested);
          }
        }
        const elem = readArrayElement<ScriptPropertyKey, unknown>(packed, i);
        if (isSimplePrimitive(elem)) {
          if (elem === undefined || !appendPrimitive(s, elem)) emitNull(s);
        } else {
          if (!serializeValue(s, indexKey(i), elem, object, nested))
            emitNull(s);
        }
      }
    }
    if (gap !== "") {
      emitByte(s, 10);
      emitText(s, indent);
    }
    emitByte(s, 93);
    return;
  }
  const nativeList =
    object.internalRareSlots?.internalMethods?.nativeListAccess;
  if (
    !s.hasReplacer &&
    nativeList !== undefined &&
    objectPrototype<ScriptPropertyKey, unknown>(object) ===
      realm.arrayPrototype &&
    s.arrayProtoClean &&
    propertyEpoch.propertyEpochTick === s.initialEpoch
  ) {
    const length = nativeList.length();
    if (length === 0) {
      emitAscii(s, "[]");
      return;
    }
    if (gap === "") emitByte(s, 91);
    else {
      emitAscii(s, "[\n");
      emitText(s, nested);
    }
    for (let i = 0; i < length; i++) {
      if (i > 0) {
        if (gap === "") emitByte(s, 44);
        else {
          emitAscii(s, ",\n");
          emitText(s, nested);
        }
      }
      const elem = nativeList.has(i)
        ? nativeList.read(i)
        : getPropertyChecked(object, indexKey(i), realm, hooks);
      if (isSimplePrimitive(elem)) {
        if (elem === undefined || !appendPrimitive(s, elem)) emitNull(s);
      } else {
        if (!serializeValue(s, indexKey(i), elem, object, nested)) emitNull(s);
      }
    }
    if (gap !== "") {
      emitByte(s, 10);
      emitText(s, indent);
    }
    emitByte(s, 93);
    return;
  }
  const props = object.internalRareSlots?.properties;
  if (
    !s.hasReplacer &&
    packed === undefined &&
    props !== undefined &&
    objectPrototype<ScriptPropertyKey, unknown>(object) ===
      realm.arrayPrototype &&
    s.arrayProtoClean &&
    propertyEpoch.propertyEpochTick === s.initialEpoch
  ) {
    const lenDesc = props.get("length");
    const rawLength =
      lenDesc !== undefined && !lenDesc.accessor ? lenDesc.value : undefined;
    if (typeof rawLength === "number") {
      const length = rawLength;
      if (length === 0) {
        emitAscii(s, "[]");
        return;
      }
      if (gap === "") emitByte(s, 91);
      else {
        emitAscii(s, "[\n");
        emitText(s, nested);
      }
      for (let i = 0; i < length; i++) {
        if (i > 0) {
          if (gap === "") emitByte(s, 44);
          else {
            emitAscii(s, ",\n");
            emitText(s, nested);
          }
        }
        const key = indexKey(i);
        const desc =
          object.internalRareSlots?.properties === props
            ? props.get(key)
            : undefined;
        let elem: unknown;
        if (desc !== undefined && !desc.accessor) elem = desc.value;
        else elem = getPropertyChecked(object, key, realm, hooks);
        if (isSimplePrimitive(elem)) {
          if (elem === undefined || !appendPrimitive(s, elem)) emitNull(s);
        } else {
          if (!serializeValue(s, key, elem, object, nested)) emitNull(s);
        }
      }
      if (gap !== "") {
        emitByte(s, 10);
        emitText(s, indent);
      }
      emitByte(s, 93);
      return;
    }
  }
  const length = lengthOfArrayLike(object, realm, hooks);
  if (length === 0) {
    emitAscii(s, "[]");
    return;
  }
  if (gap === "") emitByte(s, 91);
  else {
    emitAscii(s, "[\n");
    emitText(s, nested);
  }
  for (let i = 0; i < length; i++) {
    if (i > 0) {
      if (gap === "") emitByte(s, 44);
      else {
        emitAscii(s, ",\n");
        emitText(s, nested);
      }
    }
    const key = indexKey(i);
    const elem = getPropertyChecked(object, key, realm, hooks);
    if (!serializeValue(s, key, elem, object, nested)) emitNull(s);
  }
  if (gap !== "") {
    emitByte(s, 10);
    emitText(s, indent);
  }
  emitByte(s, 93);
}

function appendProperty(
  s: StringifyState,
  key: string,
  propValue: unknown,
  object: ScriptObject,
  nested: string,
  written: boolean,
): boolean {
  if (!s.hasReplacer && propValue === undefined) return written;
  if (!s.hasReplacer && isSimplePrimitive(propValue)) {
    emitPropertyKey(s, key, written, nested);
    appendPrimitive(s, propValue);
    return true;
  }
  const out = s.out;
  const markOut = out.length;
  const markBuf = s.bufLen;
  emitPropertyKey(s, key, written, nested);
  if (!serializeValue(s, key, propValue, object, nested)) {
    if (out.length === markOut) {
      s.bufLen = markBuf;
    } else {
      const flushed = out[markOut];
      out.length = markOut;
      s.bufLen = 0;
      if (markBuf > 0 && flushed !== undefined) {
        out.push(flushed.slice(0, markBuf));
      }
    }
    return written;
  }
  return true;
}

function serializeObject(
  s: StringifyState,
  object: ScriptObject,
  indent: string,
  nested: string,
): void {
  const realm = s.realm;
  const hooks = s.hooks;
  const gap = s.gap;
  const propertyList = s.propertyList;
  emitByte(s, 123);
  let written = false;
  const rare = object.internalRareSlots;
  const methods = object.internalRareSlots?.internalMethods;
  if (!s.hasReplacer && methods !== undefined) {
    const access = methods.recordViewAccess;
    if (access !== undefined) {
      const rareProps = rare === undefined ? undefined : rare.properties;
      const noExpandos =
        object.internalShape === undefined &&
        (rareProps === undefined || rareProps.size === 0);
      if (
        propertyList === undefined &&
        methods.recordViewNoIntegerKeys === true &&
        noExpandos
      ) {
        const keys = access.keys;
        for (let f = 0; f < keys.length; f++) {
          const prop = keys[f];
          if (prop === undefined) throw "JSON_KEY_INVARIANT";
          written = appendProperty(
            s,
            prop,
            access.read(f),
            object,
            nested,
            written,
          );
        }
        if (written && gap !== "") {
          emitByte(s, 10);
          emitText(s, indent);
        }
        emitByte(s, 125);
        return;
      }
      const filterList = propertyList;
      if (filterList !== undefined && noExpandos) {
        const keys = access.keys;
        for (let i = 0; i < filterList.length; i++) {
          const property = filterList[i];
          if (property === undefined) throw "JSON_KEY_INVARIANT";
          let field = -1;
          for (let f = 0; f < keys.length; f++) {
            if (keys[f] === property) {
              field = f;
              break;
            }
          }
          const propValue =
            field >= 0
              ? access.read(field)
              : getPropertyChecked(object, property, realm, hooks);
          written = appendProperty(
            s,
            property,
            propValue,
            object,
            nested,
            written,
          );
        }
        if (written && gap !== "") {
          emitByte(s, 10);
          emitText(s, indent);
        }
        emitByte(s, 125);
        return;
      }
    }
  }
  const plain =
    !s.hasReplacer &&
    propertyList === undefined &&
    methods === undefined &&
    (rare === undefined ||
      rare.internalColdSlots?.internalDataAliases === undefined);

  if (plain && (object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    if (shape !== undefined) {
      if (gap === "" && s.useBuf) {
        let plan = findShapeJSONPlan(shape);
        if (plan === undefined) plan = buildShapeJSONPlan(shape);
        if (plan !== undefined) {
          const count = plan.count;
          const keyBytes = plan.keyBytes;
          const keyOffsets = plan.keyOffsets;
          const planKeys = plan.keys;
          const inlineCap = 8 - ((object.internalFlags >>> 9) & 15);
          const undefinedValue = shape.undefinedValue;
          for (let i = 0; i < count; i++) {
            const propValue =
              object.internalShape === shape
                ? readInlineSlot(object, i, inlineCap, undefinedValue)
                : getPropertyChecked(object, planKeys[i] ?? "", realm, hooks);
            if (propValue === undefined) continue;
            const rawStart = keyOffsets[i] ?? 0;
            const end = keyOffsets[i + 1] ?? rawStart;
            const start = written ? rawStart : rawStart + 1;
            const klen = end - start;
            if (isSimplePrimitive(propValue)) {
              if (s.bufLen + klen > jsonBufCapacity) flushBuf(s);
              const buf = s.buf;
              let p = s.bufLen;
              for (let j = start; j < end; j++) buf[p++] = keyBytes[j] ?? 0;
              s.bufLen = p;
              appendPrimitive(s, propValue);
              written = true;
            } else {
              const out = s.out;
              const markOut = out.length;
              const markBuf = s.bufLen;
              if (s.bufLen + klen > jsonBufCapacity) flushBuf(s);
              const buf = s.buf;
              let p = s.bufLen;
              for (let j = start; j < end; j++) buf[p++] = keyBytes[j] ?? 0;
              s.bufLen = p;
              if (
                !serializeValue(s, planKeys[i] ?? "", propValue, object, nested)
              ) {
                if (out.length === markOut) {
                  s.bufLen = markBuf;
                } else {
                  const flushed = out[markOut];
                  out.length = markOut;
                  s.bufLen = 0;
                  if (markBuf > 0 && flushed !== undefined) {
                    out.push(flushed.slice(0, markBuf));
                  }
                }
              } else {
                written = true;
              }
            }
          }
          emitByte(s, 125);
          return;
        }
      }
      const keys = shape.keys;
      const kinds = shape.kinds;
      for (let i = 0; i < keys.length; i++) {
        const prop = keys[i];
        if (typeof prop !== "string") continue;
        const kind = kinds[i] ?? 0;
        if ((kind & propertyEnumerable) === 0) continue;
        let propValue: unknown;
        if ((kind & propertyAccessor) === 0 && object.internalShape === shape) {
          const raw = storedValue<ScriptPropertyKey, unknown>(object, i);
          propValue = raw === undefined ? shape.undefinedValue : raw;
        } else {
          propValue = getPropertyChecked(object, prop, realm, hooks);
        }
        if (isSimplePrimitive(propValue)) {
          if (propValue === undefined) continue;
          emitPropertyKey(s, prop, written, nested);
          appendPrimitive(s, propValue);
          written = true;
        } else {
          written = appendProperty(s, prop, propValue, object, nested, written);
        }
      }
    }
    if (written && gap !== "") {
      emitByte(s, 10);
      emitText(s, indent);
    }
    emitByte(s, 125);
    return;
  }

  if (plain && (object.internalFlags & objectFlagDictionary) !== 0) {
    const props = object.internalRareSlots?.properties;
    if (props === undefined || props.size === 0) {
      emitByte(s, 125);
      return;
    }
    let fastDict = true;
    let allPrimitive = true;
    const snapKeys: string[] = [];
    const snapVals: unknown[] = [];
    for (const [k, desc] of props) {
      if (typeof k !== "string") continue;
      const firstCode = k.charCodeAt(0);
      if (
        desc.accessor ||
        (firstCode >= 48 &&
          firstCode <= 57 &&
          canonicalNumericIndex(k) !== undefined)
      ) {
        fastDict = false;
        break;
      }
      if (desc.enumerable) {
        const v = desc.value;
        if (!isSimplePrimitive(v)) allPrimitive = false;
        snapKeys.push(k);
        snapVals.push(v);
      }
    }
    if (fastDict) {
      if (allPrimitive) {
        for (let i = 0; i < snapKeys.length; i++) {
          const k = snapKeys[i];
          if (k === undefined) throw "JSON_KEY_INVARIANT";
          const v = snapVals[i];
          if (v === undefined) continue;
          emitPropertyKey(s, k, written, nested);
          appendPrimitive(s, v);
          written = true;
        }
        if (written && gap !== "") {
          emitByte(s, 10);
          emitText(s, indent);
        }
        emitByte(s, 125);
        return;
      }
      const objShape = object.internalShape;
      const objRare0 = object.internalRareSlots;
      const objEpoch =
        objRare0 === undefined ? 0 : objRare0.internalPropertyEpoch;
      for (let i = 0; i < snapKeys.length; i++) {
        const prop = snapKeys[i];
        if (prop === undefined) throw "JSON_KEY_INVARIANT";
        const curRare = object.internalRareSlots;
        const propValue =
          object.internalShape === objShape &&
          (curRare === undefined ? 0 : curRare.internalPropertyEpoch) ===
            objEpoch
            ? snapVals[i]
            : getPropertyChecked(object, prop, realm, hooks);
        if (isSimplePrimitive(propValue)) {
          if (propValue === undefined) continue;
          emitPropertyKey(s, prop, written, nested);
          appendPrimitive(s, propValue);
          written = true;
        } else {
          written = appendProperty(s, prop, propValue, object, nested, written);
        }
      }
      if (written && gap !== "") {
        emitByte(s, 10);
        emitText(s, indent);
      }
      emitByte(s, 125);
      return;
    }
  }

  const list = propertyList;
  if (
    !s.hasReplacer &&
    list !== undefined &&
    object.internalRareSlots?.internalMethods === undefined &&
    (rare === undefined ||
      rare.internalColdSlots?.internalDataAliases === undefined) &&
    (object.internalFlags & objectFlagDictionary) === 0
  ) {
    const shape = object.internalShape;
    for (let i = 0; i < list.length; i++) {
      const property = list[i];
      if (property === undefined) throw "JSON_KEY_INVARIANT";
      let propValue: unknown;
      if (shape !== undefined && object.internalShape === shape) {
        const pos = shapeKeyIndex<ScriptPropertyKey, unknown>(shape, property);
        if (pos >= 0 && ((shape.kinds[pos] ?? 0) & propertyAccessor) === 0) {
          const raw = storedValue<ScriptPropertyKey, unknown>(object, pos);
          propValue = raw === undefined ? shape.undefinedValue : raw;
        } else {
          propValue = getPropertyChecked(object, property, realm, hooks);
        }
      } else {
        propValue = getPropertyChecked(object, property, realm, hooks);
      }
      written = appendProperty(s, property, propValue, object, nested, written);
    }
    if (written && gap !== "") {
      emitByte(s, 10);
      emitText(s, indent);
    }
    emitByte(s, 125);
    return;
  }

  let keys = list;
  if (keys === undefined) {
    const selected: string[] = [];
    for (const property of ownKeys<ScriptPropertyKey, unknown>(
      object,
      (key): number => scriptPropertyKeyOrder(key),
    )) {
      if (typeof property !== "string") continue;
      const descriptor = getOwnProperty<ScriptPropertyKey, unknown>(
        object,
        property,
      );
      if (descriptor !== undefined && descriptor.enumerable)
        selected.push(property);
    }
    keys = selected;
  }
  for (let i = 0; i < keys.length; i++) {
    const property = keys[i];
    if (property === undefined) throw "JSON_KEY_INVARIANT";
    const propValue = getPropertyChecked(object, property, realm, hooks);
    written = appendProperty(s, property, propValue, object, nested, written);
  }
  if (written && gap !== "") {
    emitByte(s, 10);
    emitText(s, indent);
  }
  emitByte(s, 125);
}

/** Observable JSON serialization uses the ordinary property/call protocols. */
export function stringifyJSON(
  value: unknown,
  replacer: unknown,
  space: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): string | undefined {
  if ((replacer === undefined || replacer === null) && space === undefined) {
    if (typeof value === "string") return quoteJSONString(value);
    if (typeof value === "number")
      return Number.isFinite(value) ? String(value) : "null";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (value === null) return "null";
    if (value === undefined) return undefined;
  }
  const hasReplacer =
    replacer !== undefined && replacer !== null && isCallable(replacer, realm);
  let propertyList: string[] | undefined = undefined;
  if (
    !hasReplacer &&
    replacer !== undefined &&
    replacer !== null &&
    isArrayValue(replacer, realm)
  ) {
    const list: string[] = [];
    const array = viewObjectValue(replacer, realm.objectPrototype);
    if (array === undefined) throw "JSON_REPLACER_INVARIANT";
    const rawPacked =
      array.internalArrayElements ??
      array.internalRareSlots?.internalColdSlots?.internalContractedElements;
    const packedReplacer =
      rawPacked !== undefined &&
      objectPrototype<ScriptPropertyKey, unknown>(array) ===
        realm.arrayPrototype &&
      arrayElementCount<ScriptPropertyKey, unknown>(rawPacked) ===
        rawPacked.length
        ? rawPacked
        : undefined;
    const nativeListReplacer =
      packedReplacer === undefined &&
      objectPrototype<ScriptPropertyKey, unknown>(array) ===
        realm.arrayPrototype
        ? array.internalRareSlots?.internalMethods?.nativeListAccess
        : undefined;
    const length =
      packedReplacer !== undefined
        ? packedReplacer.length
        : nativeListReplacer !== undefined
          ? nativeListReplacer.length()
          : lengthOfArrayLike(array, realm, hooks);
    for (let i = 0; i < length; i++) {
      const item =
        packedReplacer !== undefined
          ? readArrayElement<ScriptPropertyKey, unknown>(packedReplacer, i)
          : nativeListReplacer !== undefined
            ? nativeListReplacer.has(i)
              ? nativeListReplacer.read(i)
              : getPropertyChecked(replacer, indexKey(i), realm, hooks)
            : getPropertyChecked(replacer, indexKey(i), realm, hooks);
      if (typeof item === "string") {
        if (!list.includes(item)) list.push(item);
        continue;
      }
      if (typeof item === "number") {
        const key = String(item);
        if (!list.includes(key)) list.push(key);
        continue;
      }
      const object = viewObjectValue(item, realm.objectPrototype);
      const data =
        object === undefined
          ? undefined
          : exoticSlots(object).internalPrimitiveData;
      if (
        data === undefined ||
        (data.kind !== "string" && data.kind !== "number")
      )
        continue;
      const key = toStringChecked(item, realm, hooks);
      if (!list.includes(key)) list.push(key);
    }
    propertyList = list;
  }
  let spacing = space;
  if (
    spacing !== undefined &&
    spacing !== null &&
    typeof spacing === "object"
  ) {
    const spaceObject = viewObjectValue(spacing, realm.objectPrototype);
    const spaceData =
      spaceObject === undefined
        ? undefined
        : exoticSlots(spaceObject).internalPrimitiveData;
    if (spaceData !== undefined) {
      if (spaceData.kind === "number")
        spacing = toNumberChecked(spacing, realm, hooks);
      else if (spaceData.kind === "string")
        spacing = toStringChecked(spacing, realm, hooks);
    }
  }
  let gap = "";
  if (typeof spacing === "number") {
    if (spacing > 0) gap = " ".repeat(Math.min(Math.trunc(spacing), 10));
  } else if (typeof spacing === "string") gap = spacing.slice(0, 10);

  const initialEpoch = propertyEpoch.propertyEpochTick;
  if (cachedToJSONRealm !== realm || cachedToJSONEpoch !== initialEpoch) {
    const objClean = !prototypeChainHasToJSON(realm.objectPrototype);
    cachedObjectProtoClean = objClean;
    cachedArrayProtoClean =
      objClean && !prototypeChainHasToJSON(realm.arrayPrototype);
    cachedToJSONRealm = realm;
    cachedToJSONEpoch = initialEpoch;
  }
  const objectProtoClean = cachedObjectProtoClean;
  const arrayProtoClean = cachedArrayProtoClean;

  const ownsScratch = !jsonBufInUse;
  let state: StringifyState;
  if (ownsScratch) {
    jsonBufInUse = true;
    const existing = cachedStringifyState;
    if (existing !== undefined) {
      state = existing;
      state.realm = realm;
      state.hooks = hooks;
      state.replacer = replacer;
      state.hasReplacer = hasReplacer;
      state.propertyList = propertyList;
      state.gap = gap;
      state.initialEpoch = initialEpoch;
      state.objectProtoClean = objectProtoClean;
      state.arrayProtoClean = arrayProtoClean;
      state.out.length = 0;
      state.stack.length = 0;
      state.cleanShape0 = undefined;
      state.cleanShape1 = undefined;
      state.bufLen = 0;
      state.useBuf = true;
    } else {
      state = {
        realm,
        hooks,
        replacer,
        hasReplacer,
        propertyList,
        gap,
        initialEpoch,
        objectProtoClean,
        arrayProtoClean,
        out: [],
        stack: [],
        cleanShape0: undefined,
        cleanShape1: undefined,
        buf: getJsonBufScratch(),
        bufLen: 0,
        useBuf: true,
      };
      cachedStringifyState = state;
    }
  } else {
    state = {
      realm,
      hooks,
      replacer,
      hasReplacer,
      propertyList,
      gap,
      initialEpoch,
      objectProtoClean,
      arrayProtoClean,
      out: [],
      stack: [],
      cleanShape0: undefined,
      cleanShape1: undefined,
      buf: new Uint8Array(0),
      bufLen: 0,
      useBuf: false,
    };
  }

  let holder: ScriptObject | undefined = undefined;
  let rootValue: unknown = value;
  try {
    if (hasReplacer) {
      holder = createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
      if (
        !createDataProperty<ScriptPropertyKey, unknown>(
          holder,
          "",
          value,
          hooks,
        )
      )
        throw "JSON_WRAPPER_INVARIANT";
      rootValue = getPropertyChecked(holder, "", realm, hooks);
    }
    if (!serializeValue(state, "", rootValue, holder, "")) return undefined;
    if (state.useBuf && state.out.length === 0)
      return latin1Text(state.buf, 0, state.bufLen);
    flushBuf(state);
    return state.out.join("");
  } finally {
    if (ownsScratch) {
      state.replacer = undefined;
      state.propertyList = undefined;
      state.out.length = 0;
      state.stack.length = 0;
      state.cleanShape0 = undefined;
      state.cleanShape1 = undefined;
      jsonBufInUse = false;
    }
  }
}
