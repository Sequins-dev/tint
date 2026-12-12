import { bindJavaScriptModule } from "@tint/typescript/binding";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  createSyntaxReader,
  createSyntaxWriter,
  finishSyntaxWriter,
  literalPropertyName,
  readBool,
  readByte,
  readModuleFrom,
  readOptBool,
  readOptStr,
  readOptUint,
  readStr,
  readUint,
  visitModule,
  writeBool,
  writeByte,
  writeModuleTo,
  writeOptBool,
  writeOptStr,
  writeOptUint,
  writeStr,
  writeUint,
  type Expression,
  type SyntaxBinaryReader,
  type SyntaxBinaryWriter,
} from "@tint/typescript/syntax";
import {
  parseFallbackCapability,
  parseForeignMemoryOperation,
  parseHostOperation,
  parseRecordOperation,
  parseWeakOperation,
} from "./binding-operations.ts";
import type { CliGeneralOptions } from "./cli-general.ts";
import type {
  BoundaryExport,
  BoundaryField,
  BoundaryRecord,
  BoundaryRecordUse,
  DynamicBoundaryType,
  FallbackTrigger,
  GeneralFallbackClass,
  GeneralFallbackFunction,
  GeneralProgram,
  GeneralProgramRequest,
  GeneralProgramValue,
  ModuleConstructorBinding,
  NativeForeignMemoryBinding,
  NativeHostBinding,
  NativeRecordBinding,
  NativeWeakBinding,
  RuntimeSource,
  TypedBoundaryModule,
  WorkerEvaluation,
} from "./native/boundary.ts";

export interface GeneralPreludeEntry {
  readonly kind: "performance" | "network" | "streams" | "console";
  readonly module: string;
}

export interface GeneralDescribeResponse {
  readonly runtimeModules: readonly string[];
  readonly recordBindings: readonly NativeRecordBinding[];
  readonly runtimes: readonly RuntimeSource[];
  readonly syntheticModules: readonly string[];
  readonly globalPreludes: readonly GeneralPreludeEntry[];
  readonly hasPrepareTypedWorkers: boolean;
}

export type GeneralRpcRequest =
  | {
      readonly kind: "describe";
      readonly targetOS: "darwin" | "linux";
      readonly targetArch: "aarch64" | "x86_64";
      readonly options: CliGeneralOptions;
    }
  | {
      readonly kind: "lower";
      readonly targetOS: "darwin" | "linux";
      readonly targetArch: "aarch64" | "x86_64";
      readonly options: CliGeneralOptions;
      readonly request: GeneralProgramRequest;
    }
  | {
      readonly kind: "prepare-typed-workers";
      readonly targetOS: "darwin" | "linux";
      readonly targetArch: "aarch64" | "x86_64";
      readonly options: CliGeneralOptions;
      readonly request: GeneralProgramRequest;
      readonly typedGuests: boolean;
    };

export type GeneralRpcResponse =
  | { readonly kind: "describe"; readonly value: GeneralDescribeResponse }
  | { readonly kind: "program"; readonly result: GeneralProgram }
  | { readonly kind: "error"; readonly message: string };

const consoleGlobals: readonly string[] = ["console"];

const performanceGlobals: readonly string[] = [
  "performance",
  "Performance",
  "PerformanceEntry",
  "PerformanceMark",
  "PerformanceMeasure",
  "PerformanceObserver",
  "PerformanceObserverEntryList",
  "PerformanceResourceTiming",
];

const streamGlobals: readonly string[] = [
  "ReadableStream",
  "ReadableStreamDefaultReader",
  "ReadableStreamDefaultController",
  "ReadableByteStreamController",
  "ReadableStreamBYOBReader",
  "ReadableStreamBYOBRequest",
  "WritableStream",
  "WritableStreamDefaultWriter",
  "WritableStreamDefaultController",
  "TransformStream",
  "TransformStreamDefaultController",
  "ByteLengthQueuingStrategy",
  "CountQueuingStrategy",
  "TextEncoderStream",
  "TextDecoderStream",
  "CompressionStream",
  "DecompressionStream",
];

const networkGlobals: readonly string[] = [
  "fetch",
  "Headers",
  "Request",
  "Response",
  "WebSocket",
  "EventSource",
  "Blob",
  "File",
  "FormData",
  "CloseEvent",
];

