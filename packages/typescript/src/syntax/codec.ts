import type {
  ArrayBindingPattern,
  Binding,
  BlockStatement,
  CatchClause,
  ClassDefinition,
  ClassElement,
  ExportBinding,
  ExportDeclaration,
  Expression,
  IdentifierParameter,
  ImportBinding,
  ImportDeclaration,
  IndexSignature,
  Module,
  ObjectAssignment,
  ObjectBinding,
  ObjectBindingProperty,
  ObjectProperty,
  Parameter,
  PatternParameter,
  PropertySignature,
  Span,
  Statement,
  SwitchClause,
  TemplateExpression,
  TypeNode,
  TypeParameter,
  TypeParameters,
  VariableBinding,
} from "./model.ts";

const codecMagic0 = 0x54; // 'T'
const codecMagic1 = 0x53; // 'S'
const codecMagic2 = 0x41; // 'A'
const codecMagic3 = 0x31; // '1'

interface ObjectTypeNode extends Span {
  readonly kind: "object";
  readonly properties: readonly PropertySignature[];
  readonly indexSignatures?: readonly IndexSignature[];
  readonly call?: TypeNode;
  readonly construct?: TypeNode;
}
interface FunctionTypeNode extends Span {
  readonly kind: "function";
  readonly abstract?: boolean | undefined;
  readonly typeParameters?: TypeParameters | undefined;
  readonly async?: boolean | undefined;
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode;
  readonly instancePredicate?: TypeNode;
  readonly receiver?: TypeNode;
}
interface TupleTypeNode extends Span {
  readonly kind: "tuple";
  readonly elements: readonly TypeNode[];
  readonly readonly?: boolean;
  readonly variadic?: boolean;
}
interface SatisfiesExpressionNode extends Span {
  readonly kind: "satisfies";
  readonly assertion?: "as" | "non-null" | "instantiation";
  readonly typeArguments?: readonly TypeNode[];
  readonly expression: Expression;
  readonly type: TypeNode;
}
interface QualifiedNameTypeNode extends Span {
  readonly kind: "qualified-name";
  readonly parts: readonly string[];
  readonly arguments?: readonly TypeNode[];
}
interface MappedTypeNode extends Span {
  readonly kind: "mapped";
  readonly parameter: string;
  readonly constraint: TypeNode;
  readonly nameType?: TypeNode;
  readonly type: TypeNode;
  readonly readonly?: "readonly" | "+" | "-";
  readonly optional?: "?" | "+" | "-";
}
interface TypePredicateTypeNode extends Span {
  readonly kind: "type-predicate";
  readonly asserts?: boolean;
  readonly parameter: string;
  readonly type?: TypeNode;
}
interface TypeQueryTypeNode extends Span {
  readonly kind: "type-query";
  readonly parts: readonly string[];
  readonly arguments?: readonly TypeNode[];
}
interface ImportTypeNode extends Span {
  readonly kind: "import-type";
  readonly specifier: string;
  readonly parts?: readonly string[];
  readonly isTypeOf?: boolean;
  readonly arguments?: readonly TypeNode[];
}
interface FieldClassElement extends Span {
  readonly kind: "field";
  readonly key: Expression;
  readonly decorators?: readonly Expression[] | undefined;
  readonly private?: boolean;
  readonly accessibility?: "private" | "protected" | undefined;
  readonly computed: boolean;
  readonly static: boolean;
  readonly ambient?: "abstract" | "declare" | undefined;
  readonly accessor?: boolean | undefined;
  readonly readonly?: boolean | undefined;
  readonly optional?: boolean | undefined;
  readonly definite?: boolean | undefined;
  readonly type: TypeNode | undefined;
  readonly initializer: Expression | undefined;
}
interface MethodClassElement extends Span {
  readonly kind: "method" | "get" | "set";
  readonly key: Expression;
  readonly decorators?: readonly Expression[] | undefined;
  readonly private?: boolean;
  readonly accessibility?: "private" | "protected" | undefined;
  readonly computed: boolean;
  readonly static: boolean;
  readonly ambient?: "abstract" | "declare" | undefined;
  readonly typeParameters?: TypeParameters | undefined;
  readonly sourceStart?: number | undefined;
  readonly async?: boolean | undefined;
  readonly generator?: boolean | undefined;
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode | undefined;
  readonly body: BlockStatement | undefined;
}
interface ArrowExpressionNode extends Span {
  readonly kind: "arrow";
  readonly scriptEntry?: true;
  readonly noLegacyArguments?: true;
  readonly typeParameters?: TypeParameters | undefined;
  readonly async?: boolean | undefined;
  readonly strict?: boolean;
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode | undefined;
  readonly body: Expression | BlockStatement;
}
interface FunctionExpressionNode extends Span {
  readonly kind: "function-expression";
  readonly typeParameters?: TypeParameters | undefined;
  readonly async?: boolean | undefined;
  readonly generator?: boolean | undefined;
  readonly name?: string;
  readonly strict?: boolean;
  readonly receiver?: TypeNode;
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode | undefined;
  readonly body: BlockStatement;
}
interface CallExpressionNode extends Span {
  readonly kind: "call";
  readonly scriptCall?: true;
  readonly scriptTail?: true;
  readonly scriptArgument?: "index" | "count";
  readonly optional?: boolean;
  readonly typeArguments?: readonly TypeNode[];
  readonly callee: Expression;
  readonly arguments: readonly Expression[];
}
interface MemberExpressionNode extends Span {
  readonly kind: "member";
  readonly private?: boolean;
  readonly optional?: boolean;
  readonly object: Expression;
  readonly property: string;
}
interface InterfaceStatementNode extends Span {
  readonly kind: "interface";
  readonly indexSignatures?: readonly IndexSignature[];
  readonly call?: TypeNode;
  readonly construct?: TypeNode;
  readonly typeParameters?: TypeParameters;
  readonly bases?: readonly TypeNode[];
  readonly name: string;
  readonly exported: boolean;
  readonly properties: readonly PropertySignature[];
}
interface VariableStatementNode extends Span {
  readonly kind: "variable";
  readonly mode: "const" | "let" | "var";
  readonly disposal?: "sync" | "async" | undefined;
  readonly exported: boolean;
  readonly declarations: readonly VariableBinding[];
}
interface FunctionStatementNode extends Span {
  readonly kind: "function";
  readonly sourceStart?: number | undefined;
  readonly async?: boolean | undefined;
  readonly generator?: boolean | undefined;
  readonly strict?: boolean;
  readonly typeParameters?: TypeParameters;
  readonly overloads?: readonly Span[] | undefined;
  readonly name: string;
  readonly exported: boolean;
  readonly receiver?: TypeNode;
  readonly parameters: readonly Parameter[];
  readonly returnType: TypeNode | undefined;
  readonly body: Statement;
}
interface ExportDefaultStatementNode extends Span {
  readonly kind: "export-default";
  readonly declaration: boolean;
  readonly overloads?: readonly Span[] | undefined;
  readonly value: Expression;
}
interface ForIterStatementNode extends Span {
  readonly kind: "for-of" | "for-in";
  readonly await?: boolean | undefined;
  readonly disposal?: "sync" | "async" | undefined;
  readonly mode: "const" | "let" | "var";
  readonly binding: VariableBinding;
  readonly iterable: Expression;
  readonly body: Statement;
}

const floatScratch = new Uint8Array(8);
const floatView = new DataView(floatScratch.buffer);

export interface SyntaxBinaryWriter {
  bytes: Uint8Array;
  length: number;
  readonly strings: string[];
  readonly stringIds: Map<string, number>;
}

export interface SyntaxBinaryReader {
  readonly bytes: Uint8Array;
  offset: number;
  readonly strings: readonly string[];
}

export function createSyntaxWriter(
  initialCapacity: number = 16384,
): SyntaxBinaryWriter {
  return {
    bytes: new Uint8Array(initialCapacity < 64 ? 64 : initialCapacity),
    length: 0,
    strings: [],
    stringIds: new Map<string, number>(),
  };
}

function growWriter(writer: SyntaxBinaryWriter, needed: number): void {
  const required = writer.length + needed;
  if (required <= writer.bytes.length) return;
  let nextCapacity = writer.bytes.length * 2;
  while (nextCapacity < required) nextCapacity *= 2;
  const next = new Uint8Array(nextCapacity);
  next.set(writer.bytes.subarray(0, writer.length), 0);
  writer.bytes = next;
}

export function writeByte(writer: SyntaxBinaryWriter, value: number): void {
  growWriter(writer, 1);
  writer.bytes[writer.length] = value & 0xff;
  writer.length++;
}

export function writeBool(writer: SyntaxBinaryWriter, value: boolean): void {
  writeByte(writer, value ? 1 : 0);
}

/** Optional boolean tri-state: 0 = undefined, 1 = false, 2 = true. */
export function writeOptBool(
  writer: SyntaxBinaryWriter,
  value: boolean | undefined,
): void {
  writeByte(writer, value === undefined ? 0 : value ? 2 : 1);
}

/** Unsigned varint for non-negative integers up to 2^53 - 1. */
export function writeUint(writer: SyntaxBinaryWriter, value: number): void {
  let n = Math.floor(value);
  if (n < 0) n = 0;
  growWriter(writer, 9);
  while (n >= 0x80) {
    writer.bytes[writer.length] = (n & 0x7f) | 0x80;
    writer.length++;
    n = Math.floor(n / 128);
  }
  writer.bytes[writer.length] = n & 0x7f;
  writer.length++;
}

export function writeOptUint(
  writer: SyntaxBinaryWriter,
  value: number | undefined,
): void {
  if (value === undefined) {
    writeByte(writer, 0);
    return;
  }
  writeByte(writer, 1);
  writeUint(writer, value);
}

export function writeFloat64(writer: SyntaxBinaryWriter, value: number): void {
  growWriter(writer, 8);
  floatView.setFloat64(0, value, true);
  for (let i = 0; i < 8; i++) {
    writer.bytes[writer.length + i] = floatScratch[i] ?? 0;
  }
  writer.length += 8;
}

export function writeStr(writer: SyntaxBinaryWriter, value: string): void {
  const existing = writer.stringIds.get(value);
  if (existing !== undefined) {
    writeUint(writer, existing);
    return;
  }
  const id = writer.strings.length;
  writer.strings.push(value);
  writer.stringIds.set(value, id);
  writeUint(writer, id);
}

export function writeOptStr(
  writer: SyntaxBinaryWriter,
  value: string | undefined,
): void {
  if (value === undefined) {
    writeByte(writer, 0);
    return;
  }
  writeByte(writer, 1);
  writeStr(writer, value);
}

function writeRawString(writer: SyntaxBinaryWriter, value: string): void {
  const len = value.length;
  let ascii = true;
  for (let i = 0; i < len; i++) {
    if (value.charCodeAt(i) >= 128) {
      ascii = false;
      break;
    }
  }
  if (ascii) {
    writeByte(writer, 0);
    writeUint(writer, len);
    growWriter(writer, len);
    for (let i = 0; i < len; i++) {
      writer.bytes[writer.length + i] = value.charCodeAt(i);
    }
    writer.length += len;
    return;
  }
  writeByte(writer, 1);
  writeUint(writer, len);
  growWriter(writer, len * 2);
  for (let i = 0; i < len; i++) {
    const code = value.charCodeAt(i);
    writer.bytes[writer.length + i * 2] = code & 0xff;
    writer.bytes[writer.length + i * 2 + 1] = (code >>> 8) & 0xff;
  }
  writer.length += len * 2;
}

