import assert from "node:assert/strict";
import { test } from "node:test";
import * as calendar from "../src/chrono/gregorian-calendar/index.ts";

test("Gregorian conversion covers a complete 400-year leap cycle", () => {
  const days = new Set<number>();
  // Full coverage of representative leap, non-leap, century, and 400-year years.
  for (const year of [1900, 1901, 1904, 1999, 2000, 2001, 2024, 2100]) {
    const start = Math.floor(Date.UTC(year, 0, 1) / 86400000);
    const end = Math.floor(Date.UTC(year + 1, 0, 1) / 86400000);
    for (let d = start; d < end; d++) days.add(d);
  }
  // Every leap-day and year boundary across all 400 years of the cycle.
  for (let year = 1900; year < 2300; year++) {
    const feb27 = Math.floor(Date.UTC(year, 1, 27) / 86400000);
    for (let offset = 0; offset < 5; offset++) days.add(feb27 + offset);
    const dec30 = Math.floor(Date.UTC(year, 11, 30) / 86400000);
    for (let offset = 0; offset < 4; offset++) days.add(dec30 + offset);
  }
  // Coprime stride (19) across the entire 146,097-day 400-year cycle.
  for (let epochDay = -25567; epochDay < -25567 + 146097; epochDay += 19)
    days.add(epochDay);
  for (const epochDay of days) {
    const reference = new Date(epochDay * 86400000);
    const expected = {
      year: reference.getUTCFullYear(),
      month: reference.getUTCMonth() + 1,
      day: reference.getUTCDate(),
    };
    assert.deepEqual(calendar.gregorianFromEpochDay(epochDay), expected);
    assert.equal(
      calendar.epochDayFromGregorian(
        expected.year,
        expected.month,
        expected.day,
      ),
      epochDay,
    );
  }
});

test("Gregorian conversion covers negative years, epoch and Date limits", () => {
  for (const epochDay of [
    -100000000, -99999999, -719529, -719528, -719527, -1, 0, 1, 11016,
    100000000,
  ]) {
    const reference = new Date(epochDay * 86400000);
    const expected = {
      year: reference.getUTCFullYear(),
      month: reference.getUTCMonth() + 1,
      day: reference.getUTCDate(),
    };
    assert.deepEqual(calendar.gregorianFromEpochDay(epochDay), expected);
    assert.equal(
      calendar.epochDayFromGregorian(
        expected.year,
        expected.month,
        expected.day,
      ),
      epochDay,
    );
  }
  for (const epochDay of [-100000001, 100000001]) {
    const date = calendar.gregorianFromEpochDay(epochDay)!;
    assert.equal(
      calendar.epochDayFromGregorian(date.year, date.month, date.day),
      epochDay,
    );
  }
});

test("Gregorian helpers reject invalid dates without normalizing them", () => {
  for (const year of [-400, 0, 1600, 2000])
    assert.equal(calendar.daysInGregorianMonth(year, 2), 29);
  for (const year of [-100, 1900, 2001, 2100])
    assert.equal(calendar.daysInGregorianMonth(year, 2), 28);
  for (const [year, month, day] of [
    [1900, 2, 29],
    [2000, 2, 30],
    [2024, 0, 1],
    [2024, 13, 1],
    [2024, 1, 0],
    [2024, 1, 1.5],
    [NaN, 1, 1],
    [Infinity, 1, 1],
    [300000, 1, 1],
  ])
    assert.equal(
      calendar.epochDayFromGregorian(year!, month!, day!),
      undefined,
    );
  for (const day of [NaN, Infinity, -Infinity, 0.5, -100000002, 100000002])
    assert.equal(calendar.gregorianFromEpochDay(day), undefined);
});

test("ISO week dates agree across a Gregorian 400-year cycle", () => {
  assert.equal(typeof calendar.isoWeekFromEpochDay, "function");
  const days = new Set<number>();
  // Every ISO week-year boundary (Dec 27..Jan 5) and leap-day boundary across 400 years.
  for (let year = 1970; year < 2370; year++) {
    const feb27 = Math.floor(Date.UTC(year, 1, 27) / 86400000);
    for (let offset = 0; offset < 4; offset++) days.add(feb27 + offset);
    const dec27 = Math.floor(Date.UTC(year, 11, 27) / 86400000);
    for (let offset = 0; offset < 10; offset++) days.add(dec27 + offset);
  }
  // Coprime stride (23) across all 146,097 days.
  for (let day = 0; day < 146097; day += 23) days.add(day);
  for (const day of days) {
    const date = new Date(day * 86400000);
    const weekday = ((date.getUTCDay() + 6) % 7) + 1;
    date.setUTCDate(date.getUTCDate() + 4 - weekday);
    const year = date.getUTCFullYear();
    const first = new Date(0);
    first.setUTCFullYear(year, 0, 1);
    first.setUTCHours(0, 0, 0, 0);
    const week = Math.ceil(
      ((date.getTime() - first.getTime()) / 86400000 + 1) / 7,
    );
    assert.deepEqual(calendar.isoWeekFromEpochDay(day), {
      year,
      week,
      weekday,
    });
  }
});

test("ISO week years handle boundaries, negative years and the calendar limits", () => {
  for (const [year, month, day, weekYear, week] of [
    [2016, 1, 1, 2015, 53],
    [2021, 1, 1, 2020, 53],
    [2019, 12, 30, 2020, 1],
    [2000, 1, 1, 1999, 52],
  ]) {
    const epoch = calendar.epochDayFromGregorian(year!, month!, day!)!;
    const value = calendar.isoWeekFromEpochDay(epoch)!;
    assert.equal(value.year, weekYear);
    assert.equal(value.week, week);
  }
  for (const day of [
    -100000001, -100000000, -719528, -1, 0, 100000000, 100000001,
  ]) {
    const shifted = day < 0 ? day + 146097 : day - 146097;
    const a = calendar.isoWeekFromEpochDay(day)!,
      b = calendar.isoWeekFromEpochDay(shifted)!;
    assert.equal(a.week, b.week);
    assert.equal(a.weekday, b.weekday);
    assert.equal(a.year - b.year, day < 0 ? -400 : 400);
  }
  for (const value of [NaN, Infinity, -Infinity, 0.5, 100000002, -100000002])
    assert.equal(calendar.isoWeekFromEpochDay(value), undefined);
});

test("dateUtc matches ECMAScript Date.UTC across normal, 2-digit, overflow, and invalid inputs", () => {
  const cases: readonly (readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ])[] = [
    [1970, 0, 1, 0, 0, 0, 0],
    [2025, 0, 1, 0, 0, 0, 0],
    [2024, 1, 29, 12, 34, 56, 789],
    [0, 0, 1, 0, 0, 0, 0],
    [99, 11, 31, 23, 59, 59, 999],
    [-1, 0, 1, 0, 0, 0, 0],
    [2025, 14, 32, 25, 70, 80, 1500],
    [2025, -3, 0, -2, -5, -10, -20],
    [275760, 8, 13, 0, 0, 0, 0],
    [275760, 8, 13, 0, 0, 0, 1],
    [-271821, 3, 20, 0, 0, 0, 0],
    [-271821, 3, 20, 0, 0, 0, -1],
    [NaN, 0, 1, 0, 0, 0, 0],
    [2025, Infinity, 1, 0, 0, 0, 0],
  ];
  for (const args of cases) {
    const actual = calendar.dateUtc(...args);
    const expected = Date.UTC(...args);
    assert.ok(
      Object.is(actual, expected),
      `dateUtc(${args.join(", ")}) => ${actual}, expected ${expected}`,
    );
  }
});
