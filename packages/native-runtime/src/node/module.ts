import {
  codedError,
  describeReceived,
  invalidArgument,
} from "./coded-errors.ts";
import { existsSync, readFileSync, statSync } from "./fs-sync.ts";
import { moduleBuiltinNames, setModuleHookDispatcher } from "./module-host.ts";
import { currentDirectory } from "./path-cwd.ts";
import { posix as posixPath } from "./path-variants.ts";
import { SourceMap } from "./source-map.ts";
import { fileURLToPath, URL } from "./url.ts";

interface HookContext {
  conditions: readonly string[];
  importAttributes: Readonly<Record<string, string>>;
  parentURL?: string | undefined;
  format?: string | undefined;
}
interface HookResult {
  url?: string | undefined;
  format?: string | undefined;
  importAttributes?: Readonly<Record<string, string>> | undefined;
  source?: unknown;
  shortCircuit?: boolean;
}
type Step = (id: string, context?: Partial<HookContext>) => HookResult;
type Hook = (id: string, context: HookContext, next: Step) => HookResult;
type HookName = "resolve" | "load";

const registrations: ModuleHooks[] = [];

export const builtinModules: readonly string[] = Object.freeze(
  moduleBuiltinNames().split("\n"),
);
export function isBuiltin(name: string): boolean {
  return builtinModules.includes(name);
}

function invalidResult(
  hook: HookName,
  key: string,
  expected: string,
  received: unknown,
): Error {
  return codedError(
    new TypeError(
      "Expected " +
        expected +
        ' to be returned for the "' +
        key +
        '" from the "' +
        hook +
        '" hook but got ' +
        describeReceived(received) +
        ".",
    ),
    "ERR_INVALID_RETURN_PROPERTY_VALUE",
  );
}

function unsupported(message: string): Error {
  return codedError(new Error(message), "ERR_METHOD_NOT_IMPLEMENTED");
}

function missingModule(specifier: string): Error {
  return codedError(
    new Error("Cannot resolve captured ESM module " + specifier),
    "ERR_MODULE_NOT_FOUND",
  );
}

function checkFormat(format: string | undefined, url: string): void {
  if (
    format === undefined ||
    format === (url.startsWith("node:") ? "builtin" : "module")
  )
    return;
  throw codedError(
    new TypeError("Unsupported module format " + format + " for " + url),
    "ERR_UNKNOWN_MODULE_FORMAT",
  );
}

class ModuleHooks {
  readonly resolve: Hook | undefined;
  readonly load: Hook | undefined;

  constructor(resolve: Hook | undefined, load: Hook | undefined) {
    this.resolve = resolve;
    this.load = load;
  }

  deregister(): void {
    const index = registrations.indexOf(this);
    if (index < 0) return;
    registrations.splice(index, 1);
    if (registrations.length === 0) setModuleHookDispatcher(undefined);
  }
  [Symbol.dispose](): void {
    this.deregister();
  }
}

export function registerHooks(hooks: {
  resolve?: Hook;
  load?: Hook;
}): ModuleHooks {
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks))
    throw invalidArgument("hooks", "an object", hooks);
  const { resolve, load } = hooks;
  if (resolve !== undefined && typeof resolve !== "function")
    throw invalidArgument("hooks.resolve", "a function", resolve);
  if (load !== undefined && typeof load !== "function")
    throw invalidArgument("hooks.load", "a function", load);
  const registration = new ModuleHooks(resolve, load);
  if (resolve !== undefined || load !== undefined) {
    registrations.push(registration);
    setModuleHookDispatcher(dispatch);
  }
  return registration;
}

/** Async loader workers and their options require a separate loader. */
export function register(_specifier?: unknown, _options?: unknown): never {
  throw unsupported("Asynchronous module loader registration is unavailable");
}

