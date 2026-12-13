import type { ErrorRealm } from "./errors.ts";
import type { ObjectHooks, OrdinaryObject } from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import {
  installJSONCore,
  installJSONParseMethod,
} from "./json-parse-intrinsic.ts";
import { installJSONStringifyMethod } from "./json-stringify-intrinsic.ts";

export function installJSONIntrinsics(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const json = installJSONCore(global, realm, hooks);
  installJSONStringifyMethod(json, realm, hooks);
  installJSONParseMethod(json, realm, hooks);
}
