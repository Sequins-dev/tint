import { invalidArgument } from "./coded-errors.ts";

export interface ParsedPath {
  readonly root: string;
  readonly dir: string;
  readonly base: string;
  readonly ext: string;
  readonly name: string;
}
export interface PathFormat {
  readonly root?: string;
  readonly dir?: string;
  readonly base?: string;
  readonly ext?: string;
  readonly name?: string;
}
export interface PathAPI {
  sep: string;
  delimiter: string;
  resolve: (...paths: string[]) => string;
  normalize: (path: string) => string;
  isAbsolute: (path: string) => boolean;
  join: (...paths: string[]) => string;
  relative: (from: string, to: string) => string;
  toNamespacedPath: (path: string) => string;
  dirname: (path: string) => string;
  basename: (path: string, suffix?: string) => string;
  extname: (path: string) => string;
  format: (pathObject: PathFormat) => string;
  parse: (path: string) => ParsedPath;
  matchesGlob: (path: string, pattern: string) => boolean;
  posix: PathAPI | undefined;
  win32: PathAPI | undefined;
}
interface Root {
  readonly device: string;
  readonly end: number;
  readonly absolute: boolean;
}

function check(path: unknown, name: string): string {
  if (typeof path !== "string")
    throw invalidArgument(name, "of type string", path);
  return path;
}

function letter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

export interface PosixPathHost {
  readonly normalize: (path: string) => string;
  readonly resolve: (resolved: string, absolute: boolean) => string;
  readonly relative: (from: string, to: string) => string;
}

