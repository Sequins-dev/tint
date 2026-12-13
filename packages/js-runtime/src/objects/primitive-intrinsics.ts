import { installDateIntrinsics } from "./date-intrinsics.ts";
import { installNumberFormattingMethods } from "./number-locale-format.ts";
import { installStringLocaleCompare } from "./intl-collator.ts";
import { installStringCasingMethods } from "./string-locale-casing.ts";
import { installStringHTMLMethods } from "./string-html.ts";
import { installStringNormalizeMethod } from "./string-normalize.ts";
import { installJSONIntrinsics } from "./json-intrinsics.ts";
import { installURIIntrinsics } from "./uri-intrinsics.ts";
import { installStringRegExpMethods } from "./string-regexp.ts";
import { installBigIntIntrinsics } from "./bigint-intrinsics.ts";
import { installCorePrimitiveIntrinsics } from "./primitive-core.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import type { OrdinaryObject, ObjectHooks } from "./operations.ts";
import type { ErrorRealm } from "./errors.ts";

export function installPrimitiveIntrinsics(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  installDateIntrinsics(global, realm, hooks);
  installBigIntIntrinsics(global, realm, hooks);
  installURIIntrinsics(global, realm, hooks);
  installJSONIntrinsics(global, realm, hooks);
  installCorePrimitiveIntrinsics(global, realm, hooks);
  installNumberFormattingMethods(realm, hooks);
  installStringRegExpMethods(realm, hooks);
  installStringHTMLMethods(realm, hooks);
  installStringCasingMethods(realm, hooks);
  installStringLocaleCompare(realm, hooks);
  installStringNormalizeMethod(realm, hooks);
}
