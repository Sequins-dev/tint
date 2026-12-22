import {
  REGEXP_CAPTURE_NONE,
  executeRegExp,
  executeRegExpInto,
} from "@tint/foundation/regexp/engine";
import type { NamedCapture } from "@tint/foundation/regexp/syntax";
import {
  getOwnProperty,
  getProperty,
  type OrdinaryObject,
  type ObjectHooks,
} from "./operations.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
import { viewObjectValue } from "./values.ts";
import { toObjectValue } from "./boxing.ts";
import { lengthOfArrayLike } from "./array-like.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import {
  updateRegExpLegacyStateFromCaptures,
  invalidateRegExpLegacyState,
} from "./regexp-legacy-state.ts";
import {
  borrowRegExpScratch,
  releaseRegExpScratch,
  regexpString,
  regexpInteger,
  regexpLength,
  regexpExec,
  setRegExpLastIndex,
  advanceStringIndex,
  unmodifiedBuiltInRegExp,
} from "./regexp-runtime.ts";
import { latin1Text } from "@tint/foundation/text/latin1";
import { substituteMatch } from "./substitution.ts";

interface ReplaceBufferState {
  buf: Uint8Array;
  bufLen: number;
  useBuf: boolean;
  pieces: string[] | undefined;
}

let replaceScratchBuf: Uint8Array | undefined = undefined;
let replaceScratchInUse = false;

function getReplaceScratchBuf(minCap: number): Uint8Array {
  const existing = replaceScratchBuf;
  if (existing !== undefined && existing.length >= minCap) return existing;
  let cap = existing !== undefined ? existing.length : 16384;
  while (cap < minCap) cap *= 2;
  const created = new Uint8Array(cap);
  replaceScratchBuf = created;
  return created;
}

function flushReplaceStateBuf(state: ReplaceBufferState): string[] {
  let target = state.pieces;
  if (target === undefined) {
    target = [];
    state.pieces = target;
  }
  if (state.bufLen > 0) {
    target.push(latin1Text(state.buf, 0, state.bufLen));
    state.bufLen = 0;
  }
  state.useBuf = false;
  return target;
}

function appendReplaceSlice(
  state: ReplaceBufferState,
  source: string,
  from: number,
  to: number,
  ownsBuf: boolean,
): void {
  const len = to - from;
  if (len <= 0) return;
  if (state.useBuf) {
    let buf = state.buf;
    const bufLen = state.bufLen;
    const needed = bufLen + len;
    if (needed > buf.length) {
      let cap = buf.length;
      while (cap < needed) cap *= 2;
      const grown = new Uint8Array(cap);
      if (bufLen > 0) grown.set(buf.subarray(0, bufLen));
      buf = grown;
      state.buf = grown;
      if (ownsBuf) replaceScratchBuf = grown;
    }
    let p = bufLen;
    for (let i = from; i < to; i++) {
      const c = source.charCodeAt(i);
      if (c > 0xff) {
        flushReplaceStateBuf(state).push(source.slice(from, to));
        return;
      }
      buf[p++] = c;
    }
    state.bufLen = p;
    return;
  }
  let target = state.pieces;
  if (target === undefined) {
    target = [];
    state.pieces = target;
  }
  target.push(source.slice(from, to));
}

function readNamedCaptureFromScratch(
  names: readonly NamedCapture[],
  captures: Uint32Array,
  input: string,
  name: string,
): string | undefined {
  for (let i = 0; i < names.length; i++) {
    const entry = names[i];
    if (entry === undefined || entry.name !== name) continue;
    const from = captures[entry.capture * 2] ?? REGEXP_CAPTURE_NONE;
    const to = captures[entry.capture * 2 + 1] ?? REGEXP_CAPTURE_NONE;
    if (from !== REGEXP_CAPTURE_NONE && to !== REGEXP_CAPTURE_NONE)
      return input.slice(from, to);
  }
  return undefined;
}

type CompiledReplacementPart =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "match" }
  | { readonly kind: "before" }
  | { readonly kind: "after" }
  | { readonly kind: "capture"; readonly index: number }
  | { readonly kind: "named"; readonly name: string };

