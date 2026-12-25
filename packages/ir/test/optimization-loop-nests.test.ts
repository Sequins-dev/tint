import test from "node:test";
import { checkLoopNests, loopNestChecks } from "./loop-nest-checks.ts";

// Few rounds: this file also runs natively, unoptimized, where a round takes
// hundreds of milliseconds. optimization-loop-nests-full has the full run.
for (const check of loopNestChecks)
  test("a few random loop nests keep their results: " + check.name, () => {
    checkLoopNests(check, 12);
  });
