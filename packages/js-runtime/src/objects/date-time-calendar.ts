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

interface ParsedCalendarGroup {
  readonly map: Map<string, string>;
  readonly entries: readonly DateTimeCalendarEntry[];
}

const parsedCalendarGroups = new Map<string, ParsedCalendarGroup>();

function entryText(id: string): string {
  const value = localeTableValue(dateTimeCalendarStrings(), id);
  if (value === undefined) throw "DATE_TIME_CALENDAR_TEXT_INVARIANT";
  return value;
}

function parsedGroup(
  profile: DateTimeCalendarProfile,
  group: string,
): ParsedCalendarGroup {
  const index = calendarGroupNames.indexOf(group);
  if (index < 0) throw "DATE_TIME_CALENDAR_GROUP_INVARIANT";
  const id = profile.groups[index];
  if (id === undefined) throw "DATE_TIME_CALENDAR_GROUP_ID_INVARIANT";
  const cached = parsedCalendarGroups.get(id);
  if (cached !== undefined) return cached;
  const data = localeTableValue(dateTimeCalendarFields(), id);
  if (data === undefined) throw "DATE_TIME_CALENDAR_FIELD_INVARIANT";
  const map = new Map<string, string>(),
    entries: DateTimeCalendarEntry[] = [];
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
      const resolved = entryText(textId);
      if (!map.has(entryKey)) map.set(entryKey, resolved);
      entries.push({ key: entryKey, value: resolved });
      if (comma === len) break;
      pos = comma + 1;
    }
  }
  const built: ParsedCalendarGroup = { map, entries };
  parsedCalendarGroups.set(id, built);
  return built;
}

export function dateTimeCalendarValue(
  profile: DateTimeCalendarProfile,
  group: string,
  key: string,
): string | undefined {
  return parsedGroup(profile, group).map.get(key);
}
/** Fresh entries let matching engines order candidates without mutating data. */
export function dateTimeCalendarEntries(
  profile: DateTimeCalendarProfile,
  group: string,
): DateTimeCalendarEntry[] {
  const entries = parsedGroup(profile, group).entries,
    result: DateTimeCalendarEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry !== undefined)
      result.push({ key: entry.key, value: entry.value });
  }
  return result;
}
