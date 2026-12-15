import { multibyteLabel } from "./multibyte-data.ts";
import { createMultibyteDecoder } from "./multibyte.ts";
import { singleByteIndexes } from "./single-byte-data.ts";
export { escapeUTF16, unescapeUTF16 } from "./legacy-uri.ts";
export {
  encodeURIString,
  decodeURIString,
  type URIEncodingResult,
} from "./uri.ts";
export { isWellFormedUTF16, toWellFormedUTF16 } from "./well-formed.ts";
import {
  asciiEndOfBytes,
  asciiEndOfText,
  copyLatin1,
  latin1Text,
} from "../latin1.ts";
import {
  appendString,
  createStringBuilder,
  finishString,
  type StringBuilder,
} from "../string-builder.ts";
import { utf8ByteLength, utf8Text, utf8WholeText, writeUTF8 } from "../utf8.ts";
/** Native implementations behind standard encoding globals. Node hosts keep their
 * built-in TextEncoder/TextDecoder; these functions are the native runtime core.
 * ASCII moves as one scan and one copy through the Latin-1 primitives
 * (../latin1.ts), other strings and valid input in bulk through the UTF-8
 * primitives (../utf8.ts); only what follows an invalid or split sequence
 * takes the byte state machine. */
export interface EncodeResult {
  readonly read: number;
  readonly written: number;
}

/** Start at a UTF-16 offset within the input. Counts are relative to that
 * offset. A scalar that does not fit is left for the next call. */
export function encodeUTF8Into(
  value: string,
  destination: Uint8Array,
  start: number = 0,
): EncodeResult {
  const length = value.length;
  if (!Number.isInteger(start) || start < 0 || start >= length)
    return { read: 0, written: 0 };
  const next = writeUTF8(value, start, length, destination, 0);
  return { read: next - start, written: utf8ByteLength(value, start, next) };
}
export function encodeUTF8(value: string): Uint8Array {
  const length = value.length;
  // ASCII text is its own encoding: one scan and one copy.
  if (asciiEndOfText(value, 0, length) === length) {
    const ascii = new Uint8Array(length);
    copyLatin1(value, 0, length, ascii, 0);
    return ascii;
  }
  const output = new Uint8Array(utf8ByteLength(value, 0, length));
  writeUTF8(value, 0, length, output, 0);
  return output;
}

export interface UTF8Decoder {
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  streaming: boolean;
  bomSeen: boolean;
  point: number;
  needed: number;
  seen: number;
  lower: number;
  upper: number;
}
export function createUTF8Decoder(
  fatal: boolean = false,
  ignoreBOM: boolean = false,
): UTF8Decoder {
  return {
    fatal,
    ignoreBOM,
    streaming: false,
    bomSeen: false,
    point: 0,
    needed: 0,
    seen: 0,
    lower: 0x80,
    upper: 0xbf,
  };
}
function resetSequence(state: UTF8Decoder): void {
  state.point = 0;
  state.needed = 0;
  state.seen = 0;
  state.lower = 0x80;
  state.upper = 0xbf;
}
/** Undefined is the internal fatal-error result. The standard-global adapter must
 * throw TypeError; the core does not substitute a differently branded exception. */
export function decodeUTF8(
  state: UTF8Decoder,
  input: Uint8Array,
  stream: boolean = false,
): string | undefined {
  if (!state.streaming) {
    resetSequence(state);
    state.bomSeen = false;
  }
  state.streaming = stream;
  if (state.needed !== 0) return decodeSequences(state, input, 0, "", stream);
  // Outside a sequence, the valid run from the start (after a dropped byte
  // order mark) decodes in bulk; only what follows it needs the state
  // machine.
  const length = input.length;
  let begin = 0;
  if (
    !state.bomSeen &&
    !state.ignoreBOM &&
    length >= 3 &&
    input[0] === 0xef &&
    input[1] === 0xbb &&
    input[2] === 0xbf
  )
    begin = 3;
  // ASCII input is its own text: one scan and one copy.
  if (asciiEndOfBytes(input, begin, length) === length) {
    if (length > 0) state.bomSeen = true;
    return latin1Text(input, begin, length);
  }
  // Other valid input decodes in one bulk call ("" otherwise, which a
  // nonempty valid range never decodes to).
  const whole = utf8WholeText(input, begin, length);
  if (whole.length > 0 || begin === length) {
    if (length > 0) state.bomSeen = true;
    return whole;
  }
  const text = utf8Text(input, begin, length),
    // One unit per byte only when every byte was ASCII.
    end =
      text.length === length - begin
        ? length
        : begin + utf8ByteLength(text, 0, text.length);
  if (end > 0) state.bomSeen = true;
  return decodeSequences(state, input, end, text, stream);
}
/** Decodes input from `index` with the byte state machine (continuing
 * `state`'s pending sequence), after the already decoded `prefix`. */
