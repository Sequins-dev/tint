import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createNativeTextEncoder,
  createNativeTextDecoder,
  encodeUTF8,
  encodeUTF8Into,
  createUTF8Decoder,
  decodeUTF8,
} from "../src/text/text-encoding/index.ts";
import {
  singleByteIndexes,
  singleByteLabels,
} from "../src/text/text-encoding/single-byte-data.ts";
test("native UTF-8 encoder matches TextEncoder including lone surrogates", () => {
  const encoder = new TextEncoder();
  for (const value of [
    "",
    "abc",
    "\u0000",
    "é",
    "☃",
    "😀",
    "\ud800",
    "\udc00",
    "a\ud800b",
    "\ud800\ud800\udc00",
    "\ufeffx",
  ])
    assert.deepEqual(encodeUTF8(value), encoder.encode(value));
});
test("encodeInto counts UTF-16 units and never splits a scalar", () => {
  const encoder = new TextEncoder();
  for (const value of ["aé😀z", "\ud800x", "\ud800\udc00", "☃"])
    for (let size = 0; size < 14; size++) {
      const actual = new Uint8Array(size).fill(0xcc),
        expected = new Uint8Array(size).fill(0xcc);
      assert.deepEqual(
        encodeUTF8Into(value, actual),
        encoder.encodeInto(value, expected),
      );
      assert.deepEqual(actual, expected);
    }
});
test("encodeInto resumes at a UTF-16 offset using the same destination", () => {
  const encoder = new TextEncoder();
  const text = "ascii\0\u007f\u0080é\u07ff\u0800雪😀\ud800x\udc00";
  for (let size = 0; size <= 9; size++) {
    const actual = new Uint8Array(size);
    const expected = new Uint8Array(size);
    for (let start = 0; start <= text.length; start++) {
      actual.fill(0xcc);
      expected.fill(0xcc);
      assert.deepEqual(
        encodeUTF8Into(text, actual, start),
        encoder.encodeInto(text.slice(start), expected),
      );
      assert.deepEqual(actual, expected);
    }
  }
});
test("UTF-8 encodes exact output around SIMD and scratch window boundaries", () => {
  const encoder = new TextEncoder();
  for (let length = 0; length <= 17; length++) {
    const prefix = "a".repeat(length);
    for (const text of [prefix, prefix + "😀\ud800é\udc00雪" + prefix]) {
      assert.deepEqual(encodeUTF8(text), encoder.encode(text));
      for (let capacity = 0; capacity <= 17; capacity++) {
        const actual = new Uint8Array(capacity + 2).fill(0xcc);
        const expected = actual.slice();
        assert.deepEqual(
          encodeUTF8Into(text, actual.subarray(1, capacity + 1)),
          encoder.encodeInto(text, expected.subarray(1, capacity + 1)),
        );
        assert.deepEqual(actual, expected);
      }
    }
  }
  for (let length = 4093; length <= 4097; length++) {
    const text = "a".repeat(length) + "😀\ud800x\udc00" + "b".repeat(17);
    const expected = encoder.encode(text);
    const actual = new Uint8Array(expected.length);
    const scratch = new Uint8Array(4096);
    let read = 0;
    let written = 0;
    while (read < text.length) {
      const chunk = encodeUTF8Into(text, scratch, read);
      assert.ok(chunk.read > 0);
      actual.set(scratch.subarray(0, chunk.written), written);
      read += chunk.read;
      written += chunk.written;
    }
    assert.equal(written, expected.length);
    assert.deepEqual(actual, expected);
    assert.deepEqual(encodeUTF8(text), expected);
  }
});
test("ASCII runs of any length move in bulk around other scalars", () => {
  const encoder = new TextEncoder(),
    decoder = new TextDecoder();
  for (const other of ["\u00e9", "\u2603", "\ud83d\ude00", "\ud800"])
    for (let run = 0; run <= 40; run++) {
      const ascii = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH".slice(
        0,
        run,
      );
      const value = ascii + other + ascii + "x" + other;
      const bytes = encoder.encode(value);
      assert.deepEqual(encodeUTF8(value), bytes);
      assert.equal(
        decodeUTF8(createUTF8Decoder(), bytes),
        decoder.decode(bytes),
      );
      for (let size = 0; size <= bytes.length; size += 3) {
        const actual = new Uint8Array(size).fill(0xcc),
          expected = new Uint8Array(size).fill(0xcc);
        assert.deepEqual(
          encodeUTF8Into(value, actual),
          encoder.encodeInto(value, expected),
        );
        assert.deepEqual(actual, expected);
      }
    }
});
test("streamed ASCII keeps chunk boundaries and a later U+FEFF as text", () => {
  const actual = createUTF8Decoder(),
    expected = new TextDecoder();
  for (const part of [
    [0x61, 0x62],
    [0x63],
    [0xef, 0xbb, 0xbf],
    [0x64, 0xe2, 0x98],
    [0x83, 0x65],
  ]) {
    const bytes = Uint8Array.from(part);
    assert.equal(
      decodeUTF8(actual, bytes, true),
      expected.decode(bytes, { stream: true }),
    );
  }
  assert.equal(decodeUTF8(actual, new Uint8Array(0)), expected.decode());
});
test("decoder follows UTF-8 error recovery and stream boundaries", () => {
  const cases = [
    [0xef, 0xbb, 0xbf, 65],
    [0xf0, 0x9f, 0x98, 0x80],
    [0xc0, 0xaf],
    [0xe0, 0x80, 0x80],
    [0xed, 0xa0, 0x80],
    [0xf4, 0x90, 0x80, 0x80],
    [0xe2, 65, 0xa1],
    [0xe2, 0x82],
    [0x80, 0xff],
    [],
    [65, 0, 66],
  ];
  for (const fatal of [false, true])
    for (const ignoreBOM of [false, true])
      for (const values of cases)
        for (let split = 0; split <= values.length; split++) {
          const actual = createUTF8Decoder(fatal, ignoreBOM),
            expected = new TextDecoder("utf-8", { fatal, ignoreBOM });
          const input = Uint8Array.from(values);
          for (const [part, stream] of [
            [input.subarray(0, split), true],
            [input.subarray(split), false],
            [new Uint8Array([65]), false],
          ] as const) {
            let want: string | undefined;
            try {
              want = expected.decode(part, { stream });
            } catch (error) {
              assert.ok(error instanceof TypeError);
            }
            assert.equal(
              decodeUTF8(actual, part, stream),
              want,
              JSON.stringify({ fatal, ignoreBOM, values, split, stream }),
            );
          }
        }
});
test("bulk and state machine decoding agree with TextDecoder on mixed input", () => {
  // Valid runs (decoded in bulk) around invalid and truncated sequences
  // (the state machine), a leading byte order mark, a later U+FEFF and
  // every scalar width, in chunks of every size.
  const encoder = new TextEncoder(),
    valid = encoder.encode("\ufeffA\u00e9\u4e16\ud83d\ude00z\ufeff"),
    inputs = [
      valid,
      Uint8Array.from([...valid, 0xe2, 0x82]),
      Uint8Array.from([...valid.subarray(0, 6), 0xff, ...valid.subarray(6)]),
      Uint8Array.from([0xef, 0xbb, 0xbf]),
      Uint8Array.from([0xef, 0xbb, 0xbf, 0x80, 0x41]),
      Uint8Array.from([0xef, 0xbb]),
      Uint8Array.from([0x41, 0xc3, 0xa9, 0xed, 0xa0, 0x80, 0xc3]),
    ];
  for (const fatal of [false, true])
    for (const ignoreBOM of [false, true])
      for (const input of inputs)
        for (let size = 1; size <= input.length; size++) {
          const actual = createUTF8Decoder(fatal, ignoreBOM),
            expected = new TextDecoder("utf-8", { fatal, ignoreBOM });
          for (let at = 0; at <= input.length; at += size) {
            const part = input.subarray(at, at + size),
              stream = at + size < input.length;
            let want: string | undefined;
            try {
              want = expected.decode(part, { stream });
            } catch (error) {
              assert.ok(error instanceof TypeError);
            }
            const got = decodeUTF8(actual, part, stream);
            assert.equal(
              got,
              want,
              JSON.stringify({ fatal, ignoreBOM, input: [...input], size, at }),
            );
            if (want === undefined) break;
          }
        }
});
test("native global adapters retain standard UTF-8 options and branded failures", () => {
  const encoder = createNativeTextEncoder();
  assert.equal(encoder.encoding, "utf-8");
  assert.deepEqual(encoder.encode(), new Uint8Array());
  for (const label of ["utf-8", "UTF8", " \tUnicode-1-1-UTF-8\n"]) {
    const decoder = createNativeTextDecoder(label, {
      fatal: true,
      ignoreBOM: true,
    });
    assert.equal(decoder.encoding, "utf-8");
    assert.equal(decoder.fatal, true);
    assert.equal(decoder.ignoreBOM, true);
    assert.equal(decoder.decode(encoder.encode("😀")), "😀");
    assert.throws(() => decoder.decode(new Uint8Array([0xff])), TypeError);
    assert.equal(decoder.decode(), "");
  }
  assert.throws(() => createNativeTextDecoder("no-such-encoding"), RangeError);
  const decoder = createNativeTextDecoder();
  assert.equal(
    decoder.decode(new Uint8Array([0xef, 0xbb]), { stream: true }),
    "",
  );
  assert.equal(decoder.decode(new Uint8Array([0xbf, 65])), "A");
});

