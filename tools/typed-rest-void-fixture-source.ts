export const typedRestSource = `
type Item = { value: number };
function total(scale: number = 2, ...values: number[]): number {
  let sum = 0;
  for (const value of values) sum += value;
  return scale * sum;
}
function change(...xs: number[]): number[] {
  xs[0] = 99;
  return xs;
}
function words(...xs: readonly string[]): string { return xs[0] ?? ""; }
function records(...xs: Array<Item>): number { return xs[0]?.value ?? 0; }
function big(...xs: bigint[]): boolean { return (xs[0] ?? 0n) === 9007199254740993n; }
function captureRest(...xs: number[]): () => number {
  return () => (xs[0] ?? 0);
}
function stop(): number { throw new TypeError("stop"); }
export function run(): number {
  if (total() !== 0 || total(3, 4) !== 12 || total(2, 1, 2, 3) !== 12) return 1;
  if (total(undefined, 3, 4) !== 14) return 2;
  let order = 0;
  const mark = (n: number): number => { order = order * 10 + n; return n; };
  const collect = (...xs: number[]): number => total(1, ...xs);
  if (total(mark(1), mark(2), ...[mark(3), mark(4)], mark(5)) !== 14 || order !== 12345) return 3;
  const source: number[] = [7, 8];
  const a = change(...source);
  const b = change(...source);
  a[1] = 10;
  if (source[0] !== 7 || source[1] !== 8 || b[1] !== 8 || a[0] !== 99) return 4;
  const fn: (...xs: number[]) => number = collect;
  if (fn(...source) !== 15 || fn() !== 0) return 5;
  const capture = 3;
  const sum = (...xs: number[]): number => total(capture, ...xs);
  const obj = { sum(...xs: number[]): number { return sum(...xs); } };
  if (obj.sum(2, 3) !== 15) return 6;
  if (words(...["ok"]) !== "ok" || records({ value: 42 }) !== 42 || !big(9007199254740993n)) return 7;
  order = 0;
  try {
    total(mark(1), ...[mark(2)], stop(), mark(3));
    return 8;
  } catch {
    if (order !== 12) return 9;
  }
  if (captureRest(42)() !== 42) return 10;
  const bytes = new Uint8Array(2);
  bytes[0] = 20;
  bytes[1] = 21;
  if (total(1, ...bytes) !== 41) return 11;
  return 42;
}
`;

export const typedVoidSource = `
function named(xs: number[]): number { return xs.push(4); }
function invoke(action: () => void): void { action(); }
function invokeWith(xs: number[], action: (xs: number[]) => void): void { action(xs); }
function count(arr: number[]): unknown { return arr.push(1); }
function size(arr: number[]): number { return arr.length; }
export function run(): number {
  const values: number[] = [];
  const callback: () => void = () => count(values);
  callback();
  if (size(values) !== 1) return 1;
  invoke(() => values.push(2));
  if (size(values) !== 2) return 2;
  const callbacks: { action: () => void } = {
    action: () => { values.push(3); return "discard"; }
  };
  callbacks.action();
  if (size(values) !== 3) return 3;
  const namedCallback: (xs: number[]) => void = named;
  namedCallback(values);
  invokeWith(values, named);
  if (size(values) !== 5 || values[4] !== 4) return 4;
  return 42;
}
`;