function runChain(
  name: HookName,
  id: string,
  context: HookContext,
  end: Step,
): HookResult {
  let next = end;
  for (const registration of registrations) {
    const hook = registration[name];
    if (hook === undefined) continue;
    const previous = next;
    next = (target, additions): HookResult => {
      if (additions !== undefined) Object.assign(context, additions);
      let continued = false;
      const result = hook(target, context, (specifier, nextContext) => {
        continued = true;
        return previous(specifier, nextContext);
      });
      if (typeof result !== "object" || result === null)
        throw invalidResult(
          name,
          "return",
          "a synchronous result object",
          result,
        );
      if (!continued && result.shortCircuit !== true)
        throw invalidResult(name, "shortCircuit", "true", result.shortCircuit);
      if (name === "resolve" && typeof result.url !== "string")
        throw invalidResult(name, "url", "a URL string", result.url);
      if (result.format !== undefined && typeof result.format !== "string")
        throw invalidResult(name, "format", "a string", result.format);
      if (
        result.importAttributes !== undefined &&
        (typeof result.importAttributes !== "object" ||
          result.importAttributes === null)
      )
        throw invalidResult(
          name,
          "importAttributes",
          "an object",
          result.importAttributes,
        );
      if (result instanceof Promise)
        throw invalidResult(
          name,
          "return",
          "a synchronous result object",
          result,
        );
      return result;
    };
  }
  return next(id);
}

function dispatch(
  specifier: string,
  parentURL: string | undefined,
  importAttributes: Readonly<Record<string, string>>,
  resolveCaptured: (
    id: string,
    parent: string | undefined,
  ) => string | undefined,
  isLoaded: (url: string) => boolean,
): string {
  const conditions = ["node", "import", "module-sync", "node-addons"];
  const resolveContext: HookContext = {
    parentURL,
    conditions,
    importAttributes,
  };
  const resolved = runChain(
    "resolve",
    specifier,
    resolveContext,
    (id, additions) => {
      if (additions !== undefined) Object.assign(resolveContext, additions);
      if (typeof id !== "string")
        throw invalidArgument("specifier", "a string", id);
      const url = resolveCaptured(id, resolveContext.parentURL);
      if (url === undefined) throw missingModule(id);
      return { url, format: url.startsWith("node:") ? undefined : "module" };
    },
  );
  const url = resolved.url;
  if (url === undefined)
    throw invalidResult("resolve", "url", "a URL string", url);
  if (resolveCaptured(url, undefined) !== url) throw missingModule(url);
  checkFormat(resolved.format, url);
  const attributes =
    resolved.importAttributes ?? resolveContext.importAttributes;
  if (Object.keys(attributes).length !== 0)
    throw codedError(
      new TypeError("Import attributes are unavailable for captured modules"),
      "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED",
    );
  if (isLoaded(url)) return url;
  const loadContext: HookContext = {
    conditions,
    importAttributes: attributes,
    format: resolved.format,
  };
  const loaded = runChain("load", url, loadContext, (target, additions) => {
    if (additions !== undefined) Object.assign(loadContext, additions);
    if (target !== url)
      throw unsupported("The load hook cannot replace a captured module URL");
    checkFormat(loadContext.format, target);
    return {
      source: null,
      format: target.startsWith("node:") ? "builtin" : "module",
    };
  });
  checkFormat(loaded.format, url);
  if (!url.startsWith("node:") && loaded.source != null)
    throw unsupported(
      "The captured ESM loader cannot compile replacement source",
    );
  return url;
}

interface SourceMapsOptions {
  nodeModules?: boolean;
  generatedCode?: boolean;
}
interface SourceMapsSupport {
  readonly enabled: boolean;
  readonly nodeModules: boolean;
  readonly generatedCode: boolean;
}
function sourceMapsState(
  enabled: boolean,
  nodeModules: boolean,
  generatedCode: boolean,
): SourceMapsSupport {
  return Object.freeze({
    __proto__: null,
    enabled,
    nodeModules,
    generatedCode,
  });
}
let sourceMaps = sourceMapsState(false, false, false);

export function getSourceMapsSupport(): SourceMapsSupport {
  return sourceMaps;
}
export function setSourceMapsSupport(
  enabled: boolean,
  options: SourceMapsOptions = {},
): void {
  if (typeof enabled !== "boolean")
    throw invalidArgument("enabled", "a boolean", enabled);
  if (typeof options !== "object" || options === null || Array.isArray(options))
    throw invalidArgument("options", "an object", options);
  const { nodeModules = false, generatedCode = false } = options;
  if (typeof nodeModules !== "boolean")
    throw invalidArgument("options.nodeModules", "a boolean", nodeModules);
  if (typeof generatedCode !== "boolean")
    throw invalidArgument("options.generatedCode", "a boolean", generatedCode);
  sourceMaps = sourceMapsState(enabled, nodeModules, generatedCode);
}

