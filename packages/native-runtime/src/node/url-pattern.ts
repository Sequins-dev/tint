// WHATWG URL Pattern Standard implementation (ECMA-429 WinterTC).
// Self-contained portable TypeScript using only standard URL and RegExp APIs.

const kSpecialSchemes = new Map<string, string>([
  ["http", "80"],
  ["https", "443"],
  ["ws", "80"],
  ["wss", "443"],
  ["ftp", "21"],
  ["file", ""],
]);

type ComponentName =
  | "protocol"
  | "username"
  | "password"
  | "hostname"
  | "port"
  | "pathname"
  | "search"
  | "hash";

export interface URLPatternInit {
  protocol?: string;
  username?: string;
  password?: string;
  hostname?: string;
  port?: string;
  pathname?: string;
  search?: string;
  hash?: string;
  baseURL?: string;
}

export interface URLPatternOptions {
  ignoreCase?: boolean;
}

export interface URLPatternComponentResult {
  input: string;
  groups: Record<string, string | undefined>;
}

export interface URLPatternResult {
  inputs: (string | URLPatternInit)[];
  protocol: URLPatternComponentResult;
  username: URLPatternComponentResult;
  password: URLPatternComponentResult;
  hostname: URLPatternComponentResult;
  port: URLPatternComponentResult;
  pathname: URLPatternComponentResult;
  search: URLPatternComponentResult;
  hash: URLPatternComponentResult;
}

type TokenType =
  | "open"
  | "close"
  | "regexp"
  | "name"
  | "char"
  | "escaped-char"
  | "other-modifier"
  | "asterisk"
  | "end"
  | "invalid-char";

interface Token {
  readonly type: TokenType;
  readonly index: number;
  readonly value: string;
}

type PartType = "fixed-text" | "regexp" | "segment-wildcard" | "full-wildcard";

type PartModifier = "none" | "optional" | "zero-or-more" | "one-or-more";

interface Part {
  readonly type: PartType;
  readonly value: string;
  readonly modifier: PartModifier;
  readonly name: string;
  readonly prefix: string;
  readonly suffix: string;
}

interface PatternOptions {
  readonly delimiterCodePoint: string;
  readonly prefixCodePoint: string;
  readonly ignoreCase: boolean;
}

interface CompiledComponent {
  readonly patternString: string;
  readonly regex: RegExp;
  readonly groupNameList: readonly string[];
  readonly parts: readonly Part[];
  readonly hasRegExpGroups: boolean;
}

const kDefaultOptions: PatternOptions = {
  delimiterCodePoint: "",
  prefixCodePoint: "",
  ignoreCase: false,
};

const kHostnameOptions: PatternOptions = {
  delimiterCodePoint: ".",
  prefixCodePoint: "",
  ignoreCase: false,
};

const kPathnameOptions: PatternOptions = {
  delimiterCodePoint: "/",
  prefixCodePoint: "/",
  ignoreCase: false,
};

const kIdentifierStartRe = /^[$_\p{ID_Start}]$/u;
const kIdentifierPartRe = /^[$_\p{ID_Continue}\u200C\u200D]$/u;

function isIdentifierStart(ch: string): boolean {
  if (ch.length === 0) return false;
  const code = ch.charCodeAt(0);
  if (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x24 ||
    code === 0x5f
  ) {
    return true;
  }
  if (code < 0x80) return false;
  return kIdentifierStartRe.test(ch);
}

function isIdentifierPart(ch: string): boolean {
  if (ch.length === 0) return false;
  const code = ch.charCodeAt(0);
  if (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x24 ||
    code === 0x5f
  ) {
    return true;
  }
  if (code < 0x80) return false;
  return kIdentifierPartRe.test(ch);
}

function isAsciiHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

function codePointAtPos(
  input: string,
  index: number,
): { readonly ch: string; readonly nextIndex: number } {
  const cp = input.codePointAt(index);
  if (cp === undefined) return { ch: "", nextIndex: index };
  const ch = String.fromCodePoint(cp);
  return { ch, nextIndex: index + ch.length };
}

function tokenize(input: string, policy: "strict" | "lenient"): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  const failOrInvalid = (tokenIndex: number, ch: string, msg: string): void => {
    if (policy === "strict") {
      throw new TypeError(msg);
    }
    tokens.push({ type: "invalid-char", index: tokenIndex, value: ch });
  };

  while (index < input.length) {
    const startIndex = index;
    const { ch, nextIndex } = codePointAtPos(input, index);

    if (ch === "*") {
      tokens.push({ type: "asterisk", index: startIndex, value: "*" });
      index = nextIndex;
      continue;
    }
    if (ch === "+" || ch === "?") {
      tokens.push({ type: "other-modifier", index: startIndex, value: ch });
      index = nextIndex;
      continue;
    }
    if (ch === "\\") {
      if (nextIndex >= input.length) {
        failOrInvalid(
          startIndex,
          ch,
          "Invalid URLPattern: trailing backslash escape",
        );
        index = nextIndex;
        continue;
      }
      const esc = codePointAtPos(input, nextIndex);
      tokens.push({
        type: "escaped-char",
        index: startIndex,
        value: esc.ch,
      });
      index = esc.nextIndex;
      continue;
    }
    if (ch === "{") {
      tokens.push({ type: "open", index: startIndex, value: "{" });
      index = nextIndex;
      continue;
    }
    if (ch === "}") {
      tokens.push({ type: "close", index: startIndex, value: "}" });
      index = nextIndex;
      continue;
    }
    if (ch === ":") {
      let namePos = nextIndex;
      let name = "";
      while (namePos < input.length) {
        const cur = codePointAtPos(input, namePos);
        const valid =
          name.length === 0
            ? isIdentifierStart(cur.ch)
            : isIdentifierPart(cur.ch);
        if (!valid) break;
        name += cur.ch;
        namePos = cur.nextIndex;
      }
      if (name.length === 0) {
        failOrInvalid(
          startIndex,
          ch,
          "Invalid URLPattern: empty named group after ':'",
        );
        index = nextIndex;
        continue;
      }
      tokens.push({ type: "name", index: startIndex, value: name });
      index = namePos;
      continue;
    }
    if (ch === "(") {
      let depth = 1;
      let regexpPos = nextIndex;
      let error = false;
      while (regexpPos < input.length) {
        const cur = codePointAtPos(input, regexpPos);
        const cp = cur.ch.codePointAt(0) ?? 0;
        if (cp > 0x7f) {
          error = true;
          break;
        }
        if (regexpPos === nextIndex && cur.ch === "?") {
          error = true;
          break;
        }
        if (cur.ch === "\\") {
          if (cur.nextIndex >= input.length) {
            error = true;
            break;
          }
          const esc = codePointAtPos(input, cur.nextIndex);
          const escCp = esc.ch.codePointAt(0) ?? 0;
          if (escCp > 0x7f) {
            error = true;
            break;
          }
          regexpPos = esc.nextIndex;
          continue;
        }
        if (cur.ch === ")") {
          depth--;
          if (depth === 0) {
            regexpPos = cur.nextIndex;
            break;
          }
        } else if (cur.ch === "(") {
          depth++;
          if (cur.nextIndex >= input.length) {
            error = true;
            break;
          }
          const after = codePointAtPos(input, cur.nextIndex);
          if (after.ch !== "?") {
            error = true;
            break;
          }
        }
        regexpPos = cur.nextIndex;
      }
      if (error || depth !== 0) {
        failOrInvalid(
          startIndex,
          ch,
          "Invalid URLPattern: malformed regexp group",
        );
        index = nextIndex;
        continue;
      }
      const value = input.slice(nextIndex, regexpPos - 1);
      if (value.length === 0) {
        failOrInvalid(startIndex, ch, "Invalid URLPattern: empty regexp group");
        index = nextIndex;
        continue;
      }
      tokens.push({ type: "regexp", index: startIndex, value });
      index = regexpPos;
      continue;
    }

    tokens.push({ type: "char", index: startIndex, value: ch });
    index = nextIndex;
  }

  tokens.push({ type: "end", index, value: "" });
  return tokens;
}