function decodeSequences(
  state: UTF8Decoder,
  input: Uint8Array,
  index: number,
  prefix: string,
  stream: boolean,
): string | undefined {
  const length = input.length;
  // The decoded pieces, joined once: one copy of each unit.
  let bomSeen = state.bomSeen;
  const parts: string[] = prefix === "" ? [] : [prefix];
  function append(point: number): void {
    if (!bomSeen) {
      bomSeen = true;
      if (!state.ignoreBOM && point === 0xfeff) return;
    }
    parts.push(String.fromCodePoint(point));
  }
  for (; index < length; index++) {
    const byte = input[index];
    if (byte === undefined) throw "UTF8_INPUT_INVARIANT";
    if (state.needed === 0) {
      if (byte <= 0x7f) {
        // The ASCII run from here, in bulk.
        const end = asciiEndOfBytes(input, index + 1, length);
        bomSeen = true;
        parts.push(latin1Text(input, index, end));
        index = end - 1;
        continue;
      }
      if (byte >= 0xc2 && byte <= 0xdf) {
        state.needed = 1;
        state.point = byte & 31;
      } else if (byte >= 0xe0 && byte <= 0xef) {
        state.needed = 2;
        state.point = byte & 15;
        if (byte === 0xe0) state.lower = 0xa0;
        if (byte === 0xed) state.upper = 0x9f;
      } else if (byte >= 0xf0 && byte <= 0xf4) {
        state.needed = 3;
        state.point = byte & 7;
        if (byte === 0xf0) state.lower = 0x90;
        if (byte === 0xf4) state.upper = 0x8f;
      } else {
        if (state.fatal) {
          resetSequence(state);
          state.bomSeen = false;
          state.streaming = false;
          return undefined;
        }
        append(0xfffd);
      }
      continue;
    }
    if (byte < state.lower || byte > state.upper) {
      resetSequence(state);
      if (state.fatal) {
        state.bomSeen = false;
        state.streaming = false;
        return undefined;
      }
      append(0xfffd);
      index--;
      continue;
    }
    state.lower = 0x80;
    state.upper = 0xbf;
    state.point = (state.point << 6) | (byte & 63);
    state.seen++;
    if (state.seen === state.needed) {
      const point = state.point;
      resetSequence(state);
      append(point);
    }
  }
  if (!stream && state.needed !== 0) {
    resetSequence(state);
    if (state.fatal) {
      state.bomSeen = false;
      state.streaming = false;
      return undefined;
    }
    append(0xfffd);
  }
  state.bomSeen = bomSeen;
  return parts.join("");
}

export interface NativeTextEncoder {
  readonly encoding: "utf-8";
  readonly encode: (input?: string) => Uint8Array;
  readonly encodeInto: (input: string, destination: Uint8Array) => EncodeResult;
}
export function createNativeTextEncoder(): NativeTextEncoder {
  return {
    encoding: "utf-8",
    encode: (input: string = "") => encodeUTF8(input),
    encodeInto: (input, destination) => encodeUTF8Into(input, destination),
  };
}
export interface DecoderOptions {
  readonly fatal?: boolean;
  readonly ignoreBOM?: boolean;
}
export interface DecodeOptions {
  readonly stream?: boolean;
}
export interface NativeTextDecoder {
  readonly encoding: string;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  readonly decode: (input?: Uint8Array, options?: DecodeOptions) => string;
}
function asciiSpace(unit: number): boolean {
  return unit === 9 || unit === 10 || unit === 12 || unit === 13 || unit === 32;
}
function encodingLabel(label: string): string {
  if (label === "utf-8" || label === "utf8") return "utf-8";
  const length = label.length;
  let first = 0,
    last = length;
  while (first < last && asciiSpace(label.charCodeAt(first))) first++;
  while (last > first && asciiSpace(label.charCodeAt(last - 1))) last--;
  let upperAt = -1;
  for (let i = first; i < last; i++) {
    const unit = label.charCodeAt(i);
    if (unit >= 65 && unit <= 90) {
      upperAt = i;
      break;
    }
  }
  if (upperAt < 0)
    return first === 0 && last === length ? label : label.slice(first, last);
  const out = createStringBuilder();
  let runStart = first;
  for (let i = upperAt; i < last; i++) {
    const unit = label.charCodeAt(i);
    if (unit >= 65 && unit <= 90) {
      if (i > runStart) appendString(out, label.slice(runStart, i));
      appendString(out, String.fromCharCode(unit + 32));
      runStart = i + 1;
    }
  }
  if (runStart < last) appendString(out, label.slice(runStart, last));
  return finishString(out);
}
function unicodeDecoderLabel(label: string): string | undefined {
  switch (label) {
    case "utf-8":
    case "utf8":
    case "unicode-1-1-utf-8":
    case "unicode11utf8":
    case "unicode20utf8":
    case "x-unicode20utf8":
      return "utf-8";
    case "utf-16be":
    case "unicodefffe":
      return "utf-16be";
    case "utf-16le":
    case "utf-16":
    case "unicode":
    case "unicodefeff":
    case "ucs-2":
    case "csunicode":
    case "iso-10646-ucs-2":
      return "utf-16le";
    case "x-user-defined":
      return label;
    default:
      return undefined;
  }
}

