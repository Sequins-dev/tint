import { equalCharacter } from "./case-fold.ts";
import type {
  Instruction,
  RegExpProgram,
  MatchResult,
  CaptureRange,
  CompiledClassEntry,
} from "./model.ts";
import {
  matchText,
  lineTerminator,
  wordCharacter,
  entryMatches,
  setEnds,
  orderedEnds,
  type WorkBudget,
} from "./characters.ts";
interface RunResult {
  readonly kind: "match" | "no-match" | "limit";
  readonly position: number;
  readonly captures: Uint32Array;
}
const NONE = 0xffffffff;
const emptyUint32 = new Uint32Array(0);
let scratchInUse = false;
let scratchCaptures = new Uint32Array(32);
let scratchCounts = new Uint32Array(16);
let scratchStarts = new Uint32Array(16);
let scratchFrames = new Uint32Array(256);
function matchClassNonAscii(
  entries: readonly CompiledClassEntry[],
  inverted: boolean,
  ignoreCase: boolean,
  value: number,
  unicode: boolean,
  unicodeSets: boolean,
): boolean {
  let matches = false;
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (item === undefined) throw "REGEXP_CLASS_INVARIANT";
    if (entryMatches(item, value, ignoreCase, unicode, unicodeSets)) {
      matches = true;
      break;
    }
  }
  return inverted ? !matches : matches;
}
function stepBack(
  input: string,
  position: number,
  direction: number,
  unicode: boolean,
): number {
  if (direction > 0) {
    if (position <= 0) return -1;
    let end = position - 1;
    if (unicode && end > 0) {
      const value = input.charCodeAt(end);
      if (value >= 56320 && value <= 57343) {
        const lead = input.charCodeAt(end - 1);
        if (lead >= 55296 && lead <= 56319) end--;
      }
    }
    return end;
  }
  if (position >= input.length) return -1;
  if (unicode) {
    const value = input.codePointAt(position);
    if (value === undefined) return -1;
    return position + (value > 65535 ? 2 : 1);
  }
  return position + 1;
}
function consumeUnit(
  instruction: Instruction,
  input: string,
  position: number,
  direction: number,
  unicode: boolean,
  unicodeSets: boolean,
  budget: WorkBudget,
): number {
  if (instruction.kind === "set") {
    const ends = setEnds(
      instruction.body,
      input,
      position,
      direction,
      budget,
      instruction.ignoreCase,
    );
    if (ends.length > 1) throw "REGEXP_SINGLE_CHARACTER_INVARIANT";
    return ends[0] ?? -1;
  }
  let value = 0;
  let end = 0;
  if (direction > 0) {
    if (position >= input.length) return -1;
    if (unicode) {
      const cp = input.codePointAt(position);
      if (cp === undefined) return -1;
      value = cp;
      end = position + (cp > 65535 ? 2 : 1);
    } else {
      value = input.charCodeAt(position);
      end = position + 1;
    }
  } else {
    if (position <= 0) return -1;
    end = position - 1;
    value = input.charCodeAt(end);
    if (unicode && value >= 56320 && value <= 57343 && end > 0) {
      const lead = input.charCodeAt(end - 1);
      if (lead >= 55296 && lead <= 56319) {
        value = (lead - 55296) * 1024 + value - 56320 + 65536;
        end--;
      }
    }
  }
  let matches = false;
  if (instruction.kind === "character")
    matches = instruction.ignoreCase
      ? equalCharacter(value, instruction.value, true, unicode)
      : value === instruction.value;
  else if (instruction.kind === "dot")
    matches = instruction.dotAll || !lineTerminator(value);
  else if (instruction.kind === "class") {
    matches =
      value < 128
        ? instruction.ascii[value] !== 0
        : matchClassNonAscii(
            instruction.entries,
            instruction.inverted,
            instruction.ignoreCase,
            value,
            unicode,
            unicodeSets,
          );
  } else throw "REGEXP_SINGLE_CHARACTER_INVARIANT";
  return matches ? end : -1;
}
function run(
  program: RegExpProgram,
  input: string,
  entry: number,
  initialPosition: number,
  initialCaptures: Uint32Array,
  capLen: number,
  direction: number,
  budget: WorkBudget,
  useScratchPool: boolean,
): RunResult {
  const instructions = program.instructions;
  const inputLength = input.length;
  const repeats = program.repeats;
  const unicode = program.flags.unicode || program.flags.unicodeSets;
  const unicodeSets = program.flags.unicodeSets;
  const fastForward = !unicode && direction > 0;
  let pc = entry;
  let position = initialPosition;
  let captures = initialCaptures;
  let counts = emptyUint32;
  let starts = emptyUint32;
  if (repeats > 0) {
    if (useScratchPool) {
      if (scratchCounts.length < repeats) {
        scratchCounts = new Uint32Array(repeats);
        scratchStarts = new Uint32Array(repeats);
      }
      counts = scratchCounts;
      starts = scratchStarts;
      for (let i = 0; i < repeats; i++) {
        counts[i] = 0;
        starts[i] = NONE;
      }
    } else {
      counts = new Uint32Array(repeats);
      starts = new Uint32Array(repeats);
      for (let i = 0; i < repeats; i++) starts[i] = NONE;
    }
  }
  const frameStride = 3 + capLen + repeats * 2;
  let frameData = useScratchPool ? scratchFrames : emptyUint32;
  let frameTop = 0;
  function push(next: number, end: number, repeatMinimum: number): void {
    const needed = frameTop + frameStride;
    if (needed > frameData.length) {
      const nextCap = Math.max(frameData.length * 2, frameStride * 8, needed);
      const nextData = new Uint32Array(nextCap);
      if (frameTop > 0) nextData.set(frameData);
      frameData = nextData;
      if (useScratchPool) scratchFrames = nextData;
    }
    let offset = frameTop;
    frameData[offset++] = next;
    frameData[offset++] = end;
    frameData[offset++] = repeatMinimum;
    for (let i = 0; i < capLen; i++) frameData[offset++] = captures[i] ?? NONE;
    for (let i = 0; i < repeats; i++) frameData[offset++] = counts[i] ?? 0;
    for (let i = 0; i < repeats; i++) frameData[offset++] = starts[i] ?? NONE;
    frameTop = offset;
  }
  while (true) {
    if (--budget.remaining < 0) return { kind: "limit", position, captures };
    const instruction = instructions[pc];
    if (instruction === undefined) throw "REGEXP_INSTRUCTION_INVARIANT";
    let failed = false;
    switch (instruction.kind) {
      case "accept":
        return { kind: "match", position, captures };
      case "split":
        push(instruction.second, position, NONE);
        pc = instruction.first;
        break;
      case "save":
        captures[instruction.slot] = position;
        pc = instruction.next;
        break;
      case "character": {
        if (fastForward) {
          if (position >= inputLength) {
            failed = true;
          } else {
            const code = input.charCodeAt(position);
            const matched = instruction.ignoreCase
              ? equalCharacter(code, instruction.value, true, false)
              : code === instruction.value;
            if (matched) {
              position++;
              pc = instruction.next;
            } else failed = true;
          }
          break;
        }
        const end = consumeUnit(
          instruction,
          input,
          position,
          direction,
          unicode,
          unicodeSets,
          budget,
        );
        if (end < 0) failed = true;
        else {
          position = end;
          pc = instruction.next;
        }
        break;
      }
      case "dot": {
        if (fastForward) {
          if (position >= inputLength) {
            failed = true;
          } else {
            const code = input.charCodeAt(position);
            if (instruction.dotAll || !lineTerminator(code)) {
              position++;
              pc = instruction.next;
            } else failed = true;
          }
          break;
        }
        const end = consumeUnit(
          instruction,
          input,
          position,
          direction,
          unicode,
          unicodeSets,
          budget,
        );
        if (end < 0) failed = true;
        else {
          position = end;
          pc = instruction.next;
        }
        break;
      }
      case "class": {
        if (fastForward) {
          if (position >= inputLength) {
            failed = true;
          } else {
            const code = input.charCodeAt(position);
            const matched =
              code < 128
                ? instruction.ascii[code] !== 0
                : matchClassNonAscii(
                    instruction.entries,
                    instruction.inverted,
                    instruction.ignoreCase,
                    code,
                    false,
                    false,
                  );
            if (matched) {
              position++;
              pc = instruction.next;
            } else failed = true;
          }
          break;
        }
        const end = consumeUnit(
          instruction,
          input,
          position,
          direction,
          unicode,
          unicodeSets,
          budget,
        );
        if (end < 0) failed = true;
        else {
          position = end;
          pc = instruction.next;
        }
        break;
      }
      case "set": {
        const ends = orderedEnds(
          setEnds(
            instruction.body,
            input,
            position,
            direction,
            budget,
            instruction.ignoreCase,
          ),
          position,
        );
        const first = ends[0];
        if (first === undefined) {
          failed = true;
          break;
        }
        for (let i = ends.length - 1; i > 0; i--) {
          const end = ends[i];
          if (end === undefined) throw "REGEXP_ENDPOINT_INVARIANT";
          push(instruction.next, end, NONE);
        }
        position = first;
        pc = instruction.next;
        break;
      }
      case "assert": {
        let matches = false;
        if (instruction.assertion === "start")
          matches =
            position === 0 ||
            (instruction.multiline &&
              lineTerminator(input.charCodeAt(position - 1)));
        else if (instruction.assertion === "end")
          matches =
            position === inputLength ||
            (instruction.multiline &&
              lineTerminator(input.charCodeAt(position)));
        else {
          const boundary =
            wordCharacter(
              input.charCodeAt(position - 1),
              instruction.ignoreCase,
              unicode,
            ) !==
            wordCharacter(
              input.charCodeAt(position),
              instruction.ignoreCase,
              unicode,
            );
          matches = instruction.assertion === "word" ? boundary : !boundary;
        }
        if (matches) pc = instruction.next;
        else failed = true;
        break;
      }
      case "backreference": {
        let start = -1,
          end = -1;
        for (const capture of instruction.captures) {
          if (capture === undefined) throw "REGEXP_CAPTURE_INVARIANT";
          const a = captures[capture * 2],
            b = captures[capture * 2 + 1];
          if (a !== undefined && b !== undefined && a !== NONE && b !== NONE) {
            start = a;
            end = b;
            break;
          }
        }
        if (start < 0) {
          pc = instruction.next;
          break;
        }
        const matched = matchText(
          input,
          position,
          input.slice(start, end),
          direction,
          unicode,
          instruction.ignoreCase,
          budget,
        );
        if (matched < 0) failed = true;
        else {
          position = matched;
          pc = instruction.next;
        }
        break;
      }
      case "repeat-unit": {
        const body = instructions[instruction.body];
        if (body === undefined) throw "REGEXP_SINGLE_CHARACTER_INVARIANT";
        const minCount = instruction.min;
        const maxCount = instruction.max;
        let count = 0;
        let minimum = position;
        if (fastForward && body.kind === "class") {
          const ascii = body.ascii;
          const entries = body.entries;
          const inverted = body.inverted;
          const ignoreCase = body.ignoreCase;
          while (count < maxCount) {
            if (--budget.remaining < 0)
              return { kind: "limit", position, captures };
            if (position >= inputLength) break;
            const code = input.charCodeAt(position);
            const matched =
              code < 128
                ? ascii[code] !== 0
                : matchClassNonAscii(
                    entries,
                    inverted,
                    ignoreCase,
                    code,
                    false,
                    false,
                  );
            if (!matched) break;
            position++;
            count++;
            if (count === minCount) minimum = position;
          }
        } else if (fastForward && body.kind === "character") {
          const target = body.value;
          const ignoreCase = body.ignoreCase;
          while (count < maxCount) {
            if (--budget.remaining < 0)
              return { kind: "limit", position, captures };
            if (position >= inputLength) break;
            const code = input.charCodeAt(position);
            const matched = ignoreCase
              ? equalCharacter(code, target, true, false)
              : code === target;
            if (!matched) break;
            position++;
            count++;
            if (count === minCount) minimum = position;
          }
        } else if (fastForward && body.kind === "dot") {
          const dotAll = body.dotAll;
          while (count < maxCount) {
            if (--budget.remaining < 0)
              return { kind: "limit", position, captures };
            if (position >= inputLength) break;
            if (!dotAll && lineTerminator(input.charCodeAt(position))) break;
            position++;
            count++;
            if (count === minCount) minimum = position;
          }
        } else {
          while (count < maxCount) {
            if (--budget.remaining < 0)
              return { kind: "limit", position, captures };
            const end = consumeUnit(
              body,
              input,
              position,
              direction,
              unicode,
              unicodeSets,
              budget,
            );
            if (budget.remaining < 0)
              return { kind: "limit", position, captures };
            if (end < 0) break;
            position = end;
            count++;
            if (count === minCount) minimum = position;
          }
        }
        if (count < minCount) failed = true;
        else {
          if (count > minCount) {
            const prevEnd = fastForward
              ? position - 1
              : stepBack(input, position, direction, unicode);
            if (prevEnd < 0) throw "REGEXP_REPEAT_INVARIANT";
            push(instruction.next, prevEnd, minimum);
          }
          pc = instruction.next;
        }
        break;
      }
      case "repeat-enter":
        counts[instruction.slot] = 0;
        starts[instruction.slot] = NONE;
        pc = instruction.next;
        break;
      case "repeat-body":
        starts[instruction.slot] = position;
        for (const capture of instruction.captures) {
          if (capture === undefined) throw "REGEXP_CAPTURE_INVARIANT";
          captures[capture * 2] = NONE;
          captures[capture * 2 + 1] = NONE;
        }
        pc = instruction.next;
        break;
      case "repeat": {
        const count = counts[instruction.slot];
        if (count === undefined) throw "REGEXP_REPEAT_INVARIANT";
        if (count < instruction.min) pc = instruction.body;
        else if (count >= instruction.max) pc = instruction.exit;
        else {
          push(
            instruction.greedy ? instruction.exit : instruction.body,
            position,
            NONE,
          );
          pc = instruction.greedy ? instruction.body : instruction.exit;
        }
        break;
      }
      case "repeat-end": {
        const count = counts[instruction.slot];
        if (count === undefined) throw "REGEXP_REPEAT_INVARIANT";
        if (position === starts[instruction.slot] && count >= instruction.min)
          failed = true;
        else {
          counts[instruction.slot] = count + 1;
          pc = instruction.choice;
        }
        break;
      }
      case "look": {
        const savedCaptures = new Uint32Array(capLen);
        for (let i = 0; i < capLen; i++) savedCaptures[i] = captures[i] ?? NONE;
        const result = run(
          program,
          input,
          instruction.entry,
          position,
          savedCaptures,
          capLen,
          instruction.behind ? -1 : 1,
          budget,
          false,
        );
        if (result.kind === "limit") return result;
        if ((result.kind === "match") === instruction.negative) failed = true;
        else {
          if (!instruction.negative) captures = result.captures;
          pc = instruction.next;
        }
        break;
      }
    }
    if (failed) {
      if (budget.remaining < 0) return { kind: "limit", position, captures };
      if (frameTop === 0) return { kind: "no-match", position, captures };
      const base = frameTop - frameStride;
      pc = frameData[base] ?? 0;
      position = frameData[base + 1] ?? 0;
      const repeatMinimum = frameData[base + 2] ?? NONE;
      let offset = base + 3;
      for (let i = 0; i < capLen; i++)
        captures[i] = frameData[offset++] ?? NONE;
      for (let i = 0; i < repeats; i++) counts[i] = frameData[offset++] ?? 0;
      for (let i = 0; i < repeats; i++) starts[i] = frameData[offset++] ?? NONE;
      if (repeatMinimum !== NONE && position !== repeatMinimum) {
        const prevEnd = fastForward
          ? position - 1
          : stepBack(input, position, direction, unicode);
        if (prevEnd < 0) throw "REGEXP_REPEAT_INVARIANT";
        // Update the checkpoint in place while later instructions mutate
        // captures and enclosing repetition counters on each alternative.
        frameData[base + 1] = prevEnd;
      } else {
        frameTop = base;
      }
    }
  }
}
/** Input and capture offsets are UTF-16; execution never mutates the program.
 * Default work grows linearly with input size so a long linear scan is not
 * rejected solely for exceeding the small-input allowance. Explicit embedding
 * budgets remain absolute limits, including for large inputs. */
