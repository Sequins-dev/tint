import {
  parseJSONText,
  type JSONEntry,
  type JSONNode,
} from "@tint/foundation/text/json-syntax";
import type { CLibraryImage, CLibraryManifestEntry } from "@tint/abi/c";
import type { HostOperation, WeakOperation } from "@tint/ir/scalar";
import type { RecordOperation } from "@tint/ts-native/closure/lowering";
import type {
  NativeForeignBinding,
  NativeForeignMemoryBinding,
  NativeHostBinding,
  NativeRecordBinding,
  NativeWeakBinding,
  RuntimeSource,
} from "./native/index.ts";
import type { ManagedSurfaceRequest } from "./native/managed-aot.ts";
import type {
  ManagedSurfaceSelection,
  ManagedSurfaceTypeArgument,
} from "./native/managed-selections.ts";
import type { CliGeneralOptions } from "./cli-general.ts";
import {
  parseForeignMemoryOperation,
  parseHostOperation,
  parseRecordOperation,
  parseWeakOperation,
} from "./binding-operations.ts";
export {
  parseHostOperation,
  parseRecordOperation,
} from "./binding-operations.ts";

export interface CliSpecDependency {
  readonly specifier: string;
  readonly target: string;
}

export interface CliSpecModule {
  readonly id: string;
  readonly text?: string | undefined;
  readonly file?: string | undefined;
  readonly astFile?: string | undefined;
  readonly dependencies: readonly CliSpecDependency[];
}

export interface CliForeignDeclarationSpec {
  readonly id: string;
  readonly text: string;
  readonly manifest?: readonly CLibraryManifestEntry[] | undefined;
}

export interface CliMachOLayoutSpec {
  readonly compactVMLimit?: number | undefined;
  readonly signedChunkBytes?: number | undefined;
}

export interface CliServiceSlotSpec {
  readonly bind: { readonly module: string; readonly name: string };
  readonly contract?: string | undefined;
  readonly surface: string;
}

export interface CliBuildSpec {
  readonly preset: "program" | "compiler";
  readonly runtimeRoot?: string | undefined;
  readonly target?: string | undefined;
  readonly entry?: string | undefined;
  readonly threadedEntry?: string | undefined;
  readonly start?: string | null | undefined;
  readonly threadedStart?: string | undefined;
  readonly identifier?: string | undefined;
  readonly extraModules: readonly CliSpecModule[];
  readonly foreignDeclarations: readonly CliForeignDeclarationSpec[];
  readonly runtimes: readonly RuntimeSource[];
  readonly hostBindings: readonly NativeHostBinding[];
  readonly omittedHostOperations: readonly HostOperation[];
  readonly recordBindings: readonly NativeRecordBinding[];
  readonly weakBindings: readonly NativeWeakBinding[];
  readonly foreignBindings: readonly NativeForeignBinding[];
  readonly foreignMemoryBindings: readonly NativeForeignMemoryBinding[];
  readonly managedSurfaces: readonly ManagedSurfaceRequest[];
  readonly serviceSlots: readonly CliServiceSlotSpec[];
  readonly workerModules?: readonly string[] | undefined;
  readonly runtimeModule?: string | undefined;
  readonly runtimeEntry?:
    "initializeRuntime" | "initializeGenerationalRuntime" | undefined;
  readonly optimization?: "none" | "basic" | "compact" | undefined;
  readonly threaded?: boolean | undefined;
  readonly nodeWorkerLibrary?: boolean | undefined;
  readonly threadExitPipe?: boolean | undefined;
  readonly allowDebugger?: boolean | undefined;
  readonly allowJit?: boolean | undefined;
  readonly trustedExecutableCode?: boolean | undefined;
  readonly denseReferenceLists?: boolean | undefined;
  readonly requireTyped?: boolean | undefined;
  readonly forceFarReach?: boolean | undefined;
  readonly machOLayout?: CliMachOLayoutSpec | undefined;
  readonly debugSymbols?: boolean | undefined;
  readonly debugDirectory?: string | undefined;
  readonly symbols?: boolean | undefined;
  readonly stackTraces?: boolean | undefined;
  readonly signposts?: boolean | undefined;
  readonly jitDebugInterface?: boolean | undefined;
  readonly heapIntrospection?: boolean | undefined;
  readonly maxSpecializations?: number | undefined;
  readonly managedBytes?: number | undefined;
  readonly controlBytes?: number | undefined;
  readonly allocationCapacity?: number | undefined;
  readonly rootCapacity?: number | undefined;
  readonly stackBytes?: number | undefined;
  readonly general?: CliGeneralOptions | null | undefined;
  readonly metaOutput?: string | undefined;
}

