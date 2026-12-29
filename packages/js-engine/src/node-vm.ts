import { parseDynamicFunction } from "@tint/typescript/syntax";
import {
  createGlobalEnvironment,
  type GlobalEnvironment,
} from "@tint/js-runtime/environments/global";
import {
  finishLoadingImportedModule,
  type ModuleLoadPayload,
  type ModuleReferrer,
  type ModuleRequest,
} from "@tint/js-runtime/modules";
import { createResolvingFunctions } from "@tint/js-runtime/promises";
import {
  builtinFunction,
  builtinProperty,
  callObjectValue,
  constructObjectValue,
  createArray0,
  createArray2,
  createCallableObject,
  createConstructorObject,
  createDataProperty,
  createExoticObject,
  objectPrototype,
  createObject,
  createProgramRealmCore,
  createPromiseObject,
  createRuntimeError,
  createScriptPromiseHooks,
  createSymbolValue,
  defineOwnProperty,
  deleteProperty,
  drainScriptJobs,
  ecmascriptConstructorGroups,
  ensureRareSlots,
  exoticSlots,
  promiseData,
  getOwnProperty,
  getProperty,
  hasProperty,
  installDirectEvalCompiler,
  installEvalCompiler,
  installEvalIntrinsic,
  installGlobalProperties,
  installIntlIntrinsics,
  installMathIntrinsics,
  installProgramConstructorGroup,
  installReflectIntrinsics,
  isArrayValue,
  isCallableObject,
  ownKeys,
  projectArrayBufferView,
  scriptPropertyKeyOrder,
  setIntegrityLevel,
  setProperty,
  stringValueOrThrow,
  viewObjectValue,
  viewSymbolValue,
  wellKnownSymbol,
  type ErrorRealm,
  type ObjectCall,
  type ObjectHooks,
  type OrdinaryObject,
  type ScriptOrigin,
  type ScriptPropertyKey,
  type ScriptSourceLocations,
} from "@tint/js-runtime/objects";
import {
  createDirectEvaluator,
  createIndirectEvaluator,
  createPreparedScriptRunner,
  createScriptDynamicFunctionCompiler,
  type PreparedScript,
  type ScriptEvaluationContext,
  type ScriptEvaluationHost,
} from "./script-evaluation.ts";

export type { ScriptEvaluationHost } from "./script-evaluation.ts";

type VmObject = OrdinaryObject<ScriptPropertyKey, unknown>;
interface ActiveExecutionFrame {
  readonly deadlineMs: number | undefined;
  readonly timeoutMs: number | undefined;
  readonly breakOnSigint: boolean;
}
interface VmImportPolicy {
  readonly mode: "missing" | "main-loader" | "missing-flag";
}
interface ScriptSource {
  readonly code: string;
  readonly filename: string;
  readonly lineOffset: number;
  readonly columnOffset: number;
  readonly importPolicy: VmImportPolicy;
  readonly cachedDataProvided: boolean;
  readonly produceCachedData: boolean;
  readonly sourceMapURL: string | undefined;
  readonly prepared?: PreparedScript;
}
function sourceLineAt(code: string, line: number): string {
  if (line <= 0) return "";
  let current = 1;
  let index = 0;
  while (current < line && index < code.length) {
    const next = code.indexOf("\n", index);
    if (next < 0) return "";
    index = next + 1;
    current++;
  }
  if (current !== line) return "";
  let end = code.indexOf("\n", index);
  if (end < 0) end = code.length;
  if (end > index && code.charCodeAt(end - 1) === 13) end--;
  return code.slice(index, end);
}
function countNewlines(text: string): number {
  let count = 0;
  let index = 0;
  while (index < text.length) {
    const next = text.indexOf("\n", index);
    if (next < 0) break;
    count++;
    index = next + 1;
  }
  return count;
}
function formatDecoration(
  filename: string,
  displayLine: number,
  sourceLine: string,
  caretColumn: number,
): string {
  const indent = caretColumn > 1 ? " ".repeat(caretColumn - 1) : "";
  return (
    filename +
    ":" +
    String(displayLine) +
    "\n" +
    sourceLine +
    "\n" +
    indent +
    "^\n\n"
  );
}
function preparedLocations(
  prepared: PreparedScript,
): ScriptSourceLocations | undefined {
  return prepared.kind === "lowered" || prepared.kind === "compiled"
    ? prepared.locations
    : undefined;
}
function extractSourceMapURL(code: string): string | undefined {
  let result: string | undefined;
  let index = 0;
  while (index < code.length) {
    let end = code.indexOf("\n", index);
    if (end < 0) end = code.length;
    let lineEnd = end;
    if (lineEnd > index && code.charCodeAt(lineEnd - 1) === 13) lineEnd--;
    let start = index;
    while (
      start < lineEnd &&
      (code.charCodeAt(start) === 32 || code.charCodeAt(start) === 9)
    )
      start++;
    if (
      start + 21 <= lineEnd &&
      code.charCodeAt(start) === 47 &&
      code.charCodeAt(start + 1) === 47 &&
      (code.charCodeAt(start + 2) === 35 ||
        code.charCodeAt(start + 2) === 64) &&
      code.slice(start + 3, start + 21) === " sourceMappingURL="
    ) {
      const url = code.slice(start + 21, lineEnd).trim();
      if (url.length > 0) result = url;
    }
    index = end + 1;
  }
  return result;
}
const vmConsoleNoopMethods: readonly string[] = [
  "debug",
  "error",
  "info",
  "log",
  "warn",
  "dir",
  "dirxml",
  "table",
  "trace",
  "group",
  "groupCollapsed",
  "groupEnd",
  "clear",
  "count",
  "countReset",
  "assert",
  "profile",
  "profileEnd",
  "time",
  "timeLog",
  "timeEnd",
  "timeStamp",
];

