import type {
  ImageAddressReference,
  ImageAddressTarget,
} from "@tint/abi/relocation";
import type {
  UnwindRange,
  UnwindRow,
  UnwindRule,
  UnwindSave,
} from "@tint/abi/unwind";
import type { CellAccess } from "@tint/codegen/aarch64/cell";
import type {
  EmissionFormHints,
  LeafHelperKind,
  NativeCellHelper,
  NativeDebugFrame,
  NativeFrameRoots,
  NativeFunction,
  NativeHelper,
  NativeImportReference,
  NativeManagedAddressReference,
  NativeModule,
  NativeRecordDescriptor,
  NativeSignatureDescriptor,
  NativeSourceRange,
  NativeStackMapTable,
  NativeStartupCall,
  NativeStringLiteral,
  ParameterLocation,
  SignatureLayout,
} from "@tint/codegen/aarch64/scalar";
import type { RelativeFixup } from "@tint/codegen/x86_64/isa";
import type {
  X64Function,
  X64ManagedReference,
  X64Module,
} from "@tint/codegen/x86_64/scalar";

import type {
  RecordDebugInfo,
  RecordField,
  RecordLayout,
  ReturnType,
  ScalarType,
} from "@tint/ir/scalar";
import type {
  CompiledX64Program,
  CompiledX64Runtime,
  CompiledX64RuntimeUnit,
} from "./build.ts";

interface ManagedIdentityImport {
  readonly name: string;
  readonly contract: string;
}

interface NativeManagedPointerImport extends ManagedIdentityImport {
  readonly role: "function-brand" | "signature" | "record" | "function-entry";
  readonly recordLayout?: RecordLayout | undefined;
  readonly offset: number;
  readonly byteLength: 8;
  readonly witness: number | undefined;
  readonly parameters: readonly ScalarType[];
  readonly returnType: ReturnType | undefined;
}

interface X64Probe {
  readonly provider: string;
  readonly name: string;
  readonly offset: number;
  readonly arguments: string;
}
import type {
  CompiledProgram,
  CompiledX64HostedProgram,
  PublishedManagedSurface,
  SourceLineRange,
} from "./native/index.ts";
import type { SerializedManagedSurfaceDirectory } from "./native/managed-directory-data.ts";
import type {
  ManagedRuntimeOperationABI,
  ManagedRuntimeProvider,
} from "./native/managed-runtimes.ts";
import type { SerializedManagedSurfaceTypes } from "./native/managed-surface-text.ts";
import type { NativeServiceBinding } from "./native/service-unit-link.ts";

const magic0 = 0x54; // T
const magic1 = 0x49; // I
const magic2 = 0x4e; // N
const magic3 = 0x54; // T
const magic4 = 0x43; // C
const magic5 = 0x4f; // O
const magic6 = 0x4d; // M
const magic7 = 0x50; // P
const codecVersion = 1;
const kindRuntimeUnits = 1;
const kindX64RuntimeUnit = 2;
const kindMacOSProgram = 3;
const kindX64Program = 4;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

interface Writer {
  readonly u8: (value: number) => void;
  readonly bool: (value: boolean) => void;
  readonly uvar: (value: number) => void;
  readonly ivar: (value: number) => void;
  readonly optUvar: (value: number | undefined) => void;
  readonly raw: (data: Uint8Array) => void;
  readonly str: (value: string) => void;
  readonly optStr: (value: string | undefined) => void;
  readonly utf16: (value: string) => void;
  readonly finish: (kind: number) => Uint8Array;
}

function createWriter(initialBytes: number): Writer {
  let bytes = new Uint8Array(initialBytes);
  let pos = 16;
  const strings: string[] = [];
  const stringIds = new Map<string, number>();

  function ensure(extra: number): void {
    const needed = pos + extra;
    if (needed <= bytes.length) return;
    let next = bytes.length * 2;
    while (next < needed) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(bytes.subarray(0, pos));
    bytes = grown;
  }

  function u8(value: number): void {
    ensure(1);
    bytes[pos++] = value & 0xff;
  }

  function bool(value: boolean): void {
    u8(value ? 1 : 0);
  }

  function uvar(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0)
      throw "compiled-codec: negative or non-integer unsigned value";
    let v = value;
    ensure(10);
    while (v >= 0x80) {
      bytes[pos++] = (v % 0x80) | 0x80;
      v = Math.floor(v / 0x80);
    }
    bytes[pos++] = v;
  }

  function ivar(value: number): void {
    if (!Number.isSafeInteger(value))
      throw "compiled-codec: non-integer signed value";
    if (value >= 0) uvar(value * 2);
    else uvar(-value * 2 - 1);
  }

  function optUvar(value: number | undefined): void {
    if (value === undefined) uvar(0);
    else uvar(value + 1);
  }

  function raw(data: Uint8Array): void {
    uvar(data.length);
    if (data.length === 0) return;
    ensure(data.length);
    bytes.set(data, pos);
    pos += data.length;
  }

  function str(value: string): void {
    const existing = stringIds.get(value);
    if (existing !== undefined) {
      uvar(existing);
      return;
    }
    const id = strings.length;
    strings.push(value);
    stringIds.set(value, id);
    uvar(id);
  }

  function optStr(value: string | undefined): void {
    if (value === undefined) {
      u8(0);
    } else {
      u8(1);
      str(value);
    }
  }

  function utf16(value: string): void {
    const len = value.length;
    uvar(len);
    ensure(len * 2);
    let p = pos;
    for (let i = 0; i < len; i++) {
      const code = value.charCodeAt(i);
      bytes[p++] = code & 0xff;
      bytes[p++] = (code >>> 8) & 0xff;
    }
    pos = p;
  }

  function finish(kind: number): Uint8Array {
    const tableOffset = pos;
    uvar(strings.length);
    for (let i = 0; i < strings.length; i++) {
      const text = strings[i];
      if (text === undefined) throw "compiled-codec: string table invariant";
      const encoded = utf8Encoder.encode(text);
      uvar(encoded.length);
      if (encoded.length > 0) {
        ensure(encoded.length);
        bytes.set(encoded, pos);
        pos += encoded.length;
      }
    }
    bytes[0] = magic0;
    bytes[1] = magic1;
    bytes[2] = magic2;
    bytes[3] = magic3;
    bytes[4] = magic4;
    bytes[5] = magic5;
    bytes[6] = magic6;
    bytes[7] = magic7;
    bytes[8] = codecVersion;
    bytes[9] = kind;
    bytes[10] = 0;
    bytes[11] = 0;
    bytes[12] = tableOffset & 0xff;
    bytes[13] = (tableOffset >>> 8) & 0xff;
    bytes[14] = (tableOffset >>> 16) & 0xff;
    bytes[15] = (tableOffset >>> 24) & 0xff;
    return bytes.slice(0, pos);
  }

  return {
    u8,
    bool,
    uvar,
    ivar,
    optUvar,
    raw,
    str,
    optStr,
    utf16,
    finish,
  };
}

interface Reader {
  readonly atEnd: () => boolean;
  readonly u8: () => number;
  readonly bool: () => boolean;
  readonly uvar: () => number;
  readonly ivar: () => number;
  readonly optUvar: () => number | undefined;
  readonly raw: () => Uint8Array;
  readonly str: () => string;
  readonly optStr: () => string | undefined;
  readonly utf16: () => string;
}

function createReader(
  bytes: Uint8Array,
  end: number,
  strings: readonly string[],
): Reader {
  let pos = 16;

  function u8(): number {
    if (pos >= end) throw "compiled-codec: unexpected eof";
    const value = bytes[pos++];
    if (value === undefined) throw "compiled-codec: unexpected eof";
    return value;
  }

  function bool(): boolean {
    const v = u8();
    if (v === 0) return false;
    if (v === 1) return true;
    throw "compiled-codec: invalid bool";
  }

  function uvar(): number {
    let result = 0;
    let multiplier = 1;
    for (let shift = 0; shift < 8; shift++) {
      const byte = u8();
      result += (byte & 0x7f) * multiplier;
      if ((byte & 0x80) === 0) return result;
      multiplier *= 128;
    }
    throw "compiled-codec: varint overflow";
  }

  function ivar(): number {
    const encoded = uvar();
    if (encoded % 2 === 0) return encoded / 2;
    return -(encoded + 1) / 2;
  }

  function optUvar(): number | undefined {
    const v = uvar();
    return v === 0 ? undefined : v - 1;
  }

  function raw(): Uint8Array {
    const len = uvar();
    if (pos + len > end) throw "compiled-codec: raw slice eof";
    const slice = bytes.slice(pos, pos + len);
    pos += len;
    return slice;
  }

  function str(): string {
    const id = uvar();
    const value = strings[id];
    if (value === undefined) throw "compiled-codec: string id out of range";
    return value;
  }

  function optStr(): string | undefined {
    const tag = u8();
    if (tag === 0) return undefined;
    if (tag === 1) return str();
    throw "compiled-codec: invalid optional string tag";
  }

  function utf16(): string {
    const len = uvar();
    if (pos + len * 2 > end) throw "compiled-codec: utf16 eof";
    const parts: string[] = [];
    let p = pos;
    for (let i = 0; i < len; i++) {
      const lo = bytes[p++] ?? 0;
      const hi = bytes[p++] ?? 0;
      parts.push(String.fromCharCode(lo | (hi << 8)));
    }
    pos = p;
    return parts.join("");
  }

  return {
    atEnd: () => pos === end,
    u8,
    bool,
    uvar,
    ivar,
    optUvar,
    raw,
    str,
    optStr,
    utf16,
  };
}

