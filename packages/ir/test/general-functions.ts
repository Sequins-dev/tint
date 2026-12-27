import assert from "node:assert/strict";
import type {
  Block,
  FunctionIR,
  Instruction,
  RecordLayout,
  ScalarType,
  Terminator,
} from "@tint/ir/scalar";

export const s = { start: 0, end: 0 };

/** What an inline cache yields on a miss. */
const absent = Symbol("absent");
export type Value =
  | number
  | boolean
  | string
  | null
  | undefined
  | typeof absent
  | ElementArray
  | Elements;
/** An array: its elements are numbers alone, or any values; never both. */
export interface ElementArray {
  readonly elements: Elements;
}
export interface Elements {
  readonly numbers: readonly number[];
  readonly values: readonly Value[];
}
/** An array of `list`, held as numbers alone where that is all it has. */
export function elementArray(list: readonly Value[]): ElementArray {
  const numbers = list.filter((value) => typeof value === "number");
  return {
    elements:
      numbers.length === list.length
        ? { numbers, values: [] }
        : { numbers: [], values: list },
  };
}
/** The layouts of `ElementArray` and `Elements`. */
export const elementRecords: readonly RecordLayout[] = [
  {
    byteLength: 16,
    fields: [{ offset: 8, type: "optional-reference", mutable: true }],
  },
  {
    byteLength: 48,
    fields: [
      { offset: 8, type: "number", mutable: true },
      { offset: 16, type: "Float64Array", mutable: true },
      { offset: 24, type: "number", mutable: true },
      { offset: 32, type: "Uint8Array", mutable: true },
      { offset: 40, type: "reference", mutable: true },
    ],
  },
];
function isArray(value: Value): value is ElementArray {
  return typeof value === "object" && value !== null && "elements" in value;
}
function isElements(value: Value): value is Elements {
  return typeof value === "object" && value !== null && "values" in value;
}
/** `list[index]` for a whole index inside it. */
function element(list: readonly Value[], index: Value): Value {
  return typeof index === "number" && Number.isInteger(index) && index in list
    ? list[index]
    : absent;
}
/** The slow path of `left + right`: a function the loops call. */
export const slowAdd: FunctionIR = {
  id: 1,
  name: "slowAdd",
  exported: false,
  parameters: [0, 1],
  slots: ["general", "general"],
  returnType: "general",
  entry: 0,
  blocks: [
    {
      id: 0,
      instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
      terminator: { kind: "return", value: 0, ...s },
    },
  ],
};

/** Stands in for an inline cache: the interpreter makes every third one miss,
 * and `slowAdd` then computes the value. */
export const probe: FunctionIR = {
  ...slowAdd,
  id: 2,
  name: "probe",
  parameters: [0],
  slots: ["general"],
};

const operations: Record<string, (left: number, right: number) => Value> = {
  "+": (left, right) => left + right,
  "-": (left, right) => left - right,
  "/": (left, right) => left / right,
  "|": (left, right) => left | right,
  ">>>": (left, right) => left >>> right,
  "<": (left, right) => left < right,
  "<=": (left, right) => left <= right,
  ">": (left, right) => left > right,
  ">=": (left, right) => left >= right,
  "===": (left, right) => left === right,
  "!==": (left, right) => left !== right,
};

/** Runs `fn`, recording slow calls, how many number tests ran and how many
 * element reads looked their storage up. */