export interface CliBatchItem {
  readonly output: string;
  readonly metaOutput?: string | undefined;
  readonly spec?: CliBuildSpec | undefined;
  readonly specFile?: string | undefined;
  readonly entry?: string | undefined;
  readonly managedBytes?: number | undefined;
  readonly allocationCapacity?: number | undefined;
  readonly rootCapacity?: number | undefined;
  readonly stackBytes?: number | undefined;
  readonly optimization?: "none" | "basic" | "compact" | undefined;
  readonly nodeEventLoop?: boolean | undefined;
  readonly nodeCrypto?: boolean | undefined;
  readonly nodeWorkers?: boolean | undefined;
  readonly allowJit?: boolean | undefined;
}

export interface CliBatchSpec {
  readonly runtimeRoot?: string | undefined;
  readonly target?: string | undefined;
  readonly builds: readonly CliBatchItem[];
}

export interface CliBuildMeta {
  readonly bytes: number;
  readonly generalFallback?: string | undefined;
  readonly generalModules?: readonly string[] | undefined;
}

export type CliSpecResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

function fail(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

function objectEntry(
  entries: readonly JSONEntry[],
  key: string,
): JSONNode | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry !== undefined && entry.key === key) return entry.value;
  }
  return undefined;
}

function asObject(
  node: JSONNode | undefined,
): readonly JSONEntry[] | undefined {
  if (node === undefined || node.kind !== "object") return undefined;
  return node.entries;
}

function asArray(node: JSONNode | undefined): readonly JSONNode[] | undefined {
  if (node === undefined || node.kind !== "array") return undefined;
  return node.elements;
}

function asString(node: JSONNode | undefined): string | undefined {
  if (node === undefined || node.kind !== "string") return undefined;
  return node.value;
}

function asBoolean(node: JSONNode | undefined): boolean | undefined {
  if (node === undefined || node.kind !== "boolean") return undefined;
  return node.value;
}

function asInteger(node: JSONNode | undefined): number | undefined {
  if (node === undefined || node.kind !== "number") return undefined;
  const parsed = Number(node.text);
  if (!Number.isSafeInteger(parsed)) return undefined;
  return parsed;
}

function parseStringArray(
  node: JSONNode | undefined,
  label: string,
): CliSpecResult<readonly string[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail(label + " must be an array");
  const result: string[] = [];
  for (const element of elements) {
    const value = asString(element);
    if (value === undefined) return fail(label + " entries must be strings");
    result.push(value);
  }
  return { ok: true, value: result };
}

function parseCLibraryImage(
  node: JSONNode | undefined,
  label: string,
): CliSpecResult<CLibraryImage | undefined> {
  if (node === undefined) return { ok: true, value: undefined };
  const entries = asObject(node);
  if (entries === undefined) return fail(label + " must be an object");
  const name = asString(objectEntry(entries, "name"));
  const optional = asBoolean(objectEntry(entries, "optional")) ?? false;
  const currentVersion = asInteger(objectEntry(entries, "currentVersion")) ?? 0;
  const compatibilityVersion =
    asInteger(objectEntry(entries, "compatibilityVersion")) ?? 0;
  if (name === undefined || name.length === 0)
    return fail(label + ".name must be a non-empty string");
  return {
    ok: true,
    value: { name, optional, currentVersion, compatibilityVersion },
  };
}

function parseExtraModules(
  node: JSONNode | undefined,
): CliSpecResult<readonly CliSpecModule[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail("extraModules must be an array");
  const result: CliSpecModule[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("extraModules entries must be objects");
    const id = asString(objectEntry(entries, "id"));
    const text = asString(objectEntry(entries, "text"));
    const file = asString(objectEntry(entries, "file"));
    const astFile = asString(objectEntry(entries, "astFile"));
    if (id === undefined || id.length === 0)
      return fail("extraModules[].id must be a non-empty string");
    const sourceKinds =
      (text === undefined ? 0 : 1) +
      (file === undefined ? 0 : 1) +
      (astFile === undefined ? 0 : 1);
    if (sourceKinds !== 1)
      return fail(
        "extraModules[" +
          id +
          "] must specify exactly one of text, file, or astFile",
      );
    const depsNode = objectEntry(entries, "dependencies");
    const dependencies: CliSpecDependency[] = [];
    if (depsNode !== undefined) {
      const depElements = asArray(depsNode);
      if (depElements === undefined)
        return fail("extraModules[" + id + "].dependencies must be an array");
      for (const dep of depElements) {
        const pair = asArray(dep);
        if (pair !== undefined && pair.length === 2) {
          const specifier = asString(pair[0]);
          const target = asString(pair[1]);
          if (specifier === undefined || target === undefined)
            return fail(
              "extraModules[" + id + "].dependencies pair must contain strings",
            );
          dependencies.push({ specifier, target });
          continue;
        }
        const depObj = asObject(dep);
        if (depObj !== undefined) {
          const specifier = asString(objectEntry(depObj, "specifier"));
          const target = asString(objectEntry(depObj, "target"));
          if (specifier === undefined || target === undefined)
            return fail(
              "extraModules[" +
                id +
                "].dependencies object must have specifier and target",
            );
          dependencies.push({ specifier, target });
          continue;
        }
        return fail(
          "extraModules[" +
            id +
            "].dependencies entries must be [specifier, target] pairs",
        );
      }
    }
    result.push({ id, text, file, astFile, dependencies });
  }
  return { ok: true, value: result };
}

