import type { NamedCapture, RegExpFlags } from "../syntax/index.ts";
/** Immutable property ranges are resolved once, before the matching loop. */
export type CompiledClassEntry =
  | {
      readonly kind: "property";
      readonly ranges: string;
      readonly inverted: boolean;
    }
  | { readonly kind: "range"; readonly from: number; readonly to: number }
  | {
      readonly kind: "category";
      readonly category: "digit" | "space" | "word";
      readonly inverted: boolean;
    };
/** Matching-only property references keep generated string tables out of the syntax AST. */
export type CompiledClassSet =
  | { readonly kind: "entry"; readonly entry: CompiledClassEntry }
  | { readonly kind: "strings"; readonly alternatives: readonly string[] }
  | { readonly kind: "string-property"; readonly property: string }
  | {
      readonly kind: "union" | "intersection" | "subtraction";
      readonly operands: readonly CompiledClassSet[];
    }
  | { readonly kind: "complement"; readonly body: CompiledClassSet };
export type Instruction =
  | { readonly kind: "accept" }
  | {
      readonly kind: "character";
      readonly ignoreCase: boolean;
      readonly value: number;
      readonly next: number;
    }
  | {
      readonly kind: "literal";
      readonly text: string;
      readonly next: number;
    }
  | { readonly kind: "dot"; readonly dotAll: boolean; readonly next: number }
  | {
      readonly kind: "class";
      readonly ignoreCase: boolean;
      readonly entries: readonly CompiledClassEntry[];
      readonly inverted: boolean;
      readonly ascii: Uint8Array;
      readonly next: number;
    }
  | {
      readonly kind: "set";
      readonly ignoreCase: boolean;
      readonly body: CompiledClassSet;
      readonly next: number;
    }
  | {
      readonly kind: "assert";
      readonly ignoreCase: boolean;
      readonly assertion: "start" | "end" | "word" | "not-word";
      readonly multiline: boolean;
      readonly next: number;
    }
  | { readonly kind: "save"; readonly slot: number; readonly next: number }
  | {
      readonly kind: "backreference";
      readonly ignoreCase: boolean;
      readonly captures: readonly number[];
      readonly next: number;
    }
  | {
      readonly kind: "split";
      readonly first: number;
      readonly second: number;
      readonly firstChar?: number;
      readonly disjoint?: boolean;
    }
  | {
      readonly kind: "repeat-unit";
      readonly body: number;
      readonly min: number;
      readonly max: number;
      readonly next: number;
      readonly possessive?: boolean;
    }
  | {
      readonly kind: "repeat-enter";
      readonly slot: number;
      readonly next: number;
    }
  | {
      readonly kind: "repeat";
      readonly slot: number;
      readonly min: number;
      readonly max: number;
      readonly greedy: boolean;
      readonly body: number;
      readonly exit: number;
      readonly firstChar?: number;
      readonly disjoint?: boolean;
    }
  | {
      readonly kind: "repeat-body";
      readonly slot: number;
      readonly captures: readonly number[];
      readonly next: number;
    }
  | {
      readonly kind: "repeat-end";
      readonly slot: number;
      readonly min: number;
      readonly choice: number;
    }
  | {
      readonly kind: "look";
      readonly entry: number;
      readonly behind: boolean;
      readonly negative: boolean;
      readonly next: number;
    };
/** Flat Uint32Array bytecode for non-unicode, case-sensitive forward patterns.
 * Fixed stride = 6 uint32s per instruction; jump targets are pre-multiplied by 6. */
export interface FastRegExpCode {
  readonly code: Uint32Array;
  readonly entryIp: number;
  readonly asciiData: Uint8Array;
  readonly classInstructions: readonly Instruction[];
  readonly literals: readonly string[];
  readonly clearCaptures: Uint32Array;
  readonly repeatFirstChar: Uint32Array;
  readonly repeatFlags: Uint8Array;
}
/** Ordered control-flow program; addresses are instruction indices, not host pointers. */
export interface RegExpProgram {
  readonly instructions: readonly Instruction[];
  readonly entry: number;
  readonly captures: number;
  readonly repeats: number;
  readonly flags: RegExpFlags;
  readonly names: readonly NamedCapture[];
  readonly anchoredStart: boolean;
  readonly firstLiteralPrefix: string;
  readonly firstAsciiClass: Uint8Array | undefined;
  readonly requiredChar: string;
  readonly minMatchLength: number;
  readonly fast: FastRegExpCode | undefined;
}
export interface CaptureRange {
  readonly start: number;
  readonly end: number;
}
export interface RegExpMatch {
  readonly start: number;
  readonly end: number;
  readonly captures: readonly (CaptureRange | undefined)[];
}
export type MatchResult =
  | { readonly kind: "match"; readonly match: RegExpMatch }
  | { readonly kind: "no-match" }
  | { readonly kind: "limit"; readonly message: string }
  | { readonly kind: "invalid"; readonly message: string };
