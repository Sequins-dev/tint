import { installProgramArrayIntrinsics } from "./array-intrinsics.ts";
import { installFunctionIntrinsics } from "./function-intrinsics.ts";
import { installPrimitiveIntrinsics } from "./primitive-intrinsics.ts";
import { installSymbolIntrinsics } from "./symbol-intrinsics.ts";
import { installIteratorConstructor } from "./iterator-constructor.ts";
import { installMapIntrinsics } from "./map-intrinsics.ts";
import { installSetIntrinsics } from "./set-intrinsics.ts";
import { installWeakCollectionIntrinsics } from "./weak-collections.ts";
import { installWeakRefIntrinsics } from "./weak-ref.ts";
import { installFinalizationRegistryIntrinsics } from "./finalization-registry.ts";
import { installSharedArrayBufferIntrinsics } from "./shared-array-buffer.ts";
import { installAtomicsIntrinsics } from "./atomics.ts";
import { installProgramRegExpIntrinsics } from "./regexp-intrinsics.ts";
import { installProxyIntrinsics } from "./proxy.ts";
import {
  installPromiseIntrinsics,
  installProgramPromiseIntrinsics,
} from "./promise-intrinsics.ts";
import { installDataViewIntrinsics } from "./data-view.ts";
import { installDisposableStackIntrinsics } from "./disposable-stack.ts";
import { installAsyncDisposableStackIntrinsics } from "./async-disposable-stack.ts";
import { installProgramErrorIntrinsics } from "./errors.ts";
import { installProgramArrayBufferIntrinsics } from "./array-buffer.ts";
import { installProgramTypedArrayIntrinsics } from "./typed-array-intrinsics.ts";
import { installProgramObjectIntrinsics } from "./object-intrinsics.ts";
import { installGlobalProperties } from "./global-properties.ts";
import { installReflectIntrinsics } from "./reflect-intrinsics.ts";
import { installURIIntrinsics } from "./uri-intrinsics.ts";
import { installURLIntrinsics } from "./url-intrinsics.ts";
import { installWebEventIntrinsics } from "./web-events.ts";
import { installWebHeadersIntrinsics } from "./web-headers.ts";
import { installStructuredClone } from "./structured-clone.ts";
import { installTextEncodingIntrinsics } from "./text-encoding-intrinsics.ts";
import type { ProgramRealmCore } from "./program-realm-core.ts";

export {
  programRealmCore,
  createProgramRealmCore,
  type ProgramRealmCore,
} from "./program-realm-core.ts";
export {
  installProgramObjectIntrinsics,
  installProgramArrayIntrinsics,
  installProgramArrayBufferIntrinsics,
  installProgramTypedArrayIntrinsics,
  installProgramPromiseIntrinsics,
  installProgramErrorIntrinsics,
  installProgramRegExpIntrinsics,
};

/** Authoritative ECMAScript constructor groups installed by
 * `installProgramConstructorGroup` (excluding host/Web APIs). */
export const ecmascriptConstructorGroups: readonly string[] = [
  "installErrorIntrinsics",
  "installDisposableStackIntrinsics",
  "installAsyncDisposableStackIntrinsics",
  "installObjectIntrinsics",
  "installFunctionIntrinsics",
  "installPrimitiveIntrinsics",
  "installArrayIntrinsics",
  "installArrayBufferIntrinsics",
  "installSharedArrayBufferIntrinsics",
  "installAtomicsIntrinsics",
  "installTypedArrayIntrinsics",
  "installDataViewIntrinsics",
  "installSymbolIntrinsics",
  "installIteratorConstructor",
  "installMapIntrinsics",
  "installSetIntrinsics",
  "installWeakCollectionIntrinsics",
  "installWeakRefIntrinsics",
  "installFinalizationRegistryIntrinsics",
  "installRegExpIntrinsics",
  "installProxyIntrinsics",
  "installPromiseIntrinsics",
];

/** Typed lookups and the generated host share installation state, including
 * when an application replaces or deletes an already-installed global. */