interface SingleByteEncoding {
  readonly name: string;
  readonly base: number;
  readonly windows1252: boolean;
}

function singleByteEntry(
  name: string,
  row: number,
  windows1252: boolean = false,
): SingleByteEncoding {
  return { name, base: row * 128, windows1252 };
}

function singleByteLabel(label: string): SingleByteEncoding | undefined {
  switch (label) {
    case "windows-1252":
    case "ansi_x3.4-1968":
    case "ascii":
    case "cp1252":
    case "cp819":
    case "csisolatin1":
    case "ibm819":
    case "iso-8859-1":
    case "iso-ir-100":
    case "iso8859-1":
    case "iso88591":
    case "iso_8859-1":
    case "iso_8859-1:1987":
    case "l1":
    case "latin1":
    case "us-ascii":
    case "x-cp1252":
      return singleByteEntry("windows-1252", 20, true);
    case "ibm866":
    case "866":
    case "cp866":
    case "csibm866":
      return singleByteEntry("ibm866", 0);
    case "iso-8859-2":
    case "csisolatin2":
    case "iso-ir-101":
    case "iso8859-2":
    case "iso88592":
    case "iso_8859-2":
    case "iso_8859-2:1987":
    case "l2":
    case "latin2":
      return singleByteEntry("iso-8859-2", 1);
    case "iso-8859-3":
    case "csisolatin3":
    case "iso-ir-109":
    case "iso8859-3":
    case "iso88593":
    case "iso_8859-3":
    case "iso_8859-3:1988":
    case "l3":
    case "latin3":
      return singleByteEntry("iso-8859-3", 2);
    case "iso-8859-4":
    case "csisolatin4":
    case "iso-ir-110":
    case "iso8859-4":
    case "iso88594":
    case "iso_8859-4":
    case "iso_8859-4:1988":
    case "l4":
    case "latin4":
      return singleByteEntry("iso-8859-4", 3);
    case "iso-8859-5":
    case "csisolatincyrillic":
    case "cyrillic":
    case "iso-ir-144":
    case "iso8859-5":
    case "iso88595":
    case "iso_8859-5":
    case "iso_8859-5:1988":
      return singleByteEntry("iso-8859-5", 4);
    case "iso-8859-6":
    case "arabic":
    case "asmo-708":
    case "csiso88596e":
    case "csiso88596i":
    case "csisolatinarabic":
    case "ecma-114":
    case "iso-8859-6-e":
    case "iso-8859-6-i":
    case "iso-ir-127":
    case "iso8859-6":
    case "iso88596":
    case "iso_8859-6":
    case "iso_8859-6:1987":
      return singleByteEntry("iso-8859-6", 5);
    case "iso-8859-7":
    case "csisolatingreek":
    case "ecma-118":
    case "elot_928":
    case "greek":
    case "greek8":
    case "iso-ir-126":
    case "iso8859-7":
    case "iso88597":
    case "iso_8859-7":
    case "iso_8859-7:1987":
    case "sun_eu_greek":
      return singleByteEntry("iso-8859-7", 6);
    case "iso-8859-8":
    case "csiso88598e":
    case "csisolatinhebrew":
    case "hebrew":
    case "iso-8859-8-e":
    case "iso-ir-138":
    case "iso8859-8":
    case "iso88598":
    case "iso_8859-8":
    case "iso_8859-8:1988":
    case "visual":
      return singleByteEntry("iso-8859-8", 7);
    case "iso-8859-8-i":
    case "csiso88598i":
    case "logical":
      return singleByteEntry("iso-8859-8-i", 8);
    case "iso-8859-10":
    case "csisolatin6":
    case "iso-ir-157":
    case "iso8859-10":
    case "iso885910":
    case "l6":
    case "latin6":
      return singleByteEntry("iso-8859-10", 9);
    case "iso-8859-13":
    case "iso8859-13":
    case "iso885913":
      return singleByteEntry("iso-8859-13", 10);
    case "iso-8859-14":
    case "iso8859-14":
    case "iso885914":
      return singleByteEntry("iso-8859-14", 11);
    case "iso-8859-15":
    case "csisolatin9":
    case "iso8859-15":
    case "iso885915":
    case "iso_8859-15":
    case "l9":
      return singleByteEntry("iso-8859-15", 12);
    case "iso-8859-16":
      return singleByteEntry("iso-8859-16", 13);
    case "koi8-r":
    case "cskoi8r":
    case "koi":
    case "koi8":
    case "koi8_r":
      return singleByteEntry("koi8-r", 14);
    case "koi8-u":
    case "koi8-ru":
      return singleByteEntry("koi8-u", 15);
    case "macintosh":
    case "csmacintosh":
    case "mac":
    case "x-mac-roman":
      return singleByteEntry("macintosh", 16);
    case "windows-874":
    case "dos-874":
    case "iso-8859-11":
    case "iso8859-11":
    case "iso885911":
    case "tis-620":
      return singleByteEntry("windows-874", 17);
    case "windows-1250":
    case "cp1250":
    case "x-cp1250":
      return singleByteEntry("windows-1250", 18);
    case "windows-1251":
    case "cp1251":
    case "x-cp1251":
      return singleByteEntry("windows-1251", 19);
    case "windows-1253":
    case "cp1253":
    case "x-cp1253":
      return singleByteEntry("windows-1253", 21);
    case "windows-1254":
    case "cp1254":
    case "csisolatin5":
    case "iso-8859-9":
    case "iso-ir-148":
    case "iso8859-9":
    case "iso88599":
    case "iso_8859-9":
    case "iso_8859-9:1989":
    case "l5":
    case "latin5":
    case "x-cp1254":
      return singleByteEntry("windows-1254", 22);
    case "windows-1255":
    case "cp1255":
    case "x-cp1255":
      return singleByteEntry("windows-1255", 23);
    case "windows-1256":
    case "cp1256":
    case "x-cp1256":
      return singleByteEntry("windows-1256", 24);
    case "windows-1257":
    case "cp1257":
    case "x-cp1257":
      return singleByteEntry("windows-1257", 25);
    case "windows-1258":
    case "cp1258":
    case "x-cp1258":
      return singleByteEntry("windows-1258", 26);
    case "x-mac-cyrillic":
    case "x-mac-ukrainian":
      return singleByteEntry("x-mac-cyrillic", 27);
    default:
      return undefined;
  }
}