test("TextDecoder preserves UTF-16 sequences and the BOM across chunk boundaries", () => {
  for (const [label, bytes] of [
    ["unicodefffe", [0xfe, 0xff, 0xd8, 0x3d, 0xdc, 0xa5, 0, 0x41]],
    ["utf-16", [0xff, 0xfe, 0x3d, 0xd8, 0xa5, 0xdc, 0x41, 0]],
  ] as const) {
    const native = createNativeTextDecoder(label, { fatal: true });
    const reference = new TextDecoder(label, { fatal: true });
    assert.equal(native.encoding, reference.encoding);
    for (const byte of bytes) {
      const part = Uint8Array.of(byte);
      assert.equal(
        native.decode(part, { stream: true }),
        reference.decode(part, { stream: true }),
      );
    }
    assert.equal(native.decode(), reference.decode());
    assert.throws(() => native.decode(Uint8Array.of(0)), TypeError);
  }
});

test("TextDecoder recognizes the WHATWG Windows-1252 aliases", () => {
  const native = createNativeTextDecoder(" \tlatin1\n");
  assert.equal(native.encoding, "windows-1252");
  assert.equal(native.decode(Uint8Array.of(0x80, 0x41, 0x9f)), "€AŸ");
});

test("TextDecoder resolves legacy single-byte labels and decodes their indexes", () => {
  for (const [label, bytes] of [
    ["csibm866", [0x80, 0xaf, 0xf0]],
    ["iso-ir-144", [0xb0, 0xc1, 0xef]],
    ["cp1251", [0x80, 0xc0, 0xff]],
    ["koi8-ru", [0xa4, 0xc1, 0xff]],
    ["x-mac-roman", [0x80, 0xc1, 0xff]],
  ] as const) {
    const actual = createNativeTextDecoder(label);
    const expected = new TextDecoder(label);
    const input = Uint8Array.from(bytes);
    assert.equal(actual.encoding, expected.encoding);
    assert.equal(actual.decode(input), expected.decode(input));
  }
});

