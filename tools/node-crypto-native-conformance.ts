import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { extractCryptoCases } from "./node-crypto-conformance.ts";

type Cases = ReturnType<typeof extractCryptoCases>;

function caseName({
  file,
  ranges,
  name,
}: Pick<Cases[number], "file" | "ranges" | "name">): string {
  return (
    file + ":" + ranges.map((range) => range.join("-")).join(",") + " " + name
  );
}

// Harness-provided assertions, Node's common callback accounting and ESM imports.
const harness = `
import crypto from "node:crypto";
import { Buffer, kMaxLength } from "node:buffer";
import { argv } from "node:process";
function equal(actual, expected, message) {
  if (!Object.is(actual, expected))
    throw new Error((message ?? 'strictEqual') + ': ' + String(actual) + ' != ' + String(expected));
}
function equivalent(actual, expected) {
  if (Object.is(actual, expected)) return true;
  if (typeof actual !== 'object' || actual === null ||
      typeof expected !== 'object' || expected === null) return false;
  if (Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)) return false;
  const a = Object.keys(actual);
  const b = Object.keys(expected);
  if (a.length !== b.length) return false;
  for (const key of a) if (!b.includes(key) || !equivalent(actual[key], expected[key])) return false;
  return true;
}
const counted = [];
let currentCase = '';
function mustCall(callback, expected = 1) {
  const record = { name: currentCase, calls: 0, expected };
  counted.push(record);
  return function(...args) {
    record.calls++;
    if (record.calls > expected) throw new Error(record.name + ': callback ran too often');
    if (callback !== undefined) return Reflect.apply(callback, this, args);
  };
}
function invalidArgTypeHelper(input) {
  if (input === null || input === undefined) return ' Received ' + String(input);
  if (typeof input === 'object') return ' Received an instance of ' + Object.getPrototypeOf(input).constructor.name;
  const text = typeof input === 'string' ? "'" + input + "'" : String(input);
  return ' Received type ' + typeof input + ' (' + text + ')';
}
const common = {
  mustCall,
  mustNotCall() { return () => {throw new Error('Unexpected callback');}; },
  mustSucceed(callback) {
    return mustCall((error, ...args) => {
      equal(error, null, 'Unexpected callback failure');
      if (callback !== undefined) callback(...args);
    });
  },
  invalidArgTypeHelper,
};
const hasFIPS = () => false;
const assert = {
  strictEqual: equal,
  notStrictEqual(actual, expected, message) {
    if (Object.is(actual, expected)) throw new Error(message ?? 'notStrictEqual');
  },
  deepStrictEqual(actual, expected, message) {
    if (!equivalent(actual, expected)) throw new Error(message ?? 'deepStrictEqual');
  },
  throws(body, expected) {
    try { body(); }
    catch (error) {
      if (expected instanceof RegExp) {
        if (!expected.test(String(error))) throw error;
      } else if (typeof expected === 'function') {
        if (expected === Error || Error.prototype.isPrototypeOf(expected.prototype)) {
          if (!(error instanceof expected)) throw error;
        } else equal(expected(error), true);
      } else if (expected !== undefined) {
        for (const key of Object.keys(expected)) {
          if (expected[key] instanceof RegExp) {
            if (!expected[key].test(error[key])) throw error;
          } else equal(error[key], expected[key], key);
        }
      }
      return;
    }
    throw new Error('Missing expected exception');
  }
};
`;
function suiteFixtureSource(casesByFile: ReadonlyMap<string, Cases>): string {
  const declarations: string[] = [];
  const branches: string[] = [];
  let checkIndex = 0;
  for (const [file, groups] of casesByFile) {
    const entries: string[] = [];
    for (const { name, ranges, source } of groups) {
      const index = checkIndex++;
      // The pinned random cases include this setup line. Use the harness's
      // ESM binding and preserve the upstream assertions.
      const body = source.replace(
        /^const \{ kMaxLength \} = require\('buffer'\);\n/m,
        "",
      );
      declarations.push(`function check${index}() {\n${body}\n}\n`);
      const id = JSON.stringify(caseName({ file, ranges, name }));
      entries.push(
        `    currentCase=${id};\n    try { check${index}(); checked.push(currentCase); } catch(error) { failed++; console.error('FAIL ' + currentCase + ' ' + String(error)); }`,
      );
    }
    branches.push(
      `  case ${JSON.stringify(file)}:\n${entries.join("\n")}\n    break;`,
    );
  }
  return `"use strict";\n${harness}\n${declarations.join("")}
export async function run() { let failed=0; const checked=[];
switch (argv[1]) {
${branches.join("\n")}
  default:
    return 99;
}
for(let tries=0; tries<200 && counted.some(entry => entry.calls<entry.expected); tries++)
  await new Promise(resolve => setTimeout(resolve,5));
for (const name of checked) {
  if (counted.some(entry => entry.name === name && entry.calls !== entry.expected)) {
    failed++;
    console.error('FAIL ' + name + ' callback count');
  } else console.log('PASS ' + name);
}
return failed === 0 ? 42 : failed; }
`;
}