function usesPreludeGlobals(
  source: SourceModule,
  names: readonly string[],
): boolean {
  const bound = bindJavaScriptModule(source.module);
  if (!bound.ok) return true;
  return bound.value.references.some((reference) => {
    if (reference === undefined) return false;
    const name = reference.global;
    return (
      name !== undefined &&
      (names.includes(name) ||
        name === "globalThis" ||
        name === "eval" ||
        name === "Function")
    );
  });
}

function usesScopedGlobals(
  source: SourceModule,
  names: readonly string[],
): boolean {
  const bound = bindJavaScriptModule(source.module);
  if (!bound.ok) return true;
  const realmReads = new Set<number>();
  for (const reference of bound.value.references) {
    if (reference === undefined) continue;
    const name = reference.global;
    if (name === undefined) continue;
    if (names.includes(name) || name === "eval" || name === "Function")
      return true;
    if (name === "globalThis") realmReads.add(reference.node.start);
  }
  if (realmReads.size === 0) return false;

  let needed = false;
  function property(
    object: Expression,
    key: string | undefined,
    lookup: boolean = true,
  ): void {
    while (object.kind === "group") object = object.expression;
    if (key === undefined || !realmReads.has(object.start)) return;
    if (lookup && key === "globalThis") return;
    realmReads.delete(object.start);
    if (
      names.includes(key) ||
      (lookup && (key === "eval" || key === "Function"))
    )
      needed = true;
  }
  visitModule(source.module, {
    expression: (original) => {
      if (original.kind === "member")
        property(original.object, original.property);
      else if (original.kind === "index")
        property(original.object, literalPropertyName(original.index));
      else if (original.kind === "binary" && original.operator === "in")
        property(original.right, literalPropertyName(original.left), false);
    },
  });
  return (
    needed ||
    (realmReads.size !== 0 &&
      !source.id.startsWith("packages/native-runtime/src/"))
  );
}

export function preludeNeededByKind(
  kind: "performance" | "network" | "streams" | "console",
  source: SourceModule,
): boolean {
  if (kind === "performance")
    return usesPreludeGlobals(source, performanceGlobals);
  if (kind === "streams") return usesScopedGlobals(source, streamGlobals);
  if (kind === "console") return usesScopedGlobals(source, consoleGlobals);
  return usesScopedGlobals(source, networkGlobals);
}

function writeStringList(w: SyntaxBinaryWriter, list: readonly string[]): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s === undefined) throw "general protocol string list invariant";
    writeStr(w, s);
  }
}

function readStringList(r: SyntaxBinaryReader): string[] {
  const count = readUint(r);
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(readStr(r));
  return out;
}

function writeOptStringList(
  w: SyntaxBinaryWriter,
  list: readonly string[] | undefined,
): void {
  if (list === undefined) {
    writeByte(w, 0);
    return;
  }
  writeByte(w, 1);
  writeStringList(w, list);
}

function readOptStringList(r: SyntaxBinaryReader): string[] | undefined {
  if (readByte(r) === 0) return undefined;
  return readStringList(r);
}

function writeCliGeneralOptions(
  w: SyntaxBinaryWriter,
  options: CliGeneralOptions,
): void {
  writeOptBool(w, options.functionFallback);
  writeOptBool(w, options.nativeScriptCalls);
  writeOptBool(w, options.htmlDDAObjects);
  writeOptBool(w, options.nodeEventLoop);
  writeOptBool(w, options.nodeCrypto);
  const vm = options.nodeVm;
  if (vm === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeStr(w, vm.service);
  }
  const workers = options.nodeWorkers;
  if (workers === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, workers.managedBytes);
    writeUint(w, workers.stackBytes);
    writeBool(w, workers.nodeHosted);
  }
  writeOptStr(w, options.timeZonePath);
}

function readCliGeneralOptions(r: SyntaxBinaryReader): CliGeneralOptions {
  const functionFallback = readOptBool(r);
  const nativeScriptCalls = readOptBool(r);
  const htmlDDAObjects = readOptBool(r);
  const nodeEventLoop = readOptBool(r);
  const nodeCrypto = readOptBool(r);
  const nodeVm = readByte(r) === 0 ? undefined : { service: readStr(r) };
  let nodeWorkers:
    | {
        readonly managedBytes: number;
        readonly stackBytes: number;
        readonly nodeHosted: boolean;
      }
    | undefined;
  if (readByte(r) !== 0) {
    const managedBytes = readUint(r);
    const stackBytes = readUint(r);
    const nodeHosted = readBool(r);
    nodeWorkers = { managedBytes, stackBytes, nodeHosted };
  }
  const timeZonePath = readOptStr(r);
  return {
    functionFallback,
    nativeScriptCalls,
    htmlDDAObjects,
    nodeEventLoop,
    nodeCrypto,
    nodeVm,
    nodeWorkers,
    timeZonePath,
  };
}