function escapeRegExpString(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (
      ch === "." ||
      ch === "+" ||
      ch === "*" ||
      ch === "?" ||
      ch === "^" ||
      ch === "$" ||
      ch === "{" ||
      ch === "}" ||
      ch === "(" ||
      ch === ")" ||
      ch === "[" ||
      ch === "]" ||
      ch === "|" ||
      ch === "/" ||
      ch === "\\"
    ) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function escapePatternString(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (
      ch === "+" ||
      ch === "*" ||
      ch === "?" ||
      ch === ":" ||
      ch === "{" ||
      ch === "}" ||
      ch === "(" ||
      ch === ")" ||
      ch === "\\"
    ) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function generateSegmentWildcardRegexp(options: PatternOptions): string {
  return "[^" + escapeRegExpString(options.delimiterCodePoint) + "]+?";
}

const kFullWildcardRegexp = ".*";

function parsePatternString(
  input: string,
  options: PatternOptions,
  encodingCallback: (value: string) => string,
): Part[] {
  const tokens = tokenize(input, "strict");
  const partList: Part[] = [];
  const seenNames = new Set<string>();
  let index = 0;
  let pendingFixedValue = "";
  let nextNumericName = 0;
  const segmentWildcardRegexp = generateSegmentWildcardRegexp(options);

  const tryConsumeToken = (type: TokenType): Token | null => {
    const tok = tokens[index];
    if (tok !== undefined && tok.type === type) {
      index++;
      return tok;
    }
    return null;
  };

  const tryConsumeModifierToken = (): Token | null => {
    const t = tryConsumeToken("other-modifier");
    if (t !== null) return t;
    return tryConsumeToken("asterisk");
  };

  const tryConsumeRegexpOrWildcardToken = (
    nameToken: Token | null,
  ): Token | null => {
    const t = tryConsumeToken("regexp");
    if (t !== null) return t;
    if (nameToken === null) {
      return tryConsumeToken("asterisk");
    }
    return null;
  };

  const consumeText = (): string => {
    let result = "";
    for (;;) {
      const t = tryConsumeToken("char") ?? tryConsumeToken("escaped-char");
      if (t === null) break;
      result += t.value;
    }
    return result;
  };

  const maybeAddPartFromPendingFixedValue = (): void => {
    if (pendingFixedValue.length === 0) return;
    const encoded = encodingCallback(pendingFixedValue);
    pendingFixedValue = "";
    partList.push({
      type: "fixed-text",
      value: encoded,
      modifier: "none",
      name: "",
      prefix: "",
      suffix: "",
    });
  };

  const convertModifierToPartModifier = (tok: Token | null): PartModifier => {
    if (tok === null) return "none";
    if (tok.value === "?") return "optional";
    if (tok.value === "*") return "zero-or-more";
    if (tok.value === "+") return "one-or-more";
    return "none";
  };

  const addPart = (
    prefix: string,
    nameToken: Token | null,
    regexpOrWildcardToken: Token | null,
    suffix: string,
    modifierToken: Token | null,
  ): void => {
    const modifier = convertModifierToPartModifier(modifierToken);

    if (
      nameToken === null &&
      regexpOrWildcardToken === null &&
      modifier === "none"
    ) {
      pendingFixedValue += prefix;
      return;
    }

    maybeAddPartFromPendingFixedValue();

    if (nameToken === null && regexpOrWildcardToken === null) {
      if (prefix.length === 0) return;
      const encoded = encodingCallback(prefix);
      partList.push({
        type: "fixed-text",
        value: encoded,
        modifier,
        name: "",
        prefix: "",
        suffix: "",
      });
      return;
    }

    let regexpValue = "";
    if (regexpOrWildcardToken === null) {
      regexpValue = segmentWildcardRegexp;
    } else if (regexpOrWildcardToken.type === "asterisk") {
      regexpValue = kFullWildcardRegexp;
    } else {
      regexpValue = regexpOrWildcardToken.value;
    }

    let type: PartType = "regexp";
    if (regexpValue === segmentWildcardRegexp) {
      type = "segment-wildcard";
      regexpValue = "";
    } else if (regexpValue === kFullWildcardRegexp) {
      type = "full-wildcard";
      regexpValue = "";
    }

    let name = "";
    if (nameToken !== null) {
      name = nameToken.value;
    } else if (regexpOrWildcardToken !== null) {
      name = String(nextNumericName++);
    }
    if (seenNames.has(name)) {
      throw new TypeError(
        "Invalid URLPattern: duplicate group name '" + name + "'",
      );
    }
    seenNames.add(name);

    const encodedPrefix = encodingCallback(prefix);
    const encodedSuffix = encodingCallback(suffix);
    partList.push({
      type,
      value: regexpValue,
      modifier,
      name,
      prefix: encodedPrefix,
      suffix: encodedSuffix,
    });
  };

  while (index < tokens.length) {
    const charToken = tryConsumeToken("char");
    let nameToken = tryConsumeToken("name");
    let regexpOrWildcardToken = tryConsumeRegexpOrWildcardToken(nameToken);

    if (nameToken !== null || regexpOrWildcardToken !== null) {
      let prefix = "";
      if (charToken !== null) prefix = charToken.value;
      if (prefix !== "" && prefix !== options.prefixCodePoint) {
        pendingFixedValue += prefix;
        prefix = "";
      }
      maybeAddPartFromPendingFixedValue();
      const modifierToken = tryConsumeModifierToken();
      addPart(prefix, nameToken, regexpOrWildcardToken, "", modifierToken);
      continue;
    }

    const fixedToken = charToken ?? tryConsumeToken("escaped-char");
    if (fixedToken !== null) {
      pendingFixedValue += fixedToken.value;
      continue;
    }

    const openToken = tryConsumeToken("open");
    if (openToken !== null) {
      const prefix = consumeText();
      nameToken = tryConsumeToken("name");
      regexpOrWildcardToken = tryConsumeRegexpOrWildcardToken(nameToken);
      const suffix = consumeText();
      if (tryConsumeToken("close") === null) {
        throw new TypeError("Invalid URLPattern: unclosed '{'");
      }
      const modifierToken = tryConsumeModifierToken();
      addPart(prefix, nameToken, regexpOrWildcardToken, suffix, modifierToken);
      continue;
    }

    maybeAddPartFromPendingFixedValue();
    if (tryConsumeToken("end") === null) {
      const bad = tokens[index];
      throw new TypeError(
        "Invalid URLPattern: unexpected token '" + (bad?.value ?? "") + "'",
      );
    }
    break;
  }

  return partList;
}

function modifierToString(modifier: PartModifier): string {
  switch (modifier) {
    case "optional":
      return "?";
    case "zero-or-more":
      return "*";
    case "one-or-more":
      return "+";
    default:
      return "";
  }
}

function generatePatternString(
  partList: readonly Part[],
  options: PatternOptions,
): string {
  let result = "";
  for (let i = 0; i < partList.length; i++) {
    const part = partList[i];
    if (part === undefined) continue;
    const prevPart = i > 0 ? (partList[i - 1] ?? null) : null;
    const nextPart = i + 1 < partList.length ? (partList[i + 1] ?? null) : null;

    if (part.type === "fixed-text") {
      if (part.modifier === "none") {
        result += escapePatternString(part.value);
        continue;
      }
      result +=
        "{" +
        escapePatternString(part.value) +
        "}" +
        modifierToString(part.modifier);
      continue;
    }

    const customName = part.name.length > 0 && !/^[0-9]+$/.test(part.name);
    let needsGrouping =
      part.suffix.length > 0 ||
      (part.prefix.length > 0 && part.prefix !== options.prefixCodePoint);

    if (
      !needsGrouping &&
      customName &&
      part.type === "segment-wildcard" &&
      part.modifier === "none" &&
      nextPart !== null &&
      ((nextPart.type === "fixed-text" &&
        nextPart.value.length > 0 &&
        isIdentifierPart(codePointAtPos(nextPart.value, 0).ch)) ||
        ((nextPart.type === "regexp" || nextPart.type === "full-wildcard") &&
          nextPart.prefix.length === 0 &&
          nextPart.suffix.length === 0 &&
          /^[0-9]+$/.test(nextPart.name)))
    ) {
      needsGrouping = true;
    }

    if (
      !needsGrouping &&
      part.prefix.length === 0 &&
      prevPart !== null &&
      prevPart.type === "fixed-text" &&
      prevPart.value.length > 0 &&
      prevPart.value[prevPart.value.length - 1] === options.prefixCodePoint
    ) {
      needsGrouping = true;
    }

    if (needsGrouping) result += "{";
    result += escapePatternString(part.prefix);
    if (customName) result += ":" + part.name;
    if (part.type === "regexp") {
      result += "(" + part.value + ")";
    } else if (part.type === "segment-wildcard") {
      if (!customName) {
        result += "(" + generateSegmentWildcardRegexp(options) + ")";
      }
    } else if (part.type === "full-wildcard") {
      if (
        !customName &&
        (prevPart === null ||
          prevPart.type === "fixed-text" ||
          prevPart.modifier !== "none" ||
          needsGrouping ||
          part.prefix.length > 0)
      ) {
        result += "*";
      } else {
        result += "(" + kFullWildcardRegexp + ")";
      }
    }

    if (
      part.type === "segment-wildcard" &&
      customName &&
      part.suffix.length > 0 &&
      isIdentifierPart(codePointAtPos(part.suffix, 0).ch)
    ) {
      result += "\\";
    }
    result += escapePatternString(part.suffix);
    if (needsGrouping) result += "}";
    result += modifierToString(part.modifier);
  }
  return result;
}

function generateRegexAndNameList(
  partList: readonly Part[],
  options: PatternOptions,
): { readonly regex: RegExp; readonly nameList: string[] } {
  let result = "^";
  const nameList: string[] = [];
  const segmentWildcardRegexp = generateSegmentWildcardRegexp(options);

  for (let i = 0; i < partList.length; i++) {
    const part = partList[i];
    if (part === undefined) continue;
    if (part.type === "fixed-text") {
      if (part.modifier === "none") {
        result += escapeRegExpString(part.value);
      } else {
        result +=
          "(?:" +
          escapeRegExpString(part.value) +
          ")" +
          modifierToString(part.modifier);
      }
      continue;
    }

    nameList.push(part.name);
    let regexpValue = part.value;
    if (part.type === "segment-wildcard") {
      regexpValue = segmentWildcardRegexp;
    } else if (part.type === "full-wildcard") {
      regexpValue = kFullWildcardRegexp;
    }

    if (part.prefix.length === 0 && part.suffix.length === 0) {
      if (part.modifier === "none" || part.modifier === "optional") {
        result += "(" + regexpValue + ")" + modifierToString(part.modifier);
      } else {
        result +=
          "((?:" + regexpValue + ")" + modifierToString(part.modifier) + ")";
      }
      continue;
    }

    if (part.modifier === "none" || part.modifier === "optional") {
      result +=
        "(?:" +
        escapeRegExpString(part.prefix) +
        "(" +
        regexpValue +
        ")" +
        escapeRegExpString(part.suffix) +
        ")" +
        modifierToString(part.modifier);
      continue;
    }

    result +=
      "(?:" +
      escapeRegExpString(part.prefix) +
      "((?:" +
      regexpValue +
      ")(?:" +
      escapeRegExpString(part.suffix) +
      escapeRegExpString(part.prefix) +
      "(?:" +
      regexpValue +
      "))*)" +
      escapeRegExpString(part.suffix) +
      ")";
    if (part.modifier === "zero-or-more") {
      result += "?";
    }
  }

  result += "$";
  let regex: RegExp;
  try {
    regex = new RegExp(result, options.ignoreCase ? "vi" : "v");
  } catch {
    throw new TypeError("Invalid URLPattern: invalid regular expression");
  }
  return { regex, nameList };
}

function compileComponent(
  input: string | undefined,
  encodingCallback: (value: string) => string,
  options: PatternOptions,
): CompiledComponent {
  const effectiveInput = input === undefined ? "*" : input;
  const parts = parsePatternString(effectiveInput, options, encodingCallback);
  // Validate individual regexp parts as standalone RegExps per spec.
  let hasRegExpGroups = false;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p === undefined) continue;
    if (p.type === "regexp") {
      hasRegExpGroups = true;
      try {
        new RegExp("^(?:" + p.value + ")$", options.ignoreCase ? "vi" : "v");
      } catch {
        throw new TypeError("Invalid URLPattern: invalid regexp group");
      }
    }
  }
  const { regex, nameList } = generateRegexAndNameList(parts, options);
  const patternString = generatePatternString(parts, options);
  return {
    patternString,
    regex,
    groupNameList: nameList,
    parts,
    hasRegExpGroups,
  };
}

