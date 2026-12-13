import { Buffer } from "node:buffer";

// RFC 7541 Appendix A. Position zero is unused.
let fixedCache: readonly (readonly [string, string])[] | undefined;
function getFixed(): readonly (readonly [string, string])[] {
  if (fixedCache !== undefined) return fixedCache;
  fixedCache = [
    ["", ""],
    [":authority", ""],
    [":method", "GET"],
    [":method", "POST"],
    [":path", "/"],
    [":path", "/index.html"],
    [":scheme", "http"],
    [":scheme", "https"],
    [":status", "200"],
    [":status", "204"],
    [":status", "206"],
    [":status", "304"],
    [":status", "400"],
    [":status", "404"],
    [":status", "500"],
    ["accept-charset", ""],
    ["accept-encoding", "gzip, deflate"],
    ["accept-language", ""],
    ["accept-ranges", ""],
    ["accept", ""],
    ["access-control-allow-origin", ""],
    ["age", ""],
    ["allow", ""],
    ["authorization", ""],
    ["cache-control", ""],
    ["content-disposition", ""],
    ["content-encoding", ""],
    ["content-language", ""],
    ["content-length", ""],
    ["content-location", ""],
    ["content-range", ""],
    ["content-type", ""],
    ["cookie", ""],
    ["date", ""],
    ["etag", ""],
    ["expect", ""],
    ["expires", ""],
    ["from", ""],
    ["host", ""],
    ["if-match", ""],
    ["if-modified-since", ""],
    ["if-none-match", ""],
    ["if-range", ""],
    ["if-unmodified-since", ""],
    ["last-modified", ""],
    ["link", ""],
    ["location", ""],
    ["max-forwards", ""],
    ["proxy-authenticate", ""],
    ["proxy-authorization", ""],
    ["range", ""],
    ["referer", ""],
    ["refresh", ""],
    ["retry-after", ""],
    ["server", ""],
    ["set-cookie", ""],
    ["strict-transport-security", ""],
    ["transfer-encoding", ""],
    ["user-agent", ""],
    ["vary", ""],
    ["via", ""],
    ["www-authenticate", ""],
  ];
  return fixedCache;
}
// RFC 7541 Appendix B. Each word stores its code followed by its bit length.
function getHuffmanCodes(): readonly number[] {
  return [
    0x3ff0d, 0xffffb17, 0x1fffffc5c, 0x1fffffc7c, 0x1fffffc9c, 0x1fffffcbc,
    0x1fffffcdc, 0x1fffffcfc, 0x1fffffd1c, 0x1ffffd58, 0x7ffffff9e, 0x1fffffd3c,
    0x1fffffd5c, 0x7ffffffbe, 0x1fffffd7c, 0x1fffffd9c, 0x1fffffdbc,
    0x1fffffddc, 0x1fffffdfc, 0x1fffffe1c, 0x1fffffe3c, 0x1fffffe5c,
    0x7ffffffde, 0x1fffffe7c, 0x1fffffe9c, 0x1fffffebc, 0x1fffffedc,
    0x1fffffefc, 0x1ffffff1c, 0x1ffffff3c, 0x1ffffff5c, 0x1ffffff7c, 0x286,
    0x7f0a, 0x7f2a, 0x1ff4c, 0x3ff2d, 0x2a6, 0x1f08, 0xff4b, 0x7f4a, 0x7f6a,
    0x1f28, 0xff6b, 0x1f48, 0x2c6, 0x2e6, 0x306, 0x5, 0x25, 0x45, 0x326, 0x346,
    0x366, 0x386, 0x3a6, 0x3c6, 0x3e6, 0xb87, 0x1f68, 0xfff8f, 0x406, 0x1ff6c,
    0x7f8a, 0x3ff4d, 0x426, 0xba7, 0xbc7, 0xbe7, 0xc07, 0xc27, 0xc47, 0xc67,
    0xc87, 0xca7, 0xcc7, 0xce7, 0xd07, 0xd27, 0xd47, 0xd67, 0xd87, 0xda7, 0xdc7,
    0xde7, 0xe07, 0xe27, 0xe47, 0x1f88, 0xe67, 0x1fa8, 0x3ff6d, 0xfffe13,
    0x3ff8d, 0x7ff8e, 0x446, 0xfffaf, 0x65, 0x466, 0x85, 0x486, 0xa5, 0x4a6,
    0x4c6, 0x4e6, 0xc5, 0xe87, 0xea7, 0x506, 0x526, 0x546, 0xe5, 0x566, 0xec7,
    0x586, 0x105, 0x125, 0x5a6, 0xee7, 0xf07, 0xf27, 0xf47, 0xf67, 0xfffcf,
    0xff8b, 0x7ffae, 0x3ffad, 0x1ffffff9c, 0x1fffcd4, 0x7fffa56, 0x1fffcf4,
    0x1fffd14, 0x7fffa76, 0x7fffa96, 0x7fffab6, 0xffffb37, 0x7fffad6, 0xffffb57,
    0xffffb77, 0xffffb97, 0xffffbb7, 0xffffbd7, 0x1ffffd78, 0xffffbf7,
    0x1ffffd98, 0x1ffffdb8, 0x7fffaf6, 0xffffc17, 0x1ffffdd8, 0xffffc37,
    0xffffc57, 0xffffc77, 0xffffc97, 0x3fffb95, 0x7fffb16, 0xffffcb7, 0x7fffb36,
    0xffffcd7, 0xffffcf7, 0x1ffffdf8, 0x7fffb56, 0x3fffbb5, 0x1fffd34,
    0x7fffb76, 0x7fffb96, 0xffffd17, 0xffffd37, 0x3fffbd5, 0xffffd57, 0x7fffbb6,
    0x7fffbd6, 0x1ffffe18, 0x3fffbf5, 0x7fffbf6, 0xffffd77, 0xffffd97,
    0x3fffc15, 0x3fffc35, 0x7fffc16, 0x3fffc55, 0xffffdb7, 0x7fffc36, 0xffffdd7,
    0xffffdf7, 0x1fffd54, 0x7fffc56, 0x7fffc76, 0x7fffc96, 0xffffe17, 0x7fffcb6,
    0x7fffcd6, 0xffffe37, 0x7ffffc1a, 0x7ffffc3a, 0x1fffd74, 0xfffe33,
    0x7fffcf6, 0xffffe57, 0x7fffd16, 0x3ffffd99, 0x7ffffc5a, 0x7ffffc7a,
    0x7ffffc9a, 0xfffffbdb, 0xfffffbfb, 0x7ffffcba, 0x1ffffe38, 0x3ffffdb9,
    0xfffe53, 0x3fffc75, 0x7ffffcda, 0xfffffc1b, 0xfffffc3b, 0x7ffffcfa,
    0xfffffc5b, 0x1ffffe58, 0x3fffc95, 0x3fffcb5, 0x7ffffd1a, 0x7ffffd3a,
    0x1ffffffbc, 0xfffffc7b, 0xfffffc9b, 0xfffffcbb, 0x1fffd94, 0x1ffffe78,
    0x1fffdb4, 0x3fffcd5, 0x7fffd36, 0x3fffcf5, 0x3fffd15, 0xffffe77, 0x7fffd56,
    0x7fffd76, 0x3ffffdd9, 0x3ffffdf9, 0x1ffffe98, 0x1ffffeb8, 0x7ffffd5a,
    0xffffe97, 0x7ffffd7a, 0xfffffcdb, 0x7ffffd9a, 0x7ffffdba, 0xfffffcfb,
    0xfffffd1b, 0xfffffd3b, 0xfffffd5b, 0xfffffd7b, 0x1ffffffdc, 0xfffffd9b,
    0xfffffdbb, 0xfffffddb, 0xfffffdfb, 0xfffffe1b, 0x7ffffdda, 0x7fffffffe,
  ];
}

