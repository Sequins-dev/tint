import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  normalizePath,
  parseURL,
  percentDecode,
  readParameters,
  serializeParameters,
  serializeURL,
  stripURLTabs,
  urlEncode,
} from "../packages/js-runtime/src/objects/url-data.ts";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

test("url-data fast paths match WHATWG semantics", () => {
  const plain = "hello-world_123.txt";
  assert.equal(urlEncode(plain, "form"), plain);
  assert.equal(urlEncode(plain, ' "#<>?`{}^'), plain);
  assert.equal(percentDecode(plain, true), plain);
  assert.equal(percentDecode(plain, false), plain);
  assert.equal(stripURLTabs(plain), plain);

  assert.equal(urlEncode("a b+c~é", "form"), "a+b%2Bc%7E%C3%A9");
  assert.equal(urlEncode("😀", "form"), "%F0%9F%98%80");
  assert.equal(urlEncode("\uD800", "form"), "%EF%BF%BD");
  assert.equal(urlEncode("\uDC00", "form"), "%EF%BF%BD");

  assert.equal(percentDecode("one+two+three", true), "one two three");
  assert.equal(percentDecode("one+two", false), "one+two");
  assert.equal(percentDecode("caf%C3%A9+100%25", true), "café 100%");

  assert.equal(normalizePath("/a/b/./c/../d/%2e%2e/e", false), "/a/b/e");
  assert.equal(normalizePath("/a/%2E/b/.%2e/c", false), "/a/c");
  assert.equal(normalizePath("/C|/x/..", true), "/C:/");

  assert.equal(
    stripURLTabs("ht\ttp://ex\r\nample.com/a\tb"),
    "http://example.com/ab",
  );

  const validAsciiXn = parseURL("https://xn--a.com/x", undefined);
  assert.equal(validAsciiXn?.hostname, "xn--a.com");
  assert.equal(parseURL("https://xn--a.ß/x", undefined), undefined);
  assert.equal(parseURL("https://xn--tešla/x", undefined), undefined);
  const validMixedXn = parseURL("https://xn--bcher-kva.ß/x", undefined);
  assert.equal(validMixedXn?.hostname, "xn--bcher-kva.xn--zca");
  const parsed = parseURL("https://example.com/a/b?k=v#h", undefined);
  assert.ok(parsed !== undefined);
  assert.equal(serializeURL(parsed), "https://example.com/a/b?k=v#h");

  assert.equal(parseURL("http://0x7f.1/a", undefined)?.hostname, "127.0.0.1");
  assert.equal(
    parseURL("http://127.0.0.1./a", undefined)?.hostname,
    "127.0.0.1",
  );
  assert.equal(
    parseURL("http://example.com./a", undefined)?.hostname,
    "example.com.",
  );

  const pairs = readParameters("a=1&b=two+words&empty&&c=%C3%A9");
  assert.deepEqual(pairs, [
    { name: "a", value: "1" },
    { name: "b", value: "two words" },
    { name: "empty", value: "" },
    { name: "c", value: "é" },
  ]);
  assert.equal(serializeParameters(pairs), "a=1&b=two+words&empty=&c=%C3%A9");
});

