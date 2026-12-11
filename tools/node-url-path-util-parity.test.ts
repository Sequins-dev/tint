import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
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
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";
import { m1p4UrlPathUtilParitySource } from "./node-url-path-util-parity-fixture.ts";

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

test("URL, path, and util parity fixture matches Node", async () => {
  const fixture = (await import(
    "data:text/javascript," +
      encodeURIComponent(stripTypeScriptTypes(m1p4UrlPathUtilParitySource))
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
        stripTypeScriptTypes(m1p4UrlPathUtilParitySource) +
          "\nconst rc = run(Number(process.versions.node.split('.')[0]) >= 26); if (rc !== 42) process.exit(rc);",
      ],
      { env: { ...process.env, TZ: "UTC" }, encoding: "utf8" },
    );
    assert.equal(out, "");
  }
});

test("URL, path, util, and env parity fixture runs natively under LLDB", () => {
  const prevNodeDebug = process.env.NODE_DEBUG;
  const prevForceColor = process.env.FORCE_COLOR;
  try {
    runNodeCoreSuiteCase("m1p4-url-path-util-parity", ["main"], {
      expectedStatus: 42,
    });
    process.env.NODE_DEBUG = "tint_f*";
    process.env.FORCE_COLOR = "1";
    const results = runNodeCoreSuiteCase("m1p4-url-path-util-parity", ["env"], {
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