export function finishSyntaxWriter(writer: SyntaxBinaryWriter): Uint8Array {
  const header = createSyntaxWriter(writer.strings.length * 16 + 64);
  writeByte(header, codecMagic0);
  writeByte(header, codecMagic1);
  writeByte(header, codecMagic2);
  writeByte(header, codecMagic3);
  writeUint(header, writer.strings.length);
  for (let i = 0; i < writer.strings.length; i++) {
    const str = writer.strings[i];
    if (str === undefined) throw "syntax codec string pool invariant";
    writeRawString(header, str);
  }
  const out = new Uint8Array(header.length + writer.length);
  out.set(header.bytes.subarray(0, header.length), 0);
  out.set(writer.bytes.subarray(0, writer.length), header.length);
  return out;
}

export function readByte(reader: SyntaxBinaryReader): number {
  if (reader.offset >= reader.bytes.length) throw "syntax codec unexpected EOF";
  const value = reader.bytes[reader.offset] ?? 0;
  reader.offset++;
  return value;
}

export function readBool(reader: SyntaxBinaryReader): boolean {
  return readByte(reader) !== 0;
}

export function readOptBool(reader: SyntaxBinaryReader): boolean | undefined {
  const tag = readByte(reader);
  if (tag === 0) return undefined;
  return tag === 2;
}

export function readUint(reader: SyntaxBinaryReader): number {
  let result = 0;
  let multiplier = 1;
  while (true) {
    const b = readByte(reader);
    result += (b & 0x7f) * multiplier;
    if ((b & 0x80) === 0) return result;
    multiplier *= 128;
  }
}

export function readOptUint(reader: SyntaxBinaryReader): number | undefined {
  if (readByte(reader) === 0) return undefined;
  return readUint(reader);
}

export function readFloat64(reader: SyntaxBinaryReader): number {
  if (reader.offset + 8 > reader.bytes.length)
    throw "syntax codec unexpected EOF";
  for (let i = 0; i < 8; i++) {
    floatScratch[i] = reader.bytes[reader.offset + i] ?? 0;
  }
  reader.offset += 8;
  return floatView.getFloat64(0, true);
}

export function readStr(reader: SyntaxBinaryReader): string {
  const id = readUint(reader);
  const str = reader.strings[id];
  if (str === undefined) throw "syntax codec string id out of range";
  return str;
}

export function readOptStr(reader: SyntaxBinaryReader): string | undefined {
  if (readByte(reader) === 0) return undefined;
  return readStr(reader);
}

function readRawString(reader: SyntaxBinaryReader): string {
  const encoding = readByte(reader);
  const len = readUint(reader);
  if (encoding === 0) {
    if (reader.offset + len > reader.bytes.length)
      throw "syntax codec unexpected EOF";
    const codes: string[] = [];
    const end = reader.offset + len;
    let pos = reader.offset;
    while (pos < end) {
      const chunkEnd = pos + 1024 < end ? pos + 1024 : end;
      let chunk = "";
      for (let i = pos; i < chunkEnd; i++) {
        chunk += String.fromCharCode(reader.bytes[i] ?? 0);
      }
      codes.push(chunk);
      pos = chunkEnd;
    }
    reader.offset = end;
    return codes.length === 1 ? (codes[0] ?? "") : codes.join("");
  }
  if (reader.offset + len * 2 > reader.bytes.length)
    throw "syntax codec unexpected EOF";
  const parts: string[] = [];
  let pos = reader.offset;
  let remaining = len;
  while (remaining > 0) {
    const count = remaining > 1024 ? 1024 : remaining;
    let chunk = "";
    for (let i = 0; i < count; i++) {
      const lo = reader.bytes[pos + i * 2] ?? 0;
      const hi = reader.bytes[pos + i * 2 + 1] ?? 0;
      chunk += String.fromCharCode(lo | (hi << 8));
    }
    parts.push(chunk);
    pos += count * 2;
    remaining -= count;
  }
  reader.offset = pos;
  return parts.length === 1 ? (parts[0] ?? "") : parts.join("");
}

export function createSyntaxReader(bytes: Uint8Array): SyntaxBinaryReader {
  const reader: SyntaxBinaryReader = { bytes, offset: 0, strings: [] };
  if (
    bytes.length < 4 ||
    bytes[0] !== codecMagic0 ||
    bytes[1] !== codecMagic1 ||
    bytes[2] !== codecMagic2 ||
    bytes[3] !== codecMagic3
  )
    throw "syntax codec invalid header";
  reader.offset = 4;
  const count = readUint(reader);
  const strings: string[] = [];
  for (let i = 0; i < count; i++) {
    strings.push(readRawString(reader));
  }
  return { bytes, offset: reader.offset, strings };
}

function writeSpan(w: SyntaxBinaryWriter, span: Span): void {
  writeUint(w, span.start);
  writeUint(w, span.end);
  writeOptUint(w, span.nodeHash);
}

function readSpan(r: SyntaxBinaryReader): Span {
  const start = readUint(r);
  const end = readUint(r);
  const nodeHash = readOptUint(r);
  return nodeHash === undefined ? { start, end } : { start, end, nodeHash };
}

function writeIndexSignature(w: SyntaxBinaryWriter, sig: IndexSignature): void {
  writeSpan(w, sig);
  writeStr(w, sig.name);
  writeTypeNode(w, sig.keyType);
  writeTypeNode(w, sig.valueType);
  writeBool(w, sig.readonly);
}

function readIndexSignature(r: SyntaxBinaryReader): IndexSignature {
  const span = readSpan(r);
  const name = readStr(r);
  const keyType = readTypeNode(r);
  const valueType = readTypeNode(r);
  const readonly = readBool(r);
  return { ...span, name, keyType, valueType, readonly };
}

function writeOptSpanList(
  w: SyntaxBinaryWriter,
  spans: readonly Span[] | undefined,
): void {
  if (spans === undefined) {
    writeByte(w, 0);
    return;
  }
  writeByte(w, 1);
  writeUint(w, spans.length);
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (s === undefined) throw "syntax codec span list invariant";
    writeSpan(w, s);
  }
}

function readOptSpanList(r: SyntaxBinaryReader): Span[] | undefined {
  if (readByte(r) === 0) return undefined;
  const count = readUint(r);
  const out: Span[] = [];
  for (let i = 0; i < count; i++) out.push(readSpan(r));
  return out;
}

function writePropertySignature(
  w: SyntaxBinaryWriter,
  prop: PropertySignature,
): void {
  writeSpan(w, prop);
  writeOptBool(w, prop.hasInstanceSymbol);
  writeByte(
    w,
    prop.accessor === undefined ? 0 : prop.accessor === "get" ? 1 : 2,
  );
  writeOptBool(w, prop.computed);
  writeOptBool(w, prop.method);
  writeOptBool(w, prop.optional);
  writeStr(w, prop.name);
  writeBool(w, prop.readonly);
  writeTypeNode(w, prop.type);
}

function readPropertySignature(r: SyntaxBinaryReader): PropertySignature {
  const span = readSpan(r);
  const hasInstanceSymbol = readOptBool(r);
  const accessorTag = readByte(r);
  const computed = readOptBool(r);
  const method = readOptBool(r);
  const optional = readOptBool(r);
  const name = readStr(r);
  const readonly = readBool(r);
  const type = readTypeNode(r);
  let out: PropertySignature = { ...span, name, readonly, type };
  if (hasInstanceSymbol !== undefined) out = { ...out, hasInstanceSymbol };
  if (accessorTag === 1) out = { ...out, accessor: "get" };
  else if (accessorTag === 2) out = { ...out, accessor: "set" };
  if (computed !== undefined) out = { ...out, computed };
  if (method !== undefined) out = { ...out, method };
  if (optional !== undefined) out = { ...out, optional };
  return out;
}

function writeTypeParameters(
  w: SyntaxBinaryWriter,
  params: TypeParameters | undefined,
): void {
  if (params === undefined) {
    writeByte(w, 0);
    return;
  }
  writeByte(w, 1);
  writeUint(w, params.length);
  for (let i = 0; i < params.length; i++) {
    const param = params[i];
    if (param === undefined) throw "syntax codec type parameter invariant";
    writeSpan(w, param);
    writeOptBool(w, param.const);
    writeByte(
      w,
      param.variance === undefined
        ? 0
        : param.variance === "in"
          ? 1
          : param.variance === "out"
            ? 2
            : 3,
    );
    writeStr(w, param.name);
    writeOptTypeNode(w, param.constraint);
    writeOptTypeNode(w, param.defaultType);
  }
}

function readTypeParameters(r: SyntaxBinaryReader): TypeParameters | undefined {
  if (readByte(r) === 0) return undefined;
  const count = readUint(r);
  const out: TypeParameter[] = [];
  for (let i = 0; i < count; i++) {
    const span = readSpan(r);
    const isConst = readOptBool(r);
    const varTag = readByte(r);
    const name = readStr(r);
    const constraint = readOptTypeNode(r);
    const defaultType = readOptTypeNode(r);
    let item: TypeParameter = { ...span, name };
    if (isConst !== undefined) item = { ...item, const: isConst };
    if (varTag === 1) item = { ...item, variance: "in" };
    else if (varTag === 2) item = { ...item, variance: "out" };
    else if (varTag === 3) item = { ...item, variance: "in-out" };
    if (constraint !== undefined) item = { ...item, constraint };
    if (defaultType !== undefined) item = { ...item, defaultType };
    out.push(item);
  }
  return out;
}

function writeOptTypeNode(
  w: SyntaxBinaryWriter,
  node: TypeNode | undefined,
): void {
  if (node === undefined) {
    writeByte(w, 0);
    return;
  }
  writeByte(w, 1);
  writeTypeNode(w, node);
}

function readOptTypeNode(r: SyntaxBinaryReader): TypeNode | undefined {
  if (readByte(r) === 0) return undefined;
  return readTypeNode(r);
}

function writeTypeNodeList(
  w: SyntaxBinaryWriter,
  list: readonly TypeNode[],
): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item === undefined) throw "syntax codec type list invariant";
    writeTypeNode(w, item);
  }
}

function readTypeNodeList(r: SyntaxBinaryReader): TypeNode[] {
  const count = readUint(r);
  const out: TypeNode[] = [];
  for (let i = 0; i < count; i++) out.push(readTypeNode(r));
  return out;
}

function writeOptTypeNodeList(
  w: SyntaxBinaryWriter,
  list: readonly TypeNode[] | undefined,
): void {
  if (list === undefined) {
    writeByte(w, 0);
    return;
  }
  writeByte(w, 1);
  writeTypeNodeList(w, list);
}

function readOptTypeNodeList(r: SyntaxBinaryReader): TypeNode[] | undefined {
  if (readByte(r) === 0) return undefined;
  return readTypeNodeList(r);
}

