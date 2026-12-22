import {
  parseJSONText,
  type JSONNode,
} from "@tint/foundation/text/json-syntax";
import { latin1Text } from "@tint/foundation/text/latin1";
import { createArrayObject } from "./arrays.ts";
import {
  createArray0,
  createArray1,
  createArray2,
  createArray3,
  createArray4,
  createArrayFromList,
  lengthOfArrayLike,
} from "./array-like.ts";
import { stringValue } from "./coercion.ts";
import { isCallableObject } from "./call.ts";
import {
  viewObjectValue,
  callObjectValue,
  isArrayValue,
  scriptSameValue,
} from "./values.ts";
import {
  createObject,
  createDataProperty,
  createParsedDataProperty,
  findParsedDataTransition,
  commitParsedDataTransition,
  getProperty,
  deleteProperty,
  ownKeys,
  getOwnProperty,
  type OrdinaryObject,
  type ObjectHooks,
} from "./operations.ts";
import { scriptPropertyKeyOrder, type ScriptPropertyKey } from "./symbols.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
interface ParseRecord {
  readonly key: string;
  readonly node: JSONNode;
  readonly value: unknown;
  readonly children: readonly ParseRecord[];
}

function requireJSONText(
  input: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): string {
  if (typeof input === "string") return input;
  const converted = stringValue(input, hooks, realm);
  if (converted.error === "unsupported")
    return rejectUnsupportedExecution(realm);
  if (converted.error !== "none") throw createRuntimeError(realm, "type");
  return converted.value;
}

const pow10 = [1, 10, 100, 1000, 10000, 100000, 1000000];
let parseLatin1Scratch: Uint8Array | undefined = undefined;

function getParseLatin1Scratch(): Uint8Array {
  const existing = parseLatin1Scratch;
  if (existing !== undefined) return existing;
  const created = new Uint8Array(256);
  parseLatin1Scratch = created;
  return created;
}

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

/** Fast path for a standalone JSON string literal (no surrounding whitespace,
 * exact closing quote at the end). Returns undefined to defer to the full
 * parser on any malformed input or trailing characters. */
export function tryParseJSONStringLiteral(source: string): string | undefined {
  const length = source.length;
  if (
    length < 2 ||
    source.charCodeAt(0) !== 34 ||
    source.charCodeAt(length - 1) !== 34
  )
    return undefined;
  const end = length - 1;
  let i = 1;
  for (; i < end; i++) {
    const c = source.charCodeAt(i);
    if (c < 32 || c === 34) return undefined;
    if (c === 92) break;
  }
  if (i === end) return source.slice(1, end);
  if (end <= 160) {
    // Fast single-allocation Latin-1 unescape path for short escaped strings.
    let latin1 = true;
    for (let k = 1; k < i; k++) {
      if (source.charCodeAt(k) > 0xff) {
        latin1 = false;
        break;
      }
    }
    if (latin1) {
      const bytes = getParseLatin1Scratch();
      let outLen = 0;
      for (let k = 1; k < i; k++) bytes[outLen++] = source.charCodeAt(k);
      let pos = i;
      while (pos < end) {
        const c = source.charCodeAt(pos);
        if (c < 32 || c === 34) return undefined;
        if (c > 0xff) {
          latin1 = false;
          break;
        }
        if (c === 92) {
          if (pos + 1 >= end) return undefined;
          const esc = source.charCodeAt(pos + 1);
          if (esc === 34) {
            bytes[outLen++] = 34;
            pos += 2;
          } else if (esc === 92) {
            bytes[outLen++] = 92;
            pos += 2;
          } else if (esc === 47) {
            bytes[outLen++] = 47;
            pos += 2;
          } else if (esc === 98) {
            bytes[outLen++] = 8;
            pos += 2;
          } else if (esc === 102) {
            bytes[outLen++] = 12;
            pos += 2;
          } else if (esc === 110) {
            bytes[outLen++] = 10;
            pos += 2;
          } else if (esc === 114) {
            bytes[outLen++] = 13;
            pos += 2;
          } else if (esc === 116) {
            bytes[outLen++] = 9;
            pos += 2;
          } else if (esc === 117) {
            if (pos + 5 >= end) return undefined;
            const h0 = hexNibble(source.charCodeAt(pos + 2)),
              h1 = hexNibble(source.charCodeAt(pos + 3)),
              h2 = hexNibble(source.charCodeAt(pos + 4)),
              h3 = hexNibble(source.charCodeAt(pos + 5));
            if ((h0 | h1 | h2 | h3) < 0) return undefined;
            const code = (h0 << 12) | (h1 << 8) | (h2 << 4) | h3;
            if (code > 0xff) {
              latin1 = false;
              break;
            }
            bytes[outLen++] = code;
            pos += 6;
          } else return undefined;
        } else {
          bytes[outLen++] = c;
          pos++;
        }
      }
      if (latin1) return latin1Text(bytes, 0, outLen);
    }
  }
  const pieces: string[] = [];
  let start = 1;
  while (i < end) {
    const c = source.charCodeAt(i);
    if (c < 32 || c === 34) return undefined;
    if (c === 92) {
      if (i + 1 >= end) return undefined;
      if (i > start) pieces.push(source.slice(start, i));
      const esc = source.charCodeAt(i + 1);
      if (esc === 34) {
        pieces.push('"');
        i += 2;
      } else if (esc === 92) {
        pieces.push("\\");
        i += 2;
      } else if (esc === 47) {
        pieces.push("/");
        i += 2;
      } else if (esc === 98) {
        pieces.push("\b");
        i += 2;
      } else if (esc === 102) {
        pieces.push("\f");
        i += 2;
      } else if (esc === 110) {
        pieces.push("\n");
        i += 2;
      } else if (esc === 114) {
        pieces.push("\r");
        i += 2;
      } else if (esc === 116) {
        pieces.push("\t");
        i += 2;
      } else if (esc === 117) {
        if (i + 5 >= end) return undefined;
        const h0 = hexNibble(source.charCodeAt(i + 2)),
          h1 = hexNibble(source.charCodeAt(i + 3)),
          h2 = hexNibble(source.charCodeAt(i + 4)),
          h3 = hexNibble(source.charCodeAt(i + 5));
        if ((h0 | h1 | h2 | h3) < 0) return undefined;
        pieces.push(
          String.fromCharCode((h0 << 12) | (h1 << 8) | (h2 << 4) | h3),
        );
        i += 6;
      } else return undefined;
      start = i;
    } else i++;
  }
  if (start < end) pieces.push(source.slice(start, end));
  if (pieces.length === 0) return "";
  if (pieces.length === 1) return pieces[0] ?? "";
  return pieces.join("");
}