export function installProgramConstructorGroup(
  core: ProgramRealmCore,
  group: string,
): void {
  if (group === "" || core.installed.has(group)) return;
  const object = core.object,
    realm = core.realm,
    hooks = core.hooks;
  switch (group) {
    case "installGlobalProperties":
      installGlobalProperties(object, object, hooks);
      break;
    case "installReflectIntrinsics":
      installProgramObjectIntrinsics(core);
      installReflectIntrinsics(object, realm, hooks);
      break;
    case "installURIIntrinsics":
      installProgramErrorIntrinsics(core);
      installURIIntrinsics(object, realm, hooks);
      break;
    case "installURLIntrinsics":
      installProgramObjectIntrinsics(core);
      installProgramErrorIntrinsics(core);
      installProgramArrayIntrinsics(core);
      installURLIntrinsics(object, realm, hooks);
      break;
    case "installWebEventIntrinsics":
      installProgramObjectIntrinsics(core);
      installProgramErrorIntrinsics(core);
      installProgramArrayIntrinsics(core);
      installWebEventIntrinsics(object, realm, hooks);
      break;
    case "installWebHeadersIntrinsics":
      installProgramObjectIntrinsics(core);
      installProgramErrorIntrinsics(core);
      installProgramArrayIntrinsics(core);
      installWebHeadersIntrinsics(object, realm, hooks);
      break;
    case "installStructuredClone":
      installProgramObjectIntrinsics(core);
      installProgramErrorIntrinsics(core);
      installProgramArrayIntrinsics(core);
      installProgramArrayBufferIntrinsics(core);
      installProgramTypedArrayIntrinsics(core);
      installProgramConstructorGroup(core, "installWebEventIntrinsics");
      installProgramConstructorGroup(core, "installMapIntrinsics");
      installProgramConstructorGroup(core, "installSetIntrinsics");
      installProgramRegExpIntrinsics(core);
      installStructuredClone(object, realm, hooks);
      break;
    case "installTextEncodingIntrinsics":
      installProgramTypedArrayIntrinsics(core);
      installTextEncodingIntrinsics(object, realm, hooks);
      break;
    case "installErrorIntrinsics":
      installProgramErrorIntrinsics(core);
      return;
    case "installObjectIntrinsics":
      installProgramObjectIntrinsics(core);
      break;
    case "installArrayBufferIntrinsics":
      installProgramArrayBufferIntrinsics(core);
      break;
    case "installSharedArrayBufferIntrinsics": {
      // SharedArrayBuffer requires an embedding-provided shared block service
      // (installed by the Worker host or fixture harness when opted in).
      const shared = realm.sharedBlockService;
      if (shared !== undefined)
        installSharedArrayBufferIntrinsics(object, realm, hooks, shared);
      break;
    }
    case "installAtomicsIntrinsics": {
      const capabilities = realm.agent.atomicsCapabilities;
      if (capabilities !== undefined)
        installAtomicsIntrinsics(object, realm, hooks, capabilities);
      break;
    }
    case "installTypedArrayIntrinsics":
      installProgramTypedArrayIntrinsics(core);
      break;
    case "installArrayIntrinsics":
      installProgramArrayIntrinsics(core);
      break;
    case "installFunctionIntrinsics":
      installFunctionIntrinsics(object, realm, hooks);
      break;
    case "installPrimitiveIntrinsics":
      installPrimitiveIntrinsics(object, realm, hooks);
      break;
    case "installSymbolIntrinsics":
      installSymbolIntrinsics(object, realm, hooks);
      break;
    case "installIteratorConstructor":
      installIteratorConstructor(object, realm, hooks);
      break;
    case "installMapIntrinsics":
      installMapIntrinsics(object, realm, hooks);
      break;
    case "installSetIntrinsics":
      installSetIntrinsics(object, realm, hooks);
      break;
    case "installWeakCollectionIntrinsics":
      installWeakCollectionIntrinsics(object, realm, hooks);
      break;
    case "installWeakRefIntrinsics":
      installWeakRefIntrinsics(object, realm, hooks);
      break;
    case "installFinalizationRegistryIntrinsics":
      installFinalizationRegistryIntrinsics(object, realm, hooks);
      break;
    case "installRegExpIntrinsics":
      installProgramRegExpIntrinsics(core);
      return;
    case "installProxyIntrinsics":
      installProxyIntrinsics(object, realm, hooks);
      break;
    case "installPromiseIntrinsics":
      installPromiseIntrinsics(
        object,
        realm,
        hooks,
        realm.promiseRejectionTracker,
      );
      break;
    case "installDataViewIntrinsics":
      installProgramArrayBufferIntrinsics(core);
      installDataViewIntrinsics(object, realm, hooks);
      break;
    case "installDisposableStackIntrinsics":
      installDisposableStackIntrinsics(object, realm, hooks);
      break;
    case "installAsyncDisposableStackIntrinsics":
      installAsyncDisposableStackIntrinsics(object, realm, hooks);
      break;
    default:
      throw "unknown program realm installer";
  }
  core.installed.add(group);
}