function writeSourceModule(w: SyntaxBinaryWriter, mod: SourceModule): void {
  writeStr(w, mod.id);
  writeModuleTo(w, mod.module);
  writeUint(w, mod.dependencies.size);
  for (const [specifier, target] of mod.dependencies) {
    writeStr(w, specifier);
    writeStr(w, target);
  }
}

function readSourceModule(r: SyntaxBinaryReader): SourceModule {
  const id = readStr(r);
  const module = readModuleFrom(r);
  const depCount = readUint(r);
  const dependencies = new Map<string, string>();
  for (let i = 0; i < depCount; i++) {
    const specifier = readStr(r);
    const target = readStr(r);
    dependencies.set(specifier, target);
  }
  return { id, module, dependencies };
}

function writeSourceModuleList(
  w: SyntaxBinaryWriter,
  mods: readonly SourceModule[],
): void {
  writeUint(w, mods.length);
  for (let i = 0; i < mods.length; i++) {
    const mod = mods[i];
    if (mod === undefined) throw "general protocol source module invariant";
    writeSourceModule(w, mod);
  }
}

function readSourceModuleList(r: SyntaxBinaryReader): SourceModule[] {
  const count = readUint(r);
  const out: SourceModule[] = [];
  for (let i = 0; i < count; i++) out.push(readSourceModule(r));
  return out;
}

function writeBoundaryRecordUse(
  w: SyntaxBinaryWriter,
  use: BoundaryRecordUse,
): void {
  writeStr(w, use.key);
  const dyn = use.dynamic;
  if (dyn === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeStr(w, dyn.name);
    writeStr(w, dyn.declarations);
  }
  const err = use.error;
  writeByte(
    w,
    err === undefined ? 0 : err === "Error" ? 1 : err === "TypeError" ? 2 : 3,
  );
  writeBool(w, use.optional);
}

function readBoundaryRecordUse(r: SyntaxBinaryReader): BoundaryRecordUse {
  const key = readStr(r);
  let dynamic: DynamicBoundaryType | undefined;
  if (readByte(r) !== 0) {
    const name = readStr(r);
    const declarations = readStr(r);
    dynamic = { name, declarations };
  }
  const errTag = readByte(r);
  const optional = readBool(r);
  let out: BoundaryRecordUse = { key, optional };
  if (dynamic !== undefined) out = { ...out, dynamic };
  if (errTag === 1) out = { ...out, error: "Error" };
  else if (errTag === 2) out = { ...out, error: "TypeError" };
  else if (errTag === 3) out = { ...out, error: "RangeError" };
  return out;
}

function writeBoundaryRecord(w: SyntaxBinaryWriter, rec: BoundaryRecord): void {
  writeStr(w, rec.key);
  writeStr(w, rec.module);
  writeStr(w, rec.name);
  writeUint(w, rec.fields.length);
  for (let i = 0; i < rec.fields.length; i++) {
    const f = rec.fields[i];
    if (f === undefined) throw "general protocol boundary field invariant";
    writeStr(w, f.name);
    writeBool(w, f.readonly);
    writeUint(w, f.classes);
    const fRecord = f.record;
    if (fRecord === undefined) writeByte(w, 0);
    else {
      writeByte(w, 1);
      writeBoundaryRecordUse(w, fRecord);
    }
  }
}

function readBoundaryRecord(r: SyntaxBinaryReader): BoundaryRecord {
  const key = readStr(r);
  const module = readStr(r);
  const name = readStr(r);
  const count = readUint(r);
  const fields: BoundaryField[] = [];
  for (let i = 0; i < count; i++) {
    const fName = readStr(r);
    const readonly = readBool(r);
    const classes = readUint(r);
    const record = readByte(r) === 0 ? undefined : readBoundaryRecordUse(r);
    fields.push(
      record === undefined
        ? { name: fName, readonly, classes }
        : { name: fName, readonly, classes, record },
    );
  }
  return { key, module, name, fields };
}

