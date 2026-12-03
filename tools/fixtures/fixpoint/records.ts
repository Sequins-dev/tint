export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface TaggedOk {
  readonly ok: true;
  readonly value: number;
}

export interface TaggedErr {
  readonly ok: false;
  readonly code: number;
}

export type EvalResult = TaggedOk | TaggedErr;

export class Shape {
  readonly id: number;
  constructor(id: number) {
    this.id = id;
  }
  area(): number {
    return this.id;
  }
}

export class Rect extends Shape {
  readonly width: number;
  readonly height: number;
  constructor(id: number, width: number, height: number) {
    super(id);
    this.width = width;
    this.height = height;
  }
  override area(): number {
    return this.width * this.height + this.id;
  }
}

export class WeightedRect extends Rect {
  readonly weight: number;
  constructor(id: number, width: number, height: number, weight: number) {
    super(id, width, height);
    this.weight = weight;
  }
  override area(): number {
    return super.area() * this.weight;
  }
}

export function makeAccumulator(seed: number): (delta: number) => number {
  let state = seed;
  return (delta: number): number => {
    state = (state * 31 + delta) % 1000003;
    return state;
  };
}

export function evaluatePoint(point: Point, limit: number): EvalResult {
  const sum = point.x * 3 + point.y * 5;
  if (sum > limit) return { ok: false, code: sum - limit };
  return { ok: true, value: sum };
}

export function runRecordsCheck(): number {
  const shapes: Shape[] = [
    new Shape(7),
    new Rect(3, 4, 5),
    new WeightedRect(2, 3, 6, 2),
  ];
  const acc = makeAccumulator(11);
  for (let i = 0; i < shapes.length; i++) {
    const item = shapes[i];
    if (item !== undefined) acc(item.area());
  }
  let total = 0;
  for (let i = 0; i < 20; i++) {
    const res = evaluatePoint({ x: i, y: i + 2 }, 70);
    if (res.ok) total += res.value;
    else total += res.code * 2;
  }
  return acc(total);
}
