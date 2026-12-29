import {
  updateRegExpLegacyStateFromCaptures,
  invalidateRegExpLegacyState,
} from "./regexp-legacy-state.ts";
import {
  REGEXP_CAPTURE_NONE,
  compileRegExp,
  createRegExpExecScratch,
  executeRegExpInto,
  type RegExpExecScratch,
} from "@tint/foundation/regexp/engine";
import { parseRegExpFlags } from "@tint/foundation/regexp/syntax";
import {
  allocOrdinaryObject0,
  createFastPackedArray3,
  ensureExoticSlots,
  ensurePrototypeChildShape,
  ensureRareSlots,
  objectPrototype,
  exoticSlots,
  createObject,
  createDataProperty,
  getOwnProperty,
  getProperty,
  markPrototype,
  objectFlagContractObserved,
  objectFlagDictionary,
  objectFlagUsedAsPrototype,
  objectFlagsPackedArray0,
  propertyAccessor,
  propertyEpoch,
  propertyWritable,
  setProperty,
  type OrdinaryObject,
  type ObjectHooks,
} from "./operations.ts";
import {
  allocGeneralRefs,
  firstCapacity,
  noNumbers,
  readGeneralSlot,
  writeGeneralSlot,
  type ArrayElements,
} from "./array-elements.ts";
import type { Descriptor } from "../descriptors/index.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
import { numberValue, stringValue } from "./coercion.ts";
import { createArrayFromList } from "./array-like.ts";
import { builtinProperty } from "./intrinsics.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import { viewObjectValue } from "./values.ts";
import type { RegExpData } from "./regexp-data.ts";
export function regexpString(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): string {
  if (typeof value === "string") return value;
  const converted = stringValue(value, hooks, realm);
  if (converted.error === "unsupported")
    return rejectUnsupportedExecution(realm);
  if (converted.error !== "none") throw createRuntimeError(realm, "type");
  return converted.value;
}
export function initializeRegExpObject(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  pattern: unknown,
  flags: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  legacyEnabled: boolean,
): void {
  const source =
    pattern === undefined ? "" : regexpString(pattern, realm, hooks);
  const text = flags === undefined ? "" : regexpString(flags, realm, hooks);
  const compiled = compileRegExp(source, text);
  if (!compiled.ok && compiled.error.kind !== "unsupported") {
    if (compiled.error.kind === "syntax")
      throw createRuntimeError(realm, "syntax");
    return rejectUnsupportedExecution(realm);
  }
  const parsedFlags = parseRegExpFlags(text);
  if (!parsedFlags.ok) throw "REGEXP_FLAGS_INVARIANT";
  ensureExoticSlots(object).internalRegExpData = {
    legacyState: realm.regexpLegacyState,
    legacyEnabled,
    originalSource: source,
    originalFlags: text,
    flags: parsedFlags.value,
    program: compiled.ok ? compiled.value : undefined,
  };
}
export function allocateRegExpObject(
  prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const object = createObject<ScriptPropertyKey, unknown>(prototype);
  builtinProperty(object, "lastIndex", 0, true, false, hooks);
  return object;
}
/** Literal evaluation creates a fresh object and bypasses mutable global bindings. */
export function createRegExpLiteral(
  pattern: string,
  flags: string,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const object = allocateRegExpObject(realm.regexpPrototype, hooks);
  initializeRegExpObject(object, pattern, flags, realm, hooks, true);
  return object;
}
/** EscapeRegExpPattern. Unchanged runs are copied with one slice each and
 * the pieces joined once: appending per character copied the growing result
 * every time, quadratic in the pattern (generated property-escape patterns
 * run to tens of thousands of characters). */
