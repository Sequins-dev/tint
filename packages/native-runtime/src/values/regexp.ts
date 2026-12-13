import {
  createRegExpLiteral,
  createRuntimeError,
  getObjectValueProperty,
  installProgramArrayIntrinsics,
  installProgramErrorIntrinsics,
  installProgramRegExpIntrinsics,
  isRegExpValue,
  numberValue,
  programRealmCore,
  readObjectValueProperty,
  rejectUnsupportedExecution,
  requireObjectCoercible,
  stringValue,
  viewObjectValue,
  wellKnownSymbol,
  type ProgramRealmCore,
} from "@tint/js-runtime/objects";

let regexpCore: ProgramRealmCore | undefined = undefined;

function ensureRegExpRealm(): ProgramRealmCore {
  const cached = regexpCore;
  if (cached !== undefined) return cached;
  const core = programRealmCore();
  installProgramErrorIntrinsics(core);
  installProgramRegExpIntrinsics(core);
  regexpCore = core;
  return core;
}

function toStringOrThrow(value: unknown, core: ProgramRealmCore): string {
  if (typeof value === "string") return value;
  const converted = stringValue(value, core.hooks, core.realm);
  if (converted.error === "unsupported")
    return rejectUnsupportedExecution(core.realm);
  if (converted.error !== "none") throw createRuntimeError(core.realm, "type");
  return converted.value;
}

function toNumberOrThrow(value: unknown, core: ProgramRealmCore): number {
  if (typeof value === "number") return value;
  const converted = numberValue(value, core.hooks, core.realm);
  if (converted.error === "unsupported")
    return rejectUnsupportedExecution(core.realm);
  if (converted.error !== "none") throw createRuntimeError(core.realm, "type");
  return converted.value;
}

function invokeRegExpSymbol(
  regexp: unknown,
  symbolName: "replace" | "search" | "split",
  args: readonly unknown[],
  core: ProgramRealmCore,
): unknown {
  const methodResult = getObjectValueProperty(
    regexp,
    wellKnownSymbol(core.realm.symbolRegistry, symbolName),
    core.hooks,
    core.realm,
  );
  if (methodResult.error === "unsupported")
    return rejectUnsupportedExecution(core.realm);
  if (methodResult.error !== "none")
    throw createRuntimeError(core.realm, "type");
  const method = viewObjectValue(
    methodResult.value,
    core.realm.objectPrototype,
  );
  if (
    method === undefined ||
    method.internalRareSlots?.internalCall === undefined
  )
    throw createRuntimeError(core.realm, "type");
  return core.hooks.call(method, regexp, args);
}

/** Typed RegExp literal evaluation: fresh stateful RegExp instance per evaluation. */
export function regexpLiteral(pattern: string, flags: string): unknown {
  const core = ensureRegExpRealm();
  return createRegExpLiteral(pattern, flags, core.realm, core.hooks);
}

/** Typed `string.replace(regexp, replacement)` backed by ECMAScript RegExp @@replace. */
export function stringReplaceRegExp(
  text: string,
  regexp: unknown,
  replacement: string,
): string {
  const core = ensureRegExpRealm();
  const result = invokeRegExpSymbol(
    regexp,
    "replace",
    [text, replacement],
    core,
  );
  return toStringOrThrow(result, core);
}

/** Typed `string.replaceAll(regexp, replacement)`: requires global flag per ES spec. */
export function stringReplaceAllRegExp(
  text: string,
  regexp: unknown,
  replacement: string,
): string {
  const core = ensureRegExpRealm();
  if (isRegExpValue(regexp, core.realm, core.hooks)) {
    const flagsResult = getObjectValueProperty(
      regexp,
      "flags",
      core.hooks,
      core.realm,
    );
    if (flagsResult.error === "unsupported")
      return rejectUnsupportedExecution(core.realm);
    if (flagsResult.error !== "none")
      throw createRuntimeError(core.realm, "type");
    requireObjectCoercible(flagsResult.value, core.realm);
    if (toStringOrThrow(flagsResult.value, core).indexOf("g") < 0)
      throw createRuntimeError(core.realm, "type");
  }
  const result = invokeRegExpSymbol(
    regexp,
    "replace",
    [text, replacement],
    core,
  );
  return toStringOrThrow(result, core);
}

/** Typed `string.search(regexp)` backed by ECMAScript RegExp @@search. */
export function stringSearchRegExp(text: string, regexp: unknown): number {
  const core = ensureRegExpRealm();
  const result = invokeRegExpSymbol(regexp, "search", [text], core);
  return toNumberOrThrow(result, core);
}

/** Typed `string.split(regexp, limit?)` returning a native `string[]`. */
export function stringSplitRegExp(
  text: string,
  regexp: unknown,
  limit: number | undefined,
): string[] {
  const core = ensureRegExpRealm();
  installProgramArrayIntrinsics(core);
  const args: unknown[] = limit === undefined ? [text] : [text, limit];
  const raw = invokeRegExpSymbol(regexp, "split", args, core);
  const lengthRaw = readObjectValueProperty(
    raw,
    "length",
    core.hooks,
    core.realm,
  );
  const length = toNumberOrThrow(lengthRaw, core);
  const result: string[] = [];
  for (let i = 0; i < length; i++) {
    const item = readObjectValueProperty(
      raw,
      String(i),
      core.hooks,
      core.realm,
    );
    if (typeof item !== "string") throw createRuntimeError(core.realm, "type");
    result.push(item);
  }
  return result;
}
