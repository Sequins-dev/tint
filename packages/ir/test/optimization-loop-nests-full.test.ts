import assert from "node:assert/strict";
import test from "node:test";
import { checkLoopNests, loopNestChecks } from "./loop-nest-checks.ts";

for (const check of loopNestChecks)
  test("random loop nests keep their results: " + check.name, () => {
    const changes = checkLoopNests(check, check.rounds);
    assert.ok(changes > check.least, "changes: " + changes);
  });
