import { localeTableValue } from "./locale-canonicalization.ts";
import {
  lookupNumberFormatLocale,
  numberFormatLocaleKey,
} from "./number-format-profile.ts";
import { lookupListFormatLocale, type ListFormatter } from "./list-format.ts";
import {
  unitFormatLocaleRows,
  unitFormatProfiles,
  unitFormatFields,
  unitFormatStrings,
} from "./unit-format-data.ts";
/** Row ids of a locale's three unit-format field groups. Fixed fields rather
 * than a list keep this record free of collection types in the core surface. */
export interface UnitFormatProfile {
  readonly locale: string;
  readonly units: string;
  readonly digital: string;
  readonly lists: string;
}
export interface UnitDigitalFormat {
  readonly hourMinuteSeparator: string;
  readonly minuteSecondSeparator: string;
  readonly twoDigitHours: boolean;
}
export function createUnitFormatProfile(
  locale: string,
): UnitFormatProfile | undefined {
  const matched = lookupNumberFormatLocale(locale);
  if (matched === undefined) return undefined;
  const id = localeTableValue(
      unitFormatLocaleRows,
      numberFormatLocaleKey(matched),
    ),
    profile =
      id === undefined ? undefined : localeTableValue(unitFormatProfiles, id);
  if (profile === undefined) return undefined;
  const groups = profile.split(","),
    units = groups[0],
    digital = groups[1],
    lists = groups[2];
  if (
    groups.length !== 3 ||
    units === undefined ||
    digital === undefined ||
    lists === undefined
  )
    throw "UNIT_FORMAT_PROFILE_SHAPE_INVARIANT";
  return { locale: matched, units, digital, lists };
}
const parsedUnitFields = new Map<string, Map<string, string>>();

function unitFieldMap(id: string): Map<string, string> {
  const cached = parsedUnitFields.get(id);
  if (cached !== undefined) return cached;
  const row = localeTableValue(unitFormatFields, id);
  if (row === undefined) throw "UNIT_FORMAT_PROFILE_INVARIANT";
  const map = new Map<string, string>();
  if (row !== "") {
    let pos = 0;
    const len = row.length;
    while (pos <= len) {
      let comma = row.indexOf(",", pos);
      if (comma === -1) comma = len;
      const split = row.indexOf(":", pos);
      if (split !== -1 && split < comma) {
        const entryKey = row.slice(pos, split);
        if (!map.has(entryKey)) {
          const result = localeTableValue(
            unitFormatStrings,
            row.slice(split + 1, comma),
          );
          if (result === undefined) throw "UNIT_FORMAT_TEXT_INVARIANT";
          map.set(entryKey, result);
        }
      }
      if (comma === len) break;
      pos = comma + 1;
    }
  }
  parsedUnitFields.set(id, map);
  return map;
}

function value(
  profile: UnitFormatProfile,
  group: number,
  key: string,
): string | undefined {
  const id =
    group === 0 ? profile.units : group === 1 ? profile.digital : profile.lists;
  return unitFieldMap(id).get(key);
}
export function unitFormatPattern(
  profile: UnitFormatProfile,
  width: string,
  unit: string,
  category: string,
): string | undefined {
  return (
    value(profile, 0, width + "." + unit + "." + category) ??
    value(profile, 0, width + "." + unit + ".other")
  );
}
export function unitFormatDigital(
  profile: UnitFormatProfile,
  system: string,
): UnitDigitalFormat | undefined {
  const hourMinuteSeparator = value(profile, 1, system + ".hm"),
    minuteSecondSeparator = value(profile, 1, system + ".ms"),
    hours = value(profile, 1, system + ".hh");
  return hourMinuteSeparator === undefined ||
    minuteSecondSeparator === undefined ||
    hours === undefined
    ? undefined
    : {
        hourMinuteSeparator,
        minuteSecondSeparator,
        twoDigitHours: hours === "1",
      };
}
export function createDurationListFormatter(
  profile: UnitFormatProfile,
  width: string,
): ListFormatter | undefined {
  if (width !== "long" && width !== "short" && width !== "narrow")
    return undefined;
  const pair = value(profile, 2, width + ".2"),
    start = value(profile, 2, width + ".start"),
    middle = value(profile, 2, width + ".middle"),
    end = value(profile, 2, width + ".end");
  if (
    pair === undefined ||
    start === undefined ||
    middle === undefined ||
    end === undefined
  )
    return undefined;
  // The shared list renderer uses this key only for contextual Spanish/Hebrew
  // rules; the actual inherited patterns come from this complete profile.
  return {
    locale: lookupListFormatLocale(profile.locale) ?? "en",
    type: "unit",
    style: width,
    pair,
    start,
    middle,
    end,
  };
}

/** The complete family required by DurationFormat and its internal NumberFormat
 * calls. Other public measurement units retain their existing availability. */
export function isTimeUnitIdentifier(unit: string): boolean {
  return "|year|month|week|day|hour|minute|second|millisecond|microsecond|nanosecond|".includes(
    "|" + unit + "|",
  );
}
