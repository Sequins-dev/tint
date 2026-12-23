import { stringPropertyNames } from "./string-property-data.ts";
import { unicodePropertyRanges } from "../../unicode/properties/index.ts";
import { entryMatches } from "./characters.ts";
import {
  parseRegExp,
  type PatternNode,
  type ClassEntry,
  type ClassSetExpression,
  type RegExpResult,
} from "../syntax/index.ts";
import type {
  CompiledClassEntry,
  CompiledClassSet,
  FastRegExpCode,
  Instruction,
  RegExpProgram,
} from "./model.ts";
interface Options {
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  readonly dotAll: boolean;
}
function captureNumbers(node: PatternNode, result: number[]): void {
  if (node.kind === "group") {
    if (node.capture > 0) result.push(node.capture);
    captureNumbers(node.body, result);
  } else if (
    node.kind === "repeat" ||
    node.kind === "lookaround" ||
    node.kind === "modifiers"
  )
    captureNumbers(node.body, result);
  else if (node.kind === "sequence")
    for (const term of node.terms) {
      if (term === undefined) throw "REGEXP_TERM_INVARIANT";
      captureNumbers(term, result);
    }
  else if (node.kind === "alternation")
    for (const term of node.alternatives) {
      if (term === undefined) throw "REGEXP_TERM_INVARIANT";
      captureNumbers(term, result);
    }
}
function singleCharacterSet(set: ClassSetExpression): boolean {
  if (set.kind === "entry") {
    const entry = set.entry;
    if (entry.kind === "property") return !entry.strings;
    return true;
  }
  if (set.kind === "strings") return false;
  if (set.kind === "complement") return singleCharacterSet(set.body);
  for (const operand of set.operands) {
    if (operand === undefined) throw "REGEXP_SET_INVARIANT";
    if (!singleCharacterSet(operand)) return false;
  }
  return true;
}
function singleCharacter(node: PatternNode): boolean {
  if (node.kind === "character" || node.kind === "dot") return true;
  if (node.kind === "class") {
    for (const entry of node.entries) {
      if (entry === undefined) throw "REGEXP_CLASS_INVARIANT";
      if (entry.kind === "property" && entry.strings) return false;
    }
    return true;
  }
  if (node.kind === "unicode-set") return singleCharacterSet(node.body);
  if (node.kind === "modifiers") return singleCharacter(node.body);
  if (node.kind === "group")
    return node.capture === 0 && singleCharacter(node.body);
  if (node.kind === "sequence" && node.terms.length === 1) {
    const term = node.terms[0];
    return term !== undefined && singleCharacter(term);
  }
  return false;
}
function buildAsciiClassBitmap(
  entries: readonly CompiledClassEntry[],
  ignoreCase: boolean,
  unicode: boolean,
  unicodeSets: boolean,
  inverted: boolean,
): Uint8Array {
  const bitmap = new Uint8Array(128);
  for (let code = 0; code < 128; code++) {
    let matches = false;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry === undefined) throw "REGEXP_CLASS_INVARIANT";
      if (entryMatches(entry, code, ignoreCase, unicode, unicodeSets)) {
        matches = true;
        break;
      }
    }
    bitmap[code] = (inverted ? !matches : matches) ? 1 : 0;
  }
  return bitmap;
}
export function compileRegExp(
  pattern: string,
  flags: string,
): RegExpResult<RegExpProgram> {
  const parsed = parseRegExp(pattern, flags);
  if (!parsed.ok) return parsed;
  const syntax = parsed.value,
    instructions: Instruction[] = [],
    unicode = syntax.flags.unicode || syntax.flags.unicodeSets,
    unicodeSets = syntax.flags.unicodeSets;
  let repeats = 0,
    unsupported = "";
  const abort = {};
  function reject(message: string): never {
    unsupported = message;
    throw abort;
  }
  function push(instruction: Instruction): number {
    const index = instructions.length;
    instructions.push(instruction);
    return index;
  }
  function compileEntry(entry: ClassEntry): CompiledClassEntry {
    if (entry.kind !== "property") return entry;
    if (entry.strings)
      reject("Unicode property membership tables are not implemented");
    const ranges = unicodePropertyRanges(entry.property, entry.value);
    if (ranges === undefined)
      reject("Unicode property membership tables are not implemented");
    return { kind: "property", ranges, inverted: entry.inverted };
  }
  function prepareEntry(entry: ClassEntry): CompiledClassSet {
    if (entry.kind !== "property" || !entry.strings) {
      return { kind: "entry", entry: compileEntry(entry) };
    }
    if (!stringPropertyNames.includes(entry.property))
      reject("Unicode string property tables are not implemented");
    return { kind: "string-property", property: entry.property };
  }
  function prepareSet(set: ClassSetExpression): CompiledClassSet {
    if (set.kind === "entry") return prepareEntry(set.entry);
    if (set.kind === "strings") return set;
    if (set.kind === "complement")
      return { kind: "complement", body: prepareSet(set.body) };
    const operands: CompiledClassSet[] = [];
    for (const child of set.operands) {
      if (child === undefined) throw "REGEXP_SET_INVARIANT";
      operands.push(prepareSet(child));
    }
    return { kind: set.kind, operands };
  }
  function emit(
    node: PatternNode,
    next: number,
    options: Options,
    direction: number,
  ): number {
    if (node.kind === "modifiers") {
      const enable = node.enable,
        disable = node.disable;
      return emit(
        node.body,
        next,
        {
          ignoreCase:
            enable.includes("i") ||
            (!disable.includes("i") && options.ignoreCase),
          multiline:
            enable.includes("m") ||
            (!disable.includes("m") && options.multiline),
          dotAll:
            enable.includes("s") || (!disable.includes("s") && options.dotAll),
        },
        direction,
      );
    }
    if (node.kind === "character")
      return push({
        kind: "character",
        ignoreCase: options.ignoreCase,
        value: node.value,
        next,
      });
    if (node.kind === "dot")
      return push({ kind: "dot", dotAll: options.dotAll, next });
    if (node.kind === "class") {
      if (
        node.entries.some((entry) => entry.kind === "property" && entry.strings)
      ) {
        const operands: CompiledClassSet[] = [];
        for (const entry of node.entries) {
          if (entry === undefined) throw "REGEXP_CLASS_INVARIANT";
          operands.push(prepareEntry(entry));
        }
        return push({
          kind: "set",
          ignoreCase: options.ignoreCase,
          body: { kind: "union", operands },
          next,
        });
      }
      const entries: CompiledClassEntry[] = [];
      for (const entry of node.entries) {
        if (entry === undefined) throw "REGEXP_CLASS_INVARIANT";
        entries.push(compileEntry(entry));
      }
      return push({
        kind: "class",
        ignoreCase: options.ignoreCase,
        entries,
        inverted: node.inverted,
        ascii: buildAsciiClassBitmap(
          entries,
          options.ignoreCase,
          unicode,
          unicodeSets,
          node.inverted,
        ),
        next,
      });
    }
    if (node.kind === "unicode-set") {
      return push({
        kind: "set",
        ignoreCase: options.ignoreCase,
        body: prepareSet(node.body),
        next,
      });
    }
    if (node.kind === "assertion")
      return push({
        kind: "assert",
        ignoreCase: options.ignoreCase,
        assertion: node.assertion,
        multiline: options.multiline,
        next,
      });
    if (node.kind === "sequence") {
      let entry = next;
      if (direction > 0 && !options.ignoreCase && !unicode) {
        let i = node.terms.length - 1;
        while (i >= 0) {
          const term = node.terms[i];
          if (term === undefined) throw "REGEXP_SEQUENCE_INVARIANT";
          if (term.kind === "character" && term.value <= 0xffff) {
            let start = i;
            while (start > 0) {
              const prev = node.terms[start - 1];
              if (
                prev === undefined ||
                prev.kind !== "character" ||
                prev.value > 0xffff
              )
                break;
              start--;
            }
            if (start < i) {
              let text = "";
              for (let j = start; j <= i; j++) {
                const ch = node.terms[j];
                if (ch === undefined || ch.kind !== "character")
                  throw "REGEXP_SEQUENCE_INVARIANT";
                text += String.fromCharCode(ch.value);
              }
              entry = push({ kind: "literal", text, next: entry });
              i = start - 1;
              continue;
            }
          }
          entry = emit(term, entry, options, direction);
          i--;
        }
        return entry;
      }
      for (
        let i = direction > 0 ? node.terms.length - 1 : 0;
        direction > 0 ? i >= 0 : i < node.terms.length;
        i -= direction
      ) {
        const term = node.terms[i];
        if (term === undefined) throw "REGEXP_SEQUENCE_INVARIANT";
        entry = emit(term, entry, options, direction);
      }
      return entry;
    }
    if (node.kind === "alternation") {
      let entry = -1;
      for (let i = node.alternatives.length - 1; i >= 0; i--) {
        const branch = node.alternatives[i];
        if (branch === undefined) throw "REGEXP_ALTERNATIVE_INVARIANT";
        const first = emit(branch, next, options, direction);
        entry =
          entry < 0 ? first : push({ kind: "split", first, second: entry });
      }
      return entry < 0 ? next : entry;
    }
    if (node.kind === "group") {
      if (node.capture === 0) return emit(node.body, next, options, direction);
      const firstSlot = node.capture * 2 + (direction > 0 ? 0 : 1),
        lastSlot = node.capture * 2 + (direction > 0 ? 1 : 0);
      const end = push({ kind: "save", slot: lastSlot, next });
      return push({
        kind: "save",
        slot: firstSlot,
        next: emit(node.body, end, options, direction),
      });
    }
    if (node.kind === "repeat") {
      if (node.greedy && singleCharacter(node.body))
        return push({
          kind: "repeat-unit",
          body: emit(node.body, next, options, direction),
          min: node.min,
          max: node.max,
          next,
        });
      const slot = repeats++;
      const choice = push({ kind: "accept" });
      const end = push({ kind: "repeat-end", slot, min: node.min, choice });
      const body = emit(node.body, end, options, direction),
        captures: number[] = [];
      captureNumbers(node.body, captures);
      const begin = push({ kind: "repeat-body", slot, captures, next: body });
      instructions[choice] = {
        kind: "repeat",
        slot,
        min: node.min,
        max: node.max,
        greedy: node.greedy,
        body: begin,
        exit: next,
      };
      return push({ kind: "repeat-enter", slot, next: choice });
    }
    if (node.kind === "lookaround") {
      const accept = push({ kind: "accept" }),
        entry = emit(node.body, accept, options, node.behind ? -1 : 1);
      return push({
        kind: "look",
        entry,
        behind: node.behind,
        negative: node.negative,
        next,
      });
    }
    if (node.kind === "backreference")
      return push({
        kind: "backreference",
        ignoreCase: options.ignoreCase,
        captures: [node.capture],
        next,
      });
    const captures: number[] = [];
    for (const named of syntax.names) {
      if (named === undefined) throw "REGEXP_NAME_INVARIANT";
      if (named.name === node.name) captures.push(named.capture);
    }
    return push({
      kind: "backreference",
      ignoreCase: options.ignoreCase,
      captures,
      next,
    });
  }
  function nodeMinLength(node: PatternNode): number {
    if (
      node.kind === "character" ||
      node.kind === "dot" ||
      node.kind === "class"
    )
      return 1;
    if (node.kind === "group" || node.kind === "modifiers")
      return nodeMinLength(node.body);
    if (node.kind === "repeat") {
      if (node.min === 0) return 0;
      const bodyLen = nodeMinLength(node.body);
      return bodyLen === 0 ? 0 : Math.min(1000000, node.min * bodyLen);
    }
    if (node.kind === "sequence") {
      let sum = 0;
      for (let i = 0; i < node.terms.length; i++) {
        const term = node.terms[i];
        if (term === undefined) continue;
        sum = Math.min(1000000, sum + nodeMinLength(term));
      }
      return sum;
    }
    if (node.kind === "alternation") {
      if (node.alternatives.length === 0) return 0;
      let min = 1000000;
      for (let i = 0; i < node.alternatives.length; i++) {
        const alt = node.alternatives[i];
        if (alt === undefined) continue;
        const len = nodeMinLength(alt);
        if (len < min) min = len;
        if (min === 0) return 0;
      }
      return min;
    }
    return 0;
  }
  function nodeRequiredChar(
    node: PatternNode,
    ignoreCase: boolean,
    unicode: boolean,
  ): string {
    if (node.kind === "character") {
      if (
        !ignoreCase &&
        node.value <= 0xffff &&
        (!unicode || node.value < 0xd800 || node.value > 0xdfff)
      )
        return String.fromCharCode(node.value);
      return "";
    }
    if (node.kind === "group")
      return nodeRequiredChar(node.body, ignoreCase, unicode);
    if (node.kind === "modifiers") {
      const nextIgnore = node.enable.includes("i")
        ? true
        : node.disable.includes("i")
          ? false
          : ignoreCase;
      return nodeRequiredChar(node.body, nextIgnore, unicode);
    }
    if (node.kind === "repeat")
      return node.min >= 1
        ? nodeRequiredChar(node.body, ignoreCase, unicode)
        : "";
    if (node.kind === "sequence") {
      for (let i = 0; i < node.terms.length; i++) {
        const term = node.terms[i];
        if (term === undefined) continue;
        const ch = nodeRequiredChar(term, ignoreCase, unicode);
        if (ch !== "") return ch;
      }
    }
    return "";
  }
  try {
    const accept = push({ kind: "accept" });
    const entry = emit(syntax.body, accept, syntax.flags, 1);
    const unicode = syntax.flags.unicode || syntax.flags.unicodeSets;
    if (!unicode) {
      function leadingAsciiChar(startPc: number): number {
        let cur = startPc;
        for (let step = 0; step < 16; step++) {
          const ins = instructions[cur];
          if (ins === undefined) return -1;
          if (ins.kind === "save" || ins.kind === "repeat-body") {
            cur = ins.next;
            continue;
          }
          if (ins.kind === "character")
            return !ins.ignoreCase && ins.value < 128 ? ins.value : -1;
          if (ins.kind === "literal") {
            if (ins.text.length === 0) return -1;
            const c = ins.text.charCodeAt(0);
            return c < 128 ? c : -1;
          }
          return -1;
        }
        return -1;
      }
      function cannotStartWithAscii(
        startPc: number,
        code: number,
        depth: number,
      ): boolean {
        if (depth > 8) return false;
        let cur = startPc;
        for (let step = 0; step < 16; step++) {
          const ins = instructions[cur];
          if (ins === undefined) return false;
          if (
            ins.kind === "save" ||
            ins.kind === "repeat-body" ||
            ins.kind === "repeat-enter"
          ) {
            cur = ins.next;
            continue;
          }
          if (ins.kind === "assert")
            return ins.assertion === "end" && !ins.multiline;
          if (ins.kind === "character")
            return !ins.ignoreCase && ins.value !== code;
          if (ins.kind === "literal")
            return ins.text.length > 0 && ins.text.charCodeAt(0) !== code;
          if (ins.kind === "class") return ins.ascii[code] === 0;
          if (ins.kind === "repeat-unit") {
            if (ins.min >= 1)
              return cannotStartWithAscii(ins.body, code, depth + 1);
            return (
              cannotStartWithAscii(ins.body, code, depth + 1) &&
              cannotStartWithAscii(ins.next, code, depth + 1)
            );
          }
          if (ins.kind === "split") {
            return (
              cannotStartWithAscii(ins.first, code, depth + 1) &&
              cannotStartWithAscii(ins.second, code, depth + 1)
            );
          }
          if (ins.kind === "repeat") {
            if (ins.min >= 1)
              return cannotStartWithAscii(ins.body, code, depth + 1);
            return (
              cannotStartWithAscii(ins.body, code, depth + 1) &&
              cannotStartWithAscii(ins.exit, code, depth + 1)
            );
          }
          return false;
        }
        return false;
      }

      for (let i = 0; i < instructions.length; i++) {
        const ins = instructions[i];
        if (ins === undefined) continue;
        if (ins.kind === "repeat-unit") {
          if (ins.min === ins.max) continue;
          const body = instructions[ins.body];
          if (body === undefined) continue;
          let possessive = false;
          let followPc = ins.next;
          let directAccept = false;
          for (let steps = 0; steps < 32; steps++) {
            const follow = instructions[followPc];
            if (follow === undefined) break;
            if (follow.kind === "save") {
              followPc = follow.next;
              continue;
            }
            if (follow.kind === "accept") directAccept = true;
            break;
          }
          if (directAccept) {
            possessive = true;
          } else if (
            body.kind === "character" &&
            !body.ignoreCase &&
            body.value < 128
          ) {
            if (cannotStartWithAscii(ins.next, body.value, 0))
              possessive = true;
          } else if (body.kind === "class" && !body.inverted) {
            let bodyAsciiOnly = true;
            for (let e = 0; e < body.entries.length; e++) {
              const entryItem = body.entries[e];
              if (entryItem === undefined) {
                bodyAsciiOnly = false;
                break;
              }
              if (entryItem.kind === "range") {
                if (entryItem.to >= 128) {
                  bodyAsciiOnly = false;
                  break;
                }
              } else if (entryItem.kind === "category") {
                if (entryItem.inverted || entryItem.category === "space") {
                  bodyAsciiOnly = false;
                  break;
                }
              } else {
                bodyAsciiOnly = false;
                break;
              }
            }
            if (bodyAsciiOnly) {
              let disjoint = true;
              for (let c = 0; c < 128; c++) {
                if (
                  body.ascii[c] !== 0 &&
                  !cannotStartWithAscii(ins.next, c, 0)
                ) {
                  disjoint = false;
                  break;
                }
              }
              if (disjoint) possessive = true;
            }
          } else if (body.kind === "class") {
            const follow = instructions[followPc];
            if (follow !== undefined) {
              if (
                follow.kind === "assert" &&
                follow.assertion === "end" &&
                !follow.multiline
              ) {
                possessive = true;
              } else if (
                follow.kind === "character" &&
                !follow.ignoreCase &&
                follow.value < 128 &&
                body.ascii[follow.value] === 0
              ) {
                possessive = true;
              } else if (follow.kind === "literal") {
                const firstCode = follow.text.charCodeAt(0);
                if (firstCode < 128 && body.ascii[firstCode] === 0)
                  possessive = true;
              }
            }
          }
          if (possessive) {
            instructions[i] = {
              kind: "repeat-unit",
              body: ins.body,
              min: ins.min,
              max: ins.max,
              next: ins.next,
              possessive: true,
            };
          }
        } else if (ins.kind === "split") {
          const fc = leadingAsciiChar(ins.first);
          if (fc >= 0) {
            const disjoint = cannotStartWithAscii(ins.second, fc, 0);
            instructions[i] = {
              kind: "split",
              first: ins.first,
              second: ins.second,
              firstChar: fc,
              disjoint,
            };
          }
        } else if (ins.kind === "repeat" && ins.greedy) {
          const fc = leadingAsciiChar(ins.body);
          if (fc >= 0) {
            const disjoint = cannotStartWithAscii(ins.exit, fc, 0);
            instructions[i] = {
              kind: "repeat",
              slot: ins.slot,
              min: ins.min,
              max: ins.max,
              greedy: true,
              body: ins.body,
              exit: ins.exit,
              firstChar: fc,
              disjoint,
            };
          }
        }
      }
    }
    let anchoredStart = false;
    let firstLiteralPrefix = "";
    let firstAsciiClass: Uint8Array | undefined = undefined;
    let scanPc = entry;
    for (let steps = 0; steps < 64; steps++) {
      const ins = instructions[scanPc];
      if (ins === undefined) break;
      if (ins.kind === "save") {
        scanPc = ins.next;
        continue;
      }
      if (ins.kind === "assert") {
        if (
          firstLiteralPrefix === "" &&
          ins.assertion === "start" &&
          !ins.multiline
        )
          anchoredStart = true;
        scanPc = ins.next;
        continue;
      }
      if (ins.kind === "literal") {
        firstLiteralPrefix += ins.text;
        if (firstLiteralPrefix.length >= 32) break;
        scanPc = ins.next;
        continue;
      }
      if (
        ins.kind === "character" &&
        !ins.ignoreCase &&
        ins.value <= 0xffff &&
        (!unicode || ins.value < 0xd800 || ins.value > 0xdfff)
      ) {
        firstLiteralPrefix += String.fromCharCode(ins.value);
        if (firstLiteralPrefix.length >= 32) break;
        scanPc = ins.next;
        continue;
      }
      if (firstLiteralPrefix === "" && !unicode) {
        if (ins.kind === "class") {
          firstAsciiClass = ins.ascii;
        } else if (ins.kind === "repeat-unit" && ins.min >= 1) {
          const body = instructions[ins.body];
          if (body !== undefined && body.kind === "class")
            firstAsciiClass = body.ascii;
        }
      }
      break;
    }
    const requiredChar =
      firstLiteralPrefix !== ""
        ? ""
        : nodeRequiredChar(syntax.body, syntax.flags.ignoreCase, unicode);
    const minMatchLength = nodeMinLength(syntax.body);
    const fast = buildFastCode(instructions, entry, syntax.flags);
    return {
      ok: true,
      value: {
        instructions,
        entry,
        captures: syntax.captures,
        repeats,
        flags: syntax.flags,
        names: syntax.names,
        anchoredStart,
        firstLiteralPrefix,
        firstAsciiClass,
        requiredChar,
        minMatchLength,
        fast,
      },
    };
  } catch (error) {
    if (error !== abort) throw error;
  }
  return {
    ok: false,
    error: {
      kind: "unsupported",
      source: "pattern",
      offset: 0,
      message: unsupported,
    },
  };
}