function writeTypeNode(w: SyntaxBinaryWriter, node: TypeNode): void {
  writeSpan(w, node);
  switch (node.kind) {
    case "named":
      writeByte(w, 1);
      writeStr(w, node.name);
      writeOptTypeNodeList(w, node.arguments);
      return;
    case "literal": {
      writeByte(w, 2);
      const val = node.value;
      if (typeof val === "string") {
        writeByte(w, 1);
        writeStr(w, val);
      } else if (typeof val === "number") {
        writeByte(w, 2);
        writeFloat64(w, val);
      } else {
        writeByte(w, 3);
        writeBool(w, val);
      }
      return;
    }
    case "object":
      writeByte(w, 3);
      writeUint(w, node.properties.length);
      for (let i = 0; i < node.properties.length; i++) {
        const p = node.properties[i];
        if (p === undefined) throw "syntax codec object type prop invariant";
        writePropertySignature(w, p);
      }
      const idxSigs = node.indexSignatures;
      if (idxSigs === undefined || idxSigs.length === 0) writeUint(w, 0);
      else {
        writeUint(w, idxSigs.length);
        for (let i = 0; i < idxSigs.length; i++) {
          const s = idxSigs[i];
          if (s === undefined) throw "syntax codec object index sig invariant";
          writeIndexSignature(w, s);
        }
      }
      writeOptTypeNode(w, node.call);
      writeOptTypeNode(w, node.construct);
      return;
    case "indexed-access":
      writeByte(w, 4);
      writeTypeNode(w, node.object);
      writeTypeNode(w, node.index);
      return;
    case "group":
      writeByte(w, 5);
      writeTypeNode(w, node.type);
      return;
    case "function":
      writeByte(w, 6);
      writeOptBool(w, node.abstract);
      writeTypeParameters(w, node.typeParameters);
      writeOptBool(w, node.async);
      writeParameterList(w, node.parameters);
      writeTypeNode(w, node.returnType);
      writeOptTypeNode(w, node.instancePredicate);
      writeOptTypeNode(w, node.receiver);
      return;
    case "tuple":
      writeByte(w, 7);
      writeTypeNodeList(w, node.elements);
      writeOptBool(w, node.readonly);
      writeOptBool(w, node.variadic);
      return;
    case "array":
      writeByte(w, 8);
      writeTypeNode(w, node.element);
      writeOptBool(w, node.readonly);
      return;
    case "union":
      writeByte(w, 9);
      writeTypeNodeList(w, node.members);
      return;
    case "intersection":
      writeByte(w, 10);
      writeTypeNodeList(w, node.members);
      return;
    case "qualified-name":
      writeByte(w, 11);
      writeUint(w, node.parts.length);
      for (let i = 0; i < node.parts.length; i++) {
        const part = node.parts[i];
        if (part === undefined) throw "syntax codec qualified-name invariant";
        writeStr(w, part);
      }
      writeOptTypeNodeList(w, node.arguments);
      return;
    case "type-query":
      writeByte(w, 12);
      writeUint(w, node.parts.length);
      for (let i = 0; i < node.parts.length; i++) {
        const part = node.parts[i];
        if (part === undefined) throw "syntax codec type-query invariant";
        writeStr(w, part);
      }
      writeOptTypeNodeList(w, node.arguments);
      return;
    case "import-type": {
      writeByte(w, 13);
      writeStr(w, node.specifier);
      const parts = node.parts;
      if (parts === undefined) writeByte(w, 0);
      else {
        writeByte(w, 1);
        writeUint(w, parts.length);
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          if (part === undefined) throw "syntax codec import-type invariant";
          writeStr(w, part);
        }
      }
      writeOptBool(w, node.isTypeOf);
      writeOptTypeNodeList(w, node.arguments);
      return;
    }
    case "type-operator":
      writeByte(w, 14);
      writeByte(w, node.operator === "keyof" ? 1 : 2);
      writeTypeNode(w, node.type);
      return;
    case "this-type":
      writeByte(w, 15);
      return;
    case "mapped":
      writeByte(w, 16);
      writeStr(w, node.parameter);
      writeTypeNode(w, node.constraint);
      writeOptTypeNode(w, node.nameType);
      writeTypeNode(w, node.type);
      writeByte(
        w,
        node.readonly === undefined
          ? 0
          : node.readonly === "readonly"
            ? 1
            : node.readonly === "+"
              ? 2
              : 3,
      );
      writeByte(
        w,
        node.optional === undefined
          ? 0
          : node.optional === "?"
            ? 1
            : node.optional === "+"
              ? 2
              : 3,
      );
      return;
    case "type-predicate":
      writeByte(w, 17);
      writeOptBool(w, node.asserts);
      writeStr(w, node.parameter);
      writeOptTypeNode(w, node.type);
      return;
    case "bigint-literal":
      writeByte(w, 18);
      writeStr(w, node.value);
      return;
    case "template-literal":
      writeByte(w, 19);
      writeUint(w, node.parts.length);
      for (let i = 0; i < node.parts.length; i++) {
        const part = node.parts[i];
        if (part === undefined) throw "syntax codec template-literal invariant";
        writeStr(w, part);
      }
      writeTypeNodeList(w, node.types);
      return;
    case "conditional":
      writeByte(w, 20);
      writeTypeNode(w, node.check);
      writeTypeNode(w, node.extendsType);
      writeTypeNode(w, node.trueType);
      writeTypeNode(w, node.falseType);
      return;
    case "infer":
      writeByte(w, 21);
      writeStr(w, node.name);
      writeOptTypeNode(w, node.constraint);
      return;
  }
}

function readTypeNode(r: SyntaxBinaryReader): TypeNode {
  const span = readSpan(r);
  const tag = readByte(r);
  switch (tag) {
    case 1: {
      const name = readStr(r);
      const args = readOptTypeNodeList(r);
      return args === undefined
        ? { ...span, kind: "named", name }
        : { ...span, kind: "named", name, arguments: args };
    }
    case 2: {
      const valTag = readByte(r);
      const value: string | number | boolean =
        valTag === 1 ? readStr(r) : valTag === 2 ? readFloat64(r) : readBool(r);
      return { ...span, kind: "literal", value };
    }
    case 3: {
      const propCount = readUint(r);
      const properties: PropertySignature[] = [];
      for (let i = 0; i < propCount; i++)
        properties.push(readPropertySignature(r));
      const idxCount = readUint(r);
      let indexSignatures: IndexSignature[] | undefined;
      if (idxCount > 0) {
        indexSignatures = [];
        for (let i = 0; i < idxCount; i++)
          indexSignatures.push(readIndexSignature(r));
      }
      const call = readOptTypeNode(r);
      const construct = readOptTypeNode(r);
      let out: ObjectTypeNode = {
        ...span,
        kind: "object",
        properties,
      };
      if (indexSignatures !== undefined) out = { ...out, indexSignatures };
      if (call !== undefined) out = { ...out, call };
      if (construct !== undefined) out = { ...out, construct };
      return out;
    }
    case 4: {
      const object = readTypeNode(r);
      const index = readTypeNode(r);
      return { ...span, kind: "indexed-access", object, index };
    }
    case 5: {
      const type = readTypeNode(r);
      return { ...span, kind: "group", type };
    }
    case 6: {
      const isAbstract = readOptBool(r);
      const typeParameters = readTypeParameters(r);
      const asyncFlag = readOptBool(r);
      const parameters = readParameterList(r);
      const returnType = readTypeNode(r);
      const instancePredicate = readOptTypeNode(r);
      const receiver = readOptTypeNode(r);
      let out: FunctionTypeNode = {
        ...span,
        kind: "function",
        parameters,
        returnType,
      };
      if (isAbstract !== undefined) out = { ...out, abstract: isAbstract };
      if (typeParameters !== undefined) out = { ...out, typeParameters };
      if (asyncFlag !== undefined) out = { ...out, async: asyncFlag };
      if (instancePredicate !== undefined) out = { ...out, instancePredicate };
      if (receiver !== undefined) out = { ...out, receiver };
      return out;
    }
    case 7: {
      const elements = readTypeNodeList(r);
      const readonly = readOptBool(r);
      const variadic = readOptBool(r);
      let out: TupleTypeNode = { ...span, kind: "tuple", elements };
      if (readonly !== undefined) out = { ...out, readonly };
      if (variadic !== undefined) out = { ...out, variadic };
      return out;
    }
    case 8: {
      const element = readTypeNode(r);
      const readonly = readOptBool(r);
      return readonly === undefined
        ? { ...span, kind: "array", element }
        : { ...span, kind: "array", element, readonly };
    }
    case 9:
      return { ...span, kind: "union", members: readTypeNodeList(r) };
    case 10:
      return { ...span, kind: "intersection", members: readTypeNodeList(r) };
    case 11: {
      const count = readUint(r);
      const parts: string[] = [];
      for (let i = 0; i < count; i++) parts.push(readStr(r));
      const args = readOptTypeNodeList(r);
      let out: QualifiedNameTypeNode = {
        ...span,
        kind: "qualified-name",
        parts,
      };
      if (args !== undefined) out = { ...out, arguments: args };
      return out;
    }
    case 12: {
      const count = readUint(r);
      const parts: string[] = [];
      for (let i = 0; i < count; i++) parts.push(readStr(r));
      const args = readOptTypeNodeList(r);
      let out: TypeQueryTypeNode = { ...span, kind: "type-query", parts };
      if (args !== undefined) out = { ...out, arguments: args };
      return out;
    }
    case 13: {
      const specifier = readStr(r);
      const hasParts = readByte(r) !== 0;
      let parts: string[] | undefined;
      if (hasParts) {
        const count = readUint(r);
        parts = [];
        for (let i = 0; i < count; i++) parts.push(readStr(r));
      }
      const isTypeOf = readOptBool(r);
      const args = readOptTypeNodeList(r);
      let out: ImportTypeNode = { ...span, kind: "import-type", specifier };
      if (parts !== undefined) out = { ...out, parts };
      if (isTypeOf !== undefined) out = { ...out, isTypeOf };
      if (args !== undefined) out = { ...out, arguments: args };
      return out;
    }
    case 14: {
      const operator: "keyof" | "unique" =
        readByte(r) === 1 ? "keyof" : "unique";
      const type = readTypeNode(r);
      return { ...span, kind: "type-operator", operator, type };
    }
    case 15:
      return { ...span, kind: "this-type" };
    case 16: {
      const parameter = readStr(r);
      const constraint = readTypeNode(r);
      const nameType = readOptTypeNode(r);
      const type = readTypeNode(r);
      const roTag = readByte(r);
      const optTag = readByte(r);
      let out: MappedTypeNode = {
        ...span,
        kind: "mapped",
        parameter,
        constraint,
        type,
      };
      if (nameType !== undefined) out = { ...out, nameType };
      if (roTag === 1) out = { ...out, readonly: "readonly" };
      else if (roTag === 2) out = { ...out, readonly: "+" };
      else if (roTag === 3) out = { ...out, readonly: "-" };
      if (optTag === 1) out = { ...out, optional: "?" };
      else if (optTag === 2) out = { ...out, optional: "+" };
      else if (optTag === 3) out = { ...out, optional: "-" };
      return out;
    }
    case 17: {
      const assertsFlag = readOptBool(r);
      const parameter = readStr(r);
      const type = readOptTypeNode(r);
      let out: TypePredicateTypeNode = {
        ...span,
        kind: "type-predicate",
        parameter,
      };
      if (assertsFlag !== undefined) out = { ...out, asserts: assertsFlag };
      if (type !== undefined) out = { ...out, type };
      return out;
    }
    case 18:
      return { ...span, kind: "bigint-literal", value: readStr(r) };
    case 19: {
      const count = readUint(r);
      const parts: string[] = [];
      for (let i = 0; i < count; i++) parts.push(readStr(r));
      const types = readTypeNodeList(r);
      return { ...span, kind: "template-literal", parts, types };
    }
    case 20: {
      const check = readTypeNode(r);
      const extendsType = readTypeNode(r);
      const trueType = readTypeNode(r);
      const falseType = readTypeNode(r);
      return {
        ...span,
        kind: "conditional",
        check,
        extendsType,
        trueType,
        falseType,
      };
    }
    case 21: {
      const name = readStr(r);
      const constraint = readOptTypeNode(r);
      return constraint === undefined
        ? { ...span, kind: "infer", name }
        : { ...span, kind: "infer", name, constraint };
    }
    default:
      throw "syntax codec invalid type node tag";
  }
}