function readUvarAt(
  bytes: Uint8Array,
  state: { pos: number },
  limit: number,
): number {
  let result = 0;
  let multiplier = 1;
  for (let shift = 0; shift < 8; shift++) {
    if (state.pos >= limit) throw "compiled-codec: string table eof";
    const byte = bytes[state.pos++] ?? 0;
    result += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) return result;
    multiplier *= 128;
  }
  throw "compiled-codec: string table varint overflow";
}

function openReader(
  bytes: Uint8Array,
  expectedKind: number,
): Reader | undefined {
  if (bytes.length < 16) return undefined;
  if (
    bytes[0] !== magic0 ||
    bytes[1] !== magic1 ||
    bytes[2] !== magic2 ||
    bytes[3] !== magic3 ||
    bytes[4] !== magic4 ||
    bytes[5] !== magic5 ||
    bytes[6] !== magic6 ||
    bytes[7] !== magic7 ||
    bytes[8] !== codecVersion ||
    bytes[9] !== expectedKind
  )
    return undefined;
  const tableOffset =
    ((bytes[12] ?? 0) |
      ((bytes[13] ?? 0) << 8) |
      ((bytes[14] ?? 0) << 16) |
      ((bytes[15] ?? 0) << 24)) >>>
    0;
  if (tableOffset < 16 || tableOffset > bytes.length) return undefined;
  const state = { pos: tableOffset };
  const count = readUvarAt(bytes, state, bytes.length);
  const strings: string[] = [];
  for (let i = 0; i < count; i++) {
    const len = readUvarAt(bytes, state, bytes.length);
    if (state.pos + len > bytes.length) return undefined;
    const text = utf8Decoder.decode(bytes.subarray(state.pos, state.pos + len));
    state.pos += len;
    strings.push(text);
  }
  if (state.pos !== bytes.length) return undefined;
  return createReader(bytes, tableOffset, strings);
}

// --- Scalar / enum helpers ---

const scalarTypes: readonly ScalarType[] = [
  "general",
  "optional-boolean",
  "primitive",
  "string",
  "reference",
  "optional-reference",
  "optional-string",
  "number",
  "boolean",
  "word64",
  "optional-number",
  "Uint8Array",
  "Int8Array",
  "Uint8ClampedArray",
  "Uint16Array",
  "Int16Array",
  "Float16Array",
  "Uint32Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
];

function writeScalarType(w: Writer, value: ScalarType): void {
  const index = scalarTypes.indexOf(value);
  if (index < 0) throw "compiled-codec: unknown scalar type";
  w.u8(index);
}

function readScalarType(r: Reader): ScalarType {
  const value = scalarTypes[r.u8()];
  if (value === undefined) throw "compiled-codec: invalid scalar type";
  return value;
}

function writeReturnType(w: Writer, value: ReturnType): void {
  if (value === "void") w.u8(255);
  else writeScalarType(w, value);
}

function readReturnType(r: Reader): ReturnType {
  const tag = r.u8();
  if (tag === 255) return "void";
  const value = scalarTypes[tag];
  if (value === undefined) throw "compiled-codec: invalid return type";
  return value;
}

function writeOptReturnType(w: Writer, value: ReturnType | undefined): void {
  if (value === undefined) w.u8(254);
  else writeReturnType(w, value);
}

function readOptReturnType(r: Reader): ReturnType | undefined {
  const tag = r.u8();
  if (tag === 254) return undefined;
  if (tag === 255) return "void";
  const value = scalarTypes[tag];
  if (value === undefined) throw "compiled-codec: invalid return type";
  return value;
}

const paramKinds: readonly ParameterLocation["kind"][] = [
  "float",
  "integer",
  "stack",
  "pair",
  "script-list",
];

const leafHelperKinds: readonly LeafHelperKind[] = [
  "shared-read-unsigned",
  "shared-write-unsigned",
  "shared-read-word64",
  "shared-write-word64",
  "shared-compare-exchange-unsigned",
  "shared-compare-exchange-word64",
  "allocate-call",
  "allocate-finish",
  "to-uint32",
  "remainder",
  "string-starts-with",
  "string-equal",
  "string-code-unit",
  "string-concat-copy",
  "string-write-copy",
  "string-slice-bounds",
  "string-slice-kind",
  "string-slice-copy",
  "string-slice-narrow",
  "string-index-of",
  "string-last-index-of",
  "string-ascii-prefix",
  "bytes-ascii-prefix",
  "string-copy-latin1",
  "bytes-copy",
  "string-ascii-upper",
  "string-ascii-lower",
  "string-utf8-length",
  "string-hash",
  "string-write-utf8",
  "bytes-utf8-measure",
  "bytes-utf8-decode",
  "array-initialize",
  "memory-move",
  "array-copy",
  "array-fill",
  "remember-object",
  "stack-overflow",
];

const identityRoles: readonly NativeManagedPointerImport["role"][] = [
  "function-brand",
  "signature",
  "record",
  "function-entry",
];

const runtimeProviderKinds: readonly ManagedRuntimeProvider["kind"][] = [
  "list",
  "set",
  "map",
  "primitive",
  "number-text",
];

const startupTargets: readonly NativeStartupCall["target"][] = [
  "trace-capture",
  "jit-descriptor",
  "jit-register",
];

const cellOps: readonly CellAccess["operation"][] = [
  "initialize",
  "read",
  "write",
];

const x64ReturnTypes: readonly CompiledX64HostedProgram["returnType"][] = [
  "number",
  "boolean",
  "void",
  "reference",
  "general",
];

function writeNumberArray(w: Writer, values: readonly number[]): void {
  w.uvar(values.length);
  for (const v of values) {
    if (v === undefined) throw "compiled-codec: number array invariant";
    w.ivar(v);
  }
}

function readNumberArray(r: Reader): number[] {
  const len = r.uvar();
  const out: number[] = [];
  for (let i = 0; i < len; i++) out.push(r.ivar());
  return out;
}

function writeStringArray(w: Writer, values: readonly string[]): void {
  w.uvar(values.length);
  for (const v of values) {
    if (v === undefined) throw "compiled-codec: string array invariant";
    w.str(v);
  }
}

function readStringArray(r: Reader): string[] {
  const len = r.uvar();
  const out: string[] = [];
  for (let i = 0; i < len; i++) out.push(r.str());
  return out;
}

function writeStringMap(w: Writer, map: ReadonlyMap<string, string>): void {
  w.uvar(map.size);
  for (const [k, v] of map) {
    w.str(k);
    w.str(v);
  }
}

function readStringMap(r: Reader): Map<string, string> {
  const len = r.uvar();
  const map = new Map<string, string>();
  for (let i = 0; i < len; i++) {
    const k = r.str();
    const v = r.str();
    map.set(k, v);
  }
  return map;
}

function writeUnwindSaves(w: Writer, saves: readonly UnwindSave[]): void {
  w.uvar(saves.length);
  for (const s of saves) {
    if (s === undefined) throw "compiled-codec: unwind save invariant";
    w.uvar(s.register);
    w.ivar(s.offset);
  }
}

function readUnwindSaves(r: Reader): UnwindSave[] {
  const len = r.uvar();
  const out: UnwindSave[] = [];
  for (let i = 0; i < len; i++) {
    const register = r.uvar();
    const offset = r.ivar();
    out.push({ register, offset });
  }
  return out;
}

function writeUnwindRule(w: Writer, rule: UnwindRule): void {
  if (rule.kind === "leaf") {
    w.u8(0);
  } else if (rule.kind === "frame") {
    w.u8(1);
    writeUnwindSaves(w, rule.saves);
  } else if (rule.kind === "rows") {
    w.u8(2);
    w.uvar(rule.rows.length);
    for (const row of rule.rows) {
      if (row === undefined) throw "compiled-codec: unwind row invariant";
      w.uvar(row.offset);
      w.uvar(row.cfaRegister);
      w.ivar(row.cfaOffset);
      writeUnwindSaves(w, row.saves);
    }
  } else {
    w.u8(3);
  }
}

function readUnwindRule(r: Reader): UnwindRule {
  const tag = r.u8();
  if (tag === 0) return { kind: "leaf" };
  if (tag === 1) return { kind: "frame", saves: readUnwindSaves(r) };
  if (tag === 2) {
    const len = r.uvar();
    const rows: UnwindRow[] = [];
    for (let i = 0; i < len; i++) {
      const offset = r.uvar();
      const cfaRegister = r.uvar();
      const cfaOffset = r.ivar();
      const saves = readUnwindSaves(r);
      rows.push({ offset, cfaRegister, cfaOffset, saves });
    }
    return { kind: "rows", rows };
  }
  if (tag === 3) return { kind: "outermost" };
  throw "compiled-codec: invalid unwind rule tag";
}

function writeRecordLayout(w: Writer, layout: RecordLayout): void {
  w.uvar(layout.byteLength);
  w.uvar(layout.fields.length);
  for (const f of layout.fields) {
    if (f === undefined) throw "compiled-codec: record field invariant";
    const stateOffset = f.stateOffset;
    const presenceOffset = f.presenceOffset;
    const deferred = f.deferred;
    let flags = f.mutable ? 1 : 0;
    if (stateOffset !== undefined) flags |= 2;
    if (presenceOffset !== undefined) flags |= 4;
    if (deferred !== undefined) flags |= deferred ? 8 | 16 : 8;
    w.u8(flags);
    w.uvar(f.offset);
    writeScalarType(w, f.type);
    if (stateOffset !== undefined) w.uvar(stateOffset);
    if (presenceOffset !== undefined) w.uvar(presenceOffset);
  }
  const dbg = layout.debug;
  const variants = layout.variants;
  let trailing = 0;
  if (dbg !== undefined) trailing |= 1;
  if (variants !== undefined) trailing |= 2;
  w.u8(trailing);
  if (dbg !== undefined) {
    w.str(dbg.name);
    writeStringArray(w, dbg.fields);
  }
  if (variants !== undefined) {
    w.uvar(variants.length);
    for (const count of variants) {
      if (count === undefined) throw "compiled-codec: record variant invariant";
      w.uvar(count);
    }
  }
}