interface DirectParseState {
  source: string;
  length: number;
  position: number;
  realm: ErrorRealm;
  hooks: ObjectHooks<unknown>;
}

let cachedDirectParseState: DirectParseState | undefined = undefined;
let directParseStateInUse = false;

function directSkipWhitespace(state: DirectParseState): void {
  const source = state.source;
  const length = state.length;
  let position = state.position;
  while (position < length) {
    const unit = source.charCodeAt(position);
    if (unit !== 32 && unit !== 9 && unit !== 10 && unit !== 13) break;
    position++;
  }
  state.position = position;
}

function directSyntaxError(state: DirectParseState): never {
  throw createRuntimeError(state.realm, "syntax");
}

function directParseString(state: DirectParseState): string {
  const source = state.source;
  const length = state.length;
  let position = state.position;
  if (source.charCodeAt(position) !== 34) directSyntaxError(state);
  position++;
  const begin = position;
  while (position < length) {
    const unit = source.charCodeAt(position);
    if (unit === 34) {
      state.position = position + 1;
      return source.slice(begin, position);
    }
    if (unit === 92 || unit < 32) break;
    position++;
  }
  const pieces: string[] = [];
  let start = begin;
  while (position < length) {
    const unit = source.charCodeAt(position++);
    if (unit === 34) {
      state.position = position;
      if (position - 1 > start) pieces.push(source.slice(start, position - 1));
      if (pieces.length === 0) return "";
      if (pieces.length === 1) return pieces[0] ?? "";
      return pieces.join("");
    }
    if (unit < 32) directSyntaxError(state);
    if (unit !== 92) continue;
    if (position - 1 > start) pieces.push(source.slice(start, position - 1));
    if (position >= length) directSyntaxError(state);
    const esc = source.charCodeAt(position++);
    if (esc === 34) pieces.push('"');
    else if (esc === 92) pieces.push("\\");
    else if (esc === 47) pieces.push("/");
    else if (esc === 98) pieces.push("\b");
    else if (esc === 102) pieces.push("\f");
    else if (esc === 110) pieces.push("\n");
    else if (esc === 114) pieces.push("\r");
    else if (esc === 116) pieces.push("\t");
    else if (esc === 117) {
      if (position + 4 > length) directSyntaxError(state);
      const h0 = hexNibble(source.charCodeAt(position)),
        h1 = hexNibble(source.charCodeAt(position + 1)),
        h2 = hexNibble(source.charCodeAt(position + 2)),
        h3 = hexNibble(source.charCodeAt(position + 3));
      if ((h0 | h1 | h2 | h3) < 0) directSyntaxError(state);
      position += 4;
      pieces.push(String.fromCharCode((h0 << 12) | (h1 << 8) | (h2 << 4) | h3));
    } else directSyntaxError(state);
    start = position;
  }
  directSyntaxError(state);
}