function writeUTF8BMP(scratch: Uint8Array, pos: number, code: number): number {
  if (code < 0x80) {
    scratch[pos] = code;
    return pos + 1;
  }
  if (code < 0x800) {
    scratch[pos] = 0xc0 | (code >>> 6);
    scratch[pos + 1] = 0x80 | (code & 63);
    return pos + 2;
  }
  scratch[pos] = 0xe0 | (code >>> 12);
  scratch[pos + 1] = 0x80 | ((code >>> 6) & 63);
  scratch[pos + 2] = 0x80 | (code & 63);
  return pos + 3;
}

function singleByteDecoder(
  input: Uint8Array,
  encoding: SingleByteEncoding,
  fatal: boolean,
): string | undefined {
  const length = input.length;
  if (length === 0) return "";
  const asciiEnd = asciiEndOfBytes(input, 0, length);
  if (asciiEnd === length) return latin1Text(input, 0, length);
  const base = encoding.base;
  if (encoding.windows1252) {
    // In windows-1252, every byte outside 0x80..0x9F maps to its own code unit.
    let i = asciiEnd;
    while (i < length) {
      const b = input[i] ?? 0;
      if ((b & 0xe0) === 0x80) break;
      i++;
    }
    if (i === length) return latin1Text(input, 0, length);
    const out = createStringBuilder();
    const scratch = new Uint8Array(
      Math.min(4096, Math.max(64, (length - i) * 3)),
    );
    let scratchPos = 0;
    const scratchLimit = scratch.length - 4;
    if (i > 0) appendString(out, latin1Text(input, 0, i));
    while (i < length) {
      const b = input[i] ?? 0;
      if ((b & 0xe0) !== 0x80) {
        if (scratchPos > 0) {
          appendString(out, utf8WholeText(scratch, 0, scratchPos));
          scratchPos = 0;
        }
        const runStart = i;
        i++;
        while (i < length) {
          const next = input[i] ?? 0;
          if ((next & 0xe0) === 0x80) break;
          i++;
        }
        appendString(out, latin1Text(input, runStart, i));
        continue;
      }
      const mapped = singleByteIndexes.charCodeAt(base + (b - 128));
      let code = mapped;
      if (mapped === 0) {
        if (fatal) return undefined;
        code = 0xfffd;
      }
      if (scratchPos > scratchLimit) {
        appendString(out, utf8WholeText(scratch, 0, scratchPos));
        scratchPos = 0;
      }
      scratchPos = writeUTF8BMP(scratch, scratchPos, code);
      i++;
    }
    if (scratchPos > 0)
      appendString(out, utf8WholeText(scratch, 0, scratchPos));
    return finishString(out);
  }
  const out = createStringBuilder();
  const scratch = new Uint8Array(
    Math.min(4096, Math.max(64, (length - asciiEnd) * 3)),
  );
  let scratchPos = 0;
  const scratchLimit = scratch.length - 4;
  let i = 0;
  if (asciiEnd > 0) {
    appendString(out, latin1Text(input, 0, asciiEnd));
    i = asciiEnd;
  }
  while (i < length) {
    const byte = input[i] ?? 0;
    if (byte < 128) {
      const runEnd = asciiEndOfBytes(input, i + 1, length);
      if (runEnd - i >= 8) {
        if (scratchPos > 0) {
          appendString(out, utf8WholeText(scratch, 0, scratchPos));
          scratchPos = 0;
        }
        appendString(out, latin1Text(input, i, runEnd));
        i = runEnd;
        continue;
      }
      if (scratchPos > scratchLimit) {
        appendString(out, utf8WholeText(scratch, 0, scratchPos));
        scratchPos = 0;
      }
      scratch[scratchPos++] = byte;
      i++;
      continue;
    }
    const mapped = singleByteIndexes.charCodeAt(base + (byte - 128));
    let code = mapped;
    if (mapped === 0) {
      if (fatal) return undefined;
      code = 0xfffd;
    }
    if (scratchPos > scratchLimit) {
      appendString(out, utf8WholeText(scratch, 0, scratchPos));
      scratchPos = 0;
    }
    scratchPos = writeUTF8BMP(scratch, scratchPos, code);
    i++;
  }
  if (scratchPos > 0) appendString(out, utf8WholeText(scratch, 0, scratchPos));
  return finishString(out);
}

