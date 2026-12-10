import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runtimeTreeFiles } from "./frozen-runtime-tree.ts";

const abiManifest = JSON.stringify({
  name: "@tint/abi",
  exports: Object.fromEntries(
    ["host", "c", "weak-slot", "unwind"].map((name) => {
      const stem = name === "c" ? "c/index" : name;
      return [
        "./" + name,
        { types: `./dist/${stem}.d.ts`, import: `./dist/${stem}.js` },
      ];
    }),
  ),
});

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tint-runtime-tree-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const shared = {
  "packages/abi/src/host.ts":
    'import type { CTarget } from "./c/types.ts";\nexport const shutdown = -1;',
  "packages/abi/src/c/types.ts": "export interface CTarget {}",
  "packages/abi/src/c/index.ts": 'export * from "./types.ts";',
  "packages/abi/src/weak-slot.ts": "export const weak = 1;",
  "packages/abi/src/unwind.ts": "export const unwind = 1;",
  "packages/native-runtime/src/tracing/scan.ts": [
    'import { shutdown } from "@tint/abi/host";',
    'import { weak } from "@tint/abi/weak-slot";',
    'import { list } from "@tint/foundation/collections/number-list";',
    'import { cycle } from "../cycle.ts";',
    'export { other } from "tint:ffi";',
  ].join("\n"),
  "packages/native-runtime/src/cycle.ts":
    'import "./tracing/scan.ts";\nexport const cycle = 1;',
  "packages/native-runtime/src/ffi/dynamic.ts": [
    'import type { CTarget } from "@tint/abi/c";',
    'import { helper } from "../helper.ts";',
  ].join("\n"),
  "packages/native-runtime/src/helper.ts":
    'import { fresh } from "./fresh.ts";\nexport const helper = fresh;',
};

/** Runs `check` on a tree and snapshot workspace, then removes both. */
function withWorkspaces(
  treeFiles: Record<string, string>,
  snapshotFiles: Record<string, string>,
  check: (tree: string, snapshot: string) => void,
): void {
  const tree = workspace({
      "packages/abi/package.json": abiManifest,
      ...treeFiles,
    }),
    snapshot = workspace(snapshotFiles);
  try {
    check(tree, snapshot);
  } finally {
    rmSync(tree, { recursive: true, force: true });
    rmSync(snapshot, { recursive: true, force: true });
  }
}

test("--runtime-tree copies the runtime and the host-ABI files its buildable modules import", () => {
  withWorkspaces(
    {
      ...shared,
      // Only the tree has it: a new runtime file joins the build, with the
      // contract files it imports.
      "packages/native-runtime/src/fresh.ts":
        'import type { CTarget } from "@tint/abi/c";\nexport const fresh = 1;',
    },
    {
      ...shared,
      // A snapshot-only runtime file keeps its frozen version.
      "packages/native-runtime/src/retired.ts": "export const retired = 1;",
    },
    (tree, snapshot) =>
      assert.deepEqual(runtimeTreeFiles(tree, snapshot), {
        files: [
          "packages/abi/src/c/index.ts",
          "packages/abi/src/c/types.ts",
          "packages/abi/src/host.ts",
          "packages/abi/src/weak-slot.ts",
          "packages/native-runtime/src/cycle.ts",
          "packages/native-runtime/src/ffi/dynamic.ts",
          "packages/native-runtime/src/fresh.ts",
          "packages/native-runtime/src/helper.ts",
          "packages/native-runtime/src/tracing/scan.ts",
        ],
        added: ["packages/native-runtime/src/fresh.ts"],
        missing: [],
      }),
  );
});

test("--runtime-tree adds new contract files reached by relative imports", () => {
  const host = 'import { tag } from "./tag.ts";\nexport const shutdown = tag;';
  withWorkspaces(
    {
      ...shared,
      "packages/abi/src/host.ts": host,
      "packages/abi/src/tag.ts": "export const tag = -1;",
      "packages/native-runtime/src/fresh.ts": "export const fresh = 1;",
    },
    shared,
    (tree, snapshot) => {
      const overlay = runtimeTreeFiles(tree, snapshot);
      assert.deepEqual(overlay.added, [
        "packages/abi/src/tag.ts",
        "packages/native-runtime/src/fresh.ts",
      ]);
      assert.ok(overlay.files.includes("packages/abi/src/tag.ts"));
      assert.deepEqual(overlay.missing, []);
    },
  );
});

test("--runtime-tree leaves new workload sources outside the overlay", () => {
  const importer = "packages/native-runtime/src/index.ts";
  const workload = "packages/compiler/src/fresh.ts";
  withWorkspaces(
    {
      ...shared,
      [importer]: 'import "../../compiler/src/fresh.ts";',
      [workload]: "export const fresh = 1;",
      "packages/native-runtime/src/fresh.ts": "export const fresh = 1;",
    },
    { ...shared, [importer]: "" },
    (tree, snapshot) => {
      const overlay = runtimeTreeFiles(tree, snapshot);
      assert.ok(!overlay.files.includes(workload));
      assert.ok(!overlay.added.includes(workload));
      assert.deepEqual(overlay.missing, [importer + " -> " + workload]);
    },
  );
});

test("--runtime-tree does not build a new runtime file that needs a new workload file", () => {
  const workload = "packages/compiler/src/fresh.ts";
  withWorkspaces(
    {
      ...shared,
      [workload]: "export const fresh = 1;",
      // Its contract import is not followed: the file cannot build.
      "packages/native-runtime/src/fresh.ts": [
        'import "../../compiler/src/fresh.ts";',
        'import { unwind } from "@tint/abi/unwind";',
      ].join("\n"),
    },
    shared,
    (tree, snapshot) => {
      const overlay = runtimeTreeFiles(tree, snapshot);
      assert.deepEqual(overlay.added, []);
      assert.ok(!overlay.files.includes("packages/abi/src/unwind.ts"));
      assert.ok(
        !overlay.files.includes("packages/native-runtime/src/fresh.ts"),
      );
      assert.deepEqual(overlay.missing, [
        "packages/native-runtime/src/fresh.ts -> " + workload,
      ]);
    },
  );
});

test("--runtime-tree cannot add contract files behind a new package specifier", () => {
  // The frozen import mappings have no entry for @tint/abi/unwind.
  const { "packages/abi/src/unwind.ts": _, ...frozen } = shared;
  withWorkspaces(
    {
      ...shared,
      "packages/native-runtime/src/helper.ts":
        'import { unwind } from "@tint/abi/unwind";\nexport const helper = unwind;',
    },
    frozen,
    (tree, snapshot) => {
      const overlay = runtimeTreeFiles(tree, snapshot);
      assert.deepEqual(overlay.added, []);
      assert.deepEqual(overlay.missing, [
        "packages/native-runtime/src/helper.ts -> packages/abi/src/unwind.ts",
      ]);
    },
  );
});

test("--runtime-tree rejects host-ABI imports the package does not export", () => {
  const files = {
    ...shared,
    "packages/native-runtime/src/fresh.ts": "export const fresh = 1;",
    "packages/native-runtime/src/agents.ts":
      'import { hidden } from "@tint/abi/private";',
  };
  const tree = workspace({
      ...files,
      "packages/abi/package.json": abiManifest,
    }),
    snapshot = workspace(files);
  try {
    assert.throws(
      () => runtimeTreeFiles(tree, snapshot),
      /agents\.ts imports unknown @tint\/abi\/private/,
    );
  } finally {
    rmSync(tree, { recursive: true, force: true });
    rmSync(snapshot, { recursive: true, force: true });
  }
});