const parityFixtureSource = String.raw`
import url, {
  URL as NodeURL,
  URLSearchParams as NodeParams,
  Url,
  domainToASCII,
  domainToUnicode,
  fileURLToPath,
  format as formatUrl,
  parse as parseUrl,
  pathToFileURL,
  resolve as resolveUrl,
} from "node:url";
import path, { posix, win32, matchesGlob } from "node:path";
import util, {
  debug,
  debuglog,
  deprecate,
  diff,
  format,
  getCallSites,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  inspect,
  parseArgs,
  styleText,
  transferableAbortController,
  transferableAbortSignal,
} from "node:util";
import process from "node:process";
import { Buffer } from "node:buffer";

function fail(code: number, detail?: string): number {
  console.error("PARITY_FAIL", code, detail ?? "");
  return code;
}

export function run(isNode26: boolean = true): number {
  // === 1. WHATWG URL & URLSearchParams ===
  {
    // Port setter whitespace-only leaves port unchanged; empty string clears
    const u = new NodeURL("https://domain.com:8080/p");
    u.port = "\n\n\t\t";
    if (u.href !== "https://domain.com:8080/p") return fail(1, u.href);
    u.port = "";
    if (u.href !== "https://domain.com/p") return fail(2, u.href);

    // IDNA xn-- validation
    if (NodeURL.canParse("https://xn--a.ß/x")) return fail(3);
    if (NodeURL.canParse("https://xn--tešla/x")) return fail(4);
    if (isNode26 && new NodeURL("https://xn--a.com/x").hostname !== "xn--a.com") return fail(5);
    if (new NodeURL("https://xn--bcher-kva.ß/x").hostname !== "xn--bcher-kva.xn--zca") return fail(6);

    // USVString lone surrogate replacement
    const surr = new NodeParams([["a\uD800b", "c\uDC00d"]]);
    if (surr.get("a\uFFFDb") !== "c\uFFFDd") return fail(7);

    // Large stable merge sort on URLSearchParams (5000 entries with duplicate keys)
    const entries: [string, string][] = [];
    for (let i = 0; i < 5000; i++) {
      const key = "k" + String((i * 997) % 1000).padStart(4, "0");
      entries.push([key, String(i)]);
    }
    const big = new NodeParams(entries);
    big.sort();
    let prevKey = "";
    let prevIdxForKey = -1;
    let count = 0;
    for (const [k, v] of big) {
      if (k < prevKey) return fail(8, "unsorted " + k + " < " + prevKey);
      const idx = Number(v);
      if (k === prevKey && idx <= prevIdxForKey) return fail(9, "unstable at " + k);
      prevKey = k;
      prevIdxForKey = idx;
      count++;
    }
    if (count !== 5000) return fail(10);
  }

  // === 2. node:url helpers ===
  {
    if (formatUrl({ protocol: "file", pathname: "/etc/passwd" }) !== "file:///etc/passwd")
      return fail(11, formatUrl({ protocol: "file", pathname: "/etc/passwd" }));
    if (formatUrl({ protocol: "file", pathname: "etc/passwd" }) !== "file://etc/passwd")
      return fail(12);
    if (formatUrl({ host: "a.com", pathname: "/x" }) !== "a.com/x")
      return fail(13, formatUrl({ host: "a.com", pathname: "/x" }));
    if (formatUrl({ slashes: true, host: "a.com", pathname: "/x" }) !== "//a.com/x")
      return fail(14);
    if (formatUrl({ protocol: "gopher", host: "h", pathname: "p" }) !== "gopher://h/p")
      return fail(15, formatUrl({ protocol: "gopher", host: "h", pathname: "p" }));
    if (formatUrl({ protocol: "http", pathname: "/a" }) !== "http:/a")
      return fail(16);
    if (formatUrl("http://EXAMPLE.com:80/a b") !== "http://example.com:80/a%20b")
      return fail(17, formatUrl("http://EXAMPLE.com:80/a b"));

    // Legacy parse / resolve / Url
    const parsed = parseUrl("http://user:pass@EXAMPLE.com:80/a b?c=1&d=2#h", true);
    if (!(parsed instanceof Url) || parsed.host !== "example.com:80" || parsed.port !== "80" || parsed.pathname !== "/a%20b")
      return fail(18, JSON.stringify(parsed));
    if (resolveUrl("http://example.com/one/two", "../three") !== "http://example.com/three")
      return fail(19);
    if (resolveUrl("/one/two/three", "four") !== "/one/two/four")
      return fail(20);
    if (url.parse !== parseUrl || url.resolve !== resolveUrl || url.Url !== Url)
      return fail(21);

    // pathToFileURL special chars and Windows UNC validation
    if (pathToFileURL("/a[b]|~c").href !== "file:///a%5Bb%5D%7C%7Ec")
      return fail(22, pathToFileURL("/a[b]|~c").href);
    try {
      pathToFileURL("\\\\server", { windows: true });
      return fail(23);
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      if (err.code !== "ERR_INVALID_ARG_VALUE" || !String(err.message).includes("Missing UNC resource path"))
        return fail(24, err.code + ":" + err.message);
    }
    try {
      pathToFileURL("\\\\\\share", { windows: true });
      return fail(25);
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      if (err.code !== "ERR_INVALID_ARG_VALUE" || !String(err.message).includes("Empty UNC servername"))
        return fail(26, err.code + ":" + err.message);
    }

    // fileURLToPath platform suffix + duck-typed URL object
    try {
      fileURLToPath("file://other/a");
      return fail(27);
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      if (
        err.code !== "ERR_INVALID_FILE_URL_HOST" ||
        err.message !== 'File URL host must be "localhost" or empty on ' + process.platform
      )
        return fail(28, err.code + ":" + err.message);
    }
    if (fileURLToPath({ href: "file:///tmp/a", protocol: "file:", pathname: "/tmp/a", hostname: "" } as unknown as URL) !== "/tmp/a")
      return fail(29);

    // domainToUnicode invalid Punycode & valid Punycode
    if (isNode26 && domainToUnicode("xn--a.com") !== "xn--a.com") return fail(30, domainToUnicode("xn--a.com"));
    if (isNode26 && domainToUnicode("xn--0.com") !== "xn--0.com") return fail(31);
    if (isNode26 && domainToUnicode("xn--a-.com") !== "xn--a-.com") return fail(32);
    if (domainToUnicode("xn--bcher-kva.example") !== "bücher.example") return fail(33);
    if (domainToUnicode("xn--zca.com") !== "ß.com") return fail(34);
    if (domainToASCII("bücher.example") !== "xn--bcher-kva.example") return fail(35);
  }

  // === 3. node:path edge cases ===
  {
    if (win32.normalize(":") !== ":") return fail(36, win32.normalize(":"));
    if (win32.join("", ":") !== ":") return fail(37, win32.join("", ":"));
    if (win32.normalize("1:") !== ".\\1:") return fail(38, win32.normalize("1:"));
    if (win32.normalize("\\\\?\\.") !== "\\\\?\\") return fail(39, win32.normalize("\\\\?\\."));
    if (win32.normalize("\\\\.\\.\\x") !== "\\\\.\\x") return fail(40, win32.normalize("\\\\.\\.\\x"));
    if (win32.normalize("\\\\?\\C:\\x\\..") !== "\\\\?\\C:") return fail(41, win32.normalize("\\\\?\\C:\\x\\.."));
    if (win32.toNamespacedPath("\\\\.x\\x") !== "\\\\.x\\x\\") return fail(42, win32.toNamespacedPath("\\\\.x\\x"));
    if (posix.basename("/", ".") !== "/") return fail(43, posix.basename("/", "."));
    if (posix.basename("x..///", ".x..") !== "x..///") return fail(44, posix.basename("x..///", ".x.."));
    if (win32.basename("C:\\", "x.y") !== "\\") return fail(45, win32.basename("C:\\", "x.y"));
    if (typeof matchesGlob !== "function" || path.matchesGlob !== matchesGlob) return fail(46);
    if (!matchesGlob("a/b/c.ts", "**/*.ts") || matchesGlob("foo/.bar", "foo/*") || !matchesGlob("foo/.bar", "foo/.*"))
      return fail(47);
    if (!win32.matchesGlob("foo\\bar\\baz.ts", "foo/**/*.ts")) return fail(48);
  }

  // === 4. util.inspect & util.format parity ===
  {
    class Foo { a = 1; }
    class Bar extends Foo { b = "x"; }
    async function af() { return 1; }
    function* gen() { yield 1; }
    async function* agen() { yield 1; }
    function named() {}
    (named as unknown as { extra: number }).extra = 1;
    const fnNull = Object.setPrototypeOf(function nf() {}, null);

    if (inspect(new Bar()) !== "Bar { a: 1, b: 'x' }") return fail(50, inspect(new Bar()));
    if (inspect({ a: { b: { c: new Foo() } } }) !== "{ a: { b: { c: [Foo] } } }")
      return fail(51, inspect({ a: { b: { c: new Foo() } } }));
    const fnsOut = inspect([Foo, Bar, af, gen, agen, () => 1]);
    const expectedFns = "[\n  [class Foo],\n  [class Bar extends Foo],\n  [AsyncFunction: af],\n  [GeneratorFunction: gen],\n  [AsyncGeneratorFunction: agen],\n  [Function (anonymous)]\n]";
    if (fnsOut !== expectedFns) return fail(52, fnsOut);
    if (inspect(named) !== "[Function: named] { extra: 1 }") return fail(53, inspect(named));
    if (inspect(fnNull) !== "[Function (null prototype): nf]") return fail(54, inspect(fnNull));

    if (inspect(new Uint8Array([1, 2, 3])) !== "Uint8Array(3) [ 1, 2, 3 ]")
      return fail(55, inspect(new Uint8Array([1, 2, 3])));
    if (inspect(new Float64Array([1.5, -0])) !== "Float64Array(2) [ 1.5, -0 ]")
      return fail(56, inspect(new Float64Array([1.5, -0])));
    if (inspect(new BigInt64Array([1n, -2n])) !== "BigInt64Array(2) [ 1n, -2n ]")
      return fail(57, inspect(new BigInt64Array([1n, -2n])));
    if (inspect(Buffer.from("hey")) !== "<Buffer 68 65 79>")
      return fail(58, inspect(Buffer.from("hey")));
    if (inspect(Buffer.alloc(0)) !== "<Buffer >")
      return fail(59, inspect(Buffer.alloc(0)));
    if (!inspect(Buffer.alloc(51, 1)).endsWith("... 1 more byte>"))
      return fail(60, inspect(Buffer.alloc(51, 1)));
    if (!inspect(Buffer.alloc(60, 0xab)).endsWith("... 10 more bytes>"))
      return fail(61, inspect(Buffer.alloc(60, 0xab)));

    if (inspect(new Uint8Array([1, 2]).buffer) !== "ArrayBuffer { [Uint8Contents]: <01 02>, [byteLength]: 2 }")
      return fail(62, inspect(new Uint8Array([1, 2]).buffer));
    const dvOut = inspect(new DataView(new Uint8Array([1, 2, 3, 4]).buffer, 1, 2));
    const expectedDv = "DataView {\n  [byteLength]: 2,\n  [byteOffset]: 1,\n  [buffer]: ArrayBuffer { [Uint8Contents]: <01 02 03 04>, [byteLength]: 4 }\n}";
    if (dvOut !== expectedDv) return fail(63, dvOut);

    const pendingStr = inspect(new Promise(() => {}));
    if (!pendingStr.startsWith("Promise {") || !pendingStr.includes("<pending>"))
      return fail(64, pendingStr);
    const boxedOut = inspect([new Number(3), new String("s"), new Boolean(false), Object(Symbol("q")), Object(10n)]);
    const expectedBoxed = "[\n  [Number: 3],\n  [String: 's'],\n  [Boolean: false],\n  [Symbol: Symbol(q)],\n  [BigInt: 10n]\n]";
    if (boxedOut !== expectedBoxed) return fail(65, boxedOut);
    if (inspect(new WeakMap()) !== "WeakMap { <items unknown> }") return fail(66, inspect(new WeakMap()));
    if (inspect(new WeakSet()) !== "WeakSet { <items unknown> }") return fail(67, inspect(new WeakSet()));

    // Errors: extra props, cause, AggregateError, stackless
    const errWithCode = Object.assign(new Error("boom"), { code: "E_X", stack: "Error: boom\n    at fake (file.js:1:1)" });
    if (inspect(errWithCode) !== "Error: boom\n    at fake (file.js:1:1) {\n  code: 'E_X'\n}")
      return fail(68, inspect(errWithCode));
    const innerErr = Object.assign(new Error("inner"), { stack: "Error: inner\n    at fake2 (file.js:2:2)" });
    const outerErr = Object.assign(new Error("outer", { cause: innerErr }), { stack: "Error: outer\n    at fake1 (file.js:1:1)" });
    if (inspect(outerErr) !== "Error: outer\n    at fake1 (file.js:1:1) {\n  [cause]: Error: inner\n      at fake2 (file.js:2:2)\n}")
      return fail(69, inspect(outerErr));
    const aggErr = Object.assign(
      new AggregateError([Object.assign(new Error("e1"), { stack: "Error: e1\n    at f (a:1:1)" })], "agg"),
      { stack: "AggregateError: agg\n    at f (a:1:1)" },
    );
    if (inspect(aggErr) !== "AggregateError: agg\n    at f (a:1:1) {\n  [errors]: [\n    Error: e1\n        at f (a:1:1)\n  ]\n}")
      return fail(70, inspect(aggErr));
    const stackless = Object.assign(new TypeError("nostack"), { stack: "TypeError: nostack" });
    if (inspect(stackless) !== "[TypeError: nostack]") return fail(71, inspect(stackless));
    const stacklessProps = Object.assign(new TypeError("m"), { stack: "TypeError: m", code: "E1" });
    if (inspect(stacklessProps) !== "[TypeError: m] { code: 'E1' }") return fail(72, inspect(stacklessProps));

    // Layout: 30-number grouped array, compact:false, breakLength:3
    const nums30 = inspect(Array.from({ length: 30 }, (_, i) => i));
    const expectedNums30 = "[\n   0,  1,  2,  3,  4,  5,  6,  7,  8,\n   9, 10, 11, 12, 13, 14, 15, 16, 17,\n  18, 19, 20, 21, 22, 23, 24, 25, 26,\n  27, 28, 29\n]";
    if (nums30 !== expectedNums30) return fail(73, nums30);
    if (inspect({ a: 1 }, { compact: false }) !== "{\n  a: 1\n}") return fail(74);
    if (inspect({ a: 1 }, { breakLength: 3 }) !== "{\n  a: 1\n}") return fail(75);

    // Escapes, symbol key, maxArrayLength singular/plural, custom inspect stylize, Proxy, Array Iterator
    if (inspect(["\x1b[0m", "\b\f\x0b"]) !== "[ '\\x1B[0m', '\\b\\f\\x0B' ]")
      return fail(76, inspect(["\x1b[0m", "\b\f\x0b"]));
    if (isNode26 && inspect({ "a-b": 2, [Symbol("k")]: 1 }) !== "{ 'a-b': 2, Symbol(k): 1 }")
      return fail(77, inspect({ "a-b": 2, [Symbol("k")]: 1 }));
    if (inspect([1, 2, 3], { maxArrayLength: 2 }) !== "[ 1, 2, ... 1 more item ]")
      return fail(78, inspect([1, 2, 3], { maxArrayLength: 2 }));
    if (inspect(new Set([1, 2, 3]), { maxArrayLength: 1 }) !== "Set(3) { 1, ... 2 more items }")
      return fail(79, inspect(new Set([1, 2, 3]), { maxArrayLength: 1 }));
    if (inspect(new Map([[1, 1], [2, 2], [3, 3]]), { maxArrayLength: 1 }) !== "Map(3) { 1 => 1, ... 2 more items }")
      return fail(80, inspect(new Map([[1, 1], [2, 2], [3, 3]]), { maxArrayLength: 1 }));
    const customObj = {
      [inspect.custom](d: number, opts: { stylize?: unknown }) {
        return "custom(" + typeof opts.stylize + "," + d + ")";
      },
    };
    if (inspect(customObj, { depth: 1 }) !== "custom(function,1)") return fail(81, inspect(customObj, { depth: 1 }));
    if (isNode26 && inspect(new Proxy({ t: 1 }, {})) !== "Proxy({ t: 1 })")
      return fail(82, inspect(new Proxy({ t: 1 }, {})));
    if (inspect([1, 2][Symbol.iterator]()) !== "Object [Array Iterator] {}")
      return fail(83, inspect([1, 2][Symbol.iterator]()));

    // util.format fixes
    const circ: { self?: unknown } = {};
    circ.self = circ;
    if (format("%j", circ) !== "[Circular]") return fail(84, format("%j", circ));
    if (format("%s %s %s", -0, 5n, Symbol("y")) !== "-0 5n Symbol(y)")
      return fail(85, format("%s %s %s", -0, 5n, Symbol("y")));
    if (format("%s", { toString() { return "custom!"; } }) !== "custom!")
      return fail(86, format("%s", { toString() { return "custom!"; } }));
    if (format("%s", new Foo()) !== "Foo { a: 1 }")
      return fail(87, format("%s", new Foo()));
  }

  // === 5. Missing node:util helpers, styleText, parseArgs ===
  {
    if (debug !== debuglog || util.debug !== debuglog || util.deprecate !== deprecate) return fail(90);
    if (getSystemErrorName(-2) !== "ENOENT") return fail(91, getSystemErrorName(-2));
    if (getSystemErrorMessage(-2) !== "no such file or directory") return fail(92, getSystemErrorMessage(-2));
    const errMap = getSystemErrorMap();
    if (errMap.get(-2)?.[0] !== "ENOENT" || errMap.size < 80) return fail(93);
    if (getSystemErrorName(-999999) !== "Unknown system error -999999") return fail(94);
    for (const bad of [0, 1]) {
      try { getSystemErrorName(bad); return fail(95); }
      catch (e: unknown) {
        if ((e as { code?: string }).code !== "ERR_OUT_OF_RANGE") return fail(96);
      }
    }

    // diff, getCallSites, transferableAbort*
    const d = diff(["a", "b", "c"], ["a", "d", "c"]);
    if (JSON.stringify(d) !== '[[0,"a"],[1,"b"],[-1,"d"],[0,"c"]]') return fail(97, JSON.stringify(d));
    const sites = getCallSites(2);
    if (!Array.isArray(sites)) return fail(98);
    const ac = transferableAbortController();
    if (transferableAbortSignal(ac.signal) !== ac.signal) return fail(99);

    // deprecate preserves new.target and honors throwDeprecation / noDeprecation
    class LegacyCtor {
      v: number;
      constructor(v: number) { this.v = v; }
    }
    const DepCtor = deprecate(LegacyCtor, "legacy ctor", "DEP_TINT_TEST_1") as unknown as typeof LegacyCtor;
    const prevNoDep = (process as unknown as { noDeprecation?: boolean }).noDeprecation;
    (process as unknown as { noDeprecation?: boolean }).noDeprecation = true;
    const inst = new DepCtor(7);
    (process as unknown as { noDeprecation?: boolean }).noDeprecation = prevNoDep;
    if (!(inst instanceof LegacyCtor) || inst.v !== 7) return fail(100);

    // debuglog disabled by default unless NODE_DEBUG matches
    const dbgOff = debuglog("unlikely_tint_section_xyz");
    if (dbgOff.enabled !== false) return fail(101);
    let cbCalled = false;
    const dbgCb = debuglog("unlikely_tint_section_cb", () => { cbCalled = true; });
    dbgCb("hello");
    if (!cbCalled) return fail(102);

    // styleText: none, array, nested reopen, invalid format, invalid stream
    if (styleText("none", "n", { validateStream: false }) !== "n") return fail(103);
    if (styleText(["bold", "red"], "x", { validateStream: false }) !== "\u001b[1m\u001b[31mx\u001b[39m\u001b[22m")
      return fail(104);
    const nested = styleText(
      "red",
      "a" + styleText("blue", "b", { validateStream: false }) + "c",
      { validateStream: false },
    );
    if (nested !== "\u001b[31ma\u001b[34mb\u001b[31mc\u001b[39m") return fail(105, JSON.stringify(nested));
    try {
      styleText("bogus_style", "x", { validateStream: false });
      return fail(106);
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      if (err.code !== "ERR_INVALID_ARG_VALUE" || !String(err.message).includes("'red'"))
        return fail(107, err.code + ":" + err.message);
    }
    try {
      styleText("red", "x", { stream: { isTTY: true } });
      return fail(108);
    } catch (e: unknown) {
      if ((e as { code?: string }).code !== "ERR_INVALID_ARG_TYPE") return fail(109);
    }

    // parseArgs error messages
    const expectParseErr = (cfg: Parameters<typeof parseArgs>[0], code: string, msg: string): boolean => {
      try {
        parseArgs(cfg);
        return false;
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        return err.code === code && err.message === msg;
      }
    };
    if (!expectParseErr(
      { args: ["--file"], options: { file: { type: "string" } } },
      "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
      "Option '--file <value>' argument missing",
    )) return fail(110);
    if (!expectParseErr(
      { args: ["-f"], options: { file: { type: "string", short: "f" } } },
      "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
      "Option '-f, --file <value>' argument missing",
    )) return fail(111);
    if (!expectParseErr(
      { args: ["--file", "--x"], options: { file: { type: "string" } } },
      "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
      "Option '--file' argument is ambiguous.\nDid you forget to specify the option argument for '--file'?\nTo specify an option argument starting with a dash use '--file=-XYZ'.",
    )) return fail(112);
    if (!expectParseErr(
      { args: ["-f", "--x"], options: { file: { type: "string", short: "f" } } },
      "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
      "Option '-f' argument is ambiguous.\nDid you forget to specify the option argument for '-f'?\nTo specify an option argument starting with a dash use '--file=-XYZ' or '-f-XYZ'.",
    )) return fail(113);
    if (!expectParseErr(
      { args: ["--flag=1"], options: { flag: { type: "boolean" } } },
      "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
      "Option '--flag' does not take an argument",
    )) return fail(114);
    if (!expectParseErr(
      { args: ["--flag=1"], options: { flag: { type: "boolean", short: "f" } } },
      "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
      "Option '-f, --flag' does not take an argument",
    )) return fail(115);
    if (!expectParseErr(
      { args: ["--nope"], options: {}, allowPositionals: true },
      "ERR_PARSE_ARGS_UNKNOWN_OPTION",
      "Unknown option '--nope'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"--nope\"",
    )) return fail(116);
  }

  return 42;
}
`;