function compileReplacementTemplate(
  template: string,
  captureCount: number,
  hasNamed: boolean,
): readonly CompiledReplacementPart[] {
  const parts: CompiledReplacementPart[] = [];
  let literal = 0;
  let i = 0;
  while (i < template.length) {
    if (template.charCodeAt(i) !== 36 /* $ */ || i + 1 === template.length) {
      i++;
      continue;
    }
    const next = template.charCodeAt(i + 1);
    let part: CompiledReplacementPart | undefined;
    let consumed = 2;
    if (next === 36 /* $ */) part = { kind: "literal", text: "$" };
    else if (next === 38 /* & */) part = { kind: "match" };
    else if (next === 96 /* ` */) part = { kind: "before" };
    else if (next === 39 /* ' */) part = { kind: "after" };
    else if (next === 60 /* < */ && hasNamed) {
      const end = template.indexOf(">", i + 2);
      if (end >= 0) {
        if (literal < i)
          parts.push({ kind: "literal", text: template.slice(literal, i) });
        parts.push({ kind: "named", name: template.slice(i + 2, end) });
        i = end + 1;
        literal = i;
        continue;
      }
    } else {
      let capture = next - 48;
      if (capture >= 0 && capture <= 9) {
        const second =
          i + 2 < template.length ? template.charCodeAt(i + 2) - 48 : -1;
        if (
          second >= 0 &&
          second <= 9 &&
          capture * 10 + second > 0 &&
          capture * 10 + second <= captureCount
        ) {
          capture = capture * 10 + second;
          consumed = 3;
        }
        if (capture !== 0 && capture <= captureCount)
          part = { kind: "capture", index: capture };
      }
    }
    if (part === undefined) {
      i++;
      continue;
    }
    if (literal < i)
      parts.push({ kind: "literal", text: template.slice(literal, i) });
    parts.push(part);
    i += consumed;
    literal = i;
  }
  if (literal < template.length)
    parts.push({ kind: "literal", text: template.slice(literal) });
  return parts;
}

/** Fast path for unmodified built-in RegExp + string template: executes the
 * matcher directly without materializing per-match Array objects and joins the
 * output pieces once in O(n). */