export function prepareCryptoConformanceFixture(root: string):
  | {
      readonly image: string;
      readonly cases: ReadonlyMap<string, Cases>;
      readonly selected: Cases;
    }
  | undefined {
  const selected = extractCryptoCases(root);
  const files = [...new Set(selected.map(({ file }) => file))];
  const cases = new Map(
    files.map((file) => [file, selected.filter((item) => item.file === file)]),
  );
  if (cases.size === 0) return undefined;
  const source = suiteFixtureSource(cases);
  const image = sharedFixtureImage(
    "node-crypto-conformance-suite",
    [source],
    () =>
      prepareHostedFixture(
        source,
        "node-crypto-conformance-suite",
        [
          ["node:buffer", "packages/native-runtime/src/node/buffer.ts"],
          ["node:crypto", "packages/native-runtime/src/node/crypto-streams.ts"],
          ["node:process", "packages/native-runtime/src/node/process.ts"],
        ],
        [],
        [],
        [],
        {
          nodeEventLoop: true,
          managedBytes: 67108864,
          allocationCapacity: 1048576,
        },
      ),
  );
  return { image, cases, selected };
}

if (import.meta.main) {
  const [root, output] = process.argv.slice(2);
  assert.ok(
    root && output,
    "Usage: node tools/node-crypto-native-conformance.ts <node-source> <report-path>",
  );
  const target = nativeFixtureTarget().name;
  const selected = extractCryptoCases(root);
  const files = [...new Set(selected.map(({ file }) => file))];
  const cases = new Map(
    files.map((file) => [file, selected.filter((item) => item.file === file)]),
  );
  const buildErrors: { file: string; error: string }[] = [];
  const jobs: {
    readonly file: string;
    readonly artifact: ReturnType<typeof nativeArtifact>;
    readonly args: readonly string[];
    readonly timeoutMs: number;
  }[] = [];
  let imageDirectory: string | undefined;
  if (cases.size > 0) {
    try {
      const prepared = prepareCryptoConformanceFixture(root);
      if (prepared !== undefined) {
        imageDirectory = dirname(prepared.image);
        const artifact = nativeArtifact(
          target,
          prepared.image,
          prepared.image + ".manifest.json",
        );
        for (const file of cases.keys()) {
          jobs.push({
            file,
            artifact,
            args: [file],
            timeoutMs: 30000,
          });
        }
      }
    } catch (error) {
      for (const file of cases.keys())
        buildErrors.push({ file, error: String(error) });
    }
  }
  try {
    const observations = runNativeBatch(jobs, {
      ...process.env,
      ...(process.platform === "linux" &&
      process.arch === "x64" &&
      process.env.TINT_NATIVE_RUNNER === undefined
        ? { TINT_NATIVE_RUNNER: "x64-local" }
        : {}),
    });
    const results = jobs.map(({ file }, index) => {
      const observation = observations[index];
      assert.ok(observation, file);
      const groups = cases.get(file);
      assert.ok(groups, file);
      const expected = groups.map(caseName);
      const seen = observation.stdout
        .split(/\r?\n/)
        .filter((line) => line.startsWith("PASS "))
        .map((line) => line.slice(5));
      const missing = expected.filter((name) => !seen.includes(name));
      const unexpected = seen.filter((name) => !expected.includes(name));
      const valid =
        observation.kind === "exited" &&
        observation.status === 42 &&
        seen.length === expected.length &&
        missing.length === 0 &&
        unexpected.length === 0;
      return {
        file,
        selected: expected.length,
        passed: expected.length - missing.length,
        missing,
        unexpected,
        valid,
        observation,
      };
    });
    const passed = results.reduce((total, result) => total + result.passed, 0);
    const valid =
      buildErrors.length === 0 && results.every((result) => result.valid);
    writeFileSync(
      output,
      JSON.stringify(
        {
          target,
          selected: selected.length,
          passed,
          valid,
          buildErrors,
          results,
        },
        null,
        2,
      ) + "\n",
      { flag: "wx" },
    );
    console.error(
      target +
        " passed " +
        passed +
        "/" +
        selected.length +
        " crypto case groups",
    );
    process.exitCode = Number(!valid);
  } finally {
    if (imageDirectory !== undefined) {
      rmSync(imageDirectory, { recursive: true, force: true });
    }
  }
}