function directParseArray(
  state: DirectParseState,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const source = state.source;
  const realm = state.realm;
  state.position++;
  if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
  if (source.charCodeAt(state.position) === 93) {
    state.position++;
    return createArray0(realm);
  }
  const e0 = directParseValue(state);
  if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
  let sep = source.charCodeAt(state.position);
  if (sep === 93) {
    state.position++;
    return createArray1(e0, realm);
  }
  if (sep !== 44) directSyntaxError(state);
  state.position++;
  const e1 = directParseValue(state);
  if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
  sep = source.charCodeAt(state.position);
  if (sep === 93) {
    state.position++;
    return createArray2(e0, e1, realm);
  }
  if (sep !== 44) directSyntaxError(state);
  state.position++;
  const e2 = directParseValue(state);
  if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
  sep = source.charCodeAt(state.position);
  if (sep === 93) {
    state.position++;
    return createArray3(e0, e1, e2, realm);
  }
  if (sep !== 44) directSyntaxError(state);
  state.position++;
  const e3 = directParseValue(state);
  if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
  sep = source.charCodeAt(state.position);
  if (sep === 93) {
    state.position++;
    return createArray4(e0, e1, e2, e3, realm);
  }
  if (sep !== 44) directSyntaxError(state);
  state.position++;
  const elements: unknown[] = [e0, e1, e2, e3];
  while (true) {
    elements.push(directParseValue(state));
    if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
    const next = source.charCodeAt(state.position);
    if (next === 93) {
      state.position++;
      return createArrayFromList(
        elements,
        0,
        realm.arrayPrototype,
        realm,
        state.hooks,
      );
    }
    if (next !== 44) directSyntaxError(state);
    state.position++;
  }
}

function directParseObject(
  state: DirectParseState,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const source = state.source;
  const length = state.length;
  const hooks = state.hooks;
  state.position++;
  const object = createObject<ScriptPropertyKey, unknown>(
    state.realm.objectPrototype,
  );
  if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
  if (source.charCodeAt(state.position) === 125) {
    state.position++;
    return object;
  }
  while (true) {
    if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
    if (source.charCodeAt(state.position) === 34) {
      const begin = state.position + 1;
      let scan = begin;
      let simple = false;
      while (scan < length) {
        const unit = source.charCodeAt(scan);
        if (unit === 34) {
          simple = true;
          break;
        }
        if (unit === 92 || unit < 32) break;
        scan++;
      }
      if (simple) {
        state.position = scan + 1;
        const transition = findParsedDataTransition<ScriptPropertyKey, unknown>(
          object,
          source,
          begin,
          scan,
          hooks,
        );
        if (source.charCodeAt(state.position) <= 32)
          directSkipWhitespace(state);
        if (source.charCodeAt(state.position++) !== 58)
          directSyntaxError(state);
        const child = directParseValue(state);
        if (transition !== undefined) {
          commitParsedDataTransition<ScriptPropertyKey, unknown>(
            object,
            transition,
            child,
          );
        } else {
          createParsedDataProperty<ScriptPropertyKey, unknown>(
            object,
            source.slice(begin, scan),
            child,
            hooks,
          );
        }
        if (source.charCodeAt(state.position) <= 32)
          directSkipWhitespace(state);
        const next = source.charCodeAt(state.position);
        if (next === 125) {
          state.position++;
          return object;
        }
        if (next !== 44) directSyntaxError(state);
        state.position++;
        continue;
      }
    }
    const key = directParseString(state);
    if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
    if (source.charCodeAt(state.position++) !== 58) directSyntaxError(state);
    const child = directParseValue(state);
    createParsedDataProperty<ScriptPropertyKey, unknown>(
      object,
      key,
      child,
      hooks,
    );
    if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
    const next = source.charCodeAt(state.position);
    if (next === 125) {
      state.position++;
      return object;
    }
    if (next !== 44) directSyntaxError(state);
    state.position++;
  }
}

