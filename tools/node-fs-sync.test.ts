import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import { m3p1FsSyncSource, runNodeCoreSuiteCase } from "./node-core-suite.ts";

const cloexecFcntlSource = `
import { openSync, closeSync, mkdirSync, mkdtempSync, writeFileSync, opendirSync, rmSync } from "node:fs";
import { fcntl$get, F_GETFD, FD_CLOEXEC } from "tint:c/posix-process";
export function run(): number {
  const dir = mkdtempSync("/tmp/tint-fs-cloexec-");
  try {
    const file = dir + "/a";
    const fd = openSync(file, "w+");
    try {
      const flags = fcntl$get(fd, F_GETFD);
      if (flags < 0 || (flags & FD_CLOEXEC) === 0) return 1;
    } finally {
      closeSync(fd);
    }
    const sorted = dir + "/sorted";
    mkdirSync(sorted);
    for (const name of ["zeta", "Alpha", "beta", "_x", "10", "9", "B", "é"])
      writeFileSync(sorted + "/" + name, "");
    const handle = opendirSync(sorted);
    const names: string[] = [];
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync())
      names.push(String(entry.name));
    handle.closeSync();
    if (names.join(" ") !== "10 9 Alpha B _x beta zeta é") return 2;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return 42;
}
`;

test("the synchronous filesystem fixture matches Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-sync-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(m3p1FsSyncSource) +
          "\nconsole.log('fixture=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native synchronous filesystem calls share the ESM surface", () => {
  runNodeCoreSuiteCase("m3p1-node-fs-sync");
});

test("native fs.openSync sets FD_CLOEXEC and opendirSync yields sorted entries", () => {
  verifyHostedFixture(
    cloexecFcntlSource,
    "fs-cloexec-fcntl",
    [
      ["node:fs", "packages/native-runtime/src/node/fs.ts"],
      [
        "tint:c/posix-process",
        "packages/native-runtime/src/c/posix-process.d.ts",
      ],
    ],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 67108864,
      allocationCapacity: 1048576,
    },
  );
});