function readRecordLayout(r: Reader): RecordLayout {
  const byteLength = r.uvar();
  const len = r.uvar();
  const fields: RecordField[] = [];
  for (let i = 0; i < len; i++) {
    const flags = r.u8();
    const offset = r.uvar();
    const type = readScalarType(r);
    const mutable = (flags & 1) !== 0;
    let field: RecordField = { offset, type, mutable };
    if ((flags & 2) !== 0) field = { ...field, stateOffset: r.uvar() };
    if ((flags & 4) !== 0) field = { ...field, presenceOffset: r.uvar() };
    if ((flags & 8) !== 0) field = { ...field, deferred: (flags & 16) !== 0 };
    fields.push(field);
  }
  let layout: RecordLayout = { byteLength, fields };
  const trailing = r.u8();
  if ((trailing & 1) !== 0) {
    const name = r.str();
    const fieldNames = readStringArray(r);
    const debug: RecordDebugInfo = { name, fields: fieldNames };
    layout = { ...layout, debug };
  }
  if ((trailing & 2) !== 0) {
    const variantLen = r.uvar();
    const variants: number[] = [];
    for (let i = 0; i < variantLen; i++) variants.push(r.uvar());
    layout = { ...layout, variants };
  }
  return layout;
}

function writeManagedPointerImport(
  w: Writer,
  imp: NativeManagedPointerImport,
): void {
  w.str(imp.name);
  w.str(imp.contract);
  const roleIdx = identityRoles.indexOf(imp.role);
  if (roleIdx < 0) throw "compiled-codec: invalid identity role";
  w.u8(roleIdx);
  const impLayout = imp.recordLayout;
  if (impLayout === undefined) {
    w.u8(0);
  } else {
    w.u8(1);
    writeRecordLayout(w, impLayout);
  }
  w.uvar(imp.offset);
  w.optUvar(imp.witness);
  w.uvar(imp.parameters.length);
  for (const p of imp.parameters) {
    if (p === undefined) throw "compiled-codec: param invariant";
    writeScalarType(w, p);
  }
  writeOptReturnType(w, imp.returnType);
}

function readManagedPointerImport(r: Reader): NativeManagedPointerImport {
  const name = r.str();
  const contract = r.str();
  const role = identityRoles[r.u8()];
  if (role === undefined) throw "compiled-codec: invalid identity role";
  const recordLayout = r.u8() === 1 ? readRecordLayout(r) : undefined;
  const offset = r.uvar();
  const witness = r.optUvar();
  const pLen = r.uvar();
  const parameters: ScalarType[] = [];
  for (let i = 0; i < pLen; i++) parameters.push(readScalarType(r));
  const returnType = readOptReturnType(r);
  let imp: NativeManagedPointerImport = {
    name,
    contract,
    role,
    offset,
    byteLength: 8,
    witness,
    parameters,
    returnType,
  };
  if (recordLayout !== undefined) imp = { ...imp, recordLayout };
  return imp;
}

function writeServiceBinding(w: Writer, binding: NativeServiceBinding): void {
  w.str(binding.name);
  w.str(binding.contract);
  const roleIdx = identityRoles.indexOf(binding.role);
  if (roleIdx < 0) throw "compiled-codec: invalid service role";
  w.u8(roleIdx);
  const bindingLayout = binding.recordLayout;
  if (bindingLayout === undefined) {
    w.u8(0);
  } else {
    w.u8(1);
    writeRecordLayout(w, bindingLayout);
  }
  w.uvar(binding.parameters.length);
  for (const p of binding.parameters) {
    if (p === undefined) throw "compiled-codec: service param invariant";
    writeScalarType(w, p);
  }
  writeOptReturnType(w, binding.returnType);
  w.optUvar(binding.unit);
  w.uvar(binding.metadataOffset);
  w.optUvar(binding.entryOffset);
}

function readServiceBinding(r: Reader): NativeServiceBinding {
  const name = r.str();
  const contract = r.str();
  const role = identityRoles[r.u8()];
  if (role === undefined) throw "compiled-codec: invalid service role";
  const recordLayout = r.u8() === 1 ? readRecordLayout(r) : undefined;
  const pLen = r.uvar();
  const parameters: ScalarType[] = [];
  for (let i = 0; i < pLen; i++) parameters.push(readScalarType(r));
  const returnType = readOptReturnType(r);
  const unit = r.optUvar();
  const metadataOffset = r.uvar();
  const entryOffset = r.optUvar();
  let binding: NativeServiceBinding = {
    name,
    contract,
    role,
    parameters,
    returnType,
    metadataOffset,
  };
  if (recordLayout !== undefined) binding = { ...binding, recordLayout };
  if (unit !== undefined) binding = { ...binding, unit };
  if (entryOffset !== undefined) binding = { ...binding, entryOffset };
  return binding;
}

function writeSurfaceDirectory(
  w: Writer,
  dir: SerializedManagedSurfaceDirectory,
): void {
  w.uvar(dir.version);
  w.str(dir.name);
  w.optStr(dir.frame);
  w.str(dir.digest);
  w.uvar(dir.runtimes.length);
  for (const rt of dir.runtimes) {
    if (rt === undefined) throw "compiled-codec: surface runtime invariant";
    const kindIdx = runtimeProviderKinds.indexOf(rt.kind);
    if (kindIdx < 0) throw "compiled-codec: invalid runtime provider kind";
    w.u8(kindIdx);
    w.str(rt.element);
    w.str(rt.value);
    w.uvar(rt.operations.length);
    for (const op of rt.operations) {
      if (op === undefined) throw "compiled-codec: runtime op invariant";
      w.str(op.operation);
      w.uvar(op.parameters.length);
      for (const p of op.parameters) {
        if (p === undefined) throw "compiled-codec: op param invariant";
        writeScalarType(w, p);
      }
      writeReturnType(w, op.returnType);
    }
  }
  w.uvar(dir.abi.signature);
  writeNumberArray(w, dir.abi.functionBrand);
  w.bool(dir.abi.generationalBarriers);
  const t = dir.types;
  w.uvar(t.version);
  w.str(t.declarations);
  w.str(t.table);
  w.uvar(t.types.length);
  for (const item of t.types) {
    if (item === undefined) throw "compiled-codec: surface type invariant";
    w.str(item.name);
    w.str(item.type);
  }
  w.uvar(t.entries.length);
  for (const entry of t.entries) {
    if (entry === undefined) throw "compiled-codec: surface entry invariant";
    w.str(entry.name);
    w.str(entry.local);
    w.str(entry.type);
  }
  w.uvar(dir.signatures.length);
  for (const sig of dir.signatures) {
    if (sig === undefined) throw "compiled-codec: surface sig invariant";
    w.str(sig.alias);
    writeStringArray(w, sig.aliases);
    w.uvar(sig.function);
    w.uvar(sig.parameters.length);
    for (const p of sig.parameters) {
      if (p === undefined) throw "compiled-codec: sig param invariant";
      writeScalarType(w, p);
    }
    writeReturnType(w, sig.returnType);
  }
  w.uvar(dir.records.length);
  for (const rec of dir.records) {
    if (rec === undefined) throw "compiled-codec: surface rec invariant";
    w.str(rec.alias);
    writeStringArray(w, rec.aliases);
    writeRecordLayout(w, rec.layout);
  }
}

function readSurfaceDirectory(r: Reader): SerializedManagedSurfaceDirectory {
  const version = r.uvar();
  const name = r.str();
  const frame = r.optStr();
  const digest = r.str();
  const rtLen = r.uvar();
  const runtimes: ManagedRuntimeProvider[] = [];
  for (let i = 0; i < rtLen; i++) {
    const kind = runtimeProviderKinds[r.u8()];
    if (kind === undefined)
      throw "compiled-codec: invalid runtime provider kind";
    const element = r.str();
    const value = r.str();
    const opLen = r.uvar();
    const operations: ManagedRuntimeOperationABI[] = [];
    for (let j = 0; j < opLen; j++) {
      const operation = r.str();
      const pLen = r.uvar();
      const parameters: ScalarType[] = [];
      for (let k = 0; k < pLen; k++) parameters.push(readScalarType(r));
      const returnType = readReturnType(r);
      operations.push({ operation, parameters, returnType });
    }
    runtimes.push({ kind, element, value, operations });
  }
  const abiSignature = r.uvar();
  const abiBrand = readNumberArray(r);
  const abiGen = r.bool();
  const typesVersion = r.uvar();
  const declarations = r.str();
  const table = r.str();
  const typeCount = r.uvar();
  const typeItems: { readonly name: string; readonly type: string }[] = [];
  for (let i = 0; i < typeCount; i++) {
    const tn = r.str();
    const tt = r.str();
    typeItems.push({ name: tn, type: tt });
  }
  const entryCount = r.uvar();
  const entries: {
    readonly name: string;
    readonly local: string;
    readonly type: string;
  }[] = [];
  for (let i = 0; i < entryCount; i++) {
    const en = r.str();
    const el = r.str();
    const et = r.str();
    entries.push({ name: en, local: el, type: et });
  }
  const types: SerializedManagedSurfaceTypes = {
    version: typesVersion,
    declarations,
    table,
    types: typeItems,
    entries,
  };
  const sigCount = r.uvar();
  const signatures: {
    readonly alias: string;
    readonly aliases: readonly string[];
    readonly function: number;
    readonly parameters: readonly ScalarType[];
    readonly returnType: ReturnType;
  }[] = [];
  for (let i = 0; i < sigCount; i++) {
    const alias = r.str();
    const aliases = readStringArray(r);
    const fn = r.uvar();
    const pLen = r.uvar();
    const parameters: ScalarType[] = [];
    for (let k = 0; k < pLen; k++) parameters.push(readScalarType(r));
    const returnType = readReturnType(r);
    signatures.push({
      alias,
      aliases,
      function: fn,
      parameters,
      returnType,
    });
  }
  const recCount = r.uvar();
  const records: {
    readonly alias: string;
    readonly aliases: readonly string[];
    readonly layout: RecordLayout;
  }[] = [];
  for (let i = 0; i < recCount; i++) {
    const alias = r.str();
    const aliases = readStringArray(r);
    const layout = readRecordLayout(r);
    records.push({ alias, aliases, layout });
  }
  return {
    version,
    name,
    frame,
    digest,
    runtimes,
    abi: {
      signature: abiSignature,
      functionBrand: abiBrand,
      generationalBarriers: abiGen,
    },
    types,
    signatures,
    records,
  };
}