// ---------------------------------------------------------------------------
// Component Canonicalization Callbacks (WHATWG URL Pattern Standard)
// ---------------------------------------------------------------------------

function stripLeadingTrailingC0AndSpace(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) <= 0x20) start++;
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end--;
  return s.slice(start, end);
}

function removeAsciiTabsAndNewlines(s: string): string {
  return s.replace(/[\t\n\r]/g, "");
}

function canonicalizeProtocol(value: string): string {
  if (value === "") return "";
  const cleaned = removeAsciiTabsAndNewlines(
    stripLeadingTrailingC0AndSpace(value),
  );
  if (cleaned === "") return "";
  let parsed: URL;
  try {
    parsed = new URL(cleaned + "://dummy.test");
  } catch {
    try {
      parsed = new URL(cleaned + ":dummy");
    } catch {
      throw new TypeError("Invalid URLPattern protocol: " + value);
    }
  }
  return parsed.protocol.slice(0, -1);
}

function canonicalizeUsername(value: string): string {
  if (value === "") return "";
  const u = new URL("http://dummy.test");
  u.username = value;
  return u.username;
}

function canonicalizePassword(value: string): string {
  if (value === "") return "";
  const u = new URL("http://dummy.test");
  u.password = value;
  return u.password;
}

function canonicalizeHostname(value: string): string {
  if (value === "") return "";
  let verified: URL;
  try {
    verified = new URL("http://" + value);
  } catch {
    throw new TypeError("Invalid URLPattern hostname: " + value);
  }
  if (
    verified.port !== "" ||
    verified.username !== "" ||
    verified.password !== ""
  ) {
    throw new TypeError("Invalid URLPattern hostname: " + value);
  }
  return verified.hostname;
}

