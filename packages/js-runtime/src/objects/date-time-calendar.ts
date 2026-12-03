import type {
  DateTimeCalendarProfile,
  DateTimeCalendarEntry,
} from "./date-time-service-contracts.ts";
export type {
  DateTimeCalendarProfile,
  DateTimeCalendarEntry,
} from "./date-time-service-contracts.ts";
import { localeTableValue } from "./locale-canonicalization.ts";
import {
  lookupNumberFormatLocale,
  numberFormatLocaleKey,
} from "./number-format-profile.ts";
import {
  dateTimeCalendarLocales,
  dateTimeCalendarProfiles,
  dateTimeCalendarFields,
  dateTimeCalendarStrings,
} from "./date-time-format-data.ts";

/** Resolved, inherited calendar presentation data. Arithmetic stays in calendar.ts. */

export function createDateTimeCalendarProfile(
  locale: string,
  calendar: string,
): DateTimeCalendarProfile | undefined {
  const matched = lookupNumberFormatLocale(locale);
  if (matched === undefined) return undefined;
  const id = localeTableValue(
    dateTimeCalendarLocales(),
    numberFormatLocaleKey(matched) + "#" + calendar,
  );
  if (id === undefined) return undefined;
  const profile = localeTableValue(dateTimeCalendarProfiles(), id);
  if (profile === undefined) throw "DATE_TIME_CALENDAR_PROFILE_INVARIANT";
  return { locale: matched, calendar, groups: profile.split(",") };
}
const calendarGroupNames: readonly string[] = [
  "styles",
  "patterns",
  "intervals",
  "months",
  "days",
  "eras",
  "dayPeriods",
  "cyclicYears",
  "leapMonths",
  "appendItems",
];

// Flat string[]/number[] pool keeps this module within the DateTime native
// service surface (no Map or private collection element types).
const calendarGroupStarts: number[] = [];
const calendarGroupEnds: number[] = [];
const calendarGroupSorted: number[] = [];
const calendarEntryKeys: string[] = [];
const calendarEntryTextIds: string[] = [];
const calendarEntryValues: string[] = [];
const calendarEntryResolved: number[] = [];

function entryText(id: string): string {
  const value = localeTableValue(dateTimeCalendarStrings(), id);
  if (value === undefined) throw "DATE_TIME_CALENDAR_TEXT_INVARIANT";
  return value;
}

function parseGroupId(id: string): number {
  if (id.length === 0) return -1;
  let value = 0;
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i) - 48;
    if (code < 0 || code > 9) return -1;
    value = value * 10 + code;
  }
  return value;
}

function ensureCalendarGroup(
  profile: DateTimeCalendarProfile,
  group: string,
): number {
  const index = calendarGroupNames.indexOf(group);
  if (index < 0) throw "DATE_TIME_CALENDAR_GROUP_INVARIANT";
  const id = profile.groups[index];
  if (id === undefined) throw "DATE_TIME_CALENDAR_GROUP_ID_INVARIANT";
  const slot = parseGroupId(id);
  if (slot < 0) throw "DATE_TIME_CALENDAR_GROUP_ID_INVARIANT";
  while (calendarGroupStarts.length <= slot) {
    calendarGroupStarts.push(-1);
    calendarGroupEnds.push(-1);
    calendarGroupSorted.push(0);
  }
  if (calendarGroupStarts[slot] !== -1) return slot;
  const data = localeTableValue(dateTimeCalendarFields(), id);
  if (data === undefined) throw "DATE_TIME_CALENDAR_FIELD_INVARIANT";
  const start = calendarEntryKeys.length;
  let sorted = 1;
  let previous = "";
  let hasPrevious = false;
  if (data !== "") {
    let pos = 0;
    const len = data.length;
    while (pos <= len) {
      let comma = data.indexOf(",", pos);
      if (comma === -1) comma = len;
      const split = data.indexOf(":", pos);
      const entryKey =
        split !== -1 && split < comma
          ? data.slice(pos, split)
          : data.slice(pos, comma);
      const textId =
        split !== -1 && split < comma ? data.slice(split + 1, comma) : "";
      if (hasPrevious && entryKey <= previous) sorted = 0;
      previous = entryKey;
      hasPrevious = true;
      calendarEntryKeys.push(entryKey);
      calendarEntryTextIds.push(textId);
      calendarEntryValues.push("");
      calendarEntryResolved.push(0);
      if (comma === len) break;
      pos = comma + 1;
    }
  }
  calendarGroupStarts[slot] = start;
  calendarGroupEnds[slot] = calendarEntryKeys.length;
  calendarGroupSorted[slot] = sorted;
  return slot;
}

function resolvedCalendarEntryValue(index: number): string {
  if (calendarEntryResolved[index] === 1) {
    const cached = calendarEntryValues[index];
    if (cached !== undefined) return cached;
  }
  const textId = calendarEntryTextIds[index];
  if (textId === undefined) throw "DATE_TIME_CALENDAR_TEXT_INVARIANT";
  const resolved = entryText(textId);
  calendarEntryValues[index] = resolved;
  calendarEntryResolved[index] = 1;
  return resolved;
}

export function dateTimeCalendarValue(
  profile: DateTimeCalendarProfile,
  group: string,
  key: string,
): string | undefined {
  const slot = ensureCalendarGroup(profile, group),
    start = calendarGroupStarts[slot] ?? 0,
    end = calendarGroupEnds[slot] ?? 0;
  if (calendarGroupSorted[slot] === 1) {
    let low = start,
      high = end - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const current = calendarEntryKeys[mid];
      if (current === undefined) throw "DATE_TIME_CALENDAR_ENTRY_INVARIANT";
      if (current === key) return resolvedCalendarEntryValue(mid);
      if (current < key) low = mid + 1;
      else high = mid - 1;
    }
    return undefined;
  }
  for (let i = start; i < end; i++) {
    if (calendarEntryKeys[i] === key) return resolvedCalendarEntryValue(i);
  }
  return undefined;
}
/** Fresh entries let matching engines order candidates without mutating data. */
export function dateTimeCalendarEntries(
  profile: DateTimeCalendarProfile,
  group: string,
): DateTimeCalendarEntry[] {
  const slot = ensureCalendarGroup(profile, group),
    start = calendarGroupStarts[slot] ?? 0,
    end = calendarGroupEnds[slot] ?? 0,
    result: DateTimeCalendarEntry[] = [];
  for (let i = start; i < end; i++) {
    const entryKey = calendarEntryKeys[i];
    if (entryKey === undefined) throw "DATE_TIME_CALENDAR_ENTRY_INVARIANT";
    result.push({ key: entryKey, value: resolvedCalendarEntryValue(i) });
  }
  return result;
}
