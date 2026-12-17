import { Buffer } from "node:buffer";
import { codedError, invalidArgument } from "./coded-errors.ts";
import { posix, win32 } from "./path-variants.ts";
import { platform } from "./process.ts";
import { URLPattern } from "./url-pattern.ts";

const URLConstructor = URL;
const ParamsConstructor = URLSearchParams;
export {
  URLConstructor as URL,
  ParamsConstructor as URLSearchParams,
  URLPattern,
};

export interface FileOptions {
  readonly windows?: boolean;
}
export interface FormatOptions {
  readonly auth?: boolean;
  readonly fragment?: boolean;
  readonly search?: boolean;
  readonly unicode?: boolean;
}
export interface LegacyFormat {
  readonly protocol?: string | null;
  readonly slashes?: boolean | null;
  readonly auth?: string | null;
  readonly host?: string | null;
  readonly hostname?: string | null;
  readonly port?: string | number | null;
  readonly pathname?: string | null;
  readonly search?: string | null;
  readonly path?: string | null;
  readonly hash?: string | null;
  readonly href?: string | null;
  readonly query?: string | Record<string, unknown> | null;
}

export interface HttpOptions {
  protocol: string;
  hostname: string;
  hash: string;
  search: string;
  pathname: string;
  path: string;
  href: string;
  port?: number;
  auth?: string;
}
function useWindows(options: FileOptions | undefined): boolean {
  return Boolean(options?.windows);
}
function badFilePath(message: string): Error {
  return codedError(new TypeError(message), "ERR_INVALID_FILE_URL_PATH");
}

interface URLDuck {
  readonly href: string;
  readonly protocol: string;
  readonly pathname?: string;
  readonly hostname?: string;
}
function isURLLike(value: unknown): value is URLDuck {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof Reflect.get(value, "href") === "string" &&
    typeof Reflect.get(value, "protocol") === "string"
  );
}

export function fileURLToPath(
  input: string | URL | URLDuck,
  options?: FileOptions,
): string {
  let url: URL | URLDuck;
  if (typeof input === "string") url = new URL(input);
  else if (input instanceof URL || isURLLike(input)) url = input;
  else
    throw invalidArgument(
      "path",
      "of type string or an instance of URL",
      input,
    );
  if (url.protocol !== "file:")
    throw codedError(
      new TypeError("The URL must be of scheme file"),
      "ERR_INVALID_URL_SCHEME",
    );
  const windows = useWindows(options);
  const host = url.hostname;
  const rawPathname = url.pathname ?? "";
  const escaped = rawPathname.toLowerCase();
  if (escaped.includes("%2f") || (windows && escaped.includes("%5c")))
    throw badFilePath(
      "File URL path must not include encoded " +
        (windows ? "\\ or /" : "/") +
        " characters",
    );
  if (!windows) {
    if (host !== "")
      throw codedError(
        new TypeError(
          'File URL host must be "localhost" or empty on ' + platform,
        ),
        "ERR_INVALID_FILE_URL_HOST",
      );
    return decodeURIComponent(rawPathname);
  }
  const path = decodeURIComponent(rawPathname);
  const local = path.split("/").join("\\");
  if (host !== "" && host !== undefined)
    return "\\\\" + domainToUnicode(host) + local;
  const drive = local.charCodeAt(1) | 32;
  if (drive < 97 || drive > 122 || local.charAt(2) !== ":")
    throw badFilePath("File URL path must be absolute");
  return local.slice(1);
}

function escapeFilePath(path: string, windows: boolean): string {
  return path
    .split("%")
    .join("%25")
    .split("#")
    .join("%23")
    .split("?")
    .join("%3F")
    .split("\t")
    .join("%09")
    .split("\n")
    .join("%0A")
    .split("\r")
    .join("%0D")
    .split("[")
    .join("%5B")
    .split("]")
    .join("%5D")
    .split("|")
    .join("%7C")
    .split("~")
    .join("%7E")
    .split("\\")
    .join(windows ? "/" : "%5C");
}