function writePublishedSurfaces(
  w: Writer,
  surfaces: readonly PublishedManagedSurface[] | undefined,
): void {
  if (surfaces === undefined) {
    w.uvar(0);
    return;
  }
  w.uvar(surfaces.length + 1);
  for (const s of surfaces) {
    if (s === undefined) throw "compiled-codec: surface invariant";
    w.str(s.name);
    w.str(s.digest);
    writeSurfaceDirectory(w, s.directory);
    w.uvar(s.signatures);
    w.uvar(s.records);
    w.uvar(s.runtimeSlots);
    w.uvar(s.runtimeTargets);
    w.uvar(s.runtimeSignatures);
  }
}

function readPublishedSurfaces(
  r: Reader,
): readonly PublishedManagedSurface[] | undefined {
  const count = r.uvar();
  if (count === 0) return undefined;
  const out: PublishedManagedSurface[] = [];
  for (let i = 0; i < count - 1; i++) {
    const name = r.str();
    const digest = r.str();
    const directory = readSurfaceDirectory(r);
    const signatures = r.uvar();
    const records = r.uvar();
    const runtimeSlots = r.uvar();
    const runtimeTargets = r.uvar();
    const runtimeSignatures = r.uvar();
    out.push({
      name,
      digest,
      directory,
      signatures,
      records,
      runtimeSlots,
      runtimeTargets,
      runtimeSignatures,
    });
  }
  return out;
}

function writeLines(w: Writer, lines: readonly SourceLineRange[]): void {
  w.uvar(lines.length);
  for (const l of lines) {
    if (l === undefined) throw "compiled-codec: line range invariant";
    w.uvar(l.offset);
    w.uvar(l.byteLength);
    w.str(l.file);
    w.uvar(l.line);
    w.uvar(l.column);
  }
}

function readLines(r: Reader): SourceLineRange[] {
  const len = r.uvar();
  const out: SourceLineRange[] = [];
  for (let i = 0; i < len; i++) {
    const offset = r.uvar();
    const byteLength = r.uvar();
    const file = r.str();
    const line = r.uvar();
    const column = r.uvar();
    out.push({ offset, byteLength, file, line, column });
  }
  return out;
}

// --- AArch64 NativeModule ---

function writeRecordDescriptor(w: Writer, rec: NativeRecordDescriptor): void {
  w.uvar(rec.record);
  w.uvar(rec.offset);
  w.uvar(rec.byteLength);
  writeNumberArray(w, rec.referenceOffsets);
  writeNumberArray(w, rec.generalOffsets);
}

function readRecordDescriptor(r: Reader): NativeRecordDescriptor {
  const record = r.uvar();
  const offset = r.uvar();
  const byteLength = r.uvar();
  const referenceOffsets = readNumberArray(r);
  const generalOffsets = readNumberArray(r);
  return { record, offset, byteLength, referenceOffsets, generalOffsets };
}

function writeNativeModule(w: Writer, mod: NativeModule): boolean {
  if (mod.operationRanges !== undefined) return false;
  for (const fn of mod.functions) {
    if (fn !== undefined && fn.debug !== undefined) return false;
  }

  const startupCalls = mod.startupCalls;
  const formHints = mod.formHints;
  const managedReferences = mod.managedReferences;
  const fnDescImport = mod.functionDescriptorImport;
  const fnDesc = mod.functionDescriptor;
  const callbackThunks = mod.callbackThunks;

  let flags = 0;
  if (mod.linearAllocation !== undefined)
    flags |= mod.linearAllocation ? 1 | 2 : 1;
  if (mod.generationalBarriers !== undefined)
    flags |= mod.generationalBarriers ? 4 | 8 : 4;
  if (mod.linkage === "unresolved-managed") flags |= 16;
  if (startupCalls !== undefined) flags |= 32;
  if (formHints !== undefined) flags |= 64;
  if (managedReferences !== undefined) flags |= 128;
  w.u8(flags);

  if (startupCalls !== undefined) {
    w.uvar(startupCalls.length);
    for (const call of startupCalls) {
      if (call === undefined) throw "compiled-codec: startup call invariant";
      w.uvar(call.offset);
      const tIdx = startupTargets.indexOf(call.target);
      if (tIdx < 0) throw "compiled-codec: invalid startup target";
      w.u8(tIdx | (call.far === true ? 0x80 : 0));
    }
  }

  if (formHints !== undefined) {
    const h = formHints;
    const farBranches = h.farBranches;
    const hFar = h.far;
    let hFlags = h.calls ? 1 : 0;
    if (farBranches !== undefined) hFlags |= 2;
    if (hFar !== undefined) hFlags |= hFar ? 4 | 8 : 4;
    w.u8(hFlags);
    writeStringArray(w, h.longBranches);
    writeStringArray(w, h.islands);
    writeStringArray(w, h.longAddresses);
    if (farBranches !== undefined) writeStringArray(w, farBranches);
  }

  w.uvar(mod.sourceRanges.length);
  for (const sr of mod.sourceRanges) {
    if (sr === undefined) throw "compiled-codec: source range invariant";
    w.uvar(sr.function);
    w.uvar(sr.start);
    w.uvar(sr.end);
    w.uvar(sr.offset);
    w.uvar(sr.byteLength);
  }

  w.uvar(mod.imports.length);
  for (const imp of mod.imports) {
    if (imp === undefined) throw "compiled-codec: import ref invariant";
    w.uvar(imp.offset);
    w.u8(imp.rd);
    w.u8(imp.scratch);
    w.bool(imp.far === true);
    w.str(imp.target.name);
  }

  w.uvar(mod.managedImports.length);
  for (const mi of mod.managedImports) {
    if (mi === undefined) throw "compiled-codec: managed import invariant";
    writeManagedPointerImport(w, mi);
  }

  if (managedReferences !== undefined) {
    w.uvar(managedReferences.length);
    for (const ref of managedReferences) {
      if (ref === undefined) throw "compiled-codec: managed ref invariant";
      w.uvar(ref.offset);
      w.u8(ref.rd | (ref.compact === true ? 0x80 : 0));
      w.uvar(ref.import);
    }
  }

  if (fnDescImport === undefined) {
    w.u8(0);
  } else {
    w.u8(1);
    writeManagedPointerImport(w, fnDescImport);
  }

  w.uvar(mod.signatures.length);
  for (const sig of mod.signatures) {
    if (sig === undefined) throw "compiled-codec: sig descriptor invariant";
    const sigIdentity = sig.identity;
    if (sigIdentity === undefined) {
      w.u8(0);
    } else {
      w.u8(1);
      w.str(sigIdentity.name);
      w.str(sigIdentity.contract);
    }
    writeNumberArray(w, sig.functions);
    w.uvar(sig.offset);
    w.uvar(sig.byteLength);
    w.uvar(sig.parameters.length);
    for (const p of sig.parameters) {
      if (p === undefined) throw "compiled-codec: sig param invariant";
      writeScalarType(w, p);
    }
    writeReturnType(w, sig.returnType);
  }

  if (fnDesc === undefined) {
    w.u8(0);
  } else {
    w.u8(1);
    writeRecordDescriptor(w, fnDesc);
  }

  w.uvar(mod.records.length);
  for (const rec of mod.records) {
    if (rec === undefined) throw "compiled-codec: record descriptor invariant";
    writeRecordDescriptor(w, rec);
  }

  w.uvar(mod.stackMaps.length);
  for (const sm of mod.stackMaps) {
    if (sm === undefined) throw "compiled-codec: stack map invariant";
    w.uvar(sm.codeOffset);
    w.uvar(sm.codeLength);
    w.uvar(sm.tableOffset);
    w.uvar(sm.byteLength);
    w.uvar(sm.entries);
  }

  w.uvar(mod.strings.length);
  for (const st of mod.strings) {
    if (st === undefined) throw "compiled-codec: string literal invariant";
    w.utf16(st.value);
    w.uvar(st.offset);
    w.uvar(st.byteLength);
  }

  w.uvar(mod.cellHelpers.length);
  for (const ch of mod.cellHelpers) {
    if (ch === undefined) throw "compiled-codec: cell helper invariant";
    const opIdx = cellOps.indexOf(ch.access.operation);
    if (opIdx < 0) throw "compiled-codec: invalid cell op";
    w.u8(opIdx | (ch.access.mutable ? 0x80 : 0));
    w.uvar(ch.access.stateOffset);
    w.uvar(ch.access.valueOffset);
    w.uvar(ch.access.byteLength);
    w.uvar(ch.offset);
    w.uvar(ch.byteLength);
  }

  w.uvar(mod.helpers.length);
  for (const h of mod.helpers) {
    if (h === undefined) throw "compiled-codec: helper invariant";
    const kIdx = leafHelperKinds.indexOf(h.kind);
    if (kIdx < 0) throw "compiled-codec: unknown leaf helper kind";
    w.u8(kIdx);
    w.uvar(h.offset);
    w.uvar(h.byteLength);
  }

  w.raw(mod.code);

  w.uvar(mod.functions.length);
  for (const fn of mod.functions) {
    if (fn === undefined) throw "compiled-codec: native fn invariant";
    const df = fn.debugFrame;
    const unwind = fn.unwind;
    const frameRoots = fn.frameRoots;
    let fnFlags = fn.exported ? 1 : 0;
    if (fn.import === true) fnFlags |= 2;
    if (df !== undefined) fnFlags |= 4;
    if (unwind !== undefined) fnFlags |= 8;
    if (frameRoots !== undefined) fnFlags |= 16;
    w.u8(fnFlags);
    w.uvar(fn.id);
    w.str(fn.name);
    w.uvar(fn.offset);
    w.uvar(fn.byteLength);
    w.uvar(fn.frameBytes);
    w.uvar(fn.signature.stackBytes);
    w.uvar(fn.signature.parameters.length);
    for (const p of fn.signature.parameters) {
      if (p === undefined) throw "compiled-codec: fn param loc invariant";
      const kIdx = paramKinds.indexOf(p.kind);
      if (kIdx < 0) throw "compiled-codec: invalid param kind";
      w.u8(kIdx);
      w.uvar(p.index);
    }
    if (df !== undefined) {
      w.uvar(df.register);
      w.ivar(df.contextOffset);
      w.ivar(df.resultOffset);
      w.uvar(df.ranges.length);
      for (const rng of df.ranges) {
        if (rng === undefined) throw "compiled-codec: debug frame range";
        w.uvar(rng.offset);
        w.uvar(rng.byteLength);
      }
    }
    if (unwind !== undefined) writeUnwindRule(w, unwind);
    if (frameRoots !== undefined) {
      writeNumberArray(w, frameRoots.references);
      writeNumberArray(w, frameRoots.generals);
    }
  }

  if (callbackThunks === undefined) {
    w.u8(0);
  } else {
    w.u8(1);
    const ct = callbackThunks;
    w.uvar(ct.offset);
    w.uvar(ct.byteLength);
    w.uvar(ct.thunks.length);
    for (const t of ct.thunks) {
      if (t === undefined) throw "compiled-codec: callback thunk invariant";
      w.uvar(t.slot);
      w.uvar(t.offset);
    }
  }
  const errorDescriptors = mod.errorDescriptors;
  if (errorDescriptors === undefined) {
    w.u8(0);
  } else {
    w.u8(errorDescriptors.length);
    for (const offset of errorDescriptors) {
      if (offset === undefined) throw "compiled-codec: error descriptor";
      w.uvar(offset < 0 ? 0 : offset + 1);
    }
  }
  return true;
}

