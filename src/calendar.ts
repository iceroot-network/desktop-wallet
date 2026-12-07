import { readSetting, writeSetting } from "./deviceSettings";

/** Display calendar mode for timestamps and dates across the wallet UI. */
export type CalendarMode = "iso" | "ifc";

export const DEFAULT_CALENDAR_MODE: CalendarMode = "iso";

/** The thirteen 28-day months of the classic Cotsworth International Fixed Calendar. */
export const IFC_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Sol",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Fixed weekdays of the classic Cotsworth International Fixed Calendar (Sunday-start). */
export const IFC_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export type IfcDate =
  | {
      readonly kind: "regular";
      readonly year: number;
      readonly doy: number;
      readonly leap: boolean;
      readonly monthIndex: number;
      readonly month: (typeof IFC_MONTHS)[number];
      readonly day: number;
      readonly weekday: (typeof IFC_WEEKDAYS)[number];
    }
  | {
      readonly kind: "leap-day";
      readonly year: number;
      readonly doy: number;
      readonly leap: boolean;
      readonly monthIndex: null;
      readonly month: null;
      readonly day: null;
      readonly weekday: null;
    }
  | {
      readonly kind: "year-day";
      readonly year: number;
      readonly doy: number;
      readonly leap: boolean;
      readonly monthIndex: null;
      readonly month: null;
      readonly day: null;
      readonly weekday: null;
    };

/** Gregorian leap year rule (divisible by 4, except centuries not divisible by 400). */
export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return n < 0 ? `-${String(-n).padStart(4, "0")}` : String(n).padStart(4, "0");
}

/** Parses a Date, epoch millisecond number, or ISO string into a valid UTC Date, or null. */
export function parseTimestamp(input: Date | number | string | null | undefined): Date | null {
  if (input === null || input === undefined) return null;
  if (input instanceof Date) return Number.isFinite(input.getTime()) ? input : null;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    const d = new Date(input);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const d = new Date(trimmed);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  return null;
}

/** 1-based UTC day of year (1..365, or 1..366 in a leap year). */
export function dayOfYearUtc(date: Date): number {
  const year = date.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const current = Date.UTC(year, date.getUTCMonth(), date.getUTCDate());
  return Math.round((current - start) / 86_400_000) + 1;
}

/** Converts a UTC Date to its classic Cotsworth International Fixed Calendar representation. */
export function gregorianToIfc(date: Date): IfcDate {
  const year = date.getUTCFullYear();
  const leap = isLeapYear(year);
  const doy = dayOfYearUtc(date);
  const totalDays = leap ? 366 : 365;

  if (leap && doy === 169) {
    return { kind: "leap-day", year, doy, leap, monthIndex: null, month: null, day: null, weekday: null };
  }
  if (doy === totalDays) {
    return { kind: "year-day", year, doy, leap, monthIndex: null, month: null, day: null, weekday: null };
  }

  const adjusted = leap && doy > 169 ? doy - 1 : doy;
  const monthIndex = Math.floor((adjusted - 1) / 28);
  const day = ((adjusted - 1) % 28) + 1;
  const weekday = IFC_WEEKDAYS[(day - 1) % 7];
  return {
    kind: "regular",
    year,
    doy,
    leap,
    monthIndex,
    month: IFC_MONTHS[monthIndex],
    day,
    weekday,
  };
}

function formatUtcHms(date: Date): string {
  return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())} UTC`;
}

/** Formats a UTC date in ISO (`YYYY-MM-DD`) or classic Cotsworth IFC (`YYYY-Mon-DD` / `YYYY Leap Day` / `YYYY Year Day`). */
export function formatCalendarDate(
  input: Date | number | string | null | undefined,
  mode: CalendarMode = DEFAULT_CALENDAR_MODE,
): string {
  const date = parseTimestamp(input);
  if (!date) return "—";
  if (mode === "iso") {
    return `${pad4(date.getUTCFullYear())}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
  }
  const ifc = gregorianToIfc(date);
  if (ifc.kind === "leap-day") return `${pad4(ifc.year)} Leap Day`;
  if (ifc.kind === "year-day") return `${pad4(ifc.year)} Year Day`;
  return `${pad4(ifc.year)}-${ifc.month}-${pad2(ifc.day)}`;
}

/** Formats a UTC timestamp with `HH:MM:SS UTC` in ISO or classic Cotsworth IFC. */
export function formatCalendarTime(
  input: Date | number | string | null | undefined,
  mode: CalendarMode = DEFAULT_CALENDAR_MODE,
): string {
  const date = parseTimestamp(input);
  if (!date) return "—";
  return `${formatCalendarDate(date, mode)} ${formatUtcHms(date)}`;
}

/** Returns canonical ISO-8601 UTC hover text when displaying in IFC mode, or undefined in ISO mode. */
export function calendarTooltip(
  input: Date | number | string | null | undefined,
  mode: CalendarMode,
  kind: "date" | "time" = "time",
): string | undefined {
  if (mode !== "ifc") return undefined;
  const date = parseTimestamp(input);
  if (!date) return undefined;
  return kind === "date" ? formatCalendarDate(date, "iso") : formatCalendarTime(date, "iso");
}

/** Parses a stored calendar preference string. */
export function parseCalendarMode(value: string | null | undefined): CalendarMode | null {
  if (value === "iso" || value === "ifc") return value;
  return null;
}

/** Reads this device's calendar display preference, falling back to ISO when unset or unreadable. */
export function readCalendarMode(): CalendarMode {
  try {
    return parseCalendarMode(readSetting("calendar")) ?? DEFAULT_CALENDAR_MODE;
  } catch {
    return DEFAULT_CALENDAR_MODE;
  }
}

/** Writes this device's calendar display preference. Returns false when storage cannot be written. */
export function writeCalendarMode(mode: CalendarMode): boolean {
  try {
    writeSetting("calendar", mode);
    return true;
  } catch {
    return false;
  }
}
