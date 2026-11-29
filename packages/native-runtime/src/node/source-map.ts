import { invalidArgument } from "./coded-errors.ts";

interface SourceMapDocument {
  readonly version: number;
  readonly file?: string;
  readonly sourceRoot?: string;
  readonly sources?: readonly string[];
  readonly sourcesContent?: readonly (string | null)[];
  readonly names?: readonly string[];
  readonly mappings?: string;
  readonly sections?: readonly Section[];
}
interface Section {
  readonly offset: { readonly line: number; readonly column: number };
  readonly map: SourceMapDocument;
}
interface Mapping {
  readonly generatedLine: number;
  readonly generatedColumn: number;
  readonly originalSource: string | undefined;
  readonly originalLine: number | undefined;
  readonly originalColumn: number | undefined;
  readonly name: string | undefined;
}
interface Origin {
  readonly name: string | undefined;
  readonly fileName: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
}
const digits =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function copyDocument(payload: SourceMapDocument): SourceMapDocument {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    throw invalidArgument("payload", "an object", payload);
  const result = { ...payload };
  for (const key of Object.keys(result)) {
    const value: unknown = Reflect.get(result, key);
    if (Array.isArray(value)) Reflect.set(result, key, value.slice());
  }
  return result;
}

/** Decode each signed base64 VLQ separately so a malformed continuation
 * cannot consume a generated-line or segment separator. */
function decodeSegment(segment: string): number[] {
  const values: number[] = [];
  let value = 0;
  let shift = 0;
  for (let i = 0; i < segment.length; i++) {
    const digit = digits.indexOf(segment.charAt(i));
    if (digit < 0 || shift > 50)
      throw new TypeError("Invalid source map mapping");
    value += (digit % 32) * 2 ** shift;
    if (digit >= 32) shift += 5;
    else {
      if (!Number.isSafeInteger(value))
        throw new TypeError("Invalid source map mapping");
      const magnitude = Math.floor(value / 2);
      values.push(value % 2 === 0 ? magnitude : -magnitude);
      shift = 0;
      value = 0;
    }
  }
  if (shift !== 0) throw new TypeError("Incomplete source map mapping");
  return values;
}

function readMap(
  document: SourceMapDocument,
  mappings: Mapping[],
  line: number,
  column: number,
): void {
  if (document.sections !== undefined) {
    for (const section of document.sections) {
      if (section === undefined) continue;
      const { offset } = section;
      readMap(
        section.map,
        mappings,
        line + offset.line,
        offset.line === 0 ? column + offset.column : offset.column,
      );
    }
    return;
  }
  const encoded = document.mappings;
  const sources = document.sources;
  if (typeof encoded !== "string" || !Array.isArray(sources))
    throw invalidArgument(
      "payload",
      "a source map with mappings and sources",
      document,
    );
  let source = 0;
  let originalLine = 0;
  let originalColumn = 0;
  let name = 0;
  for (const generated of encoded.split(";")) {
    for (const segment of generated.split(",")) {
      if (segment === undefined || segment.length === 0) continue;
      const fields = decodeSegment(segment);
      const generatedDelta = fields[0];
      if (generatedDelta === undefined) continue;
      column += generatedDelta;
      const sourceDelta = fields[1],
        lineDelta = fields[2],
        columnDelta = fields[3],
        nameDelta = fields[4];
      if (
        sourceDelta === undefined ||
        lineDelta === undefined ||
        columnDelta === undefined
      ) {
        mappings.push({
          generatedLine: line,
          generatedColumn: column,
          originalSource: undefined,
          originalLine: undefined,
          originalColumn: undefined,
          name: undefined,
        });
        continue;
      }
      source += sourceDelta;
      originalLine += lineDelta;
      originalColumn += columnDelta;
      if (nameDelta !== undefined) name += nameDelta;
      mappings.push({
        generatedLine: line,
        generatedColumn: column,
        originalSource: sources[source],
        originalLine,
        originalColumn,
        name: nameDelta === undefined ? undefined : document.names?.[name],
      });
    }
    line++;
    column = 0;
  }
}

export class SourceMap {
  readonly #document: SourceMapDocument;
  readonly #mappings: Mapping[] = [];
  readonly #lengths: readonly number[] | undefined;

  constructor(
    payload: SourceMapDocument,
    options?: { lineLengths?: readonly number[] },
  ) {
    this.#document = copyDocument(payload);
    readMap(this.#document, this.#mappings, 0, 0);
    this.#mappings.sort(
      (a, b) =>
        a.generatedLine - b.generatedLine ||
        a.generatedColumn - b.generatedColumn,
    );
    const lengths = options?.lineLengths;
    this.#lengths =
      Array.isArray(lengths) && lengths.length !== 0 ? lengths : undefined;
  }
  get payload(): SourceMapDocument {
    return copyDocument(this.#document);
  }
  get lineLengths(): number[] | undefined {
    return this.#lengths?.slice();
  }
  findEntry(lineOffset: number, columnOffset: number): Partial<Mapping> {
    let low = 0;
    let high = this.#mappings.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      const entry = this.#mappings[middle];
      if (entry === undefined) break;
      if (
        entry.generatedLine > lineOffset ||
        (entry.generatedLine === lineOffset &&
          entry.generatedColumn > columnOffset)
      )
        high = middle;
      else low = middle + 1;
    }
    const entry = this.#mappings[low - 1];
    return entry === undefined ? {} : { ...entry };
  }
  findOrigin(lineNumber: number, columnNumber: number): Partial<Origin> {
    const entry = this.findEntry(lineNumber - 1, columnNumber - 1);
    const {
      generatedLine,
      generatedColumn,
      originalSource,
      originalLine,
      originalColumn,
      name,
    } = entry;
    if (
      generatedLine === undefined ||
      generatedColumn === undefined ||
      originalSource === undefined ||
      originalLine === undefined ||
      originalColumn === undefined
    )
      return {};
    return {
      name,
      fileName: originalSource,
      lineNumber: originalLine + lineNumber - generatedLine,
      columnNumber: originalColumn + columnNumber - generatedColumn,
    };
  }
}