function decodeUserDefined(input: Uint8Array): string {
  const length = input.length;
  if (length === 0) return "";
  const asciiEnd = asciiEndOfBytes(input, 0, length);
  if (asciiEnd === length) return latin1Text(input, 0, length);
  const out = createStringBuilder();
  const scratch = new Uint8Array(
    Math.min(4096, Math.max(64, (length - asciiEnd) * 3)),
  );
  let scratchPos = 0;
  const scratchLimit = scratch.length - 4;
  let i = 0;
  if (asciiEnd > 0) {
    appendString(out, latin1Text(input, 0, asciiEnd));
    i = asciiEnd;
  }
  while (i < length) {
    const byte = input[i] ?? 0;
    if (byte < 128) {
      const runEnd = asciiEndOfBytes(input, i + 1, length);
      if (runEnd - i >= 8) {
        if (scratchPos > 0) {
          appendString(out, utf8WholeText(scratch, 0, scratchPos));
          scratchPos = 0;
        }
        appendString(out, latin1Text(input, i, runEnd));
        i = runEnd;
        continue;
      }
      if (scratchPos > scratchLimit) {
        appendString(out, utf8WholeText(scratch, 0, scratchPos));
        scratchPos = 0;
      }
      scratch[scratchPos++] = byte;
      i++;
      continue;
    }
    if (scratchPos > scratchLimit) {
      appendString(out, utf8WholeText(scratch, 0, scratchPos));
      scratchPos = 0;
    }
    scratchPos = writeUTF8BMP(scratch, scratchPos, 0xf780 + byte - 128);
    i++;
  }
  if (scratchPos > 0) appendString(out, utf8WholeText(scratch, 0, scratchPos));
  return finishString(out);
}

const decoderKindUTF8 = 0;
const decoderKindSingleByte = 1;
const decoderKindUserDefined = 2;
const decoderKindUTF16LE = 3;
const decoderKindUTF16BE = 4;
const decoderKindMultibyte = 5;

export interface TextDecoderState {
  readonly encoding: string;
  readonly kind: number;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  readonly single: SingleByteEncoding | undefined;
  utf8: UTF8Decoder | undefined;
  utf16Byte: number;
  utf16Lead: number;
  utf16SeenBOM: boolean;
  utf16Streaming: boolean;
  multibyte:
    ((input: Uint8Array, stream: boolean) => string | undefined) | undefined;
}

function flushUTF16Chunk(
  out: StringBuilder | undefined,
  scratch: Uint8Array,
  scratchPos: number,
  scratchMode: number,
): StringBuilder {
  const builder = out ?? createStringBuilder();
  if (scratchPos > 0) {
    appendString(
      builder,
      scratchMode === 1
        ? latin1Text(scratch, 0, scratchPos)
        : utf8WholeText(scratch, 0, scratchPos),
    );
  }
  return builder;
}

