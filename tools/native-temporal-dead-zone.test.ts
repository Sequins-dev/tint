// A typed read or write of a `let` binding, or a `new` of a class, before
// its declaration has run is the binding's temporal dead zone: a catchable
// ReferenceError with V8's message naming the source binding, also inside
// a `try` in a function hoisted above the declaration. The same source runs
// in Node for the expected trace and natively under LLDB on the typed path.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";
import {
  cleanupNativeBinary,
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
  typedCaseDispatcher,
} from "./native-suite-runner.ts";

// The fixtures must compile on the typed path, not the general fallback (the
// builder reads this when it is imported).
process.env.TINT_GENERAL_FALLBACK = "0";
const { prepareHostedFixture, sharedFixtureImage } =
  await import("./hosted-fixture.ts");

const messages = `function describe(e: unknown): string {
  return e instanceof Error ? e.message : "other";
}
function readEarly(): string {
  try {
    return String(value);
  } catch (e) {
    return describe(e);
  }
}
function writeEarly(): string {
  try {
    value = 2;
    return "wrote";
  } catch (e) {
    return describe(e);
  }
}
function constructEarly(): string {
  try {
    return new Late().name;
  } catch (e) {
    return describe(e);
  }
}
const before = readEarly() + ";" + writeEarly() + ";" + constructEarly();
let value: number = 1;
class Late {
  name: string = "late";
}
const after = readEarly() + ";" + writeEarly() + ";" + constructEarly();
export function trace(): string {
  return before + "|" + after + "|" + String(value);
}
`;

// `instanceof ReferenceError` brings in the program realm.
const realmClassification = `function describe(e: unknown): string {
  return (e instanceof ReferenceError ? "R:" : "") + (e instanceof Error ? e.message : "other");
}
function readEarly(): string {
  try {
    return String(value);
  } catch (e) {
    return describe(e);
  }
}
function writeEarly(): string {
  try {
    value = 2;
    return "wrote";
  } catch (e) {
    return describe(e);
  }
}
function constructEarly(): string {
  try {
    return new Late().name;
  } catch (e) {
    return describe(e);
  }
}
const before = readEarly() + ";" + writeEarly() + ";" + constructEarly();
let value: number = 1;
class Late {
  name: string = "late";
}
const after = readEarly() + ";" + writeEarly() + ";" + constructEarly();
export function trace(): string {
  return before + "|" + after + "|" + String(value);
}
`;

async function expectedTrace(text: string): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "tint-tdz-"));
  try {
    const file = join(directory, "fixture.ts");
    writeFileSync(file, text);
    const module = (await import(pathToFileURL(file).href)) as {
      trace(): string;
    };
    return module.trace();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const tdzCases = [
  {
    id: "messages",
    title: "temporal dead zone reads and writes throw ReferenceError",
    source: messages,
    prefix: "Cannot access 'value'",
  },
  {
    id: "realm",
    title: "temporal dead zone errors are ReferenceError instances",
    source: realmClassification,
    prefix: "R:Cannot access 'value'",
  },
] as const;

let suiteBinary: string | undefined;
async function tdzSuiteBinary(): Promise<string> {
  if (suiteBinary !== undefined) return suiteBinary;
  const builtCases = await Promise.all(
    tdzCases.map(async (entry) => {
      const expected = await expectedTrace(entry.source);
      assert.ok(expected.startsWith(entry.prefix), expected);
      return {
        name: entry.id,
        specifier: `./${entry.id}.ts`,
        id: `fixture:tdz-${entry.id}`,
        text:
          entry.source +
          `export function run(): number { return trace() === ${JSON.stringify(expected)} ? 42 : 1; }\n`,
      };
    }),
  );
  const dispatcher = typedCaseDispatcher(builtCases);
  suiteBinary = sharedFixtureImage(
    "temporal-dead-zone-suite",
    [dispatcher, ...builtCases.map((entry) => entry.text)],
    () =>
      prepareHostedFixture(
        dispatcher,
        "temporal-dead-zone-suite",
        [
          ["node:process", nodeProcessModule],
          ...builtCases.map(({ specifier, id }): [string, string] => [
            specifier,
            id,
          ]),
        ],
        builtCases.map(({ id, text }) => parseFixtureModule(id, text)),
        [],
        [],
        {
          requireTyped: true,
          managedBytes: 67108864,
          allocationCapacity: 1048576,
        },
      ),
  );
  return suiteBinary;
}

after(() => {
  cleanupNativeBinary(suiteBinary);
});

for (const entry of tdzCases)
  test(entry.title, async () => {
    runNativeSuiteCase(await tdzSuiteBinary(), [entry.id]);
  });