function invalidUNCPath(reason: string, input: string): never {
  throw codedError(
    new TypeError(
      "The argument 'path' " + reason + ". Received '" + input + "'",
    ),
    "ERR_INVALID_ARG_VALUE",
  );
}

export function pathToFileURL(input: string, options?: FileOptions): URL {
  if (typeof input !== "string")
    throw invalidArgument("path", "of type string", input);
  const windows = useWindows(options);
  if (windows) {
    let raw = input;
    if (raw.startsWith("\\\\?\\UNC\\")) raw = "\\\\" + raw.slice(8);
    else if (raw.startsWith("\\\\?\\")) raw = raw.slice(4);
    if (raw.startsWith("\\\\")) {
      const index = raw.indexOf("\\", 2);
      if (index < 0) invalidUNCPath("Missing UNC resource path", input);
      if (index === 2) invalidUNCPath("Empty UNC servername", input);
      const hostname = raw.slice(2, index);
      const rest = escapeFilePath(raw.slice(index), true);
      return new URL("file://" + hostname + rest);
    }
    let path = win32.resolve(raw);
    const last = raw.charAt(raw.length - 1);
    if (
      (last === "/" || last === "\\") &&
      (!path.startsWith("\\\\") || !path.endsWith("\\")) &&
      !path.endsWith("\\")
    )
      path += "\\";
    if (path.startsWith("\\\\")) {
      const index = path.indexOf("\\", 2);
      if (index < 0) invalidUNCPath("Missing UNC resource path", input);
      if (index === 2) invalidUNCPath("Empty UNC servername", input);
      const hostname = path.slice(2, index);
      const encoded = escapeFilePath(path.slice(index), true);
      return new URL("file://" + hostname + encoded);
    }
    const encoded = escapeFilePath(path, true);
    const url = new URL("file:///");
    url.pathname = encoded;
    return url;
  }
  let path = posix.resolve(input);
  const last = input.charAt(input.length - 1);
  if (last === "/" && !path.endsWith("/")) path += "/";
  const encoded = escapeFilePath(path, false);
  // Set the pathname directly so leading path separators never form a host.
  const url = new URL("file:///");
  url.pathname = encoded;
  return url;
}

export function urlToHttpOptions(url: URL): HttpOptions {
  const hostname = url.hostname;
  const result = Object.assign(Object.create(null), url, {
    protocol: url.protocol,
    hostname: hostname.startsWith("[") ? hostname.slice(1, -1) : hostname,
    hash: url.hash,
    search: url.search,
    pathname: url.pathname,
    path: url.pathname + url.search,
    href: url.href,
  });
  if (url.port !== "") result.port = Number(url.port);
  if (url.username !== "" || url.password !== "")
    result.auth =
      decodeURIComponent(url.username) + ":" + decodeURIComponent(url.password);
  return result;
}

export function domainToASCII(domain: string): string {
  if (arguments.length === 0)
    throw codedError(
      new TypeError('The "domain" argument must be specified'),
      "ERR_MISSING_ARGS",
    );
  const text = String(domain);
  let end = 0;
  while (end < text.length && !"/\\?#".includes(text.charAt(end))) end++;
  const hostname = text.slice(0, end);
  if (
    hostname.includes("@") ||
    (!hostname.startsWith("[") && hostname.includes(":"))
  )
    return "";
  const url = URL.parse("http://" + hostname);
  return url === null || url.port !== "" ? "" : url.hostname;
}

