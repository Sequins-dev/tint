import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatBuildMetaJSON,
  formatCliErrorJSON,
  parseCliBatchSpec,
  parseCliBuildSpec,
} from "../src/build-spec.ts";

test("parseCliBuildSpec decodes program and compiler specs", () => {
  const program = parseCliBuildSpec(
    JSON.stringify({
      preset: "program",
      runtimeRoot: "/repo/tint",
      target: "linux-aarch64",
      entry: "fixture",
      start: "run",
      identifier: "tint-hosted-demo",
      extraModules: [
        {
          id: "fixture",
          text: "export function run(): number { return 42; }\n",
          dependencies: [
            ["node:path", "packages/native-runtime/src/node/path.ts"],
          ],
        },
      ],
      runtimes: [
        {
          module: "packages/native-runtime/src/intrinsics/clock.ts",
          namespace: "clock",
          retainedExports: ["monotonicMilliseconds"],
        },
      ],
      hostBindings: [
        {
          module: "packages/native-runtime/src/intrinsics/clock.ts",
          name: "monotonicMilliseconds",
          operation: "monotonic-time",
        },
      ],
      omittedHostOperations: ["cpu-sha256"],
      recordBindings: [
        {
          module: "packages/js-runtime/src/objects/index.ts",
          name: "viewObjectValue",
          operation: "view",
        },
      ],
      weakBindings: [
        {
          module: "packages/native-runtime/src/intrinsics/weak.ts",
          name: "createWeakSlot",
          operation: "new",
        },
      ],
      general: {
        nodeEventLoop: true,
        nodeCrypto: true,
        timeZonePath: "/usr/share/zoneinfo/UTC",
      },
      managedBytes: 4194304,
      allocationCapacity: 65536,
      allowDebugger: true,
      debugSymbols: true,
      debugDirectory: "/src/project",
      denseReferenceLists: false,
      serviceSlots: [
        {
          bind: { module: "test262-unit-slots", name: "slot0" },
          surface: "scriptRuntime",
        },
        {
          bind: { module: "test262-unit-slots", name: "slot1" },
          contract: "test262-script-v1",
          surface: "scriptRuntime",
        },
      ],
    }),
  );
  assert.equal(program.ok, true);
  if (!program.ok) return;
  assert.equal(program.value.preset, "program");
  assert.equal(program.value.entry, "fixture");
  assert.equal(program.value.start, "run");
  assert.equal(program.value.debugSymbols, true);
  assert.equal(program.value.debugDirectory, "/src/project");
  assert.equal(program.value.denseReferenceLists, false);
  assert.deepEqual(program.value.serviceSlots, [
    {
      bind: { module: "test262-unit-slots", name: "slot0" },
      surface: "scriptRuntime",
    },
    {
      bind: { module: "test262-unit-slots", name: "slot1" },
      contract: "test262-script-v1",
      surface: "scriptRuntime",
    },
  ]);
  assert.equal(program.value.extraModules.length, 1);
  assert.deepEqual(program.value.extraModules[0]?.dependencies, [
    {
      specifier: "node:path",
      target: "packages/native-runtime/src/node/path.ts",
    },
  ]);
  assert.deepEqual(program.value.omittedHostOperations, ["cpu-sha256"]);
  assert.equal(program.value.general?.nodeEventLoop, true);
  assert.equal(program.value.general?.nodeCrypto, true);
  assert.equal(program.value.general?.timeZonePath, "/usr/share/zoneinfo/UTC");

  const compiler = parseCliBuildSpec(
    JSON.stringify({
      preset: "compiler",
      entry: "packages/js-engine/src/cli.ts",
      threadedEntry: "packages/js-engine/src/cli-threaded.ts",
      identifier: "tint",
    }),
  );
  assert.equal(compiler.ok, true);
  if (!compiler.ok) return;
  assert.equal(compiler.value.preset, "compiler");
  assert.equal(
    compiler.value.threadedEntry,
    "packages/js-engine/src/cli-threaded.ts",
  );
  assert.equal(compiler.value.identifier, "tint");
});

test("parseCliBatchSpec decodes inline and file-backed batch items", () => {
  const batch = parseCliBatchSpec(
    JSON.stringify({
      runtimeRoot: ".",
      target: "darwin-aarch64",
      builds: [
        {
          output: "/tmp/a",
          metaOutput: "/tmp/a.meta.json",
          spec: {
            entry: "fixture",
            start: null,
            extraModules: [{ id: "fixture", text: "export const x = 1;" }],
          },
        },
        {
          output: "/tmp/b",
          specFile: "b.spec.json",
        },
        {
          output: "/tmp/c",
          entry: "c.entry.ts",
          managedBytes: 67108864,
          nodeEventLoop: true,
        },
      ],
    }),
  );
  assert.equal(batch.ok, true);
  if (!batch.ok) return;
  assert.equal(batch.value.builds.length, 3);
  assert.equal(batch.value.builds[0]?.spec?.start, null);
  assert.equal(batch.value.builds[1]?.specFile, "b.spec.json");
  assert.equal(batch.value.builds[2]?.entry, "c.entry.ts");
  assert.equal(batch.value.builds[2]?.managedBytes, 67108864);
  assert.equal(batch.value.builds[2]?.nodeEventLoop, true);
});

test("formatBuildMetaJSON emits valid JSON with escaped fallback details", () => {
  const formatted = formatBuildMetaJSON({
    bytes: 123456,
    generalFallback: 'unsupported "dynamic" feature\nline 2',
    generalModules: ["fixture", "helper.ts"],
  });
  assert.deepEqual(JSON.parse(formatted), {
    bytes: 123456,
    generalFallback: 'unsupported "dynamic" feature\nline 2',
    generalModules: ["fixture", "helper.ts"],
  });
  assert.equal(
    formatCliErrorJSON(
      "resolve",
      "packages/native-runtime/src/node/os-darwin-host.ts",
      "UNDECLARED_IMPORT: tint:c/darwin-os",
    ),
    '{"stage":"resolve","module":"packages/native-runtime/src/node/os-darwin-host.ts","message":"UNDECLARED_IMPORT: tint:c/darwin-os"}',
  );
  assert.equal(
    formatCliErrorJSON("link", undefined, "missing entry"),
    '{"stage":"link","message":"missing entry"}',
  );
});

test("parseCliBuildSpec rejects invalid host operations and malformed JSON", () => {
  assert.equal(parseCliBuildSpec("{bad").ok, false);
  assert.equal(
    parseCliBuildSpec(
      JSON.stringify({
        hostBindings: [{ module: "m", name: "f", operation: "not-a-host-op" }],
      }),
    ).ok,
    false,
  );
});