function tryFastReplaceRegExp(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  input: string,
  template: string,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): string | undefined {
  const data = unmodifiedBuiltInRegExp(object, realm);
  if (data === undefined || data.program === undefined) return undefined;
  const program = data.program;
  const global = data.flags.global;
  const sticky = data.flags.sticky;
  const unicode = data.flags.unicode || data.flags.unicodeSets;
  const updates = global || sticky;
  let start = 0;
  if (!global && sticky) {
    const desc = getOwnProperty<ScriptPropertyKey, unknown>(
      object,
      "lastIndex",
    );
    const raw = desc === undefined ? undefined : desc.value;
    if (typeof raw !== "number") return undefined;
    start = raw > 0 ? Math.min(Math.floor(raw), 9007199254740991) : 0;
  }
  if (start > input.length) {
    if (updates) setRegExpLastIndex(object, 0, realm, hooks);
    return input;
  }
  const hasDollar = template.indexOf("$") >= 0;
  const hasNamed = program.names.length > 0;
  const templateParts = hasDollar
    ? compileReplacementTemplate(template, program.captures, hasNamed)
    : undefined;
  const scratch = borrowRegExpScratch(realm);
  const trackLegacy = data.legacyState === realm.regexpLegacyState;
  const ownsBuf = !replaceScratchInUse;
  if (ownsBuf) replaceScratchInUse = true;
  const state: ReplaceBufferState = {
    buf: ownsBuf
      ? getReplaceScratchBuf(Math.max(16384, input.length + 256))
      : new Uint8Array(0),
    bufLen: 0,
    useBuf: ownsBuf,
    pieces: undefined,
  };
  let next = 0;
  let hadMatch = false;
  let lastEnd = 0;

  while (start <= input.length) {
    const kind = executeRegExpInto(
      program,
      input,
      start,
      sticky,
      realm.regexpMaxSteps,
      scratch,
    );
    if (kind === "limit" || kind === "invalid") {
      if (ownsBuf) replaceScratchInUse = false;
      releaseRegExpScratch(realm, scratch);
      if (updates) setRegExpLastIndex(object, start, realm, hooks);
      return rejectUnsupportedExecution(realm);
    }
    if (kind === "no-match") break;
    const position = scratch.matchStart;
    const end = scratch.matchEnd;
    const matchCaptures = scratch.resultCaptures;
    hadMatch = true;
    lastEnd = end;
    if (trackLegacy) {
      if (data.legacyEnabled)
        updateRegExpLegacyStateFromCaptures(
          realm.regexpLegacyState,
          input,
          position,
          end,
          program.captures,
          matchCaptures,
        );
      else invalidateRegExpLegacyState(realm.regexpLegacyState);
    }
    if (position > next)
      appendReplaceSlice(state, input, next, position, ownsBuf);
    if (templateParts === undefined) {
      if (template.length > 0)
        appendReplaceSlice(state, template, 0, template.length, ownsBuf);
    } else {
      for (let i = 0; i < templateParts.length; i++) {
        const part = templateParts[i];
        if (part === undefined) continue;
        if (part.kind === "literal") {
          appendReplaceSlice(state, part.text, 0, part.text.length, ownsBuf);
        } else if (part.kind === "capture") {
          const from = matchCaptures[part.index * 2] ?? REGEXP_CAPTURE_NONE;
          const to = matchCaptures[part.index * 2 + 1] ?? REGEXP_CAPTURE_NONE;
          if (
            from !== REGEXP_CAPTURE_NONE &&
            to !== REGEXP_CAPTURE_NONE &&
            to > from
          )
            appendReplaceSlice(state, input, from, to, ownsBuf);
        } else if (part.kind === "match") {
          if (end > position)
            appendReplaceSlice(state, input, position, end, ownsBuf);
        } else if (part.kind === "before") {
          if (position > 0)
            appendReplaceSlice(state, input, 0, position, ownsBuf);
        } else if (part.kind === "after") {
          if (end < input.length)
            appendReplaceSlice(state, input, end, input.length, ownsBuf);
        } else {
          const named = readNamedCaptureFromScratch(
            program.names,
            matchCaptures,
            input,
            part.name,
          );
          if (named !== undefined && named.length > 0)
            appendReplaceSlice(state, named, 0, named.length, ownsBuf);
        }
      }
    }
    next = end;
    if (!global) break;
    start = end === position ? advanceStringIndex(input, end, unicode) : end;
  }
  releaseRegExpScratch(realm, scratch);
  let out: string;
  if (!hadMatch) {
    out = input;
  } else {
    if (next < input.length)
      appendReplaceSlice(state, input, next, input.length, ownsBuf);
    if (state.useBuf) {
      out = state.bufLen === 0 ? "" : latin1Text(state.buf, 0, state.bufLen);
    } else {
      const pieces = state.pieces;
      if (pieces === undefined || pieces.length === 0) {
        out = "";
      } else if (pieces.length === 1) {
        out = pieces[0] ?? "";
      } else {
        out = pieces.join("");
      }
    }
  }
  if (ownsBuf) replaceScratchInUse = false;
  if (global) setRegExpLastIndex(object, 0, realm, hooks);
  else if (sticky)
    setRegExpLastIndex(object, hadMatch ? lastEnd : 0, realm, hooks);
  return out;
}

