import type { DateTimeZoneProfile } from "./date-time-service-contracts.ts";
export type { DateTimeZoneProfile } from "./date-time-service-contracts.ts";
import { localeTableValue } from "./locale-canonicalization.ts";
import {
  lookupNumberFormatLocale,
  numberFormatLocaleKey,
} from "./number-format-profile.ts";
import {
  dateTimeZoneLocales,
  dateTimeZoneProfiles,
  dateTimeZoneFields,
  dateTimeZoneStrings,
  dateTimeZoneAliases,
  dateTimeZoneHistories,
  dateTimeZoneReferences,
  dateTimeZoneTerritories,
  dateTimeZonePrimaryZones,
  dateTimeDayPeriodRules,
} from "./date-time-zone-format-data.ts";

export function createDateTimeZoneProfile(
  locale: string,
): DateTimeZoneProfile | undefined {
  const matched = lookupNumberFormatLocale(locale);
  if (matched === undefined) return undefined;
  const key = numberFormatLocaleKey(matched),
    id = localeTableValue(dateTimeZoneLocales(), key);
  const profile =
      id === undefined
        ? undefined
        : localeTableValue(dateTimeZoneProfiles(), id),
    dayPeriods = localeTableValue(dateTimeDayPeriodRules(), key);
  if (profile === undefined || dayPeriods === undefined)
    throw "DATE_TIME_ZONE_PROFILE_INVARIANT";
  return { locale: matched, groups: profile.split(","), dayPeriods };
}
const zoneGroupNames: readonly string[] = [
  "formats",
  "zones",
  "metazones",
  "countries",
];

// Flat string[]/number[] pool keeps this module within the DateTime native
// service surface (no Map or private collection element types).
const zoneGroupStarts: number[] = [];
const zoneGroupEnds: number[] = [];
const zoneGroupSorted: number[] = [];
const zoneEntryKeys: string[] = [];
const zoneEntryTextIds: string[] = [];

function parseZoneGroupId(id: string): number {
  if (id.length === 0) return -1;
  let value = 0;
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i) - 48;
    if (code < 0 || code > 9) return -1;
    value = value * 10 + code;
  }
  return value;
}

function ensureZoneField(id: string): number {
  const slot = parseZoneGroupId(id);
  if (slot < 0) throw "DATE_TIME_ZONE_GROUP_ID_INVARIANT";
  while (zoneGroupStarts.length <= slot) {
    zoneGroupStarts.push(-1);
    zoneGroupEnds.push(-1);
    zoneGroupSorted.push(0);
  }
  if (zoneGroupStarts[slot] !== -1) return slot;
  const field = localeTableValue(dateTimeZoneFields(), id);
  if (field === undefined) throw "DATE_TIME_ZONE_FIELD_INVARIANT";
  const start = zoneEntryKeys.length;
  let sorted = 1;
  let previous = "";
  let hasPrevious = false;
  if (field !== "") {
    let pos = 0;
    const len = field.length;
    while (pos <= len) {
      let comma = field.indexOf(",", pos);
      if (comma === -1) comma = len;
      const split = field.indexOf(":", pos);
      if (split !== -1 && split < comma) {
        const entryKey = field.slice(pos, split);
        const textId = field.slice(split + 1, comma);
        if (hasPrevious && entryKey <= previous) sorted = 0;
        previous = entryKey;
        hasPrevious = true;
        zoneEntryKeys.push(entryKey);
        zoneEntryTextIds.push(textId);
      }
      if (comma === len) break;
      pos = comma + 1;
    }
  }
  zoneGroupStarts[slot] = start;
  zoneGroupEnds[slot] = zoneEntryKeys.length;
  zoneGroupSorted[slot] = sorted;
  return slot;
}

function zoneTextByEntry(index: number): string {
  const textId = zoneEntryTextIds[index];
  if (textId === undefined) throw "DATE_TIME_ZONE_TEXT_INVARIANT";
  const text = localeTableValue(dateTimeZoneStrings(), textId);
  if (text === undefined) throw "DATE_TIME_ZONE_TEXT_INVARIANT";
  return text;
}