export const typedCallbackAritySource = `
type Handler = (event: string, detail: number) => void;
type Mapper = (x: number, i: number) => number;
type WideNumbers = (
  a0: number, a1: number, a2: number, a3: number, a4: number,
  a5: number, a6: number, a7: number, a8: number, a9: number,
) => number;
type WideStrings = (
  s0: string, s1: string, s2: string, s3: string, s4: string, s5: string,
) => number;

function mapSum(xs: number[], f: Mapper): number {
  let s = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    if (x !== undefined) s += f(x, i);
  }
  return s;
}
function dbl(x: number): number { return x * 2; }
function constantSeven(): number { return 7; }
function addTwo(a: number, b: number): number { return a + b; }
function firstLen(s: string): number { return s.length; }
function boom(x: number): number {
  if (x === 2) throw new TypeError("boom");
  return x;
}
let eventLog = 0;
function on(h: Handler): void {
  h("ev", 9);
}
function recordEvent(e: string): number {
  eventLog += e.length;
  return eventLog;
}
function inspectLength(h: Mapper): number {
  return h.length;
}
function callWideNumbers(f: WideNumbers): number {
  return f(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
}
function callWideStrings(f: WideStrings): number {
  return f("a", "bb", "ccc", "dddd", "eeeee", "ffffff");
}

export function run(): number {
  const xs: number[] = [1, 2, 3];
  // Contextual shorter arrow, function expression, zero-arg arrow, named functions.
  if (mapSum(xs, (x) => x * 2) !== 12) return 1;
  if (mapSum(xs, function(x) { return x + 1; }) !== 9) return 2;
  if (mapSum(xs, () => 5) !== 15) return 3;
  if (mapSum(xs, dbl) !== 12) return 4;
  if (mapSum(xs, constantSeven) !== 21) return 5;

  // Void callbacks with shorter arity (both contextual and named discarding return).
  eventLog = 0;
  on(() => { eventLog += 1; });
  on((e) => { eventLog += e.length; });
  on(recordEvent);
  if (eventLog !== 5) return 6;

  // Observable Function.prototype.length stays the declared parameter count.
  const paddedArrow: Mapper = (x) => x * 3;
  const paddedZero: Mapper = () => 1;
  const paddedFull: Mapper = (x, i) => x + i;
  const g: Mapper = dbl;
  if (
    paddedArrow.length !== 1 ||
    paddedArrow["length"] !== 1 ||
    paddedZero.length !== 0 ||
    paddedFull.length !== 2 ||
    dbl.length !== 1 ||
    g.length !== 1 ||
    inspectLength((x) => x) !== 1 ||
    inspectLength(() => 0) !== 0 ||
    inspectLength(dbl) !== 1 ||
    inspectLength(constantSeven) !== 0
  )
    return 7;

  // Function identity is preserved without wrapping.
  if (g !== dbl) return 8;
  if (g(6, 99) !== 12) return 9;

  // Side-effecting extra arguments are still evaluated in source order.
  let order = 0;
  const trace = (n: number): number => {
    order = order * 10 + n;
    return n;
  };
  if (paddedArrow(trace(1), trace(2)) !== 3 || order !== 12) return 10;
  order = 0;
  if (g(trace(3), trace(4)) !== 6 || order !== 34) return 11;

  // Throwing shorter callbacks unwind cleanly.
  let caught = 0;
  try {
    mapSum(xs, boom);
    return 12;
  } catch (e) {
    if (e instanceof TypeError) caught++;
  }
  try {
    mapSum(xs, (x) => {
      if (x === 3) throw new RangeError("arrow-boom");
      return x;
    });
    return 13;
  } catch (e) {
    if (e instanceof RangeError) caught++;
  }
  if (caught !== 2) return 14;

  // Shorter callbacks stored in a typed array of handlers and called indirectly.
  const handlers: Mapper[] = [
    dbl,
    constantSeven,
    (x) => x + 10,
    (x, i) => x + i,
  ];
  let indirectSum = 0;
  for (let i = 0; i < handlers.length; i++) {
    const h = handlers[i];
    if (h !== undefined) indirectSum += h(4, i);
  }
  // dbl(4)=8, constantSeven()=7, (4+10)=14, (4+3)=7 => 36
  if (indirectSum !== 36) return 15;

  // Prefix ABI compatibility with register + stack overflow arguments (>8 floats, >4 refs).
  const wideNums: WideNumbers[] = [addTwo, dbl, constantSeven];
  const wn0 = wideNums[0], wn1 = wideNums[1], wn2 = wideNums[2];
  if (
    wn0 === undefined || wn1 === undefined || wn2 === undefined ||
    callWideNumbers(wn0) !== 3 ||
    callWideNumbers(wn1) !== 2 ||
    callWideNumbers(wn2) !== 7
  )
    return 16;

  const wideStrs: WideStrings[] = [firstLen, constantSeven];
  const ws0 = wideStrs[0], ws1 = wideStrs[1];
  if (
    ws0 === undefined || ws1 === undefined ||
    callWideStrings(ws0) !== 1 ||
    callWideStrings(ws1) !== 7
  )
    return 17;

  return 42;
}
`;

export const typedPaddedArrowSource = `
type Handler = (event: string, detail: number) => void;
let seen = 0;
const handlers: Handler[] = [];
function on(h: Handler): void { handlers.push(h); }
export function run(): number {
  seen = 0;
  handlers.length = 0;
  on(() => { seen++; });
  on((e) => { seen += e.length; });
  on(function(e) { seen += e.length; });
  for (const h of handlers) h("ab", 1);
  const f: Handler = (e) => { seen += e.length; };
  if (f.length !== 1) return 1;
  return seen === 5 ? 42 : 2;
}
`;
