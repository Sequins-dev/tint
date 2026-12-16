import {
  parseJSONText,
  type JSONNode,
} from "@tint/foundation/text/json-syntax";
import { readFile, type FileHost } from "@tint/platform/files/service";
import type { NativeTarget } from "@tint/platform/target";
import {
  nodeBuiltins,
  registeredNodeBuiltins,
  type ImportMapping,
} from "@tint/source/resolver";
import { createSourceText } from "@tint/source/text";
import {
  parseModule,
  visitModule,
  type Expression,
  type Module,
} from "@tint/typescript/syntax";
import {
  isCommonJsModuleId,
  sourceLanguageForId,
} from "@tint/typescript/modules";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  eventLoopNodeBuiltins,
  scanEventLoopGlobals,
} from "./general-globals.ts";
import {
  buildCommonJsEsmFacadeModule,
  buildCommonJsFactoryModule,
  buildCommonJsGlobalModule,
  buildCommonJsRuntimeModule,
  buildJsonCommonJsFactoryModule,
  detectModuleFormat,
  parseCommonJsSource,
  type CommonJsDependencyBinding,
  type CommonJsLegacyTargets,
  type DetectedModuleFormat,
  type ParsedCommonJsModule,
} from "./cjs-compat.ts";

const maxSourceFileBytes = 67108864;

export interface EventLoopGlobalReference {
  readonly moduleId: string;
  readonly name: string;
}

export interface LoadedEntryGraph {
  readonly entryId: string;
  readonly modules: readonly SourceModule[];
  readonly workspaceRoots: readonly string[];
  readonly usesNodeBuiltins: boolean;
  readonly usesNodeEventLoop: boolean;
  readonly usesNodeWorkers: boolean;
  readonly usesNodeCrypto: boolean;
  readonly eventLoopGlobalReferences: readonly EventLoopGlobalReference[];
  readonly eventLoopNodeBuiltins: readonly string[];
}

export type EntryLoadResult =
  | { readonly ok: true; readonly value: LoadedEntryGraph }
  | { readonly ok: false; readonly error: string };

export interface EntryLoadOptions {
  readonly target: NativeTarget;
  readonly mappings: readonly ImportMapping[];
  readonly workspaceRoot?: string;
  readonly workspaceFileIds?: ReadonlySet<string>;
  /** Whether to enable automatic CommonJS compatibility (default: true). */
  readonly commonjs?: boolean;
}

export function normalizePosixPath(raw: string): string {
  const absolute = raw.startsWith("/");
  const segments = raw.split("/");
  const stack: string[] = [];
  for (const segment of segments) {
    if (segment === undefined || segment.length === 0 || segment === ".")
      continue;
    if (segment === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop();
      else if (!absolute) stack.push("..");
    } else {
      stack.push(segment);
    }
  }
  const joined = stack.join("/");
  if (absolute) return "/" + joined;
  return joined.length === 0 ? "." : joined;
}

export function dirnamePosixPath(path: string): string {
  const normalized = normalizePosixPath(path);
  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return ".";
  return slash === 0 ? "/" : normalized.slice(0, slash);
}

export function joinPosixPath(base: string, relative: string): string {
  if (relative.startsWith("/")) return normalizePosixPath(relative);
  if (base === "." || base.length === 0) return normalizePosixPath(relative);
  return normalizePosixPath(base + (base.endsWith("/") ? "" : "/") + relative);
}

function tryReadBytes(
  host: FileHost<number>,
  path: string,
): Uint8Array | undefined {
  const loaded = readFile<number>(host, path, maxSourceFileBytes);
  return loaded.ok ? loaded.value : undefined;
}

function resolveRealPath(
  host: FileHost<number>,
  rawPath: string,
  realPathCache: Map<string, string>,
  readLinkCache: Map<string, string>,
): string {
  const normalized = normalizePosixPath(rawPath);
  const readLink = host.readLink;
  if (readLink === undefined) return normalized;
  const cached = realPathCache.get(normalized);
  if (cached !== undefined) return cached;

  let current = normalized;
  for (let hops = 0; hops < 40; hops++) {
    const isAbs = current.startsWith("/");
    const parts = current.split("/");
    let prefix = "";
    let replaced = false;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part === undefined || part.length === 0) continue;
      const nextPrefix = isAbs
        ? prefix + "/" + part
        : prefix.length === 0
          ? part
          : prefix + "/" + part;
      let target = readLinkCache.get(nextPrefix);
      if (target === undefined) {
        const res = readLink(nextPrefix);
        target = res.ok ? res.value : "\0";
        readLinkCache.set(nextPrefix, target);
      }
      if (target !== "\0") {
        const restParts: string[] = [];
        for (let j = i + 1; j < parts.length; j++) {
          const restPart = parts[j];
          if (restPart !== undefined && restPart.length > 0)
            restParts.push(restPart);
        }
        const suffix = restParts.length > 0 ? "/" + restParts.join("/") : "";
        if (target.startsWith("/")) {
          current = normalizePosixPath(target + suffix);
        } else {
          const base = isAbs
            ? prefix.length === 0
              ? "/"
              : prefix
            : prefix.length === 0
              ? "."
              : prefix;
          current = normalizePosixPath(joinPosixPath(base, target) + suffix);
        }
        replaced = true;
        break;
      }
      prefix = nextPrefix;
    }
    if (!replaced) break;
  }

  realPathCache.set(normalized, current);
  return current;
}