function writeTypedBoundaryModule(
  w: SyntaxBinaryWriter,
  mod: TypedBoundaryModule,
): void {
  writeStr(w, mod.id);
  writeUint(w, mod.exports.length);
  for (let i = 0; i < mod.exports.length; i++) {
    const exp = mod.exports[i];
    if (exp === undefined) throw "general protocol boundary export invariant";
    if (exp.kind === "constant") {
      writeByte(w, 1);
      writeStr(w, exp.name);
      writeStr(w, exp.local);
    } else {
      writeByte(w, 2);
      writeStr(w, exp.name);
      writeStr(w, exp.local);
      writeUint(w, exp.parameters.length);
      for (let j = 0; j < exp.parameters.length; j++) {
        writeUint(w, exp.parameters[j] ?? 0);
      }
      const recs = exp.records;
      if (recs === undefined) writeByte(w, 0);
      else {
        writeByte(w, 1);
        writeUint(w, recs.parameters.length);
        for (let j = 0; j < recs.parameters.length; j++) {
          const p = recs.parameters[j];
          if (p === undefined) writeByte(w, 0);
          else {
            writeByte(w, 1);
            writeBoundaryRecordUse(w, p);
          }
        }
        const recsResult = recs.result;
        if (recsResult === undefined) writeByte(w, 0);
        else {
          writeByte(w, 1);
          writeBoundaryRecordUse(w, recsResult);
        }
      }
    }
  }
}

function readTypedBoundaryModule(r: SyntaxBinaryReader): TypedBoundaryModule {
  const id = readStr(r);
  const count = readUint(r);
  const exports: BoundaryExport[] = [];
  for (let i = 0; i < count; i++) {
    const tag = readByte(r);
    const name = readStr(r);
    const local = readStr(r);
    if (tag === 1) {
      exports.push({ kind: "constant", name, local });
    } else {
      const paramCount = readUint(r);
      const parameters: number[] = [];
      for (let j = 0; j < paramCount; j++) parameters.push(readUint(r));
      if (readByte(r) === 0) {
        exports.push({ kind: "function", name, local, parameters });
      } else {
        const rpCount = readUint(r);
        const recParams: (BoundaryRecordUse | undefined)[] = [];
        for (let j = 0; j < rpCount; j++) {
          recParams.push(
            readByte(r) === 0 ? undefined : readBoundaryRecordUse(r),
          );
        }
        const recResult =
          readByte(r) === 0 ? undefined : readBoundaryRecordUse(r);
        exports.push({
          kind: "function",
          name,
          local,
          parameters,
          records: { parameters: recParams, result: recResult },
        });
      }
    }
  }
  return { id, exports };
}

function writeFallbackTrigger(
  w: SyntaxBinaryWriter,
  trigger: FallbackTrigger,
): void {
  writeByte(
    w,
    trigger.phase === "link"
      ? 1
      : trigger.phase === "check"
        ? 2
        : trigger.phase === "specialize"
          ? 3
          : trigger.phase === "runtime"
            ? 4
            : 5,
  );
  writeStr(w, trigger.code);
  writeStr(w, trigger.capability);
  writeStr(w, trigger.location.module);
  writeUint(w, trigger.location.start);
  writeUint(w, trigger.location.end);
  writeByte(
    w,
    trigger.owner.kind === "function"
      ? 1
      : trigger.owner.kind === "class"
        ? 2
        : 3,
  );
  writeStr(w, trigger.owner.module);
  writeUint(w, trigger.owner.start);
  writeUint(w, trigger.owner.end);
}

function readFallbackTrigger(r: SyntaxBinaryReader): FallbackTrigger {
  const phaseTag = readByte(r);
  const phase: FallbackTrigger["phase"] =
    phaseTag === 1
      ? "link"
      : phaseTag === 2
        ? "check"
        : phaseTag === 3
          ? "specialize"
          : phaseTag === 4
            ? "runtime"
            : "lower";
  const code = readStr(r);
  const capText = readStr(r);
  const capability = parseFallbackCapability(capText);
  if (capability === undefined)
    throw "general protocol unknown trigger capability: " + capText;
  const locModule = readStr(r);
  const locStart = readUint(r);
  const locEnd = readUint(r);
  const ownerKindTag = readByte(r);
  const ownerKind: "function" | "class" | "module" =
    ownerKindTag === 1 ? "function" : ownerKindTag === 2 ? "class" : "module";
  const ownerModule = readStr(r);
  const ownerStart = readUint(r);
  const ownerEnd = readUint(r);
  return {
    phase,
    code,
    capability,
    location: { module: locModule, start: locStart, end: locEnd },
    owner: {
      kind: ownerKind,
      module: ownerModule,
      start: ownerStart,
      end: ownerEnd,
    },
  };
}