function classifyNonAsciiClass(
  entries: readonly CompiledClassEntry[],
  inverted: boolean,
): number {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e === undefined) return 2;
    if (e.kind === "property") return 2;
    if (e.kind === "range") {
      if (e.to >= 128) return 2;
    } else if (e.kind === "category") {
      if (e.category === "space" || e.inverted) return 2;
    }
  }
  return inverted ? 1 : 0;
}

const FAST_NO_CHAR = 0xffffffff;

function buildFastCode(
  instructions: readonly Instruction[],
  entry: number,
  flags: RegExpProgram["flags"],
): FastRegExpCode | undefined {
  if (flags.unicode || flags.unicodeSets || flags.ignoreCase) return undefined;
  const count = instructions.length;
  const code = new Uint32Array(count * 6);
  const classInstructions: Instruction[] = [];
  const literals: string[] = [];
  const clearCapturesList: number[] = [];
  const repeatFirstChar = new Uint32Array(count);
  repeatFirstChar.fill(FAST_NO_CHAR);
  const repeatFlags = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const ins = instructions[i];
    if (ins === undefined) return undefined;
    const base = i * 6;
    switch (ins.kind) {
      case "accept":
        code[base] = 0;
        break;
      case "save":
        code[base] = 1;
        code[base + 1] = ins.slot;
        code[base + 2] = ins.next * 6;
        break;
      case "character":
        if (ins.ignoreCase) return undefined;
        code[base] = 2;
        code[base + 1] = ins.value;
        code[base + 2] = ins.next * 6;
        break;
      case "literal": {
        const idx = literals.length;
        literals.push(ins.text);
        code[base] = 3;
        code[base + 1] = idx;
        code[base + 2] = ins.next * 6;
        break;
      }
      case "dot":
        code[base] = 4;
        code[base + 1] = ins.dotAll ? 1 : 0;
        code[base + 2] = ins.next * 6;
        break;
      case "class": {
        if (ins.ignoreCase) return undefined;
        const idx = classInstructions.length;
        classInstructions.push(ins);
        code[base] = 5;
        code[base + 1] = idx;
        code[base + 2] = ins.next * 6;
        code[base + 3] = classifyNonAsciiClass(ins.entries, ins.inverted);
        break;
      }
      case "assert": {
        if (ins.ignoreCase) return undefined;
        code[base] = 6;
        code[base + 1] =
          ins.assertion === "start"
            ? 0
            : ins.assertion === "end"
              ? 1
              : ins.assertion === "word"
                ? 2
                : 3;
        code[base + 2] = ins.multiline ? 1 : 0;
        code[base + 3] = ins.next * 6;
        break;
      }
      case "split":
        code[base] = 7;
        code[base + 1] = ins.first * 6;
        code[base + 2] = ins.second * 6;
        code[base + 3] = ins.firstChar ?? FAST_NO_CHAR;
        code[base + 4] = ins.disjoint === true ? 1 : 0;
        break;
      case "repeat-unit": {
        const body = instructions[ins.body];
        if (body === undefined) return undefined;
        const max = ins.max > 0x7fffffff ? 0x7fffffff : ins.max;
        const poss = ins.possessive === true ? 1 : 0;
        if (body.kind === "class") {
          if (body.ignoreCase) return undefined;
          const idx = classInstructions.length;
          classInstructions.push(body);
          const nonAscii = classifyNonAsciiClass(body.entries, body.inverted);
          code[base] = 8;
          code[base + 1] = idx;
          code[base + 2] = ins.min;
          code[base + 3] = max;
          code[base + 4] = ins.next * 6;
          code[base + 5] = poss | (nonAscii << 1);
        } else if (body.kind === "character") {
          if (body.ignoreCase) return undefined;
          code[base] = 9;
          code[base + 1] = body.value;
          code[base + 2] = ins.min;
          code[base + 3] = max;
          code[base + 4] = ins.next * 6;
          code[base + 5] = poss;
        } else if (body.kind === "dot") {
          code[base] = 10;
          code[base + 1] = body.dotAll ? 1 : 0;
          code[base + 2] = ins.min;
          code[base + 3] = max;
          code[base + 4] = ins.next * 6;
          code[base + 5] = poss;
        } else {
          return undefined;
        }
        break;
      }
      case "repeat-enter":
        code[base] = 11;
        code[base + 1] = ins.slot;
        code[base + 2] = ins.next * 6;
        break;
      case "repeat-body": {
        const start = clearCapturesList.length;
        for (let j = 0; j < ins.captures.length; j++) {
          const cap = ins.captures[j];
          if (cap !== undefined) clearCapturesList.push(cap);
        }
        code[base] = 12;
        code[base + 1] = ins.slot;
        code[base + 2] = start;
        code[base + 3] = clearCapturesList.length - start;
        code[base + 4] = ins.next * 6;
        break;
      }
      case "repeat": {
        const max = ins.max > 0x7fffffff ? 0x7fffffff : ins.max;
        code[base] = 13;
        code[base + 1] = ins.slot;
        code[base + 2] = ins.min;
        code[base + 3] = max;
        code[base + 4] = ins.body * 6;
        code[base + 5] = ins.exit * 6;
        repeatFirstChar[i] = ins.firstChar ?? FAST_NO_CHAR;
        repeatFlags[i] = (ins.greedy ? 1 : 0) | (ins.disjoint === true ? 2 : 0);
        break;
      }
      case "repeat-end":
        code[base] = 14;
        code[base + 1] = ins.slot;
        code[base + 2] = ins.min;
        code[base + 3] = ins.choice * 6;
        break;
      default:
        return undefined;
    }
  }
  const clearCaptures = new Uint32Array(clearCapturesList.length);
  for (let i = 0; i < clearCapturesList.length; i++)
    clearCaptures[i] = clearCapturesList[i] ?? 0;
  const asciiData = new Uint8Array(classInstructions.length * 128);
  for (let i = 0; i < classInstructions.length; i++) {
    const ins = classInstructions[i];
    if (ins !== undefined && ins.kind === "class") {
      const ascii = ins.ascii;
      const off = i * 128;
      for (let c = 0; c < 128; c++) asciiData[off + c] = ascii[c] ?? 0;
    }
  }
  return {
    code,
    entryIp: entry * 6,
    asciiData,
    classInstructions,
    literals,
    clearCaptures,
    repeatFirstChar,
    repeatFlags,
  };
}
