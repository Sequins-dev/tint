import {
  codedError,
  describeReceived,
  invalidArgument,
} from "./coded-errors.ts";
import { moduleBuiltinNames, setModuleHookDispatcher } from "./module-host.ts";
import { SourceMap } from "./source-map.ts";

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
export { SourceMap };
export default {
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
};