function parseForeignDeclarations(
  node: JSONNode | undefined,
): CliSpecResult<readonly CliForeignDeclarationSpec[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined)
    return fail("foreignDeclarations must be an array");
  const result: CliForeignDeclarationSpec[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("foreignDeclarations entries must be objects");
    const id = asString(objectEntry(entries, "id"));
    const text = asString(objectEntry(entries, "text"));
    if (id === undefined || text === undefined)
      return fail("foreignDeclarations entries require id and text");
    const manifestNode = objectEntry(entries, "manifest");
    let manifest: CLibraryManifestEntry[] | undefined;
    if (manifestNode !== undefined) {
      const manifestItems = asArray(manifestNode);
      if (manifestItems === undefined)
        return fail(
          "foreignDeclarations[" + id + "].manifest must be an array",
        );
      manifest = [];
      for (const item of manifestItems) {
        const itemEntries = asObject(item);
        if (itemEntries === undefined)
          return fail("manifest entries must be objects");
        const mod = asString(objectEntry(itemEntries, "module"));
        if (mod === undefined)
          return fail("manifest entry requires module string");
        const darwin = parseCLibraryImage(
          objectEntry(itemEntries, "darwin"),
          "manifest.darwin",
        );
        if (!darwin.ok) return darwin;
        const linux = parseCLibraryImage(
          objectEntry(itemEntries, "linux"),
          "manifest.linux",
        );
        if (!linux.ok) return linux;
        manifest.push({
          module: mod,
          darwin: darwin.value,
          linux: linux.value,
        });
      }
    }
    result.push({ id, text, manifest });
  }
  return { ok: true, value: result };
}

function parseRuntimes(
  node: JSONNode | undefined,
): CliSpecResult<readonly RuntimeSource[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail("runtimes must be an array");
  const result: RuntimeSource[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined) return fail("runtimes entries must be objects");
    const mod = asString(objectEntry(entries, "module"));
    const namespace = asString(objectEntry(entries, "namespace"));
    if (mod === undefined || namespace === undefined)
      return fail("runtimes entries require module and namespace");
    const retainedNode = objectEntry(entries, "retainedExports");
    if (retainedNode === undefined) {
      result.push({ module: mod, namespace });
    } else {
      const retained = parseStringArray(
        retainedNode,
        "runtimes[].retainedExports",
      );
      if (!retained.ok) return retained;
      result.push({ module: mod, namespace, retainedExports: retained.value });
    }
  }
  return { ok: true, value: result };
}

function parseHostBindings(
  node: JSONNode | undefined,
): CliSpecResult<readonly NativeHostBinding[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail("hostBindings must be an array");
  const result: NativeHostBinding[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("hostBindings entries must be objects");
    const mod = asString(objectEntry(entries, "module"));
    const name = asString(objectEntry(entries, "name"));
    const opName = asString(objectEntry(entries, "operation"));
    if (mod === undefined || name === undefined || opName === undefined)
      return fail("hostBindings entries require module, name, and operation");
    const operation = parseHostOperation(opName);
    if (operation === undefined)
      return fail("unknown host operation: " + opName);
    result.push({ module: mod, name, operation });
  }
  return { ok: true, value: result };
}

function parseRecordBindings(
  node: JSONNode | undefined,
): CliSpecResult<readonly NativeRecordBinding[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail("recordBindings must be an array");
  const result: NativeRecordBinding[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("recordBindings entries must be objects");
    const mod = asString(objectEntry(entries, "module"));
    const name = asString(objectEntry(entries, "name"));
    const opName = asString(objectEntry(entries, "operation"));
    if (mod === undefined || name === undefined || opName === undefined)
      return fail("recordBindings entries require module, name, and operation");
    const operation = parseRecordOperation(opName);
    if (operation === undefined)
      return fail("unknown record operation: " + opName);
    const field = asString(objectEntry(entries, "field"));
    const count = asInteger(objectEntry(entries, "count"));
    const siteField = asString(objectEntry(entries, "siteField"));
    const entryCount = asInteger(objectEntry(entries, "entries"));
    let binding: NativeRecordBinding = { module: mod, name, operation };
    if (field !== undefined) binding = { ...binding, field };
    if (count !== undefined) binding = { ...binding, count };
    if (siteField !== undefined) binding = { ...binding, siteField };
    if (entryCount !== undefined) binding = { ...binding, entries: entryCount };
    result.push(binding);
  }
  return { ok: true, value: result };
}