function readNativeModule(r: Reader): NativeModule {
  const flags = r.u8();
  const linearAllocation = (flags & 1) !== 0 ? (flags & 2) !== 0 : undefined;
  const generationalBarriers =
    (flags & 4) !== 0 ? (flags & 8) !== 0 : undefined;
  const linkage: NativeModule["linkage"] =
    (flags & 16) !== 0 ? "unresolved-managed" : "local";

  let startupCalls: NativeStartupCall[] | undefined;
  if ((flags & 32) !== 0) {
    const len = r.uvar();
    startupCalls = [];
    for (let i = 0; i < len; i++) {
      const offset = r.uvar();
      const raw = r.u8();
      const target = startupTargets[raw & 0x7f];
      if (target === undefined) throw "compiled-codec: invalid startup target";
      const far = (raw & 0x80) !== 0;
      startupCalls.push(
        far ? { offset, target, far: true } : { offset, target },
      );
    }
  }

  let formHints: EmissionFormHints | undefined;
  if ((flags & 64) !== 0) {
    const hFlags = r.u8();
    const calls = (hFlags & 1) !== 0;
    const longBranches = readStringArray(r);
    const islands = readStringArray(r);
    const longAddresses = readStringArray(r);
    let hints: EmissionFormHints = {
      calls,
      longBranches,
      islands,
      longAddresses,
    };
    if ((hFlags & 2) !== 0)
      hints = { ...hints, farBranches: readStringArray(r) };
    if ((hFlags & 4) !== 0) hints = { ...hints, far: (hFlags & 8) !== 0 };
    formHints = hints;
  }

  const srLen = r.uvar();
  const sourceRanges: NativeSourceRange[] = [];
  for (let i = 0; i < srLen; i++) {
    const fnId = r.uvar();
    const start = r.uvar();
    const end = r.uvar();
    const offset = r.uvar();
    const byteLength = r.uvar();
    sourceRanges.push({ function: fnId, start, end, offset, byteLength });
  }

  const impLen = r.uvar();
  const imports: NativeImportReference[] = [];
  for (let i = 0; i < impLen; i++) {
    const offset = r.uvar();
    const rd = r.u8();
    const scratch = r.u8();
    const far = r.bool();
    const name = r.str();
    const target: { readonly kind: "import"; readonly name: string } = {
      kind: "import",
      name,
    };
    imports.push(
      far
        ? { offset, rd, scratch, target, far: true }
        : { offset, rd, scratch, target },
    );
  }

  const miLen = r.uvar();
  const managedImports: NativeManagedPointerImport[] = [];
  for (let i = 0; i < miLen; i++)
    managedImports.push(readManagedPointerImport(r));

  let managedReferences: NativeManagedAddressReference[] | undefined;
  if ((flags & 128) !== 0) {
    const mrLen = r.uvar();
    managedReferences = [];
    for (let i = 0; i < mrLen; i++) {
      const offset = r.uvar();
      const rawRd = r.u8();
      const rd = rawRd & 0x7f;
      const compact = (rawRd & 0x80) !== 0;
      const impIndex = r.uvar();
      managedReferences.push(
        compact
          ? { offset, rd, import: impIndex, compact: true }
          : { offset, rd, import: impIndex },
      );
    }
  }

  const functionDescriptorImport =
    r.u8() === 1 ? readManagedPointerImport(r) : undefined;

  const sigLen = r.uvar();
  const signatures: NativeSignatureDescriptor[] = [];
  for (let i = 0; i < sigLen; i++) {
    let identity: ManagedIdentityImport | undefined;
    if (r.u8() === 1) {
      const iname = r.str();
      const contract = r.str();
      identity = { name: iname, contract };
    }
    const functions = readNumberArray(r);
    const offset = r.uvar();
    const byteLength = r.uvar();
    const pLen = r.uvar();
    const parameters: ScalarType[] = [];
    for (let k = 0; k < pLen; k++) parameters.push(readScalarType(r));
    const returnType = readReturnType(r);
    let sig: NativeSignatureDescriptor = {
      version: 1,
      functions,
      offset,
      byteLength,
      parameters,
      returnType,
    };
    if (identity !== undefined) sig = { ...sig, identity };
    signatures.push(sig);
  }

  const functionDescriptor = r.u8() === 1 ? readRecordDescriptor(r) : undefined;

  const recLen = r.uvar();
  const records: NativeRecordDescriptor[] = [];
  for (let i = 0; i < recLen; i++) records.push(readRecordDescriptor(r));

  const smLen = r.uvar();
  const stackMaps: NativeStackMapTable[] = [];
  for (let i = 0; i < smLen; i++) {
    const codeOffset = r.uvar();
    const codeLength = r.uvar();
    const tableOffset = r.uvar();
    const byteLength = r.uvar();
    const entries = r.uvar();
    stackMaps.push({
      codeOffset,
      codeLength,
      tableOffset,
      byteLength,
      entries,
    });
  }

  const strLen = r.uvar();
  const strings: NativeStringLiteral[] = [];
  for (let i = 0; i < strLen; i++) {
    const value = r.utf16();
    const offset = r.uvar();
    const byteLength = r.uvar();
    strings.push({ value, offset, byteLength });
  }

  const chLen = r.uvar();
  const cellHelpers: NativeCellHelper[] = [];
  for (let i = 0; i < chLen; i++) {
    const rawOp = r.u8();
    const operation = cellOps[rawOp & 0x7f];
    if (operation === undefined) throw "compiled-codec: invalid cell op";
    const mutable = (rawOp & 0x80) !== 0;
    const stateOffset = r.uvar();
    const valueOffset = r.uvar();
    const accessBytes = r.uvar();
    const offset = r.uvar();
    const byteLength = r.uvar();
    cellHelpers.push({
      access: {
        operation,
        stateOffset,
        valueOffset,
        byteLength: accessBytes,
        mutable,
      },
      offset,
      byteLength,
    });
  }

  const hLen = r.uvar();
  const helpers: NativeHelper[] = [];
  for (let i = 0; i < hLen; i++) {
    const kind = leafHelperKinds[r.u8()];
    if (kind === undefined) throw "compiled-codec: invalid leaf helper kind";
    const offset = r.uvar();
    const byteLength = r.uvar();
    helpers.push({ kind, offset, byteLength });
  }

  const code = r.raw();

  const fnLen = r.uvar();
  const functions: NativeFunction[] = [];
  for (let i = 0; i < fnLen; i++) {
    const fnFlags = r.u8();
    const exported = (fnFlags & 1) !== 0;
    const isImport = (fnFlags & 2) !== 0;
    const id = r.uvar();
    const name = r.str();
    const offset = r.uvar();
    const byteLength = r.uvar();
    const frameBytes = r.uvar();
    const stackBytes = r.uvar();
    const pLen = r.uvar();
    const parameters: ParameterLocation[] = [];
    for (let k = 0; k < pLen; k++) {
      const kind = paramKinds[r.u8()];
      if (kind === undefined) throw "compiled-codec: invalid param kind";
      const index = r.uvar();
      parameters.push({ kind, index });
    }
    const signature: SignatureLayout = { parameters, stackBytes };
    let fn: NativeFunction = {
      id,
      name,
      exported,
      offset,
      byteLength,
      frameBytes,
      signature,
    };
    if (isImport) fn = { ...fn, import: true };
    if ((fnFlags & 4) !== 0) {
      const register = r.uvar();
      const contextOffset = r.ivar();
      const resultOffset = r.ivar();
      const rngLen = r.uvar();
      const ranges: { readonly offset: number; readonly byteLength: number }[] =
        [];
      for (let j = 0; j < rngLen; j++) {
        const ro = r.uvar();
        const rl = r.uvar();
        ranges.push({ offset: ro, byteLength: rl });
      }
      const debugFrame: NativeDebugFrame = {
        register,
        contextOffset,
        resultOffset,
        ranges,
      };
      fn = { ...fn, debugFrame };
    }
    if ((fnFlags & 8) !== 0) fn = { ...fn, unwind: readUnwindRule(r) };
    if ((fnFlags & 16) !== 0) {
      const references = readNumberArray(r);
      const generals = readNumberArray(r);
      const frameRoots: NativeFrameRoots = { references, generals };
      fn = { ...fn, frameRoots };
    }
    functions.push(fn);
  }

  let callbackThunks: NativeModule["callbackThunks"];
  if (r.u8() === 1) {
    const offset = r.uvar();
    const byteLength = r.uvar();
    const tLen = r.uvar();
    const thunks: { readonly slot: number; readonly offset: number }[] = [];
    for (let i = 0; i < tLen; i++) {
      const slot = r.uvar();
      const to = r.uvar();
      thunks.push({ slot, offset: to });
    }
    callbackThunks = { offset, byteLength, thunks };
  }

  let errorDescriptors: number[] | undefined;
  const errDescLen = r.u8();
  if (errDescLen > 0) {
    errorDescriptors = [];
    for (let i = 0; i < errDescLen; i++) {
      const encoded = r.uvar();
      errorDescriptors.push(encoded === 0 ? -1 : encoded - 1);
    }
  }

  let mod: NativeModule = {
    sourceRanges,
    imports,
    linkage,
    managedImports,
    functionDescriptorImport,
    signatures,
    functionDescriptor,
    records,
    stackMaps,
    strings,
    cellHelpers,
    helpers,
    code,
    functions,
  };
  if (startupCalls !== undefined) mod = { ...mod, startupCalls };
  if (formHints !== undefined) mod = { ...mod, formHints };
  if (linearAllocation !== undefined) mod = { ...mod, linearAllocation };
  if (generationalBarriers !== undefined)
    mod = { ...mod, generationalBarriers };
  if (managedReferences !== undefined) mod = { ...mod, managedReferences };
  if (callbackThunks !== undefined) mod = { ...mod, callbackThunks };
  if (errorDescriptors !== undefined) mod = { ...mod, errorDescriptors };
  return mod;
}