export function executeRegExp(
  program: RegExpProgram,
  input: string,
  start: number = 0,
  sticky: boolean = program.flags.sticky,
  maxSteps?: number,
): MatchResult {
  const explicitBudget = maxSteps !== undefined;
  const stepLimit = maxSteps ?? Math.max(1000000, (input.length + 1) * 16);
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(stepLimit) ||
    stepLimit < 1
  )
    return {
      kind: "invalid",
      message:
        "matching requires a nonnegative integer start and positive work budget",
    };
  const budget: WorkBudget = { remaining: stepLimit };
  let position = start;
  const unicode = program.flags.unicode || program.flags.unicodeSets;
  // A UTF-16 index into a surrogate pair identifies its containing code point.
  if (unicode && position > 0 && position < input.length) {
    const trail = input.charCodeAt(position),
      lead = input.charCodeAt(position - 1);
    if (trail >= 56320 && trail <= 57343 && lead >= 55296 && lead <= 56319)
      position--;
  }
  // Precomputed linear entry hints let non-matching long or empty inputs fail
  // in O(1)/O(indexOf) without allocating per-position scratch arrays.
  // Explicit caller budgets bypass pre-scans so exact step limits stay observable.
  const anchoredStart = !explicitBudget && program.anchoredStart;
  const firstLiteralCode = explicitBudget ? -1 : program.firstLiteralCode;
  const requiredChar = explicitBudget ? "" : program.requiredChar;
  if (anchoredStart && position > 0) return { kind: "no-match" };
  if (!explicitBudget && program.minMatchLength > input.length - position)
    return { kind: "no-match" };
  if (requiredChar !== "" && input.indexOf(requiredChar, position) < 0)
    return { kind: "no-match" };
  const firstLiteralChar =
    firstLiteralCode >= 0 ? String.fromCharCode(firstLiteralCode) : "";
  if (firstLiteralChar !== "") {
    if (sticky || anchoredStart) {
      if (
        position >= input.length ||
        input.charCodeAt(position) !== firstLiteralCode
      )
        return { kind: "no-match" };
    } else {
      const found = input.indexOf(firstLiteralChar, position);
      if (found < 0) return { kind: "no-match" };
      position = found;
    }
  }
  const captureSlots = (program.captures + 1) * 2;
  const ownsScratch = !scratchInUse;
  let captureScratch: Uint32Array;
  if (ownsScratch) {
    scratchInUse = true;
    if (scratchCaptures.length < captureSlots)
      scratchCaptures = new Uint32Array(captureSlots);
    captureScratch = scratchCaptures;
  } else {
    captureScratch = new Uint32Array(captureSlots);
  }
  try {
    let firstIteration = true;
    while (position <= input.length) {
      if (!firstIteration && firstLiteralChar !== "") {
        if (sticky || anchoredStart) {
          if (
            position >= input.length ||
            input.charCodeAt(position) !== firstLiteralCode
          )
            return { kind: "no-match" };
        } else {
          const found = input.indexOf(firstLiteralChar, position);
          if (found < 0) return { kind: "no-match" };
          position = found;
        }
      }
      firstIteration = false;
      for (let i = 0; i < captureSlots; i++) captureScratch[i] = NONE;
      const result = run(
        program,
        input,
        program.entry,
        position,
        captureScratch,
        captureSlots,
        1,
        budget,
        ownsScratch,
      );
      if (result.kind === "limit")
        return {
          kind: "limit",
          message: "regular expression work budget exhausted",
        };
      if (result.kind === "match") {
        result.captures[0] = position;
        result.captures[1] = result.position;
        const captures: (CaptureRange | undefined)[] = [];
        for (let i = 0; i <= program.captures; i++) {
          const from = result.captures[i * 2],
            to = result.captures[i * 2 + 1];
          captures.push(
            from === undefined ||
              to === undefined ||
              from === NONE ||
              to === NONE
              ? undefined
              : { start: from, end: to },
          );
        }
        return {
          kind: "match",
          match: { start: position, end: result.position, captures },
        };
      }
      if (sticky || anchoredStart || position === input.length) break;
      if (unicode) {
        const cp = input.codePointAt(position);
        if (cp === undefined) break;
        position += cp > 65535 ? 2 : 1;
      } else {
        position++;
      }
    }
    return { kind: "no-match" };
  } finally {
    if (ownsScratch) scratchInUse = false;
  }
}