export function run(
  fn: FunctionIR,
  inputs: readonly Value[],
): { result: Value; calls: string[]; tests: number; reads: number } {
  const slots: Value[] = fn.slots.map((type) =>
    type === "number" ? 0 : type === "boolean" ? false : undefined,
  );
  fn.parameters.forEach((slot, index) => (slots[slot] = inputs[index]));
  const calls: string[] = [];
  let at = fn.entry,
    tests = 0,
    probes = 0,
    reads = 0;
  for (let steps = 0; steps < 20000; steps++) {
    const block = fn.blocks[at]!,
      values = new Map<number, Value>();
    const get = (id: number): Value => {
      assert.ok(values.has(id), "undefined value v" + id);
      return values.get(id);
    };
    for (const op of block.instructions)
      switch (op.kind) {
        case "constant":
        case "string-literal":
          values.set(op.id, op.value);
          break;
        case "load":
          values.set(op.id, slots[op.slot]);
          break;
        case "store":
          slots[op.slot] = get(op.value);
          break;
        case "general-none":
          values.set(op.id, undefined);
          break;
        case "general-wrap":
          values.set(op.id, get(op.value));
          break;
        case "general-is":
          if (op.type === "number") tests++;
          values.set(
            op.id,
            op.type === "absent"
              ? get(op.value) === absent
              : op.type === "null"
                ? get(op.value) === null
                : op.type === "object"
                  ? isArray(get(op.value))
                  : typeof get(op.value) === op.type,
          );
          break;
        case "element-load":
        case "general-element-load": {
          const object = get(op.object);
          reads++;
          values.set(
            op.id,
            isArray(object)
              ? element(
                  op.kind === "element-load"
                    ? object.elements.numbers
                    : object.elements.values,
                  get(op.index),
                )
              : absent,
          );
          break;
        }
        case "general-slot-load": {
          const tags = get(op.tags);
          assert.ok(isElements(tags));
          const value = element(tags.values, get(op.index));
          assert.notEqual(value, absent, "slot load outside its storage");
          values.set(op.id, value);
          break;
        }
        case "record-has": {
          const object = get(op.object);
          values.set(
            op.id,
            op.record === 0 ? isArray(object) : isElements(object),
          );
          break;
        }
        case "record-read": {
          const object = get(op.object);
          if (op.record === 0) {
            assert.ok(isArray(object));
            values.set(op.id, object.elements);
            break;
          }
          assert.ok(isElements(object));
          values.set(
            op.id,
            op.field === 0
              ? object.numbers.length
              : op.field === 2
                ? object.values.length
                : object,
          );
          break;
        }
        case "general-value": {
          const value = get(op.value);
          if (op.type === "reference") {
            assert.ok(isArray(value), "trapping general-value");
            values.set(op.id, value);
            break;
          }
          // An unchecked read of another category yields arbitrary bits.
          if (typeof value === op.type) values.set(op.id, value);
          else {
            assert.equal(op.unchecked, true, "trapping general-value");
            values.set(op.id, 12345.5);
          }
          break;
        }
        case "binary": {
          const operation = operations[op.operator];
          assert.ok(operation, "interpreter: " + op.operator);
          values.set(
            op.id,
            operation(get(op.left) as number, get(op.right) as number),
          );
          break;
        }
        case "unary": {
          if (op.operator === "!") {
            values.set(op.id, get(op.operand) !== true);
            break;
          }
          const operand = get(op.operand) as number;
          assert.ok(
            op.operator === "-" ||
              op.operator === "ceil" ||
              op.operator === "trunc" ||
              op.operator === "uint32",
          );
          values.set(
            op.id,
            op.operator === "-"
              ? -operand
              : op.operator === "uint32"
                ? operand >>> 0
                : Math[op.operator](operand),
          );
          break;
        }
        case "call": {
          const [left, right] = op.arguments.map(get);
          if (op.target === probe.id) {
            calls.push("probe " + String(left));
            values.set(op.id!, probes++ % 3 === 0 ? absent : left);
            break;
          }
          calls.push(String(left) + "," + String(right));
          const sum = ((left as number) + (right as number)) as Value;
          // Doubling strings stay short.
          values.set(op.id!, typeof sum === "string" ? sum.slice(-40) : sum);
          break;
        }
        default:
          assert.fail("interpreter: " + op.kind);
      }
    const term = block.terminator;
    if (term.kind === "jump") at = term.target;
    else if (term.kind === "branch")
      at = get(term.condition) === true ? term.consequent : term.alternate;
    else if (term.kind === "return")
      return { result: get(term.value!), calls, tests, reads };
    else assert.fail("interpreter: " + term.kind);
  }
  assert.fail("interpreter: no end");
}