// --- AArch64 CompiledProgram ---

function writeCompiledProgram(w: Writer, prog: CompiledProgram): boolean {
  if (
    prog.debugFunctions !== undefined ||
    prog.debugRecords !== undefined ||
    prog.general !== undefined
  )
    return false;
  if (!writeNativeModule(w, prog.native)) return false;

  const serviceIdentities = prog.serviceIdentities;
  if (serviceIdentities === undefined) {
    w.uvar(0);
  } else {
    w.uvar(serviceIdentities.length + 1);
    for (const s of serviceIdentities) {
      if (s === undefined) throw "compiled-codec: service identity invariant";
      writeServiceBinding(w, s);
    }
  }
  writePublishedSurfaces(w, prog.managedSurfaces);
  writeLines(w, prog.lines);

  w.uvar(prog.symbols.length);
  for (const sym of prog.symbols) {
    if (sym === undefined) throw "compiled-codec: symbol invariant";
    w.str(sym.name);
    w.uvar(sym.offset);
    w.uvar(sym.byteLength);
  }
  w.uvar(prog.initializer);
  w.optUvar(prog.entry);
  writeStringArray(w, prog.exports);
  return true;
}

function readCompiledProgram(r: Reader): CompiledProgram {
  const native = readNativeModule(r);
  const siCount = r.uvar();
  let serviceIdentities: NativeServiceBinding[] | undefined;
  if (siCount > 0) {
    serviceIdentities = [];
    for (let i = 0; i < siCount - 1; i++)
      serviceIdentities.push(readServiceBinding(r));
  }
  const managedSurfaces = readPublishedSurfaces(r);
  const lines = readLines(r);
  const symLen = r.uvar();
  const symbols: {
    readonly byteLength: number;
    readonly name: string;
    readonly offset: number;
  }[] = [];
  for (let i = 0; i < symLen; i++) {
    const name = r.str();
    const offset = r.uvar();
    const byteLength = r.uvar();
    symbols.push({ name, offset, byteLength });
  }
  const initializer = r.uvar();
  const entry = r.optUvar();
  const exports = readStringArray(r);

  let prog: CompiledProgram = {
    optimization: [],
    lines,
    symbols,
    native,
    initializer,
    entry,
    exports,
  };
  if (serviceIdentities !== undefined) prog = { ...prog, serviceIdentities };
  if (managedSurfaces !== undefined) prog = { ...prog, managedSurfaces };
  return prog;
}

// --- x86-64 X64Module ---

function writeRelativeFixup(w: Writer, fixup: RelativeFixup): void {
  w.str(fixup.ref.label);
  w.uvar(fixup.fieldOffset);
  w.u8(fixup.byteLength === 8 ? 1 : 0);
  w.uvar(fixup.nextOffset);
}

function readRelativeFixup(r: Reader): RelativeFixup {
  const lbl = r.str();
  const fieldOffset = r.uvar();
  const byteLength: 4 | 8 = r.u8() === 1 ? 8 : 4;
  const nextOffset = r.uvar();
  return {
    ref: { kind: "label", label: lbl },
    fieldOffset,
    byteLength,
    nextOffset,
  };
}