/** On-demand global property installation when typed code reads
 * `globalThis.<name>` before referencing `<name>` directly. Respects user
 * deletions because `core.installed` records completed groups. */
export function ensureProgramGlobal(
  core: ProgramRealmCore,
  name: string,
): void {
  let group = "";
  switch (name) {
    case "globalThis":
    case "Infinity":
    case "NaN":
    case "undefined":
      group = "installGlobalProperties";
      break;
    case "Reflect":
      group = "installReflectIntrinsics";
      break;
    case "isNaN":
    case "isFinite":
    case "encodeURI":
    case "decodeURI":
    case "encodeURIComponent":
    case "decodeURIComponent":
    case "escape":
    case "unescape":
      group = "installURIIntrinsics";
      break;
    case "URL":
    case "URLSearchParams":
      group = "installURLIntrinsics";
      break;
    case "Headers":
      group = "installWebHeadersIntrinsics";
      break;
    case "Event":
    case "CustomEvent":
    case "MessageEvent":
    case "EventTarget":
    case "DOMException":
    case "AbortController":
    case "AbortSignal":
    case "atob":
    case "btoa":
      group = "installWebEventIntrinsics";
      break;
    case "structuredClone":
      group = "installStructuredClone";
      break;
    case "TextEncoder":
    case "TextDecoder":
      group = "installTextEncodingIntrinsics";
      break;
    case "Object":
      group = "installObjectIntrinsics";
      break;
    case "Array":
      group = "installArrayIntrinsics";
      break;
    case "Function":
      group = "installFunctionIntrinsics";
      break;
    case "Boolean":
    case "Number":
    case "String":
      group = "installPrimitiveIntrinsics";
      break;
    case "Symbol":
      group = "installSymbolIntrinsics";
      break;
    case "Map":
      group = "installMapIntrinsics";
      break;
    case "Set":
      group = "installSetIntrinsics";
      break;
    case "WeakMap":
    case "WeakSet":
      group = "installWeakCollectionIntrinsics";
      break;
    case "WeakRef":
      group = "installWeakRefIntrinsics";
      break;
    case "FinalizationRegistry":
      group = "installFinalizationRegistryIntrinsics";
      break;
    case "RegExp":
      group = "installRegExpIntrinsics";
      break;
    case "Proxy":
      group = "installProxyIntrinsics";
      break;
    case "Promise":
      group = "installPromiseIntrinsics";
      break;
    case "ArrayBuffer":
      group = "installArrayBufferIntrinsics";
      break;
    case "DataView":
      group = "installDataViewIntrinsics";
      break;
    case "Error":
    case "TypeError":
    case "RangeError":
    case "ReferenceError":
    case "SyntaxError":
    case "URIError":
    case "EvalError":
    case "AggregateError":
      group = "installErrorIntrinsics";
      break;
    default:
      return;
  }
  installProgramConstructorGroup(core, group);
}
