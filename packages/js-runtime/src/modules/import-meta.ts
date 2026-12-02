import type { ErrorRealm } from "../objects/errors.ts";
import { viewModuleRecord } from "./referrer.ts";
import {
  createDataProperty,
  createObject,
  type OrdinaryObject,
} from "../objects/operations.ts";
import type { ScriptPropertyKey } from "../objects/symbols.ts";
import type { ModuleRecord } from "./records.ts";

/** Default host policy supplies no properties; a program host can set
 * `realm.importMetaUrl` to populate `import.meta.url` from module identity. */
export function getImportMeta(
  module: ModuleRecord,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const cached = module.importMeta;
  if (cached !== undefined) return cached;
  const meta = createObject<ScriptPropertyKey, unknown>(undefined);
  const resolveUrl = module.realm.importMetaUrl;
  if (resolveUrl !== undefined) {
    const url = resolveUrl(module.hostDefined);
    if (url !== undefined) {
      createDataProperty<ScriptPropertyKey, unknown>(
        meta,
        "url",
        url,
        module.realm.objectHooks,
      );
    }
  }
  module.importMeta = meta;
  return meta;
}

/** ImportMeta is only emitted in module code, including its nested functions. */
export function getActiveImportMeta(
  realm: ErrorRealm,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const active = realm.agent.activeContext;
  if (active === undefined) throw "IMPORT_META_REFERRER_INVARIANT";
  const module = viewModuleRecord(active.scriptOrModule);
  if (module === undefined) throw "IMPORT_META_REFERRER_INVARIANT";
  return getImportMeta(module);
}