function directParseValue(state: DirectParseState): unknown {
  const source = state.source;
  const length = state.length;
  if (source.charCodeAt(state.position) <= 32) directSkipWhitespace(state);
  let position = state.position;
  const start = position;
  const first = source.charCodeAt(position);
  if (first === 34) return directParseString(state);
  if (first === 123) return directParseObject(state);
  if (first === 91) return directParseArray(state);
  if (
    first === 116 &&
    position + 4 <= length &&
    source.charCodeAt(position + 1) === 114 &&
    source.charCodeAt(position + 2) === 117 &&
    source.charCodeAt(position + 3) === 101
  ) {
    state.position = position + 4;
    return true;
  }
  if (
    first === 102 &&
    position + 5 <= length &&
    source.charCodeAt(position + 1) === 97 &&
    source.charCodeAt(position + 2) === 108 &&
    source.charCodeAt(position + 3) === 115 &&
    source.charCodeAt(position + 4) === 101
  ) {
    state.position = position + 5;
    return false;
  }
  if (
    first === 110 &&
    position + 4 <= length &&
    source.charCodeAt(position + 1) === 117 &&
    source.charCodeAt(position + 2) === 108 &&
    source.charCodeAt(position + 3) === 108
  ) {
    state.position = position + 4;
    return null;
  }
  const negative = first === 45;
  if (negative) position++;
  let intValue = 0;
  let totalDigits = 0;
  const head = source.charCodeAt(position);
  if (head === 48) {
    position++;
    totalDigits = 1;
  } else {
    if (head < 48 || head > 57) directSyntaxError(state);
    intValue = head - 48;
    totalDigits = 1;
    position++;
    while (position < length) {
      const c = source.charCodeAt(position);
      if (c < 48 || c > 57) break;
      if (totalDigits < 15) intValue = intValue * 10 + (c - 48);
      totalDigits++;
      position++;
    }
  }
  let fracDigits = 0;
  if (source.charCodeAt(position) === 46) {
    position++;
    const d0 = source.charCodeAt(position);
    if (d0 < 48 || d0 > 57) directSyntaxError(state);
    if (totalDigits < 15) intValue = intValue * 10 + (d0 - 48);
    totalDigits++;
    fracDigits = 1;
    position++;
    while (position < length) {
      const c = source.charCodeAt(position);
      if (c < 48 || c > 57) break;
      if (totalDigits < 15) intValue = intValue * 10 + (c - 48);
      totalDigits++;
      fracDigits++;
      position++;
    }
  }
  let hasExp = false;
  const exp = source.charCodeAt(position);
  if (exp === 101 || exp === 69) {
    hasExp = true;
    position++;
    const sign = source.charCodeAt(position);
    if (sign === 43 || sign === 45) position++;
    const e0 = source.charCodeAt(position);
    if (e0 < 48 || e0 > 57) directSyntaxError(state);
    position++;
    while (position < length) {
      const c = source.charCodeAt(position);
      if (c < 48 || c > 57) break;
      position++;
    }
  }
  state.position = position;
  if (!hasExp && totalDigits <= 15) {
    if (fracDigits === 0) return negative ? -intValue : intValue;
    if (fracDigits <= 6) {
      const scale = pow10[fracDigits];
      if (scale !== undefined) {
        const val = intValue / scale;
        return negative ? -val : val;
      }
    }
  }
  return Number(source.slice(start, position));
}

/** Direct recursive-descent JSON parser realizing realm objects/arrays with
 * zero JSONBuilder indirect dispatch, zero per-call closures, and fast
 * small-array/short-decimal paths. */
function parseJSONDirect(
  source: string,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): unknown {
  const ownsState = !directParseStateInUse;
  let state: DirectParseState;
  if (ownsState) {
    directParseStateInUse = true;
    if (cachedDirectParseState !== undefined) {
      state = cachedDirectParseState;
      state.source = source;
      state.length = source.length;
      state.position = 0;
      state.realm = realm;
      state.hooks = hooks;
    } else {
      state = { source, length: source.length, position: 0, realm, hooks };
      cachedDirectParseState = state;
    }
  } else {
    state = { source, length: source.length, position: 0, realm, hooks };
  }
  try {
    const result = directParseValue(state);
    directSkipWhitespace(state);
    if (state.position !== state.length) directSyntaxError(state);
    return result;
  } finally {
    if (ownsState) {
      state.source = "";
      directParseStateInUse = false;
    }
  }
}

