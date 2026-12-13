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

function resolveFileCandidate(
  host: FileHost<number>,
  candidate: string,
): { readonly path: string; readonly bytes: Uint8Array } | undefined {
  const exact = tryReadBytes(host, candidate);
  if (exact !== undefined) return { path: candidate, bytes: exact };

  // Support TypeScript ESM imports written with .js/.mjs extensions pointing to .ts/.mts sources.
  if (candidate.endsWith(".js")) {
    const tsPath = candidate.slice(0, candidate.length - 3) + ".ts";
    const tsBytes = tryReadBytes(host, tsPath);
    if (tsBytes !== undefined) return { path: tsPath, bytes: tsBytes };
  } else if (candidate.endsWith(".mjs")) {
    const mtsPath = candidate.slice(0, candidate.length - 4) + ".mts";
    const mtsBytes = tryReadBytes(host, mtsPath);
    if (mtsBytes !== undefined) return { path: mtsPath, bytes: mtsBytes };
  }

  const extensions = [
    ".ts",
    ".mts",
    ".js",
    ".mjs",
    "/index.ts",
    "/index.mts",
    "/index.js",
    "/index.mjs",
  ];
  for (const suffix of extensions) {
    if (suffix === undefined) continue;
    const withSuffix = candidate + suffix;
    const bytes = tryReadBytes(host, withSuffix);
    if (bytes !== undefined) return { path: withSuffix, bytes };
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
): string | undefined {
  if (node === undefined) return undefined;
  if (node.kind === "string") return node.value;
  if (node.kind !== "object") return undefined;
  const preferred = ["tint", "import", "node", "default"];
  for (const condition of preferred) {
    if (condition === undefined) continue;
    const found = resolvePackageExportTarget(jsonObjectField(node, condition));
    if (found !== undefined) return found;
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
            targetRelative = resolvePackageExportTarget(keyed);
          else if (split.subpath.length === 0)
            targetRelative = resolvePackageExportTarget(exportsNode);
        }
      }
      if (targetRelative === undefined && split.subpath.length === 0) {
        const moduleField = jsonObjectField(rootNode, "module");
        const mainField = jsonObjectField(rootNode, "main");
        if (moduleField !== undefined && moduleField.kind === "string")
          targetRelative = moduleField.value;
        else if (mainField !== undefined && mainField.kind === "string")
          targetRelative = mainField.value;
        else targetRelative = "index.js";
      } else if (targetRelative === undefined) {
        targetRelative = split.subpath;
      }
      const found = resolveFileCandidate(
        host,
        joinPosixPath(pkgDir, targetRelative),
      );
      if (found !== undefined) return found;
    } else if (split.subpath.length > 0) {
      const found = resolveFileCandidate(
        host,
        joinPosixPath(pkgDir, split.subpath),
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

/** Load an arbitrary TypeScript/JavaScript/Node.js ESM entrypoint and its
 * local + node_modules + `node:*` + workspace module dependencies from disk. */
export function loadEntrySourceGraph(
  host: FileHost<number>,
  entryPath: string,
  options: EntryLoadOptions,
): EntryLoadResult {
  const normalizedEntry = normalizePosixPath(entryPath);
  if (isCommonJsModuleId(normalizedEntry))
    return {
      ok: false,
      error: "CommonJS modules are not supported: " + entryPath,
    };
  const entryBytes = tryReadBytes(host, normalizedEntry);
  if (entryBytes === undefined)
    return { ok: false, error: "cannot read entry file: " + entryPath };

  const modules: SourceModule[] = [];
  const workspaceRoots: string[] = [];
  const workspaceRootSet = new Set<string>();
  const seenFiles = new Set<string>();
  const queue: { readonly path: string; readonly bytes: Uint8Array }[] = [
    { path: normalizedEntry, bytes: entryBytes },
  ];
  seenFiles.add(normalizedEntry);

  let usesNodeBuiltins = false;
  let usesNodeEventLoop = false;
  let usesNodeWorkers = false;
  let usesNodeCrypto = false;
  const eventLoopGlobalReferences: EventLoopGlobalReference[] = [];
  const referencedEventLoopBuiltins: string[] = [];

  function addWorkspaceRoot(id: string): void {
    if (!workspaceRootSet.has(id)) {
      workspaceRootSet.add(id);
      workspaceRoots.push(id);
    }
  }

  function resolveSpecifier(
    itemPath: string,
    importerDir: string,
    dependencies: Map<string, string>,
    specifier: string,
    required: boolean,
  ): string | undefined {
    if (dependencies.has(specifier)) return undefined;
    if (isCommonJsModuleId(specifier))
      return (
        "resolve " +
        itemPath +
        ": CommonJS modules are not supported ('" +
        specifier +
        "')"
      );

    if (
      specifier.startsWith("./") ||
      specifier.startsWith("../") ||
      specifier.startsWith("/")
    ) {
      const candidate = joinPosixPath(importerDir, specifier);
      const resolved = resolveFileCandidate(host, candidate);
      if (resolved === undefined) {
        if (!required) return undefined;
        return (
          "resolve " + itemPath + ": cannot find module '" + specifier + "'"
        );
      }
      if (isCommonJsModuleId(resolved.path))
        return (
          "resolve " +
          itemPath +
          ": CommonJS modules are not supported ('" +
          resolved.path +
          "')"
        );
      const workspaceId = workspaceIdForPath(
        resolved.path,
        options.workspaceRoot,
        options.workspaceFileIds,
      );
      if (workspaceId !== undefined) {
        dependencies.set(specifier, workspaceId);
        addWorkspaceRoot(workspaceId);
        return undefined;
      }
      dependencies.set(specifier, resolved.path);
      if (!seenFiles.has(resolved.path)) {
        seenFiles.add(resolved.path);
        queue.push(resolved);
      }
      return undefined;
    }

    const canonicalNode = canonicalNodeBuiltinSpecifier(specifier);
    if (canonicalNode !== undefined) {
      const builtin = resolveNodeBuiltinTarget(canonicalNode, options.target);
      if (builtin !== undefined) {
        usesNodeBuiltins = true;
        if (builtin.eventLoop) {
          usesNodeEventLoop = true;
          if (!referencedEventLoopBuiltins.includes(canonicalNode))
            referencedEventLoopBuiltins.push(canonicalNode);
        }
        if (builtin.workers) usesNodeWorkers = true;
        if (builtin.crypto) usesNodeCrypto = true;
        dependencies.set(specifier, builtin.targetId);
        if (!builtin.synthetic) addWorkspaceRoot(builtin.targetId);
        return undefined;
      }
    }

    const mapped = lookupWorkspaceMapping(options.mappings, specifier);
    if (mapped !== undefined) {
      dependencies.set(specifier, mapped);
      addWorkspaceRoot(mapped);
      return undefined;
    }

    const workspaceExport = resolveWorkspacePackageExport(
      host,
      options.workspaceRoot,
      options.workspaceFileIds,
      specifier,
    );
    if (workspaceExport !== undefined) {
      dependencies.set(specifier, workspaceExport);
      addWorkspaceRoot(workspaceExport);
      return undefined;
    }

    const pkg = resolveNodeModule(host, importerDir, specifier);
    if (pkg !== undefined) {
      if (isCommonJsModuleId(pkg.path))
        return (
          "resolve " +
          itemPath +
          ": CommonJS modules are not supported ('" +
          pkg.path +
          "')"
        );
      dependencies.set(specifier, pkg.path);
      if (!seenFiles.has(pkg.path)) {
        seenFiles.add(pkg.path);
        queue.push(pkg);
      }
      return undefined;
    }

    if (!required) return undefined;
    return (
      "resolve " +
      itemPath +
      ": unsupported or missing module '" +
      specifier +
      "'"
    );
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
    const parsed = parseModule(
      sourceText.value,
      sourceLanguageForId(item.path),
    );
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
      if (specifier === undefined) continue;
      const err = resolveSpecifier(
        item.path,
        importerDir,
        dependencies,
        specifier,
        true,
      );
      if (err !== undefined) return { ok: false, error: err };
    }
    for (const specifier of dynamicSpecifiers) {
      if (specifier === undefined) continue;
      const err = resolveSpecifier(
        item.path,
        importerDir,
        dependencies,
        specifier,
        false,
      );
      if (err !== undefined) return { ok: false, error: err };
    }

    const view = sourceText.value;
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
    modules.push(loadedModule);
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