test("URL, path, and util parity fixture matches Node", async () => {
  const fixture = (await import(
    "data:text/javascript," +
      encodeURIComponent(stripTypeScriptTypes(parityFixtureSource))
  )) as { run(isNode26: boolean): number };
  assert.equal(
    fixture.run(Number(process.versions.node.split(".")[0]) >= 26),
    42,
  );
  if (existsSync("/opt/homebrew/bin/node")) {
    const out = execFileSync(
      "/opt/homebrew/bin/node",
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(parityFixtureSource) +
          "\nconst rc = run(Number(process.versions.node.split('.')[0]) >= 26); if (rc !== 42) process.exit(rc);",
      ],
      { env: { ...process.env, TZ: "UTC" }, encoding: "utf8" },
    );
    assert.equal(out, "");
  }
});

test("URL, path, util, and env parity fixture runs natively under LLDB", () => {
  const entry =
    parityFixtureSource.replace("export function run(", "function runParity(") +
    String.raw`
if (process.argv[1] === "env") {
  const log = debuglog("tint_foo");
  const off = debuglog("tint_bar");
  log("hello %d", 7);
  off("should not appear");
  const old = deprecate((x: number) => x * 2, "old api", "DEP_TINT_ENV");
  const r1 = old(21);
  const r2 = old(10);
  const styled = styleText("red", "colored");
  console.log(JSON.stringify({
    enabled: log.enabled,
    offEnabled: off.enabled,
    r1,
    r2,
    styled,
    pid: process.pid,
  }));
  process.exitCode = 0;
} else {
  process.exitCode = runParity(true);
}
`;
  const built = prepareHostedFixture(
    entry,
    "node-url-path-util-parity",
    [
      ["node:url", runtime + "url.ts"],
      ["node:path", runtime + "path.ts"],
      ["node:util", runtime + "util.ts"],
      ["node:util/types", runtime + "util-types.ts"],
      ["node:process", runtime + "process.ts"],
      ["node:buffer", runtime + "buffer.ts"],
    ],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 134217728,
      allocationCapacity: 1048576,
    },
  );
  const prevNodeDebug = process.env.NODE_DEBUG;
  const prevForceColor = process.env.FORCE_COLOR;
  try {
    runNativeSuiteCase(built, ["main"], { cleanup: false, expectedStatus: 42 });
    process.env.NODE_DEBUG = "tint_f*";
    process.env.FORCE_COLOR = "1";
    const results = runNativeSuiteCase(built, ["env"], {
      cleanup: true,
      expectedStatus: 0,
    });
    if (results.length === 0) return;
    const res = results[0];
    assert.ok(res !== undefined && res.kind === "exited");
    const parsed = JSON.parse(res.stdout.trim()) as {
      enabled: boolean;
      offEnabled: boolean;
      r1: number;
      r2: number;
      styled: string;
      pid: number;
    };
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.offEnabled, false);
    assert.equal(parsed.r1, 42);
    assert.equal(parsed.r2, 20);
    assert.equal(parsed.styled, "\u001b[31mcolored\u001b[39m");
    assert.ok(
      res.stderr.includes("TINT_FOO " + parsed.pid + ": hello 7"),
      "expected debuglog output on stderr, got: " + res.stderr,
    );
    assert.ok(!res.stderr.includes("should not appear"));
    const depMatches =
      res.stderr.match(/\[DEP_TINT_ENV\] DeprecationWarning: old api/g) ?? [];
    assert.equal(
      depMatches.length,
      1,
      "expected exactly one deprecation warning, got: " + res.stderr,
    );
  } finally {
    if (prevNodeDebug === undefined) delete process.env.NODE_DEBUG;
    else process.env.NODE_DEBUG = prevNodeDebug;
    if (prevForceColor === undefined) delete process.env.FORCE_COLOR;
    else process.env.FORCE_COLOR = prevForceColor;
  }
});
