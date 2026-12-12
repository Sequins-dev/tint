import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

// Regression test for unoptimized (`optimization: "none"`) startup frame bloat:
// a large module initializer with thousands of sequential block-local slots and
// temporaries must pack into a small frame and start cleanly within a 1 MiB
// stack budget on both AArch64 and x86-64.
function buildLargeInitializerSource(entries: number): string {
  const lines: string[] = [
    "const items: string[] = [];",
    "let checksum = 0;",
    "function record(label: string, value: number): number {",
    "  items.push(label);",
    "  return value + label.length;",
    "}",
  ];
  for (let i = 0; i < entries; i++) {
    lines.push(
      `checksum += record("entry-" + String(${i}) + "-" + String(${i % 7}), ${i % 17} + ${i % 13});`,
    );
  }
  lines.push(
    "export function run(): number {",
    `  if (items.length !== ${entries} || checksum <= 0) return 1;`,
    "  return 42;",
    "}",
  );
  return lines.join("\n") + "\n";
}

test("large unoptimized module initializer starts within a 1 MiB stack budget", () => {
  const image = verifyHostedFixture(
    buildLargeInitializerSource(4000),
    "unoptimized-startup-large-init",
    [],
    [],
    [],
    [],
    {
      requireTyped: true,
      managedBytes: 16777216,
      allocationCapacity: 524288,
      stackBytes: 1048576,
      optimization: "none",
    },
  );
  if (!process.env.TINT_BUILD_ONLY) {
    rmSync(dirname(image), { recursive: true, force: true });
  }
});
