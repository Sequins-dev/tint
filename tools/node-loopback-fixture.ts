import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

export function registerNodeLoopbackFixture(
  name: string,
  fixture: string,
  source: string,
  imports: readonly string[],
  nodeFlags: readonly string[] = [],
): void {
  test(name + " matches Node on loopback", () => {
    const out = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        ...nodeFlags,
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          '\nconsole.log("fixture=" + await run());',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(out.status, 0, out.stderr + out.stdout);
    assert.match(out.stdout, /^fixture=42$/m);
  });
  test(name + " runs natively on loopback", () => {
    verifyHostedFixture(
      source,
      fixture,
      imports.map((entry) => [
        "node:" + entry,
        "packages/native-runtime/src/node/" +
          (entry === "crypto" ? "crypto-streams" : entry) +
          ".ts",
      ]),
      [],
      [],
      [],
      {
        nodeEventLoop: true,
        managedBytes: 134217728,
        allocationCapacity: 1048576,
      },
    );
  });
}