type Field = readonly [string, string];
interface Trie {
  zero?: Trie;
  one?: Trie;
  value?: number;
}
let tree: Trie | undefined;
function alphabet(): Trie {
  if (tree !== undefined) return tree;
  const huffmanCodes = getHuffmanCodes();
  const root: Trie = {};
  for (let index = 0; index < huffmanCodes.length; index++) {
    const word = huffmanCodes[index] ?? 0;
    const length = word % 32;
    const code = Math.floor(word / 32);
    let node = root;
    for (let bit = length - 1; bit >= 0; bit--) {
      if ((code & (1 << bit)) === 0) node = node.zero ??= {};
      else node = node.one ??= {};
    }
    node.value = index;
  }
  tree = root;
  return root;
}
function huffman(bytes: Uint8Array): Buffer {
  const values: number[] = [];
  const root = alphabet();
  let node: Trie = root;
  let length = 0;
  let ones = true;
  for (const byte of bytes) {
    for (let bit = 7; bit >= 0; bit--) {
      const one = (byte & (1 << bit)) !== 0;
      const next = one ? node.one : node.zero;
      if (next === undefined) throw new Error("Invalid HPACK code");
      node = next;
      length++;
      ones = ones && one;
      if (node.value !== undefined) {
        if (node.value === 256) throw new Error("Unexpected HPACK EOS");
        values.push(node.value);
        node = root;
        length = 0;
        ones = true;
      }
    }
  }
  if (length > 7 || !ones) throw new Error("Invalid HPACK padding");
  return Buffer.from(values);
}
class Cursor {
  offset = 0;
  readonly bytes: Buffer;
  constructor(bytes: Buffer) {
    this.bytes = bytes;
  }
  byte(): number {
    const value = this.bytes[this.offset++];
    if (value === undefined) throw new Error("Truncated HPACK block");
    return value;
  }
  integer(first: number, prefix: number): number {
    let value = first & ((1 << prefix) - 1);
    if (value !== (1 << prefix) - 1) return value;
    for (let place = 1; place < 2 ** 32; place *= 128) {
      const next = this.byte();
      value += (next & 127) * place;
      if (value > 0xffffffff) break;
      if (next < 128) return value;
    }
    throw new Error("HPACK integer is out of range");
  }
  string(): string {
    const first = this.byte();
    const length = this.integer(first, 7);
    if (length > this.bytes.length - this.offset)
      throw new Error("Truncated HPACK string");
    const bytes = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return ((first & 128) === 0 ? bytes : huffman(bytes)).toString("latin1");
  }
}
export class HpackDecoder {
  #entries: Field[] = [];
  #size = 0;
  #limit = 4096;
  readonly maximum: number;
  constructor(maximum = 4096) {
    this.maximum = maximum;
    this.#limit = maximum;
  }
  #lookup(index: number): Field {
    const fixed = getFixed();
    const entry =
      index < fixed.length ? fixed[index] : this.#entries[index - fixed.length];
    if (index === 0 || entry === undefined)
      throw new Error("Invalid HPACK index");
    return entry;
  }
  #prune(): void {
    while (this.#size > this.#limit) {
      const entry = this.#entries.pop();
      if (entry === undefined) break;
      this.#size -= entry[0].length + entry[1].length + 32;
    }
  }
  decode(bytes: Buffer): Field[] {
    const at = new Cursor(bytes);
    const fields: Field[] = [];
    let listSize = 0;
    while (at.offset < bytes.length) {
      const first = at.byte();
      let field: Field;
      if ((first & 128) !== 0) field = this.#lookup(at.integer(first, 7));
      else if ((first & 224) === 32) {
        const size = at.integer(first, 5);
        if (fields.length !== 0 || size > this.maximum)
          throw new Error("Invalid HPACK table update");
        this.#limit = size;
        this.#prune();
        continue;
      } else {
        const insert = (first & 64) !== 0;
        const index = at.integer(first, insert ? 6 : 4);
        const name = index === 0 ? at.string() : this.#lookup(index)[0];
        field = [name, at.string()];
        if (insert) {
          this.#entries.unshift(field);
          this.#size += field[0].length + field[1].length + 32;
          this.#prune();
        }
      }
      listSize += field[0].length + field[1].length + 32;
      if (listSize > 65536) throw new Error("HTTP/2 header list too large");
      fields.push(field);
    }
    return fields;
  }
}
function integer(
  result: number[],
  value: number,
  prefix: number,
  high: number,
): void {
  const limit = (1 << prefix) - 1;
  result.push(high | Math.min(value, limit));
  if (value < limit) return;
  let tail = value - limit;
  while (tail >= 128) {
    result.push((tail % 128) | 128);
    tail = Math.floor(tail / 128);
  }
  result.push(tail);
}
let staticNameIndexCache: Map<string, number> | undefined;
let staticExactIndexCache: Map<string, Map<string, number>> | undefined;
function getStaticIndexes(): {
  readonly nameIndex: Map<string, number>;
  readonly exactIndex: Map<string, Map<string, number>>;
} {
  if (
    staticNameIndexCache === undefined ||
    staticExactIndexCache === undefined
  ) {
    const fixed = getFixed();
    const nameIndex = new Map<string, number>();
    const exactIndex = new Map<string, Map<string, number>>();
    for (let i = 1; i < fixed.length; i++) {
      const entry = fixed[i];
      if (entry === undefined) continue;
      const [name, value] = entry;
      if (!nameIndex.has(name)) nameIndex.set(name, i);
      if (value !== "") {
        let byValue = exactIndex.get(name);
        if (byValue === undefined) {
          byValue = new Map<string, number>();
          exactIndex.set(name, byValue);
        }
        byValue.set(value, i);
      }
    }
    staticNameIndexCache = nameIndex;
    staticExactIndexCache = exactIndex;
  }
  return {
    nameIndex: staticNameIndexCache,
    exactIndex: staticExactIndexCache,
  };
}

function string(result: number[], value: string): void {
  const length = value.length;
  integer(result, length, 7, 0);
  for (let i = 0; i < length; i++) result.push(value.charCodeAt(i) & 0xff);
}
export function encodeHpack(fields: readonly Field[]): Buffer {
  const { nameIndex: staticNameIndex, exactIndex: staticExactIndex } =
    getStaticIndexes();
  const result: number[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry === undefined) continue;
    const key = entry[0];
    const value = entry[1];
    const exact =
      value !== "" ? (staticExactIndex.get(key)?.get(value) ?? 0) : 0;
    if (exact !== 0) {
      integer(result, exact, 7, 128);
      continue;
    }
    const name = staticNameIndex.get(key) ?? 0;
    integer(
      result,
      name,
      4,
      key === "authorization" || key === "cookie" || key === "set-cookie"
        ? 16
        : 0,
    );
    if (name === 0) string(result, key);
    string(result, value);
  }
  return Buffer.from(result);
}
