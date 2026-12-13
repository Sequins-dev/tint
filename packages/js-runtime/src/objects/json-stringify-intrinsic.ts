import { stringifyJSON } from "./json-stringify.ts";
import { builtinFunction, builtinProperty } from "./intrinsics.ts";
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
    builtinFunction(
      realm.functionPrototype,
      "stringify",
      3,
      (receiver, args): unknown =>
        stringifyJSON(args[0], args[1], args[2], realm, hooks),
      hooks,
    ),
    true,
    true,
    hooks,
  );
}