function canonicalizeIPv6Hostname(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] ?? "";
    const code = ch.charCodeAt(0);
    if (!isAsciiHexDigit(code) && ch !== "[" && ch !== "]" && ch !== ":") {
      throw new TypeError("Invalid URLPattern IPv6 hostname: " + value);
    }
    out += ch.toLowerCase();
  }
  return out;
}

function canonicalizePort(
  value: string,
  protocolValue: string | undefined,
): string {
  if (value === "") return "";
  const u = new URL(
    (protocolValue !== undefined && protocolValue.length > 0
      ? protocolValue
      : "dummy") + "://dummy.test",
  );
  // WHATWG URL port state parses leading ASCII digits (ignoring tabs/newlines)
  // and stops at non-digits, rejecting values > 65535.
  const cleaned = removeAsciiTabsAndNewlines(value);
  let digits = "";
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code >= 0x30 && code <= 0x39) {
      digits += cleaned[i] ?? "";
    } else {
      break;
    }
  }
  if (digits.length === 0) {
    throw new TypeError("Invalid URLPattern port: " + value);
  }
  const num = Number(digits);
  if (num > 65535) {
    throw new TypeError("Invalid URLPattern port: " + value);
  }
  u.port = String(num);
  return u.port;
}

function canonicalizePortPart(value: string): string {
  if (value === "") return "";
  const cleaned = removeAsciiTabsAndNewlines(value);
  let digits = "";
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code >= 0x30 && code <= 0x39) {
      digits += cleaned[i] ?? "";
    } else {
      break;
    }
  }
  if (digits.length === 0) {
    throw new TypeError("Invalid URLPattern port: " + value);
  }
  const num = Number(digits);
  if (num > 65535) {
    throw new TypeError("Invalid URLPattern port: " + value);
  }
  return String(num);
}

function canonicalizePathname(value: string): string {
  if (value === "") return "";
  const leadingSlash = value[0] === "/";
  const modified = leadingSlash ? value : "/-" + value;
  const u = new URL("http://dummy.test");
  u.pathname = modified;
  let result = u.pathname;
  if (!leadingSlash) {
    result = result.slice(2);
  }
  return result;
}

function canonicalizeOpaquePathname(value: string): string {
  if (value === "") return "";
  const u = new URL("data:" + value);
  return u.pathname;
}

function canonicalizeSearch(value: string): string {
  if (value === "") return "";
  const u = new URL("http://dummy.test");
  u.search = value;
  return u.search.length > 0 && u.search[0] === "?"
    ? u.search.slice(1)
    : u.search;
}

function canonicalizeHash(value: string): string {
  if (value === "") return "";
  const u = new URL("http://dummy.test");
  u.hash = value;
  return u.hash.length > 0 && u.hash[0] === "#" ? u.hash.slice(1) : u.hash;
}

function hostnamePatternIsIPv6(input: string): boolean {
  if (input.length < 2) return false;
  if (input[0] === "[") return true;
  if (input[0] === "{" && input[1] === "[") return true;
  if (input[0] === "\\" && input[1] === "[") return true;
  return false;
}

function protocolMatchesSpecialScheme(
  compiledProtocol: CompiledComponent,
): boolean {
  for (const scheme of kSpecialSchemes.keys()) {
    if (compiledProtocol.regex.test(scheme)) return true;
  }
  return false;
}

function protocolStringIsSpecialScheme(protocol: string | undefined): boolean {
  if (protocol === undefined) return false;
  return kSpecialSchemes.has(protocol);
}

// ---------------------------------------------------------------------------
// Constructor String Parser (WHATWG URL Pattern Standard §2.3)
// ---------------------------------------------------------------------------