/** Builds functions the way untyped arithmetic lowers. */
export class Builder {
  readonly blocks: { ops: Instruction[]; term: Terminator }[] = [];
  readonly slots: ScalarType[] = [];
  at = this.block();
  next = 0;
  block(): number {
    this.blocks.push({ ops: [], term: { kind: "trap", ...s } });
    return this.blocks.length - 1;
  }
  slot(type: ScalarType = "general"): number {
    this.slots.push(type);
    return this.slots.length - 1;
  }
  op(op: Instruction): number {
    this.blocks[this.at]!.ops.push(op);
    return this.next++;
  }
  load(slot: number): number {
    return this.op({ kind: "load", id: this.next, slot, ...s });
  }
  store(slot: number, value: number): void {
    this.blocks[this.at]!.ops.push({ kind: "store", slot, value, ...s });
  }
  literal(slot: number, value: Value): void {
    if (value === undefined)
      this.store(slot, this.op({ kind: "general-none", id: this.next, ...s }));
    else {
      assert.ok(typeof value !== "symbol" && typeof value !== "object");
      const scalar =
        typeof value === "string"
          ? this.op({ kind: "string-literal", id: this.next, value, ...s })
          : this.op({ kind: "constant", id: this.next, value, ...s });
      this.store(
        slot,
        this.op({ kind: "general-wrap", id: this.next, value: scalar, ...s }),
      );
    }
  }
  jump(target: number): void {
    this.blocks[this.at]!.term = { kind: "jump", target, ...s };
  }
  /** Branches on `slot` holding a number. */
  number(slot: number, consequent: number, alternate: number): void {
    const value = this.load(slot);
    this.branch(
      this.op({
        kind: "general-is",
        id: this.next,
        value,
        type: "number",
        ...s,
      }),
      consequent,
      alternate,
    );
  }
  branch(condition: number, consequent: number, alternate: number): void {
    this.blocks[this.at]!.term = {
      kind: "branch",
      condition,
      consequent,
      alternate,
      ...s,
    };
  }
  unwrap(slot: number): number {
    const value = this.load(slot);
    return this.op({
      kind: "general-value",
      id: this.next,
      value,
      type: "number",
      ...s,
    });
  }
  /** `target = left + right` with a number path and a slow path. */
  add(target: number, left: number, right: number): void {
    const second = this.block(),
      fast = this.block(),
      slow = this.block(),
      join = this.block();
    this.number(left, second, slow);
    this.at = second;
    this.number(right, fast, slow);
    this.at = fast;
    const a = this.unwrap(left),
      b = this.unwrap(right),
      sum = this.op({
        kind: "binary",
        id: this.next,
        operator: "+",
        left: a,
        right: b,
        ...s,
      });
    this.store(
      target,
      this.op({ kind: "general-wrap", id: this.next, value: sum, ...s }),
    );
    this.jump(join);
    this.at = slow;
    const l = this.load(left),
      r = this.load(right);
    this.store(
      target,
      this.op({
        kind: "call",
        id: this.next,
        target: 1,
        arguments: [l, r],
        ...s,
      } as Instruction),
    );
    this.jump(join);
    this.at = join;
  }
  /** `target = left + right`, leaving for `escape` unless both are numbers. */
  checkedAdd(target: number, left: number, right: number, escape: number) {
    for (const slot of [left, right]) {
      const next = this.block();
      this.number(slot, next, escape);
      this.at = next;
    }
    const a = this.unwrap(left),
      b = this.unwrap(right),
      sum = this.op({
        kind: "binary",
        id: this.next,
        operator: "+",
        left: a,
        right: b,
        ...s,
      });
    this.store(
      target,
      this.op({ kind: "general-wrap", id: this.next, value: sum, ...s }),
    );
  }
  /** Runs `body` if both slots hold numbers and `left <operator> right`. */
  compare(
    operator: string,
    left: number,
    right: number,
    body: () => void,
  ): void {
    const second = this.block(),
      both = this.block(),
      holds = this.block(),
      join = this.block();
    this.number(left, second, join);
    this.at = second;
    this.number(right, both, join);
    this.at = both;
    const a = this.unwrap(left),
      b = this.unwrap(right);
    this.branch(
      this.op({
        kind: "binary",
        id: this.next,
        operator,
        left: a,
        right: b,
        ...s,
      }),
      holds,
      join,
    );
    this.at = holds;
    body();
    this.jump(join);
    this.at = join;
  }
  /** `target = source <operator> 0` if `source` is a number, else unchanged. */
  convert(target: number, source: number, operator: "|" | ">>>"): void {
    const yes = this.block(),
      join = this.block();
    this.number(source, yes, join);
    this.at = yes;
    const value = this.unwrap(source),
      zero = this.op({ kind: "constant", id: this.next, value: 0, ...s }),
      converted = this.op({
        kind: "binary",
        id: this.next,
        operator,
        left: value,
        right: zero,
        ...s,
      });
    this.store(
      target,
      this.op({ kind: "general-wrap", id: this.next, value: converted, ...s }),
    );
    this.jump(join);
    this.at = join;
  }
  call(target: FunctionIR, slots: readonly number[]): number {
    const values = slots.map((slot) => this.load(slot));
    return this.op({
      kind: "call",
      id: this.next,
      target: target.id,
      arguments: values,
      ...s,
    } as Instruction);
  }
  flag(slot: number, value: boolean): void {
    this.store(slot, this.op({ kind: "constant", id: this.next, value, ...s }));
  }
  /** `target = cached(source)`, with a flag telling a later branch whether
   * the cache missed; a miss also adds `source` to `count`. */
  cached(target: number, source: number, count: number): void {
    const missed = this.slot("boolean"),
      found = this.slot(),
      miss = this.block(),
      join = this.block(),
      again = this.block(),
      after = this.block();
    this.flag(missed, false);
    const value = this.call(probe, [source]);
    this.store(found, value);
    this.branch(
      this.op({
        kind: "general-is",
        id: this.next,
        value,
        type: "absent",
        ...s,
      }),
      miss,
      join,
    );
    this.at = miss;
    this.store(found, this.call(slowAdd, [source, source]));
    this.flag(missed, true);
    this.jump(join);
    this.at = join;
    this.branch(this.load(missed), again, after);
    this.at = again;
    this.add(count, count, source);
    this.jump(after);
    this.at = after;
    this.store(target, this.load(found));
  }
  finish(parameters: readonly number[]): FunctionIR {
    return {
      id: 0,
      name: "loops",
      exported: true,
      parameters,
      slots: this.slots,
      returnType: "general",
      entry: 0,
      blocks: this.blocks.map((block, id): Block => ({
        id,
        instructions: block.ops,
        terminator: block.term,
      })),
    };
  }
}
/** `for (i = 0; i < count; i++) body`, with a number slot counting. */
export function repeat(b: Builder, count: number, body: () => void): void {
  const counter = b.slot("number"),
    zero = b.op({ kind: "constant", id: b.next, value: 0, ...s });
  b.store(counter, zero);
  const header = b.block(),
    inside = b.block(),
    after = b.block();
  b.jump(header);
  b.at = header;
  const i = b.load(counter),
    n = b.op({ kind: "constant", id: b.next, value: count, ...s });
  b.branch(
    b.op({
      kind: "binary",
      id: b.next,
      operator: "<",
      left: i,
      right: n,
      ...s,
    }),
    inside,
    after,
  );
  b.at = inside;
  body();
  const j = b.load(counter),
    one = b.op({ kind: "constant", id: b.next, value: 1, ...s });
  b.store(
    counter,
    b.op({
      kind: "binary",
      id: b.next,
      operator: "+",
      left: j,
      right: one,
      ...s,
    }),
  );
  b.jump(header);
  b.at = after;
}
/** Random loop nests over two parameters, the same ones each run. With
 * `escapes`, an operand that is not a number ends the function instead of
 * calling the slow path. */