function decodeUTF16WithState(
  state: TextDecoderState,
  input: Uint8Array,
  stream: boolean,
): string | undefined {
  if (!state.utf16Streaming) {
    state.utf16Byte = -1;
    state.utf16Lead = -1;
    state.utf16SeenBOM = false;
  }
  state.utf16Streaming = stream;
  const little = state.kind === decoderKindUTF16LE;
  const fatal = state.fatal;
  const ignoreBOM = state.ignoreBOM;
  const length = input.length;
  let byte = state.utf16Byte;
  let lead = state.utf16Lead;
  let seenBOM = state.utf16SeenBOM;
  let i = 0;

  if (length === 0) {
    if (!stream && (byte >= 0 || lead >= 0)) {
      state.utf16Byte = -1;
      state.utf16Lead = -1;
      if (fatal) {
        state.utf16SeenBOM = false;
        state.utf16Streaming = false;
        return undefined;
      }
      state.utf16SeenBOM = true;
      return "\ufffd";
    }
    return "";
  }

  let out: StringBuilder | undefined = undefined;
  const scratchCap = Math.min(16384, Math.max(64, length));
  const scratch = new Uint8Array(scratchCap);
  const scratchLimit = scratchCap - 5;
  let scratchPos = 0;
  let scratchMode = 0; // 0 = empty, 1 = latin1 bytes, 2 = utf8 bytes

  // Resolve any carried-over odd byte from a previous streaming chunk.
  if (byte >= 0) {
    const next = input[0] ?? 0;
    const unit = little ? (next << 8) | byte : (byte << 8) | next;
    byte = -1;
    i = 1;
    if (lead >= 0) {
      if (unit >= 0xdc00 && unit <= 0xdfff) {
        seenBOM = true;
        const point = 0x10000 + ((lead - 0xd800) << 10) + (unit - 0xdc00);
        scratchMode = 2;
        scratch[0] = 0xf0 | (point >>> 18);
        scratch[1] = 0x80 | ((point >>> 12) & 63);
        scratch[2] = 0x80 | ((point >>> 6) & 63);
        scratch[3] = 0x80 | (point & 63);
        scratchPos = 4;
        lead = -1;
      } else {
        lead = -1;
        if (fatal) {
          state.utf16Byte = -1;
          state.utf16Lead = -1;
          state.utf16SeenBOM = false;
          state.utf16Streaming = false;
          return undefined;
        }
        seenBOM = true;
        scratchMode = 2;
        scratchPos = writeUTF8BMP(scratch, 0, 0xfffd);
        if (unit >= 0xd800 && unit <= 0xdbff) {
          lead = unit;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) {
          if (fatal) {
            state.utf16Byte = -1;
            state.utf16Lead = -1;
            state.utf16SeenBOM = false;
            state.utf16Streaming = false;
            return undefined;
          }
          scratchPos = writeUTF8BMP(scratch, scratchPos, 0xfffd);
        } else {
          scratchPos = writeUTF8BMP(scratch, scratchPos, unit);
        }
      }
    } else if (unit >= 0xd800 && unit <= 0xdbff) {
      seenBOM = true;
      lead = unit;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      if (fatal) {
        state.utf16Byte = -1;
        state.utf16Lead = -1;
        state.utf16SeenBOM = false;
        state.utf16Streaming = false;
        return undefined;
      }
      seenBOM = true;
      scratchMode = 2;
      scratchPos = writeUTF8BMP(scratch, 0, 0xfffd);
    } else if (!seenBOM && unit === 0xfeff && !ignoreBOM) {
      seenBOM = true;
    } else {
      seenBOM = true;
      if (unit <= 0xff) {
        scratchMode = 1;
        scratch[0] = unit;
        scratchPos = 1;
      } else {
        scratchMode = 2;
        scratchPos = writeUTF8BMP(scratch, 0, unit);
      }
    }
  }

  // Handle initial BOM once at the start of the first unit.
  if (!seenBOM && lead < 0 && i + 1 < length) {
    const b0 = input[i] ?? 0;
    const b1 = input[i + 1] ?? 0;
    const unit = little ? (b1 << 8) | b0 : (b0 << 8) | b1;
    if (unit === 0xfeff && !ignoreBOM) {
      seenBOM = true;
      i += 2;
    }
  }

  // Resolve any carried-over lead surrogate before entering the bulk pair loop.
  if (lead >= 0 && i + 1 < length) {
    const b0 = input[i] ?? 0;
    const b1 = input[i + 1] ?? 0;
    const unit = little ? (b1 << 8) | b0 : (b0 << 8) | b1;
    i += 2;
    if (unit >= 0xdc00 && unit <= 0xdfff) {
      seenBOM = true;
      if (scratchMode === 1 && scratchPos > 0) {
        out = flushUTF16Chunk(out, scratch, scratchPos, 1);
        scratchPos = 0;
      }
      scratchMode = 2;
      const point = 0x10000 + ((lead - 0xd800) << 10) + (unit - 0xdc00);
      scratch[scratchPos] = 0xf0 | (point >>> 18);
      scratch[scratchPos + 1] = 0x80 | ((point >>> 12) & 63);
      scratch[scratchPos + 2] = 0x80 | ((point >>> 6) & 63);
      scratch[scratchPos + 3] = 0x80 | (point & 63);
      scratchPos += 4;
      lead = -1;
    } else {
      lead = -1;
      if (fatal) {
        state.utf16Byte = -1;
        state.utf16Lead = -1;
        state.utf16SeenBOM = false;
        state.utf16Streaming = false;
        return undefined;
      }
      seenBOM = true;
      if (scratchMode === 1 && scratchPos > 0) {
        out = flushUTF16Chunk(out, scratch, scratchPos, 1);
        scratchPos = 0;
      }
      scratchMode = 2;
      scratchPos = writeUTF8BMP(scratch, scratchPos, 0xfffd);
      if (unit >= 0xd800 && unit <= 0xdbff) {
        lead = unit;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) {
        if (fatal) {
          state.utf16Byte = -1;
          state.utf16Lead = -1;
          state.utf16SeenBOM = false;
          state.utf16Streaming = false;
          return undefined;
        }
        scratchPos = writeUTF8BMP(scratch, scratchPos, 0xfffd);
      } else {
        scratchPos = writeUTF8BMP(scratch, scratchPos, unit);
      }
    }
  }

  // Main bulk pair loop (byte < 0 and lead < 0). All loop variables are
  // uncaptured locals so they stay in registers.
  const pairLimit = length - 1;
  while (i < pairLimit && lead < 0) {
    seenBOM = true;
    const hi = little ? (input[i + 1] ?? 0) : (input[i] ?? 0);
    if (hi === 0 && scratchMode !== 2) {
      scratchMode = 1;
      const maxPairs = Math.min(
        (pairLimit - i + 1) >>> 1,
        scratchCap - scratchPos,
      );
      const end = i + maxPairs * 2;
      if (little) {
        while (i < end) {
          if ((input[i + 1] ?? 0) !== 0) break;
          scratch[scratchPos++] = input[i] ?? 0;
          i += 2;
        }
      } else {
        while (i < end) {
          if ((input[i] ?? 0) !== 0) break;
          scratch[scratchPos++] = input[i + 1] ?? 0;
          i += 2;
        }
      }
      if (scratchPos >= scratchCap) {
        out = flushUTF16Chunk(out, scratch, scratchPos, 1);
        scratchPos = 0;
        scratchMode = 0;
      }
      continue;
    }
    if (scratchMode === 1 && scratchPos > 0) {
      out = flushUTF16Chunk(out, scratch, scratchPos, 1);
      scratchPos = 0;
    }
    scratchMode = 2;
    while (i < pairLimit && scratchPos <= scratchLimit) {
      const c0 = input[i] ?? 0;
      const c1 = input[i + 1] ?? 0;
      const unit = little ? (c1 << 8) | c0 : (c0 << 8) | c1;
      if (unit < 0x80) {
        scratch[scratchPos++] = unit;
        i += 2;
      } else if (unit < 0x800) {
        scratch[scratchPos] = 0xc0 | (unit >>> 6);
        scratch[scratchPos + 1] = 0x80 | (unit & 63);
        scratchPos += 2;
        i += 2;
      } else if (unit < 0xd800 || unit > 0xdfff) {
        scratch[scratchPos] = 0xe0 | (unit >>> 12);
        scratch[scratchPos + 1] = 0x80 | ((unit >>> 6) & 63);
        scratch[scratchPos + 2] = 0x80 | (unit & 63);
        scratchPos += 3;
        i += 2;
      } else if (unit <= 0xdbff) {
        if (i + 3 < length) {
          const n0 = input[i + 2] ?? 0;
          const n1 = input[i + 3] ?? 0;
          const low = little ? (n1 << 8) | n0 : (n0 << 8) | n1;
          if (low >= 0xdc00 && low <= 0xdfff) {
            const point = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
            scratch[scratchPos] = 0xf0 | (point >>> 18);
            scratch[scratchPos + 1] = 0x80 | ((point >>> 12) & 63);
            scratch[scratchPos + 2] = 0x80 | ((point >>> 6) & 63);
            scratch[scratchPos + 3] = 0x80 | (point & 63);
            scratchPos += 4;
            i += 4;
            continue;
          }
          if (fatal) {
            state.utf16Byte = -1;
            state.utf16Lead = -1;
            state.utf16SeenBOM = false;
            state.utf16Streaming = false;
            return undefined;
          }
          scratch[scratchPos] = 0xef;
          scratch[scratchPos + 1] = 0xbf;
          scratch[scratchPos + 2] = 0xbd;
          scratchPos += 3;
          i += 2;
          continue;
        }
        lead = unit;
        i += 2;
        break;
      } else {
        if (fatal) {
          state.utf16Byte = -1;
          state.utf16Lead = -1;
          state.utf16SeenBOM = false;
          state.utf16Streaming = false;
          return undefined;
        }
        scratch[scratchPos] = 0xef;
        scratch[scratchPos + 1] = 0xbf;
        scratch[scratchPos + 2] = 0xbd;
        scratchPos += 3;
        i += 2;
      }
    }
    if (scratchPos > scratchLimit) {
      out = flushUTF16Chunk(out, scratch, scratchPos, 2);
      scratchPos = 0;
      scratchMode = 0;
    }
  }

  if (i < length) byte = input[i] ?? 0;
  if (!stream && (byte >= 0 || lead >= 0)) {
    byte = -1;
    lead = -1;
    if (fatal) {
      state.utf16Byte = -1;
      state.utf16Lead = -1;
      state.utf16SeenBOM = false;
      state.utf16Streaming = false;
      return undefined;
    }
    seenBOM = true;
    if (scratchMode === 1 && scratchPos > 0) {
      out = flushUTF16Chunk(out, scratch, scratchPos, 1);
      scratchPos = 0;
    } else if (scratchPos > scratchLimit) {
      out = flushUTF16Chunk(out, scratch, scratchPos, 2);
      scratchPos = 0;
    }
    scratchMode = 2;
    scratchPos = writeUTF8BMP(scratch, scratchPos, 0xfffd);
  }
  state.utf16Byte = byte;
  state.utf16Lead = lead;
  state.utf16SeenBOM = seenBOM;
  if (out === undefined) {
    if (scratchPos === 0) return "";
    return scratchMode === 1
      ? latin1Text(scratch, 0, scratchPos)
      : utf8WholeText(scratch, 0, scratchPos);
  }
  if (scratchPos > 0)
    out = flushUTF16Chunk(out, scratch, scratchPos, scratchMode);
  return finishString(out);
}

