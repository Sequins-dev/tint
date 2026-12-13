import { formatNumberForLocale } from "./intl-number-format.ts";
import { builtinFunction, builtinProperty } from "./intrinsics.ts";
import type { ErrorRealm } from "./errors.ts";
import type { ObjectHooks } from "./operations.ts";
import {
  extractNumberReceiver,
  installNumberFormattingBasic,
} from "./number-format.ts";

export function installNumberLocaleString(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  extract?: (receiver: unknown) => unknown,
): void {
  builtinProperty(
    realm.numberPrototype,
    "toLocaleString",
    builtinFunction(
      realm.functionPrototype,
      "toLocaleString",
      0,
      (receiver, args): unknown => {
        const value =
          extract === undefined
            ? extractNumberReceiver(receiver, realm)
            : extract(receiver);
        if (typeof value !== "number") throw "NUMBER_FORMAT_PAYLOAD_INVARIANT";
        return formatNumberForLocale(value, args[0], args[1], realm, hooks);
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
}

export function installNumberFormattingMethods(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  extract?: (receiver: unknown) => unknown,
): void {
  installNumberFormattingBasic(realm, hooks, extract);
  installNumberLocaleString(realm, hooks, extract);
}