function parseConstructorString(input: string): URLPatternInit {
  const tokens = tokenize(input, "lenient");
  const result: URLPatternInit = {};

  type State =
    | "init"
    | "protocol"
    | "authority"
    | "username"
    | "password"
    | "hostname"
    | "port"
    | "pathname"
    | "search"
    | "hash"
    | "done";

  let state: State = "init";
  let tokenIndex = 0;
  let componentStart = 0;
  let tokenIncrement = 1;
  let groupDepth = 0;
  let hostnameIpv6BracketDepth = 0;
  let protocolMatchesSpecial = false;

  const fallbackEndToken: Token = {
    type: "end",
    index: input.length,
    value: "",
  };
  const getSafeToken = (idx: number): Token => {
    const tok = tokens[idx];
    if (tok !== undefined) return tok;
    return tokens[tokens.length - 1] ?? fallbackEndToken;
  };

  const isNonSpecialPatternChar = (idx: number, value: string): boolean => {
    const tok = getSafeToken(idx);
    if (tok.value !== value) return false;
    return (
      tok.type === "char" ||
      tok.type === "escaped-char" ||
      tok.type === "invalid-char"
    );
  };

  const isProtocolSuffix = (): boolean =>
    isNonSpecialPatternChar(tokenIndex, ":");

  const nextIsAuthoritySlashes = (): boolean =>
    isNonSpecialPatternChar(tokenIndex + 1, "/") &&
    isNonSpecialPatternChar(tokenIndex + 2, "/");

  const isIdentityTerminator = (): boolean =>
    isNonSpecialPatternChar(tokenIndex, "@");

  const isPathnameStart = (): boolean =>
    isNonSpecialPatternChar(tokenIndex, "/");

  const isSearchPrefix = (): boolean => {
    if (isNonSpecialPatternChar(tokenIndex, "?")) return true;
    const tok = getSafeToken(tokenIndex);
    if (tok.value !== "?") return false;
    const prevIdx = tokenIndex - 1;
    if (prevIdx < 0) return true;
    const prev = getSafeToken(prevIdx);
    return (
      prev.type !== "name" &&
      prev.type !== "regexp" &&
      prev.type !== "close" &&
      prev.type !== "asterisk"
    );
  };

  const isHashPrefix = (): boolean => isNonSpecialPatternChar(tokenIndex, "#");

  const isGroupOpen = (): boolean => getSafeToken(tokenIndex).type === "open";
  const isGroupClose = (): boolean => getSafeToken(tokenIndex).type === "close";

  const isIPv6Open = (): boolean => isNonSpecialPatternChar(tokenIndex, "[");
  const isIPv6Close = (): boolean => isNonSpecialPatternChar(tokenIndex, "]");

  const isPasswordPrefix = (): boolean =>
    isNonSpecialPatternChar(tokenIndex, ":");

  const isPortPrefix = (): boolean => isNonSpecialPatternChar(tokenIndex, ":");

  const makeComponentString = (): string => {
    const tok = getSafeToken(tokenIndex);
    const startTok = getSafeToken(componentStart);
    return input.slice(startTok.index, tok.index);
  };

  const computeProtocolMatchesSpecialSchemeFlag = (): void => {
    const protoStr = makeComponentString();
    const compiled = compileComponent(
      protoStr,
      canonicalizeProtocol,
      kDefaultOptions,
    );
    protocolMatchesSpecial = protocolMatchesSpecialScheme(compiled);
  };

  const rewind = (): void => {
    tokenIndex = componentStart;
    tokenIncrement = 0;
  };

  const rewindAndSetState = (newState: State): void => {
    rewind();
    state = newState;
  };

  const changeState = (newState: State, skip: number): void => {
    if (state !== "init" && state !== "authority" && state !== "done") {
      result[state] = makeComponentString();
    }

    if (
      state !== "init" &&
      (state === "protocol" ||
        state === "authority" ||
        state === "username" ||
        state === "password") &&
      (newState === "port" ||
        newState === "pathname" ||
        newState === "search" ||
        newState === "hash" ||
        newState === "done")
    ) {
      if (result.hostname === undefined) result.hostname = "";
    }

    if (
      state !== "init" &&
      (state === "protocol" ||
        state === "authority" ||
        state === "username" ||
        state === "password" ||
        state === "hostname") &&
      (newState === "pathname" ||
        newState === "search" ||
        newState === "hash" ||
        newState === "done")
    ) {
      if (result.port === undefined) result.port = "";
    }

    if (
      state !== "init" &&
      newState !== "done" &&
      (state === "protocol" ||
        state === "authority" ||
        state === "username" ||
        state === "password" ||
        state === "hostname" ||
        state === "port") &&
      (newState === "search" || newState === "hash")
    ) {
      if (result.pathname === undefined) {
        result.pathname = protocolMatchesSpecial ? "/" : "";
      }
    }

    if (
      state !== "init" &&
      newState !== "done" &&
      (state === "protocol" ||
        state === "authority" ||
        state === "username" ||
        state === "password" ||
        state === "hostname" ||
        state === "port" ||
        state === "pathname") &&
      newState === "hash"
    ) {
      if (result.search === undefined) result.search = "";
    }

    state = newState;
    tokenIndex += skip;
    componentStart = tokenIndex;
    tokenIncrement = 0;
  };

  while (tokenIndex < tokens.length) {
    tokenIncrement = 1;
    const cur = getSafeToken(tokenIndex);

    if (cur.type === "end") {
      if (state === "init") {
        rewind();
        if (isHashPrefix()) {
          changeState("hash", 1);
        } else if (isSearchPrefix()) {
          changeState("search", 1);
        } else {
          changeState("pathname", 0);
        }
        continue;
      }
      if (state === "authority") {
        rewindAndSetState("hostname");
        continue;
      }
      changeState("done", 0);
      break;
    }

    if (isGroupOpen()) {
      groupDepth++;
      tokenIndex += tokenIncrement;
      continue;
    }
    if (groupDepth > 0) {
      if (isGroupClose()) {
        groupDepth--;
      }
      tokenIndex += tokenIncrement;
      continue;
    }

    const currentState = (): State => state;
    switch (currentState()) {
      case "init":
        if (isProtocolSuffix()) {
          rewindAndSetState("protocol");
        }
        break;

      case "protocol":
        if (isProtocolSuffix()) {
          computeProtocolMatchesSpecialSchemeFlag();
          let nextState: State = "pathname";
          let skip = 1;
          if (nextIsAuthoritySlashes()) {
            nextState = "authority";
            skip = 3;
          } else if (protocolMatchesSpecial) {
            nextState = "authority";
          }
          changeState(nextState, skip);
        }
        break;

      case "authority":
        if (isIdentityTerminator()) {
          rewindAndSetState("username");
        } else if (isPathnameStart() || isSearchPrefix() || isHashPrefix()) {
          rewindAndSetState("hostname");
        }
        break;

      case "username":
        if (isPasswordPrefix()) {
          changeState("password", 1);
        } else if (isIdentityTerminator()) {
          changeState("hostname", 1);
        }
        break;

      case "password":
        if (isIdentityTerminator()) {
          changeState("hostname", 1);
        }
        break;

      case "hostname":
        if (isIPv6Open()) {
          hostnameIpv6BracketDepth++;
        } else if (isIPv6Close()) {
          hostnameIpv6BracketDepth--;
        } else if (isPortPrefix() && hostnameIpv6BracketDepth === 0) {
          changeState("port", 1);
        } else if (isPathnameStart()) {
          changeState("pathname", 0);
        } else if (isSearchPrefix()) {
          changeState("search", 1);
        } else if (isHashPrefix()) {
          changeState("hash", 1);
        }
        break;

      case "port":
        if (isPathnameStart()) {
          changeState("pathname", 0);
        } else if (isSearchPrefix()) {
          changeState("search", 1);
        } else if (isHashPrefix()) {
          changeState("hash", 1);
        }
        break;

      case "pathname":
        if (isSearchPrefix()) {
          changeState("search", 1);
        } else if (isHashPrefix()) {
          changeState("hash", 1);
        }
        break;

      case "search":
        if (isHashPrefix()) {
          changeState("hash", 1);
        }
        break;

      case "hash":
        break;

      case "done":
        break;
    }

    tokenIndex += tokenIncrement;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Init Processing & Base URL Resolution (WHATWG URL Pattern Standard §2.4)
// ---------------------------------------------------------------------------

function processProtocolForInit(
  value: string,
  type: "pattern" | "url",
): string {
  const stripped = value.endsWith(":") ? value.slice(0, -1) : value;
  if (type === "pattern") return stripped;
  return canonicalizeProtocol(stripped);
}

function processUsernameForInit(
  value: string,
  type: "pattern" | "url",
): string {
  if (type === "pattern") return value;
  return canonicalizeUsername(value);
}

function processPasswordForInit(
  value: string,
  type: "pattern" | "url",
): string {
  if (type === "pattern") return value;
  return canonicalizePassword(value);
}

function processHostnameForInit(
  value: string,
  type: "pattern" | "url",
): string {
  if (type === "pattern") return value;
  return canonicalizeHostname(value);
}

function processPortForInit(
  value: string,
  protocolValue: string | undefined,
  type: "pattern" | "url",
): string {
  if (type === "pattern") return value;
  return canonicalizePort(value, protocolValue);
}

function processPathnameForInit(
  value: string,
  protocolValue: string | undefined,
  type: "pattern" | "url",
): string {
  if (type === "pattern") return value;
  if (
    protocolValue === undefined ||
    protocolValue === "" ||
    protocolStringIsSpecialScheme(protocolValue)
  ) {
    return canonicalizePathname(value);
  }
  return canonicalizeOpaquePathname(value);
}

function processSearchForInit(value: string, type: "pattern" | "url"): string {
  const stripped = value.startsWith("?") ? value.slice(1) : value;
  if (type === "pattern") return stripped;
  return canonicalizeSearch(stripped);
}

function processHashForInit(value: string, type: "pattern" | "url"): string {
  const stripped = value.startsWith("#") ? value.slice(1) : value;
  if (type === "pattern") return stripped;
  return canonicalizeHash(stripped);
}

function processBaseURLString(input: string, type: "pattern" | "url"): string {
  return type === "pattern" ? escapePatternString(input) : input;
}

function processURLPatternInit(
  init: URLPatternInit,
  type: "pattern" | "url",
  defaults: {
    protocol?: string;
    username?: string;
    password?: string;
    hostname?: string;
    port?: string;
    pathname?: string;
    search?: string;
    hash?: string;
  },
): {
  protocol?: string;
  username?: string;
  password?: string;
  hostname?: string;
  port?: string;
  pathname?: string;
  search?: string;
  hash?: string;
} {
  const result: {
    protocol?: string;
    username?: string;
    password?: string;
    hostname?: string;
    port?: string;
    pathname?: string;
    search?: string;
    hash?: string;
  } = {};
  if (defaults.protocol !== undefined) result.protocol = defaults.protocol;
  if (defaults.username !== undefined) result.username = defaults.username;
  if (defaults.password !== undefined) result.password = defaults.password;
  if (defaults.hostname !== undefined) result.hostname = defaults.hostname;
  if (defaults.port !== undefined) result.port = defaults.port;
  if (defaults.pathname !== undefined) result.pathname = defaults.pathname;
  if (defaults.search !== undefined) result.search = defaults.search;
  if (defaults.hash !== undefined) result.hash = defaults.hash;

  let baseURL: URL | null = null;
  if (init.baseURL !== undefined) {
    try {
      baseURL = new URL(init.baseURL);
    } catch {
      throw new TypeError("Invalid URLPattern baseURL: " + init.baseURL);
    }

    if (init.protocol === undefined) {
      result.protocol = processBaseURLString(
        baseURL.protocol.slice(0, -1),
        type,
      );
    }
    if (
      type !== "pattern" &&
      init.protocol === undefined &&
      init.hostname === undefined &&
      init.port === undefined &&
      init.username === undefined
    ) {
      result.username = processBaseURLString(baseURL.username, type);
    }
    if (
      type !== "pattern" &&
      init.protocol === undefined &&
      init.hostname === undefined &&
      init.port === undefined &&
      init.username === undefined &&
      init.password === undefined
    ) {
      result.password = processBaseURLString(baseURL.password, type);
    }
    if (init.protocol === undefined && init.hostname === undefined) {
      result.hostname = processBaseURLString(baseURL.hostname, type);
    }
    if (
      init.protocol === undefined &&
      init.hostname === undefined &&
      init.port === undefined
    ) {
      result.port = baseURL.port;
    }
    if (
      init.protocol === undefined &&
      init.hostname === undefined &&
      init.port === undefined &&
      init.pathname === undefined
    ) {
      result.pathname = processBaseURLString(baseURL.pathname, type);
    }
    if (
      init.protocol === undefined &&
      init.hostname === undefined &&
      init.port === undefined &&
      init.pathname === undefined &&
      init.search === undefined
    ) {
      const s = baseURL.search;
      result.search = processBaseURLString(
        s.startsWith("?") ? s.slice(1) : s,
        type,
      );
    }
    if (
      init.protocol === undefined &&
      init.hostname === undefined &&
      init.port === undefined &&
      init.pathname === undefined &&
      init.search === undefined &&
      init.hash === undefined
    ) {
      const h = baseURL.hash;
      result.hash = processBaseURLString(
        h.startsWith("#") ? h.slice(1) : h,
        type,
      );
    }
  }

  if (init.protocol !== undefined) {
    result.protocol = processProtocolForInit(init.protocol, type);
  }
  if (init.username !== undefined) {
    result.username = processUsernameForInit(init.username, type);
  }
  if (init.password !== undefined) {
    result.password = processPasswordForInit(init.password, type);
  }
  if (init.hostname !== undefined) {
    result.hostname = processHostnameForInit(init.hostname, type);
  }
  if (init.port !== undefined) {
    result.port = processPortForInit(init.port, result.protocol, type);
  }
  if (init.pathname !== undefined) {
    result.pathname = init.pathname;
    if (
      baseURL !== null &&
      !baseURLHasOpaquePath(baseURL) &&
      !isAbsolutePathname(result.pathname, type)
    ) {
      const basePath = processBaseURLString(baseURL.pathname, type);
      const slashIdx = basePath.lastIndexOf("/");
      if (slashIdx >= 0) {
        result.pathname = basePath.slice(0, slashIdx + 1) + result.pathname;
      }
    }
    result.pathname = processPathnameForInit(
      result.pathname,
      result.protocol,
      type,
    );
  }
  if (init.search !== undefined) {
    result.search = processSearchForInit(init.search, type);
  }
  if (init.hash !== undefined) {
    result.hash = processHashForInit(init.hash, type);
  }

  return result;
}

function baseURLHasOpaquePath(u: URL): boolean {
  const scheme = u.protocol.slice(0, -1);
  if (kSpecialSchemes.has(scheme)) return false;
  return !u.href.startsWith(u.protocol + "//") && !u.pathname.startsWith("/");
}

function isAbsolutePathname(input: string, type: "pattern" | "url"): boolean {
  if (input.length === 0) return false;
  if (input[0] === "/") return true;
  if (type === "url") return false;
  if (input.length < 2) return false;
  if (input[0] === "\\" && input[1] === "/") return true;
  if (input[0] === "{" && input[1] === "/") return true;
  return false;
}

// ---------------------------------------------------------------------------
// Component Comparison & Generation (Tentative WPT extensions)
// ---------------------------------------------------------------------------

function partTypeRank(type: PartType): number {
  switch (type) {
    case "fixed-text":
      return 3;
    case "regexp":
      return 2;
    case "segment-wildcard":
      return 1;
    case "full-wildcard":
      return 0;
  }
}

function modifierRank(mod: PartModifier): number {
  switch (mod) {
    case "none":
      return 3;
    case "one-or-more":
      return 2;
    case "optional":
      return 1;
    case "zero-or-more":
      return 0;
  }
}

function compareStringsCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareParts(left: Part, right: Part): number {
  if (left.type !== right.type) {
    return left.type === right.type
      ? 0
      : partTypeRank(left.type) > partTypeRank(right.type)
        ? 1
        : -1;
  }
  if (left.modifier !== right.modifier) {
    return modifierRank(left.modifier) > modifierRank(right.modifier) ? 1 : -1;
  }
  const p = compareStringsCodeUnit(left.prefix, right.prefix);
  if (p !== 0) return p;
  const v = compareStringsCodeUnit(left.value, right.value);
  if (v !== 0) return v;
  return compareStringsCodeUnit(left.suffix, right.suffix);
}

function comparePartLists(
  left: readonly Part[],
  right: readonly Part[],
): number {
  const minLen = Math.min(left.length, right.length);
  for (let i = 0; i < minLen; i++) {
    const l = left[i];
    const r = right[i];
    if (l === undefined || r === undefined) break;
    const cmp = compareParts(l, r);
    if (cmp !== 0) return cmp;
  }
  if (left.length === right.length) return 0;
  return left.length > right.length ? 1 : -1;
}

function readInitDictionary(value: object): URLPatternInit {
  const out: URLPatternInit = {};
  const keys: readonly (keyof URLPatternInit)[] = [
    "baseURL",
    "hash",
    "hostname",
    "password",
    "pathname",
    "port",
    "protocol",
    "search",
    "username",
  ];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === undefined) continue;
    const v: unknown = Reflect.get(value, k);
    if (v !== undefined) {
      out[k] = String(v);
    }
  }
  return out;
}

