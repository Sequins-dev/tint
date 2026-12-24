import { equalCharacter } from "./case-fold.ts";
import type {
  Instruction,
  RegExpProgram,
  FastRegExpCode,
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
export const REGEXP_CAPTURE_NONE = 0xffffffff;
const NONE = REGEXP_CAPTURE_NONE;
export interface RegExpExecScratch {
  captures: Uint32Array;
  readonly repeatOut: Uint32Array;
  frameData: Uint32Array;
  counts: Uint32Array | undefined;
  starts: Uint32Array | undefined;
  readonly budget: WorkBudget;
  resultKind: "match" | "no-match" | "limit" | "invalid";
  resultPosition: number;
  matchStart: number;
  matchEnd: number;
  resultCaptures: Uint32Array;
}
export function createRegExpExecScratch(): RegExpExecScratch {
  const captures = new Uint32Array(16);
  return {
    captures,
    repeatOut: new Uint32Array(2),
    frameData: new Uint32Array(0),
    counts: undefined,
    starts: undefined,
    budget: { remaining: 0 },
    resultKind: "no-match",
    resultPosition: 0,
    matchStart: 0,
    matchEnd: 0,
    resultCaptures: captures,
  };
}
function ensureScratchCapacity(
  scratch: RegExpExecScratch,
  captureSlots: number,
  repeats: number,
): void {
  if (scratch.captures.length < captureSlots) {
    scratch.captures = new Uint32Array(captureSlots);
  }
  if (repeats > 0) {
    const counts = scratch.counts;
    if (counts === undefined || counts.length < repeats) {
      scratch.counts = new Uint32Array(repeats);
      scratch.starts = new Uint32Array(repeats);
    }
  }
}
function createSubScratch(
  repeats: number,
  captures: Uint32Array,
): RegExpExecScratch {
  return {
    captures,
    repeatOut: new Uint32Array(2),
    frameData: new Uint32Array(0),
    counts: repeats > 0 ? new Uint32Array(repeats) : undefined,
    starts: repeats > 0 ? new Uint32Array(repeats) : undefined,
    budget: { remaining: 0 },
    resultKind: "no-match",
    resultPosition: 0,
    matchStart: 0,
    matchEnd: 0,
    resultCaptures: captures,
  };
}
function pushFrame(
  scratch: RegExpExecScratch,
  frameTop: number,
  frameStride: number,
  next: number,
  end: number,
  repeatMinimum: number,
  captures: Uint32Array,
  capLen: number,
  repeats: number,
): number {
  let frameData = scratch.frameData;
  const needed = frameTop + frameStride;
  if (needed > frameData.length) {
    const nextCap = Math.max(frameData.length * 2, frameStride * 8, needed);
    const nextData = new Uint32Array(nextCap);
    if (frameTop > 0) nextData.set(frameData);
    frameData = nextData;
    scratch.frameData = nextData;
  }
  let offset = frameTop;
  frameData[offset++] = next;
  frameData[offset++] = end;
  frameData[offset++] = repeatMinimum;
  for (let i = 0; i < capLen; i++) frameData[offset++] = captures[i] ?? NONE;
  const counts = scratch.counts;
  const starts = scratch.starts;
  if (counts !== undefined && starts !== undefined) {
    for (let i = 0; i < repeats; i++) frameData[offset++] = counts[i] ?? 0;
    for (let i = 0; i < repeats; i++) frameData[offset++] = starts[i] ?? NONE;
  }
  return offset;
}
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
/** Tight single-character repetition loop kept outside `run()` so the main VM
 * dispatch CFG stays compact. Writes `[position, minimum]` into `out` and
 * returns the matched count (or -1 if the work budget was exhausted). */
function matchRepeatUnit(
  body: Instruction,
  input: string,
  position: number,
  minCount: number,
  maxCount: number,
  direction: number,
  unicode: boolean,
  unicodeSets: boolean,
  budget: WorkBudget,
  out: Uint32Array,
): number {
  const inputLength = input.length;
  const startPos = position;
  let count = 0;
  let minimum = position;
  if (!unicode && direction > 0 && body.kind === "class") {
    const ascii = body.ascii;
    const entries = body.entries;
    const inverted = body.inverted;
    const ignoreCase = body.ignoreCase;
    const remaining = budget.remaining;
    const avail = inputLength - startPos;
    const maxMatch = maxCount < avail ? maxCount : avail;
    const lim = remaining < maxMatch ? remaining : maxMatch;
    const endPos = startPos + lim;
    while (position < endPos) {
      const code = input.charCodeAt(position);
      if (code < 128) {
        if (ascii[code] === 0) break;
      } else if (
        !matchClassNonAscii(entries, inverted, ignoreCase, code, false, false)
      ) {
        break;
      }
      position++;
    }
    count = position - startPos;
    if (position < endPos) {
      budget.remaining = remaining - count - 1;
    } else if (count < maxCount) {
      const after = remaining - count - 1;
      budget.remaining = after;
      if (after < 0) {
        out[0] = position;
        return -1;
      }
    } else {
      budget.remaining = remaining - count;
    }
    minimum = count >= minCount ? startPos + minCount : startPos;
  } else if (!unicode && direction > 0 && body.kind === "character") {
    const target = body.value;
    const ignoreCase = body.ignoreCase;
    const remaining = budget.remaining;
    const avail = inputLength - startPos;
    const maxMatch = maxCount < avail ? maxCount : avail;
    const lim = remaining < maxMatch ? remaining : maxMatch;
    const endPos = startPos + lim;
    if (!ignoreCase) {
      while (position < endPos && input.charCodeAt(position) === target)
        position++;
    } else {
      while (
        position < endPos &&
        equalCharacter(input.charCodeAt(position), target, true, false)
      )
        position++;
    }
    count = position - startPos;
    if (position < endPos) {
      budget.remaining = remaining - count - 1;
    } else if (count < maxCount) {
      const after = remaining - count - 1;
      budget.remaining = after;
      if (after < 0) {
        out[0] = position;
        return -1;
      }
    } else {
      budget.remaining = remaining - count;
    }
    minimum = count >= minCount ? startPos + minCount : startPos;
  } else if (!unicode && direction > 0 && body.kind === "dot") {
    const dotAll = body.dotAll;
    const remaining = budget.remaining;
    const avail = inputLength - startPos;
    const maxMatch = maxCount < avail ? maxCount : avail;
    const lim = remaining < maxMatch ? remaining : maxMatch;
    const endPos = startPos + lim;
    if (dotAll) {
      position = endPos;
    } else {
      while (position < endPos && !lineTerminator(input.charCodeAt(position)))
        position++;
    }
    count = position - startPos;
    if (position < endPos) {
      budget.remaining = remaining - count - 1;
    } else if (count < maxCount) {
      const after = remaining - count - 1;
      budget.remaining = after;
      if (after < 0) {
        out[0] = position;
        return -1;
      }
    } else {
      budget.remaining = remaining - count;
    }
    minimum = count >= minCount ? startPos + minCount : startPos;
  } else {
    while (count < maxCount) {
      if (--budget.remaining < 0) {
        out[0] = position;
        return -1;
      }
      const end = consumeUnit(
        body,
        input,
        position,
        direction,
        unicode,
        unicodeSets,
        budget,
      );
      if (budget.remaining < 0) {
        out[0] = position;
        return -1;
      }
      if (end < 0) break;
      position = end;
      count++;
      if (count === minCount) minimum = position;
    }
  }
  out[0] = position;
  out[1] = minimum;
  return count;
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
  scratch: RegExpExecScratch,
): void {
  const instructions = program.instructions;
  const inputLength = input.length;
  const repeats = program.repeats;
  const unicode = program.flags.unicode || program.flags.unicodeSets;
  const unicodeSets = program.flags.unicodeSets;
  const fastForward = !unicode && direction > 0;
  let pc = entry;
  let position = initialPosition;
  let captures = initialCaptures;
  const counts = scratch.counts;
  const starts = scratch.starts;
  if (counts !== undefined && starts !== undefined) {
    for (let i = 0; i < repeats; i++) {
      counts[i] = 0;
      starts[i] = NONE;
    }
  }
  const repeatOut = scratch.repeatOut;
  const frameStride = 3 + capLen + repeats * 2;
  let frameTop = 0;
  while (true) {
    if (--budget.remaining < 0) {
      scratch.resultKind = "limit";
      scratch.resultPosition = position;
      scratch.resultCaptures = captures;
      return;
    }
    const instruction = instructions[pc];
    if (instruction === undefined) throw "REGEXP_INSTRUCTION_INVARIANT";
    let failed = false;
    switch (instruction.kind) {
      case "accept":
        scratch.resultKind = "match";
        scratch.resultPosition = position;
        scratch.resultCaptures = captures;
        return;
      case "split": {
        const fc = instruction.firstChar;
        if (fastForward && fc !== undefined) {
          if (position >= inputLength || input.charCodeAt(position) !== fc) {
            pc = instruction.second;
            break;
          }
          if (instruction.disjoint === true) {
            pc = instruction.first;
            break;
          }
        }
        frameTop = pushFrame(
          scratch,
          frameTop,
          frameStride,
          instruction.second,
          position,
          NONE,
          captures,
          capLen,
          repeats,
        );
        pc = instruction.first;
        break;
      }
      case "save":
        captures[instruction.slot] = position;
        pc = instruction.next;
        break;
      case "literal": {
        const text = instruction.text;
        const textLen = text.length;
        if (position + textLen > inputLength) {
          failed = true;
          break;
        }
        let matched = true;
        for (let i = 0; i < textLen; i++) {
          if (input.charCodeAt(position + i) !== text.charCodeAt(i)) {
            budget.remaining -= i;
            matched = false;
            break;
          }
        }
        if (matched) {
          budget.remaining -= textLen - 1;
          if (budget.remaining < 0) {
            scratch.resultKind = "limit";
            scratch.resultPosition = position;
            scratch.resultCaptures = captures;
            return;
          }
          position += textLen;
          pc = instruction.next;
        } else {
          failed = true;
        }
        break;
      }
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
            } else {
              failed = true;
            }
          }
        } else {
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
        }
        break;
      }
      case "dot": {
        if (fastForward) {
          if (
            position >= inputLength ||
            (!instruction.dotAll && lineTerminator(input.charCodeAt(position)))
          ) {
            failed = true;
          } else {
            position++;
            pc = instruction.next;
          }
        } else {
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
            } else {
              failed = true;
            }
          }
        } else {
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
          frameTop = pushFrame(
            scratch,
            frameTop,
            frameStride,
            instruction.next,
            end,
            NONE,
            captures,
            capLen,
            repeats,
          );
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
        const count = matchRepeatUnit(
          body,
          input,
          position,
          instruction.min,
          instruction.max,
          direction,
          unicode,
          unicodeSets,
          budget,
          repeatOut,
        );
        position = repeatOut[0] ?? position;
        if (count < 0) {
          scratch.resultKind = "limit";
          scratch.resultPosition = position;
          scratch.resultCaptures = captures;
          return;
        }
        if (count < instruction.min) failed = true;
        else {
          if (
            count > instruction.min &&
            !(fastForward && instruction.possessive === true)
          ) {
            const prevEnd = fastForward
              ? position - 1
              : stepBack(input, position, direction, unicode);
            if (prevEnd < 0) throw "REGEXP_REPEAT_INVARIANT";
            frameTop = pushFrame(
              scratch,
              frameTop,
              frameStride,
              instruction.next,
              prevEnd,
              repeatOut[1] ?? position,
              captures,
              capLen,
              repeats,
            );
          }
          pc = instruction.next;
        }
        break;
      }
      case "repeat-enter":
        if (counts === undefined || starts === undefined)
          throw "REGEXP_REPEAT_INVARIANT";
        counts[instruction.slot] = 0;
        starts[instruction.slot] = NONE;
        pc = instruction.next;
        break;
      case "repeat-body":
        if (starts === undefined) throw "REGEXP_REPEAT_INVARIANT";
        starts[instruction.slot] = position;
        for (const capture of instruction.captures) {
          if (capture === undefined) throw "REGEXP_CAPTURE_INVARIANT";
          captures[capture * 2] = NONE;
          captures[capture * 2 + 1] = NONE;
        }
        pc = instruction.next;
        break;
      case "repeat": {
        const count =
          counts === undefined ? undefined : counts[instruction.slot];
        if (count === undefined) throw "REGEXP_REPEAT_INVARIANT";
        if (count < instruction.min) pc = instruction.body;
        else if (count >= instruction.max) pc = instruction.exit;
        else {
          const fc = instruction.firstChar;
          if (fastForward && instruction.greedy && fc !== undefined) {
            if (position >= inputLength || input.charCodeAt(position) !== fc) {
              pc = instruction.exit;
              break;
            }
            if (instruction.disjoint === true) {
              pc = instruction.body;
              break;
            }
          }
          frameTop = pushFrame(
            scratch,
            frameTop,
            frameStride,
            instruction.greedy ? instruction.exit : instruction.body,
            position,
            NONE,
            captures,
            capLen,
            repeats,
          );
          pc = instruction.greedy ? instruction.body : instruction.exit;
        }
        break;
      }
      case "repeat-end": {
        if (counts === undefined || starts === undefined)
          throw "REGEXP_REPEAT_INVARIANT";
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
        const subScratch = createSubScratch(repeats, savedCaptures);
        run(
          program,
          input,
          instruction.entry,
          position,
          savedCaptures,
          capLen,
          instruction.behind ? -1 : 1,
          budget,
          subScratch,
        );
        if (subScratch.resultKind === "limit") {
          scratch.resultKind = "limit";
          scratch.resultPosition = subScratch.resultPosition;
          scratch.resultCaptures = subScratch.resultCaptures;
          return;
        }
        if ((subScratch.resultKind === "match") === instruction.negative)
          failed = true;
        else {
          if (!instruction.negative) captures = subScratch.resultCaptures;
          pc = instruction.next;
        }
        break;
      }
    }
    if (failed) {
      if (budget.remaining < 0) {
        scratch.resultKind = "limit";
        scratch.resultPosition = position;
        scratch.resultCaptures = captures;
        return;
      }
      if (frameTop === 0) {
        scratch.resultKind = "no-match";
        scratch.resultPosition = position;
        scratch.resultCaptures = captures;
        return;
      }
      const frameData = scratch.frameData;
      const base = frameTop - frameStride;
      pc = frameData[base] ?? 0;
      position = frameData[base + 1] ?? 0;
      const repeatMinimum = frameData[base + 2] ?? NONE;
      let offset = base + 3;
      for (let i = 0; i < capLen; i++)
        captures[i] = frameData[offset++] ?? NONE;
      if (counts !== undefined && starts !== undefined) {
        for (let i = 0; i < repeats; i++) counts[i] = frameData[offset++] ?? 0;
        for (let i = 0; i < repeats; i++)
          starts[i] = frameData[offset++] ?? NONE;
      }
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
function runFast(
  fast: FastRegExpCode,
  input: string,
  initialPosition: number,
  captures: Uint32Array,
  capLen: number,
  repeats: number,
  budget: WorkBudget,
  scratch: RegExpExecScratch,
): void {
  const code = fast.code;
  const asciiData = fast.asciiData;
  const classInstructions = fast.classInstructions;
  const literals = fast.literals;
  const clearCaptures = fast.clearCaptures;
  const repeatFirstChar = fast.repeatFirstChar;
  const repeatFlags = fast.repeatFlags;
  const inputLength = input.length;
  const counts = scratch.counts;
  const starts = scratch.starts;
  if (counts !== undefined && starts !== undefined) {
    for (let i = 0; i < repeats; i++) {
      counts[i] = 0;
      starts[i] = NONE;
    }
  }
  const frameStride = 3 + capLen + repeats * 2;
  let frameTop = 0;
  let ip = fast.entryIp;
  let position = initialPosition;
  let remaining = budget.remaining;

  while (true) {
    if (--remaining < 0) {
      budget.remaining = remaining;
      scratch.resultKind = "limit";
      scratch.resultPosition = position;
      scratch.resultCaptures = captures;
      return;
    }
    const op = code[ip] ?? 0;
    let failed = false;
    switch (op) {
      case 0: // accept
        budget.remaining = remaining;
        scratch.resultKind = "match";
        scratch.resultPosition = position;
        scratch.resultCaptures = captures;
        return;
      case 1: // save
        captures[code[ip + 1] ?? 0] = position;
        ip = code[ip + 2] ?? 0;
        break;
      case 2: // character
        if (
          position < inputLength &&
          input.charCodeAt(position) === code[ip + 1]
        ) {
          position++;
          ip = code[ip + 2] ?? 0;
        } else {
          failed = true;
        }
        break;
      case 3: {
        // literal
        const text = literals[code[ip + 1] ?? 0] ?? "";
        const textLen = text.length;
        if (position + textLen > inputLength) {
          failed = true;
          break;
        }
        let matched = true;
        for (let i = 0; i < textLen; i++) {
          if (input.charCodeAt(position + i) !== text.charCodeAt(i)) {
            remaining -= i;
            matched = false;
            break;
          }
        }
        if (matched) {
          remaining -= textLen - 1;
          if (remaining < 0) {
            budget.remaining = remaining;
            scratch.resultKind = "limit";
            scratch.resultPosition = position;
            scratch.resultCaptures = captures;
            return;
          }
          position += textLen;
          ip = code[ip + 2] ?? 0;
        } else {
          failed = true;
        }
        break;
      }
      case 4: {
        // dot
        if (
          position >= inputLength ||
          (code[ip + 1] === 0 && lineTerminator(input.charCodeAt(position)))
        ) {
          failed = true;
        } else {
          position++;
          ip = code[ip + 2] ?? 0;
        }
        break;
      }
      case 5: {
        // class
        if (position >= inputLength) {
          failed = true;
        } else {
          const ch = input.charCodeAt(position);
          const classIdx = code[ip + 1] ?? 0;
          let matched = false;
          if (ch < 128) {
            matched = asciiData[(classIdx << 7) + ch] !== 0;
          } else {
            const nonAscii = code[ip + 3] ?? 0;
            if (nonAscii === 1) {
              matched = true;
            } else if (nonAscii === 2) {
              const ins = classInstructions[classIdx];
              if (ins !== undefined && ins.kind === "class") {
                matched = matchClassNonAscii(
                  ins.entries,
                  ins.inverted,
                  false,
                  ch,
                  false,
                  false,
                );
              }
            }
          }
          if (matched) {
            position++;
            ip = code[ip + 2] ?? 0;
          } else {
            failed = true;
          }
        }
        break;
      }
      case 6: {
        // assert
        const kind = code[ip + 1] ?? 0;
        const multiline = code[ip + 2] !== 0;
        let matched = false;
        if (kind === 0) {
          matched =
            position === 0 ||
            (multiline && lineTerminator(input.charCodeAt(position - 1)));
        } else if (kind === 1) {
          matched =
            position === inputLength ||
            (multiline && lineTerminator(input.charCodeAt(position)));
        } else {
          const boundary =
            wordCharacter(input.charCodeAt(position - 1), false, false) !==
            wordCharacter(input.charCodeAt(position), false, false);
          matched = kind === 2 ? boundary : !boundary;
        }
        if (matched) ip = code[ip + 3] ?? 0;
        else failed = true;
        break;
      }
      case 7: {
        // split
        const firstIp = code[ip + 1] ?? 0;
        const secondIp = code[ip + 2] ?? 0;
        const fc = code[ip + 3] ?? NONE;
        if (fc !== NONE) {
          if (position >= inputLength || input.charCodeAt(position) !== fc) {
            ip = secondIp;
            break;
          }
          if (code[ip + 4] === 1) {
            ip = firstIp;
            break;
          }
        }
        frameTop = pushFrame(
          scratch,
          frameTop,
          frameStride,
          secondIp,
          position,
          NONE,
          captures,
          capLen,
          repeats,
        );
        ip = firstIp;
        break;
      }
      case 8: {
        // repeat-unit class
        const classIdx = code[ip + 1] ?? 0;
        const minCount = code[ip + 2] ?? 0;
        const maxCount = code[ip + 3] ?? 0;
        const nextIp = code[ip + 4] ?? 0;
        const flagsBits = code[ip + 5] ?? 0;
        const possessive = (flagsBits & 1) !== 0;
        const nonAscii = flagsBits >>> 1;
        const asciiOff = classIdx << 7;
        const startPos = position;
        const avail = inputLength - startPos;
        const maxMatch = maxCount < avail ? maxCount : avail;
        const lim = remaining < maxMatch ? remaining : maxMatch;
        const endPos = startPos + lim;
        if (nonAscii === 0) {
          while (position < endPos) {
            const ch = input.charCodeAt(position);
            if (ch >= 128 || asciiData[asciiOff + ch] === 0) break;
            position++;
          }
        } else if (nonAscii === 1) {
          while (position < endPos) {
            const ch = input.charCodeAt(position);
            if (ch < 128 && asciiData[asciiOff + ch] === 0) break;
            position++;
          }
        } else {
          const ins = classInstructions[classIdx];
          while (position < endPos) {
            const ch = input.charCodeAt(position);
            if (ch < 128) {
              if (asciiData[asciiOff + ch] === 0) break;
            } else if (
              ins === undefined ||
              ins.kind !== "class" ||
              !matchClassNonAscii(
                ins.entries,
                ins.inverted,
                false,
                ch,
                false,
                false,
              )
            ) {
              break;
            }
            position++;
          }
        }
        const matchedCount = position - startPos;
        if (position < endPos) {
          remaining = remaining - matchedCount - 1;
        } else if (matchedCount < maxCount) {
          remaining = remaining - matchedCount - 1;
          if (remaining < 0) {
            budget.remaining = remaining;
            scratch.resultKind = "limit";
            scratch.resultPosition = position;
            scratch.resultCaptures = captures;
            return;
          }
        } else {
          remaining = remaining - matchedCount;
        }
        if (matchedCount < minCount) {
          failed = true;
        } else {
          if (matchedCount > minCount && !possessive) {
            frameTop = pushFrame(
              scratch,
              frameTop,
              frameStride,
              nextIp,
              position - 1,
              startPos + minCount,
              captures,
              capLen,
              repeats,
            );
          }
          ip = nextIp;
        }
        break;
      }
      case 9: {
        // repeat-unit char
        const target = code[ip + 1] ?? 0;
        const minCount = code[ip + 2] ?? 0;
        const maxCount = code[ip + 3] ?? 0;
        const nextIp = code[ip + 4] ?? 0;
        const possessive = code[ip + 5] !== 0;
        const startPos = position;
        const avail = inputLength - startPos;
        const maxMatch = maxCount < avail ? maxCount : avail;
        const lim = remaining < maxMatch ? remaining : maxMatch;
        const endPos = startPos + lim;
        while (position < endPos && input.charCodeAt(position) === target)
          position++;
        const matchedCount = position - startPos;
        if (position < endPos) {
          remaining = remaining - matchedCount - 1;
        } else if (matchedCount < maxCount) {
          remaining = remaining - matchedCount - 1;
          if (remaining < 0) {
            budget.remaining = remaining;
            scratch.resultKind = "limit";
            scratch.resultPosition = position;
            scratch.resultCaptures = captures;
            return;
          }
        } else {
          remaining = remaining - matchedCount;
        }
        if (matchedCount < minCount) {
          failed = true;
        } else {
          if (matchedCount > minCount && !possessive) {
            frameTop = pushFrame(
              scratch,
              frameTop,
              frameStride,
              nextIp,
              position - 1,
              startPos + minCount,
              captures,
              capLen,
              repeats,
            );
          }
          ip = nextIp;
        }
        break;
      }
      case 10: {
        // repeat-unit dot
        const dotAll = code[ip + 1] !== 0;
        const minCount = code[ip + 2] ?? 0;
        const maxCount = code[ip + 3] ?? 0;
        const nextIp = code[ip + 4] ?? 0;
        const possessive = code[ip + 5] !== 0;
        const startPos = position;
        const avail = inputLength - startPos;
        const maxMatch = maxCount < avail ? maxCount : avail;
        const lim = remaining < maxMatch ? remaining : maxMatch;
        const endPos = startPos + lim;
        if (dotAll) {
          position = endPos;
        } else {
          while (
            position < endPos &&
            !lineTerminator(input.charCodeAt(position))
          )
            position++;
        }
        const matchedCount = position - startPos;
        if (position < endPos) {
          remaining = remaining - matchedCount - 1;
        } else if (matchedCount < maxCount) {
          remaining = remaining - matchedCount - 1;
          if (remaining < 0) {
            budget.remaining = remaining;
            scratch.resultKind = "limit";
            scratch.resultPosition = position;
            scratch.resultCaptures = captures;
            return;
          }
        } else {
          remaining = remaining - matchedCount;
        }
        if (matchedCount < minCount) {
          failed = true;
        } else {
          if (matchedCount > minCount && !possessive) {
            frameTop = pushFrame(
              scratch,
              frameTop,
              frameStride,
              nextIp,
              position - 1,
              startPos + minCount,
              captures,
              capLen,
              repeats,
            );
          }
          ip = nextIp;
        }
        break;
      }
      case 11: {
        // repeat-enter
        if (counts === undefined || starts === undefined)
          throw "REGEXP_REPEAT_INVARIANT";
        const slot = code[ip + 1] ?? 0;
        counts[slot] = 0;
        starts[slot] = NONE;
        ip = code[ip + 2] ?? 0;
        break;
      }
      case 12: {
        // repeat-body
        if (starts === undefined) throw "REGEXP_REPEAT_INVARIANT";
        starts[code[ip + 1] ?? 0] = position;
        const clearStart = code[ip + 2] ?? 0;
        const clearEnd = clearStart + (code[ip + 3] ?? 0);
        for (let i = clearStart; i < clearEnd; i++) {
          const cap = clearCaptures[i] ?? 0;
          captures[cap * 2] = NONE;
          captures[cap * 2 + 1] = NONE;
        }
        ip = code[ip + 4] ?? 0;
        break;
      }
      case 13: {
        // repeat
        if (counts === undefined) throw "REGEXP_REPEAT_INVARIANT";
        const slot = code[ip + 1] ?? 0;
        const minCount = code[ip + 2] ?? 0;
        const maxCount = code[ip + 3] ?? 0;
        const bodyIp = code[ip + 4] ?? 0;
        const exitIp = code[ip + 5] ?? 0;
        const count = counts[slot] ?? 0;
        if (count < minCount) ip = bodyIp;
        else if (count >= maxCount) ip = exitIp;
        else {
          const insIdx = Math.floor(ip / 6);
          const rFlags = repeatFlags[insIdx] ?? 0;
          const greedy = (rFlags & 1) !== 0;
          const fc = repeatFirstChar[insIdx] ?? NONE;
          if (greedy && fc !== NONE) {
            if (position >= inputLength || input.charCodeAt(position) !== fc) {
              ip = exitIp;
              break;
            }
            if ((rFlags & 2) !== 0) {
              ip = bodyIp;
              break;
            }
          }
          frameTop = pushFrame(
            scratch,
            frameTop,
            frameStride,
            greedy ? exitIp : bodyIp,
            position,
            NONE,
            captures,
            capLen,
            repeats,
          );
          ip = greedy ? bodyIp : exitIp;
        }
        break;
      }
      case 14: {
        // repeat-end
        if (counts === undefined || starts === undefined)
          throw "REGEXP_REPEAT_INVARIANT";
        const slot = code[ip + 1] ?? 0;
        const minCount = code[ip + 2] ?? 0;
        const count = counts[slot] ?? 0;
        if (position === starts[slot] && count >= minCount) failed = true;
        else {
          counts[slot] = count + 1;
          ip = code[ip + 3] ?? 0;
        }
        break;
      }
    }
    if (failed) {
      if (remaining < 0) {
        budget.remaining = remaining;
        scratch.resultKind = "limit";
        scratch.resultPosition = position;
        scratch.resultCaptures = captures;
        return;
      }
      if (frameTop === 0) {
        budget.remaining = remaining;
        scratch.resultKind = "no-match";
        scratch.resultPosition = position;
        scratch.resultCaptures = captures;
        return;
      }
      const frameData = scratch.frameData;
      const base = frameTop - frameStride;
      ip = frameData[base] ?? 0;
      position = frameData[base + 1] ?? 0;
      const repeatMinimum = frameData[base + 2] ?? NONE;
      let offset = base + 3;
      for (let i = 0; i < capLen; i++)
        captures[i] = frameData[offset++] ?? NONE;
      if (counts !== undefined && starts !== undefined) {
        for (let i = 0; i < repeats; i++) counts[i] = frameData[offset++] ?? 0;
        for (let i = 0; i < repeats; i++)
          starts[i] = frameData[offset++] ?? NONE;
      }
      if (repeatMinimum !== NONE && position !== repeatMinimum) {
        frameData[base + 1] = position - 1;
      } else {
        frameTop = base;
      }
    }
  }
}
/** Zero-allocation execution into a caller-owned `RegExpExecScratch`.
 * On `"match"`, `scratch.matchStart`, `scratch.matchEnd`, and
 * `scratch.resultCaptures[0 .. (program.captures + 1) * 2 - 1]` hold the match
 * and capture UTF-16 ranges (`REGEXP_CAPTURE_NONE` for unmatched captures). */
export function executeRegExpInto(
  program: RegExpProgram,
  input: string,
  start: number,
  sticky: boolean,
  maxSteps: number | undefined,
  scratch: RegExpExecScratch,
): "match" | "no-match" | "limit" | "invalid" {
  const explicitBudget = maxSteps !== undefined;
  const stepLimit = maxSteps ?? Math.max(1000000, (input.length + 1) * 16);
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(stepLimit) ||
    stepLimit < 1
  ) {
    scratch.resultKind = "invalid";
    return "invalid";
  }
  const budget = scratch.budget;
  budget.remaining = stepLimit;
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
  // in O(1)/O(indexOf) without running the VM.
  // Explicit caller budgets bypass pre-scans so exact step limits stay observable.
  const anchoredStart = !explicitBudget && program.anchoredStart;
  const firstLiteralPrefix = explicitBudget ? "" : program.firstLiteralPrefix;
  const firstAsciiClass = explicitBudget ? undefined : program.firstAsciiClass;
  const requiredChar = explicitBudget ? "" : program.requiredChar;
  const minMatchLength = explicitBudget ? 0 : program.minMatchLength;
  const maxStart = input.length - minMatchLength;
  if (anchoredStart && position > 0) {
    scratch.resultKind = "no-match";
    return "no-match";
  }
  if (position > maxStart) {
    scratch.resultKind = "no-match";
    return "no-match";
  }
  if (requiredChar !== "" && input.indexOf(requiredChar, position) < 0) {
    scratch.resultKind = "no-match";
    return "no-match";
  }
  if (firstLiteralPrefix !== "") {
    if (sticky || anchoredStart) {
      if (!input.startsWith(firstLiteralPrefix, position)) {
        scratch.resultKind = "no-match";
        return "no-match";
      }
    } else {
      const found = input.indexOf(firstLiteralPrefix, position);
      if (found < 0 || found > maxStart) {
        scratch.resultKind = "no-match";
        return "no-match";
      }
      position = found;
    }
  } else if (firstAsciiClass !== undefined && !sticky && !anchoredStart) {
    while (position <= maxStart && position < input.length) {
      const code = input.charCodeAt(position);
      if (code >= 128 || firstAsciiClass[code] !== 0) break;
      position++;
    }
    if (position > maxStart) {
      scratch.resultKind = "no-match";
      return "no-match";
    }
  }
  const captureSlots = (program.captures + 1) * 2;
  ensureScratchCapacity(scratch, captureSlots, program.repeats);
  const captureScratch = scratch.captures;
  const fast = program.fast;
  let firstIteration = true;
  while (position <= maxStart) {
    if (!firstIteration) {
      if (firstLiteralPrefix !== "") {
        if (sticky || anchoredStart) {
          if (!input.startsWith(firstLiteralPrefix, position)) {
            scratch.resultKind = "no-match";
            return "no-match";
          }
        } else {
          const found = input.indexOf(firstLiteralPrefix, position);
          if (found < 0 || found > maxStart) {
            scratch.resultKind = "no-match";
            return "no-match";
          }
          position = found;
        }
      } else if (firstAsciiClass !== undefined && !sticky && !anchoredStart) {
        while (position <= maxStart && position < input.length) {
          const code = input.charCodeAt(position);
          if (code >= 128 || firstAsciiClass[code] !== 0) break;
          position++;
        }
        if (position > maxStart) {
          scratch.resultKind = "no-match";
          return "no-match";
        }
      }
    }
    firstIteration = false;
    for (let i = 0; i < captureSlots; i++) captureScratch[i] = NONE;
    if (fast !== undefined) {
      runFast(
        fast,
        input,
        position,
        captureScratch,
        captureSlots,
        program.repeats,
        budget,
        scratch,
      );
    } else {
      run(
        program,
        input,
        program.entry,
        position,
        captureScratch,
        captureSlots,
        1,
        budget,
        scratch,
      );
    }
    if (scratch.resultKind === "limit") return "limit";
    if (scratch.resultKind === "match") {
      const resultCaptures = scratch.resultCaptures;
      resultCaptures[0] = position;
      resultCaptures[1] = scratch.resultPosition;
      scratch.matchStart = position;
      scratch.matchEnd = scratch.resultPosition;
      return "match";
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
  scratch.resultKind = "no-match";
  return "no-match";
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
  const scratch = createRegExpExecScratch();
  const kind = executeRegExpInto(
    program,
    input,
    start,
    sticky,
    maxSteps,
    scratch,
  );
  if (kind === "invalid")
    return {
      kind: "invalid",
      message:
        "matching requires a nonnegative integer start and positive work budget",
    };
  if (kind === "limit")
    return {
      kind: "limit",
      message: "regular expression work budget exhausted",
    };
  if (kind === "no-match") return { kind: "no-match" };
  const resultCaptures = scratch.resultCaptures;
  const captures: (CaptureRange | undefined)[] = [];
  for (let i = 0; i <= program.captures; i++) {
    const from = resultCaptures[i * 2],
      to = resultCaptures[i * 2 + 1];
    captures.push(
      from === undefined || to === undefined || from === NONE || to === NONE
        ? undefined
        : { start: from, end: to },
    );
  }
  return {
    kind: "match",
    match: { start: scratch.matchStart, end: scratch.matchEnd, captures },
  };
}