/** Collect all exec results before observable replacement callbacks. */
export function replaceRegExp(
  receiver: unknown,
  value: unknown,
  replacer: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): string {
  const object = viewObjectValue(receiver, realm.objectPrototype);
  if (object === undefined) throw createRuntimeError(realm, "type");
  const input = regexpString(value, realm, hooks);
  const callable = viewObjectValue(replacer, realm.objectPrototype);
  const functional =
    callable !== undefined &&
    callable.internalRareSlots?.internalCall !== undefined;
  const template = functional ? "" : regexpString(replacer, realm, hooks);
  if (!functional) {
    const fast = tryFastReplaceRegExp(object, input, template, realm, hooks);
    if (fast !== undefined) return fast;
  } else {
    // Fast no-match bypass for unmodified built-in RegExp + function replacer:
    // avoids flags getter, exec property lookup, and result-array overhead.
    const data = unmodifiedBuiltInRegExp(object, realm);
    if (data !== undefined && data.program !== undefined) {
      const program = data.program;
      const fastGlobal = data.flags.global;
      const fastSticky = data.flags.sticky;
      const fastUpdates = fastGlobal || fastSticky;
      let fastStart = 0;
      let canProbe = true;
      if (!fastGlobal && fastSticky) {
        const desc = getOwnProperty<ScriptPropertyKey, unknown>(
          object,
          "lastIndex",
        );
        const raw = desc === undefined ? undefined : desc.value;
        if (typeof raw !== "number") canProbe = false;
        else
          fastStart = raw > 0 ? Math.min(Math.floor(raw), 9007199254740991) : 0;
      }
      if (canProbe) {
        if (fastStart > input.length) {
          if (fastUpdates) setRegExpLastIndex(object, 0, realm, hooks);
          return input;
        }
        const probe = executeRegExp(
          program,
          input,
          fastStart,
          fastSticky,
          realm.regexpMaxSteps,
        );
        if (probe.kind === "no-match") {
          if (fastUpdates) setRegExpLastIndex(object, 0, realm, hooks);
          return input;
        }
      }
    }
  }
  const flags = regexpString(
    getProperty<ScriptPropertyKey, unknown>(object, "flags", object, hooks),
    realm,
    hooks,
  );
  const global = flags.indexOf("g") >= 0;
  const unicode = flags.indexOf("u") >= 0 || flags.indexOf("v") >= 0;
  if (global) setRegExpLastIndex(object, 0, realm, hooks);
  const results: OrdinaryObject<ScriptPropertyKey, unknown>[] = [];
  while (true) {
    const result = regexpExec(object, input, realm, hooks);
    if (result === null) break;
    results.push(result);
    if (!global) break;
    const matched = regexpString(
      getProperty<ScriptPropertyKey, unknown>(result, "0", result, hooks),
      realm,
      hooks,
    );
    if (matched === "") {
      const index = regexpLength(
        getProperty<ScriptPropertyKey, unknown>(
          object,
          "lastIndex",
          object,
          hooks,
        ),
        realm,
        hooks,
      );
      setRegExpLastIndex(
        object,
        advanceStringIndex(input, index, unicode),
        realm,
        hooks,
      );
    }
  }
  if (results.length === 0) return input;
  const pieces: string[] = [];
  let next = 0;
  for (let resultIndex = 0; resultIndex < results.length; resultIndex++) {
    const result = results[resultIndex];
    if (result === undefined) throw "REGEXP_RESULT_INVARIANT";
    const count = Math.max(lengthOfArrayLike(result, realm, hooks) - 1, 0);
    const matched = regexpString(
      getProperty<ScriptPropertyKey, unknown>(result, "0", result, hooks),
      realm,
      hooks,
    );
    const position = Math.min(
      Math.max(
        regexpInteger(
          getProperty<ScriptPropertyKey, unknown>(
            result,
            "index",
            result,
            hooks,
          ),
          realm,
          hooks,
        ),
        0,
      ),
      input.length,
    );
    const captures: (string | undefined)[] = [];
    for (let i = 1; i <= count; i++) {
      const capture = getProperty<ScriptPropertyKey, unknown>(
        result,
        String(i),
        result,
        hooks,
      );
      captures.push(
        capture === undefined ? undefined : regexpString(capture, realm, hooks),
      );
    }
    const groups = getProperty<ScriptPropertyKey, unknown>(
      result,
      "groups",
      result,
      hooks,
    );
    let replacement: string;
    if (functional) {
      const args: unknown[] = [matched];
      for (const capture of captures) args.push(capture);
      args.push(position);
      args.push(input);
      if (groups !== undefined) args.push(groups);
      replacement = regexpString(
        hooks.call(replacer, undefined, args),
        realm,
        hooks,
      );
    } else {
      const named =
        groups === undefined ? undefined : toObjectValue(groups, realm, hooks);
      let readNamed: ((name: string) => string | undefined) | undefined =
        undefined;
      if (named !== undefined) {
        readNamed = (name): string | undefined => {
          const capture = getProperty<ScriptPropertyKey, unknown>(
            named,
            name,
            named,
            hooks,
          );
          return capture === undefined
            ? undefined
            : regexpString(capture, realm, hooks);
        };
      }
      replacement = substituteMatch(
        matched,
        input,
        position,
        captures,
        readNamed,
        template,
      );
    }
    if (position >= next) {
      if (position > next) pieces.push(input.slice(next, position));
      if (replacement.length > 0) pieces.push(replacement);
      next = position + matched.length;
    }
  }
  if (next < input.length) pieces.push(input.slice(next));
  if (pieces.length === 0) return "";
  if (pieces.length === 1) return pieces[0] ?? "";
  return pieces.join("");
}