export class URLPattern {
  readonly #protocol: CompiledComponent;
  readonly #username: CompiledComponent;
  readonly #password: CompiledComponent;
  readonly #hostname: CompiledComponent;
  readonly #port: CompiledComponent;
  readonly #pathname: CompiledComponent;
  readonly #search: CompiledComponent;
  readonly #hash: CompiledComponent;
  readonly #hasRegExpGroups: boolean;

  constructor(
    input?: string | URLPatternInit,
    baseURLOrOptions?: string | URLPatternOptions,
    optionsArg?: URLPatternOptions,
  ) {
    let baseURL: string | undefined = undefined;
    let options: URLPatternOptions = {};

    let effectiveInput: string | URLPatternInit =
      input === undefined ? {} : input;

    if (typeof effectiveInput === "object" && effectiveInput !== null) {
      if (effectiveInput instanceof URL) {
        effectiveInput = effectiveInput.href;
      }
    }

    if (typeof baseURLOrOptions === "string") {
      baseURL = baseURLOrOptions;
      if (optionsArg !== undefined) {
        if (typeof optionsArg !== "object" || optionsArg === null) {
          throw new TypeError("URLPattern options must be an object");
        }
        options = optionsArg;
      }
    } else if (baseURLOrOptions !== undefined) {
      if (
        typeof effectiveInput === "string" &&
        baseURLOrOptions !== null &&
        typeof baseURLOrOptions !== "object"
      ) {
        baseURL = String(baseURLOrOptions);
      } else if (
        typeof baseURLOrOptions === "object" &&
        baseURLOrOptions !== null
      ) {
        if (typeof effectiveInput === "string" && optionsArg !== undefined) {
          baseURL = String(baseURLOrOptions);
          options = optionsArg;
        } else {
          options = baseURLOrOptions;
        }
      } else if (typeof effectiveInput === "string") {
        baseURL = String(baseURLOrOptions);
      } else {
        throw new TypeError("URLPattern options must be an object");
      }
    }

    let init: URLPatternInit;
    if (typeof effectiveInput === "string") {
      init = parseConstructorString(effectiveInput);
      if (baseURL === undefined && init.protocol === undefined) {
        throw new TypeError(
          "Invalid URLPattern: relative URL pattern requires a baseURL",
        );
      }
      if (baseURL !== undefined) {
        init.baseURL = baseURL;
      }
    } else if (typeof effectiveInput === "object" && effectiveInput !== null) {
      if (baseURL !== undefined) {
        throw new TypeError(
          "Invalid URLPattern: baseURL argument cannot be used with a URLPatternInit object",
        );
      }
      init = readInitDictionary(effectiveInput);
    } else {
      const str = String(effectiveInput);
      init = parseConstructorString(str);
      if (baseURL === undefined && init.protocol === undefined) {
        throw new TypeError(
          "Invalid URLPattern: relative URL pattern requires a baseURL",
        );
      }
      if (baseURL !== undefined) {
        init.baseURL = baseURL;
      }
    }

    const ignoreCase = Boolean(options.ignoreCase);
    const processed = processURLPatternInit(init, "pattern", {});

    // Clear default port if protocol + port are fixed and match special scheme default.
    if (processed.protocol !== undefined && processed.port !== undefined) {
      const def = kSpecialSchemes.get(processed.protocol);
      if (def !== undefined && def === processed.port) {
        processed.port = "";
      }
    }

    this.#protocol = compileComponent(
      processed.protocol,
      canonicalizeProtocol,
      kDefaultOptions,
    );
    this.#username = compileComponent(
      processed.username,
      canonicalizeUsername,
      kDefaultOptions,
    );
    this.#password = compileComponent(
      processed.password,
      canonicalizePassword,
      kDefaultOptions,
    );

    const isIPv6 =
      processed.hostname !== undefined &&
      hostnamePatternIsIPv6(processed.hostname);
    this.#hostname = compileComponent(
      processed.hostname,
      isIPv6 ? canonicalizeIPv6Hostname : canonicalizeHostname,
      kHostnameOptions,
    );

    const firstProtoPart = this.#protocol.parts[0];
    const protocolForPort =
      processed.protocol !== undefined &&
      this.#protocol.parts.length === 1 &&
      firstProtoPart !== undefined &&
      firstProtoPart.type === "fixed-text"
        ? firstProtoPart.value
        : undefined;
    const isSingleFixedPort =
      processed.port !== undefined &&
      /^[0-9\t\n\r]*$/.test(processed.port) &&
      removeAsciiTabsAndNewlines(processed.port).length > 0;
    const normalizedPortInput =
      isSingleFixedPort && processed.port !== undefined
        ? canonicalizePort(processed.port, protocolForPort)
        : processed.port;
    this.#port = compileComponent(
      normalizedPortInput,
      canonicalizePortPart,
      kDefaultOptions,
    );

    const specialScheme = protocolMatchesSpecialScheme(this.#protocol);
    const pathnameOpts: PatternOptions = specialScheme
      ? { ...kPathnameOptions, ignoreCase }
      : { ...kDefaultOptions, ignoreCase };
    this.#pathname = compileComponent(
      processed.pathname,
      specialScheme ? canonicalizePathname : canonicalizeOpaquePathname,
      pathnameOpts,
    );

    this.#search = compileComponent(processed.search, canonicalizeSearch, {
      ...kDefaultOptions,
      ignoreCase,
    });
    this.#hash = compileComponent(processed.hash, canonicalizeHash, {
      ...kDefaultOptions,
      ignoreCase,
    });

    this.#hasRegExpGroups =
      this.#protocol.hasRegExpGroups ||
      this.#username.hasRegExpGroups ||
      this.#password.hasRegExpGroups ||
      this.#hostname.hasRegExpGroups ||
      this.#port.hasRegExpGroups ||
      this.#pathname.hasRegExpGroups ||
      this.#search.hasRegExpGroups ||
      this.#hash.hasRegExpGroups;
  }

  get protocol(): string {
    return this.#protocol.patternString;
  }
  get username(): string {
    return this.#username.patternString;
  }
  get password(): string {
    return this.#password.patternString;
  }
  get hostname(): string {
    return this.#hostname.patternString;
  }
  get port(): string {
    return this.#port.patternString;
  }
  get pathname(): string {
    return this.#pathname.patternString;
  }
  get search(): string {
    return this.#search.patternString;
  }
  get hash(): string {
    return this.#hash.patternString;
  }
  get hasRegExpGroups(): boolean {
    return this.#hasRegExpGroups;
  }

  #getCompiled(component: ComponentName): CompiledComponent {
    switch (component) {
      case "protocol":
        return this.#protocol;
      case "username":
        return this.#username;
      case "password":
        return this.#password;
      case "hostname":
        return this.#hostname;
      case "port":
        return this.#port;
      case "pathname":
        return this.#pathname;
      case "search":
        return this.#search;
      case "hash":
        return this.#hash;
    }
  }

  exec(
    input?: string | URLPatternInit,
    baseURL?: string,
  ): URLPatternResult | null {
    const inputs: (string | URLPatternInit)[] = [];
    let protocol = "";
    let username = "";
    let password = "";
    let hostname = "";
    let port = "";
    let pathname = "";
    let search = "";
    let hash = "";

    const rawInput: unknown = input === undefined ? {} : input;
    if (
      typeof rawInput === "object" &&
      rawInput !== null &&
      !(rawInput instanceof URL)
    ) {
      if (baseURL !== undefined) {
        throw new TypeError(
          "URLPattern.exec: baseURL argument cannot be used with a URLPatternInit object",
        );
      }
      const dict = readInitDictionary(rawInput);
      inputs.push(dict);
      let processed: ReturnType<typeof processURLPatternInit>;
      try {
        processed = processURLPatternInit(dict, "url", {
          protocol: "",
          username: "",
          password: "",
          hostname: "",
          port: "",
          pathname: "",
          search: "",
          hash: "",
        });
      } catch {
        return null;
      }
      protocol = processed.protocol ?? "";
      username = processed.username ?? "";
      password = processed.password ?? "";
      hostname = processed.hostname ?? "";
      port = processed.port ?? "";
      pathname = processed.pathname ?? "";
      search = processed.search ?? "";
      hash = processed.hash ?? "";
    } else {
      const str = rawInput instanceof URL ? rawInput.href : String(rawInput);
      inputs.push(str);
      if (baseURL !== undefined) inputs.push(String(baseURL));
      let parsed: URL;
      try {
        parsed =
          baseURL !== undefined ? new URL(str, String(baseURL)) : new URL(str);
      } catch {
        return null;
      }
      protocol = parsed.protocol.slice(0, -1);
      username = parsed.username;
      password = parsed.password;
      hostname = parsed.hostname;
      port = parsed.port;
      pathname = parsed.pathname;
      search = parsed.search.startsWith("?")
        ? parsed.search.slice(1)
        : parsed.search;
      hash = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash;
    }

    const matchComponent = (
      comp: CompiledComponent,
      value: string,
    ): URLPatternComponentResult | null => {
      const m = comp.regex.exec(value);
      if (m === null) return null;
      const groups: Record<string, string | undefined> = {};
      for (let i = 0; i < comp.groupNameList.length; i++) {
        const name = comp.groupNameList[i];
        if (name === undefined) continue;
        groups[name] = m[i + 1];
      }
      return { input: value, groups };
    };

    const protocolRes = matchComponent(this.#protocol, protocol);
    if (protocolRes === null) return null;
    const usernameRes = matchComponent(this.#username, username);
    if (usernameRes === null) return null;
    const passwordRes = matchComponent(this.#password, password);
    if (passwordRes === null) return null;
    const hostnameRes = matchComponent(this.#hostname, hostname);
    if (hostnameRes === null) return null;
    const portRes = matchComponent(this.#port, port);
    if (portRes === null) return null;
    const pathnameRes = matchComponent(this.#pathname, pathname);
    if (pathnameRes === null) return null;
    const searchRes = matchComponent(this.#search, search);
    if (searchRes === null) return null;
    const hashRes = matchComponent(this.#hash, hash);
    if (hashRes === null) return null;

    return {
      inputs,
      protocol: protocolRes,
      username: usernameRes,
      password: passwordRes,
      hostname: hostnameRes,
      port: portRes,
      pathname: pathnameRes,
      search: searchRes,
      hash: hashRes,
    };
  }

  test(input?: string | URLPatternInit, baseURL?: string): boolean {
    return this.exec(input, baseURL) !== null;
  }

  generate(
    component: ComponentName,
    groups: Readonly<Record<string, string | undefined>> = {},
  ): string {
    const validComponents: readonly string[] = [
      "protocol",
      "username",
      "password",
      "hostname",
      "port",
      "pathname",
      "search",
      "hash",
    ];
    if (!validComponents.includes(component)) {
      throw new TypeError("Invalid URLPattern component: " + String(component));
    }
    const comp = this.#getCompiled(component);
    const specialScheme = protocolMatchesSpecialScheme(this.#protocol);
    let out = "";
    for (let i = 0; i < comp.parts.length; i++) {
      const part = comp.parts[i];
      if (part === undefined) continue;
      if (part.type === "fixed-text") {
        if (part.modifier !== "none") {
          throw new TypeError(
            "URLPattern.generate: cannot generate modified fixed-text part",
          );
        }
        out += part.value;
        continue;
      }
      const val = groups[part.name];
      if (val === undefined) {
        if (part.modifier === "optional" || part.modifier === "zero-or-more") {
          continue;
        }
        throw new TypeError(
          "URLPattern.generate: missing required group '" + part.name + "'",
        );
      }
      const encoded =
        component === "protocol"
          ? canonicalizeProtocol(val)
          : component === "username"
            ? canonicalizeUsername(val)
            : component === "password"
              ? canonicalizePassword(val)
              : component === "hostname"
                ? canonicalizeHostname(val)
                : component === "port"
                  ? canonicalizePort(val, undefined)
                  : component === "pathname"
                    ? specialScheme
                      ? canonicalizePathname(val)
                      : val
                    : component === "search"
                      ? canonicalizeSearch(val)
                      : canonicalizeHash(val);
      out += part.prefix + encoded + part.suffix;
    }
    if (!comp.regex.test(out)) {
      throw new TypeError(
        "URLPattern.generate: generated value does not match component pattern",
      );
    }
    return out;
  }

  static compareComponent(
    component: ComponentName,
    left: URLPattern,
    right: URLPattern,
  ): number {
    if (!(left instanceof URLPattern) || !(right instanceof URLPattern)) {
      throw new TypeError(
        "URLPattern.compareComponent requires URLPattern instances",
      );
    }
    return comparePartLists(
      left.#getCompiled(component).parts,
      right.#getCompiled(component).parts,
    );
  }
}

Object.defineProperty(URLPattern.prototype, Symbol.toStringTag, {
  value: "URLPattern",
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(
  URLPattern.prototype,
  Symbol.for("tint.web.cloneExport"),
  {
    value: (): readonly [string, string, Uint8Array] => [
      "uncloneable",
      "",
      new Uint8Array(0),
    ],
    writable: false,
    enumerable: false,
    configurable: true,
  },
);
