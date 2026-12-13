export interface RuntimeSource {
  readonly module: string;
  /** Stable helper contract identity, independent of source package ownership. */
  readonly namespace: string;
  /** When supplied, retain only these concrete exports outside the application
   * instance. Other declarations and dependency state initialize normally.
   * Omitted retains the runtime and its transitive implementation dependencies. */
  readonly retainedExports?: readonly string[];
}

/** Contract IDs are opaque labels, never package paths or helper-key fragments. */
export function validRuntimeNamespace(namespace: string): boolean {
  if (typeof namespace !== "string" || namespace.length === 0) return false;
  for (let index = 0; index < namespace.length; index++) {
    const code = namespace.charCodeAt(index);
    if (!(
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 45 ||
      code === 46
    ))
      return false;
  }
  return true;
}

export const dynamicObjectRuntimeModule =
  "packages/native-runtime/src/values/dynamic-object.ts";
export const nativeValueViewsModule =
  "packages/native-runtime/src/intrinsics/value-views.ts";
export const nativeWeakModule =
  "packages/native-runtime/src/intrinsics/weak.ts";
/** The detachment of the program realm's projected native typed arrays, which
 * accompanies the dynamic-object runtime. */
export const nativeArrayDetachModule =
  "packages/native-runtime/src/intrinsics/native-array-detach.ts";

/** On-demand pure-TS stdlib runtimes: loaded only when a typed program calls
 * their intrinsics so the compiler self-build never pays for unused tables. */
export const optionalBuiltinRuntimes: readonly RuntimeSource[] = [
  { module: "packages/foundation/src/numeric/math.ts", namespace: "math" },
  {
    module: "packages/foundation/src/numeric/number-format.ts",
    namespace: "number-format",
  },
  {
    module: "packages/foundation/src/binary/data-view.ts",
    namespace: "data-view",
  },
  {
    module: "packages/foundation/src/text/string-builtins.ts",
    namespace: "string-builtins",
  },
  {
    module: "packages/foundation/src/unicode/casing/compact.ts",
    namespace: "unicode-casing",
  },
  {
    module: "packages/foundation/src/unicode/normalization/index.ts",
    namespace: "unicode-normalization",
  },
  {
    module: "packages/foundation/src/chrono/gregorian-calendar/index.ts",
    namespace: "date-utc",
  },
];

export function isOptionalBuiltinRuntimeModule(id: string): boolean {
  for (const runtime of optionalBuiltinRuntimes)
    if (runtime !== undefined && runtime.module === id) return true;
  return false;
}

/** This provider uses module instance state and is demanded by the AOT checker. */
export function dynamicObjectRuntimeSource(
  patterns: boolean = false,
  projections: readonly string[] = [],
  realmGlobals: boolean = true,
): RuntimeSource {
  const retainedExports = [
    "create",
    "createArray",
    "invoke",
    "finish",
    "enroll",
    "convertKey",
    "define",
    "setPrototype",
    "read",
    "project",
    "write",
    "update",
    "has",
    "remove",
    "spread",
    "enumerate",
    "advance",
    "objectConstructor",
    "invokeEnumeration",
    "speculativeBinary",
    "speculativeString",
    "speculativeUnary",
    "stringConstructor",
    "realmInstanceOf",
    "invokeArrayMethod",
    "projectNativeTypedArray",
    "projectNativeSharedArrayBuffer",
  ];
  if (realmGlobals) {
    retainedExports.push("realmGlobal");
  }
  if (patterns) {
    retainedExports.push(
      "bindingObject",
      "bindingIterator",
      "bindingNext",
      "bindingSkip",
    );
    retainedExports.push("bindingTail", "bindingClose", "bindingRest");
  }
  for (const projection of projections) {
    if (projection === undefined) throw "native projection invariant";
    retainedExports.push(projection);
  }
  return {
    module: dynamicObjectRuntimeModule,
    namespace: "dynamic-object",
    retainedExports,
  };
}