// Strict RFC 3492 decoding with UTS #46 round-trip validation.
function decodeLabel(label: string): string {
  if (!label.startsWith("xn--")) return label;
  const text = label.slice(4);
  if (text.length === 0) return label;
  const chars: number[] = [];
  const delimiter = text.lastIndexOf("-");
  for (let i = 0; i < delimiter; i++) {
    const code = text.charCodeAt(i);
    if (code >= 128) return label;
    chars.push(code);
  }
  let bias = 72,
    n = 128,
    index = 0;
  let offset = delimiter + 1;
  let decodedNonBasic = 0;
  while (offset < text.length) {
    const previous = index;
    let weight = 1;
    for (let k = 36; ; k += 36) {
      if (offset >= text.length) return label;
      const code = text.charCodeAt(offset++);
      const digit =
        code >= 97 && code <= 122
          ? code - 97
          : code >= 48 && code <= 57
            ? code - 22
            : 36;
      if (digit >= 36) return label;
      index += digit * weight;
      const t = Math.max(1, Math.min(26, k - bias));
      if (digit < t) break;
      weight *= 36 - t;
      if (!Number.isSafeInteger(weight) || !Number.isSafeInteger(index))
        return label;
    }
    const length = chars.length + 1;
    let delta = Math.floor(
      (index - previous) / (previous === 0 && n === 128 ? 700 : 2),
    );
    delta += Math.floor(delta / length);
    let k = 0;
    while (delta > 455) {
      delta = Math.floor(delta / 35);
      k += 36;
    }
    bias = k + Math.floor((36 * delta) / (delta + 38));
    n += Math.floor(index / length);
    if (n > 1114111 || (n >= 55296 && n <= 57343)) return label;
    index %= length;
    chars.splice(index++, 0, n);
    decodedNonBasic++;
  }
  if (decodedNonBasic === 0) return label;
  let result = "";
  for (const value of chars) {
    if (value === undefined) continue;
    if (
      value <= 32 ||
      value === 127 ||
      (value < 128 && " #/:<>?@[\\]^|%.".includes(String.fromCharCode(value)))
    )
      return label;
    result += String.fromCodePoint(value);
  }
  const roundTrip = URL.parse("http://" + result);
  if (roundTrip === null || roundTrip.hostname !== label) return label;
  return result;
}
export function domainToUnicode(domain: string): string {
  if (arguments.length === 0)
    throw codedError(
      new TypeError('The "domain" argument must be specified'),
      "ERR_MISSING_ARGS",
    );
  const ascii = domainToASCII(domain);
  if (ascii === "") return "";
  return ascii.split(".").map(decodeLabel).join(".");
}

function isSlashedProtocol(protocol: string): boolean {
  return (
    protocol === "http:" ||
    protocol === "https:" ||
    protocol === "ftp:" ||
    protocol === "gopher:" ||
    protocol === "file:" ||
    protocol === "ws:" ||
    protocol === "wss:"
  );
}

