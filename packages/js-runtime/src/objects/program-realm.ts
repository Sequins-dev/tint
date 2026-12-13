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
  if (core.installed.has(group)) return;
  const object = core.object,
    realm = core.realm,
    hooks = core.hooks;
  switch (group) {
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