export function tryCreateTextDecoderState(
  label: string = "utf-8",
  fatal: boolean = false,
  ignoreBOM: boolean = false,
): TextDecoderState | undefined {
  if (label === "utf-8" || label === "utf8") {
    return {
      encoding: "utf-8",
      kind: decoderKindUTF8,
      fatal,
      ignoreBOM,
      single: undefined,
      utf8: undefined,
      utf16Byte: -1,
      utf16Lead: -1,
      utf16SeenBOM: false,
      utf16Streaming: false,
      multibyte: undefined,
    };
  }
  const normalized = encodingLabel(label);
  const unicode = unicodeDecoderLabel(normalized);
  if (unicode !== undefined) {
    const kind =
      unicode === "utf-8"
        ? decoderKindUTF8
        : unicode === "utf-16le"
          ? decoderKindUTF16LE
          : unicode === "utf-16be"
            ? decoderKindUTF16BE
            : decoderKindUserDefined;
    return {
      encoding: unicode,
      kind,
      fatal,
      ignoreBOM,
      single: undefined,
      utf8: undefined,
      utf16Byte: -1,
      utf16Lead: -1,
      utf16SeenBOM: false,
      utf16Streaming: false,
      multibyte: undefined,
    };
  }
  const single = singleByteLabel(normalized);
  if (single !== undefined) {
    return {
      encoding: single.name,
      kind: decoderKindSingleByte,
      fatal,
      ignoreBOM,
      single,
      utf8: undefined,
      utf16Byte: -1,
      utf16Lead: -1,
      utf16SeenBOM: false,
      utf16Streaming: false,
      multibyte: undefined,
    };
  }
  const multibyte = multibyteLabel(normalized);
  if (multibyte === undefined) return undefined;
  return {
    encoding: multibyte,
    kind: decoderKindMultibyte,
    fatal,
    ignoreBOM,
    single: undefined,
    utf8: undefined,
    utf16Byte: -1,
    utf16Lead: -1,
    utf16SeenBOM: false,
    utf16Streaming: false,
    multibyte: undefined,
  };
}