export function randomNests(escapes: boolean = false): () => FunctionIR {
  let seed = 1;
  const random = (limit: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % limit;
  };
  const literals: readonly Value[] = [0, 1, 2.5, -0, true, "s", undefined];
  return () => {
    const b = new Builder(),
      parameters = [b.slot(), b.slot()],
      locals = [...parameters, b.slot(), b.slot(), b.slot()];
    for (const slot of locals.slice(2))
      b.literal(slot, literals[random(random(3) === 0 ? 7 : 4)]);
    const pick = (): number => locals[random(locals.length)]!;
    const escape = escapes ? b.block() : -1;
    const add = (target: number, left: number, right: number): void => {
      if (escapes) b.checkedAdd(target, left, right, escape);
      else b.add(target, left, right);
    };
    let budget = 14;
    const statement = (depth: number): void => {
      if (budget-- <= 0) return;
      const kind = random(14);
      if (kind === 13) {
        const operator = ["<", "<=", ">", ">="][random(4)]!;
        b.compare(operator, pick(), pick(), () => statement(depth));
      } else if (kind > 10) {
        const target = pick();
        b.convert(
          target,
          random(2) === 0 ? target : pick(),
          kind === 11 ? "|" : ">>>",
        );
      } else if (kind === 10 && !escapes) b.cached(pick(), pick(), pick());
      else if (kind < 5 || kind === 10) add(pick(), pick(), pick());
      else if (kind === 5)
        b.literal(pick(), literals[random(random(3) === 0 ? 7 : 4)]);
      else if (kind === 6) b.store(pick(), b.load(pick()));
      else if (kind === 7) {
        // A test the program itself makes, joining both ways.
        const yes = b.block(),
          no = b.block(),
          join = b.block();
        b.number(pick(), yes, no);
        b.at = yes;
        statement(depth);
        b.jump(join);
        b.at = no;
        statement(depth);
        b.jump(join);
        b.at = join;
      } else if (depth < 3)
        repeat(b, 1 + random(3), () => {
          for (let i = random(4); i >= 0; i--) statement(depth + 1);
        });
    };
    repeat(b, 3, () => {
      for (let i = 0; i < 4; i++) statement(1);
    });
    const result = b.slot();
    add(result, locals[2]!, locals[3]!);
    add(result, result, locals[4]!);
    const value = b.load(result);
    b.blocks[b.at]!.term = { kind: "return", value, ...s };
    if (escapes) {
      b.at = escape;
      const left = b.load(locals[2]!);
      b.blocks[escape]!.term = { kind: "return", value: left, ...s };
    }
    return b.finish(parameters);
  };
}
/** Parameter mixes the nests run with. */
export const nestInputs: readonly (readonly Value[])[] = [
  [1, 2],
  [0.5, "x"],
  [0.5, 0.2],
  [-0.5, -0.25],
  [undefined, 3],
  [true, false],
  [-0, 4294967295],
];