function writeGeneralProgramRequest(
  w: SyntaxBinaryWriter,
  request: GeneralProgramRequest,
): void {
  writeSourceModuleList(w, request.modules);
  writeSourceModuleList(w, request.available);
  writeOptStringList(w, request.availableIds);
  writeStr(w, request.entry);
  writeOptStr(w, request.start);
  writeUint(w, request.boundaries.length);
  for (let i = 0; i < request.boundaries.length; i++) {
    const b = request.boundaries[i];
    if (b === undefined) throw "general protocol boundary module invariant";
    writeTypedBoundaryModule(w, b);
  }
  writeOptStringList(w, request.workerEntries);
  const records = request.records;
  if (records === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, records.length);
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (rec === undefined) throw "general protocol record invariant";
      writeBoundaryRecord(w, rec);
    }
  }
  const reqTrigger = request.trigger;
  if (reqTrigger === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeFallbackTrigger(w, reqTrigger);
  }
  writeOptBool(w, request.sourceValidated);
}

function readGeneralProgramRequest(
  r: SyntaxBinaryReader,
): GeneralProgramRequest {
  const modules = readSourceModuleList(r);
  const available = readSourceModuleList(r);
  const availableIds = readOptStringList(r);
  const entry = readStr(r);
  const start = readOptStr(r);
  const boundCount = readUint(r);
  const boundaries: TypedBoundaryModule[] = [];
  for (let i = 0; i < boundCount; i++)
    boundaries.push(readTypedBoundaryModule(r));
  const workerEntries = readOptStringList(r);
  let records: BoundaryRecord[] | undefined;
  if (readByte(r) !== 0) {
    const count = readUint(r);
    records = [];
    for (let i = 0; i < count; i++) records.push(readBoundaryRecord(r));
  }
  const trigger = readByte(r) === 0 ? undefined : readFallbackTrigger(r);
  const sourceValidated = readOptBool(r);
  let out: GeneralProgramRequest = {
    modules,
    available,
    entry,
    boundaries,
  };
  if (availableIds !== undefined) out = { ...out, availableIds };
  if (start !== undefined) out = { ...out, start };
  if (workerEntries !== undefined) out = { ...out, workerEntries };
  if (records !== undefined) out = { ...out, records };
  if (trigger !== undefined) out = { ...out, trigger };
  if (sourceValidated !== undefined) out = { ...out, sourceValidated };
  return out;
}

function writeRecordBindings(
  w: SyntaxBinaryWriter,
  list: readonly NativeRecordBinding[],
): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (b === undefined) throw "general protocol record binding invariant";
    writeStr(w, b.module);
    writeStr(w, b.name);
    writeStr(w, b.operation);
    writeOptStr(w, b.field);
    writeOptUint(w, b.count);
    writeOptStr(w, b.siteField);
    writeOptUint(w, b.entries);
  }
}

function readRecordBindings(r: SyntaxBinaryReader): NativeRecordBinding[] {
  const count = readUint(r);
  const out: NativeRecordBinding[] = [];
  for (let i = 0; i < count; i++) {
    const module = readStr(r);
    const name = readStr(r);
    const opText = readStr(r);
    const operation = parseRecordOperation(opText);
    if (operation === undefined)
      throw "general protocol invalid record operation: " + opText;
    const field = readOptStr(r);
    const countVal = readOptUint(r);
    const siteField = readOptStr(r);
    const entries = readOptUint(r);
    let item: NativeRecordBinding = { module, name, operation };
    if (field !== undefined) item = { ...item, field };
    if (countVal !== undefined) item = { ...item, count: countVal };
    if (siteField !== undefined) item = { ...item, siteField };
    if (entries !== undefined) item = { ...item, entries };
    out.push(item);
  }
  return out;
}