function parseLegacyQuery(text: string): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = Object.create(null);
  if (text === "") return result;
  for (const part of text.split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const rawKey = eq < 0 ? part : part.slice(0, eq);
    const rawVal = eq < 0 ? "" : part.slice(eq + 1);
    const key = safeDecodeQuery(rawKey);
    const val = safeDecodeQuery(rawVal);
    if (!Object.hasOwn(result, key)) result[key] = val;
    else {
      const prev = result[key];
      if (Array.isArray(prev)) prev.push(val);
      else if (prev !== undefined) result[key] = [prev, val];
    }
  }
  return result;
}
function safeDecodeQuery(value: string): string {
  const spaced = value.split("+").join(" ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

function escapeLegacyAuto(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (
      ch === "<" ||
      ch === ">" ||
      ch === '"' ||
      ch === "`" ||
      ch === " " ||
      ch === "\r" ||
      ch === "\n" ||
      ch === "\t" ||
      ch === "{" ||
      ch === "}" ||
      ch === "|" ||
      ch === "\\" ||
      ch === "^"
    ) {
      const code = text.charCodeAt(i);
      out += "%" + code.toString(16).toUpperCase().padStart(2, "0");
    } else {
      out += ch;
    }
  }
  return out;
}

function formatLegacyObject(input: LegacyFormat): string {
  const rawProtocol = typeof input.protocol === "string" ? input.protocol : "";
  const scheme =
    rawProtocol === "" || rawProtocol.endsWith(":")
      ? rawProtocol
      : rawProtocol + ":";
  let host = "";
  if (typeof input.host === "string") {
    host = input.host;
  } else if (typeof input.hostname === "string") {
    host = input.hostname;
    if (host.includes(":") && !host.startsWith("[")) host = "[" + host + "]";
    if (
      input.port !== undefined &&
      input.port !== null &&
      String(input.port) !== ""
    )
      host += ":" + String(input.port);
  }
  let auth = typeof input.auth === "string" ? input.auth : "";
  if (auth !== "") {
    auth = encodeURIComponent(auth).split("%3A").join(":") + "@";
  }
  const slashed = isSlashedProtocol(scheme);
  const emitSlashes =
    input.slashes === true || (slashed && (host !== "" || scheme === "file:"));
  let path =
    typeof input.pathname === "string"
      ? input.pathname.split("?").join("%3F").split("#").join("%23")
      : "";
  if (emitSlashes && host !== "" && path !== "" && !path.startsWith("/"))
    path = "/" + path;
  let search = typeof input.search === "string" ? input.search : "";
  if (search === "" && input.query !== undefined && input.query !== null) {
    if (typeof input.query === "string") {
      search = input.query;
    } else if (typeof input.query === "object") {
      const pairs: string[] = [];
      for (const key of Object.keys(input.query)) {
        const value = input.query[key];
        const items = Array.isArray(value) ? value : [value];
        for (const item of items) {
          const type = typeof item;
          pairs.push(
            encodeURIComponent(key) +
              "=" +
              (type === "string" ||
              type === "boolean" ||
              type === "number" ||
              type === "bigint"
                ? encodeURIComponent(String(item))
                : ""),
          );
        }
      }
      search = pairs.join("&");
    }
  }
  if (search !== "" && !search.startsWith("?")) search = "?" + search;
  const hash = typeof input.hash === "string" ? input.hash : "";
  return (
    scheme +
    (emitSlashes ? "//" : "") +
    auth +
    host +
    path +
    search.split("#").join("%23") +
    (hash !== "" && !hash.startsWith("#") ? "#" : "") +
    hash
  );
}

export class Url {
  protocol: string | null = null;
  slashes: boolean | null = null;
  auth: string | null = null;
  host: string | null = null;
  port: string | null = null;
  hostname: string | null = null;
  hash: string | null = null;
  search: string | null = null;
  query: string | Record<string, string | string[]> | null = null;
  pathname: string | null = null;
  path: string | null = null;
  href: string | null = null;

  parse(
    url: string,
    parseQueryString: boolean = false,
    slashesDenoteHost: boolean = false,
  ): this {
    if (typeof url !== "string")
      throw invalidArgument("url", "of type string", url);
    let rest = url.trim();
    if (rest.length === 0) {
      this.href = "";
      return this;
    }

    // Extract protocol: /^[a-z][a-z0-9+.-]*:/i
    const protoMatch = /^([a-z][a-z0-9+.-]*:)/i.exec(rest);
    let lowerProto = "";
    if (protoMatch !== null) {
      lowerProto = (protoMatch[1] ?? "").toLowerCase();
      this.protocol = lowerProto;
      rest = rest.slice(lowerProto.length);
    }

    let slashes = false;
    if (
      (slashesDenoteHost || lowerProto !== "" || rest.startsWith("//")) &&
      rest.startsWith("//")
    ) {
      if (lowerProto !== "" || slashesDenoteHost) {
        slashes = true;
        this.slashes = true;
        rest = rest.slice(2);
      }
    }

    const hostless =
      lowerProto !== "" && !slashes && !isSlashedProtocol(lowerProto);
    const hasHost =
      !hostless &&
      (slashes || (lowerProto !== "" && isSlashedProtocol(lowerProto)));

    // Extract hash
    const hashIdx = rest.indexOf("#");
    if (hashIdx >= 0) {
      this.hash = escapeLegacyAuto(rest.slice(hashIdx));
      rest = rest.slice(0, hashIdx);
    }

    // Extract search / query
    const qIdx = rest.indexOf("?");
    if (qIdx >= 0) {
      const rawSearch = escapeLegacyAuto(rest.slice(qIdx));
      this.search = rawSearch;
      const rawQuery = rawSearch.slice(1);
      this.query = parseQueryString ? parseLegacyQuery(rawQuery) : rawQuery;
      rest = rest.slice(0, qIdx);
    } else if (parseQueryString) {
      this.search = null;
      this.query = Object.create(null);
    }

    if (hasHost) {
      let hostEnd = rest.length;
      for (let i = 0; i < rest.length; i++) {
        const ch = rest.charAt(i);
        if (ch === "/" || ch === "\\") {
          hostEnd = i;
          break;
        }
      }
      let hostPart = rest.slice(0, hostEnd);
      rest = rest.slice(hostEnd);
      const atIdx = hostPart.lastIndexOf("@");
      if (atIdx >= 0) {
        this.auth = decodeURIComponentSafe(hostPart.slice(0, atIdx));
        hostPart = hostPart.slice(atIdx + 1);
      }
      if (hostPart.startsWith("[")) {
        const close = hostPart.indexOf("]");
        if (close >= 0) {
          this.hostname = hostPart.slice(1, close).toLowerCase();
          const after = hostPart.slice(close + 1);
          if (after.startsWith(":")) {
            const p = after.slice(1);
            if (/^[0-9]+$/.test(p)) this.port = p;
          }
          this.host =
            "[" +
            this.hostname +
            "]" +
            (this.port !== null ? ":" + this.port : "");
        } else {
          this.hostname = hostPart.toLowerCase();
          this.host = this.hostname;
        }
      } else {
        const colon = hostPart.indexOf(":");
        if (colon >= 0) {
          this.hostname = hostPart.slice(0, colon).toLowerCase();
          const p = hostPart.slice(colon + 1);
          if (p !== "" && /^[0-9]+$/.test(p)) this.port = p;
          this.host =
            this.hostname + (this.port !== null ? ":" + this.port : "");
        } else {
          this.hostname = hostPart.toLowerCase();
          this.host = this.hostname;
        }
      }
      if (rest === "" && isSlashedProtocol(lowerProto)) rest = "/";
    }

    if (rest !== "") {
      this.pathname = escapeLegacyAuto(rest);
    }
    if (this.pathname !== null || this.search !== null) {
      this.path = (this.pathname ?? "") + (this.search ?? "");
    }
    this.href = this.format();
    return this;
  }

  format(): string {
    return formatLegacyObject(this);
  }

  resolve(relative: string): string {
    return this.resolveObject(parse(relative, false, true)).format();
  }

  resolveObject(relative: string | Url): Url {
    const rel =
      typeof relative === "string" ? parse(relative, false, true) : relative;
    const result = new Url();
    Object.assign(result, this);
    result.hash = rel.hash;
    if (rel.href === "") {
      result.href = result.format();
      return result;
    }
    if (rel.slashes && !rel.protocol) {
      result.slashes = true;
      result.auth = rel.auth;
      result.host = rel.host;
      result.hostname = rel.hostname;
      result.port = rel.port;
      result.pathname = rel.pathname;
      result.search = rel.search;
      result.query = rel.query;
      result.path = rel.path;
      result.href = result.format();
      return result;
    }
    if (rel.protocol && rel.protocol !== result.protocol) {
      const out = new Url();
      Object.assign(out, rel);
      out.href = out.format();
      return out;
    }
    if (rel.host !== null) {
      result.auth = rel.auth;
      result.host = rel.host;
      result.hostname = rel.hostname;
      result.port = rel.port;
      result.slashes = rel.slashes;
      result.pathname = rel.pathname;
      result.search = rel.search;
      result.query = rel.query;
      result.path = (result.pathname ?? "") + (result.search ?? "");
      result.href = result.format();
      return result;
    }
    if (rel.pathname === null) {
      if (rel.search !== null) {
        result.search = rel.search;
        result.query = rel.query;
      }
      result.path = (result.pathname ?? "") + (result.search ?? "");
      result.href = result.format();
      return result;
    }
    const basePath = result.pathname ?? "";
    let merged: string;
    if (rel.pathname.startsWith("/")) {
      merged = rel.pathname;
    } else {
      const slash = basePath.lastIndexOf("/");
      merged = (slash < 0 ? "" : basePath.slice(0, slash + 1)) + rel.pathname;
    }
    const leadingSlash = merged.startsWith("/");
    const segments = merged.split("/");
    const stack: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i] ?? "";
      if (seg === ".") {
        if (i === segments.length - 1) stack.push("");
      } else if (seg === "..") {
        if (stack.length > 0 && stack[stack.length - 1] !== "") stack.pop();
        if (i === segments.length - 1) stack.push("");
      } else {
        stack.push(seg);
      }
    }
    let resolvedPath = stack.join("/");
    if (leadingSlash && !resolvedPath.startsWith("/"))
      resolvedPath = "/" + resolvedPath;
    result.pathname = resolvedPath;
    result.search = rel.search;
    result.query = rel.query;
    result.path = (result.pathname ?? "") + (result.search ?? "");
    result.href = result.format();
    return result;
  }
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parse(
  urlString: string,
  parseQueryString: boolean = false,
  slashesDenoteHost: boolean = false,
): Url {
  return new Url().parse(urlString, parseQueryString, slashesDenoteHost);
}