export function dateTimeZoneValue(
  profile: DateTimeZoneProfile,
  group: string,
  key: string,
): string | undefined {
  const index = zoneGroupNames.indexOf(group);
  if (index < 0) throw "DATE_TIME_ZONE_GROUP_INVARIANT";
  const id = profile.groups[index];
  if (id === undefined) throw "DATE_TIME_ZONE_GROUP_ID_INVARIANT";
  const slot = ensureZoneField(id),
    start = zoneGroupStarts[slot] ?? 0,
    end = zoneGroupEnds[slot] ?? 0;
  if (zoneGroupSorted[slot] === 1) {
    let low = start,
      high = end - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const current = zoneEntryKeys[mid];
      if (current === undefined) throw "DATE_TIME_ZONE_ENTRY_INVARIANT";
      if (current === key) return zoneTextByEntry(mid);
      if (current < key) low = mid + 1;
      else high = mid - 1;
    }
    return undefined;
  }
  for (let i = start; i < end; i++) {
    if (zoneEntryKeys[i] === key) return zoneTextByEntry(i);
  }
  return undefined;
}
/** CLDR naming identity is separate from the provider's public IANA identity. */
export function dateTimeZoneCanonicalName(zone: string): string | undefined {
  return localeTableValue(dateTimeZoneAliases(), numberFormatLocaleKey(zone));
}
export function dateTimeZoneMetazone(
  zone: string,
  epochSecond: number,
): string | undefined {
  if (!Number.isFinite(epochSecond)) return undefined;
  const canonical = dateTimeZoneCanonicalName(zone);
  if (canonical === undefined) return undefined;
  const history = localeTableValue(dateTimeZoneHistories(), canonical);
  if (history === undefined) return undefined;
  for (const period of history.split(";")) {
    if (period === undefined) throw "DATE_TIME_ZONE_HISTORY_INVARIANT";
    const fields = period.split(","),
      name = fields[0],
      from = fields[1],
      to = fields[2];
    if (name === undefined || from === undefined || to === undefined)
      throw "DATE_TIME_ZONE_PERIOD_INVARIANT";
    if (
      (from === "" || epochSecond >= Number(from)) &&
      (to === "" || epochSecond < Number(to))
    )
      return name;
  }
  return undefined;
}
export function dateTimeZoneReference(
  metazone: string,
  region: string,
): string | undefined {
  return (
    localeTableValue(dateTimeZoneReferences(), metazone + "." + region) ??
    localeTableValue(dateTimeZoneReferences(), metazone + ".001")
  );
}
export function dateTimeZoneTerritory(zone: string): string | undefined {
  const canonical = dateTimeZoneCanonicalName(zone);
  return canonical === undefined
    ? undefined
    : localeTableValue(dateTimeZoneTerritories(), canonical);
}
export function dateTimeZonePrimary(region: string): string | undefined {
  return localeTableValue(dateTimeZonePrimaryZones(), region);
}
/** Exact midnight/noon points precede inclusive-start, exclusive-end ranges. */
export function dateTimeDayPeriod(
  profile: DateTimeZoneProfile,
  second: number,
): string | undefined {
  if (!Number.isFinite(second) || second < 0 || second >= 86400)
    return undefined;
  let interval: string | undefined;
  for (const rule of profile.dayPeriods.split(";")) {
    if (rule === undefined) throw "DATE_TIME_DAY_PERIOD_RULE_INVARIANT";
    const fields = rule.split(","),
      name = fields[0],
      at = fields[1],
      from = fields[2],
      before = fields[3];
    if (
      name === undefined ||
      at === undefined ||
      from === undefined ||
      before === undefined
    )
      throw "DATE_TIME_DAY_PERIOD_FIELD_INVARIANT";
    if (at !== "") {
      if (second === Number(at) * 60) return name;
      continue;
    }
    const start = Number(from) * 60,
      end = Number(before) * 60;
    if (
      start < end
        ? second >= start && second < end
        : second >= start || second < end
    )
      interval = name;
  }
  return interval;
}