export function regexpSource(source: string): string {
  if (source === "") return "(?:)";
  const pieces: string[] = [];
  // Start of the pending run of source text copied unchanged.
  let literal = 0,
    inClass = false;
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code === 92 /* \ */) {
      const next = source.charCodeAt(i + 1);
      if (next === 10 || next === 13 || next === 0x2028 || next === 0x2029) {
        // Drop the backslash; the terminator is escaped on its own turn.
        if (literal < i) pieces.push(source.slice(literal, i));
        literal = i + 1;
        continue;
      }
      // The escaped character is copied as is and never toggles a class.
      if (i + 1 < source.length) i++;
      continue;
    }
    if (code === 91 /* [ */) inClass = true;
    else if (code === 93 /* ] */) inClass = false;
    let escape: string | undefined;
    if (code === 47 /* / */ && !inClass) escape = "\\/";
    else if (code === 10) escape = "\\n";
    else if (code === 13) escape = "\\r";
    else if (code === 0x2028) escape = "\\u2028";
    else if (code === 0x2029) escape = "\\u2029";
    if (escape === undefined) continue;
    if (literal < i) pieces.push(source.slice(literal, i));
    pieces.push(escape);
    literal = i + 1;
  }
  if (literal === 0 && pieces.length === 0) return source;
  if (literal < source.length) pieces.push(source.slice(literal));
  return pieces.join("");
}
export function borrowRegExpScratch(realm: ErrorRealm): RegExpExecScratch {
  const scratch = realm.regexpScratch;
  if (scratch !== undefined) {
    realm.regexpScratch = undefined;
    return scratch;
  }
  return createRegExpExecScratch();
}
export function releaseRegExpScratch(
  realm: ErrorRealm,
  scratch: RegExpExecScratch,
): void {
  if (realm.regexpScratch === undefined) realm.regexpScratch = scratch;
}
function dataDesc(value: unknown): Descriptor<unknown> {
  return {
    accessor: false,
    value,
    writable: true,
    get: undefined,
    set: undefined,
    enumerable: true,
    configurable: true,
  };
}
function matchArrayFromScratch(
  matchStart: number,
  captureCount: number,
  captures: Uint32Array,
  input: string,
  data: RegExpData,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const count = captureCount + 1;
  const capacity = count > firstCapacity ? count : firstCapacity;
  const generalTags = new Uint8Array(capacity);
  const generalRefs = allocGeneralRefs(capacity);
  const hasIndices = data.flags.indices;
  const pairs: unknown[] | undefined = hasIndices ? [] : undefined;
  for (let i = 0; i < count; i++) {
    const from = captures[i * 2] ?? REGEXP_CAPTURE_NONE;
    const to = captures[i * 2 + 1] ?? REGEXP_CAPTURE_NONE;
    const matched = from !== REGEXP_CAPTURE_NONE && to !== REGEXP_CAPTURE_NONE;
    if (matched) {
      writeGeneralSlot(
        generalTags,
        generalRefs,
        noNumbers,
        i,
        input.slice(from, to),
      );
    }
    if (pairs !== undefined)
      pairs.push(
        matched
          ? createArrayFromList(
              [from, to],
              0,
              realm.arrayPrototype,
              realm,
              hooks,
            )
          : undefined,
      );
  }
  const elements: ArrayElements<ScriptPropertyKey, unknown> = {
    keys: realm.arrayHooks,
    undefinedValue: undefined,
    numberCount: 0,
    numbers: noNumbers,
    generalCount: count,
    generalTags,
    generalRefs,
    length: count,
    lengthWritable: true,
    queueHead: 0,
    queueCount: 0,
    queueMode: 0,
  };
  const groups =
    data.program === undefined || data.program.names.length === 0
      ? undefined
      : createObject<ScriptPropertyKey, unknown>(undefined);
  const indexGroups =
    groups === undefined || !hasIndices
      ? undefined
      : createObject<ScriptPropertyKey, unknown>(undefined);
  if (groups !== undefined && data.program !== undefined) {
    const assigned = new Set<string>();
    for (const named of data.program.names) {
      if (named === undefined) throw "REGEXP_NAME_INVARIANT";
      if (assigned.has(named.name)) continue;
      const capVal = readGeneralSlot(
        generalTags,
        generalRefs,
        noNumbers,
        named.capture,
      );
      if (capVal !== undefined) assigned.add(named.name);
      createDataProperty<ScriptPropertyKey, unknown>(
        groups,
        named.name,
        capVal,
        hooks,
      );
      if (indexGroups !== undefined && pairs !== undefined)
        createDataProperty<ScriptPropertyKey, unknown>(
          indexGroups,
          named.name,
          pairs[named.capture],
          hooks,
        );
    }
  }
  if (pairs === undefined) {
    const cachedShape = realm.regexpMatchShape;
    if (cachedShape !== undefined) {
      return createFastPackedArray3(
        cachedShape,
        elements,
        realm.arrayRareSlots,
        matchStart,
        input,
        groups,
      );
    }
    const result = createFastPackedArray3(
      ensurePrototypeChildShape<ScriptPropertyKey, unknown>(
        realm.arrayPrototype,
        undefined,
      ),
      elements,
      realm.arrayRareSlots,
      undefined,
      undefined,
      undefined,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      result,
      "index",
      matchStart,
      hooks,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      result,
      "input",
      input,
      hooks,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      result,
      "groups",
      groups,
      hooks,
    );
    if (
      (result.internalFlags & objectFlagDictionary) === 0 &&
      result.internalShape !== undefined
    ) {
      realm.regexpMatchShape = result.internalShape;
    }
    return result;
  }
  const result = allocOrdinaryObject0(
    realm.arrayChildShape,
    objectFlagsPackedArray0,
    elements,
    realm.arrayRareSlots,
  );
  const properties = new Map<ScriptPropertyKey, Descriptor<unknown>>();
  properties.set("index", dataDesc(matchStart));
  properties.set("input", dataDesc(input));
  properties.set("groups", dataDesc(groups));
  const indices = createArrayFromList(
    pairs,
    0,
    realm.arrayPrototype,
    realm,
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    indices,
    "groups",
    indexGroups,
    hooks,
  );
  properties.set("indices", dataDesc(indices));
  ensureRareSlots<ScriptPropertyKey, unknown>(result).properties = properties;
  return result;
}
/** RegExpBuiltinExec after receiver validation and input ToString. */
export function executeRegExpObject(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  input: string,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> | null {
  if (exoticSlots(object).internalRegExpData === undefined)
    throw createRuntimeError(realm, "type");
  let rawLastIndex = 0;
  let fastRead = false;
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    if (
      shape !== undefined &&
      shape.keys[0] === "lastIndex" &&
      ((shape.kinds[0] ?? 0) & propertyAccessor) === 0
    ) {
      const fastVal = object.internalValue0;
      if (typeof fastVal === "number") {
        rawLastIndex = fastVal;
        fastRead = true;
      }
    }
  }
  if (!fastRead) {
    const lastIndexOwn = getOwnProperty<ScriptPropertyKey, unknown>(
      object,
      "lastIndex",
    );
    const lastIndexVal =
      lastIndexOwn !== undefined && lastIndexOwn.get === undefined
        ? lastIndexOwn.value
        : undefined;
    if (typeof lastIndexVal === "number") {
      rawLastIndex = lastIndexVal;
    } else {
      const index = numberValue(
        getProperty<ScriptPropertyKey, unknown>(
          object,
          "lastIndex",
          object,
          hooks,
        ),
        hooks,
        realm,
      );
      if (index.error === "unsupported")
        return rejectUnsupportedExecution(realm);
      if (index.error !== "none") throw createRuntimeError(realm, "type");
      rawLastIndex = index.value;
    }
  }
  // [[OriginalFlags]] and [[RegExpMatcher]] are read after ToLength(lastIndex):
  // a lastIndex valueOf may recompile this RegExp (Annex B compile), which
  // replaces its internal data.
  const data = exoticSlots(object).internalRegExpData;
  if (data === undefined) throw createRuntimeError(realm, "type");
  const updates = data.flags.global || data.flags.sticky;
  const start =
    updates && rawLastIndex > 0
      ? Math.min(Math.floor(rawLastIndex), 9007199254740991)
      : 0;
  if (start > input.length) {
    if (updates) setRegExpLastIndex(object, 0, realm, hooks);
    return null;
  }
  const program = data.program;
  if (program === undefined) return rejectUnsupportedExecution(realm);
  const scratch = borrowRegExpScratch(realm);
  const kind = executeRegExpInto(
    program,
    input,
    start,
    data.flags.sticky,
    realm.regexpMaxSteps,
    scratch,
  );
  if (kind === "limit" || kind === "invalid") {
    releaseRegExpScratch(realm, scratch);
    return rejectUnsupportedExecution(realm);
  }
  if (kind === "no-match") {
    releaseRegExpScratch(realm, scratch);
    if (updates) setRegExpLastIndex(object, 0, realm, hooks);
    return null;
  }
  const matchStart = scratch.matchStart;
  const matchEnd = scratch.matchEnd;
  const resultCaptures = scratch.resultCaptures;
  if (updates) setRegExpLastIndex(object, matchEnd, realm, hooks);
  const array = matchArrayFromScratch(
    matchStart,
    program.captures,
    resultCaptures,
    input,
    data,
    realm,
    hooks,
  );
  if (data.legacyState === realm.regexpLegacyState) {
    if (data.legacyEnabled)
      updateRegExpLegacyStateFromCaptures(
        realm.regexpLegacyState,
        input,
        matchStart,
        matchEnd,
        program.captures,
        resultCaptures,
      );
    else invalidateRegExpLegacyState(realm.regexpLegacyState);
  }
  releaseRegExpScratch(realm, scratch);
  return array;
}

