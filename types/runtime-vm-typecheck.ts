import vm, { Script, compileFunction, constants, createContext } from "node:vm";

const sandbox = createContext({ count: 1 }, { name: "counter" });
const script = new Script("count += 1; count", {
  filename: "counter.js",
  lineOffset: 2,
});
const count: number = script.runInContext<number>(sandbox);
const context = createContext(constants.DONT_CONTEXTIFY);
const array: typeof Array = context.Array;
const calculate = compileFunction<(step: number) => number>(
  "return count + step + factor",
  ["step"],
  { parsingContext: sandbox, contextExtensions: [{ factor: 3 }] },
);
const answer: number = calculate(count);
vm.runInNewContext("1", sandbox, { contextName: "another counter" });
void [array, answer];
// @ts-expect-error code is a source string
new Script(42);
// @ts-expect-error compiled function has a declared parameter type
calculate("one");
// @ts-expect-error only objects can extend a function's scope
compileFunction("", [], { contextExtensions: ["value"] });