function writeBinding(w: SyntaxBinaryWriter, binding: Binding): void {
  writeSpan(w, binding);
  writeByte(w, binding.kind === "binding" ? 1 : 0);
  writeByte(
    w,
    binding.capture === undefined ? 0 : binding.capture === "reference" ? 1 : 2,
  );
  writeOptBool(w, binding.definite);
  writeStr(w, binding.name);
  writeOptTypeNode(w, binding.type);
  writeOptExpression(w, binding.initializer);
}

function readBinding(r: SyntaxBinaryReader): Binding {
  const span = readSpan(r);
  const hasKind = readByte(r) === 1;
  const captureTag = readByte(r);
  const definite = readOptBool(r);
  const name = readStr(r);
  const type = readOptTypeNode(r);
  const initializer = readOptExpression(r);
  let out: Binding = { ...span, name, type, initializer };
  if (hasKind) out = { ...out, kind: "binding" };
  if (captureTag === 1) out = { ...out, capture: "reference" };
  else if (captureTag === 2) out = { ...out, capture: "value" };
  if (definite !== undefined) out = { ...out, definite };
  return out;
}

function writeObjectBinding(
  w: SyntaxBinaryWriter,
  binding: ObjectBinding,
): void {
  writeSpan(w, binding);
  writeUint(w, binding.properties.length);
  for (let i = 0; i < binding.properties.length; i++) {
    const p = binding.properties[i];
    if (p === undefined) throw "syntax codec object binding prop invariant";
    writeSpan(w, p);
    writeStr(w, p.name);
    writeOptExpression(w, p.keyExpression);
    writeOptBool(w, p.computed);
    writeVariableBinding(w, p.binding);
  }
  const rest = binding.rest;
  if (rest === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeBinding(w, rest);
  }
  writeOptTypeNode(w, binding.type);
  writeOptExpression(w, binding.initializer);
}

function readObjectBinding(r: SyntaxBinaryReader): ObjectBinding {
  const span = readSpan(r);
  const count = readUint(r);
  const properties: ObjectBindingProperty[] = [];
  for (let i = 0; i < count; i++) {
    const pSpan = readSpan(r);
    const name = readStr(r);
    const keyExpression = readOptExpression(r);
    const computed = readOptBool(r);
    const binding = readVariableBinding(r);
    let item: ObjectBindingProperty = { ...pSpan, name, binding };
    if (keyExpression !== undefined) item = { ...item, keyExpression };
    if (computed !== undefined) item = { ...item, computed };
    properties.push(item);
  }
  const rest = readByte(r) === 0 ? undefined : readBinding(r);
  const type = readOptTypeNode(r);
  const initializer = readOptExpression(r);
  return {
    ...span,
    kind: "object-binding",
    properties,
    rest,
    type,
    initializer,
  };
}

function writeArrayBinding(
  w: SyntaxBinaryWriter,
  binding: ArrayBindingPattern,
): void {
  writeSpan(w, binding);
  writeUint(w, binding.elements.length);
  for (let i = 0; i < binding.elements.length; i++) {
    const el = binding.elements[i];
    if (el === undefined) writeByte(w, 0);
    else {
      writeByte(w, 1);
      writeVariableBinding(w, el);
    }
  }
  const rest = binding.rest;
  if (rest === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeVariableBinding(w, rest);
  }
  writeOptTypeNode(w, binding.type);
  writeOptExpression(w, binding.initializer);
}

function readArrayBinding(r: SyntaxBinaryReader): ArrayBindingPattern {
  const span = readSpan(r);
  const count = readUint(r);
  const elements: (VariableBinding | undefined)[] = [];
  for (let i = 0; i < count; i++) {
    elements.push(readByte(r) === 0 ? undefined : readVariableBinding(r));
  }
  const rest = readByte(r) === 0 ? undefined : readVariableBinding(r);
  const type = readOptTypeNode(r);
  const initializer = readOptExpression(r);
  let out: ArrayBindingPattern = {
    ...span,
    kind: "array-binding",
    elements,
    type,
    initializer,
  };
  if (rest !== undefined) out = { ...out, rest };
  return out;
}

function writeVariableBinding(
  w: SyntaxBinaryWriter,
  binding: VariableBinding,
): void {
  if (binding.kind === "object-binding") {
    writeByte(w, 2);
    writeObjectBinding(w, binding);
    return;
  }
  if (binding.kind === "array-binding") {
    writeByte(w, 3);
    writeArrayBinding(w, binding);
    return;
  }
  writeByte(w, 1);
  writeBinding(w, binding);
}

function readVariableBinding(r: SyntaxBinaryReader): VariableBinding {
  const tag = readByte(r);
  if (tag === 1) return readBinding(r);
  if (tag === 2) return readObjectBinding(r);
  if (tag === 3) return readArrayBinding(r);
  throw "syntax codec invalid variable binding tag";
}

function writeParameterList(
  w: SyntaxBinaryWriter,
  params: readonly Parameter[],
): void {
  writeUint(w, params.length);
  for (let i = 0; i < params.length; i++) {
    const param = params[i];
    if (param === undefined) throw "syntax codec parameter invariant";
    writeSpan(w, param);
    writeOptBool(w, param.rest);
    writeOptBool(w, param.optional);
    writeOptExpression(w, param.initializer);
    writeOptTypeNode(w, param.type);
    if (param.kind === "pattern-parameter") {
      writeByte(w, 2);
      const pat = param.pattern;
      if (pat.kind === "object-binding") {
        writeByte(w, 1);
        writeObjectBinding(w, pat);
      } else {
        writeByte(w, 2);
        writeArrayBinding(w, pat);
      }
    } else {
      writeByte(w, 1);
      writeByte(w, param.kind === "binding" ? 1 : 0);
      writeStr(w, param.name);
      writeOptStr(w, param.parameterProperty);
      writeOptBool(w, param.parameterReadonly);
      writeByte(
        w,
        param.parameterAccessibility === "private"
          ? 1
          : param.parameterAccessibility === "protected"
            ? 2
            : 0,
      );
    }
  }
}

function readParameterList(r: SyntaxBinaryReader): Parameter[] {
  const count = readUint(r);
  const out: Parameter[] = [];
  for (let i = 0; i < count; i++) {
    const span = readSpan(r);
    const rest = readOptBool(r);
    const optional = readOptBool(r);
    const initializer = readOptExpression(r);
    const type = readOptTypeNode(r);
    const tag = readByte(r);
    if (tag === 2) {
      const pTag = readByte(r);
      const pattern: ObjectBinding | ArrayBindingPattern =
        pTag === 1 ? readObjectBinding(r) : readArrayBinding(r);
      let param: PatternParameter = {
        ...span,
        kind: "pattern-parameter",
        pattern,
        type,
      };
      if (rest !== undefined) param = { ...param, rest };
      if (optional !== undefined) param = { ...param, optional };
      if (initializer !== undefined) param = { ...param, initializer };
      out.push(param);
    } else {
      const hasKind = readByte(r) === 1;
      const name = readStr(r);
      const parameterProperty = readOptStr(r);
      const parameterReadonly = readOptBool(r);
      const paramAccTag = readByte(r);
      const parameterAccessibility: "private" | "protected" | undefined =
        paramAccTag === 1
          ? "private"
          : paramAccTag === 2
            ? "protected"
            : undefined;
      let param: IdentifierParameter = { ...span, name, type };
      if (hasKind) param = { ...param, kind: "binding" };
      if (rest !== undefined) param = { ...param, rest };
      if (optional !== undefined) param = { ...param, optional };
      if (initializer !== undefined) param = { ...param, initializer };
      if (parameterProperty !== undefined)
        param = { ...param, parameterProperty };
      if (parameterReadonly !== undefined)
        param = { ...param, parameterReadonly };
      if (parameterAccessibility !== undefined)
        param = { ...param, parameterAccessibility };
      out.push(param);
    }
  }
  return out;
}

function writeTemplateExpression(
  w: SyntaxBinaryWriter,
  expr: TemplateExpression,
): void {
  writeSpan(w, expr);
  writeUint(w, expr.parts.length);
  for (let i = 0; i < expr.parts.length; i++) writeOptStr(w, expr.parts[i]);
  writeUint(w, expr.raw.length);
  for (let i = 0; i < expr.raw.length; i++) {
    const item = expr.raw[i];
    if (item === undefined) throw "syntax codec template raw invariant";
    writeStr(w, item);
  }
  writeExpressionList(w, expr.substitutions);
}

function readTemplateExpression(r: SyntaxBinaryReader): TemplateExpression {
  const span = readSpan(r);
  const partCount = readUint(r);
  const parts: (string | undefined)[] = [];
  for (let i = 0; i < partCount; i++) parts.push(readOptStr(r));
  const rawCount = readUint(r);
  const raw: string[] = [];
  for (let i = 0; i < rawCount; i++) raw.push(readStr(r));
  const substitutions = readExpressionList(r);
  return { ...span, kind: "template-expression", parts, raw, substitutions };
}

function writeOptExpression(
  w: SyntaxBinaryWriter,
  expr: Expression | undefined,
): void {
  if (expr === undefined) {
    writeByte(w, 0);
    return;
  }
  writeByte(w, 1);
  writeExpression(w, expr);
}

function readOptExpression(r: SyntaxBinaryReader): Expression | undefined {
  if (readByte(r) === 0) return undefined;
  return readExpression(r);
}

function writeExpressionList(
  w: SyntaxBinaryWriter,
  list: readonly Expression[],
): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item === undefined) throw "syntax codec expression list invariant";
    writeExpression(w, item);
  }
}

function readExpressionList(r: SyntaxBinaryReader): Expression[] {
  const count = readUint(r);
  const out: Expression[] = [];
  for (let i = 0; i < count; i++) out.push(readExpression(r));
  return out;
}

function writeOptExpressionList(
  w: SyntaxBinaryWriter,
  list: readonly Expression[] | undefined,
): void {
  if (list === undefined) {
    writeByte(w, 0);
    return;
  }
  writeByte(w, 1);
  writeExpressionList(w, list);
}

function readOptExpressionList(
  r: SyntaxBinaryReader,
): Expression[] | undefined {
  if (readByte(r) === 0) return undefined;
  return readExpressionList(r);
}

function writeClassElement(w: SyntaxBinaryWriter, el: ClassElement): void {
  writeSpan(w, el);
  if (el.kind === "static-block") {
    writeByte(w, 1);
    writeBlockStatement(w, el.body);
    return;
  }
  writeByte(
    w,
    el.kind === "field"
      ? 2
      : el.kind === "method"
        ? 3
        : el.kind === "get"
          ? 4
          : 5,
  );
  writeExpression(w, el.key);
  writeOptExpressionList(w, el.decorators);
  writeOptBool(w, el.private);
  writeByte(
    w,
    el.accessibility === "private"
      ? 1
      : el.accessibility === "protected"
        ? 2
        : 0,
  );
  writeBool(w, el.computed);
  writeBool(w, el.static);
  writeByte(
    w,
    el.ambient === "abstract" ? 1 : el.ambient === "declare" ? 2 : 0,
  );
  if (el.kind === "field") {
    writeOptBool(w, el.accessor);
    writeOptBool(w, el.readonly);
    writeOptBool(w, el.optional);
    writeOptBool(w, el.definite);
    writeOptTypeNode(w, el.type);
    writeOptExpression(w, el.initializer);
    return;
  }
  writeTypeParameters(w, el.typeParameters);
  writeOptUint(w, el.sourceStart);
  writeOptBool(w, el.async);
  writeOptBool(w, el.generator);
  writeParameterList(w, el.parameters);
  writeOptTypeNode(w, el.returnType);
  const body = el.body;
  if (body === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeBlockStatement(w, body);
  }
}

