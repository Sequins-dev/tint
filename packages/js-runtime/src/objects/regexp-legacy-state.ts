import {
  REGEXP_CAPTURE_NONE,
  type RegExpMatch,
} from "@tint/foundation/regexp/engine";
/** Empty strings are valid values; undefined marks invalidated legacy state.
 * Substring materialization is deferred until a legacy getter is actually read,
 * avoiding 10+ substring slices on every RegExp.prototype.exec / replace call. */
export interface RegExpLegacyState {
  readonly values: (string | undefined)[];
  materialized: boolean;
  input: string;
  start: number;
  end: number;
  lastParenStart: number;
  lastParenEnd: number;
  readonly captures: Uint32Array;
}
export function createRegExpLegacyState(): RegExpLegacyState {
  const values: (string | undefined)[] = [];
  for (let i = 0; i < 14; i++) values.push("");
  const captures = new Uint32Array(18);
  captures.fill(REGEXP_CAPTURE_NONE);
  return {
    values,
    materialized: true,
    input: "",
    start: 0,
    end: 0,
    lastParenStart: REGEXP_CAPTURE_NONE,
    lastParenEnd: REGEXP_CAPTURE_NONE,
    captures,
  };
}
function materializeRegExpLegacyState(state: RegExpLegacyState): void {
  if (state.materialized) return;
  const input = state.input;
  const values = state.values;
  values[0] = input;
  values[1] = input.slice(state.start, state.end);
  values[2] =
    state.lastParenStart === REGEXP_CAPTURE_NONE
      ? ""
      : input.slice(state.lastParenStart, state.lastParenEnd);
  values[3] = input.slice(0, state.start);
  values[4] = input.slice(state.end);
  const captures = state.captures;
  for (let i = 0; i < 9; i++) {
    const from = captures[i * 2] ?? REGEXP_CAPTURE_NONE;
    const to = captures[i * 2 + 1] ?? REGEXP_CAPTURE_NONE;
    values[i + 5] =
      from === REGEXP_CAPTURE_NONE || to === REGEXP_CAPTURE_NONE
        ? ""
        : input.slice(from, to);
  }
  state.materialized = true;
}
export function readRegExpLegacyValue(
  state: RegExpLegacyState,
  index: number,
): string | undefined {
  if (!state.materialized) materializeRegExpLegacyState(state);
  return state.values[index];
}
export function setRegExpLegacyInput(
  state: RegExpLegacyState,
  value: string,
): void {
  if (!state.materialized) materializeRegExpLegacyState(state);
  state.values[0] = value;
}
export function invalidateRegExpLegacyState(state: RegExpLegacyState): void {
  state.materialized = true;
  state.input = "";
  for (let i = 0; i < 14; i++) state.values[i] = undefined;
}
export function updateRegExpLegacyStateFromCaptures(
  state: RegExpLegacyState,
  input: string,
  start: number,
  end: number,
  captureCount: number,
  captures: Uint32Array,
): void {
  state.materialized = false;
  state.input = input;
  state.start = start;
  state.end = end;
  if (captureCount >= 1) {
    const lpFrom = captures[captureCount * 2] ?? REGEXP_CAPTURE_NONE;
    const lpTo = captures[captureCount * 2 + 1] ?? REGEXP_CAPTURE_NONE;
    state.lastParenStart = lpFrom;
    state.lastParenEnd = lpTo;
  } else {
    state.lastParenStart = REGEXP_CAPTURE_NONE;
    state.lastParenEnd = REGEXP_CAPTURE_NONE;
  }
  const dest = state.captures;
  const limit = captureCount < 9 ? captureCount : 9;
  for (let i = 0; i < limit; i++) {
    dest[i * 2] = captures[(i + 1) * 2] ?? REGEXP_CAPTURE_NONE;
    dest[i * 2 + 1] = captures[(i + 1) * 2 + 1] ?? REGEXP_CAPTURE_NONE;
  }
  for (let i = limit; i < 9; i++) {
    dest[i * 2] = REGEXP_CAPTURE_NONE;
    dest[i * 2 + 1] = REGEXP_CAPTURE_NONE;
  }
}
export function updateRegExpLegacyState(
  state: RegExpLegacyState,
  input: string,
  match: RegExpMatch,
): void {
  state.materialized = true;
  state.values[0] = input;
  state.values[1] = input.slice(match.start, match.end);
  const last =
    match.captures.length > 1
      ? match.captures[match.captures.length - 1]
      : undefined;
  state.values[2] = last === undefined ? "" : input.slice(last.start, last.end);
  state.values[3] = input.slice(0, match.start);
  state.values[4] = input.slice(match.end);
  for (let i = 0; i < 9; i++) {
    const capture = match.captures[i + 1];
    state.values[i + 5] =
      capture === undefined ? "" : input.slice(capture.start, capture.end);
  }
}