export function findSourceMap(_path?: unknown): SourceMap | undefined {
  return undefined;
}

export interface EnableCompileCacheResult {
  readonly status: number;
  readonly message?: string;
  readonly directory?: string;
}

export function enableCompileCache(
  options?: unknown,
): EnableCompileCacheResult {
  if (options !== undefined && typeof options !== "string") {
    if (typeof options !== "object" || options === null)
      throw invalidArgument("options", "a string or an object", options);
    const directory: unknown = Reflect.get(options, "directory");
    if (directory !== undefined && typeof directory !== "string")
      throw invalidArgument("options.directory", "a string", directory);
  }
  return {
    status: constants.compileCacheStatus.DISABLED,
    message: "Compile cache is not supported in AOT-compiled Tint images",
  };
}

export function getCompileCacheDir(): string | undefined {
  return undefined;
}

export function flushCompileCache(): void {
  // No-op: AOT-compiled Tint images do not use a runtime compile cache.
}

export function syncBuiltinESMExports(): void {
  // No-op: Tint ESM built-in exports are bound directly.
}

export const globalPaths: string[] = [];

function toFilePathOrUndefined(value: unknown): string | undefined {
  if (value instanceof URL) {
    return fileURLToPath(value);
  }
  if (typeof value === "string") {
    if (value.startsWith("file://")) {
      return fileURLToPath(value);
    }
    return value;
  }
  return undefined;
}

function isFilePath(path: string): boolean {
  try {
    return statSync(path)?.isFile() === true;
  } catch {
    return false;
  }
}

function isDirPath(path: string): boolean {
  try {
    return statSync(path)?.isDirectory() === true;
  } catch {
    return false;
  }
}

function nodeModulePaths(from: string): string[] {
  const resolved = posixPath.resolve(from);
  const paths: string[] = [];
  let current = resolved;
  while (true) {
    if (posixPath.basename(current) !== "node_modules") {
      paths.push(posixPath.join(current, "node_modules"));
    }
    const parent = posixPath.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return paths;
}

function extractPackageName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const first = specifier.indexOf("/");
    if (first < 0) return specifier;
    const second = specifier.indexOf("/", first + 1);
    return second < 0 ? specifier : specifier.slice(0, second);
  }
  const slash = specifier.indexOf("/");
  return slash < 0 ? specifier : specifier.slice(0, slash);
}