function readClassElement(r: SyntaxBinaryReader): ClassElement {
  const span = readSpan(r);
  const tag = readByte(r);
  if (tag === 1) {
    return { ...span, kind: "static-block", body: readBlockStatement(r) };
  }
  const key = readExpression(r);
  const decorators = readOptExpressionList(r);
  const priv = readOptBool(r);
  const accTag = readByte(r);
  const accessibility: "private" | "protected" | undefined =
    accTag === 1 ? "private" : accTag === 2 ? "protected" : undefined;
  const computed = readBool(r);
  const isStatic = readBool(r);
  const ambientTag = readByte(r);
  const ambient: "abstract" | "declare" | undefined =
    ambientTag === 1 ? "abstract" : ambientTag === 2 ? "declare" : undefined;
  if (tag === 2) {
    const accessor = readOptBool(r);
    const readonly = readOptBool(r);
    const optional = readOptBool(r);
    const definite = readOptBool(r);
    const type = readOptTypeNode(r);
    const initializer = readOptExpression(r);
    let out: FieldClassElement = {
      ...span,
      kind: "field",
      key,
      computed,
      static: isStatic,
      type,
      initializer,
    };
    if (decorators !== undefined) out = { ...out, decorators };
    if (priv !== undefined) out = { ...out, private: priv };
    if (accessibility !== undefined) out = { ...out, accessibility };
    if (ambient !== undefined) out = { ...out, ambient };
    if (accessor !== undefined) out = { ...out, accessor };
    if (readonly !== undefined) out = { ...out, readonly };
    if (optional !== undefined) out = { ...out, optional };
    if (definite !== undefined) out = { ...out, definite };
    return out;
  }
  const kind: "method" | "get" | "set" =
    tag === 3 ? "method" : tag === 4 ? "get" : "set";
  const typeParameters = readTypeParameters(r);
  const sourceStart = readOptUint(r);
  const asyncFlag = readOptBool(r);
  const generator = readOptBool(r);
  const parameters = readParameterList(r);
  const returnType = readOptTypeNode(r);
  const body = readByte(r) === 0 ? undefined : readBlockStatement(r);
  let out: MethodClassElement = {
    ...span,
    kind,
    key,
    computed,
    static: isStatic,
    parameters,
    returnType,
    body,
  };
  if (decorators !== undefined) out = { ...out, decorators };
  if (priv !== undefined) out = { ...out, private: priv };
  if (accessibility !== undefined) out = { ...out, accessibility };
  if (ambient !== undefined) out = { ...out, ambient };
  if (typeParameters !== undefined) out = { ...out, typeParameters };
  if (sourceStart !== undefined) out = { ...out, sourceStart };
  if (asyncFlag !== undefined) out = { ...out, async: asyncFlag };
  if (generator !== undefined) out = { ...out, generator };
  return out;
}

function writeClassDefinition(
  w: SyntaxBinaryWriter,
  def: ClassDefinition,
): void {
  writeSpan(w, def);
  writeOptUint(w, def.sourceStart);
  writeOptExpressionList(w, def.decorators);
  writeOptBool(w, def.abstract);
  writeOptStr(w, def.name);
  writeTypeParameters(w, def.typeParameters);
  writeOptExpression(w, def.heritage);
  writeOptTypeNodeList(w, def.heritageTypeArguments);
  writeOptTypeNodeList(w, def.implements);
  const typeOnly = def.typeOnlyMembers;
  if (typeOnly === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, typeOnly.length);
    for (let i = 0; i < typeOnly.length; i++) {
      const s = typeOnly[i];
      if (s === undefined) throw "syntax codec typeOnlyMembers invariant";
      writeSpan(w, s);
    }
  }
  writeUint(w, def.elements.length);
  for (let i = 0; i < def.elements.length; i++) {
    const el = def.elements[i];
    if (el === undefined) throw "syntax codec class element invariant";
    writeClassElement(w, el);
  }
}

function readClassDefinition(r: SyntaxBinaryReader): ClassDefinition {
  const span = readSpan(r);
  const sourceStart = readOptUint(r);
  const decorators = readOptExpressionList(r);
  const isAbstract = readOptBool(r);
  const name = readOptStr(r);
  const typeParameters = readTypeParameters(r) ?? [];
  const heritage = readOptExpression(r);
  const heritageTypeArguments = readOptTypeNodeList(r);
  const impls = readOptTypeNodeList(r);
  let typeOnlyMembers: Span[] | undefined;
  if (readByte(r) !== 0) {
    const count = readUint(r);
    typeOnlyMembers = [];
    for (let i = 0; i < count; i++) typeOnlyMembers.push(readSpan(r));
  }
  const elCount = readUint(r);
  const elements: ClassElement[] = [];
  for (let i = 0; i < elCount; i++) elements.push(readClassElement(r));
  let out: ClassDefinition = {
    ...span,
    name,
    typeParameters,
    heritage,
    elements,
  };
  if (sourceStart !== undefined) out = { ...out, sourceStart };
  if (decorators !== undefined) out = { ...out, decorators };
  if (isAbstract !== undefined) out = { ...out, abstract: isAbstract };
  if (heritageTypeArguments !== undefined)
    out = { ...out, heritageTypeArguments };
  if (impls !== undefined) out = { ...out, implements: impls };
  if (typeOnlyMembers !== undefined) out = { ...out, typeOnlyMembers };
  return out;
}

function writeObjectProperty(
  w: SyntaxBinaryWriter,
  prop: ObjectProperty,
): void {
  if (prop.kind === "spread") {
    writeByte(w, 1);
    writeSpan(w, prop);
    writeExpression(w, prop.value);
    return;
  }
  writeByte(w, 2);
  writeSpan(w, prop);
  writeOptExpression(w, prop.keyExpression);
  writeOptBool(w, prop.prototypeSetter);
  writeByte(
    w,
    prop.accessor === undefined ? 0 : prop.accessor === "get" ? 1 : 2,
  );
  writeOptBool(w, prop.computed);
  writeOptBool(w, prop.method);
  writeByte(w, prop.kind === "property" ? 1 : 0);
  writeStr(w, prop.name);
  writeBool(w, prop.shorthand);
  writeExpression(w, prop.value);
}

function readObjectProperty(r: SyntaxBinaryReader): ObjectProperty {
  const tag = readByte(r);
  const span = readSpan(r);
  if (tag === 1) {
    return { ...span, kind: "spread", value: readExpression(r) };
  }
  const keyExpression = readOptExpression(r);
  const prototypeSetter = readOptBool(r);
  const accessorTag = readByte(r);
  const computed = readOptBool(r);
  const method = readOptBool(r);
  const hasKind = readByte(r) === 1;
  const name = readStr(r);
  const shorthand = readBool(r);
  const value = readExpression(r);
  let out: ObjectAssignment = { ...span, name, shorthand, value };
  if (keyExpression !== undefined) out = { ...out, keyExpression };
  if (prototypeSetter !== undefined) out = { ...out, prototypeSetter };
  if (accessorTag === 1) out = { ...out, accessor: "get" };
  else if (accessorTag === 2) out = { ...out, accessor: "set" };
  if (computed !== undefined) out = { ...out, computed };
  if (method !== undefined) out = { ...out, method };
  if (hasKind) out = { ...out, kind: "property" };
  return out;
}

function writeExpression(w: SyntaxBinaryWriter, expr: Expression): void {
  switch (expr.kind) {
    case "class-expression":
      writeByte(w, 1);
      writeSpan(w, expr);
      writeClassDefinition(w, expr.definition);
      return;
    case "array":
      writeByte(w, 2);
      writeSpan(w, expr);
      writeExpressionList(w, expr.elements);
      return;
    case "elision":
      writeByte(w, 3);
      writeSpan(w, expr);
      return;
    case "spread":
      writeByte(w, 4);
      writeSpan(w, expr);
      writeExpression(w, expr.value);
      return;
    case "new":
      writeByte(w, 5);
      writeSpan(w, expr);
      writeExpression(w, expr.callee);
      writeTypeNodeList(w, expr.typeArguments);
      writeExpressionList(w, expr.arguments);
      return;
    case "identifier":
      writeByte(w, 6);
      writeSpan(w, expr);
      writeStr(w, expr.name);
      return;
    case "object":
      writeByte(w, 7);
      writeSpan(w, expr);
      writeUint(w, expr.properties.length);
      for (let i = 0; i < expr.properties.length; i++) {
        const p = expr.properties[i];
        if (p === undefined) throw "syntax codec object property invariant";
        writeObjectProperty(w, p);
      }
      return;
    case "arrow":
      writeByte(w, 8);
      writeSpan(w, expr);
      writeBool(w, expr.scriptEntry === true);
      writeBool(w, expr.noLegacyArguments === true);
      writeTypeParameters(w, expr.typeParameters);
      writeOptBool(w, expr.async);
      writeOptBool(w, expr.strict);
      writeParameterList(w, expr.parameters);
      writeOptTypeNode(w, expr.returnType);
      const arrowBody = expr.body;
      if (arrowBody.kind === "block") {
        writeByte(w, 1);
        writeBlockStatement(w, arrowBody);
      } else {
        writeByte(w, 2);
        writeExpression(w, arrowBody);
      }
      return;
    case "function-expression":
      writeByte(w, 9);
      writeSpan(w, expr);
      writeTypeParameters(w, expr.typeParameters);
      writeOptBool(w, expr.async);
      writeOptBool(w, expr.generator);
      writeOptStr(w, expr.name);
      writeOptBool(w, expr.strict);
      writeOptTypeNode(w, expr.receiver);
      writeParameterList(w, expr.parameters);
      writeOptTypeNode(w, expr.returnType);
      writeBlockStatement(w, expr.body);
      return;
    case "number":
      writeByte(w, 10);
      writeSpan(w, expr);
      writeFloat64(w, expr.value);
      writeStr(w, expr.raw);
      return;
    case "bigint":
      writeByte(w, 11);
      writeSpan(w, expr);
      writeStr(w, expr.value);
      writeStr(w, expr.raw);
      return;
    case "regexp":
      writeByte(w, 12);
      writeSpan(w, expr);
      writeStr(w, expr.pattern);
      writeStr(w, expr.flags);
      return;
    case "string":
      writeByte(w, 13);
      writeSpan(w, expr);
      writeStr(w, expr.value);
      writeOptBool(w, expr.template);
      return;
    case "template-expression":
      writeByte(w, 14);
      writeTemplateExpression(w, expr);
      return;
    case "tagged-template":
      writeByte(w, 15);
      writeSpan(w, expr);
      writeExpression(w, expr.tag);
      writeTemplateExpression(w, expr.template);
      return;
    case "boolean":
      writeByte(w, 16);
      writeSpan(w, expr);
      writeBool(w, expr.value);
      return;
    case "null":
      writeByte(w, 17);
      writeSpan(w, expr);
      return;
    case "this":
      writeByte(w, 18);
      writeSpan(w, expr);
      return;
    case "super":
      writeByte(w, 19);
      writeSpan(w, expr);
      return;
    case "new-target":
      writeByte(w, 20);
      writeSpan(w, expr);
      return;
    case "import-meta":
      writeByte(w, 21);
      writeSpan(w, expr);
      return;
    case "import-call":
      writeByte(w, 22);
      writeSpan(w, expr);
      writeByte(
        w,
        expr.phase === "evaluation" ? 0 : expr.phase === "defer" ? 1 : 2,
      );
      writeExpression(w, expr.specifier);
      writeOptExpression(w, expr.options);
      return;
    case "private-in":
      writeByte(w, 23);
      writeSpan(w, expr);
      writeStr(w, expr.name);
      writeExpression(w, expr.object);
      return;
    case "unary":
      writeByte(w, 24);
      writeSpan(w, expr);
      writeBool(w, expr.generalTag === true);
      writeStr(w, expr.operator);
      writeExpression(w, expr.operand);
      return;
    case "binary":
      writeByte(w, 25);
      writeSpan(w, expr);
      writeStr(w, expr.operator);
      writeExpression(w, expr.left);
      writeExpression(w, expr.right);
      return;
    case "update":
      writeByte(w, 26);
      writeSpan(w, expr);
      writeExpression(w, expr.target);
      writeByte(w, expr.operator === "++" ? 1 : 2);
      writeBool(w, expr.prefix);
      return;
    case "compound":
      writeByte(w, 27);
      writeSpan(w, expr);
      writeExpression(w, expr.target);
      writeStr(w, expr.operator);
      writeExpression(w, expr.value);
      return;
    case "assignment":
      writeByte(w, 28);
      writeSpan(w, expr);
      writeExpression(w, expr.target);
      writeExpression(w, expr.value);
      return;
    case "conditional":
      writeByte(w, 29);
      writeSpan(w, expr);
      writeExpression(w, expr.test);
      writeExpression(w, expr.consequent);
      writeExpression(w, expr.alternate);
      return;
    case "call":
      writeByte(w, 30);
      writeSpan(w, expr);
      writeBool(w, expr.scriptCall === true);
      writeBool(w, expr.scriptTail === true);
      writeByte(
        w,
        expr.scriptArgument === undefined
          ? 0
          : expr.scriptArgument === "index"
            ? 1
            : 2,
      );
      writeOptBool(w, expr.optional);
      writeOptTypeNodeList(w, expr.typeArguments);
      writeExpression(w, expr.callee);
      writeExpressionList(w, expr.arguments);
      return;
    case "member":
      writeByte(w, 31);
      writeSpan(w, expr);
      writeOptBool(w, expr.private);
      writeOptBool(w, expr.optional);
      writeExpression(w, expr.object);
      writeStr(w, expr.property);
      return;
    case "index":
      writeByte(w, 32);
      writeSpan(w, expr);
      writeOptBool(w, expr.optional);
      writeExpression(w, expr.object);
      writeExpression(w, expr.index);
      return;
    case "await":
      writeByte(w, 33);
      writeSpan(w, expr);
      writeExpression(w, expr.expression);
      return;
    case "yield":
      writeByte(w, 34);
      writeSpan(w, expr);
      writeOptExpression(w, expr.expression);
      writeBool(w, expr.delegate);
      return;
    case "group":
      writeByte(w, 35);
      writeSpan(w, expr);
      writeExpression(w, expr.expression);
      return;
    case "satisfies":
      writeByte(w, 36);
      writeSpan(w, expr);
      writeByte(
        w,
        expr.assertion === undefined
          ? 0
          : expr.assertion === "as"
            ? 1
            : expr.assertion === "non-null"
              ? 2
              : 3,
      );
      writeOptTypeNodeList(w, expr.typeArguments);
      writeExpression(w, expr.expression);
      writeTypeNode(w, expr.type);
      return;
  }
}