/** Per-context V8-shaped console (no-op logging unless an inspector delegate
 * exists, matching Node's vm contexts). */
function createVmConsoleObject(
  inner: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  backing: VmObject,
  includeExtras: boolean,
): VmObject {
  const consoleObject = createObject<ScriptPropertyKey, unknown>(
    inner.objectPrototype,
  );
  builtinProperty(
    consoleObject,
    wellKnownSymbol(inner.symbolRegistry, "toStringTag"),
    "console",
    false,
    true,
    hooks,
  );
  for (const name of vmConsoleNoopMethods) {
    if (name === undefined) throw "VM_CONSOLE_METHOD_INVARIANT";
    createDataProperty<ScriptPropertyKey, unknown>(
      consoleObject,
      name,
      builtinFunction(
        inner.functionPrototype,
        name,
        0,
        (_receiver, _args): unknown => undefined,
        hooks,
      ),
      hooks,
    );
  }
  if (includeExtras) {
    createDataProperty<ScriptPropertyKey, unknown>(
      consoleObject,
      "context",
      builtinFunction(
        inner.functionPrototype,
        "context",
        0,
        (_receiver, _args): unknown =>
          createVmConsoleObject(inner, hooks, backing, false),
        hooks,
      ),
      hooks,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      consoleObject,
      "createTask",
      builtinFunction(
        inner.functionPrototype,
        "createTask",
        1,
        (_receiver, _args): unknown => {
          const task = createObject<ScriptPropertyKey, unknown>(
            inner.objectPrototype,
          );
          createDataProperty<ScriptPropertyKey, unknown>(
            task,
            "run",
            builtinFunction(
              inner.functionPrototype,
              "run",
              1,
              (_taskReceiver, taskArgs): unknown => {
                const fn = viewObjectValue(taskArgs[0], backing);
                if (
                  fn === undefined ||
                  !isCallableObject<ScriptPropertyKey, unknown>(fn)
                )
                  throw createRuntimeError(inner, "type");
                const result = callObjectValue(fn, undefined, [], backing);
                if (result.error !== "none") throw result.value;
                return result.value;
              },
              hooks,
            ),
            hooks,
          );
          return task;
        },
        hooks,
      ),
      hooks,
    );
  }
  return consoleObject;
}

/** The actual Script binding object intercepts sandbox properties. The
 * sandbox stays the caller's object and keeps its own descriptors/prototype.
 * Intrinsics live on the realm's backing object and never leak onto it. */
function contextGlobal(
  context: ScriptEvaluationContext,
  sandbox: VmObject,
): VmObject {
  const { object: backing, hooks } = context.global;
  return createExoticObject<ScriptPropertyKey, unknown>(
    objectPrototype<ScriptPropertyKey, unknown>(backing),
    {
      getOwnProperty: (_object, key) =>
        getOwnProperty<ScriptPropertyKey, unknown>(sandbox, key) ??
        getOwnProperty<ScriptPropertyKey, unknown>(backing, key),
      hasProperty: (_object, key) =>
        hasProperty<ScriptPropertyKey, unknown>(sandbox, key) ||
        hasProperty<ScriptPropertyKey, unknown>(backing, key),
      get: (object, key, receiver, _hooks) => {
        if (!hasProperty<ScriptPropertyKey, unknown>(sandbox, key))
          return getProperty<ScriptPropertyKey, unknown>(
            backing,
            key,
            receiver,
            hooks,
          );
        const value = getProperty<ScriptPropertyKey, unknown>(
          sandbox,
          key,
          sandbox,
          hooks,
        );
        return value === sandbox ? object : value;
      },
      set: (_object, key, value, _receiver, _hooks) =>
        setProperty<ScriptPropertyKey, unknown>(
          sandbox,
          key,
          value,
          { value: sandbox, object: sandbox },
          hooks,
        ),
      defineOwnProperty: (_object, key, update, _hooks) =>
        defineOwnProperty<ScriptPropertyKey, unknown>(
          sandbox,
          key,
          update,
          hooks,
        ),
      deleteProperty: (_object, key): boolean =>
        getOwnProperty<ScriptPropertyKey, unknown>(sandbox, key) !== undefined
          ? deleteProperty<ScriptPropertyKey, unknown>(sandbox, key)
          : deleteProperty<ScriptPropertyKey, unknown>(backing, key),
      ownKeys: (_object): ScriptPropertyKey[] => {
        const keys = ownKeys<ScriptPropertyKey, unknown>(
          sandbox,
          (key): number => scriptPropertyKeyOrder(key),
        );
        for (const key of ownKeys<ScriptPropertyKey, unknown>(
          backing,
          (key): number => scriptPropertyKeyOrder(key),
        ))
          if (key !== undefined && !keys.includes(key)) keys.push(key);
        return keys;
      },
      preventExtensions: (_object): boolean => false,
    },
    undefined,
    undefined,
    context.realm.executionContext,
  );
}

/** Installs eval and dynamic-function compilers on a realm backed by the
 * shared ScriptEvaluationHost, preserving any already-installed compilers
 * and honoring `codeGenerationStrings === false`. */