export function resolve(from: string, to: string): string {
  return parse(from, false, true).resolve(to);
}

export function resolveObject(
  source: string | Url,
  relative: string | Url,
): Url {
  const base = typeof source === "string" ? parse(source, false, true) : source;
  return base.resolveObject(relative);
}

export function format(
  input: URL | string | LegacyFormat,
  options?: FormatOptions,
): string {
  if (typeof input === "string") {
    return parse(input).format();
  }
  if (input instanceof URL) {
    if (
      options !== null &&
      options !== undefined &&
      (typeof options !== "object" || Array.isArray(options))
    )
      throw invalidArgument("options", "of type object", options);
    const href = input.href;
    const hash = href.indexOf("#");
    const beforeHash = hash < 0 ? href : href.slice(0, hash);
    const question = beforeHash.indexOf("?");
    let output = question < 0 ? beforeHash : beforeHash.slice(0, question);
    const protocol = input.protocol;
    const start = protocol.length + 2;
    if (output.slice(protocol.length, start) === "//") {
      const end = output.indexOf("/", start);
      const path = end < 0 ? "" : output.slice(end);
      const credentials = input.username !== "" || input.password !== "";
      const auth =
        (options?.auth === undefined || options.auth) && credentials
          ? input.username +
            (input.password === "" ? "" : ":" + input.password) +
            "@"
          : "";
      const host = options?.unicode
        ? domainToUnicode(input.hostname)
        : input.hostname;
      output =
        protocol +
        "//" +
        auth +
        host +
        (input.port === "" ? "" : ":" + input.port) +
        path;
    }
    if (question >= 0 && (options?.search === undefined || options.search))
      output += beforeHash.slice(question);
    if (hash >= 0 && (options?.fragment === undefined || options.fragment))
      output += href.slice(hash);
    return output;
  }
  if (input === null || typeof input !== "object")
    throw invalidArgument("urlObject", "of type object", input);
  return formatLegacyObject(input);
}

export function fileURLToPathBuffer(
  path: string | URL,
  options?: { readonly windows?: boolean },
): Buffer {
  return Buffer.from(fileURLToPath(path, options), "utf8");
}

export default {
  URL: URLConstructor,
  URLSearchParams: ParamsConstructor,
  URLPattern,
  Url,
  domainToASCII,
  domainToUnicode,
  fileURLToPath,
  fileURLToPathBuffer,
  pathToFileURL,
  urlToHttpOptions,
  format,
  parse,
  resolve,
  resolveObject,
};
