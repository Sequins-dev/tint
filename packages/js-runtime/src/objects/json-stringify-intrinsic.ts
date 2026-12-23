import { stringifyJSON } from "./json-stringify.ts";
import { builtinProperty, builtinRegisterFunction } from "./intrinsics.ts";
import type { ErrorRealm } from "./errors.ts";
import type { ObjectHooks, OrdinaryObject } from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";

export function installJSONStringifyMethod(
  json: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  builtinProperty(
    json,
    "stringify",
    builtinRegisterFunction(
      realm.functionPrototype,
      realm,
      "stringify",
      3,
      (receiver, args): unknown =>
        stringifyJSON(args[0], args[1], args[2], realm, hooks),
      (_callee, _receiver, _newTarget, count, first, second): unknown =>
        stringifyJSON(
          count > 0 ? first : undefined,
          count > 1 ? second : undefined,
          undefined,
          realm,
          hooks,
        ),
      hooks,
    ),
    true,
    true,
    hooks,
  );
}