export function createPath(
  windows: boolean,
  currentDirectory: () => string,
  posixHost?: PosixPathHost,
): PathAPI {
  const sep = windows ? "\\" : "/";
  function isSepCode(code: number): boolean {
    return code === 47 || (windows && code === 92);
  }
  function root(path: string): Root {
    const len = path.length;
    if (len > 0 && isSepCode(path.charCodeAt(0))) {
      if (windows && len > 1 && isSepCode(path.charCodeAt(1))) {
        let end = 2;
        while (end < len && !isSepCode(path.charCodeAt(end))) end++;
        const server = path.slice(2, end);
        while (end < len && isSepCode(path.charCodeAt(end))) end++;
        const start = end;
        while (end < len && !isSepCode(path.charCodeAt(end))) end++;
        if (server !== "" && end !== start) {
          const device = "\\\\" + server + "\\" + path.slice(start, end);
          return {
            device,
            end: end < len && isSepCode(path.charCodeAt(end)) ? end + 1 : end,
            absolute: true,
          };
        }
      }
      return { device: "", end: 1, absolute: true };
    }
    if (
      windows &&
      len >= 2 &&
      letter(path.charCodeAt(0)) &&
      path.charCodeAt(1) === 58
    ) {
      const absolute = len > 2 && isSepCode(path.charCodeAt(2));
      return { device: path.slice(0, 2), end: absolute ? 3 : 2, absolute };
    }
    return { device: "", end: 0, absolute: false };
  }

  function reduce(path: string, absolute: boolean): string {
    const parts: string[] = [];
    const len = path.length;
    let start = 0;
    if (!windows) {
      while (start <= len) {
        const slash = path.indexOf("/", start);
        const end = slash === -1 ? len : slash;
        const segLen = end - start;
        if (segLen === 0) {
          // skip empty segment
        } else if (segLen === 1 && path.charCodeAt(start) === 46) {
          // skip "."
        } else if (
          segLen === 2 &&
          path.charCodeAt(start) === 46 &&
          path.charCodeAt(start + 1) === 46
        ) {
          if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
          else if (!absolute) parts.push("..");
        } else {
          parts.push(path.slice(start, end));
        }
        if (slash === -1) break;
        start = slash + 1;
      }
      return parts.join("/");
    }
    for (let end = 0; end <= len; end++) {
      if (end !== len && !isSepCode(path.charCodeAt(end))) continue;
      const segLen = end - start;
      if (segLen === 0) {
        // skip empty
      } else if (segLen === 1 && path.charCodeAt(start) === 46) {
        // skip "."
      } else if (
        segLen === 2 &&
        path.charCodeAt(start) === 46 &&
        path.charCodeAt(start + 1) === 46
      ) {
        if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
        else if (!absolute) parts.push("..");
      } else {
        parts.push(path.slice(start, end));
      }
      start = end + 1;
    }
    return parts.join(sep);
  }

  function isCleanPosix(path: string): boolean {
    const len = path.length;
    if (len === 0) return false;
    if (path.indexOf("//") !== -1) return false;
    const dot = path.indexOf(".");
    if (dot !== -1) {
      let idx = dot;
      while (idx !== -1) {
        const prevIsStartOrSlash = idx === 0 || path.charCodeAt(idx - 1) === 47;
        if (prevIsStartOrSlash) {
          const next = idx + 1;
          if (next === len || path.charCodeAt(next) === 47) return false;
          if (
            path.charCodeAt(next) === 46 &&
            (next + 1 === len || path.charCodeAt(next + 1) === 47)
          )
            return false;
        }
        idx = path.indexOf(".", idx + 1);
      }
    }
    return true;
  }

  function resolve(...paths: string[]): string {
    if (!windows) {
      let resolved = "";
      let absolute = false;
      for (let i = paths.length - 1; i >= -1 && !absolute; i--) {
        const path =
          i === -1 ? currentDirectory() : check(paths[i], "paths[" + i + "]");
        if (path.length === 0) continue;
        resolved = resolved === "" ? path : path + "/" + resolved;
        absolute = path.charCodeAt(0) === 47;
      }
      if (posixHost !== undefined) return posixHost.resolve(resolved, absolute);
      if (absolute && isCleanPosix(resolved)) {
        return resolved.length > 1 &&
          resolved.charCodeAt(resolved.length - 1) === 47
          ? resolved.slice(0, -1)
          : resolved;
      }
      const body = reduce(absolute ? resolved.slice(1) : resolved, absolute);
      return (absolute ? "/" : "") + body || ".";
    }
    let device = "",
      tail = "";
    let absolute = false;
    for (let i = paths.length - 1; i >= -1; i--) {
      const path =
        i === -1 ? currentDirectory() : check(paths[i], "paths[" + i + "]");
      if (path.length === 0) continue;
      const parsed = root(path);
      if (parsed.device !== "") {
        if (
          device !== "" &&
          parsed.device.toLowerCase() !== device.toLowerCase()
        ) {
          if (i !== -1) continue;
          absolute = true;
          break;
        }
        if (device === "") device = parsed.device;
      }
      if (!absolute) {
        tail = path.slice(parsed.end) + sep + tail;
        absolute = parsed.absolute;
      }
      if (absolute && (!windows || device !== "")) break;
    }
    const body = reduce(tail, absolute);
    if (
      body === "" &&
      (device.startsWith("\\\\?\\") || device.startsWith("\\\\.\\"))
    )
      return device;
    return device + (absolute ? sep : "") + body || ".";
  }

  function normalizeRoot(path: string): Root {
    const len = path.length;
    if (
      windows &&
      len >= 2 &&
      isSepCode(path.charCodeAt(0)) &&
      isSepCode(path.charCodeAt(1))
    ) {
      let end = 2;
      while (end < len && !isSepCode(path.charCodeAt(end))) end++;
      const server = path.slice(2, end);
      if (
        (server === "?" || server === ".") &&
        end < len &&
        isSepCode(path.charCodeAt(end))
      ) {
        let afterSep = end;
        while (afterSep < len && isSepCode(path.charCodeAt(afterSep)))
          afterSep++;
        if (afterSep < len) {
          return {
            device: "\\\\" + server,
            end: afterSep,
            absolute: true,
          };
        }
      }
    }
    return root(path);
  }

  function normalize(path: string): string {
    path = check(path, "path");
    const len = path.length;
    if (len === 0) return ".";
    if (!windows) {
      if (posixHost !== undefined) return posixHost.normalize(path);
      if (isCleanPosix(path)) return path;
      const isAbs = path.charCodeAt(0) === 47;
      const trailingSep = path.charCodeAt(len - 1) === 47;
      let body = reduce(isAbs ? path.slice(1) : path, isAbs);
      if (body === "" && !isAbs) body = ".";
      if (body !== "" && trailingSep) body += "/";
      return (isAbs ? "/" : "") + body;
    }
    const parsed = normalizeRoot(path);
    const trailingSep = isSepCode(path.charCodeAt(len - 1));
    let body = reduce(
      parsed.end === 0 ? path : path.slice(parsed.end),
      parsed.absolute,
    );
    if (body === "" && !parsed.absolute) body = ".";
    if (body !== "" && trailingSep) body += sep;
    if (
      body === "" &&
      !trailingSep &&
      (parsed.device.startsWith("\\\\?\\") ||
        parsed.device.startsWith("\\\\.\\"))
    )
      return parsed.device;
    if (
      windows &&
      parsed.device === "" &&
      !parsed.absolute &&
      (root(body).device !== "" ||
        (body.length > 1 && body.endsWith(":")) ||
        body.includes(":\\"))
    )
      body = ".\\" + body;
    return parsed.device + (parsed.absolute ? sep : "") + body;
  }

  function join(...paths: string[]): string {
    let joined = "";
    let first = "";
    for (let i = 0; i < paths.length; i++) {
      const path = check(paths[i], "paths[" + i + "]");
      if (path === "") continue;
      if (first === "") first = path;
      joined += (joined === "" ? "" : sep) + path;
    }
    if (
      windows &&
      joined.length >= 2 &&
      isSepCode(joined.charCodeAt(0)) &&
      isSepCode(joined.charCodeAt(1)) &&
      !(
        first.length > 2 &&
        isSepCode(first.charCodeAt(1)) &&
        !isSepCode(first.charCodeAt(2))
      )
    ) {
      let start = 1;
      while (start < joined.length && isSepCode(joined.charCodeAt(start)))
        start++;
      joined = sep + joined.slice(start);
    }
    return normalize(joined);
  }

  function relative(from: string, to: string): string {
    from = check(from, "from");
    to = check(to, "to");
    if (from === to) return "";
    if (!windows) {
      if (posixHost !== undefined) return posixHost.relative(from, to);
      const a =
        from.length > 0 && from.charCodeAt(0) === 47 && isCleanPosix(from)
          ? from.length > 1 && from.charCodeAt(from.length - 1) === 47
            ? from.slice(0, -1)
            : from
          : resolve(from);
      const b =
        to.length > 0 && to.charCodeAt(0) === 47 && isCleanPosix(to)
          ? to.length > 1 && to.charCodeAt(to.length - 1) === 47
            ? to.slice(0, -1)
            : to
          : resolve(to);
      if (a === b) return "";
      const aLen = a.length;
      const bLen = b.length;
      if (aLen === 1) return b.slice(1);
      if (bLen > aLen && b.charCodeAt(aLen) === 47 && b.startsWith(a)) {
        return b.slice(aLen + 1);
      }
      let commonEnd = 0;
      const minLen = aLen < bLen ? aLen : bLen;
      let i = 1;
      for (; i < minLen; i++) {
        const ca = a.charCodeAt(i);
        if (ca !== b.charCodeAt(i)) break;
        if (ca === 47) commonEnd = i;
      }
      if (i === minLen) {
        if (aLen === bLen) return "";
        if (aLen < bLen && b.charCodeAt(i) === 47) commonEnd = i;
        else if (bLen < aLen && a.charCodeAt(i) === 47) commonEnd = i;
      }
      let out = "";
      for (let k = commonEnd + 1; k <= aLen; k++) {
        if (k === aLen || a.charCodeAt(k) === 47) {
          out = out === "" ? ".." : out + "/..";
        }
      }
      if (commonEnd + 1 < bLen) {
        const tail = b.slice(commonEnd + 1);
        return out === "" ? tail : out + "/" + tail;
      }
      return out;
    }
    const a = resolve(from),
      b = resolve(to);
    if (windows && a.toLowerCase() === b.toLowerCase()) return "";
    const fromParts = relativeParts(a);
    const toParts = relativeParts(b);
    let common = 0;
    while (common < fromParts.length && common < toParts.length) {
      const x = fromParts[common],
        y = toParts[common];
      if (
        x === undefined ||
        y === undefined ||
        (windows ? x.toLowerCase() !== y.toLowerCase() : x !== y)
      )
        break;
      common++;
    }
    if (windows && common === 0 && fromParts.length > 0 && toParts.length > 0)
      return b;
    // A UNC spelling and a root-relative spelling can have identical
    // components. Win32 relative retains the final component in that case.
    if (
      windows &&
      common > 0 &&
      common === fromParts.length &&
      common === toParts.length
    )
      common--;
    const output: string[] = [];
    for (let i = common; i < fromParts.length; i++) output.push("..");
    return output.concat(toParts.slice(common)).join(sep);
  }

  function relativeParts(path: string): string[] {
    let start = 0;
    const len = path.length;
    while (start < len && isSepCode(path.charCodeAt(start))) start++;
    const parts = path.slice(start).split(sep);
    if (parts[parts.length - 1] === "") parts.pop();
    return parts;
  }

  function scan(path: string, minimum: number): { start: number; end: number } {
    let end = path.length;
    while (end > minimum && isSepCode(path.charCodeAt(end - 1))) end--;
    if (!windows) {
      if (end <= minimum) return { start: end, end };
      const slash = path.lastIndexOf("/", end - 1);
      const start = slash >= minimum ? slash + 1 : minimum;
      return { start, end };
    }
    let start = end;
    while (start > minimum && !isSepCode(path.charCodeAt(start - 1))) start--;
    return { start, end };
  }

  function extension(base: string): string {
    const dot = base.lastIndexOf(".");
    return dot < 1 || base === ".." ? "" : base.slice(dot);
  }

  function parse(path: string): ParsedPath {
    path = check(path, "path");
    if (!windows) {
      const len = path.length;
      const isAbs = len > 0 && path.charCodeAt(0) === 47;
      const rootEnd = isAbs ? 1 : 0;
      let end = len;
      while (end > rootEnd && path.charCodeAt(end - 1) === 47) end--;
      const slash = end > rootEnd ? path.lastIndexOf("/", end - 1) : -1;
      const start = slash >= rootEnd ? slash + 1 : rootEnd;
      const base = path.slice(start, end);
      const ext = base === ".." && start === 1 && isAbs ? "." : extension(base);
      const prefix = isAbs ? "/" : "";
      return {
        root: prefix,
        dir: start > rootEnd ? path.slice(0, start - 1) : prefix,
        base,
        ext,
        name: ext.length === 0 ? base : base.slice(0, base.length - ext.length),
      };
    }
    const parsed = root(path);
    const segment = scan(path, parsed.end);
    const base = path.slice(segment.start, segment.end);
    const ext =
      !windows && base === ".." && segment.start === 1 && parsed.absolute
        ? "."
        : extension(base);
    const prefix = path.slice(0, parsed.end);
    return {
      root: prefix,
      dir:
        segment.start > parsed.end ? path.slice(0, segment.start - 1) : prefix,
      base,
      ext,
      name: base.slice(0, base.length - ext.length),
    };
  }

  function expandBraces(pattern: string): string[] {
    const open = pattern.indexOf("{");
    if (open < 0) return [pattern];
    let depth = 0;
    let close = -1;
    const parts: string[] = [];
    let partStart = open + 1;
    for (let i = open; i < pattern.length; i++) {
      const ch = pattern.charAt(i);
      if (!windows && ch === "\\") {
        i++;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          parts.push(pattern.slice(partStart, i));
          close = i;
          break;
        }
      } else if (ch === "," && depth === 1) {
        parts.push(pattern.slice(partStart, i));
        partStart = i + 1;
      }
    }
    if (close < 0 || parts.length <= 1) return [pattern];
    const prefix = pattern.slice(0, open);
    const suffix = pattern.slice(close + 1);
    const expanded: string[] = [];
    for (const part of parts) {
      for (const tail of expandBraces(prefix + part + suffix))
        expanded.push(tail);
    }
    return expanded;
  }

  function matchSegment(seg: string, pat: string): boolean {
    if (seg.startsWith(".") && !pat.startsWith(".")) return false;
    const s = windows ? seg.toLowerCase() : seg;
    const p = windows ? pat.toLowerCase() : pat;
    const sLen = s.length;
    const pLen = p.length;
    function matchAt(si: number, pi: number): boolean {
      while (pi < pLen) {
        const ch = p.charAt(pi);
        if (ch === "*") {
          while (pi < pLen && p.charAt(pi) === "*") pi++;
          if (pi === pLen) return true;
          for (let next = si; next <= sLen; next++) {
            if (matchAt(next, pi)) return true;
          }
          return false;
        }
        if (si >= sLen) return false;
        if (ch === "?") {
          si++;
          pi++;
        } else if (ch === "[") {
          let close = pi + 1;
          let negate = false;
          if (
            close < pLen &&
            (p.charAt(close) === "!" || p.charAt(close) === "^")
          ) {
            negate = true;
            close++;
          }
          if (close < pLen && p.charAt(close) === "]") close++;
          while (close < pLen && p.charAt(close) !== "]") close++;
          if (close >= pLen) {
            if (s.charAt(si) !== "[") return false;
            si++;
            pi++;
            continue;
          }
          const target = s.charCodeAt(si);
          let matched = false;
          let k = pi + 1 + (negate ? 1 : 0);
          while (k < close) {
            const c1 = p.charCodeAt(k);
            if (k + 2 < close && p.charAt(k + 1) === "-") {
              const c2 = p.charCodeAt(k + 2);
              if (target >= c1 && target <= c2) matched = true;
              k += 3;
            } else {
              if (target === c1) matched = true;
              k++;
            }
          }
          if (matched === negate) return false;
          si++;
          pi = close + 1;
        } else {
          let expected = ch;
          if (!windows && ch === "\\" && pi + 1 < pLen) {
            pi++;
            expected = p.charAt(pi);
          }
          if (s.charAt(si) !== expected) return false;
          si++;
          pi++;
        }
      }
      return si === sLen;
    }
    return matchAt(0, 0);
  }

  function matchSegments(
    pathSegs: readonly string[],
    patSegs: readonly string[],
  ): boolean {
    const memo = new Set<number>();
    const stride = patSegs.length + 1;
    function walk(si: number, pi: number): boolean {
      const key = si * stride + pi;
      if (memo.has(key)) return false;
      memo.add(key);
      if (pi === patSegs.length) return si === pathSegs.length;
      const pat = patSegs[pi] ?? "";
      if (pat === "**") {
        if (walk(si, pi + 1)) return true;
        if (si < pathSegs.length) {
          const seg = pathSegs[si] ?? "";
          if (!seg.startsWith(".") && walk(si + 1, pi)) return true;
        }
        return false;
      }
      if (si >= pathSegs.length) return false;
      const seg = pathSegs[si] ?? "";
      if (!matchSegment(seg, pat)) return false;
      return walk(si + 1, pi + 1);
    }
    return walk(0, 0);
  }

  function splitGlobSegments(value: string): string[] {
    const normalized = windows ? value.split("\\").join("/") : value;
    const raw = normalized.split("/");
    const out: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      const part = raw[i] ?? "";
      if (i === 0 && part === "") out.push("");
      else if (part !== "") out.push(part);
    }
    return out;
  }

  function matchesGlob(path: string, pattern: string): boolean {
    path = check(path, "path");
    pattern = check(pattern, "pattern");
    const pathSegs = splitGlobSegments(path);
    for (const expanded of expandBraces(pattern)) {
      if (matchSegments(pathSegs, splitGlobSegments(expanded))) return true;
    }
    return false;
  }

  return {
    sep,
    delimiter: windows ? ";" : ":",
    resolve,
    normalize,
    join,
    relative,
    parse,
    matchesGlob,
    isAbsolute(path: string): boolean {
      return root(check(path, "path")).absolute;
    },
    toNamespacedPath(path: string): string {
      if (!windows || typeof path !== "string" || path.length === 0)
        return path;
      const full = resolve(path);
      if (full.length <= 2) return path;
      if (full.startsWith("\\\\")) {
        const third = full.charCodeAt(2);
        if (third !== 63 && third !== 46) return "\\\\?\\UNC\\" + full.slice(2);
        return full;
      }
      if (letter(full.charCodeAt(0)) && full.slice(1, 3) === ":\\")
        return "\\\\?\\" + full;
      return full;
    },
    dirname(path: string): string {
      path = check(path, "path");
      const parsed = root(path);
      const segment = scan(path, parsed.end);
      if (!windows && segment.start === 2 && path.startsWith("//")) return "//";
      return (
        (segment.start > parsed.end
          ? path.slice(0, segment.start - 1)
          : path.slice(0, parsed.end)) || "."
      );
    },
    basename(path: string, suffix?: string): string {
      if (suffix !== undefined) suffix = check(suffix, "suffix");
      path = check(path, "path");
      let start = 0;
      let end = -1;
      let matchedSlash = true;
      if (
        windows &&
        path.length >= 2 &&
        letter(path.charCodeAt(0)) &&
        path.charAt(1) === ":"
      )
        start = 2;
      if (
        suffix !== undefined &&
        suffix.length > 0 &&
        suffix.length <= path.length
      ) {
        if (suffix === path) return "";
        let extIdx = suffix.length - 1;
        let firstNonSlashEnd = -1;
        for (let i = path.length - 1; i >= start; --i) {
          const isSep = isSepCode(path.charCodeAt(i));
          if (isSep) {
            if (!matchedSlash) {
              start = i + 1;
              break;
            }
          } else {
            if (firstNonSlashEnd === -1) {
              matchedSlash = false;
              firstNonSlashEnd = i + 1;
            }
            if (extIdx >= 0) {
              if (path.charCodeAt(i) === suffix.charCodeAt(extIdx)) {
                if (--extIdx === -1) end = i;
              } else {
                extIdx = -1;
                end = firstNonSlashEnd;
              }
            }
          }
        }
        if (start === end) end = firstNonSlashEnd;
        else if (end === -1) end = path.length;
        return path.slice(start, end);
      }
      for (let i = path.length - 1; i >= start; --i) {
        if (isSepCode(path.charCodeAt(i))) {
          if (!matchedSlash) {
            start = i + 1;
            break;
          }
        } else if (end === -1) {
          matchedSlash = false;
          end = i + 1;
        }
      }
      if (end === -1) return "";
      return path.slice(start, end);
    },
    extname(path: string): string {
      path = check(path, "path");
      const minimum =
        windows && letter(path.charCodeAt(0)) && path.charAt(1) === ":" ? 2 : 0;
      const segment = scan(path, minimum);
      return extension(path.slice(segment.start, segment.end));
    },
    format(pathObject: PathFormat): string {
      if (
        typeof pathObject !== "object" ||
        pathObject === null ||
        Array.isArray(pathObject)
      )
        throw invalidArgument("pathObject", "of type object", pathObject);
      const directory = pathObject.dir || pathObject.root;
      const ext = pathObject.ext || "";
      const base =
        pathObject.base ||
        (pathObject.name || "") +
          (ext === "" || ext.startsWith(".") ? ext : "." + ext);
      return directory
        ? directory + (directory === pathObject.root ? "" : sep) + base
        : base;
    },
    posix: undefined,
    win32: undefined,
  };
}