function parseWeakBindings(
  node: JSONNode | undefined,
): CliSpecResult<readonly NativeWeakBinding[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail("weakBindings must be an array");
  const result: NativeWeakBinding[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("weakBindings entries must be objects");
    const mod = asString(objectEntry(entries, "module"));
    const name = asString(objectEntry(entries, "name"));
    const opName = asString(objectEntry(entries, "operation"));
    if (mod === undefined || name === undefined || opName === undefined)
      return fail("weakBindings entries require module, name, and operation");
    const operation = parseWeakOperation(opName);
    if (operation === undefined)
      return fail("unknown weak operation: " + opName);
    result.push({ module: mod, name, operation });
  }
  return { ok: true, value: result };
}

function parseForeignBindings(
  node: JSONNode | undefined,
): CliSpecResult<readonly NativeForeignBinding[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail("foreignBindings must be an array");
  const result: NativeForeignBinding[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("foreignBindings entries must be objects");
    const mod = asString(objectEntry(entries, "module"));
    const name = asString(objectEntry(entries, "name"));
    const library = asString(objectEntry(entries, "library"));
    const declaration = asString(objectEntry(entries, "declaration"));
    if (
      mod === undefined ||
      name === undefined ||
      library === undefined ||
      declaration === undefined
    )
      return fail(
        "foreignBindings entries require module, name, library, and declaration",
      );
    result.push({ module: mod, name, library, declaration });
  }
  return { ok: true, value: result };
}

function parseForeignMemoryBindings(
  node: JSONNode | undefined,
): CliSpecResult<readonly NativeForeignMemoryBinding[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined)
    return fail("foreignMemoryBindings must be an array");
  const result: NativeForeignMemoryBinding[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("foreignMemoryBindings entries must be objects");
    const mod = asString(objectEntry(entries, "module"));
    const name = asString(objectEntry(entries, "name"));
    const opName = asString(objectEntry(entries, "operation"));
    if (mod === undefined || name === undefined || opName === undefined)
      return fail(
        "foreignMemoryBindings entries require module, name, and operation",
      );
    const operation = parseForeignMemoryOperation(opName);
    if (operation === undefined)
      return fail("unknown foreign memory operation: " + opName);
    result.push({ module: mod, name, operation });
  }
  return { ok: true, value: result };
}

function parseSurfaceSelections(
  node: JSONNode | undefined,
  label: string,
): CliSpecResult<readonly ManagedSurfaceSelection[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail(label + " must be an array");
  const result: ManagedSurfaceSelection[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined) return fail(label + " entries must be objects");
    const mod = asString(objectEntry(entries, "module"));
    const name = asString(objectEntry(entries, "name"));
    if (mod === undefined || name === undefined)
      return fail(label + " entries require module and name");
    const argsNode = objectEntry(entries, "typeArguments");
    const typeArguments: ManagedSurfaceTypeArgument[] = [];
    if (argsNode !== undefined) {
      const argElements = asArray(argsNode);
      if (argElements === undefined)
        return fail(label + "[].typeArguments must be an array");
      for (const argNode of argElements) {
        const argEntries = asObject(argNode);
        if (argEntries === undefined)
          return fail(label + "[].typeArguments entries must be objects");
        const kind = asString(objectEntry(argEntries, "kind"));
        const argName = asString(objectEntry(argEntries, "name"));
        if (kind === "keyword") {
          let keyword:
            | "unknown"
            | "string"
            | "number"
            | "boolean"
            | "undefined"
            | undefined;
          if (argName === "unknown") keyword = "unknown";
          else if (argName === "string") keyword = "string";
          else if (argName === "number") keyword = "number";
          else if (argName === "boolean") keyword = "boolean";
          else if (argName === "undefined") keyword = "undefined";
          if (keyword === undefined)
            return fail(
              "invalid managed surface keyword type: " + (argName ?? ""),
            );
          typeArguments.push({ kind: "keyword", name: keyword });
        } else if (kind === "export" && argName !== undefined) {
          typeArguments.push({ kind: "export", name: argName });
        } else {
          return fail("invalid managed surface type argument");
        }
      }
    }
    result.push({ module: mod, name, typeArguments });
  }
  return { ok: true, value: result };
}