export function findPackageJSON(
  specifier: string | URL,
  base?: string | URL,
): string | undefined {
  if (typeof specifier !== "string" && !(specifier instanceof URL)) {
    throw invalidArgument(
      "specifier",
      "of type string or an instance of URL",
      specifier,
    );
  }
  if (
    base !== undefined &&
    typeof base !== "string" &&
    !(base instanceof URL)
  ) {
    throw invalidArgument("base", "of type string or an instance of URL", base);
  }
  let baseDir: string;
  if (base === undefined) {
    baseDir = currentDirectory();
  } else {
    const rawBase = toFilePathOrUndefined(base) ?? currentDirectory();
    baseDir = isDirPath(rawBase) ? rawBase : posixPath.dirname(rawBase);
  }
  const specPath = toFilePathOrUndefined(specifier);
  if (specPath === undefined) return undefined;

  const isPathLike =
    specifier instanceof URL ||
    specPath.startsWith("/") ||
    specPath.startsWith("./") ||
    specPath.startsWith("../") ||
    specPath === "." ||
    specPath === "..";

  if (isPathLike) {
    const startTarget = posixPath.isAbsolute(specPath)
      ? specPath
      : posixPath.resolve(baseDir, specPath);
    let dir = isDirPath(startTarget)
      ? startTarget
      : posixPath.dirname(startTarget);
    while (true) {
      const candidate = posixPath.join(dir, "package.json");
      if (isFilePath(candidate)) return candidate;
      const parent = posixPath.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return undefined;
  }

  // Bare package specifier: search node_modules upward from baseDir
  const pkgName = extractPackageName(specPath);
  const dirs = nodeModulePaths(baseDir);
  for (let i = 0; i < dirs.length; i++) {
    const nmDir = dirs[i];
    if (nmDir === undefined) continue;
    const candidate = posixPath.join(nmDir, pkgName, "package.json");
    if (isFilePath(candidate)) return candidate;
  }
  return undefined;
}

function resolveFileCandidate(target: string): string | undefined {
  if (isFilePath(target)) return target;
  const exts = [".js", ".json", ".cjs", ".mjs"];
  for (let i = 0; i < exts.length; i++) {
    const ext = exts[i];
    if (ext !== undefined && isFilePath(target + ext)) return target + ext;
  }
  if (isDirPath(target)) {
    const pkgPath = posixPath.join(target, "package.json");
    if (isFilePath(pkgPath)) {
      try {
        const raw = String(readFileSync(pkgPath, "utf8"));
        const parsed: unknown = JSON.parse(raw);
        if (parsed !== null && typeof parsed === "object") {
          const main: unknown = Reflect.get(parsed, "main");
          if (typeof main === "string" && main.length > 0) {
            const resolvedMain = resolveFileCandidate(
              posixPath.resolve(target, main),
            );
            if (resolvedMain !== undefined) return resolvedMain;
          }
        }
      } catch {
        // Ignore malformed package.json
      }
    }
    for (let i = 0; i < exts.length; i++) {
      const ext = exts[i];
      if (ext === undefined) continue;
      const idx = posixPath.join(target, "index" + ext);
      if (isFilePath(idx)) return idx;
    }
  }
  return undefined;
}

function resolveRequireId(id: string, baseDir: string): string {
  if (isBuiltin(id) || (id.startsWith("node:") && isBuiltin(id.slice(5)))) {
    return id;
  }
  if (
    id.startsWith("/") ||
    id.startsWith("./") ||
    id.startsWith("../") ||
    id === "." ||
    id === ".."
  ) {
    const target = posixPath.isAbsolute(id)
      ? id
      : posixPath.resolve(baseDir, id);
    const found = resolveFileCandidate(target);
    if (found !== undefined) return found;
  } else {
    const searchDirs = nodeModulePaths(baseDir);
    for (let i = 0; i < searchDirs.length; i++) {
      const nmDir = searchDirs[i];
      if (nmDir === undefined) continue;
      const found = resolveFileCandidate(posixPath.join(nmDir, id));
      if (found !== undefined) return found;
    }
  }
  throw codedError(
    new Error("Cannot find module '" + id + "'"),
    "MODULE_NOT_FOUND",
  );
}

const requireCache: Record<
  string,
  { id: string; filename: string; loaded: boolean; exports: unknown }
> = {};

export interface NodeRequireResolve {
  (id: string, options?: { paths?: string[] }): string;
  paths(request: string): string[] | null;
}

export interface NodeRequire {
  (id: string): unknown;
  resolve: NodeRequireResolve;
  cache: Record<string, unknown>;
  extensions: Record<string, unknown>;
  main: unknown;
}

export function createRequire(filename: string | URL): NodeRequire {
  let filepath: string;
  if (filename instanceof URL) {
    if (filename.protocol !== "file:") {
      throw codedError(
        new TypeError(
          'The argument "filename" must be a file URL object, file URL string, or absolute path string. Received ' +
            filename.href,
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
    filepath = fileURLToPath(filename);
  } else if (typeof filename === "string") {
    if (filename.startsWith("file://")) {
      filepath = fileURLToPath(filename);
    } else if (posixPath.isAbsolute(filename)) {
      filepath = filename;
    } else {
      throw codedError(
        new TypeError(
          'The argument "filename" must be a file URL object, file URL string, or absolute path string. Received ' +
            JSON.stringify(filename),
        ),
        "ERR_INVALID_ARG_VALUE",
      );
    }
  } else {
    throw codedError(
      new TypeError(
        'The argument "filename" must be a file URL object, file URL string, or absolute path string.',
      ),
      "ERR_INVALID_ARG_VALUE",
    );
  }

  const baseDir = posixPath.dirname(filepath);

  const resolveFn: NodeRequireResolve = Object.assign(
    (id: string, options?: { paths?: string[] }): string => {
      if (typeof id !== "string") {
        throw invalidArgument("request", "of type string", id);
      }
      if (
        options !== undefined &&
        options !== null &&
        Array.isArray(options.paths)
      ) {
        for (let i = 0; i < options.paths.length; i++) {
          const p = options.paths[i];
          if (typeof p !== "string") continue;
          try {
            return resolveRequireId(id, posixPath.resolve(baseDir, p));
          } catch {
            // Try next path
          }
        }
      }
      return resolveRequireId(id, baseDir);
    },
    {
      paths(request: string): string[] | null {
        if (typeof request !== "string") {
          throw invalidArgument("request", "of type string", request);
        }
        if (
          isBuiltin(request) ||
          (request.startsWith("node:") && isBuiltin(request.slice(5)))
        ) {
          return null;
        }
        if (
          request.startsWith("/") ||
          request.startsWith("./") ||
          request.startsWith("../")
        ) {
          return [baseDir];
        }
        return nodeModulePaths(baseDir);
      },
    },
  );

  const req: NodeRequire = Object.assign(
    (id: string): unknown => {
      if (typeof id !== "string") {
        throw invalidArgument("id", "of type string", id);
      }
      const bare = id.startsWith("node:") ? id.slice(5) : id;
      if (bare === "module") return moduleDefaultExport;
      // Check global builtin registry or process.getBuiltinModule
      const reg: unknown = Reflect.get(
        globalThis,
        Symbol.for("tint.node.builtinRegistry"),
      );
      if (reg instanceof Map) {
        if (reg.has(id)) return reg.get(id);
        if (reg.has(bare)) return reg.get(bare);
        if (reg.has("node:" + bare)) return reg.get("node:" + bare);
      }
      const proc: unknown = Reflect.get(globalThis, "process");
      if (proc !== null && proc !== undefined && typeof proc === "object") {
        const getBuiltin: unknown = Reflect.get(proc, "getBuiltinModule");
        if (typeof getBuiltin === "function") {
          const found: unknown = Reflect.apply(getBuiltin, proc, [id]);
          if (found !== undefined) return found;
        }
      }
      const resolved = resolveRequireId(id, baseDir);
      const cached = requireCache[resolved];
      if (cached !== undefined) return cached.exports;
      if (resolved.endsWith(".json") && existsSync(resolved)) {
        const parsed: unknown = JSON.parse(
          String(readFileSync(resolved, "utf8")),
        );
        requireCache[resolved] = {
          id: resolved,
          filename: resolved,
          loaded: true,
          exports: parsed,
        };
        return parsed;
      }
      throw codedError(
        new Error("Cannot load dynamic module '" + id + "' at runtime"),
        "MODULE_NOT_FOUND",
      );
    },
    {
      resolve: resolveFn,
      cache: requireCache,
      extensions: {},
      main: undefined,
    },
  );
  return req;
}

export const constants = Object.freeze({
  __proto__: null,
  compileCacheStatus: Object.freeze({
    __proto__: null,
    FAILED: 0,
    ENABLED: 1,
    ALREADY_ENABLED: 2,
    DISABLED: 3,
  }),
});

export class Module {
  id: string;
  path: string;
  exports: Record<string, unknown>;
  filename: string | null;
  loaded: boolean;
  children: Module[];
  paths: string[];

  constructor(id = "", _parent: Module | null = null) {
    this.id = id;
    this.path = id.length > 0 ? posixPath.dirname(id) : "";
    this.exports = {};
    this.filename = null;
    this.loaded = false;
    this.children = [];
    this.paths = [];
  }

  static builtinModules = builtinModules;
  static isBuiltin = isBuiltin;
  static registerHooks = registerHooks;
  static register = register;
  static SourceMap = SourceMap;
  static findSourceMap = findSourceMap;
  static constants = constants;
  static enableCompileCache = enableCompileCache;
  static getCompileCacheDir = getCompileCacheDir;
  static flushCompileCache = flushCompileCache;
  static getSourceMapsSupport = getSourceMapsSupport;
  static setSourceMapsSupport = setSourceMapsSupport;
  static syncBuiltinESMExports = syncBuiltinESMExports;
  static findPackageJSON = findPackageJSON;
  static createRequire = createRequire;
  static globalPaths = globalPaths;
  static _nodeModulePaths = nodeModulePaths;
  static Module = Module;
}

export { SourceMap };
const moduleDefaultExport = {
  Module,
  builtinModules,
  isBuiltin,
  registerHooks,
  register,
  SourceMap,
  findSourceMap,
  constants,
  enableCompileCache,
  getCompileCacheDir,
  flushCompileCache,
  getSourceMapsSupport,
  setSourceMapsSupport,
  syncBuiltinESMExports,
  findPackageJSON,
  createRequire,
  globalPaths,
};
export default moduleDefaultExport;