function writeHostBindings(
  w: SyntaxBinaryWriter,
  list: readonly NativeHostBinding[],
): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (b === undefined) throw "general protocol host binding invariant";
    writeStr(w, b.module);
    writeStr(w, b.name);
    writeStr(w, b.operation);
  }
}

function readHostBindings(r: SyntaxBinaryReader): NativeHostBinding[] {
  const count = readUint(r);
  const out: NativeHostBinding[] = [];
  for (let i = 0; i < count; i++) {
    const module = readStr(r);
    const name = readStr(r);
    const opText = readStr(r);
    const operation = parseHostOperation(opText);
    if (operation === undefined)
      throw "general protocol invalid host operation: " + opText;
    out.push({ module, name, operation });
  }
  return out;
}

function writeWeakBindings(
  w: SyntaxBinaryWriter,
  list: readonly NativeWeakBinding[],
): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (b === undefined) throw "general protocol weak binding invariant";
    writeStr(w, b.module);
    writeStr(w, b.name);
    writeStr(w, b.operation);
  }
}

function readWeakBindings(r: SyntaxBinaryReader): NativeWeakBinding[] {
  const count = readUint(r);
  const out: NativeWeakBinding[] = [];
  for (let i = 0; i < count; i++) {
    const module = readStr(r);
    const name = readStr(r);
    const opText = readStr(r);
    const operation = parseWeakOperation(opText);
    if (operation === undefined)
      throw "general protocol invalid weak operation: " + opText;
    out.push({ module, name, operation });
  }
  return out;
}

function writeForeignMemoryBindings(
  w: SyntaxBinaryWriter,
  list: readonly NativeForeignMemoryBinding[],
): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (b === undefined)
      throw "general protocol foreign memory binding invariant";
    writeStr(w, b.module);
    writeStr(w, b.name);
    writeStr(w, b.operation);
  }
}

function readForeignMemoryBindings(
  r: SyntaxBinaryReader,
): NativeForeignMemoryBinding[] {
  const count = readUint(r);
  const out: NativeForeignMemoryBinding[] = [];
  for (let i = 0; i < count; i++) {
    const module = readStr(r);
    const name = readStr(r);
    const opText = readStr(r);
    const operation = parseForeignMemoryOperation(opText);
    if (operation === undefined)
      throw "general protocol invalid foreign memory operation: " + opText;
    out.push({ module, name, operation });
  }
  return out;
}

function writeRuntimes(
  w: SyntaxBinaryWriter,
  list: readonly RuntimeSource[],
): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item === undefined) throw "general protocol runtime source invariant";
    writeStr(w, item.module);
    writeStr(w, item.namespace);
    writeOptStringList(w, item.retainedExports);
  }
}

function readRuntimes(r: SyntaxBinaryReader): RuntimeSource[] {
  const count = readUint(r);
  const out: RuntimeSource[] = [];
  for (let i = 0; i < count; i++) {
    const module = readStr(r);
    const namespace = readStr(r);
    const retainedExports = readOptStringList(r);
    out.push(
      retainedExports === undefined
        ? { module, namespace }
        : { module, namespace, retainedExports },
    );
  }
  return out;
}

function writeGeneralProgramValue(
  w: SyntaxBinaryWriter,
  value: GeneralProgramValue,
): void {
  writeSourceModuleList(w, value.modules);
  writeOptStringList(w, value.workerModules);
  const ctors = value.moduleConstructors;
  if (ctors === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, ctors.length);
    for (let i = 0; i < ctors.length; i++) {
      const c = ctors[i];
      if (c === undefined) throw "general protocol constructor invariant";
      writeStr(w, c.module);
      writeStr(w, c.name);
      writeStr(w, c.factory);
    }
  }
  const workerEval = value.workerEvaluation;
  if (workerEval === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, workerEval.length);
    for (let i = 0; i < workerEval.length; i++) {
      const we = workerEval[i];
      if (we === undefined) throw "general protocol worker eval invariant";
      writeStr(w, we.entry);
      writeStr(w, we.start);
      writeStringList(w, we.modules);
    }
  }
  writeStr(w, value.entry);
  writeOptBool(w, value.usesRealm);
  const fns = value.functions;
  if (fns === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, fns.length);
    for (let i = 0; i < fns.length; i++) {
      const fn = fns[i];
      if (fn === undefined) throw "general protocol fallback fn invariant";
      writeUint(w, fn.start);
      writeUint(w, fn.end);
      writeStr(w, fn.module);
      writeStr(w, fn.name);
    }
  }
  const classes = value.classes;
  if (classes === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, classes.length);
    for (let i = 0; i < classes.length; i++) {
      const cls = classes[i];
      if (cls === undefined) throw "general protocol fallback class invariant";
      writeUint(w, cls.start);
      writeUint(w, cls.end);
      writeStr(w, cls.module);
      writeStr(w, cls.name);
    }
  }
  const recBindings = value.recordBindings;
  if (recBindings === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeRecordBindings(w, recBindings);
  }
  const hBindings = value.hostBindings;
  if (hBindings === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeHostBindings(w, hBindings);
  }
  const wBindings = value.weakBindings;
  if (wBindings === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeWeakBindings(w, wBindings);
  }
  const fmBindings = value.foreignMemoryBindings;
  if (fmBindings === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeForeignMemoryBindings(w, fmBindings);
  }
  const rtSources = value.runtimes;
  if (rtSources === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeRuntimes(w, rtSources);
  }
}