function parseManagedSurfaces(
  node: JSONNode | undefined,
): CliSpecResult<readonly ManagedSurfaceRequest[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail("managedSurfaces must be an array");
  const result: ManagedSurfaceRequest[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("managedSurfaces entries must be objects");
    const name = asString(objectEntry(entries, "name"));
    const frame = asString(objectEntry(entries, "frame"));
    const bindEntries = asObject(objectEntry(entries, "bind"));
    if (name === undefined || bindEntries === undefined)
      return fail("managedSurfaces entries require name and bind");
    const bindModule = asString(objectEntry(bindEntries, "module"));
    const bindName = asString(objectEntry(bindEntries, "name"));
    if (bindModule === undefined || bindName === undefined)
      return fail("managedSurfaces[].bind requires module and name");
    const values = parseSurfaceSelections(
      objectEntry(entries, "values"),
      "managedSurfaces[].values",
    );
    if (!values.ok) return values;
    const types = parseSurfaceSelections(
      objectEntry(entries, "types"),
      "managedSurfaces[].types",
    );
    if (!types.ok) return types;
    let surface: ManagedSurfaceRequest = {
      name,
      values: values.value,
      types: types.value,
      bind: { module: bindModule, name: bindName },
    };
    if (frame !== undefined) surface = { ...surface, frame };
    result.push(surface);
  }
  return { ok: true, value: result };
}

function parseServiceSlots(
  node: JSONNode | undefined,
): CliSpecResult<readonly CliServiceSlotSpec[]> {
  if (node === undefined) return { ok: true, value: [] };
  const elements = asArray(node);
  if (elements === undefined) return fail("serviceSlots must be an array");
  const result: CliServiceSlotSpec[] = [];
  for (const element of elements) {
    const entries = asObject(element);
    if (entries === undefined)
      return fail("serviceSlots entries must be objects");
    const bindEntries = asObject(objectEntry(entries, "bind"));
    const surface = asString(objectEntry(entries, "surface"));
    const contract = asString(objectEntry(entries, "contract"));
    if (bindEntries === undefined || surface === undefined)
      return fail("serviceSlots entries require bind and surface");
    const bindModule = asString(objectEntry(bindEntries, "module"));
    const bindName = asString(objectEntry(bindEntries, "name"));
    if (bindModule === undefined || bindName === undefined)
      return fail("serviceSlots[].bind requires module and name");
    let slot: CliServiceSlotSpec = {
      bind: { module: bindModule, name: bindName },
      surface,
    };
    if (contract !== undefined) slot = { ...slot, contract };
    result.push(slot);
  }
  return { ok: true, value: result };
}

function parseGeneralOptions(
  node: JSONNode | undefined,
): CliSpecResult<CliGeneralOptions | null | undefined> {
  if (node === undefined) return { ok: true, value: undefined };
  if (node.kind === "null") return { ok: true, value: null };
  const entries = asObject(node);
  if (entries === undefined) return fail("general must be an object or null");
  const functionFallback = asBoolean(objectEntry(entries, "functionFallback"));
  const nativeScriptCalls = asBoolean(
    objectEntry(entries, "nativeScriptCalls"),
  );
  const htmlDDAObjects = asBoolean(objectEntry(entries, "htmlDDAObjects"));
  const nodeEventLoop = asBoolean(objectEntry(entries, "nodeEventLoop"));
  const nodeCrypto = asBoolean(objectEntry(entries, "nodeCrypto"));
  const timeZonePath = asString(objectEntry(entries, "timeZonePath"));
  const vmNode = objectEntry(entries, "nodeVm");
  let nodeVm: { readonly service: string } | undefined;
  if (vmNode !== undefined) {
    const vmEntries = asObject(vmNode);
    if (vmEntries === undefined)
      return fail("general.nodeVm must be an object");
    const service = asString(objectEntry(vmEntries, "service"));
    if (service === undefined)
      return fail("general.nodeVm.service must be a string");
    nodeVm = { service };
  }
  const workersNode = objectEntry(entries, "nodeWorkers");
  let nodeWorkers:
    | {
        readonly managedBytes: number;
        readonly stackBytes: number;
        readonly nodeHosted: boolean;
      }
    | undefined;
  if (workersNode !== undefined) {
    const wEntries = asObject(workersNode);
    if (wEntries === undefined)
      return fail("general.nodeWorkers must be an object");
    const managedBytes = asInteger(objectEntry(wEntries, "managedBytes"));
    const stackBytes = asInteger(objectEntry(wEntries, "stackBytes"));
    const nodeHosted = asBoolean(objectEntry(wEntries, "nodeHosted")) ?? false;
    if (managedBytes === undefined || stackBytes === undefined)
      return fail(
        "general.nodeWorkers requires integer managedBytes and stackBytes",
      );
    nodeWorkers = { managedBytes, stackBytes, nodeHosted };
  }
  return {
    ok: true,
    value: {
      functionFallback,
      nativeScriptCalls,
      htmlDDAObjects,
      nodeEventLoop,
      nodeCrypto,
      nodeVm,
      nodeWorkers,
      timeZonePath,
    },
  };
}