/** Realize a JSON tree, retaining the original values for reviver source contexts. */
export function parseJSON(
  input: unknown,
  reviver: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): unknown {
  const source = requireJSONText(input, realm, hooks);
  // Without a callable reviver no source context is observable, so values are
  // realized directly during the parse instead of through a retained syntax
  // tree and record tree (which cost several objects per element). IsCallable
  // has no side effects, and partially built values from malformed text are
  // unobservable garbage.
  if (
    reviver === undefined ||
    reviver === null ||
    !isCallableObject<ScriptPropertyKey, unknown>(
      viewObjectValue(reviver, realm.objectPrototype),
    )
  ) {
    const fastString = tryParseJSONStringLiteral(source);
    if (fastString !== undefined) return fastString;
    return parseJSONDirect(source, realm, hooks);
  }
  const parsed = parseJSONText(source),
    rootNode = parsed.node;
  if (rootNode === undefined) throw createRuntimeError(realm, "syntax");
  function realize(node: JSONNode, key: string): ParseRecord {
    const children: ParseRecord[] = [];
    let value: unknown = undefined;
    if (node.kind === "null") value = null;
    else if (node.kind === "boolean") value = node.value;
    else if (node.kind === "string") value = node.value;
    else if (node.kind === "number") value = Number(node.text);
    else {
      const object =
        node.kind === "array"
          ? createArrayObject<ScriptPropertyKey, unknown>(
              node.elements.length,
              realm.arrayPrototype,
              realm.arrayHooks,
              hooks,
            )
          : createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
      if (node.kind === "array") {
        for (let i = 0; i < node.elements.length; i++) {
          const childNode = node.elements[i];
          if (childNode === undefined) throw "JSON_ELEMENT_INVARIANT";
          const child = realize(childNode, String(i));
          children.push(child);
          createDataProperty<ScriptPropertyKey, unknown>(
            object,
            child.key,
            child.value,
            hooks,
          );
        }
      } else {
        for (const entry of node.entries) {
          if (entry === undefined) throw "JSON_ENTRY_INVARIANT";
          const child = realize(entry.value, entry.key);
          children.push(child);
          createDataProperty<ScriptPropertyKey, unknown>(
            object,
            child.key,
            child.value,
            hooks,
          );
        }
      }
      value = object;
    }
    return { key, node, value, children };
  }
  // Only reached with a callable reviver: records retain source contexts.
  const rootRecord = realize(rootNode, "");
  function internalize(
    holder: OrdinaryObject<ScriptPropertyKey, unknown>,
    key: string,
    record: ParseRecord | undefined,
  ): unknown {
    const value = getProperty<ScriptPropertyKey, unknown>(
      holder,
      key,
      holder,
      hooks,
    );
    const context = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    const matched =
      record !== undefined && scriptSameValue(record.value, value);
    const object = viewObjectValue(value, realm.objectPrototype);
    if (matched && record !== undefined && object === undefined)
      createDataProperty<ScriptPropertyKey, unknown>(
        context,
        "source",
        source.slice(record.node.start, record.node.end),
        hooks,
      );
    if (object !== undefined) {
      const target = object;
      const children: readonly ParseRecord[] =
        matched && record !== undefined ? record.children : [];
      function visit(name: string): void {
        let child: ParseRecord | undefined = undefined;
        for (let i = children.length - 1; i >= 0; i--) {
          const candidate = children[i];
          if (candidate !== undefined && candidate.key === name) {
            child = candidate;
            break;
          }
        }
        const replacement = internalize(target, name, child);
        if (replacement === undefined)
          deleteProperty<ScriptPropertyKey, unknown>(target, name);
        else
          createDataProperty<ScriptPropertyKey, unknown>(
            target,
            name,
            replacement,
            hooks,
          );
      }
      if (isArrayValue(value, realm)) {
        const length = lengthOfArrayLike(object, realm, hooks);
        for (let i = 0; i < length; i++) visit(String(i));
      } else {
        const keys: string[] = [];
        for (const name of ownKeys<ScriptPropertyKey, unknown>(
          object,
          (key): number => scriptPropertyKeyOrder(key),
        )) {
          if (typeof name !== "string") continue;
          const descriptor = getOwnProperty<ScriptPropertyKey, unknown>(
            object,
            name,
          );
          if (descriptor !== undefined && descriptor.enumerable)
            keys.push(name);
        }
        for (const name of keys) {
          if (name === undefined) throw "JSON_KEY_INVARIANT";
          visit(name);
        }
      }
    }
    const result = callObjectValue(
      reviver,
      holder,
      [key, value, context],
      realm.objectPrototype,
    );
    if (result.error !== "none") throw createRuntimeError(realm, "type");
    return result.value;
  }
  const holder = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    holder,
    "",
    rootRecord.value,
    hooks,
  );
  return internalize(holder, "", rootRecord);
}