function resolveFileCandidate(
  host: FileHost<number>,
  candidate: string,
  allowCommonJs: boolean = false,
  realPathCache?: Map<string, string>,
  readLinkCache?: Map<string, string>,
  allowDirectoryPackageMain: boolean = true,
): { readonly path: string; readonly bytes: Uint8Array } | undefined {
  function found(
    path: string,
    bytes: Uint8Array,
  ): { readonly path: string; readonly bytes: Uint8Array } {
    if (realPathCache === undefined || readLinkCache === undefined)
      return { path, bytes };
    return {
      path: resolveRealPath(host, path, realPathCache, readLinkCache),
      bytes,
    };
  }
  const hasTrailingSlash = candidate.length > 1 && candidate.endsWith("/");
  const cleanCandidate = hasTrailingSlash
    ? candidate.slice(0, candidate.length - 1)
    : candidate;

  if (!hasTrailingSlash) {
    const exact = tryReadBytes(host, cleanCandidate);
    if (exact !== undefined) return found(cleanCandidate, exact);

    // Support TypeScript ESM imports written with .js/.mjs extensions pointing to .ts/.mts sources.
    if (cleanCandidate.endsWith(".js")) {
      const tsPath = cleanCandidate.slice(0, cleanCandidate.length - 3) + ".ts";
      const tsBytes = tryReadBytes(host, tsPath);
      if (tsBytes !== undefined) return found(tsPath, tsBytes);
    } else if (cleanCandidate.endsWith(".mjs")) {
      const mtsPath =
        cleanCandidate.slice(0, cleanCandidate.length - 4) + ".mts";
      const mtsBytes = tryReadBytes(host, mtsPath);
      if (mtsBytes !== undefined) return found(mtsPath, mtsBytes);
    }

    const fileExtensions: readonly string[] = allowCommonJs
      ? [".ts", ".mts", ".js", ".mjs", ".cjs", ".json"]
      : [".ts", ".mts", ".js", ".mjs"];
    for (const suffix of fileExtensions) {
      if (suffix === undefined) continue;
      const withSuffix = cleanCandidate + suffix;
      const bytes = tryReadBytes(host, withSuffix);
      if (bytes !== undefined) return found(withSuffix, bytes);
    }
  }

  // Node LOAD_AS_DIRECTORY step 1: check `<dir>/package.json#main` for CJS directory requires
  // such as `require('../')` or `require('./subdir')`.
  if (allowCommonJs && allowDirectoryPackageMain) {
    const manifestBytes = tryReadBytes(
      host,
      joinPosixPath(cleanCandidate, "package.json"),
    );
    if (manifestBytes !== undefined) {
      const text = new TextDecoder("utf-8").decode(manifestBytes);
      const parsed = parseJSONText(text);
      const mainField = jsonObjectField(parsed.node, "main");
      if (
        mainField !== undefined &&
        mainField.kind === "string" &&
        mainField.value.length > 0
      ) {
        const resolvedMain = resolveFileCandidate(
          host,
          joinPosixPath(cleanCandidate, mainField.value),
          allowCommonJs,
          realPathCache,
          readLinkCache,
          false,
        );
        if (resolvedMain !== undefined) return resolvedMain;
      }
    }
  }

  const indexExtensions: readonly string[] = allowCommonJs
    ? [
        "/index.ts",
        "/index.mts",
        "/index.js",
        "/index.mjs",
        "/index.cjs",
        "/index.json",
      ]
    : ["/index.ts", "/index.mts", "/index.js", "/index.mjs"];
  for (const suffix of indexExtensions) {
    if (suffix === undefined) continue;
    const withSuffix = cleanCandidate + suffix;
    const bytes = tryReadBytes(host, withSuffix);
    if (bytes !== undefined) return found(withSuffix, bytes);
  }
  return undefined;
}

function jsonObjectField(
  node: JSONNode | undefined,
  key: string,
): JSONNode | undefined {
  if (node === undefined || node.kind !== "object") return undefined;
  for (let index = node.entries.length - 1; index >= 0; index--) {
    const entry = node.entries[index];
    if (entry !== undefined && entry.key === key) return entry.value;
  }
  return undefined;
}

