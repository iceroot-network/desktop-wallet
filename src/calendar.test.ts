// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_CALENDAR_MODE,
  IFC_MONTHS,
  calendarTooltip,
  formatCalendarDate,
  formatCalendarTime,
  gregorianToIfc,
  isLeapYear,
  parseCalendarMode,
  readCalendarMode,
  writeCalendarMode,
} from "./calendar";
import { DEVICE_SETTINGS } from "./deviceSettings";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("classic Cotsworth IFC calendar conversion", () => {
  test("leap year century rules (1900, 2000, 2026, 2028, 2100)", () => {
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(isLeapYear(2026)).toBe(false);
    expect(isLeapYear(2028)).toBe(true);
    expect(isLeapYear(2100)).toBe(false);
  });

  test("key dates in common year 2026", () => {
    expect(formatCalendarDate("2026-01-01T00:00:00Z", "ifc")).toBe("2026-Jan-01");
    expect(formatCalendarDate("2026-06-17T00:00:00Z", "ifc")).toBe("2026-Jun-28");
    expect(formatCalendarDate("2026-06-18T00:00:00Z", "ifc")).toBe("2026-Sol-01");
    expect(formatCalendarTime("2026-12-11T18:00:00Z", "ifc")).toBe("2026-Dec-09 18:00:00 UTC");
    expect(formatCalendarTime("2026-12-11T18:00:00Z", "iso")).toBe("2026-12-11 18:00:00 UTC");
    expect(formatCalendarDate("2026-12-30T00:00:00Z", "ifc")).toBe("2026-Dec-28");
    expect(formatCalendarDate("2026-12-31T23:59:59Z", "ifc")).toBe("2026 Year Day");
    expect(formatCalendarTime("2026-12-31T23:59:59Z", "ifc")).toBe("2026 Year Day 23:59:59 UTC");
  });

  test("key dates in leap year 2028 (Leap Day on Jun 17, Sol 1 on Jun 18, Year Day on Dec 31)", () => {
    expect(formatCalendarDate("2028-06-16T00:00:00Z", "ifc")).toBe("2028-Jun-28");
    expect(formatCalendarDate("2028-06-17T12:34:56Z", "ifc")).toBe("2028 Leap Day");
    expect(formatCalendarTime("2028-06-17T12:34:56Z", "ifc")).toBe("2028 Leap Day 12:34:56 UTC");
    expect(formatCalendarDate("2028-06-18T00:00:00Z", "ifc")).toBe("2028-Sol-01");
    expect(formatCalendarDate("2028-12-30T00:00:00Z", "ifc")).toBe("2028-Dec-28");
    expect(formatCalendarDate("2028-12-31T00:00:00Z", "ifc")).toBe("2028 Year Day");
    expect(formatCalendarTime("2028-12-31T00:00:00Z", "ifc")).toBe("2028 Year Day 00:00:00 UTC");
  });

  test("century boundary years (1900, 2000, 2100)", () => {
    expect(formatCalendarDate("1900-06-17T00:00:00Z", "ifc")).toBe("1900-Jun-28");
    expect(formatCalendarDate("2000-06-17T00:00:00Z", "ifc")).toBe("2000 Leap Day");
    expect(formatCalendarDate("2100-06-17T00:00:00Z", "ifc")).toBe("2100-Jun-28");
  });

  test("full 365-day (2026) and 366-day (2028) sweep produces exact 13x28 months + intercalary days", () => {
    for (const [year, expectedTotal, expectedLeapDays] of [
      [2026, 365, 0],
      [2028, 366, 1],
    ] as const) {
      const seen = new Set<string>();
      let leapDays = 0;
      let yearDays = 0;
      for (let i = 0; i < expectedTotal; i++) {
        const d = new Date(Date.UTC(year, 0, 1 + i));
        const ifc = gregorianToIfc(d);
        if (ifc.kind === "leap-day") leapDays++;
        else if (ifc.kind === "year-day") yearDays++;
        else {
          expect(ifc.monthIndex).toBeGreaterThanOrEqual(0);
          expect(ifc.monthIndex).toBeLessThan(13);
          expect(ifc.month).toBe(IFC_MONTHS[ifc.monthIndex]);
          expect(ifc.day).toBeGreaterThanOrEqual(1);
          expect(ifc.day).toBeLessThanOrEqual(28);
        }
        seen.add(formatCalendarDate(d, "ifc"));
      }
      expect(seen.size).toBe(expectedTotal);
      expect(leapDays).toBe(expectedLeapDays);
      expect(yearDays).toBe(1);
    }
  });

  test("handles invalid inputs and tooltips cleanly", () => {
    expect(formatCalendarDate(null, "iso")).toBe("—");
    expect(formatCalendarDate(undefined, "ifc")).toBe("—");
    expect(formatCalendarDate("", "ifc")).toBe("—");
    expect(formatCalendarDate("not-a-date", "ifc")).toBe("—");
    expect(formatCalendarTime(Number.NaN, "ifc")).toBe("—");
    expect(formatCalendarTime(Number.POSITIVE_INFINITY, "iso")).toBe("—");

    expect(calendarTooltip("2026-12-11T18:00:00Z", "iso", "time")).toBeUndefined();
    expect(calendarTooltip("2026-12-11T18:00:00Z", "ifc", "time")).toBe("2026-12-11 18:00:00 UTC");
    expect(calendarTooltip("2026-12-11T18:00:00Z", "ifc", "date")).toBe("2026-12-11");
    expect(calendarTooltip("bad", "ifc", "time")).toBeUndefined();
  });

  test("persistence reads, writes, validates, and falls back safely", () => {
    expect(DEFAULT_CALENDAR_MODE).toBe("iso");
    expect(readCalendarMode()).toBe("iso");
    expect(parseCalendarMode("ifc")).toBe("ifc");
    expect(parseCalendarMode("iso")).toBe("iso");
    expect(parseCalendarMode("other")).toBeNull();

    expect(writeCalendarMode("ifc")).toBe(true);
    expect(window.localStorage.getItem(DEVICE_SETTINGS.calendar)).toBe("ifc");
    expect(readCalendarMode()).toBe("ifc");

    window.localStorage.setItem(DEVICE_SETTINGS.calendar, "bogus");
    expect(readCalendarMode()).toBe("iso");

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    expect(readCalendarMode()).toBe("iso");
    expect(writeCalendarMode("ifc")).toBe(false);
  });
});