/** RegExpBuiltinExec boolean-only fast path for RegExp.prototype.test: skips
 * allocating the match array, Map, descriptors, and capture slices. */
export function executeRegExpTest(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  input: string,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): boolean {
  if (exoticSlots(object).internalRegExpData === undefined)
    throw createRuntimeError(realm, "type");
  let rawLastIndex = 0;
  let fastRead = false;
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    if (
      shape !== undefined &&
      shape.keys[0] === "lastIndex" &&
      ((shape.kinds[0] ?? 0) & propertyAccessor) === 0
    ) {
      const fastVal = object.internalValue0;
      if (typeof fastVal === "number") {
        rawLastIndex = fastVal;
        fastRead = true;
      }
    }
  }
  if (!fastRead) {
    const lastIndexOwn = getOwnProperty<ScriptPropertyKey, unknown>(
      object,
      "lastIndex",
    );
    const lastIndexVal =
      lastIndexOwn !== undefined && lastIndexOwn.get === undefined
        ? lastIndexOwn.value
        : undefined;
    if (typeof lastIndexVal === "number") {
      rawLastIndex = lastIndexVal;
    } else {
      const index = numberValue(
        getProperty<ScriptPropertyKey, unknown>(
          object,
          "lastIndex",
          object,
          hooks,
        ),
        hooks,
        realm,
      );
      if (index.error === "unsupported")
        return rejectUnsupportedExecution(realm);
      if (index.error !== "none") throw createRuntimeError(realm, "type");
      rawLastIndex = index.value;
    }
  }
  const data = exoticSlots(object).internalRegExpData;
  if (data === undefined) throw createRuntimeError(realm, "type");
  const updates = data.flags.global || data.flags.sticky;
  const start =
    updates && rawLastIndex > 0
      ? Math.min(Math.floor(rawLastIndex), 9007199254740991)
      : 0;
  if (start > input.length) {
    if (updates) setRegExpLastIndex(object, 0, realm, hooks);
    return false;
  }
  const program = data.program;
  if (program === undefined) return rejectUnsupportedExecution(realm);
  const scratch = borrowRegExpScratch(realm);
  const kind = executeRegExpInto(
    program,
    input,
    start,
    data.flags.sticky,
    realm.regexpMaxSteps,
    scratch,
  );
  if (kind === "limit" || kind === "invalid") {
    releaseRegExpScratch(realm, scratch);
    return rejectUnsupportedExecution(realm);
  }
  if (kind === "no-match") {
    releaseRegExpScratch(realm, scratch);
    if (updates) setRegExpLastIndex(object, 0, realm, hooks);
    return false;
  }
  const matchStart = scratch.matchStart;
  const matchEnd = scratch.matchEnd;
  const resultCaptures = scratch.resultCaptures;
  if (updates) setRegExpLastIndex(object, matchEnd, realm, hooks);
  if (data.legacyState === realm.regexpLegacyState) {
    if (data.legacyEnabled)
      updateRegExpLegacyStateFromCaptures(
        realm.regexpLegacyState,
        input,
        matchStart,
        matchEnd,
        program.captures,
        resultCaptures,
      );
    else invalidateRegExpLegacyState(realm.regexpLegacyState);
  }
  releaseRegExpScratch(realm, scratch);
  return true;
}

