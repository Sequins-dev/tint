import {
  callObjectValueOrThrow,
  createCallableObject,
  createDataProperty,
  createObject,
  type ErrorRealm,
  type ObjectHooks,
  type OrdinaryObject,
  type ScriptPropertyKey,
} from "@tint/js-runtime/objects";
import type { ModuleRequest } from "@tint/js-runtime/modules";

type ScriptObject = OrdinaryObject<ScriptPropertyKey, unknown>;

// Typed realm bridge. The public module owns the hook chain and validation.
let builtinNames = "";
let dispatch: unknown = undefined;

export function initializeModuleHooks(names: string): void {
  builtinNames = names;
  dispatch = undefined;
}
export function moduleBuiltinNames(): string {
  return builtinNames;
}
export function setModuleHookDispatcher(value: unknown): void {
  dispatch = value;
}
export function hasModuleHookDispatcher(): boolean {
  return dispatch !== undefined;
}

export function runModuleHookDispatcher(
  request: ModuleRequest,
  parentURL: string | undefined,
  resolve: (
    specifier: string,
    parentURL: string | undefined,
  ) => string | undefined,
  isLoaded: (url: string) => boolean,
  global: ScriptObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): unknown {
  const attributes = createObject<ScriptPropertyKey, unknown>(undefined);
  for (const item of request.attributes) {
    if (item === undefined) throw "MODULE_ATTRIBUTE_INVARIANT";
    createDataProperty<ScriptPropertyKey, unknown>(
      attributes,
      item.key,
      item.value,
      hooks,
    );
  }
  const resolveCaptured = createCallableObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (_receiver, args): unknown => {
      const specifier = args[0];
      const parent = args[1];
      return typeof specifier === "string"
        ? resolve(specifier, typeof parent === "string" ? parent : undefined)
        : undefined;
    },
    realm.executionContext,
  );
  const loaded = createCallableObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (_receiver, args): unknown => {
      const url = args[0];
      return typeof url === "string" && isLoaded(url);
    },
    realm.executionContext,
  );
  return callObjectValueOrThrow(
    dispatch,
    undefined,
    [request.specifier, parentURL, attributes, resolveCaptured, loaded],
    global,
    realm,
  );
}