function decodeBuildSpecNode(node: JSONNode): CliSpecResult<CliBuildSpec> {
  const entries = asObject(node);
  if (entries === undefined) return fail("build spec must be a JSON object");

  const presetRaw = asString(objectEntry(entries, "preset"));
  let preset: "program" | "compiler" = "program";
  if (presetRaw === "compiler") preset = "compiler";
  else if (presetRaw !== undefined && presetRaw !== "program")
    return fail("preset must be 'program' or 'compiler'");

  const runtimeRoot = asString(objectEntry(entries, "runtimeRoot"));
  const target = asString(objectEntry(entries, "target"));
  const entry = asString(objectEntry(entries, "entry"));
  const threadedEntry = asString(objectEntry(entries, "threadedEntry"));
  const startNode = objectEntry(entries, "start");
  let start: string | null | undefined;
  if (startNode !== undefined) {
    if (startNode.kind === "null") start = null;
    else {
      const value = asString(startNode);
      if (value === undefined) return fail("start must be a string or null");
      start = value;
    }
  }
  const threadedStart = asString(objectEntry(entries, "threadedStart"));
  const identifier = asString(objectEntry(entries, "identifier"));

  const extraModules = parseExtraModules(objectEntry(entries, "extraModules"));
  if (!extraModules.ok) return extraModules;
  const foreignDeclarations = parseForeignDeclarations(
    objectEntry(entries, "foreignDeclarations"),
  );
  if (!foreignDeclarations.ok) return foreignDeclarations;
  const runtimes = parseRuntimes(objectEntry(entries, "runtimes"));
  if (!runtimes.ok) return runtimes;
  const hostBindings = parseHostBindings(objectEntry(entries, "hostBindings"));
  if (!hostBindings.ok) return hostBindings;

  const omittedRaw = parseStringArray(
    objectEntry(entries, "omittedHostOperations"),
    "omittedHostOperations",
  );
  if (!omittedRaw.ok) return omittedRaw;
  const omittedHostOperations: HostOperation[] = [];
  for (const opName of omittedRaw.value) {
    if (opName === undefined) continue;
    const op = parseHostOperation(opName);
    if (op === undefined)
      return fail("unknown omittedHostOperation: " + opName);
    omittedHostOperations.push(op);
  }

  const recordBindings = parseRecordBindings(
    objectEntry(entries, "recordBindings"),
  );
  if (!recordBindings.ok) return recordBindings;
  const weakBindings = parseWeakBindings(objectEntry(entries, "weakBindings"));
  if (!weakBindings.ok) return weakBindings;
  const foreignBindings = parseForeignBindings(
    objectEntry(entries, "foreignBindings"),
  );
  if (!foreignBindings.ok) return foreignBindings;
  const foreignMemoryBindings = parseForeignMemoryBindings(
    objectEntry(entries, "foreignMemoryBindings"),
  );
  if (!foreignMemoryBindings.ok) return foreignMemoryBindings;
  const managedSurfaces = parseManagedSurfaces(
    objectEntry(entries, "managedSurfaces"),
  );
  if (!managedSurfaces.ok) return managedSurfaces;
  const serviceSlots = parseServiceSlots(objectEntry(entries, "serviceSlots"));
  if (!serviceSlots.ok) return serviceSlots;

  const workerModulesNode = objectEntry(entries, "workerModules");
  let workerModules: readonly string[] | undefined;
  if (workerModulesNode !== undefined) {
    const parsed = parseStringArray(workerModulesNode, "workerModules");
    if (!parsed.ok) return parsed;
    workerModules = parsed.value;
  }

  const runtimeModule = asString(objectEntry(entries, "runtimeModule"));
  const runtimeEntryRaw = asString(objectEntry(entries, "runtimeEntry"));
  let runtimeEntry:
    "initializeRuntime" | "initializeGenerationalRuntime" | undefined;
  if (runtimeEntryRaw === "initializeRuntime")
    runtimeEntry = "initializeRuntime";
  else if (runtimeEntryRaw === "initializeGenerationalRuntime")
    runtimeEntry = "initializeGenerationalRuntime";
  else if (runtimeEntryRaw !== undefined)
    return fail("invalid runtimeEntry: " + runtimeEntryRaw);

  const optimizationRaw = asString(objectEntry(entries, "optimization"));
  let optimization: "none" | "basic" | "compact" | undefined;
  if (optimizationRaw === "none") optimization = "none";
  else if (optimizationRaw === "basic") optimization = "basic";
  else if (optimizationRaw === "compact") optimization = "compact";
  else if (optimizationRaw !== undefined)
    return fail("invalid optimization: " + optimizationRaw);

  const machOLayoutNode = objectEntry(entries, "machOLayout");
  let machOLayout: CliMachOLayoutSpec | undefined;
  if (machOLayoutNode !== undefined) {
    const layoutEntries = asObject(machOLayoutNode);
    if (layoutEntries === undefined)
      return fail("machOLayout must be an object");
    const compactVMLimit = asInteger(
      objectEntry(layoutEntries, "compactVMLimit"),
    );
    const signedChunkBytes = asInteger(
      objectEntry(layoutEntries, "signedChunkBytes"),
    );
    machOLayout = {
      compactVMLimit,
      signedChunkBytes,
    };
  }

  const general = parseGeneralOptions(objectEntry(entries, "general"));
  if (!general.ok) return general;

  const threaded = asBoolean(objectEntry(entries, "threaded"));
  const nodeWorkerLibrary = asBoolean(
    objectEntry(entries, "nodeWorkerLibrary"),
  );
  const threadExitPipe = asBoolean(objectEntry(entries, "threadExitPipe"));
  const allowDebugger = asBoolean(objectEntry(entries, "allowDebugger"));
  const allowJit = asBoolean(objectEntry(entries, "allowJit"));
  const trustedExecutableCode = asBoolean(
    objectEntry(entries, "trustedExecutableCode"),
  );
  const denseReferenceLists = asBoolean(
    objectEntry(entries, "denseReferenceLists"),
  );
  const requireTyped = asBoolean(objectEntry(entries, "requireTyped"));
  const forceFarReach = asBoolean(objectEntry(entries, "forceFarReach"));
  const debugSymbols = asBoolean(objectEntry(entries, "debugSymbols"));
  const debugDirectory = asString(objectEntry(entries, "debugDirectory"));
  const symbols = asBoolean(objectEntry(entries, "symbols"));
  const stackTraces = asBoolean(objectEntry(entries, "stackTraces"));
  const signposts = asBoolean(objectEntry(entries, "signposts"));
  const jitDebugInterface = asBoolean(
    objectEntry(entries, "jitDebugInterface"),
  );
  const heapIntrospection = asBoolean(
    objectEntry(entries, "heapIntrospection"),
  );
  const maxSpecializations = asInteger(
    objectEntry(entries, "maxSpecializations"),
  );
  const managedBytes = asInteger(objectEntry(entries, "managedBytes"));
  const controlBytes = asInteger(objectEntry(entries, "controlBytes"));
  const allocationCapacity = asInteger(
    objectEntry(entries, "allocationCapacity"),
  );
  const rootCapacity = asInteger(objectEntry(entries, "rootCapacity"));
  const stackBytes = asInteger(objectEntry(entries, "stackBytes"));
  const metaOutput = asString(objectEntry(entries, "metaOutput"));

  return {
    ok: true,
    value: {
      preset,
      runtimeRoot,
      target,
      entry,
      threadedEntry,
      start,
      threadedStart,
      identifier,
      extraModules: extraModules.value,
      foreignDeclarations: foreignDeclarations.value,
      runtimes: runtimes.value,
      hostBindings: hostBindings.value,
      omittedHostOperations,
      recordBindings: recordBindings.value,
      weakBindings: weakBindings.value,
      foreignBindings: foreignBindings.value,
      foreignMemoryBindings: foreignMemoryBindings.value,
      managedSurfaces: managedSurfaces.value,
      serviceSlots: serviceSlots.value,
      workerModules,
      runtimeModule,
      runtimeEntry,
      optimization,
      threaded,
      nodeWorkerLibrary,
      threadExitPipe,
      allowDebugger,
      allowJit,
      trustedExecutableCode,
      denseReferenceLists,
      requireTyped,
      forceFarReach,
      machOLayout,
      debugSymbols,
      debugDirectory,
      symbols,
      stackTraces,
      signposts,
      jitDebugInterface,
      heapIntrospection,
      maxSpecializations,
      managedBytes,
      controlBytes,
      allocationCapacity,
      rootCapacity,
      stackBytes,
      general: general.value,
      metaOutput,
    },
  };
}

