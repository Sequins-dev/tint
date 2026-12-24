// Mixed program: the module the typed pipeline rejects (and its importers)
// compiles with general semantics, while the typed library it imports keeps
// typed compilation and is reached through checked entries: arguments are
// checked against the declared primitive types, and an ill-typed call
// throws a TypeError instead of entering typed code. Exports of up to six
// parameters take positional calls, so every arity class is called with too
// few, exact, surplus, spread and forwarded arguments, and from tail position.
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const library = `export function sumSquares(n: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) total = (total + i * i) % 1000003;
  return total;
}
export function label(name: string, count?: number): string { return name + ":" + (count ?? 0); }
export const scale: number = 3;
export function zero(): string { return "zero"; }
export function pair(a: number, b?: string): string { return a + "/" + (b ?? "-"); }
export function three(a: number, b: string, c?: boolean): string { return a + b + (c === undefined ? "-" : String(c)); }
export function six(a: number, b: number, c: number, d: number, e: number, f?: string): string {
  return a + "," + b + "," + c + "," + d + "," + e + "," + (f ?? "-");
}
export function seven(a: number, b: number, c: number, d: number, e: number, f: number, g?: string): string {
  return a + "," + b + "," + c + "," + d + "," + e + "," + f + "," + (g ?? "-");
}
export function same(value: unknown): unknown { return value; }
export function fail(limit: number): number { throw new RangeError("over " + limit); }`;
const parsed = parseModule(createSourceTextView(library));
if (!parsed.ok) throw Error(JSON.stringify(parsed.error));
verifyHostedFixture(
  `import { sumSquares, label, scale, zero, pair, three, six, seven, same, fail } from "./lib";
class Box { value: number; constructor(value: number) { this.value = value; } }
function rejects(action: () => unknown): boolean {
  try { action(); } catch (error) { return error instanceof TypeError; }
  return false;
}
function forward(f: any, ...args: any[]): any { return f(...args); }
function tailPair(a: any, b: any): any { return pair(a, b); }
function tailSix(a: any): any { return six(a, 2, 3, 4, 5, "t"); }
function calls(): string {
  const log: string[] = [], loose: any = { pair, three, six, seven, zero, value: 1 }, object = { tag: 1 };
  const evaluated: string[] = [];
  const next = (name: string, value: any): any => { evaluated.push(name); return value; };
  log.push(zero(), loose.zero(1, 2, 3));
  log.push(pair(1), pair(1, "b"), loose.pair(1, "b", 3), forward(pair, 4, "s"), tailPair(5, "t"));
  log.push(three(1, "b"), three(1, "b", true), loose.three(1, "b", false, 9), forward(three, 4, "s"));
  log.push(six(1, 2, 3, 4, 5), loose.six(1, 2, 3, 4, 5, "f"), loose.six(1, 2, 3, 4, 5, "f", 7), tailSix(1));
  log.push(seven(1, 2, 3, 4, 5, 6), loose.seven(1, 2, 3, 4, 5, 6, "g", 8));
  log.push(pair.call(undefined, 6, "c"), three.apply(undefined, [7, "a", true]), pair.bind(undefined, 8)("d"));
  log.push([1, 2].map(loose.pair === pair ? (n: number): string => pair(n) : String).join("+"));
  log.push(String(same(object) === object), String(same("s")), String(same(undefined)), String(same(null)));
  loose.three(next("a", 1), next("b", "x"), next("c", true));
  log.push(evaluated.join(""));
  let raised = "";
  try { fail(3); } catch (error) { raised = error instanceof RangeError ? error.message : "wrong error"; }
  log.push(raised);
  log.push(String(rejects(() => loose.pair()) && rejects(() => loose.pair("1")) && rejects(() => loose.pair(1, null))
    && rejects(() => loose.three(1, 2)) && rejects(() => loose.six(1, 2, 3, 4)) && rejects(() => loose.six(1, 2, 3, 4, 5, 6))
    && rejects(() => loose.seven(1, 2, 3)) && rejects(() => tailPair("x", "y")) && rejects(() => new loose.pair(1))
    && rejects(() => loose.value(1, 2, 3))));
  return log.join(" ");
}
const expectedCalls = "zero zero 1/- 1/b 1/b 4/s 5/t 1b- 1btrue 1bfalse 4s- 1,2,3,4,5,- 1,2,3,4,5,f 1,2,3,4,5,f 1,2,3,4,5,t"
  + " 1,2,3,4,5,6,- 1,2,3,4,5,6,g 6/c 7atrue 8/d 1/-+2/- true s undefined null abc over 3 true";
export function run(): number {
  const box = new Box(sumSquares(1000) * scale);
  let rejected = false;
  try { Reflect.apply(sumSquares, undefined, ["x"]); } catch (error) { rejected = error instanceof TypeError; }
  console.log(label("n"), label("m", 2), box.value, rejected);
  const actual = calls();
  console.log(actual);
  return actual === expectedCalls && label("n") === "n:0" && label("m", 2) === "m:2" && box.value === 2497512 && rejected ? 42 : 1;
}`,
  "general-boundary",
  [["./lib", "lib"]],
  [{ id: "lib", module: parsed.value, dependencies: new Map() }],
  [],
  [],
  { managedBytes: 67108864, allocationCapacity: 1048576 },
);