function readExpression(r: SyntaxBinaryReader): Expression {
  const tag = readByte(r);
  if (tag === 14) return readTemplateExpression(r);
  const span = readSpan(r);
  switch (tag) {
    case 1:
      return {
        ...span,
        kind: "class-expression",
        definition: readClassDefinition(r),
      };
    case 2:
      return { ...span, kind: "array", elements: readExpressionList(r) };
    case 3:
      return { ...span, kind: "elision" };
    case 4:
      return { ...span, kind: "spread", value: readExpression(r) };
    case 5: {
      const callee = readExpression(r);
      const typeArguments = readTypeNodeList(r);
      const args = readExpressionList(r);
      return { ...span, kind: "new", callee, typeArguments, arguments: args };
    }
    case 6:
      return { ...span, kind: "identifier", name: readStr(r) };
    case 7: {
      const count = readUint(r);
      const properties: ObjectProperty[] = [];
      for (let i = 0; i < count; i++) properties.push(readObjectProperty(r));
      return { ...span, kind: "object", properties };
    }
    case 8: {
      const scriptEntry = readBool(r);
      const noLegacyArguments = readBool(r);
      const typeParameters = readTypeParameters(r);
      const asyncFlag = readOptBool(r);
      const strict = readOptBool(r);
      const parameters = readParameterList(r);
      const returnType = readOptTypeNode(r);
      const bodyTag = readByte(r);
      const body: Expression | BlockStatement =
        bodyTag === 1 ? readBlockStatement(r) : readExpression(r);
      let out: ArrowExpressionNode = {
        ...span,
        kind: "arrow",
        parameters,
        returnType,
        body,
      };
      if (scriptEntry) out = { ...out, scriptEntry: true };
      if (noLegacyArguments) out = { ...out, noLegacyArguments: true };
      if (typeParameters !== undefined) out = { ...out, typeParameters };
      if (asyncFlag !== undefined) out = { ...out, async: asyncFlag };
      if (strict !== undefined) out = { ...out, strict };
      return out;
    }
    case 9: {
      const typeParameters = readTypeParameters(r);
      const asyncFlag = readOptBool(r);
      const generator = readOptBool(r);
      const name = readOptStr(r);
      const strict = readOptBool(r);
      const receiver = readOptTypeNode(r);
      const parameters = readParameterList(r);
      const returnType = readOptTypeNode(r);
      const body = readBlockStatement(r);
      let out: FunctionExpressionNode = {
        ...span,
        kind: "function-expression",
        parameters,
        returnType,
        body,
      };
      if (typeParameters !== undefined) out = { ...out, typeParameters };
      if (asyncFlag !== undefined) out = { ...out, async: asyncFlag };
      if (generator !== undefined) out = { ...out, generator };
      if (name !== undefined) out = { ...out, name };
      if (strict !== undefined) out = { ...out, strict };
      if (receiver !== undefined) out = { ...out, receiver };
      return out;
    }
    case 10: {
      const value = readFloat64(r);
      const raw = readStr(r);
      return { ...span, kind: "number", value, raw };
    }
    case 11: {
      const value = readStr(r);
      const raw = readStr(r);
      return { ...span, kind: "bigint", value, raw };
    }
    case 12: {
      const pattern = readStr(r);
      const flags = readStr(r);
      return { ...span, kind: "regexp", pattern, flags };
    }
    case 13: {
      const value = readStr(r);
      const template = readOptBool(r);
      return template === undefined
        ? { ...span, kind: "string", value }
        : { ...span, kind: "string", value, template };
    }
    case 15: {
      const tagExpr = readExpression(r);
      const template = readTemplateExpression(r);
      return { ...span, kind: "tagged-template", tag: tagExpr, template };
    }
    case 16:
      return { ...span, kind: "boolean", value: readBool(r) };
    case 17:
      return { ...span, kind: "null" };
    case 18:
      return { ...span, kind: "this" };
    case 19:
      return { ...span, kind: "super" };
    case 20:
      return { ...span, kind: "new-target" };
    case 21:
      return { ...span, kind: "import-meta" };
    case 22: {
      const phaseTag = readByte(r);
      const phase: "evaluation" | "defer" | "source" =
        phaseTag === 0 ? "evaluation" : phaseTag === 1 ? "defer" : "source";
      const specifier = readExpression(r);
      const options = readOptExpression(r);
      return { ...span, kind: "import-call", phase, specifier, options };
    }
    case 23: {
      const name = readStr(r);
      const object = readExpression(r);
      return { ...span, kind: "private-in", name, object };
    }
    case 24: {
      const generalTag = readBool(r);
      const operator = readStr(r);
      const operand = readExpression(r);
      return generalTag
        ? { ...span, kind: "unary", generalTag: true, operator, operand }
        : { ...span, kind: "unary", operator, operand };
    }
    case 25: {
      const operator = readStr(r);
      const left = readExpression(r);
      const right = readExpression(r);
      return { ...span, kind: "binary", operator, left, right };
    }
    case 26: {
      const target = readExpression(r);
      const operator: "++" | "--" = readByte(r) === 1 ? "++" : "--";
      const prefix = readBool(r);
      return { ...span, kind: "update", target, operator, prefix };
    }
    case 27: {
      const target = readExpression(r);
      const operator = readStr(r);
      const value = readExpression(r);
      return { ...span, kind: "compound", target, operator, value };
    }
    case 28: {
      const target = readExpression(r);
      const value = readExpression(r);
      return { ...span, kind: "assignment", target, value };
    }
    case 29: {
      const test = readExpression(r);
      const consequent = readExpression(r);
      const alternate = readExpression(r);
      return { ...span, kind: "conditional", test, consequent, alternate };
    }
    case 30: {
      const scriptCall = readBool(r);
      const scriptTail = readBool(r);
      const scriptArgTag = readByte(r);
      const optional = readOptBool(r);
      const typeArguments = readOptTypeNodeList(r);
      const callee = readExpression(r);
      const args = readExpressionList(r);
      let out: CallExpressionNode = {
        ...span,
        kind: "call",
        callee,
        arguments: args,
      };
      if (scriptCall) out = { ...out, scriptCall: true };
      if (scriptTail) out = { ...out, scriptTail: true };
      if (scriptArgTag === 1) out = { ...out, scriptArgument: "index" };
      else if (scriptArgTag === 2) out = { ...out, scriptArgument: "count" };
      if (optional !== undefined) out = { ...out, optional };
      if (typeArguments !== undefined) out = { ...out, typeArguments };
      return out;
    }
    case 31: {
      const priv = readOptBool(r);
      const optional = readOptBool(r);
      const object = readExpression(r);
      const property = readStr(r);
      let out: MemberExpressionNode = {
        ...span,
        kind: "member",
        object,
        property,
      };
      if (priv !== undefined) out = { ...out, private: priv };
      if (optional !== undefined) out = { ...out, optional };
      return out;
    }
    case 32: {
      const optional = readOptBool(r);
      const object = readExpression(r);
      const index = readExpression(r);
      return optional === undefined
        ? { ...span, kind: "index", object, index }
        : { ...span, kind: "index", optional, object, index };
    }
    case 33:
      return { ...span, kind: "await", expression: readExpression(r) };
    case 34: {
      const expression = readOptExpression(r);
      const delegate = readBool(r);
      return { ...span, kind: "yield", expression, delegate };
    }
    case 35:
      return { ...span, kind: "group", expression: readExpression(r) };
    case 36: {
      const assertionTag = readByte(r);
      const typeArguments = readOptTypeNodeList(r);
      const expression = readExpression(r);
      const type = readTypeNode(r);
      let out: SatisfiesExpressionNode = {
        ...span,
        kind: "satisfies",
        expression,
        type,
      };
      if (assertionTag === 1) out = { ...out, assertion: "as" };
      else if (assertionTag === 2) out = { ...out, assertion: "non-null" };
      else if (assertionTag === 3) out = { ...out, assertion: "instantiation" };
      if (typeArguments !== undefined) out = { ...out, typeArguments };
      return out;
    }
    default:
      throw "syntax codec invalid expression tag";
  }
}

function writeBlockStatement(
  w: SyntaxBinaryWriter,
  block: BlockStatement,
): void {
  writeSpan(w, block);
  writeStatementList(w, block.statements);
}

function readBlockStatement(r: SyntaxBinaryReader): BlockStatement {
  const span = readSpan(r);
  const statements = readStatementList(r);
  return { ...span, kind: "block", statements };
}

