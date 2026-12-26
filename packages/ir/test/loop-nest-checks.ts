import assert from "node:assert/strict";
import { verify, type FunctionIR } from "@tint/ir/scalar";
import { removeDeadStores } from "../src/optimization/dead-stores.ts";
import { specializeGeneralLoops } from "../src/optimization/general-loops.ts";
import { localizeLoopSlots } from "../src/optimization/loop-locals.ts";
import { peelInvariantTests } from "../src/optimization/loop-peeling.ts";
import {
  nestInputs,
  probe,
  randomNests,
  run,
  slowAdd,
} from "./general-functions.ts";

const budget = 10_000_000;

interface Rewrite {
  readonly fn: FunctionIR;
  /** How much the pass did. */
  readonly changes: number;
}
/** A loop pass to run on random loop nests. */
export interface LoopNestCheck {
  readonly name: string;
  /** Whether an operand that is not a number ends the function. */
  readonly escapes: boolean;
  /** Whether the pass also runs on specialized nests. */
  readonly specialized: boolean;
  /** Rounds of a full run, and the changes they must exceed. */
  readonly rounds: number;
  readonly least: number;
  readonly apply: (fn: FunctionIR) => Rewrite;
}

function specialize(fn: FunctionIR): Rewrite {
  const result = specializeGeneralLoops(fn, budget);
  assert.ok(result !== undefined);
  return { fn: result.fn, changes: result.specialized > 0 ? 1 : 0 };
}
function peel(fn: FunctionIR): Rewrite {
  const module = { functions: [fn, slowAdd, probe] },
    result = peelInvariantTests(fn, module, budget);
  assert.ok(result !== undefined);
  return { fn: result.fn, changes: result.peeled };
}
function removeStores(fn: FunctionIR): Rewrite {
  const result = removeDeadStores(fn, budget);
  assert.ok(result !== undefined);
  return { fn: result.fn, changes: result.removed };
}
function localize(fn: FunctionIR): Rewrite {
  const result = localizeLoopSlots(fn, budget);
  assert.ok(result !== undefined);
  return { fn: result.fn, changes: result.localized };
}

export const loopNestChecks: readonly LoopNestCheck[] = [
  {
    name: "specialization",
    escapes: false,
    specialized: false,
    rounds: 1500,
    least: 1000,
    apply: specialize,
  },
  {
    name: "peeling",
    escapes: false,
    specialized: true,
    rounds: 700,
    least: 0,
    apply: peel,
  },
  {
    name: "peeling with early exits",
    escapes: true,
    specialized: true,
    rounds: 700,
    least: 300,
    apply: peel,
  },
  {
    name: "dead store removal",
    escapes: false,
    specialized: true,
    rounds: 400,
    least: 400,
    apply: removeStores,
  },
  {
    name: "slot localization",
    escapes: false,
    specialized: true,
    rounds: 400,
    least: 100,
    apply: localize,
  },
  {
    name: "slot localization with early exits",
    escapes: true,
    specialized: true,
    rounds: 400,
    least: 100,
    apply: localize,
  },
];

/** Checks that `check` keeps the results and slow calls of `rounds` random
 * nests, and returns how many changes it made. */
export function checkLoopNests(check: LoopNestCheck, rounds: number): number {
  const next = randomNests(check.escapes);
  let changes = 0;
  for (let round = 0; round < rounds; round++) {
    const fn = next(),
      bodies = check.specialized ? [fn, specialize(fn).fn] : [fn];
    for (const body of bodies) {
      const result = check.apply(body);
      changes += result.changes;
      const checked = verify({ functions: [result.fn, slowAdd, probe] });
      assert.ok(checked.ok, JSON.stringify(checked));
      for (const inputs of nestInputs) {
        const before = run(fn, inputs),
          after = run(result.fn, inputs),
          label = "round " + round + " inputs " + inputs.map(String).join();
        assert.ok(Object.is(after.result, before.result), label);
        assert.deepEqual(after.calls, before.calls, label);
      }
    }
  }
  return changes;
}