test("TextDecoder retains legacy multibyte state across streaming chunks", () => {
  for (const [label, bytes] of [
    ["gb18030", [0xdd, 0x7e, 0x90, 0x30, 0x81, 0x30]],
    ["gbk", [0xc4, 0xe3, 0xba, 0xc3]],
    ["big5", [0xa7, 0x41, 0xa6, 0x6e]],
    ["euc-kr", [0xc7, 0xd1, 0xb1, 0xdb]],
    ["windows-31j", [0x82, 0xa0, 0x82, 0xa2]],
    ["euc-jp", [0xa4, 0xa2, 0xa4, 0xa4]],
    ["iso-2022-jp", [0x1b, 0x24, 0x42, 0x24, 0x22, 0x1b, 0x28, 0x42, 0x41]],
  ] as const) {
    const native = createNativeTextDecoder(label, { fatal: true });
    const reference = new TextDecoder(label, { fatal: true });
    assert.equal(native.encoding, reference.encoding);
    for (const byte of bytes) {
      const chunk = Uint8Array.of(byte);
      assert.equal(
        native.decode(chunk, { stream: true }),
        reference.decode(chunk, { stream: true }),
        label,
      );
    }
    assert.equal(native.decode(), reference.decode());
  }
});

function referenceSingleByteDecode(
  rowIndex: number,
  bytes: Uint8Array,
  fatal: boolean,
): string | undefined {
  const base = rowIndex * 128;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    if (b < 0x80) {
      out += String.fromCharCode(b);
      continue;
    }
    const mapped = singleByteIndexes.charCodeAt(base + (b - 0x80));
    if (mapped === 0) {
      if (fatal) return undefined;
      out += "\ufffd";
    } else {
      out += String.fromCharCode(mapped);
    }
  }
  return out;
}