function writeStatementList(
  w: SyntaxBinaryWriter,
  list: readonly Statement[],
): void {
  writeUint(w, list.length);
  for (let i = 0; i < list.length; i++) {
    const stmt = list[i];
    if (stmt === undefined) throw "syntax codec statement list invariant";
    writeStatement(w, stmt);
  }
}

function readStatementList(r: SyntaxBinaryReader): Statement[] {
  const count = readUint(r);
  const out: Statement[] = [];
  for (let i = 0; i < count; i++) out.push(readStatement(r));
  return out;
}

function writeOptStatement(
  w: SyntaxBinaryWriter,
  stmt: Statement | undefined,
): void {
  if (stmt === undefined) {
    writeByte(w, 0);
    return;
  }
  writeByte(w, 1);
  writeStatement(w, stmt);
}

function readOptStatement(r: SyntaxBinaryReader): Statement | undefined {
  if (readByte(r) === 0) return undefined;
  return readStatement(r);
}

function writeImportDeclaration(
  w: SyntaxBinaryWriter,
  decl: ImportDeclaration,
): void {
  writeSpan(w, decl);
  const attrs = decl.attributes;
  if (attrs === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, attrs.length);
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i];
      if (a === undefined) throw "syntax codec import attr invariant";
      writeStr(w, a.key);
      writeStr(w, a.value);
    }
  }
  writeByte(w, decl.phase === undefined ? 0 : decl.phase === "defer" ? 1 : 2);
  writeStr(w, decl.specifier);
  writeSpan(w, decl.specifierSpan);
  writeBool(w, decl.typeOnly);
  writeUint(w, decl.bindings.length);
  for (let i = 0; i < decl.bindings.length; i++) {
    const b = decl.bindings[i];
    if (b === undefined) throw "syntax codec import binding invariant";
    writeBool(w, b.namespace);
    writeStr(w, b.imported);
    writeStr(w, b.local);
    writeBool(w, b.typeOnly);
  }
}

function readImportDeclaration(r: SyntaxBinaryReader): ImportDeclaration {
  const span = readSpan(r);
  let attributes:
    { readonly key: string; readonly value: string }[] | undefined;
  if (readByte(r) !== 0) {
    const count = readUint(r);
    attributes = [];
    for (let i = 0; i < count; i++) {
      const key = readStr(r);
      const value = readStr(r);
      attributes.push({ key, value });
    }
  }
  const phaseTag = readByte(r);
  const specifier = readStr(r);
  const specifierSpan = readSpan(r);
  const typeOnly = readBool(r);
  const bindCount = readUint(r);
  const bindings: ImportBinding[] = [];
  for (let i = 0; i < bindCount; i++) {
    const namespace = readBool(r);
    const imported = readStr(r);
    const local = readStr(r);
    const bTypeOnly = readBool(r);
    bindings.push({ namespace, imported, local, typeOnly: bTypeOnly });
  }
  let out: ImportDeclaration = {
    ...span,
    specifier,
    specifierSpan,
    typeOnly,
    bindings,
  };
  if (attributes !== undefined) out = { ...out, attributes };
  if (phaseTag === 1) out = { ...out, phase: "defer" };
  else if (phaseTag === 2) out = { ...out, phase: "source" };
  return out;
}

function writeExportDeclaration(
  w: SyntaxBinaryWriter,
  decl: ExportDeclaration,
): void {
  writeSpan(w, decl);
  const declBindings = decl.bindings;
  if (declBindings === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeUint(w, declBindings.length);
    for (let i = 0; i < declBindings.length; i++) {
      const b = declBindings[i];
      if (b === undefined) throw "syntax codec export binding invariant";
      writeBool(w, b.namespace);
      writeStr(w, b.local);
      writeStr(w, b.exported);
      writeBool(w, b.typeOnly);
    }
  }
  const declSource = decl.source;
  if (declSource === undefined) writeByte(w, 0);
  else {
    writeByte(w, 1);
    writeImportDeclaration(w, declSource);
  }
  writeBool(w, decl.typeOnly);
}

function readExportDeclaration(r: SyntaxBinaryReader): ExportDeclaration {
  const span = readSpan(r);
  let bindings: ExportBinding[] | undefined;
  if (readByte(r) !== 0) {
    const count = readUint(r);
    bindings = [];
    for (let i = 0; i < count; i++) {
      const namespace = readBool(r);
      const local = readStr(r);
      const exported = readStr(r);
      const typeOnly = readBool(r);
      bindings.push({ namespace, local, exported, typeOnly });
    }
  }
  const source = readByte(r) === 0 ? undefined : readImportDeclaration(r);
  const typeOnly = readBool(r);
  return { ...span, bindings, source, typeOnly };
}

function writeStatement(w: SyntaxBinaryWriter, stmt: Statement): void {
  switch (stmt.kind) {
    case "class":
      writeByte(w, 1);
      writeSpan(w, stmt);
      writeStr(w, stmt.name);
      writeBool(w, stmt.exported);
      writeClassDefinition(w, stmt.definition);
      return;
    case "try":
      writeByte(w, 2);
      writeSpan(w, stmt);
      writeBlockStatement(w, stmt.body);
      const handler = stmt.handler;
      if (handler === undefined) writeByte(w, 0);
      else {
        writeByte(w, 1);
        writeSpan(w, handler);
        const hBinding = handler.binding;
        if (hBinding === undefined) writeByte(w, 0);
        else {
          writeByte(w, 1);
          writeVariableBinding(w, hBinding);
        }
        writeBlockStatement(w, handler.body);
      }
      const finalizer = stmt.finalizer;
      if (finalizer === undefined) writeByte(w, 0);
      else {
        writeByte(w, 1);
        writeBlockStatement(w, finalizer);
      }
      return;
    case "switch":
      writeByte(w, 3);
      writeSpan(w, stmt);
      writeExpression(w, stmt.expression);
      writeUint(w, stmt.clauses.length);
      for (let i = 0; i < stmt.clauses.length; i++) {
        const clause = stmt.clauses[i];
        if (clause === undefined) throw "syntax codec switch clause invariant";
        writeSpan(w, clause);
        writeOptExpression(w, clause.test);
        writeStatementList(w, clause.statements);
      }
      return;
    case "block":
      writeByte(w, 4);
      writeSpan(w, stmt);
      writeStatementList(w, stmt.statements);
      return;
    case "interface":
      writeByte(w, 5);
      writeSpan(w, stmt);
      const idxSigs = stmt.indexSignatures;
      if (idxSigs === undefined || idxSigs.length === 0) writeUint(w, 0);
      else {
        writeUint(w, idxSigs.length);
        for (let i = 0; i < idxSigs.length; i++) {
          const s = idxSigs[i];
          if (s === undefined)
            throw "syntax codec interface index sig invariant";
          writeIndexSignature(w, s);
        }
      }
      writeOptTypeNode(w, stmt.call);
      writeOptTypeNode(w, stmt.construct);
      writeTypeParameters(w, stmt.typeParameters);
      writeOptTypeNodeList(w, stmt.bases);
      writeStr(w, stmt.name);
      writeBool(w, stmt.exported);
      writeUint(w, stmt.properties.length);
      for (let i = 0; i < stmt.properties.length; i++) {
        const p = stmt.properties[i];
        if (p === undefined) throw "syntax codec interface prop invariant";
        writePropertySignature(w, p);
      }
      return;
    case "type-alias":
      writeByte(w, 6);
      writeSpan(w, stmt);
      writeTypeParameters(w, stmt.typeParameters);
      writeStr(w, stmt.name);
      writeBool(w, stmt.exported);
      writeTypeNode(w, stmt.type);
      return;
    case "throw":
      writeByte(w, 7);
      writeSpan(w, stmt);
      writeExpression(w, stmt.expression);
      return;
    case "variable":
      writeByte(w, 8);
      writeSpan(w, stmt);
      writeByte(w, stmt.mode === "const" ? 0 : stmt.mode === "let" ? 1 : 2);
      writeByte(
        w,
        stmt.disposal === undefined ? 0 : stmt.disposal === "sync" ? 1 : 2,
      );
      writeBool(w, stmt.exported);
      writeUint(w, stmt.declarations.length);
      for (let i = 0; i < stmt.declarations.length; i++) {
        const d = stmt.declarations[i];
        if (d === undefined) throw "syntax codec variable decl invariant";
        writeVariableBinding(w, d);
      }
      return;
    case "function":
      writeByte(w, 9);
      writeSpan(w, stmt);
      writeOptUint(w, stmt.sourceStart);
      writeOptBool(w, stmt.async);
      writeOptBool(w, stmt.generator);
      writeOptBool(w, stmt.strict);
      writeTypeParameters(w, stmt.typeParameters);
      writeOptSpanList(w, stmt.overloads);
      writeStr(w, stmt.name);
      writeBool(w, stmt.exported);
      writeOptTypeNode(w, stmt.receiver);
      writeParameterList(w, stmt.parameters);
      writeOptTypeNode(w, stmt.returnType);
      writeStatement(w, stmt.body);
      return;
    case "if":
      writeByte(w, 10);
      writeSpan(w, stmt);
      writeExpression(w, stmt.test);
      writeStatement(w, stmt.consequent);
      writeOptStatement(w, stmt.alternate);
      return;
    case "with":
      writeByte(w, 11);
      writeSpan(w, stmt);
      writeExpression(w, stmt.object);
      writeStatement(w, stmt.body);
      return;
    case "while":
      writeByte(w, 12);
      writeSpan(w, stmt);
      writeExpression(w, stmt.test);
      writeStatement(w, stmt.body);
      return;
    case "do-while":
      writeByte(w, 13);
      writeSpan(w, stmt);
      writeExpression(w, stmt.test);
      writeStatement(w, stmt.body);
      return;
    case "for-in-assignment":
      writeByte(w, 14);
      writeSpan(w, stmt);
      writeOptBool(w, stmt.await);
      writeExpression(w, stmt.target);
      writeExpression(w, stmt.iterable);
      writeStatement(w, stmt.body);
      return;
    case "for-of-assignment":
      writeByte(w, 15);
      writeSpan(w, stmt);
      writeOptBool(w, stmt.await);
      writeExpression(w, stmt.target);
      writeExpression(w, stmt.iterable);
      writeStatement(w, stmt.body);
      return;
    case "for-of":
      writeByte(w, 16);
      writeSpan(w, stmt);
      writeOptBool(w, stmt.await);
      writeByte(
        w,
        stmt.disposal === undefined ? 0 : stmt.disposal === "sync" ? 1 : 2,
      );
      writeByte(w, stmt.mode === "const" ? 0 : stmt.mode === "let" ? 1 : 2);
      writeVariableBinding(w, stmt.binding);
      writeExpression(w, stmt.iterable);
      writeStatement(w, stmt.body);
      return;
    case "for-in":
      writeByte(w, 17);
      writeSpan(w, stmt);
      writeOptBool(w, stmt.await);
      writeByte(
        w,
        stmt.disposal === undefined ? 0 : stmt.disposal === "sync" ? 1 : 2,
      );
      writeByte(w, stmt.mode === "const" ? 0 : stmt.mode === "let" ? 1 : 2);
      writeVariableBinding(w, stmt.binding);
      writeExpression(w, stmt.iterable);
      writeStatement(w, stmt.body);
      return;
    case "for":
      writeByte(w, 18);
      writeSpan(w, stmt);
      writeOptStatement(w, stmt.initializer);
      writeOptExpression(w, stmt.test);
      writeOptExpression(w, stmt.update);
      writeStatement(w, stmt.body);
      return;
    case "return":
      writeByte(w, 19);
      writeSpan(w, stmt);
      writeOptExpression(w, stmt.expression);
      return;
    case "label":
      writeByte(w, 20);
      writeSpan(w, stmt);
      writeStr(w, stmt.name);
      writeStatement(w, stmt.body);
      return;
    case "break":
      writeByte(w, 21);
      writeSpan(w, stmt);
      writeOptStr(w, stmt.label);
      return;
    case "continue":
      writeByte(w, 22);
      writeSpan(w, stmt);
      writeOptStr(w, stmt.label);
      return;
    case "empty":
      writeByte(w, 23);
      writeSpan(w, stmt);
      return;
    case "debugger":
      writeByte(w, 24);
      writeSpan(w, stmt);
      return;
    case "expression":
      writeByte(w, 25);
      writeSpan(w, stmt);
      writeExpression(w, stmt.expression);
      return;
    case "import":
      writeByte(w, 26);
      writeSpan(w, stmt);
      writeImportDeclaration(w, stmt.declaration);
      return;
    case "export":
      writeByte(w, 27);
      writeSpan(w, stmt);
      writeExportDeclaration(w, stmt.declaration);
      return;
    case "export-default":
      writeByte(w, 28);
      writeSpan(w, stmt);
      writeBool(w, stmt.declaration);
      writeOptSpanList(w, stmt.overloads);
      writeExpression(w, stmt.value);
      return;
    case "namespace":
      writeByte(w, 29);
      writeSpan(w, stmt);
      writeStr(w, stmt.name);
      writeBool(w, stmt.exported);
      writeStatementList(w, stmt.body);
      return;
    case "import-equals":
      writeByte(w, 30);
      writeSpan(w, stmt);
      writeBool(w, stmt.exported);
      writeStr(w, stmt.local);
      writeUint(w, stmt.parts.length);
      for (let i = 0; i < stmt.parts.length; i++) {
        const part = stmt.parts[i];
        if (part === undefined) throw "syntax codec import-equals invariant";
        writeStr(w, part);
      }
      return;
  }
}

