declare module "node:module" {
  /** Canonical Node-style specifiers in Tint's built-in registry. */
  export const builtinModules: readonly string[];
  export function isBuiltin(moduleName: string): boolean;

  export interface ResolveContext {
    conditions: readonly string[];
    importAttributes: Readonly<Record<string, string>>;
    parentURL?: string | undefined;
  }
  export type ModuleFormat = "builtin" | "module";
  export interface ResolveResult {
    url: string;
    format?: ModuleFormat | undefined;
    importAttributes?: Readonly<Record<string, string>> | undefined;
    shortCircuit?: boolean;
  }
  export interface LoadContext {
    conditions: readonly string[];
    importAttributes: Readonly<Record<string, string>>;
    format?: ModuleFormat | undefined;
  }
  export interface LoadResult {
    format?: ModuleFormat | undefined;
    source?: null | undefined;
    shortCircuit?: boolean;
  }
  export type ResolveHook = (
    specifier: string,
    context: ResolveContext,
    nextResolve: (
      specifier: string,
      context?: Partial<ResolveContext>,
    ) => ResolveResult,
  ) => ResolveResult;
  export type LoadHook = (
    url: string,
    context: LoadContext,
    nextLoad: (url: string, context?: Partial<LoadContext>) => LoadResult,
  ) => LoadResult;
  export interface ModuleHooks extends Disposable {
    readonly resolve: ResolveHook | undefined;
    readonly load: LoadHook | undefined;
    deregister(): void;
  }
  export function registerHooks(hooks: {
    resolve?: ResolveHook;
    load?: LoadHook;
  }): ModuleHooks;
  /** Reserved async-worker loader entry point. Throws in Tint. */
  export function register(specifier: unknown, options?: unknown): never;

  export interface SourceMapPayload {
    readonly version: number;
    readonly file?: string;
    readonly sourceRoot?: string;
    readonly sources?: readonly string[];
    readonly sourcesContent?: readonly (string | null)[];
    readonly names?: readonly string[];
    readonly mappings?: string;
    readonly sections?: readonly {
      readonly offset: { readonly line: number; readonly column: number };
      readonly map: SourceMapPayload;
    }[];
  }
  export interface SourceMapping {
    readonly generatedLine: number;
    readonly generatedColumn: number;
    readonly originalSource: string | undefined;
    readonly originalLine: number | undefined;
    readonly originalColumn: number | undefined;
    readonly name: string | undefined;
  }
  export interface SourceOrigin {
    readonly name: string | undefined;
    readonly fileName: string;
    readonly lineNumber: number;
    readonly columnNumber: number;
  }
  export class SourceMap {
    constructor(
      payload: SourceMapPayload,
      options?: { lineLengths?: readonly number[] },
    );
    readonly payload: SourceMapPayload;
    readonly lineLengths: number[] | undefined;
    findEntry(lineOffset: number, columnOffset: number): Partial<SourceMapping>;
    findOrigin(lineNumber: number, columnNumber: number): Partial<SourceOrigin>;
  }
  export function findSourceMap(path: string): SourceMap | undefined;
  export interface SourceMapsSupport {
    readonly enabled: boolean;
    readonly nodeModules: boolean;
    readonly generatedCode: boolean;
  }
  export function getSourceMapsSupport(): SourceMapsSupport;
  export function setSourceMapsSupport(
    enabled: boolean,
    options?: { nodeModules?: boolean; generatedCode?: boolean },
  ): void;
  export interface CompileCacheOptions {
    directory?: string | undefined;
    portable?: boolean | undefined;
  }
  export interface EnableCompileCacheResult {
    readonly status: number;
    readonly message?: string;
    readonly directory?: string;
  }
  export function enableCompileCache(
    options?: string | CompileCacheOptions,
  ): EnableCompileCacheResult;
  export function getCompileCacheDir(): string | undefined;
  export function flushCompileCache(): void;
  export function syncBuiltinESMExports(): void;
  export const globalPaths: string[];
  export function findPackageJSON(
    specifier: string | URL,
    base?: string | URL,
  ): string | undefined;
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
  export function createRequire(filename: string | URL): NodeRequire;
  export class Module {
    id: string;
    path: string;
    exports: Record<string, unknown>;
    filename: string | null;
    loaded: boolean;
    children: Module[];
    paths: string[];
    constructor(id?: string, parent?: Module | null);
    static builtinModules: typeof builtinModules;
    static isBuiltin: typeof isBuiltin;
    static registerHooks: typeof registerHooks;
    static register: typeof register;
    static SourceMap: typeof SourceMap;
    static findSourceMap: typeof findSourceMap;
    static constants: typeof constants;
    static enableCompileCache: typeof enableCompileCache;
    static getCompileCacheDir: typeof getCompileCacheDir;
    static flushCompileCache: typeof flushCompileCache;
    static getSourceMapsSupport: typeof getSourceMapsSupport;
    static setSourceMapsSupport: typeof setSourceMapsSupport;
    static syncBuiltinESMExports: typeof syncBuiltinESMExports;
    static findPackageJSON: typeof findPackageJSON;
    static createRequire: typeof createRequire;
    static globalPaths: typeof globalPaths;
    static Module: typeof Module;
  }
  export const constants: Readonly<{
    compileCacheStatus: Readonly<{
      FAILED: 0;
      ENABLED: 1;
      ALREADY_ENABLED: 2;
      DISABLED: 3;
    }>;
  }>;
  const module: {
    Module: typeof Module;
    builtinModules: typeof builtinModules;
    isBuiltin: typeof isBuiltin;
    registerHooks: typeof registerHooks;
    register: typeof register;
    SourceMap: typeof SourceMap;
    findSourceMap: typeof findSourceMap;
    getSourceMapsSupport: typeof getSourceMapsSupport;
    setSourceMapsSupport: typeof setSourceMapsSupport;
    enableCompileCache: typeof enableCompileCache;
    getCompileCacheDir: typeof getCompileCacheDir;
    flushCompileCache: typeof flushCompileCache;
    syncBuiltinESMExports: typeof syncBuiltinESMExports;
    findPackageJSON: typeof findPackageJSON;
    createRequire: typeof createRequire;
    globalPaths: typeof globalPaths;
    constants: typeof constants;
  };
  export default module;
}
