declare module "node:vm" {
  export type Context = object;
  export type ContextGlobal = typeof globalThis & Record<string, unknown>;

  export interface ContextOptions {
    name?: string;
    origin?: string;
  }
  export interface ScriptOptions {
    filename?: string;
    lineOffset?: number;
    columnOffset?: number;
  }
  export interface RunningScriptOptions {
    displayErrors?: boolean;
  }
  export interface RunningScriptInNewContextOptions extends RunningScriptOptions {
    contextName?: string;
    contextOrigin?: string;
  }
  export interface CompileFunctionOptions extends ScriptOptions {
    parsingContext?: Context;
    contextExtensions?: readonly object[];
  }
  export const constants: {
    readonly DONT_CONTEXTIFY: unique symbol;
  };
  export class Script {
    constructor(code: string, options?: ScriptOptions | string);
    runInThisContext<T = unknown>(options?: RunningScriptOptions): T;
    runInContext<T = unknown>(
      contextifiedObject: Context,
      options?: RunningScriptOptions,
    ): T;
    runInNewContext<T = unknown>(
      contextObject?: Context | typeof constants.DONT_CONTEXTIFY,
      options?: RunningScriptInNewContextOptions,
    ): T;
  }
  export function createContext(
    contextObject: typeof constants.DONT_CONTEXTIFY,
    options?: ContextOptions,
  ): ContextGlobal;
  export function createContext<T extends Context>(
    contextObject: T,
    options?: ContextOptions,
  ): T;
  export function createContext(
    contextObject?: undefined,
    options?: ContextOptions,
  ): Context & Record<string, unknown>;
  export function isContext(object: object): boolean;
  export function runInThisContext<T = unknown>(
    code: string,
    options?: (ScriptOptions & RunningScriptOptions) | string,
  ): T;
  export function runInContext<T = unknown>(
    code: string,
    contextifiedObject: Context,
    options?: (ScriptOptions & RunningScriptOptions) | string,
  ): T;
  export function runInNewContext<T = unknown>(
    code: string,
    contextObject?: Context | typeof constants.DONT_CONTEXTIFY,
    options?: (ScriptOptions & RunningScriptInNewContextOptions) | string,
  ): T;
  export function compileFunction<
    F extends (...args: any[]) => unknown = (...args: unknown[]) => unknown,
  >(
    code: string,
    params?: readonly string[],
    options?: CompileFunctionOptions,
  ): F;

  const vm: {
    readonly Script: typeof Script;
    readonly compileFunction: typeof compileFunction;
    readonly constants: typeof constants;
    readonly createContext: typeof createContext;
    readonly isContext: typeof isContext;
    readonly runInContext: typeof runInContext;
    readonly runInNewContext: typeof runInNewContext;
    readonly runInThisContext: typeof runInThisContext;
  };
  export default vm;
}