function readStatement(r: SyntaxBinaryReader): Statement {
  const tag = readByte(r);
  const span = readSpan(r);
  switch (tag) {
    case 1: {
      const name = readStr(r);
      const exported = readBool(r);
      const definition = readClassDefinition(r);
      return { ...span, kind: "class", name, exported, definition };
    }
    case 2: {
      const body = readBlockStatement(r);
      let handler: CatchClause | undefined;
      if (readByte(r) !== 0) {
        const hSpan = readSpan(r);
        const binding = readByte(r) === 0 ? undefined : readVariableBinding(r);
        const hBody = readBlockStatement(r);
        handler = { ...hSpan, binding, body: hBody };
      }
      const finalizer = readByte(r) === 0 ? undefined : readBlockStatement(r);
      return { ...span, kind: "try", body, handler, finalizer };
    }
    case 3: {
      const expression = readExpression(r);
      const count = readUint(r);
      const clauses: SwitchClause[] = [];
      for (let i = 0; i < count; i++) {
        const cSpan = readSpan(r);
        const test = readOptExpression(r);
        const statements = readStatementList(r);
        clauses.push({ ...cSpan, test, statements });
      }
      return { ...span, kind: "switch", expression, clauses };
    }
    case 4:
      return { ...span, kind: "block", statements: readStatementList(r) };
    case 5: {
      const idxCount = readUint(r);
      let indexSignatures: IndexSignature[] | undefined;
      if (idxCount > 0) {
        indexSignatures = [];
        for (let i = 0; i < idxCount; i++)
          indexSignatures.push(readIndexSignature(r));
      }
      const call = readOptTypeNode(r);
      const construct = readOptTypeNode(r);
      const typeParameters = readTypeParameters(r);
      const bases = readOptTypeNodeList(r);
      const name = readStr(r);
      const exported = readBool(r);
      const propCount = readUint(r);
      const properties: PropertySignature[] = [];
      for (let i = 0; i < propCount; i++)
        properties.push(readPropertySignature(r));
      let out: InterfaceStatementNode = {
        ...span,
        kind: "interface",
        name,
        exported,
        properties,
      };
      if (indexSignatures !== undefined) out = { ...out, indexSignatures };
      if (call !== undefined) out = { ...out, call };
      if (construct !== undefined) out = { ...out, construct };
      if (typeParameters !== undefined) out = { ...out, typeParameters };
      if (bases !== undefined) out = { ...out, bases };
      return out;
    }
    case 6: {
      const typeParameters = readTypeParameters(r);
      const name = readStr(r);
      const exported = readBool(r);
      const type = readTypeNode(r);
      return typeParameters === undefined
        ? { ...span, kind: "type-alias", name, exported, type }
        : { ...span, kind: "type-alias", typeParameters, name, exported, type };
    }
    case 7:
      return { ...span, kind: "throw", expression: readExpression(r) };
    case 8: {
      const modeTag = readByte(r);
      const mode: "const" | "let" | "var" =
        modeTag === 0 ? "const" : modeTag === 1 ? "let" : "var";
      const dispTag = readByte(r);
      const exported = readBool(r);
      const count = readUint(r);
      const declarations: VariableBinding[] = [];
      for (let i = 0; i < count; i++) declarations.push(readVariableBinding(r));
      let out: VariableStatementNode = {
        ...span,
        kind: "variable",
        mode,
        exported,
        declarations,
      };
      if (dispTag === 1) out = { ...out, disposal: "sync" };
      else if (dispTag === 2) out = { ...out, disposal: "async" };
      return out;
    }
    case 9: {
      const sourceStart = readOptUint(r);
      const asyncFlag = readOptBool(r);
      const generator = readOptBool(r);
      const strict = readOptBool(r);
      const typeParameters = readTypeParameters(r);
      const overloads = readOptSpanList(r);
      const name = readStr(r);
      const exported = readBool(r);
      const receiver = readOptTypeNode(r);
      const parameters = readParameterList(r);
      const returnType = readOptTypeNode(r);
      const body = readStatement(r);
      let out: FunctionStatementNode = {
        ...span,
        kind: "function",
        name,
        exported,
        parameters,
        returnType,
        body,
      };
      if (sourceStart !== undefined) out = { ...out, sourceStart };
      if (asyncFlag !== undefined) out = { ...out, async: asyncFlag };
      if (generator !== undefined) out = { ...out, generator };
      if (strict !== undefined) out = { ...out, strict };
      if (typeParameters !== undefined) out = { ...out, typeParameters };
      if (overloads !== undefined) out = { ...out, overloads };
      if (receiver !== undefined) out = { ...out, receiver };
      return out;
    }
    case 10: {
      const test = readExpression(r);
      const consequent = readStatement(r);
      const alternate = readOptStatement(r);
      return { ...span, kind: "if", test, consequent, alternate };
    }
    case 11: {
      const object = readExpression(r);
      const body = readStatement(r);
      return { ...span, kind: "with", object, body };
    }
    case 12: {
      const test = readExpression(r);
      const body = readStatement(r);
      return { ...span, kind: "while", test, body };
    }
    case 13: {
      const test = readExpression(r);
      const body = readStatement(r);
      return { ...span, kind: "do-while", test, body };
    }
    case 14:
    case 15: {
      const awaitFlag = readOptBool(r);
      const target = readExpression(r);
      const iterable = readExpression(r);
      const body = readStatement(r);
      const kind: "for-in-assignment" | "for-of-assignment" =
        tag === 14 ? "for-in-assignment" : "for-of-assignment";
      return awaitFlag === undefined
        ? { ...span, kind, target, iterable, body }
        : { ...span, kind, await: awaitFlag, target, iterable, body };
    }
    case 16:
    case 17: {
      const awaitFlag = readOptBool(r);
      const dispTag = readByte(r);
      const modeTag = readByte(r);
      const mode: "const" | "let" | "var" =
        modeTag === 0 ? "const" : modeTag === 1 ? "let" : "var";
      const binding = readVariableBinding(r);
      const iterable = readExpression(r);
      const body = readStatement(r);
      const kind: "for-of" | "for-in" = tag === 16 ? "for-of" : "for-in";
      let out: ForIterStatementNode = {
        ...span,
        kind,
        mode,
        binding,
        iterable,
        body,
      };
      if (awaitFlag !== undefined) out = { ...out, await: awaitFlag };
      if (dispTag === 1) out = { ...out, disposal: "sync" };
      else if (dispTag === 2) out = { ...out, disposal: "async" };
      return out;
    }
    case 18: {
      const initializer = readOptStatement(r);
      const test = readOptExpression(r);
      const update = readOptExpression(r);
      const body = readStatement(r);
      return { ...span, kind: "for", initializer, test, update, body };
    }
    case 19:
      return { ...span, kind: "return", expression: readOptExpression(r) };
    case 20: {
      const name = readStr(r);
      const body = readStatement(r);
      return { ...span, kind: "label", name, body };
    }
    case 21: {
      const label = readOptStr(r);
      return label === undefined
        ? { ...span, kind: "break" }
        : { ...span, kind: "break", label };
    }
    case 22: {
      const label = readOptStr(r);
      return label === undefined
        ? { ...span, kind: "continue" }
        : { ...span, kind: "continue", label };
    }
    case 23:
      return { ...span, kind: "empty" };
    case 24:
      return { ...span, kind: "debugger" };
    case 25:
      return { ...span, kind: "expression", expression: readExpression(r) };
    case 26:
      return { ...span, kind: "import", declaration: readImportDeclaration(r) };
    case 27:
      return { ...span, kind: "export", declaration: readExportDeclaration(r) };
    case 28: {
      const declaration = readBool(r);
      const overloads = readOptSpanList(r);
      const value = readExpression(r);
      let out: ExportDefaultStatementNode = {
        ...span,
        kind: "export-default",
        declaration,
        value,
      };
      if (overloads !== undefined) out = { ...out, overloads };
      return out;
    }
    case 29: {
      const name = readStr(r);
      const exported = readBool(r);
      const body = readStatementList(r);
      return { ...span, kind: "namespace", name, exported, body };
    }
    case 30: {
      const exported = readBool(r);
      const local = readStr(r);
      const count = readUint(r);
      const parts: string[] = [];
      for (let i = 0; i < count; i++) parts.push(readStr(r));
      return { ...span, kind: "import-equals", exported, local, parts };
    }
    default:
      throw "syntax codec invalid statement tag";
  }
}

export function writeModuleTo(w: SyntaxBinaryWriter, module: Module): void {
  writeSpan(w, module);
  writeOptBool(w, module.strict);
  writeStatementList(w, module.statements);
  writeUint(w, module.imports.length);
  for (let i = 0; i < module.imports.length; i++) {
    const imp = module.imports[i];
    if (imp === undefined) throw "syntax codec module import invariant";
    writeImportDeclaration(w, imp);
  }
}

export function readModuleFrom(r: SyntaxBinaryReader): Module {
  const span = readSpan(r);
  const strict = readOptBool(r);
  const statements = readStatementList(r);
  const impCount = readUint(r);
  const imports: ImportDeclaration[] = [];
  for (let i = 0; i < impCount; i++) imports.push(readImportDeclaration(r));
  return strict === undefined
    ? { ...span, statements, imports }
    : { ...span, strict, statements, imports };
}

export function encodeModule(module: Module): Uint8Array {
  const w = createSyntaxWriter();
  writeModuleTo(w, module);
  return finishSyntaxWriter(w);
}

export function decodeModule(bytes: Uint8Array): Module {
  const r = createSyntaxReader(bytes);
  return readModuleFrom(r);
}
