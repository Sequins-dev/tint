import { posix } from "./path-variants.ts";
import { pathArgument, type PathLike } from "./fs-common.ts";
import {
  Dirent,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "./fs-sync.ts";
import { Blob } from "./web-fetch-types.ts";

export interface GlobOptions {
  readonly cwd?: PathLike;
  readonly exclude?: ((entry: string | Dirent) => boolean) | readonly string[];
  readonly withFileTypes?: boolean;
}

export interface DisposableTempDir {
  readonly path: string;
  remove(): void;
}

export interface AsyncDisposableTempDir {
  readonly path: string;
  remove(): Promise<void>;
}

function normalizePatterns(pattern: string | readonly string[]): string[] {
  if (typeof pattern === "string") return [pattern];
  if (Array.isArray(pattern)) {
    const out: string[] = [];
    for (let i = 0; i < pattern.length; i++) {
      const p = pattern[i];
      if (typeof p !== "string") {
        throw new TypeError('The "pattern" argument must be of type string');
      }
      out.push(p);
    }
    return out;
  }
  throw new TypeError(
    'The "pattern" argument must be of type string or an instance of Array',
  );
}

function shouldExclude(
  exclude: GlobOptions["exclude"],
  relPath: string,
  entry: Dirent,
  withFileTypes: boolean,
): boolean {
  if (exclude === undefined) return false;
  if (typeof exclude === "function") {
    return Boolean(exclude(withFileTypes ? entry : relPath));
  }
  if (Array.isArray(exclude)) {
    for (let i = 0; i < exclude.length; i++) {
      const pat = exclude[i];
      if (typeof pat === "string" && posix.matchesGlob(relPath, pat)) {
        return true;
      }
    }
  }
  return false;
}

function matchesAnyPattern(
  relPath: string,
  patterns: readonly string[],
): boolean {
  for (let i = 0; i < patterns.length; i++) {
    const pat = patterns[i];
    if (pat !== undefined && posix.matchesGlob(relPath, pat)) {
      return true;
    }
  }
  return false;
}

export function globSync(
  pattern: string | readonly string[],
  options?: GlobOptions,
): (string | Dirent)[] {
  const patterns = normalizePatterns(pattern);
  const cwd =
    options?.cwd !== undefined
      ? pathArgument(options.cwd, "options.cwd").text
      : ".";
  const withFileTypes = options?.withFileTypes === true;
  const exclude = options?.exclude;
  const results: (string | Dirent)[] = [];
  const seen = new Set<string>();

  function walk(absDir: string, relPrefix: string): void {
    let entries: unknown;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    if (!Array.isArray(entries)) return;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!(entry instanceof Dirent)) continue;
      const name = String(entry.name);
      const rel = relPrefix.length > 0 ? relPrefix + "/" + name : name;
      if (shouldExclude(exclude, rel, entry, withFileTypes)) continue;
      if (matchesAnyPattern(rel, patterns) && !seen.has(rel)) {
        seen.add(rel);
        results.push(withFileTypes ? entry : rel);
      }
      if (entry.isDirectory()) {
        walk(absDir === "." ? name : absDir + "/" + name, rel);
      }
    }
  }

  let rootExists = false;
  try {
    statSync(cwd);
    rootExists = true;
  } catch {}
  if (rootExists) {
    walk(cwd, "");
  }
  return results;
}

export function glob(
  pattern: string | readonly string[],
  optionsOrCallback?:
    | GlobOptions
    | ((error: Error | null, matches?: (string | Dirent)[]) => void),
  maybeCallback?: (error: Error | null, matches?: (string | Dirent)[]) => void,
): void {
  const cb =
    typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback;
  const opts =
    typeof optionsOrCallback === "function" ? undefined : optionsOrCallback;
  if (typeof cb !== "function") {
    throw new TypeError('The "callback" argument must be of type function');
  }
  queueMicrotask(() => {
    try {
      const matches = globSync(pattern, opts);
      cb(null, matches);
    } catch (err) {
      cb(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export async function* globAsync(
  pattern: string | readonly string[],
  options?: GlobOptions,
): AsyncIterableIterator<string | Dirent> {
  const matches = globSync(pattern, options);
  for (let i = 0; i < matches.length; i++) {
    const item = matches[i];
    if (item !== undefined) yield item;
  }
}

export function mkdtempDisposableSync(
  prefix: PathLike,
  options?: string | { readonly encoding?: string | null },
): DisposableTempDir {
  const created = String(mkdtempSync(prefix, options));
  const remove = (): void => {
    rmSync(created, { recursive: true, force: true });
  };
  const result: DisposableTempDir = {
    path: created,
    remove,
  };
  const disposeSym: unknown = Reflect.get(Symbol, "dispose");
  if (typeof disposeSym === "symbol") {
    Reflect.set(result, disposeSym, remove);
  }
  return result;
}

export async function mkdtempDisposable(
  prefix: PathLike,
  options?: string | { readonly encoding?: string | null },
): Promise<AsyncDisposableTempDir> {
  const created = String(mkdtempSync(prefix, options));
  const remove = async (): Promise<void> => {
    rmSync(created, { recursive: true, force: true });
  };
  const result: AsyncDisposableTempDir = {
    path: created,
    remove,
  };
  const asyncDisposeSym: unknown = Reflect.get(Symbol, "asyncDispose");
  if (typeof asyncDisposeSym === "symbol") {
    Reflect.set(result, asyncDisposeSym, remove);
  }
  return result;
}

export async function openAsBlob(
  path: PathLike,
  options?: { readonly type?: string },
): Promise<Blob> {
  const data = readFileSync(path);
  const bytes =
    data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
  return new Blob([bytes], { type: options?.type ?? "" });
}