export function parseCliBuildSpec(text: string): CliSpecResult<CliBuildSpec> {
  const parsed = parseJSONText(text);
  if (parsed.node === undefined)
    return fail(
      "invalid JSON in build spec at offset " + String(parsed.offset),
    );
  return decodeBuildSpecNode(parsed.node);
}

export function parseCliBatchSpec(text: string): CliSpecResult<CliBatchSpec> {
  const parsed = parseJSONText(text);
  if (parsed.node === undefined)
    return fail(
      "invalid JSON in batch spec at offset " + String(parsed.offset),
    );
  const entries = asObject(parsed.node);
  if (entries === undefined) return fail("batch spec must be a JSON object");
  const runtimeRoot = asString(objectEntry(entries, "runtimeRoot"));
  const target = asString(objectEntry(entries, "target"));
  const buildsNode = objectEntry(entries, "builds");
  const buildElements = asArray(buildsNode);
  if (buildElements === undefined)
    return fail("batch spec requires a builds array");
  const builds: CliBatchItem[] = [];
  for (const element of buildElements) {
    const itemEntries = asObject(element);
    if (itemEntries === undefined)
      return fail("batch builds entries must be objects");
    const output = asString(objectEntry(itemEntries, "output"));
    if (output === undefined || output.length === 0)
      return fail("batch builds entries require output path");
    const metaOutput = asString(objectEntry(itemEntries, "metaOutput"));
    const specFile = asString(objectEntry(itemEntries, "specFile"));
    const specNode = objectEntry(itemEntries, "spec");
    const entry = asString(objectEntry(itemEntries, "entry"));
    const kindCount =
      (specFile !== undefined ? 1 : 0) +
      (specNode !== undefined ? 1 : 0) +
      (entry !== undefined ? 1 : 0);
    if (kindCount !== 1)
      return fail(
        "batch build for " +
          output +
          " must specify exactly one of spec, specFile, or entry",
      );
    let spec: CliBuildSpec | undefined;
    if (specNode !== undefined) {
      const decoded = decodeBuildSpecNode(specNode);
      if (!decoded.ok) return decoded;
      spec = decoded.value;
    }
    const optimizationRaw = asString(objectEntry(itemEntries, "optimization"));
    let optimization: "none" | "basic" | "compact" | undefined;
    if (optimizationRaw === "none") optimization = "none";
    else if (optimizationRaw === "basic") optimization = "basic";
    else if (optimizationRaw === "compact") optimization = "compact";
    else if (optimizationRaw !== undefined)
      return fail("invalid optimization in batch item: " + optimizationRaw);
    builds.push({
      output,
      metaOutput,
      spec,
      specFile,
      entry,
      managedBytes: asInteger(objectEntry(itemEntries, "managedBytes")),
      allocationCapacity: asInteger(
        objectEntry(itemEntries, "allocationCapacity"),
      ),
      rootCapacity: asInteger(objectEntry(itemEntries, "rootCapacity")),
      stackBytes: asInteger(objectEntry(itemEntries, "stackBytes")),
      optimization,
      nodeEventLoop: asBoolean(objectEntry(itemEntries, "nodeEventLoop")),
      nodeCrypto: asBoolean(objectEntry(itemEntries, "nodeCrypto")),
      nodeWorkers: asBoolean(objectEntry(itemEntries, "nodeWorkers")),
      allowJit: asBoolean(objectEntry(itemEntries, "allowJit")),
    });
  }
  return {
    ok: true,
    value: { runtimeRoot, target, builds },
  };
}