function readGeneralProgramValue(r: SyntaxBinaryReader): GeneralProgramValue {
  const modules = readSourceModuleList(r);
  const workerModules = readOptStringList(r);
  let moduleConstructors: ModuleConstructorBinding[] | undefined;
  if (readByte(r) !== 0) {
    const count = readUint(r);
    moduleConstructors = [];
    for (let i = 0; i < count; i++) {
      const module = readStr(r);
      const name = readStr(r);
      const factory = readStr(r);
      moduleConstructors.push({ module, name, factory });
    }
  }
  let workerEvaluation: WorkerEvaluation[] | undefined;
  if (readByte(r) !== 0) {
    const count = readUint(r);
    workerEvaluation = [];
    for (let i = 0; i < count; i++) {
      const entryVal = readStr(r);
      const startVal = readStr(r);
      const evalMods = readStringList(r);
      workerEvaluation.push({
        entry: entryVal,
        start: startVal,
        modules: evalMods,
      });
    }
  }
  const entry = readStr(r);
  const usesRealm = readOptBool(r);
  let functions: GeneralFallbackFunction[] | undefined;
  if (readByte(r) !== 0) {
    const count = readUint(r);
    functions = [];
    for (let i = 0; i < count; i++) {
      const start = readUint(r);
      const end = readUint(r);
      const module = readStr(r);
      const name = readStr(r);
      functions.push({ start, end, module, name });
    }
  }
  let classes: GeneralFallbackClass[] | undefined;
  if (readByte(r) !== 0) {
    const count = readUint(r);
    classes = [];
    for (let i = 0; i < count; i++) {
      const start = readUint(r);
      const end = readUint(r);
      const module = readStr(r);
      const name = readStr(r);
      classes.push({ start, end, module, name });
    }
  }
  const recordBindings = readByte(r) === 0 ? undefined : readRecordBindings(r);
  const hostBindings = readByte(r) === 0 ? undefined : readHostBindings(r);
  const weakBindings = readByte(r) === 0 ? undefined : readWeakBindings(r);
  const foreignMemoryBindings =
    readByte(r) === 0 ? undefined : readForeignMemoryBindings(r);
  const runtimes = readByte(r) === 0 ? undefined : readRuntimes(r);
  let out: GeneralProgramValue = { modules, entry };
  if (workerModules !== undefined) out = { ...out, workerModules };
  if (moduleConstructors !== undefined) out = { ...out, moduleConstructors };
  if (workerEvaluation !== undefined) out = { ...out, workerEvaluation };
  if (usesRealm !== undefined) out = { ...out, usesRealm };
  if (functions !== undefined) out = { ...out, functions };
  if (classes !== undefined) out = { ...out, classes };
  if (recordBindings !== undefined) out = { ...out, recordBindings };
  if (hostBindings !== undefined) out = { ...out, hostBindings };
  if (weakBindings !== undefined) out = { ...out, weakBindings };
  if (foreignMemoryBindings !== undefined)
    out = { ...out, foreignMemoryBindings };
  if (runtimes !== undefined) out = { ...out, runtimes };
  return out;
}