function writeX64Module(w: Writer, mod: X64Module): boolean {
  if (mod.codePlan !== undefined) return false;

  const relativeFixups = mod.relativeFixups;
  const liveSlotOffset = mod.liveSlotOffset;
  const jitDebug = mod.jitDebug;
  const fnDesc = mod.functionDescriptor;
  const callbackKeyOffset = mod.callbackKeyOffset;

  let flags = 0;
  if (mod.far) flags |= 1;
  if (mod.linearAllocation) flags |= 2;
  if (mod.generationalBarriers) flags |= 4;
  if (relativeFixups !== undefined) flags |= 8;
  if (liveSlotOffset !== undefined) flags |= 16;
  if (jitDebug !== undefined) flags |= 32;
  if (fnDesc !== undefined) flags |= 64;
  if (callbackKeyOffset !== undefined) flags |= 128;
  w.u8(flags);

  w.raw(mod.code);
  w.raw(mod.data);

  w.uvar(mod.addressFixups.length);
  for (const af of mod.addressFixups) {
    if (af === undefined) throw "compiled-codec: address fixup invariant";
    w.uvar(af.offset);
    w.uvar(af.byteLength);
    w.uvar(af.alignment);
    const target = af.target;
    if (target.kind === "data") {
      w.u8(0);
      w.uvar(target.offset);
    } else {
      w.u8(1);
      w.str(target.name);
    }
  }

  if (relativeFixups !== undefined) {
    w.uvar(relativeFixups.length);
    for (const rf of relativeFixups) {
      if (rf === undefined) throw "compiled-codec: relative fixup invariant";
      writeRelativeFixup(w, rf);
    }
  }

  w.uvar(mod.functions.length);
  for (const fn of mod.functions) {
    if (fn === undefined) throw "compiled-codec: x64 fn invariant";
    const frame = fn.frame;
    let fnFlags = fn.import === true ? 1 : 0;
    if (frame !== undefined) fnFlags |= 2;
    w.u8(fnFlags);
    w.uvar(fn.id);
    w.str(fn.name);
    w.uvar(fn.offset);
    w.uvar(fn.byteLength);
    if (frame !== undefined) {
      w.uvar(frame.offset);
      w.uvar(frame.byteLength);
      w.uvar(frame.parameters.length);
      for (const p of frame.parameters) {
        if (p === undefined) throw "compiled-codec: x64 param invariant";
        w.str(p.name);
        w.u8(p.type === "boolean" ? 1 : 0);
        w.ivar(p.frameOffset);
        w.uvar(p.start);
        w.uvar(p.end);
      }
    }
  }

  writeStringArray(w, mod.imports);

  w.uvar(mod.hostedThreadFixups.length);
  for (const hf of mod.hostedThreadFixups) {
    if (hf === undefined) throw "compiled-codec: thread fixup invariant";
    writeRelativeFixup(w, hf);
  }

  w.uvar(mod.managedImports.length);
  for (const mi of mod.managedImports) {
    if (mi === undefined) throw "compiled-codec: x64 managed import";
    writeManagedPointerImport(w, mi);
  }

  w.uvar(mod.managedFixups.length);
  for (const mf of mod.managedFixups) {
    if (mf === undefined) throw "compiled-codec: x64 managed fixup";
    writeRelativeFixup(w, mf.fixup);
    w.uvar(mf.import);
  }

  if (liveSlotOffset !== undefined) w.uvar(liveSlotOffset);
  if (jitDebug !== undefined) {
    w.uvar(jitDebug.descriptorOffset);
    w.uvar(jitDebug.registerOffset);
  }

  w.uvar(mod.signatures.length);
  for (const sig of mod.signatures) {
    if (sig === undefined) throw "compiled-codec: x64 sig invariant";
    writeNumberArray(w, sig.functions);
    w.uvar(sig.offset);
    w.uvar(sig.parameters.length);
    for (const p of sig.parameters) {
      if (p === undefined) throw "compiled-codec: x64 sig param";
      writeScalarType(w, p);
    }
    writeReturnType(w, sig.returnType);
  }

  w.uvar(mod.records.length);
  for (const rec of mod.records) {
    if (rec === undefined) throw "compiled-codec: x64 rec invariant";
    w.uvar(rec.record);
    w.uvar(rec.offset);
  }

  if (fnDesc !== undefined) {
    w.uvar(fnDesc.record);
    w.uvar(fnDesc.offset);
  }

  w.uvar(mod.unwind.length);
  for (const u of mod.unwind) {
    if (u === undefined) throw "compiled-codec: x64 unwind invariant";
    w.uvar(u.offset);
    w.uvar(u.byteLength);
    writeUnwindRule(w, u.rule);
  }

  w.uvar(mod.sourceRanges.length);
  for (const sr of mod.sourceRanges) {
    if (sr === undefined) throw "compiled-codec: x64 source range";
    w.uvar(sr.start);
    w.uvar(sr.end);
    w.uvar(sr.offset);
    w.uvar(sr.byteLength);
  }

  w.uvar(mod.probes.length);
  for (const pr of mod.probes) {
    if (pr === undefined) throw "compiled-codec: x64 probe invariant";
    w.str(pr.provider);
    w.str(pr.name);
    w.uvar(pr.offset);
    w.str(pr.arguments);
  }

  if (callbackKeyOffset !== undefined) w.uvar(callbackKeyOffset);

  w.uvar(mod.stackMaps.length);
  for (const sm of mod.stackMaps) {
    if (sm === undefined) throw "compiled-codec: x64 stack map";
    w.uvar(sm.codeOffset);
    w.uvar(sm.codeLength);
    w.uvar(sm.tableOffset);
  }
  const errorDescriptors = mod.errorDescriptors;
  if (errorDescriptors === undefined) {
    w.u8(0);
  } else {
    w.u8(errorDescriptors.length);
    for (const offset of errorDescriptors) {
      if (offset === undefined) throw "compiled-codec: x64 error descriptor";
      w.uvar(offset < 0 ? 0 : offset + 1);
    }
  }
  return true;
}

function readX64Module(r: Reader): X64Module {
  const flags = r.u8();
  const far = (flags & 1) !== 0;
  const linearAllocation = (flags & 2) !== 0;
  const generationalBarriers = (flags & 4) !== 0;

  const code = r.raw();
  const data = r.raw();

  const afLen = r.uvar();
  const addressFixups: ImageAddressReference[] = [];
  for (let i = 0; i < afLen; i++) {
    const offset = r.uvar();
    const byteLength = r.uvar();
    const alignment = r.uvar();
    const tKind = r.u8();
    const target: ImageAddressTarget =
      tKind === 0
        ? { kind: "data", offset: r.uvar() }
        : { kind: "import", name: r.str() };
    addressFixups.push({ offset, byteLength, alignment, target });
  }

  let relativeFixups: RelativeFixup[] | undefined;
  if ((flags & 8) !== 0) {
    const rfLen = r.uvar();
    relativeFixups = [];
    for (let i = 0; i < rfLen; i++) relativeFixups.push(readRelativeFixup(r));
  }

  const fnLen = r.uvar();
  const functions: X64Function[] = [];
  for (let i = 0; i < fnLen; i++) {
    const fnFlags = r.u8();
    const id = r.uvar();
    const name = r.str();
    const offset = r.uvar();
    const byteLength = r.uvar();
    let fn: X64Function = { id, name, offset, byteLength };
    if ((fnFlags & 1) !== 0) fn = { ...fn, import: true };
    if ((fnFlags & 2) !== 0) {
      const fOffset = r.uvar();
      const fLen = r.uvar();
      const pLen = r.uvar();
      const parameters: {
        readonly name: string;
        readonly type: "number" | "boolean";
        readonly frameOffset: number;
        readonly start: number;
        readonly end: number;
      }[] = [];
      for (let j = 0; j < pLen; j++) {
        const pn = r.str();
        const pt: "number" | "boolean" = r.u8() === 1 ? "boolean" : "number";
        const frameOffset = r.ivar();
        const start = r.uvar();
        const end = r.uvar();
        parameters.push({ name: pn, type: pt, frameOffset, start, end });
      }
      fn = {
        ...fn,
        frame: { offset: fOffset, byteLength: fLen, parameters },
      };
    }
    functions.push(fn);
  }

  const imports = readStringArray(r);

  const hfLen = r.uvar();
  const hostedThreadFixups: RelativeFixup[] = [];
  for (let i = 0; i < hfLen; i++) hostedThreadFixups.push(readRelativeFixup(r));

  const miLen = r.uvar();
  const managedImports: NativeManagedPointerImport[] = [];
  for (let i = 0; i < miLen; i++)
    managedImports.push(readManagedPointerImport(r));

  const mfLen = r.uvar();
  const managedFixups: X64ManagedReference[] = [];
  for (let i = 0; i < mfLen; i++) {
    const fixup = readRelativeFixup(r);
    const imp = r.uvar();
    managedFixups.push({ fixup, import: imp });
  }

  const liveSlotOffset = (flags & 16) !== 0 ? r.uvar() : undefined;
  let jitDebug:
    | { readonly descriptorOffset: number; readonly registerOffset: number }
    | undefined;
  if ((flags & 32) !== 0) {
    const descriptorOffset = r.uvar();
    const registerOffset = r.uvar();
    jitDebug = { descriptorOffset, registerOffset };
  }

  const sigLen = r.uvar();
  const signatures: {
    readonly functions: readonly number[];
    readonly offset: number;
    readonly parameters: readonly ScalarType[];
    readonly returnType: ScalarType | "void";
  }[] = [];
  for (let i = 0; i < sigLen; i++) {
    const fns = readNumberArray(r);
    const offset = r.uvar();
    const pLen = r.uvar();
    const parameters: ScalarType[] = [];
    for (let k = 0; k < pLen; k++) parameters.push(readScalarType(r));
    const returnType = readReturnType(r);
    signatures.push({ functions: fns, offset, parameters, returnType });
  }

  const recLen = r.uvar();
  const records: { readonly record: number; readonly offset: number }[] = [];
  for (let i = 0; i < recLen; i++) {
    const record = r.uvar();
    const offset = r.uvar();
    records.push({ record, offset });
  }

  let functionDescriptor:
    { readonly record: number; readonly offset: number } | undefined;
  if ((flags & 64) !== 0) {
    const record = r.uvar();
    const offset = r.uvar();
    functionDescriptor = { record, offset };
  }

  const uLen = r.uvar();
  const unwind: UnwindRange[] = [];
  for (let i = 0; i < uLen; i++) {
    const offset = r.uvar();
    const byteLength = r.uvar();
    const rule = readUnwindRule(r);
    unwind.push({ offset, byteLength, rule });
  }

  const srLen = r.uvar();
  const sourceRanges: {
    readonly start: number;
    readonly end: number;
    readonly offset: number;
    readonly byteLength: number;
  }[] = [];
  for (let i = 0; i < srLen; i++) {
    const start = r.uvar();
    const end = r.uvar();
    const offset = r.uvar();
    const byteLength = r.uvar();
    sourceRanges.push({ start, end, offset, byteLength });
  }

  const prLen = r.uvar();
  const probes: X64Probe[] = [];
  for (let i = 0; i < prLen; i++) {
    const provider = r.str();
    const name = r.str();
    const offset = r.uvar();
    const args = r.str();
    probes.push({ provider, name, offset, arguments: args });
  }

  const callbackKeyOffset = (flags & 128) !== 0 ? r.uvar() : undefined;

  const smLen = r.uvar();
  const stackMaps: {
    readonly codeOffset: number;
    readonly codeLength: number;
    readonly tableOffset: number;
  }[] = [];
  for (let i = 0; i < smLen; i++) {
    const codeOffset = r.uvar();
    const codeLength = r.uvar();
    const tableOffset = r.uvar();
    stackMaps.push({ codeOffset, codeLength, tableOffset });
  }

  const errDescLen = r.u8();
  let errorDescriptors: number[] | undefined;
  if (errDescLen > 0) {
    errorDescriptors = [];
    for (let i = 0; i < errDescLen; i++) {
      const encoded = r.uvar();
      errorDescriptors.push(encoded === 0 ? -1 : encoded - 1);
    }
  }

  let mod: X64Module = {
    code,
    data,
    addressFixups,
    functions,
    imports,
    hostedThreadFixups,
    far,
    linearAllocation,
    generationalBarriers,
    managedImports,
    managedFixups,
    signatures,
    records,
    unwind,
    sourceRanges,
    probes,
    stackMaps,
  };
  if (relativeFixups !== undefined) mod = { ...mod, relativeFixups };
  if (liveSlotOffset !== undefined) mod = { ...mod, liveSlotOffset };
  if (jitDebug !== undefined) mod = { ...mod, jitDebug };
  if (functionDescriptor !== undefined) mod = { ...mod, functionDescriptor };
  if (errorDescriptors !== undefined) mod = { ...mod, errorDescriptors };
  if (callbackKeyOffset !== undefined) mod = { ...mod, callbackKeyOffset };
  return mod;
}