function quoteJSONString(value: string): string {
  let out = '"';
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 34) out += '\\"';
    else if (code === 92) out += "\\\\";
    else if (code === 8) out += "\\b";
    else if (code === 12) out += "\\f";
    else if (code === 10) out += "\\n";
    else if (code === 13) out += "\\r";
    else if (code === 9) out += "\\t";
    else if (code < 32) {
      const hex = code.toString(16);
      out += "\\u00" + (hex.length === 1 ? "0" + hex : hex);
    } else out += value.charAt(index);
  }
  return out + '"';
}

export function formatBuildMetaJSON(meta: CliBuildMeta): string {
  const parts: string[] = ['"bytes":' + String(meta.bytes)];
  if (meta.generalFallback !== undefined)
    parts.push('"generalFallback":' + quoteJSONString(meta.generalFallback));
  if (meta.generalModules !== undefined) {
    const quoted: string[] = [];
    for (const mod of meta.generalModules)
      if (mod !== undefined) quoted.push(quoteJSONString(mod));
    parts.push('"generalModules":[' + quoted.join(",") + "]");
  }
  return "{" + parts.join(",") + "}\n";
}

export function formatCliErrorJSON(
  stage: string,
  module: string | undefined,
  message: string,
): string {
  const parts: string[] = ['"stage":' + quoteJSONString(stage)];
  if (module !== undefined) parts.push('"module":' + quoteJSONString(module));
  parts.push('"message":' + quoteJSONString(message));
  return "{" + parts.join(",") + "}";
}