export function createTextDecoderState(
  label: string = "utf-8",
  fatal: boolean = false,
  ignoreBOM: boolean = false,
): TextDecoderState {
  const state = tryCreateTextDecoderState(label, fatal, ignoreBOM);
  if (state === undefined)
    throw new RangeError('The "' + label + '" encoding is not supported');
  return state;
}

export function decodeTextWithState(
  state: TextDecoderState,
  input: Uint8Array,
  stream: boolean = false,
): string | undefined {
  const kind = state.kind;
  if (kind === decoderKindUTF8) {
    let utf8 = state.utf8;
    if (utf8 === undefined) {
      utf8 = createUTF8Decoder(state.fatal, state.ignoreBOM);
      state.utf8 = utf8;
    }
    return decodeUTF8(utf8, input, stream);
  }
  if (kind === decoderKindSingleByte) {
    const single = state.single;
    if (single === undefined) return undefined;
    return singleByteDecoder(input, single, state.fatal);
  }
  if (kind === decoderKindUTF16LE || kind === decoderKindUTF16BE)
    return decodeUTF16WithState(state, input, stream);
  if (kind === decoderKindUserDefined) return decodeUserDefined(input);
  let decodeMulti = state.multibyte;
  if (decodeMulti === undefined) {
    decodeMulti = createMultibyteDecoder(state.encoding, state.fatal);
    state.multibyte = decodeMulti;
  }
  return decodeMulti(input, stream);
}

export function createNativeTextDecoder(
  label: string = "utf-8",
  options: DecoderOptions | undefined = undefined,
): NativeTextDecoder {
  const fatal = options?.fatal ?? false;
  const ignoreBOM = options?.ignoreBOM ?? false;
  const state = createTextDecoderState(label, fatal, ignoreBOM);
  return {
    encoding: state.encoding,
    fatal,
    ignoreBOM,
    decode: (
      input: Uint8Array = new Uint8Array(0),
      decodeOptions: DecodeOptions | undefined = undefined,
    ): string => {
      const stream = decodeOptions?.stream ?? false;
      const value = decodeTextWithState(state, input, stream);
      if (value === undefined)
        throw new TypeError(
          "The encoded data was not valid for encoding " + state.encoding,
        );
      return value;
    },
  };
}