function resolvePackageExportTarget(
  node: JSONNode | undefined,
  mode: "import" | "require" = "import",
): string | undefined {
  if (node === undefined) return undefined;
  if (node.kind === "string") return node.value;
  if (node.kind !== "object") return undefined;
  const preferred: readonly string[] =
    mode === "require"
      ? ["tint", "require", "node", "default"]
      : ["tint", "import", "node", "default"];
  for (const condition of preferred) {
    if (condition === undefined) continue;
    const found = resolvePackageExportTarget(
      jsonObjectField(node, condition),
      mode,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

function resolvePackageExportPattern(
  exportsNode: JSONNode,
  exportKey: string,
  mode: "import" | "require",
): string | undefined {
  if (exportsNode.kind !== "object") return undefined;
  for (const entry of exportsNode.entries) {
    if (entry === undefined) continue;
    const star = entry.key.indexOf("*");
    if (star < 0) continue;
    const prefix = entry.key.slice(0, star);
    const suffix = entry.key.slice(star + 1);
    if (
      exportKey.length >= prefix.length + suffix.length &&
      exportKey.startsWith(prefix) &&
      exportKey.endsWith(suffix)
    ) {
      const matched = exportKey.slice(
        prefix.length,
        exportKey.length - suffix.length,
      );
      const target = resolvePackageExportTarget(entry.value, mode);
      if (target !== undefined) return target.replace("*", matched);
    }
  }
  return undefined;
}

function splitBareSpecifier(specifier: string): {
  readonly pkg: string;
  readonly subpath: string;
} {
  if (specifier.startsWith("@")) {
    const first = specifier.indexOf("/");
    if (first < 0) return { pkg: specifier, subpath: "" };
    const second = specifier.indexOf("/", first + 1);
    if (second < 0) return { pkg: specifier, subpath: "" };
    return {
      pkg: specifier.slice(0, second),
      subpath: specifier.slice(second + 1),
    };
  }
  const slash = specifier.indexOf("/");
  if (slash < 0) return { pkg: specifier, subpath: "" };
  return {
    pkg: specifier.slice(0, slash),
    subpath: specifier.slice(slash + 1),
  };
}

function resolveNodeModule(
  host: FileHost<number>,
  importerDir: string,
  specifier: string,
  mode: "import" | "require" = "import",
  allowCommonJs: boolean = false,
  realPathCache?: Map<string, string>,
  readLinkCache?: Map<string, string>,
): { readonly path: string; readonly bytes: Uint8Array } | undefined {
  const split = splitBareSpecifier(specifier);
  let dir = importerDir;
  for (let depth = 0; depth < 32; depth++) {
    const pkgDir = joinPosixPath(dir, "node_modules/" + split.pkg);
    const manifestBytes = tryReadBytes(
      host,
      joinPosixPath(pkgDir, "package.json"),
    );
    if (manifestBytes !== undefined) {
      const text = new TextDecoder("utf-8").decode(manifestBytes);
      const parsed = parseJSONText(text);
      const rootNode = parsed.node;
      const exportKey = split.subpath.length === 0 ? "." : "./" + split.subpath;
      const exportsNode = jsonObjectField(rootNode, "exports");
      let targetRelative: string | undefined;
      if (exportsNode !== undefined) {
        if (exportsNode.kind === "string" && split.subpath.length === 0)
          targetRelative = exportsNode.value;
        else if (exportsNode.kind === "object") {
          const keyed = jsonObjectField(exportsNode, exportKey);
          if (keyed !== undefined)
            targetRelative = resolvePackageExportTarget(keyed, mode);
          else if (split.subpath.length === 0)
            targetRelative = resolvePackageExportTarget(exportsNode, mode);
          else
            targetRelative = resolvePackageExportPattern(
              exportsNode,
              exportKey,
              mode,
            );
        }
      }
      if (targetRelative === undefined && split.subpath.length === 0) {
        const moduleField = jsonObjectField(rootNode, "module");
        const mainField = jsonObjectField(rootNode, "main");
        if (mode === "require") {
          if (mainField !== undefined && mainField.kind === "string")
            targetRelative = mainField.value;
          else if (moduleField !== undefined && moduleField.kind === "string")
            targetRelative = moduleField.value;
          else targetRelative = "index.js";
        } else {
          if (moduleField !== undefined && moduleField.kind === "string")
            targetRelative = moduleField.value;
          else if (mainField !== undefined && mainField.kind === "string")
            targetRelative = mainField.value;
          else targetRelative = "index.js";
        }
      } else if (targetRelative === undefined) {
        targetRelative = split.subpath;
      }
      const found = resolveFileCandidate(
        host,
        joinPosixPath(pkgDir, targetRelative),
        allowCommonJs,
        realPathCache,
        readLinkCache,
      );
      if (found !== undefined) return found;
    } else if (split.subpath.length > 0) {
      const found = resolveFileCandidate(
        host,
        joinPosixPath(pkgDir, split.subpath),
        allowCommonJs,
        realPathCache,
        readLinkCache,
      );
      if (found !== undefined) return found;
    }
    const parent = dirnamePosixPath(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

function canonicalNodeBuiltinSpecifier(specifier: string): string | undefined {
  const candidate = specifier.startsWith("node:")
    ? specifier
    : "node:" + specifier;
  for (const builtin of registeredNodeBuiltins) {
    if (builtin !== undefined && builtin.specifier === candidate)
      return builtin.specifier;
  }
  return undefined;
}

function resolveNodeBuiltinTarget(
  canonical: string,
  target: NativeTarget,
):
  | {
      readonly targetId: string;
      readonly synthetic: boolean;
      readonly eventLoop: boolean;
      readonly workers: boolean;
      readonly crypto: boolean;
    }
  | undefined {
  if (canonical === nodeBuiltins.workers.specifier) {
    return {
      targetId: canonical,
      synthetic: true,
      eventLoop: true,
      workers: true,
      crypto: false,
    };
  }
  if (canonical === nodeBuiltins.vm.specifier) {
    return {
      targetId: canonical,
      synthetic: true,
      eventLoop: false,
      workers: false,
      crypto: false,
    };
  }
  if (canonical === nodeBuiltins.os.specifier) {
    return {
      targetId:
        "packages/native-runtime/src/node/os-" +
        (target.os === "darwin" ? "darwin" : "linux") +
        ".ts",
      synthetic: false,
      eventLoop: false,
      workers: false,
      crypto: false,
    };
  }
  for (const builtin of registeredNodeBuiltins) {
    if (
      builtin !== undefined &&
      builtin.specifier === canonical &&
      builtin.source !== undefined
    ) {
      return {
        targetId: builtin.source,
        synthetic: false,
        eventLoop: eventLoopNodeBuiltins.includes(canonical),
        workers: false,
        crypto: canonical === nodeBuiltins.crypto.specifier,
      };
    }
  }
  return undefined;
}

function lookupWorkspaceMapping(
  mappings: readonly ImportMapping[],
  specifier: string,
): string | undefined {
  for (const mapping of mappings) {
    if (mapping !== undefined && mapping.specifier === specifier)
      return mapping.target;
  }
  return undefined;
}

function workspaceIdForPath(
  path: string,
  workspaceRoot: string | undefined,
  workspaceFileIds: ReadonlySet<string> | undefined,
): string | undefined {
  if (workspaceFileIds === undefined) return undefined;
  const normalized = normalizePosixPath(path);
  if (workspaceFileIds.has(normalized)) return normalized;
  if (workspaceRoot !== undefined) {
    const normalizedRoot = normalizePosixPath(workspaceRoot);
    if (normalizedRoot === ".") {
      const trimmed = normalized.startsWith("./")
        ? normalized.slice(2)
        : normalized;
      if (workspaceFileIds.has(trimmed)) return trimmed;
    } else {
      const prefix = normalizedRoot.endsWith("/")
        ? normalizedRoot
        : normalizedRoot + "/";
      if (normalized.startsWith(prefix)) {
        const relative = normalized.slice(prefix.length);
        if (workspaceFileIds.has(relative)) return relative;
      }
    }
  }
  if (
    normalized.startsWith("/") &&
    (workspaceRoot === undefined || !workspaceRoot.startsWith("/"))
  ) {
    const marker = normalized.lastIndexOf("/packages/");
    if (marker >= 0) {
      const candidate = normalized.slice(marker + 1);
      if (workspaceFileIds.has(candidate)) return candidate;
    }
  }
  return undefined;
}

function resolveWorkspacePackageExport(
  host: FileHost<number>,
  workspaceRoot: string | undefined,
  workspaceFileIds: ReadonlySet<string> | undefined,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith("@tint/")) return undefined;
  const split = splitBareSpecifier(specifier);
  const pkgName = split.pkg.slice("@tint/".length);
  if (pkgName.length === 0) return undefined;
  const root = workspaceRoot ?? ".";
  const pkgDir = joinPosixPath(root, "packages/" + pkgName);
  const manifestBytes = tryReadBytes(
    host,
    joinPosixPath(pkgDir, "package.json"),
  );
  if (manifestBytes === undefined) return undefined;
  const text = new TextDecoder("utf-8").decode(manifestBytes);
  const parsed = parseJSONText(text);
  const exportsNode = jsonObjectField(parsed.node, "exports");
  if (exportsNode === undefined || exportsNode.kind !== "object")
    return undefined;
  const exportKey = split.subpath.length === 0 ? "." : "./" + split.subpath;
  const targetRelative = resolvePackageExportTarget(
    jsonObjectField(exportsNode, exportKey),
  );
  if (targetRelative === undefined) return undefined;
  let sourceId: string;
  if (targetRelative.startsWith("./dist/") && targetRelative.endsWith(".js")) {
    const stem = targetRelative.slice(
      "./dist/".length,
      targetRelative.length - ".js".length,
    );
    sourceId = "packages/" + pkgName + "/src/" + stem + ".ts";
  } else {
    const joined = joinPosixPath("packages/" + pkgName, targetRelative);
    sourceId = joined;
  }
  if (workspaceFileIds !== undefined && !workspaceFileIds.has(sourceId))
    return undefined;
  return sourceId;
}

function collectDynamicImportSpecifiers(module: Module): readonly string[] {
  const found: string[] = [];
  visitModule(module, {
    expression: (original: Expression): void => {
      if (original.kind === "import-call") {
        const specifier = original.specifier;
        if (specifier.kind === "string") found.push(specifier.value);
      }
    },
  });
  return found;
}

interface DiscoveredRequireTarget {
  readonly specifier: string;
  readonly targetId: string;
  readonly isBuiltin: boolean;
  readonly importSpecifier: string;
  readonly resolvedDisplay: string;
}

interface DiscoveredEntryFile {
  readonly id: string;
  readonly format: DetectedModuleFormat;
  readonly esmModule?: SourceModule;
  readonly parsedCjs?: ParsedCommonJsModule;
  readonly cjsRequireTargets?: readonly DiscoveredRequireTarget[];
  readonly cjsDynamicDeps?: ReadonlyMap<string, string>;
  readonly cjsLegacyTargets?: CommonJsLegacyTargets;
  readonly cjsSourcePosition?: (
    offset: number,
  ) => { readonly line: number; readonly column: number } | undefined;
  readonly jsonText?: string;
}

/** Load an arbitrary TypeScript/JavaScript/Node.js ESM entrypoint (and, when
 * `options.commonjs` is true, opt-in CommonJS/JSON modules) and its local +
 * node_modules + `node:*` + workspace module dependencies from disk. */
export function loadEntrySourceGraph(
  host: FileHost<number>,
  entryPath: string,
  options: EntryLoadOptions,
): EntryLoadResult {
  const allowCommonJs = options.commonjs !== false;
  const realPathCache = new Map<string, string>();
  const readLinkCache = new Map<string, string>();
  const normalizedEntry = resolveRealPath(
    host,
    entryPath,
    realPathCache,
    readLinkCache,
  );
  const canonicalWorkspaceRoot =
    options.workspaceRoot === undefined
      ? undefined
      : resolveRealPath(
          host,
          options.workspaceRoot,
          realPathCache,
          readLinkCache,
        );
  if (normalizedEntry.endsWith(".cts"))
    return {
      ok: false,
      error: "CommonJS modules are not supported: " + entryPath,
    };
  if (!allowCommonJs && isCommonJsModuleId(normalizedEntry))
    return {
      ok: false,
      error: "CommonJS modules are not supported: " + entryPath,
    };
  const entryBytes = tryReadBytes(host, normalizedEntry);
  if (entryBytes === undefined)
    return { ok: false, error: "cannot read entry file: " + entryPath };

  const workspaceRoots: string[] = [];
  const workspaceRootSet = new Set<string>();
  const seenFiles = new Set<string>();
  const queue: { readonly path: string; readonly bytes: Uint8Array }[] = [
    { path: normalizedEntry, bytes: entryBytes },
  ];
  seenFiles.add(normalizedEntry);

  const packageTypeCache = new Map<string, "module" | "commonjs" | "none">();
  const discovered: DiscoveredEntryFile[] = [];
  const formatById = new Map<string, DetectedModuleFormat>();
  const cjsById = new Map<string, DiscoveredEntryFile>();
  const esmImportedFiles = new Set<string>();

  let usesNodeBuiltins = false;
  let usesNodeEventLoop = false;
  let usesNodeWorkers = false;
  let usesNodeCrypto = false;
  const eventLoopGlobalReferences: EventLoopGlobalReference[] = [];
  const referencedEventLoopBuiltins: string[] = [];
  let hasAnyCjs = false;
  let hasAnyCjsGlobal = false;

  function addWorkspaceRoot(id: string): void {
    if (!workspaceRootSet.has(id)) {
      workspaceRootSet.add(id);
      workspaceRoots.push(id);
    }
  }

  function resolveBuiltinSpec(specifier: string):
    | {
        readonly canonical: string;
        readonly targetId: string;
      }
    | undefined {
    const canonicalNode = canonicalNodeBuiltinSpecifier(specifier);
    if (canonicalNode === undefined) return undefined;
    const builtin = resolveNodeBuiltinTarget(canonicalNode, options.target);
    if (builtin === undefined) return undefined;
    usesNodeBuiltins = true;
    if (builtin.eventLoop) {
      usesNodeEventLoop = true;
      if (!referencedEventLoopBuiltins.includes(canonicalNode))
        referencedEventLoopBuiltins.push(canonicalNode);
    }
    if (builtin.workers) usesNodeWorkers = true;
    if (builtin.crypto) usesNodeCrypto = true;
    if (!builtin.synthetic) addWorkspaceRoot(builtin.targetId);
    return { canonical: canonicalNode, targetId: builtin.targetId };
  }

  function resolveEdge(
    itemPath: string,
    importerDir: string,
    specifier: string,
    mode: "import" | "require",
    required: boolean,
  ):
    | {
        readonly ok: true;
        readonly found?: {
          readonly targetId: string;
          readonly isBuiltin: boolean;
          readonly importSpecifier: string;
          readonly resolvedDisplay: string;
          readonly isLocalFile: boolean;
        };
      }
    | { readonly ok: false; readonly error: string } {
    if (specifier.endsWith(".cts"))
      return {
        ok: false,
        error:
          "resolve " +
          itemPath +
          ": CommonJS modules are not supported ('" +
          specifier +
          "')",
      };
    if (!allowCommonJs && isCommonJsModuleId(specifier))
      return {
        ok: false,
        error:
          "resolve " +
          itemPath +
          ": CommonJS modules are not supported ('" +
          specifier +
          "')",
      };

    if (
      specifier.startsWith("./") ||
      specifier.startsWith("../") ||
      specifier.startsWith("/")
    ) {
      const candidate = joinPosixPath(importerDir, specifier);
      const resolved = resolveFileCandidate(
        host,
        candidate,
        allowCommonJs,
        realPathCache,
        readLinkCache,
      );
      if (resolved === undefined) {
        if (!required) return { ok: true };
        return {
          ok: false,
          error:
            "resolve " + itemPath + ": cannot find module '" + specifier + "'",
        };
      }
      if (resolved.path.endsWith(".cts"))
        return {
          ok: false,
          error:
            "resolve " +
            itemPath +
            ": CommonJS modules are not supported ('" +
            resolved.path +
            "')",
        };
      if (!allowCommonJs && isCommonJsModuleId(resolved.path))
        return {
          ok: false,
          error:
            "resolve " +
            itemPath +
            ": CommonJS modules are not supported ('" +
            resolved.path +
            "')",
        };
      const workspaceId = workspaceIdForPath(
        resolved.path,
        canonicalWorkspaceRoot,
        options.workspaceFileIds,
      );
      if (workspaceId !== undefined) {
        addWorkspaceRoot(workspaceId);
        return {
          ok: true,
          found: {
            targetId: workspaceId,
            isBuiltin: false,
            importSpecifier: specifier,
            resolvedDisplay: workspaceId,
            isLocalFile: false,
          },
        };
      }
      if (!seenFiles.has(resolved.path)) {
        seenFiles.add(resolved.path);
        queue.push(resolved);
      }
      return {
        ok: true,
        found: {
          targetId: resolved.path,
          isBuiltin: false,
          importSpecifier: specifier,
          resolvedDisplay: resolved.path,
          isLocalFile: true,
        },
      };
    }

    const builtin = resolveBuiltinSpec(specifier);
    if (builtin !== undefined) {
      return {
        ok: true,
        found: {
          targetId: builtin.targetId,
          isBuiltin: true,
          importSpecifier: builtin.canonical,
          resolvedDisplay: specifier,
          isLocalFile: false,
        },
      };
    }

    const mapped = lookupWorkspaceMapping(options.mappings, specifier);
    if (mapped !== undefined) {
      addWorkspaceRoot(mapped);
      return {
        ok: true,
        found: {
          targetId: mapped,
          isBuiltin: false,
          importSpecifier: specifier,
          resolvedDisplay: mapped,
          isLocalFile: false,
        },
      };
    }

    const workspaceExport = resolveWorkspacePackageExport(
      host,
      options.workspaceRoot,
      options.workspaceFileIds,
      specifier,
    );
    if (workspaceExport !== undefined) {
      addWorkspaceRoot(workspaceExport);
      return {
        ok: true,
        found: {
          targetId: workspaceExport,
          isBuiltin: false,
          importSpecifier: specifier,
          resolvedDisplay: workspaceExport,
          isLocalFile: false,
        },
      };
    }

    const pkg = resolveNodeModule(
      host,
      importerDir,
      specifier,
      mode,
      allowCommonJs,
      realPathCache,
      readLinkCache,
    );
    if (pkg !== undefined) {
      if (pkg.path.endsWith(".cts"))
        return {
          ok: false,
          error:
            "resolve " +
            itemPath +
            ": CommonJS modules are not supported ('" +
            pkg.path +
            "')",
        };
      if (!allowCommonJs && isCommonJsModuleId(pkg.path))
        return {
          ok: false,
          error:
            "resolve " +
            itemPath +
            ": CommonJS modules are not supported ('" +
            pkg.path +
            "')",
        };
      if (!seenFiles.has(pkg.path)) {
        seenFiles.add(pkg.path);
        queue.push(pkg);
      }
      return {
        ok: true,
        found: {
          targetId: pkg.path,
          isBuiltin: false,
          importSpecifier: specifier,
          resolvedDisplay: pkg.path,
          isLocalFile: true,
        },
      };
    }

    if (!required) return { ok: true };
    return {
      ok: false,
      error:
        "resolve " +
        itemPath +
        ": unsupported or missing module '" +
        specifier +
        "'",
    };
  }

  for (let index = 0; index < queue.length; index++) {
    const item = queue[index];
    if (item === undefined) continue;
    const sourceText = createSourceText(item.bytes, item.bytes.length);
    if (!sourceText.ok)
      return {
        ok: false,
        error: "decode " + item.path + ": " + sourceText.error.kind,
      };
    const view = sourceText.value;

    let format: DetectedModuleFormat = "module";
    if (allowCommonJs) {
      const detected = detectModuleFormat(
        host,
        item.path,
        view,
        packageTypeCache,
      );
      if (!detected.ok) return { ok: false, error: detected.error };
      format = detected.format;
    }
    formatById.set(item.path, format);

    if (format === "json") {
      const jsonParsed = parseJSONText(view.text);
      if (jsonParsed.node === undefined)
        return { ok: false, error: "parse " + item.path + ": invalid JSON" };
      hasAnyCjs = true;
      const entry: DiscoveredEntryFile = {
        id: item.path,
        format: "json",
        jsonText: view.text,
      };
      discovered.push(entry);
      cjsById.set(item.path, entry);
      continue;
    }

    if (format === "commonjs") {
      const parsedCjs = parseCommonJsSource(view.text);
      if (!parsedCjs.ok)
        return {
          ok: false,
          error: "parse " + item.path + ": " + parsedCjs.error,
        };
      hasAnyCjs = true;
      if (parsedCjs.value.legacyGlobals.global) hasAnyCjsGlobal = true;

      let bufferTarget: string | undefined;
      let processTarget: string | undefined;
      let timersTarget: string | undefined;
      if (parsedCjs.value.legacyGlobals.buffer) {
        const b = resolveBuiltinSpec("node:buffer");
        if (b !== undefined) bufferTarget = b.targetId;
      }
      if (parsedCjs.value.legacyGlobals.process) {
        const p = resolveBuiltinSpec("node:process");
        if (p !== undefined) processTarget = p.targetId;
      }
      if (
        parsedCjs.value.legacyGlobals.setImmediate ||
        parsedCjs.value.legacyGlobals.clearImmediate
      ) {
        const t = resolveBuiltinSpec("node:timers");
        if (t !== undefined) timersTarget = t.targetId;
      }

      const importerDir = dirnamePosixPath(item.path);
      const requireTargets: DiscoveredRequireTarget[] = [];
      const seenReqSpec = new Set<string>();
      for (const req of parsedCjs.value.requires) {
        if (req === undefined || seenReqSpec.has(req.specifier)) continue;
        seenReqSpec.add(req.specifier);
        const resolved = resolveEdge(
          item.path,
          importerDir,
          req.specifier,
          "require",
          !req.optional,
        );
        if (!resolved.ok) return { ok: false, error: resolved.error };
        if (resolved.found !== undefined) {
          requireTargets.push({
            specifier: req.specifier,
            targetId: resolved.found.targetId,
            isBuiltin: resolved.found.isBuiltin,
            importSpecifier: resolved.found.importSpecifier,
            resolvedDisplay: resolved.found.resolvedDisplay,
          });
        }
      }

      const dynamicDeps = new Map<string, string>();
      for (const dyn of parsedCjs.value.dynamicImports) {
        if (dyn === undefined || dynamicDeps.has(dyn)) continue;
        const resolved = resolveEdge(
          item.path,
          importerDir,
          dyn,
          "import",
          false,
        );
        if (!resolved.ok) return { ok: false, error: resolved.error };
        const found = resolved.found;
        if (found !== undefined) {
          dynamicDeps.set(dyn, found.targetId);
          if (found.isLocalFile) esmImportedFiles.add(found.targetId);
        }
      }

      const entry: DiscoveredEntryFile = {
        id: item.path,
        format: "commonjs",
        parsedCjs: parsedCjs.value,
        cjsRequireTargets: requireTargets,
        cjsDynamicDeps: dynamicDeps,
        cjsLegacyTargets: {
          ...(bufferTarget === undefined ? {} : { bufferTarget }),
          ...(processTarget === undefined ? {} : { processTarget }),
          ...(timersTarget === undefined ? {} : { timersTarget }),
        },
        cjsSourcePosition: (offset: number) => {
          const pos = view.positionAt(offset);
          return pos.ok ? pos.value : undefined;
        },
      };
      discovered.push(entry);
      cjsById.set(item.path, entry);
      continue;
    }

    const parsed = parseModule(view, sourceLanguageForId(item.path));
    if (!parsed.ok)
      return {
        ok: false,
        error: "parse " + item.path + ": " + parsed.error.message,
      };

    const dependencies = new Map<string, string>();
    const importerDir = dirnamePosixPath(item.path);
    const staticSpecifiers: string[] = [];
    for (const declaration of parsed.value.imports) {
      if (declaration !== undefined)
        staticSpecifiers.push(declaration.specifier);
    }
    for (const statement of parsed.value.statements) {
      if (statement === undefined || statement.kind !== "export") continue;
      const source = statement.declaration.source;
      if (source !== undefined) staticSpecifiers.push(source.specifier);
    }
    const dynamicSpecifiers = collectDynamicImportSpecifiers(parsed.value);

    for (const specifier of staticSpecifiers) {
      if (specifier === undefined || dependencies.has(specifier)) continue;
      const resolved = resolveEdge(
        item.path,
        importerDir,
        specifier,
        "import",
        true,
      );
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const found = resolved.found;
      if (found !== undefined) {
        dependencies.set(specifier, found.targetId);
        if (found.isLocalFile) esmImportedFiles.add(found.targetId);
      }
    }
    for (const specifier of dynamicSpecifiers) {
      if (specifier === undefined || dependencies.has(specifier)) continue;
      const resolved = resolveEdge(
        item.path,
        importerDir,
        specifier,
        "import",
        false,
      );
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const found = resolved.found;
      if (found !== undefined) {
        dependencies.set(specifier, found.targetId);
        if (found.isLocalFile) esmImportedFiles.add(found.targetId);
      }
    }

    const loadedModule: SourceModule = {
      id: item.path,
      module: parsed.value,
      dependencies,
      sourcePosition: (offset: number) => {
        const pos = view.positionAt(offset);
        return pos.ok ? pos.value : undefined;
      },
    };
    const eventLoopScan = scanEventLoopGlobals(loadedModule);
    if (
      eventLoopScan.explicitNames.length > 0 ||
      eventLoopScan.dynamicGlobalAccess
    ) {
      usesNodeEventLoop = true;
    }
    for (let i = 0; i < eventLoopScan.explicitNames.length; i++) {
      const name = eventLoopScan.explicitNames[i];
      if (name !== undefined) {
        eventLoopGlobalReferences.push({ moduleId: loadedModule.id, name });
      }
    }
    discovered.push({
      id: item.path,
      format: "module",
      esmModule: loadedModule,
    });
  }

  const modules: SourceModule[] = [];
  if (!hasAnyCjs) {
    for (const entry of discovered) {
      if (entry !== undefined && entry.esmModule !== undefined)
        modules.push(entry.esmModule);
    }
  } else {
    // Propagate statically detected export names through `module.exports = require("./sub")`.
    const effectiveExportNames = new Map<string, readonly string[]>();
    function collectExportNames(
      id: string,
      visiting: Set<string>,
    ): readonly string[] {
      const cached = effectiveExportNames.get(id);
      if (cached !== undefined) return cached;
      if (visiting.has(id)) return [];
      const entry = cjsById.get(id);
      const entryParsed = entry?.parsedCjs;
      if (entry === undefined || entryParsed === undefined) return [];
      visiting.add(id);
      const merged = new Set<string>();
      for (const name of entryParsed.exportNames) {
        if (name !== undefined) merged.add(name);
      }
      for (const reexportSpec of entryParsed.reexportSpecifiers) {
        if (reexportSpec === undefined) continue;
        const target = entry.cjsRequireTargets?.find(
          (edge) => edge !== undefined && edge.specifier === reexportSpec,
        );
        if (target !== undefined) {
          const subNames = collectExportNames(target.targetId, visiting);
          for (const name of subNames) {
            if (name !== undefined) merged.add(name);
          }
        }
      }
      visiting.delete(id);
      const list: string[] = [];
      for (const name of merged) list.push(name);
      list.sort();
      effectiveExportNames.set(id, list);
      return list;
    }

    for (const entry of discovered) {
      if (entry === undefined) continue;
      const esmModule = entry.esmModule;
      if (entry.format === "module" && esmModule !== undefined) {
        modules.push(esmModule);
        continue;
      }
      const needsFacade =
        entry.id === normalizedEntry || esmImportedFiles.has(entry.id);
      const jsonText = entry.jsonText;
      if (entry.format === "json" && jsonText !== undefined) {
        if (needsFacade) {
          modules.push(
            buildCommonJsEsmFacadeModule(
              entry.id,
              [],
              entry.id === normalizedEntry,
            ),
          );
        }
        modules.push(buildJsonCommonJsFactoryModule(entry.id, jsonText));
        continue;
      }
      const entryParsed = entry.parsedCjs;
      if (entry.format === "commonjs" && entryParsed !== undefined) {
        const bindings: CommonJsDependencyBinding[] = [];
        for (const edge of entry.cjsRequireTargets ?? []) {
          if (edge === undefined) continue;
          const targetFormat = formatById.get(edge.targetId);
          const kind: "cjs" | "esm" | "builtin" = edge.isBuiltin
            ? "builtin"
            : targetFormat === "commonjs" || targetFormat === "json"
              ? "cjs"
              : "esm";
          bindings.push({
            specifier: edge.specifier,
            targetId: edge.targetId,
            kind,
            importSpecifier: edge.importSpecifier,
            resolvedDisplay: edge.resolvedDisplay,
          });
        }
        if (needsFacade) {
          const names = collectExportNames(entry.id, new Set<string>());
          modules.push(
            buildCommonJsEsmFacadeModule(
              entry.id,
              names,
              entry.id === normalizedEntry,
            ),
          );
        }
        modules.push(
          buildCommonJsFactoryModule(
            entry.id,
            entryParsed,
            bindings,
            entry.cjsSourcePosition ?? (() => undefined),
            entry.cjsLegacyTargets ?? {},
            entry.cjsDynamicDeps,
          ),
        );
      }
    }

    modules.push(buildCommonJsRuntimeModule());
    if (hasAnyCjsGlobal) modules.push(buildCommonJsGlobalModule());
  }

  return {
    ok: true,
    value: {
      entryId: normalizedEntry,
      modules,
      workspaceRoots,
      usesNodeBuiltins,
      usesNodeEventLoop,
      usesNodeWorkers,
      usesNodeCrypto,
      eventLoopGlobalReferences,
      eventLoopNodeBuiltins: referencedEventLoopBuiltins,
    },
  };
}