export function installRealmScriptCompilers(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
): void {
  const inner = context.realm;
  if (inner.evalFunction !== undefined && inner.evalCompiler === undefined) {
    installEvalCompiler(inner, createIndirectEvaluator(context, host));
    installDirectEvalCompiler(inner, createDirectEvaluator(context, host));
  }
  if (
    inner.codeGenerationStrings &&
    inner.dynamicFunctionCompiler === undefined
  ) {
    inner.dynamicFunctionCompiler = createScriptDynamicFunctionCompiler(
      context,
      host,
    );
  }
}

const vmByRealm = new Map<ErrorRealm, VmObject>();

export function createNodeVm(
  current: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
  random?: () => number,
): VmObject {
  const existing = vmByRealm.get(current.realm);
  if (existing !== undefined) return existing;
  installRealmScriptCompilers(current, host);
  const { realm, global } = current;
  const hooks = global.hooks;
  const contexts = new Map<VmObject, ScriptEvaluationContext>();
  realm.vmContextRealm = (sandbox: VmObject): ErrorRealm | undefined =>
    contexts.get(sandbox)?.realm;
  const afterEvaluateContexts = new Set<ScriptEvaluationContext>();
  const scripts = new Map<VmObject, ScriptSource>();
  const interrupt = host.interrupt;
  const localTimeoutSentinel = {};
  const activeFrames: ActiveExecutionFrame[] = [];
  function effectiveDeadlineMs(): number | undefined {
    let earliest: number | undefined;
    for (const frame of activeFrames) {
      if (
        frame !== undefined &&
        frame.deadlineMs !== undefined &&
        (earliest === undefined || frame.deadlineMs < earliest)
      )
        earliest = frame.deadlineMs;
    }
    return earliest;
  }
  function hasExpiredOuterFrame(
    now: number,
    myDeadline: number | undefined,
  ): boolean {
    for (const frame of activeFrames) {
      if (frame === undefined || frame.deadlineMs === undefined) continue;
      if (
        now >= frame.deadlineMs ||
        (myDeadline !== undefined && frame.deadlineMs <= myDeadline)
      )
        return true;
    }
    return false;
  }
  const bare = createSymbolValue("vm_context_no_contextify");
  const mainLoaderSymbol = createSymbolValue(
    "vm_dynamic_import_main_context_default",
  );
  const policyMissing: VmImportPolicy = { mode: "missing" };
  const policyMainLoader: VmImportPolicy = { mode: "main-loader" };
  const policyMissingFlag: VmImportPolicy = { mode: "missing-flag" };
  const baseMainLoader = realm.moduleLoader;
  const runner = createPreparedScriptRunner(host);

  function vmPolicyOf(referrer: ModuleReferrer): VmImportPolicy | undefined {
    if (referrer.kind !== "script") return undefined;
    const hostDefined = referrer.hostDefined;
    if (hostDefined === policyMissing) return policyMissing;
    if (hostDefined === policyMainLoader) return policyMainLoader;
    if (hostDefined === policyMissingFlag) return policyMissingFlag;
    return undefined;
  }
  function dispatchVmImport(
    policy: VmImportPolicy,
    referrer: ModuleReferrer,
    request: ModuleRequest,
    hostDefined: unknown,
    payload: ModuleLoadPayload,
  ): void {
    if (policy === policyMissing) {
      finishLoadingImportedModule(referrer, request, payload, {
        ok: false,
        error: error(
          "type",
          "A dynamic import callback was not specified.",
          "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING",
        ),
      });
      return;
    }
    if (policy === policyMissingFlag) {
      finishLoadingImportedModule(referrer, request, payload, {
        ok: false,
        error: error(
          "type",
          "A dynamic import callback was invoked without --experimental-vm-modules",
          "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG",
        ),
      });
      return;
    }
    if (baseMainLoader === undefined) {
      finishLoadingImportedModule(referrer, request, payload, {
        ok: false,
        error: error(
          "type",
          "Cannot find module '" + request.specifier + "'",
          "ERR_MODULE_NOT_FOUND",
        ),
      });
      return;
    }
    baseMainLoader(referrer, request, hostDefined, payload);
  }
  realm.moduleLoader = (
    referrer: ModuleReferrer,
    request: ModuleRequest,
    hostDefined: unknown,
    payload: ModuleLoadPayload,
  ): void => {
    const policy = vmPolicyOf(referrer);
    if (policy !== undefined) {
      dispatchVmImport(policy, referrer, request, hostDefined, payload);
      return;
    }
    if (baseMainLoader === undefined) {
      finishLoadingImportedModule(referrer, request, payload, {
        ok: false,
        error: createRuntimeError(realm, "type"),
      });
      return;
    }
    baseMainLoader(referrer, request, hostDefined, payload);
  };

  function valueAt(object: VmObject, name: ScriptPropertyKey): unknown {
    return getProperty<ScriptPropertyKey, unknown>(object, name, object, hooks);
  }
  function errorIn(
    targetRealm: ErrorRealm,
    kind: string,
    message: string,
    code?: string,
  ): VmObject {
    const result = createRuntimeError(targetRealm, kind, message);
    if (code !== undefined)
      createDataProperty<ScriptPropertyKey, unknown>(
        result,
        "code",
        code,
        targetRealm.objectHooks,
      );
    return result;
  }
  function error(kind: string, message: string, code?: string): VmObject {
    return errorIn(realm, kind, message, code);
  }
  function invalid(name: string, expected: string): never {
    throw error(
      "type",
      'The "' + name + '" argument must be ' + expected,
      "ERR_INVALID_ARG_TYPE",
    );
  }
  function objectArg(value: unknown, name: string): VmObject {
    const object = viewObjectValue(value, global.object);
    if (
      object === undefined ||
      object.internalRareSlots?.internalCall !== undefined
    )
      return invalid(name, "of type object");
    return object;
  }
  function option(value: unknown, name: string): unknown {
    return value === undefined || typeof value === "string"
      ? undefined
      : valueAt(objectArg(value, "options"), name);
  }
  function textOption(
    options: unknown,
    name: string,
    fallback: string,
  ): string {
    const value = option(options, name);
    if (value === undefined) return fallback;
    if (typeof value !== "string")
      return invalid("options." + name, "of type string");
    return value;
  }
  function offset(options: unknown, name: string): number {
    const value = option(options, name);
    if (value === undefined) return 0;
    if (typeof value !== "number")
      return invalid("options." + name, "of type number");
    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
      throw error(
        "range",
        'The "options.' + name + '" argument is out of range',
        "ERR_OUT_OF_RANGE",
      );
    return value;
  }
  function parseImportModuleDynamically(options: unknown): VmImportPolicy {
    const value = option(options, "importModuleDynamically");
    if (value === undefined) return policyMissing;
    if (viewSymbolValue(value) === mainLoaderSymbol) return policyMainLoader;
    const callableTarget = viewObjectValue(value, global.object);
    if (
      callableTarget !== undefined &&
      isCallableObject<ScriptPropertyKey, unknown>(callableTarget)
    )
      return policyMissingFlag;
    return invalid("options.importModuleDynamically", "of type function");
  }
  function parseCachedDataOption(options: unknown): boolean {
    const value = option(options, "cachedData");
    if (value === undefined) return false;
    if (projectArrayBufferView(value, global.object) === undefined)
      return invalid(
        "options.cachedData",
        "an instance of Buffer, TypedArray, or DataView",
      );
    return true;
  }
  function parseProduceCachedDataOption(options: unknown): boolean {
    const value = option(options, "produceCachedData");
    if (value === undefined) return false;
    if (typeof value !== "boolean")
      return invalid("options.produceCachedData", "of type boolean");
    return value;
  }
  function parseTimeoutOption(options: unknown): number | undefined {
    const value = option(options, "timeout");
    if (value === undefined) return undefined;
    if (typeof value !== "number")
      return invalid("options.timeout", "of type number");
    if (!Number.isInteger(value))
      throw error(
        "range",
        'The value of "options.timeout" is out of range. It must be an integer',
        "ERR_OUT_OF_RANGE",
      );
    if (value < 1 || value > 4294967295)
      throw error(
        "range",
        'The value of "options.timeout" is out of range. It must be >= 1 && <= 4294967295',
        "ERR_OUT_OF_RANGE",
      );
    return value;
  }
  function parseBreakOnSigintOption(options: unknown): boolean {
    const value = option(options, "breakOnSigint");
    if (value === undefined) return false;
    if (typeof value !== "boolean")
      return invalid("options.breakOnSigint", "of type boolean");
    return value;
  }
  function parseMicrotaskModeOption(
    options: unknown,
  ): "afterEvaluate" | undefined {
    const value = option(options, "microtaskMode");
    if (value === undefined) return undefined;
    if (value !== "afterEvaluate")
      throw error(
        "type",
        "The property 'options.microtaskMode' must be one of: 'afterEvaluate', undefined",
        "ERR_INVALID_ARG_VALUE",
      );
    return value;
  }
  function parseCodeGenerationOption(options: unknown, name: string): boolean {
    const value = option(options, name);
    if (value === undefined) return true;
    const obj = objectArg(value, "options." + name);
    const strings = valueAt(obj, "strings");
    if (strings !== undefined && typeof strings !== "boolean")
      return invalid("options." + name + ".strings", "of type boolean");
    const wasm = valueAt(obj, "wasm");
    if (wasm !== undefined && typeof wasm !== "boolean")
      return invalid("options." + name + ".wasm", "of type boolean");
    return strings !== false;
  }
  function emptyBuffer(): VmObject {
    const bufferCtor = viewObjectValue(
      valueAt(global.object, "Buffer"),
      global.object,
    );
    if (bufferCtor !== undefined) {
      const alloc = viewObjectValue(
        valueAt(bufferCtor, "alloc"),
        global.object,
      );
      if (
        alloc !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(alloc)
      ) {
        const allocated = callObjectValue(
          alloc,
          bufferCtor,
          [0],
          global.object,
        );
        if (allocated.error === "none") {
          const view = viewObjectValue(allocated.value, global.object);
          if (view !== undefined) return view;
        }
      }
    }
    const uint8Ctor = viewObjectValue(
      valueAt(global.object, "Uint8Array"),
      global.object,
    );
    if (
      uint8Ctor !== undefined &&
      uint8Ctor.internalRareSlots?.internalConstruct !== undefined
    ) {
      const constructed = constructObjectValue(uint8Ctor, [0], uint8Ctor);
      if (constructed.error === "none") {
        const view = viewObjectValue(constructed.value, global.object);
        if (view !== undefined) return view;
      }
    }
    return createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
  }
  function attachCachedDataProperties(
    target: VmObject,
    cachedDataProvided: boolean,
    produceCachedData: boolean,
  ): void {
    if (cachedDataProvided) {
      createDataProperty<ScriptPropertyKey, unknown>(
        target,
        "cachedDataRejected",
        true,
        hooks,
      );
    }
    if (produceCachedData) {
      createDataProperty<ScriptPropertyKey, unknown>(
        target,
        "cachedData",
        emptyBuffer(),
        hooks,
      );
      createDataProperty<ScriptPropertyKey, unknown>(
        target,
        "cachedDataProduced",
        true,
        hooks,
      );
    }
  }
  function sourceFor(code: string, options: unknown): ScriptSource {
    return {
      code,
      filename:
        typeof options === "string"
          ? options
          : textOption(options, "filename", "evalmachine.<anonymous>"),
      lineOffset: offset(options, "lineOffset"),
      columnOffset: offset(options, "columnOffset"),
      importPolicy: parseImportModuleDynamically(options),
      cachedDataProvided: parseCachedDataOption(options),
      produceCachedData: parseProduceCachedDataOption(options),
      sourceMapURL: extractSourceMapURL(code),
    };
  }
  function syntax(
    source: ScriptSource,
    message: string,
    line: number,
    column: number,
  ): never {
    const failure = error("syntax", message);
    const displayLine = source.lineOffset + line;
    const sourceLine = sourceLineAt(source.code, line);
    const header = formatDecoration(
      source.filename,
      displayLine,
      sourceLine,
      column,
    );
    const slots = exoticSlots(failure);
    const existing = slots.internalErrorStack;
    slots.internalErrorStack =
      existing === undefined
        ? header + "SyntaxError: " + message
        : header + existing;
    slots.internalErrorDecorated = true;
    throw failure;
  }
  function prepare(code: unknown, options: unknown): ScriptSource {
    const source = sourceFor(stringValueOrThrow(code, hooks, realm), options);
    const prepared = runner.prepare(source.code);
    if (!prepared.ok)
      return syntax(source, prepared.message, prepared.line, prepared.column);
    return {
      code: source.code,
      filename: source.filename,
      lineOffset: source.lineOffset,
      columnOffset: source.columnOffset,
      importPolicy: source.importPolicy,
      cachedDataProvided: source.cachedDataProvided,
      produceCachedData: source.produceCachedData,
      sourceMapURL: source.sourceMapURL,
      prepared: prepared.value,
    };
  }
  function execute(
    source: ScriptSource,
    targetContext: ScriptEvaluationContext,
    options: unknown,
  ): unknown {
    const display = option(options, "displayErrors");
    if (display !== undefined && typeof display !== "boolean")
      return invalid("options.displayErrors", "of type boolean");
    const timeout = parseTimeoutOption(options);
    const breakOnSigint = parseBreakOnSigintOption(options);
    if (timeout !== undefined && interrupt === undefined)
      throw error(
        "error",
        "Script execution timeout is not supported by this host",
        "ERR_METHOD_NOT_IMPLEMENTED",
      );
    const prepared = source.prepared;
    if (prepared === undefined) throw "VM_PREPARED_SCRIPT_INVARIANT";
    const locations = preparedLocations(prepared);
    const origin: ScriptOrigin = {
      filename: source.filename,
      lineOffset: source.lineOffset,
      columnOffset: source.columnOffset,
      wrapperLineOffset: 0,
      locations,
    };
    let myDeadline: number | undefined = undefined;
    let pushed = false;
    let popped = false;
    const armExecution = (): void => {
      if (pushed) return;
      pushed = true;
      myDeadline =
        timeout !== undefined && interrupt !== undefined
          ? interrupt.now() + timeout
          : undefined;
      activeFrames.push({
        deadlineMs: myDeadline,
        timeoutMs: timeout,
        breakOnSigint,
      });
      if (interrupt !== undefined && myDeadline !== undefined)
        interrupt.setDeadline(effectiveDeadlineMs());
    };
    try {
      const value = runner.run(
        prepared,
        targetContext,
        source.importPolicy,
        origin,
        armExecution,
      );
      if (afterEvaluateContexts.has(targetContext)) {
        const deadline = effectiveDeadlineMs();
        drainScriptJobs(
          targetContext.realm.agent,
          (jobError): void => {
            if (
              jobError === localTimeoutSentinel ||
              (interrupt !== undefined && interrupt.isInterrupted(jobError))
            )
              throw jobError;
          },
          interrupt === undefined
            ? undefined
            : (): void => {
                if (
                  interrupt.isInterrupted(undefined) ||
                  (deadline !== undefined && interrupt.now() >= deadline)
                )
                  throw localTimeoutSentinel;
              },
          true,
        );
      }
      return value;
    } catch (cause) {
      const isLocalTimeout = cause === localTimeoutSentinel;
      const isHostInterrupt =
        !isLocalTimeout &&
        interrupt !== undefined &&
        interrupt.isInterrupted(cause);
      if (isLocalTimeout || isHostInterrupt) {
        if (pushed && !popped) {
          activeFrames.pop();
          popped = true;
        }
        const checkSigint =
          isHostInterrupt && interrupt !== undefined
            ? interrupt.isSigint
            : undefined;
        const isSigint = checkSigint !== undefined ? checkSigint() : false;
        if (isSigint) {
          if (breakOnSigint) {
            if (interrupt !== undefined) {
              interrupt.clearInterrupt();
              interrupt.setDeadline(effectiveDeadlineMs());
            }
            throw errorIn(
              targetContext.realm,
              "error",
              "Script execution was interrupted by SIGINT",
              "ERR_SCRIPT_EXECUTION_INTERRUPTED",
            );
          }
          throw cause;
        }
        const now = interrupt !== undefined ? interrupt.now() : 0;
        if (myDeadline === undefined || hasExpiredOuterFrame(now, myDeadline)) {
          throw cause;
        }
        if (interrupt !== undefined) {
          interrupt.clearInterrupt();
          interrupt.setDeadline(effectiveDeadlineMs());
        }
        throw errorIn(
          targetContext.realm,
          "error",
          "Script execution timed out after " + String(timeout) + "ms",
          "ERR_SCRIPT_EXECUTION_TIMEOUT",
        );
      }
      if (display !== false) {
        const object = viewObjectValue(cause, global.object);
        if (object !== undefined) {
          const data = object.internalRareSlots?.internalExoticSlots;
          if (
            data !== undefined &&
            data.internalErrorData &&
            !data.internalErrorDecorated
          ) {
            let rawLine = 1;
            let rawCol = 1;
            if (
              data.internalErrorOrigin === origin &&
              data.internalErrorThrowLine > 0
            ) {
              rawLine = data.internalErrorThrowLine;
              rawCol =
                data.internalErrorThrowColumn > 0
                  ? data.internalErrorThrowColumn
                  : 1;
            } else if (locations !== undefined) {
              const top = locations.topLevel;
              const fallback = top.throwSite ?? top.errorSite ?? top.start;
              rawLine = fallback.line;
              rawCol = fallback.column;
            }
            const header = formatDecoration(
              source.filename,
              rawLine + source.lineOffset,
              sourceLineAt(source.code, rawLine),
              rawCol,
            );
            const stack = data.internalErrorStack;
            data.internalErrorStack =
              stack === undefined ? header : header + stack;
            data.internalErrorDecorated = true;
          }
        }
      }
      throw cause;
    } finally {
      if (pushed && !popped) {
        activeFrames.pop();
        if (interrupt !== undefined && myDeadline !== undefined)
          interrupt.setDeadline(effectiveDeadlineMs());
      }
    }
  }
  function context(
    value: unknown,
    options: unknown,
    nameOption: string,
  ): VmObject {
    const sandbox =
      viewSymbolValue(value) === bare
        ? undefined
        : value === undefined
          ? createObject<ScriptPropertyKey, unknown>(realm.objectPrototype)
          : objectArg(value, "object");
    if (sandbox !== undefined && contexts.has(sandbox)) return sandbox;
    if (nameOption === "name" && options !== undefined)
      objectArg(options, "options");
    let contextPolicy = policyMissing;
    let microtaskMode: "afterEvaluate" | undefined = undefined;
    let codeGenerationStrings = true;
    if (options !== undefined && typeof options !== "string") {
      textOption(options, nameOption, "");
      textOption(
        options,
        nameOption === "name" ? "origin" : "contextOrigin",
        "",
      );
      codeGenerationStrings = parseCodeGenerationOption(
        options,
        nameOption === "name" ? "codeGeneration" : "contextCodeGeneration",
      );
      microtaskMode = parseMicrotaskModeOption(options);
      contextPolicy = parseImportModuleDynamically(options);
    }
    const core = createProgramRealmCore(
      realm,
      false,
      microtaskMode === "afterEvaluate",
    );
    for (const group of ecmascriptConstructorGroups)
      if (group !== undefined) installProgramConstructorGroup(core, group);
    const inner = core.realm;
    const backing = core.object;
    installMathIntrinsics(backing, inner, core.hooks, random);
    installReflectIntrinsics(backing, inner, core.hooks);
    installIntlIntrinsics(backing, inner, core.hooks);
    builtinProperty(
      backing,
      "console",
      createVmConsoleObject(inner, core.hooks, backing, true),
      true,
      true,
      core.hooks,
    );
    // WebAssembly is not supported in any Tint realm (realm-wide limit, not vm-specific).
    const createGlobal = (
      object: VmObject,
    ): GlobalEnvironment<ScriptPropertyKey, unknown> =>
      createGlobalEnvironment<ScriptPropertyKey, unknown>(
        object,
        object,
        object,
        (name) => name,
        core.hooks,
      );
    const object =
      sandbox === undefined
        ? backing
        : contextGlobal(
            { realm: inner, global: createGlobal(backing) },
            sandbox,
          );
    installGlobalProperties(backing, object, core.hooks);
    const child: ScriptEvaluationContext = {
      realm: inner,
      global: createGlobal(object),
    };
    installEvalIntrinsic(backing, inner, core.hooks);
    if (!codeGenerationStrings) inner.codeGenerationStrings = false;
    installRealmScriptCompilers(child, host);
    if (microtaskMode === "afterEvaluate") afterEvaluateContexts.add(child);
    inner.moduleLoader = (
      referrer: ModuleReferrer,
      request: ModuleRequest,
      hostDefined: unknown,
      payload: ModuleLoadPayload,
    ): void => {
      const policy = vmPolicyOf(referrer) ?? contextPolicy;
      dispatchVmImport(policy, referrer, request, hostDefined, payload);
    };
    const publicContext = sandbox ?? object;
    contexts.set(publicContext, child);
    return publicContext;
  }
  function targetContext(
    value: unknown,
    name: string,
  ): ScriptEvaluationContext {
    return (
      contexts.get(objectArg(value, name)) ?? invalid(name, "a vm.Context")
    );
  }
  function scriptOf(receiver: unknown): ScriptSource {
    const object = viewObjectValue(receiver, global.object);
    const source = object === undefined ? undefined : scripts.get(object);
    if (source === undefined)
      throw error("type", "Invalid Script receiver", "ERR_INVALID_THIS");
    return source;
  }
  function callable(
    name: string,
    arity: number,
    body: ObjectCall<unknown>,
  ): VmObject {
    const fn = createCallableObject<ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      body,
      realm.executionContext,
    );
    ensureRareSlots<ScriptPropertyKey, unknown>(fn).internalInitialName = name;
    createDataProperty<ScriptPropertyKey, unknown>(fn, "name", name, hooks);
    createDataProperty<ScriptPropertyKey, unknown>(fn, "length", arity, hooks);
    return fn;
  }
  function bind(
    target: VmObject,
    name: string,
    arity: number,
    body: ObjectCall<unknown>,
  ): void {
    createDataProperty<ScriptPropertyKey, unknown>(
      target,
      name,
      callable(name, arity, body),
      hooks,
    );
  }
  const prototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  function constructScript(
    code: unknown,
    options: unknown,
    proto: VmObject,
  ): VmObject {
    const source = prepare(code, options);
    const object = createObject<ScriptPropertyKey, unknown>(proto);
    scripts.set(object, source);
    attachCachedDataProperties(
      object,
      source.cachedDataProvided,
      source.produceCachedData,
    );
    if (source.sourceMapURL !== undefined) {
      createDataProperty<ScriptPropertyKey, unknown>(
        object,
        "sourceMapURL",
        source.sourceMapURL,
        hooks,
      );
    }
    return object;
  }
  const Script = createConstructorObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (_receiver, _args): unknown => {
      throw error(
        "type",
        "Class constructor Script cannot be invoked without 'new'",
      );
    },
    (args, newTarget): unknown => {
      const constructor = viewObjectValue(newTarget, global.object);
      const inherited =
        constructor === undefined
          ? undefined
          : viewObjectValue(valueAt(constructor, "prototype"), global.object);
      return constructScript(args[0], args[1], inherited ?? prototype);
    },
    realm.executionContext,
  );
  const createScript = createConstructorObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (_receiver, args): unknown => constructScript(args[0], args[1], prototype),
    (args, _newTarget): unknown => constructScript(args[0], args[1], prototype),
    realm.executionContext,
  );
  ensureRareSlots<ScriptPropertyKey, unknown>(Script).internalInitialName =
    "Script";
  ensureRareSlots<ScriptPropertyKey, unknown>(
    createScript,
  ).internalInitialName = "createScript";
  createDataProperty<ScriptPropertyKey, unknown>(
    createScript,
    "name",
    "createScript",
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    createScript,
    "length",
    2,
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    Script,
    "prototype",
    prototype,
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    Script,
    "name",
    "Script",
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(Script, "length", 1, hooks);
  createDataProperty<ScriptPropertyKey, unknown>(
    prototype,
    "constructor",
    Script,
    hooks,
  );
  bind(prototype, "runInThisContext", 0, (receiver, args) =>
    execute(scriptOf(receiver), current, args[0]),
  );
  bind(prototype, "runInContext", 1, (receiver, args) =>
    execute(
      scriptOf(receiver),
      targetContext(args[0], "contextifiedObject"),
      args[1],
    ),
  );
  bind(prototype, "runInNewContext", 0, (receiver, args) =>
    execute(
      scriptOf(receiver),
      targetContext(context(args[0], args[1], "contextName"), "contextObject"),
      args[1],
    ),
  );
  bind(prototype, "createCachedData", 0, (receiver, _args) => {
    scriptOf(receiver);
    return emptyBuffer();
  });
  const exports = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const constants = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    constants,
    "DONT_CONTEXTIFY",
    bare,
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    constants,
    "USE_MAIN_CONTEXT_DEFAULT_LOADER",
    mainLoaderSymbol,
    hooks,
  );
  setIntegrityLevel<ScriptPropertyKey, unknown>(
    constants,
    true,
    hooks,
    (key): number => scriptPropertyKeyOrder(key),
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    exports,
    "constants",
    constants,
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    exports,
    "Script",
    Script,
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    exports,
    "createScript",
    createScript,
    hooks,
  );
  function memoryEstimateObject(): VmObject {
    const estimate = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      estimate,
      "jsMemoryEstimate",
      0,
      hooks,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      estimate,
      "jsMemoryRange",
      createArray2(0, 0, realm),
      hooks,
    );
    return estimate;
  }
  bind(exports, "measureMemory", 0, (_receiver, args) => {
    const options = args[0];
    let mode = "summary";
    if (options !== undefined) {
      const opts = objectArg(options, "options");
      const modeValue = valueAt(opts, "mode");
      if (modeValue !== undefined) {
        if (modeValue !== "summary" && modeValue !== "detailed")
          throw error(
            "type",
            "The property 'options.mode' must be one of: 'summary', 'detailed'",
            "ERR_INVALID_ARG_VALUE",
          );
        mode = modeValue;
      }
      const executionValue = valueAt(opts, "execution");
      if (
        executionValue !== undefined &&
        executionValue !== "default" &&
        executionValue !== "eager"
      )
        throw error(
          "type",
          "The property 'options.execution' must be one of: 'default', 'eager'",
          "ERR_INVALID_ARG_VALUE",
        );
    }
    const result = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      result,
      "total",
      memoryEstimateObject(),
      hooks,
    );
    if (mode === "detailed") {
      createDataProperty<ScriptPropertyKey, unknown>(
        result,
        "current",
        memoryEstimateObject(),
        hooks,
      );
      createDataProperty<ScriptPropertyKey, unknown>(
        result,
        "other",
        createArray0(realm),
        hooks,
      );
    }
    const promise = createPromiseObject(realm.promisePrototype);
    const record = promiseData(promise);
    if (record === undefined) throw "VM_MEASURE_MEMORY_PROMISE_INVARIANT";
    const protocol = createScriptPromiseHooks(
      realm,
      hooks,
      (tracked, operation): void =>
        realm.promiseRejectionTracker(tracked, operation),
    );
    createResolvingFunctions<unknown>(record, protocol).resolve(result);
    return promise;
  });
  bind(exports, "createContext", 0, (_receiver, args) =>
    context(args[0], args[1], "name"),
  );
  bind(exports, "isContext", 1, (_receiver, args) =>
    contexts.has(objectArg(args[0], "object")),
  );
  bind(exports, "runInThisContext", 1, (_receiver, args) =>
    execute(prepare(args[0], args[1]), current, args[1]),
  );
  bind(exports, "runInContext", 2, (_receiver, args) =>
    execute(
      prepare(args[0], args[2]),
      targetContext(args[1], "contextifiedObject"),
      args[2],
    ),
  );
  bind(exports, "runInNewContext", 1, (_receiver, args) =>
    execute(
      prepare(args[0], args[2]),
      targetContext(context(args[1], args[2], "contextName"), "contextObject"),
      args[2],
    ),
  );
  bind(exports, "compileFunction", 1, (_receiver, args) => {
    const code = args[0];
    if (typeof code !== "string") return invalid("code", "of type string");
    const options = args[2];
    if (options !== undefined) objectArg(options, "options");
    const source = sourceFor(code, options);
    const parameters: string[] = [];
    arrayEntries(args[1], "params", (entry, index): void => {
      if (typeof entry !== "string")
        invalid("params[" + String(index) + "]", "of type string");
      else parameters.push(entry);
    });
    const parsingContext = option(options, "parsingContext");
    const evalContext =
      parsingContext === undefined
        ? current
        : targetContext(parsingContext, "options.parsingContext");
    const extensions: VmObject[] = [];
    arrayEntries(
      option(options, "contextExtensions"),
      "options.contextExtensions",
      (entry, index): void => {
        extensions.push(
          objectArg(entry, "options.contextExtensions[" + String(index) + "]"),
        );
      },
    );
    const paramNewlines = countNewlines(parameters.join(","));
    const wrapperLineOffset = 2 + paramNewlines;
    const parsed = parseDynamicFunction("normal", parameters, code);
    if (!parsed.ok) {
      const rawLine = parsed.error.position.line;
      const bodyLines = countNewlines(code) + 1;
      const offset =
        rawLine <= 2
          ? 0
          : paramNewlines > 0 && rawLine - 2 > bodyLines
            ? wrapperLineOffset
            : 2;
      return syntax(
        source,
        parsed.error.message,
        Math.max(1, rawLine - offset),
        parsed.error.position.column,
      );
    }
    const expression = parsed.value.parseText.replace(
      "function anonymous",
      "function",
    );
    const evalPrepared = (wrapped: string): unknown => {
      const prepared = runner.prepare(wrapped);
      if (!prepared.ok)
        return syntax(
          source,
          prepared.message,
          Math.max(1, prepared.line - wrapperLineOffset),
          prepared.column,
        );
      const origin: ScriptOrigin = {
        filename: source.filename,
        lineOffset: source.lineOffset,
        columnOffset: source.columnOffset,
        wrapperLineOffset,
        locations: preparedLocations(prepared.value),
      };
      return runner.run(
        prepared.value,
        evalContext,
        source.importPolicy,
        origin,
      );
    };
    if (extensions.length === 0) {
      const fn = evalPrepared(expression);
      const fnObject = viewObjectValue(fn, global.object);
      if (fnObject !== undefined)
        attachCachedDataProperties(
          fnObject,
          source.cachedDataProvided,
          source.produceCachedData,
        );
      return fn;
    }
    let prefix = "(function($vmExtensions){",
      suffix = "})";
    for (let index = 0; index < extensions.length; index++) {
      prefix += "with($vmExtensions[" + String(index) + "]){";
      suffix = "}" + suffix;
    }
    const factory = evalPrepared(
      prefix + "return " + expression + ";" + suffix,
    );
    // Supply the extension objects as arguments rather than installing
    // temporary properties on a public realm or copying their values.
    const array = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    for (let index = 0; index < extensions.length; index++)
      createDataProperty<ScriptPropertyKey, unknown>(
        array,
        String(index),
        extensions[index],
        hooks,
      );
    const result = callObjectValue(factory, undefined, [array], global.object);
    if (result.error !== "none") throw result.value;
    const resultObject = viewObjectValue(result.value, global.object);
    if (resultObject !== undefined)
      attachCachedDataProperties(
        resultObject,
        source.cachedDataProvided,
        source.produceCachedData,
      );
    return result.value;
  });
  vmByRealm.set(realm, exports);
  return exports;

  function arrayEntries(
    value: unknown,
    name: string,
    append: (value: unknown, index: number) => void,
  ): void {
    if (value === undefined) return;
    const array = viewObjectValue(value, global.object);
    if (array === undefined || !isArrayValue(value, realm))
      return invalid(name, "an Array");
    const length = valueAt(array, "length");
    if (typeof length !== "number") throw "VM_ARRAY_LENGTH";
    for (let index = 0; index < length; index++)
      append(valueAt(array, String(index)), index);
  }
}