test("TextDecoder matches WHATWG spec for every single-byte alias and all 256 byte values", () => {
  const allBytes = new Uint8Array(256);
  for (let i = 0; i < 256; i++) allBytes[i] = i;
  const rows = singleByteLabels.split("\n");
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const words = rows[rowIndex]!.split(" ");
    const canonical = words[0];
    assert.ok(canonical);
    for (const alias of words) {
      for (const variant of [alias, ` \t${alias.toUpperCase()}\r\n`]) {
        const native = createNativeTextDecoder(variant);
        assert.equal(native.encoding, canonical);
      }
    }
    const native = createNativeTextDecoder(canonical);
    assert.equal(
      native.decode(allBytes),
      referenceSingleByteDecode(rowIndex, allBytes, false),
      canonical,
    );
    // Test fatal mode on every single byte value.
    const nativeFatal = createNativeTextDecoder(canonical, { fatal: true });
    for (let b = 0; b < 256; b++) {
      const part = Uint8Array.of(b);
      const want = referenceSingleByteDecode(rowIndex, part, true);
      if (want === undefined) {
        assert.throws(
          () => nativeFatal.decode(part),
          TypeError,
          `${canonical}:${b}`,
        );
      } else {
        assert.equal(nativeFatal.decode(part), want, `${canonical}:${b}`);
      }
    }
  }
});

test("TextDecoder bulk paths match spec and Node across >16 KiB mixed inputs", () => {
  const rows = singleByteLabels.split("\n");
  const rowIndexOf = (name: string): number =>
    rows.findIndex((row) => row.split(" ")[0] === name);

  const pureAscii = new Uint8Array(20000);
  for (let i = 0; i < pureAscii.length; i++) pureAscii[i] = 0x20 + (i % 95);

  // Mix long ASCII runs, short ASCII runs, 0x80..0x9F, and 0xA0..0xFF.
  const mixed = new Uint8Array(20000);
  for (let i = 0; i < mixed.length; i++) {
    const block = (i / 64) | 0;
    if (block % 4 === 0) mixed[i] = 0x41 + (i % 26);
    else if (block % 4 === 1) mixed[i] = 0xa0 + (i % 96);
    else if (block % 4 === 2) mixed[i] = 0x80 + (i % 32);
    else mixed[i] = i & 0xff;
  }

  for (const label of [
    "windows-1252",
    "koi8-r",
    "windows-1251",
    "iso-8859-7",
  ]) {
    const rowIndex = rowIndexOf(label);
    assert.ok(rowIndex >= 0);
    const native = createNativeTextDecoder(label);
    assert.equal(
      native.decode(pureAscii),
      referenceSingleByteDecode(rowIndex, pureAscii, false),
      `${label}:ascii`,
    );
    assert.equal(
      native.decode(mixed),
      referenceSingleByteDecode(rowIndex, mixed, false),
      `${label}:mixed`,
    );
    // Also check against Node's TextDecoder for encodings unaffected by
    // Node's windows-1252 latin1 fast-path discrepancy.
    if (label !== "windows-1252") {
      const reference = new TextDecoder(label);
      assert.equal(
        native.decode(mixed),
        reference.decode(mixed),
        `${label}:node`,
      );
    }
  }

  // Also test windows-1252 fast path with no 0x80..0x9F bytes (Latin-1 identity).
  const latin1NoC1 = new Uint8Array(20000);
  for (let i = 0; i < latin1NoC1.length; i++) {
    latin1NoC1[i] = i % 2 === 0 ? 0x41 + (i % 26) : 0xa0 + (i % 96);
  }
  assert.equal(
    createNativeTextDecoder("windows-1252").decode(latin1NoC1),
    referenceSingleByteDecode(rowIndexOf("windows-1252"), latin1NoC1, false),
    "windows-1252:no-c1",
  );

  // x-user-defined (WHATWG spec: byte < 0x80 -> byte, else 0xF780 + byte - 0x80)
  const referenceUserDefined = (bytes: Uint8Array): string => {
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i] ?? 0;
      out += String.fromCharCode(b < 0x80 ? b : 0xf780 + b - 0x80);
    }
    return out;
  };
  const userDefined = createNativeTextDecoder("x-user-defined");
  assert.equal(
    userDefined.decode(pureAscii),
    referenceUserDefined(pureAscii),
    "x-user-defined:ascii",
  );
  assert.equal(
    userDefined.decode(mixed),
    referenceUserDefined(mixed),
    "x-user-defined:mixed",
  );
});

