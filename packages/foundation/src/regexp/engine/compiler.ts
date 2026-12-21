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
      for (let i = 0; i < instructions.length; i++) {
        const ins = instructions[i];
        if (ins === undefined || ins.kind !== "repeat-unit") continue;
        if (ins.min === ins.max) continue;
        const body = instructions[ins.body];
        if (body === undefined || body.kind !== "class") continue;
        let followPc = ins.next;
        let possessive = false;
        for (let steps = 0; steps < 32; steps++) {
          const follow = instructions[followPc];
          if (follow === undefined) break;
          if (follow.kind === "save") {
            followPc = follow.next;
            continue;
          }
          if (follow.kind === "accept") {
            possessive = true;
          } else if (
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
          } else if (
            !body.inverted &&
            (follow.kind === "class" ||
              (follow.kind === "repeat-unit" && follow.min >= 1))
          ) {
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
              const followClass =
                follow.kind === "class" ? follow : instructions[follow.body];
              if (followClass !== undefined && followClass.kind === "class") {
                let disjoint = true;
                for (let c = 0; c < 128; c++) {
                  if (body.ascii[c] !== 0 && followClass.ascii[c] !== 0) {
                    disjoint = false;
                    break;
                  }
                }
                if (disjoint) possessive = true;
              }
            }
          }
          break;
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
