import { createSourceTextView } from "@tint/source/text";
import { parseDynamicFunction, parseScript } from "@tint/typescript/syntax";
import {
  createGlobalEnvironment,
  type GlobalEnvironment,
} from "@tint/js-runtime/environments/global";
import {
  builtinFunction,
  builtinProperty,
  callObjectValue,
  createCallableObject,
  createConstructorObject,
  createDataProperty,
  createExoticObject,
  createObject,
  createProgramRealmCore,
  createRuntimeError,
  createSymbolValue,
  defineOwnProperty,
  deleteProperty,
  ecmascriptConstructorGroups,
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
  scriptPropertyKeyOrder,
  setProperty,
  stringValueOrThrow,
  viewObjectValue,
  wellKnownSymbol,
  type ErrorRealm,
  type ObjectCall,
  type ObjectHooks,
  type OrdinaryObject,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import { lowerScript } from "./lowering/index.ts";
import {
  createDirectEvaluator,
  createIndirectEvaluator,
  createScriptEvaluator,
  type ScriptEvaluationContext,
  type ScriptEvaluationHost,
  type ScriptEvaluator,
} from "./script-evaluation.ts";

type VmObject = OrdinaryObject<ScriptPropertyKey, unknown>;
interface ScriptSource {
  readonly code: string;
  readonly filename: string;
  readonly lineOffset: number;
  readonly columnOffset: number;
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
    backing.prototype,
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

export function createNodeVm(
  current: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
  random?: () => number,
): VmObject {
  const { realm, global } = current;
  const hooks = global.hooks;
  const contexts = new Map<VmObject, ScriptEvaluator>();
  const scripts = new Map<VmObject, ScriptSource>();
  const bare = createSymbolValue("vm_context_no_contextify");
  const runCurrent = createScriptEvaluator(current, host);

  function valueAt(object: VmObject, name: ScriptPropertyKey): unknown {
    return getProperty<ScriptPropertyKey, unknown>(object, name, object, hooks);
  }
  function error(kind: string, message: string, code?: string): VmObject {
    const result = createRuntimeError(realm, kind);
    createDataProperty<ScriptPropertyKey, unknown>(
      result,
      "message",
      message,
      hooks,
    );
    if (code !== undefined)
      createDataProperty<ScriptPropertyKey, unknown>(
        result,
        "code",
        code,
        hooks,
      );
    return result;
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
  function sourceFor(code: string, options: unknown): ScriptSource {
    return {
      code,
      filename:
        typeof options === "string"
          ? options
          : textOption(options, "filename", "evalmachine.<anonymous>"),
      lineOffset: offset(options, "lineOffset"),
      columnOffset: offset(options, "columnOffset"),
    };
  }
  function syntax(
    source: ScriptSource,
    message: string,
    line: number,
    column: number,
  ): never {
    const failure = error("syntax", message);
    createDataProperty<ScriptPropertyKey, unknown>(
      failure,
      "stack",
      source.filename +
        ":" +
        String(source.lineOffset + line) +
        ":" +
        String(column + (line === 1 ? source.columnOffset : 0)) +
        "\n\nSyntaxError: " +
        message,
      hooks,
    );
    throw failure;
  }
  function prepare(code: unknown, options: unknown): ScriptSource {
    const source = sourceFor(stringValueOrThrow(code, hooks, realm), options);
    const parsed = parseScript(createSourceTextView(source.code));
    if (!parsed.ok)
      return syntax(
        source,
        parsed.error.message,
        parsed.error.position.line,
        parsed.error.position.column,
      );
    const lowered = lowerScript(parsed.value, source.code, {
      runtimeCompiled: true,
    });
    if (!lowered.ok && lowered.error.code === "EARLY_ERROR") {
      const location = createSourceTextView(source.code).positionAt(
        lowered.error.start,
      );
      return syntax(
        source,
        lowered.error.message,
        location.ok ? location.value.line : 1,
        location.ok ? location.value.column : 1,
      );
    }
    return source;
  }
  function execute(
    source: ScriptSource,
    evaluate: ScriptEvaluator,
    options: unknown,
  ): unknown {
    const display = option(options, "displayErrors");
    if (display !== undefined && typeof display !== "boolean")
      return invalid("options.displayErrors", "of type boolean");
    try {
      return evaluate(source.code);
    } catch (cause) {
      if (display !== false) {
        const object = viewObjectValue(cause, global.object);
        if (object !== undefined) {
          const data = object.internalRareSlots?.internalExoticSlots;
          if (data !== undefined && data.internalErrorData) {
            // Preserve the thrown object and the engine's existing stack.
            const location =
              source.filename + ":" + String(1 + source.lineOffset);
            const stack = data.internalErrorStack;
            data.internalErrorStack =
              stack === undefined ? location : location + "\n" + stack;
          }
        }
      }
      throw cause;
    }
  }
  function context(
    value: unknown,
    options: unknown,
    nameOption: string,
  ): VmObject {
    const sandbox =
      value === bare
        ? undefined
        : value === undefined
          ? createObject<ScriptPropertyKey, unknown>(realm.objectPrototype)
          : objectArg(value, "object");
    if (sandbox !== undefined && contexts.has(sandbox)) return sandbox;
    if (nameOption === "name" && options !== undefined)
      objectArg(options, "options");
    if (options !== undefined && typeof options !== "string") {
      textOption(options, nameOption, "");
      textOption(
        options,
        nameOption === "name" ? "origin" : "contextOrigin",
        "",
      );
    }
    const core = createProgramRealmCore(realm);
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
    installEvalCompiler(inner, createIndirectEvaluator(child, host));
    installDirectEvalCompiler(inner, createDirectEvaluator(child, host));
    const publicContext = sandbox ?? object;
    contexts.set(publicContext, createScriptEvaluator(child, host));
    return publicContext;
  }
  function evaluator(value: unknown, name: string): ScriptEvaluator {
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
  const Script = createConstructorObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    undefined,
    (args, newTarget): unknown => {
      const source = prepare(args[0], args[1]);
      const constructor = viewObjectValue(newTarget, global.object);
      const inherited =
        constructor === undefined
          ? undefined
          : viewObjectValue(valueAt(constructor, "prototype"), global.object);
      const object = createObject<ScriptPropertyKey, unknown>(
        inherited ?? prototype,
      );
      scripts.set(object, source);
      return object;
    },
    realm.executionContext,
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
    execute(scriptOf(receiver), runCurrent, args[0]),
  );
  bind(prototype, "runInContext", 1, (receiver, args) =>
    execute(
      scriptOf(receiver),
      evaluator(args[0], "contextifiedObject"),
      args[1],
    ),
  );
  bind(prototype, "runInNewContext", 0, (receiver, args) =>
    execute(
      scriptOf(receiver),
      evaluator(context(args[0], args[1], "contextName"), "contextObject"),
      args[1],
    ),
  );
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
  bind(exports, "createContext", 0, (_receiver, args) =>
    context(args[0], args[1], "name"),
  );
  bind(exports, "isContext", 1, (_receiver, args) =>
    contexts.has(objectArg(args[0], "object")),
  );
  bind(exports, "runInThisContext", 1, (_receiver, args) =>
    execute(prepare(args[0], args[1]), runCurrent, args[1]),
  );
  bind(exports, "runInContext", 2, (_receiver, args) =>
    execute(
      prepare(args[0], args[2]),
      evaluator(args[1], "contextifiedObject"),
      args[2],
    ),
  );
  bind(exports, "runInNewContext", 1, (_receiver, args) =>
    execute(
      prepare(args[0], args[2]),
      evaluator(context(args[1], args[2], "contextName"), "contextObject"),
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
    const evaluate =
      parsingContext === undefined
        ? runCurrent
        : evaluator(parsingContext, "options.parsingContext");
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
    const parsed = parseDynamicFunction("normal", parameters, code);
    if (!parsed.ok) return syntax(source, parsed.error.message, 1, 1);
    const expression = parsed.value.parseText.replace(
      "function anonymous",
      "function",
    );
    if (extensions.length === 0) return evaluate(expression);
    let prefix = "(function($vmExtensions){",
      suffix = "})";
    for (let index = 0; index < extensions.length; index++) {
      prefix += "with($vmExtensions[" + String(index) + "]){";
      suffix = "}" + suffix;
    }
    const factory = evaluate(prefix + "return " + expression + ";" + suffix);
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
    return result.value;
  });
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