test("TextDecoder UTF-16LE/BE bulk and streaming edge cases match Node", () => {
  for (const label of ["utf-16le", "utf-16be"]) {
    const little = label === "utf-16le";
    const pushUnit = (out: number[], unit: number): void => {
      if (little) out.push(unit & 0xff, (unit >>> 8) & 0xff);
      else out.push((unit >>> 8) & 0xff, unit & 0xff);
    };

    // Large (>32 KiB) pure Latin-1 and mixed Latin-1 + CJK + emoji + lone surrogates.
    const latinUnits: number[] = [];
    for (let i = 0; i < 20000; i++) pushUnit(latinUnits, i & 0xff);
    const latinBuf = Uint8Array.from(latinUnits);
    assert.equal(
      createNativeTextDecoder(label).decode(latinBuf),
      new TextDecoder(label).decode(latinBuf),
      `${label}:latin1`,
    );

    const mixedUnits: number[] = [];
    pushUnit(mixedUnits, 0xfeff);
    for (let i = 0; i < 9000; i++) {
      if (i % 7 === 0) pushUnit(mixedUnits, 0x41 + (i % 26));
      else if (i % 7 === 1) pushUnit(mixedUnits, 0x00e9);
      else if (i % 7 === 2) pushUnit(mixedUnits, 0x0416);
      else if (i % 7 === 3) pushUnit(mixedUnits, 0x4e16);
      else if (i % 7 === 4) {
        pushUnit(mixedUnits, 0xd83d);
        pushUnit(mixedUnits, 0xde00);
      } else if (i % 7 === 5) pushUnit(mixedUnits, 0xd800);
      else pushUnit(mixedUnits, 0xdc00);
    }
    const mixedBuf = Uint8Array.from(mixedUnits);
    for (const ignoreBOM of [false, true]) {
      assert.equal(
        createNativeTextDecoder(label, { ignoreBOM }).decode(mixedBuf),
        new TextDecoder(label, { ignoreBOM }).decode(mixedBuf),
        `${label}:mixed:ignoreBOM=${ignoreBOM}`,
      );
    }

    // Streaming split across every chunk size (1..5 bytes) including odd trailing byte & lone surrogates.
    const edgeUnits: number[] = [];
    for (const u of [
      0xfeff, 0xfeff, 0x0041, 0x00ff, 0x07ff, 0x4e16, 0xd83d, 0xde00, 0xd800,
      0x0042, 0xdc00, 0xd800, 0xd83d, 0xde00, 0xd800,
    ])
      pushUnit(edgeUnits, u);
    edgeUnits.push(0x41); // trailing odd byte
    const edgeBuf = Uint8Array.from(edgeUnits);

    for (const fatal of [false, true]) {
      for (const ignoreBOM of [false, true]) {
        for (const step of [1, 2, 3, 5]) {
          const native = createNativeTextDecoder(label, { fatal, ignoreBOM });
          const reference = new TextDecoder(label, { fatal, ignoreBOM });
          for (let at = 0; at <= edgeBuf.length; at += step) {
            const part = edgeBuf.subarray(at, at + step);
            const stream = at + step < edgeBuf.length;
            let want: string | undefined;
            try {
              want = reference.decode(part, { stream });
            } catch (error) {
              assert.ok(error instanceof TypeError);
            }
            if (want === undefined) {
              assert.throws(
                () => native.decode(part, { stream }),
                TypeError,
                `${label}:fatal=${fatal}:ignoreBOM=${ignoreBOM}:step=${step}:at=${at}`,
              );
              break;
            }
            assert.equal(
              native.decode(part, { stream }),
              want,
              `${label}:fatal=${fatal}:ignoreBOM=${ignoreBOM}:step=${step}:at=${at}`,
            );
          }
        }
      }
    }
  }
});

test("TextDecoder encodingLabel uses ASCII whitespace trimming and ASCII lowercase only", () => {
  assert.equal(createNativeTextDecoder("\t\n\f\r UTF-8 ").encoding, "utf-8");
  assert.throws(() => createNativeTextDecoder("\u00a0utf-8"), RangeError);
  assert.throws(() => createNativeTextDecoder("gb\u212a"), RangeError);
});