export function encodeGeneralRpcRequest(req: GeneralRpcRequest): Uint8Array {
  const w = createSyntaxWriter(32768);
  writeByte(w, req.targetOS === "darwin" ? 1 : 2);
  writeByte(w, req.targetArch === "aarch64" ? 1 : 2);
  writeCliGeneralOptions(w, req.options);
  if (req.kind === "describe") {
    writeByte(w, 1);
  } else if (req.kind === "lower") {
    writeByte(w, 2);
    writeGeneralProgramRequest(w, req.request);
  } else {
    writeByte(w, 3);
    writeGeneralProgramRequest(w, req.request);
    writeBool(w, req.typedGuests);
  }
  return finishSyntaxWriter(w);
}

export function decodeGeneralRpcRequest(bytes: Uint8Array): GeneralRpcRequest {
  const r = createSyntaxReader(bytes);
  const targetOS: "darwin" | "linux" = readByte(r) === 1 ? "darwin" : "linux";
  const targetArch: "aarch64" | "x86_64" =
    readByte(r) === 1 ? "aarch64" : "x86_64";
  const options = readCliGeneralOptions(r);
  const tag = readByte(r);
  if (tag === 1) {
    return { kind: "describe", targetOS, targetArch, options };
  }
  if (tag === 2) {
    return {
      kind: "lower",
      targetOS,
      targetArch,
      options,
      request: readGeneralProgramRequest(r),
    };
  }
  if (tag === 3) {
    const request = readGeneralProgramRequest(r);
    const typedGuests = readBool(r);
    return {
      kind: "prepare-typed-workers",
      targetOS,
      targetArch,
      options,
      request,
      typedGuests,
    };
  }
  throw "general protocol invalid request tag";
}

export function encodeGeneralRpcResponse(res: GeneralRpcResponse): Uint8Array {
  const w = createSyntaxWriter(32768);
  if (res.kind === "error") {
    writeByte(w, 0);
    writeStr(w, res.message);
  } else if (res.kind === "describe") {
    writeByte(w, 1);
    writeStringList(w, res.value.runtimeModules);
    writeRecordBindings(w, res.value.recordBindings);
    writeRuntimes(w, res.value.runtimes);
    writeStringList(w, res.value.syntheticModules);
    writeUint(w, res.value.globalPreludes.length);
    for (let i = 0; i < res.value.globalPreludes.length; i++) {
      const p = res.value.globalPreludes[i];
      if (p === undefined) throw "general protocol prelude invariant";
      writeByte(
        w,
        p.kind === "performance"
          ? 1
          : p.kind === "streams"
            ? 3
            : p.kind === "console"
              ? 4
              : 2,
      );
      writeStr(w, p.module);
    }
    writeBool(w, res.value.hasPrepareTypedWorkers);
  } else {
    writeByte(w, 2);
    const prog = res.result;
    if (prog.ok) {
      writeByte(w, 1);
      writeGeneralProgramValue(w, prog.value);
    } else {
      writeByte(w, 0);
      writeStr(w, prog.error);
    }
  }
  return finishSyntaxWriter(w);
}

export function decodeGeneralRpcResponse(
  bytes: Uint8Array,
): GeneralRpcResponse {
  const r = createSyntaxReader(bytes);
  const tag = readByte(r);
  if (tag === 0) return { kind: "error", message: readStr(r) };
  if (tag === 1) {
    const runtimeModules = readStringList(r);
    const recordBindings = readRecordBindings(r);
    const runtimes = readRuntimes(r);
    const syntheticModules = readStringList(r);
    const preludeCount = readUint(r);
    const globalPreludes: GeneralPreludeEntry[] = [];
    for (let i = 0; i < preludeCount; i++) {
      const kindByte = readByte(r);
      const kind: "performance" | "network" | "streams" | "console" =
        kindByte === 1
          ? "performance"
          : kindByte === 3
            ? "streams"
            : kindByte === 4
              ? "console"
              : "network";
      const module = readStr(r);
      globalPreludes.push({ kind, module });
    }
    const hasPrepareTypedWorkers = readBool(r);
    return {
      kind: "describe",
      value: {
        runtimeModules,
        recordBindings,
        runtimes,
        syntheticModules,
        globalPreludes,
        hasPrepareTypedWorkers,
      },
    };
  }
  if (tag === 2) {
    if (readByte(r) === 1) {
      return {
        kind: "program",
        result: { ok: true, value: readGeneralProgramValue(r) },
      };
    }
    return { kind: "program", result: { ok: false, error: readStr(r) } };
  }
  throw "general protocol invalid response tag";
}