// --- Public entrypoints ---

export interface StoredCompiledRuntimeUnits {
  readonly allocator: NativeModule;
  readonly allocatorInitializer: number;
  readonly allocate: number;
  readonly environmentBytes: number;
  readonly runtime: CompiledProgram;
  readonly runtimeEntry: number;
}

export interface StoredCompiledMacOSProgram {
  readonly allocator: NativeModule;
  readonly allocatorInitializer: number;
  readonly allocate: number;
  readonly environmentBytes: number;
  readonly runtime: CompiledProgram;
  readonly runtimeEntry: number;
  readonly program: CompiledProgram;
  readonly programEntry: number;
}

export function encodeCompiledRuntimeUnits(
  key: string,
  units: StoredCompiledRuntimeUnits,
): Uint8Array | undefined {
  const w = createWriter(65536);
  w.str(key);
  if (!writeNativeModule(w, units.allocator)) return undefined;
  w.uvar(units.allocatorInitializer);
  w.uvar(units.allocate);
  w.uvar(units.environmentBytes);
  if (!writeCompiledProgram(w, units.runtime)) return undefined;
  w.uvar(units.runtimeEntry);
  return w.finish(kindRuntimeUnits);
}

export function decodeCompiledRuntimeUnits(
  bytes: Uint8Array,
):
  | { readonly key: string; readonly units: StoredCompiledRuntimeUnits }
  | undefined {
  try {
    const r = openReader(bytes, kindRuntimeUnits);
    if (r === undefined) return undefined;
    const key = r.str();
    const allocator = readNativeModule(r);
    const allocatorInitializer = r.uvar();
    const allocate = r.uvar();
    const environmentBytes = r.uvar();
    const runtime = readCompiledProgram(r);
    const runtimeEntry = r.uvar();
    if (!r.atEnd()) return undefined;
    return {
      key,
      units: {
        allocator,
        allocatorInitializer,
        allocate,
        environmentBytes,
        runtime,
        runtimeEntry,
      },
    };
  } catch (_error) {
    return undefined;
  }
}

export function encodeCompiledX64RuntimeUnit(
  key: string,
  unit: CompiledX64RuntimeUnit,
): Uint8Array | undefined {
  const w = createWriter(65536);
  w.str(key);
  if (!writeX64Module(w, unit.native)) return undefined;
  writeLines(w, unit.lines);
  writeStringMap(w, unit.functionNames);
  writeStringMap(w, unit.parameterNames);
  w.uvar(unit.entry);
  return w.finish(kindX64RuntimeUnit);
}

export function decodeCompiledX64RuntimeUnit(
  bytes: Uint8Array,
): { readonly key: string; readonly unit: CompiledX64RuntimeUnit } | undefined {
  try {
    const r = openReader(bytes, kindX64RuntimeUnit);
    if (r === undefined) return undefined;
    const key = r.str();
    const native = readX64Module(r);
    const lines = readLines(r);
    const functionNames = readStringMap(r);
    const parameterNames = readStringMap(r);
    const entry = r.uvar();
    if (!r.atEnd()) return undefined;
    return {
      key,
      unit: { native, lines, functionNames, parameterNames, entry },
    };
  } catch (_error) {
    return undefined;
  }
}

export function encodeCompiledMacOSProgram(
  key: string,
  program: StoredCompiledMacOSProgram,
): Uint8Array | undefined {
  const w = createWriter(262144);
  w.str(key);
  if (!writeNativeModule(w, program.allocator)) return undefined;
  w.uvar(program.allocatorInitializer);
  w.uvar(program.allocate);
  w.uvar(program.environmentBytes);
  if (!writeCompiledProgram(w, program.runtime)) return undefined;
  w.uvar(program.runtimeEntry);
  if (!writeCompiledProgram(w, program.program)) return undefined;
  w.uvar(program.programEntry);
  return w.finish(kindMacOSProgram);
}

export function decodeCompiledMacOSProgram(
  bytes: Uint8Array,
):
  | { readonly key: string; readonly program: StoredCompiledMacOSProgram }
  | undefined {
  try {
    const r = openReader(bytes, kindMacOSProgram);
    if (r === undefined) return undefined;
    const key = r.str();
    const allocator = readNativeModule(r);
    const allocatorInitializer = r.uvar();
    const allocate = r.uvar();
    const environmentBytes = r.uvar();
    const runtime = readCompiledProgram(r);
    const runtimeEntry = r.uvar();
    const program = readCompiledProgram(r);
    const programEntry = r.uvar();
    if (!r.atEnd()) return undefined;
    return {
      key,
      program: {
        allocator,
        allocatorInitializer,
        allocate,
        environmentBytes,
        runtime,
        runtimeEntry,
        program,
        programEntry,
      },
    };
  } catch (_error) {
    return undefined;
  }
}

export function encodeCompiledX64Program(
  key: string,
  compiled: CompiledX64Program,
): Uint8Array | undefined {
  const w = createWriter(262144);
  w.str(key);
  w.bool(compiled.forceFarReach);
  const rt = compiled.runtime;
  if (rt === undefined) {
    w.u8(0);
  } else {
    w.u8(1);
    if (!writeX64Module(w, rt.native)) return undefined;
    writeLines(w, rt.lines);
    writeStringMap(w, rt.functionNames);
    writeStringMap(w, rt.parameterNames);
    w.uvar(rt.entry);
    w.uvar(rt.controlBytes);
    w.uvar(rt.allocationCapacity);
    w.uvar(rt.rootCapacity);
  }
  const prog = compiled.program;
  if (!writeX64Module(w, prog.native)) return undefined;
  writeLines(w, prog.lines);
  writeStringMap(w, prog.functionNames);
  writeStringMap(w, prog.parameterNames);
  w.uvar(prog.serviceIdentities.length);
  for (const s of prog.serviceIdentities) {
    if (s === undefined) throw "compiled-codec: x64 service identity";
    writeServiceBinding(w, s);
  }
  writePublishedSurfaces(w, prog.managedSurfaces);
  w.uvar(prog.invocation);
  const rtIdx = x64ReturnTypes.indexOf(prog.returnType);
  if (rtIdx < 0) throw "compiled-codec: invalid x64 return type";
  w.u8(rtIdx);
  return w.finish(kindX64Program);
}

export function decodeCompiledX64Program(
  bytes: Uint8Array,
): { readonly key: string; readonly program: CompiledX64Program } | undefined {
  try {
    const r = openReader(bytes, kindX64Program);
    if (r === undefined) return undefined;
    const key = r.str();
    const forceFarReach = r.bool();
    let runtime: CompiledX64Runtime | undefined;
    if (r.u8() === 1) {
      const native = readX64Module(r);
      const lines = readLines(r);
      const functionNames = readStringMap(r);
      const parameterNames = readStringMap(r);
      const entry = r.uvar();
      const controlBytes = r.uvar();
      const allocationCapacity = r.uvar();
      const rootCapacity = r.uvar();
      runtime = {
        native,
        lines,
        functionNames,
        parameterNames,
        entry,
        controlBytes,
        allocationCapacity,
        rootCapacity,
      };
    }
    const native = readX64Module(r);
    const lines = readLines(r);
    const functionNames = readStringMap(r);
    const parameterNames = readStringMap(r);
    const siLen = r.uvar();
    const serviceIdentities: NativeServiceBinding[] = [];
    for (let i = 0; i < siLen; i++)
      serviceIdentities.push(readServiceBinding(r));
    const managedSurfaces = readPublishedSurfaces(r);
    const invocation = r.uvar();
    const returnType = x64ReturnTypes[r.u8()];
    if (returnType === undefined)
      throw "compiled-codec: invalid x64 return type";
    if (!r.atEnd()) return undefined;
    let program: CompiledX64HostedProgram = {
      ok: true,
      native,
      lines,
      functionNames,
      parameterNames,
      serviceIdentities,
      invocation,
      returnType,
    };
    if (managedSurfaces !== undefined)
      program = { ...program, managedSurfaces };
    let compiled: CompiledX64Program = {
      arch: "x86_64",
      forceFarReach,
      program,
    };
    if (runtime !== undefined) compiled = { ...compiled, runtime };
    return { key, program: compiled };
  } catch (_error) {
    return undefined;
  }
}

export function decodeCompiledUnitHost(bytes: Uint8Array):
  | {
      readonly key: string;
      readonly compiled: StoredCompiledMacOSProgram | CompiledX64Program;
    }
  | undefined {
  if (bytes.length < 16) return undefined;
  const kind = bytes[9];
  if (kind === kindMacOSProgram) {
    const decoded = decodeCompiledMacOSProgram(bytes);
    if (decoded === undefined) return undefined;
    return { key: decoded.key, compiled: decoded.program };
  }
  if (kind === kindX64Program) {
    const decoded = decodeCompiledX64Program(bytes);
    if (decoded === undefined) return undefined;
    return { key: decoded.key, compiled: decoded.program };
  }
  return undefined;
}