/** RegExpExec honors an overridden exec before requiring the RegExp brand. */
export function regexpExec(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  input: string,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> | null {
  const method = getProperty<ScriptPropertyKey, unknown>(
    object,
    "exec",
    object,
    hooks,
  );
  if (method === realm.regexpPrototypeExec)
    return executeRegExpObject(object, input, realm, hooks);
  const callable = viewObjectValue(method, realm.objectPrototype);
  if (
    callable === undefined ||
    callable.internalRareSlots?.internalCall === undefined
  )
    return executeRegExpObject(object, input, realm, hooks);
  const value = hooks.call(method, object, [input]);
  if (value === null) return null;
  const result = viewObjectValue(value, realm.objectPrototype);
  if (result === undefined) throw createRuntimeError(realm, "type");
  return result;
}

export function regexpTest(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  input: string,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): boolean {
  const method = getProperty<ScriptPropertyKey, unknown>(
    object,
    "exec",
    object,
    hooks,
  );
  if (method === realm.regexpPrototypeExec)
    return executeRegExpTest(object, input, realm, hooks);
  const callable = viewObjectValue(method, realm.objectPrototype);
  if (
    callable === undefined ||
    callable.internalRareSlots?.internalCall === undefined
  )
    return executeRegExpTest(object, input, realm, hooks);
  const value = hooks.call(method, object, [input]);
  if (value === null) return false;
  const result = viewObjectValue(value, realm.objectPrototype);
  if (result === undefined) throw createRuntimeError(realm, "type");
  return true;
}

export function setRegExpLastIndex(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  if (
    object.internalRareSlots?.internalMethods === undefined &&
    (object.internalFlags &
      (objectFlagDictionary |
        objectFlagUsedAsPrototype |
        objectFlagContractObserved)) ===
      0
  ) {
    const shape = object.internalShape;
    if (
      shape !== undefined &&
      shape.keys[0] === "lastIndex" &&
      ((shape.kinds[0] ?? 0) & (propertyWritable | propertyAccessor)) ===
        propertyWritable
    ) {
      object.internalValue0 = value;
      return;
    }
  }
  if (
    !setProperty<ScriptPropertyKey, unknown>(
      object,
      "lastIndex",
      value,
      { object, value: object },
      hooks,
    )
  )
    throw createRuntimeError(realm, "type");
}

/** Advance by one UTF-16 code unit or one Unicode code point. */
export function advanceStringIndex(
  input: string,
  index: number,
  unicode: boolean,
): number {
  if (!unicode || index + 1 >= input.length) return index + 1;
  const first = input.charCodeAt(index);
  if (first < 0xd800 || first > 0xdbff) return index + 1;
  const second = input.charCodeAt(index + 1);
  return second >= 0xdc00 && second <= 0xdfff ? index + 2 : index + 1;
}

export const regexpFlagNames = [
  "hasIndices",
  "global",
  "ignoreCase",
  "multiline",
  "dotAll",
  "unicode",
  "unicodeSets",
  "sticky",
];

function hasUnmodifiedRegExpPrototype(realm: ErrorRealm): boolean {
  const epoch = propertyEpoch.propertyEpochTick;
  if (realm.cleanRegExpPrototypeEpoch === epoch) return true;
  const prototype = realm.regexpPrototype;
  const builtinExec = realm.regexpPrototypeExec;
  const builtinFlags = realm.regexpPrototypeFlagsGetter;
  const flagGetters = realm.regexpPrototypeFlagGetters;
  if (
    builtinExec === undefined ||
    builtinFlags === undefined ||
    flagGetters === undefined ||
    flagGetters.length !== regexpFlagNames.length
  )
    return false;
  const execDesc = getOwnProperty<ScriptPropertyKey, unknown>(
    prototype,
    "exec",
  );
  if (
    execDesc === undefined ||
    execDesc.accessor ||
    execDesc.value !== builtinExec
  )
    return false;
  const flagsDesc = getOwnProperty<ScriptPropertyKey, unknown>(
    prototype,
    "flags",
  );
  if (
    flagsDesc === undefined ||
    !flagsDesc.accessor ||
    flagsDesc.get !== builtinFlags
  )
    return false;
  for (let i = 0; i < regexpFlagNames.length; i++) {
    const name = regexpFlagNames[i];
    const getter = flagGetters[i];
    if (name === undefined || getter === undefined) return false;
    const desc = getOwnProperty<ScriptPropertyKey, unknown>(prototype, name);
    if (desc === undefined || !desc.accessor || desc.get !== getter)
      return false;
  }
  markPrototype<ScriptPropertyKey, unknown>(prototype);
  realm.cleanRegExpPrototypeEpoch = epoch;
  return true;
}

/** Returns internal RegExp state when `object` is an unmodified built-in RegExp
 * whose `flags`, `exec`, and `lastIndex` reads/writes have no observable user
 * overrides. Otherwise returns undefined so callers take the spec-exact path. */
export function unmodifiedBuiltInRegExp(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
): RegExpData | undefined {
  if (object.internalRareSlots?.internalMethods !== undefined) return undefined;
  if (
    objectPrototype<ScriptPropertyKey, unknown>(object) !==
    realm.regexpPrototype
  )
    return undefined;
  const data = exoticSlots(object).internalRegExpData;
  if (data === undefined || data.program === undefined) return undefined;
  const rare = object.internalRareSlots;
  if (
    rare !== undefined &&
    (rare.internalColdSlots?.internalPropertyContract !== undefined ||
      rare.internalColdSlots?.internalDataAliases !== undefined)
  )
    return undefined;
  if (!hasUnmodifiedRegExpPrototype(realm)) return undefined;
  const shape = object.internalShape;
  const onlyLastIndex =
    (object.internalFlags & objectFlagDictionary) === 0 &&
    (rare === undefined || rare.properties === undefined) &&
    shape !== undefined &&
    shape.keys.length === 1 &&
    shape.keys[0] === "lastIndex";
  if (!onlyLastIndex) {
    if (
      getOwnProperty<ScriptPropertyKey, unknown>(object, "exec") !==
        undefined ||
      getOwnProperty<ScriptPropertyKey, unknown>(object, "flags") !== undefined
    )
      return undefined;
    for (let i = 0; i < regexpFlagNames.length; i++) {
      const name = regexpFlagNames[i];
      if (
        name === undefined ||
        getOwnProperty<ScriptPropertyKey, unknown>(object, name) !== undefined
      )
        return undefined;
    }
  }
  const lastIndexDesc = getOwnProperty<ScriptPropertyKey, unknown>(
    object,
    "lastIndex",
  );
  if (lastIndexDesc === undefined || lastIndexDesc.accessor) return undefined;
  const global = data.flags.global;
  const sticky = data.flags.sticky;
  if ((global || sticky) && !lastIndexDesc.writable) return undefined;
  if (!global && typeof lastIndexDesc.value !== "number") return undefined;
  return data;
}

export function regexpInteger(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): number {
  const number = numberValue(value, hooks, realm);
  if (number.error === "unsupported") return rejectUnsupportedExecution(realm);
  if (number.error !== "none") throw createRuntimeError(realm, "type");
  return number.value !== number.value ? 0 : Math.trunc(number.value);
}
export function regexpLength(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): number {
  return Math.min(
    Math.max(regexpInteger(value, realm, hooks), 0),
    9007199254740991,
  );
}
