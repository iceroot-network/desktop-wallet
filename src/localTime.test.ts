import { afterAll, beforeAll, expect, test } from "vitest";
import { localTimeMs, toLocalInput } from "./localTime";

// The device's time zone is what the field means, so each case runs in a zone with a daylight-saving change.
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
const was = env["TZ"];
beforeAll(() => { env["TZ"] = "America/New_York"; });
afterAll(() => { if (was === undefined) delete env["TZ"]; else env["TZ"] = was; });

test("an ordinary local time is the instant it names, and reads back as itself", () => {
  const ms = localTimeMs("2026-06-01T12:00");
  expect(new Date(ms).toISOString()).toBe("2026-06-01T16:00:00.000Z");
  expect(toLocalInput(ms)).toBe("2026-06-01T12:00");
  expect(new Date(localTimeMs("2026-12-11T09:30")).toISOString()).toBe("2026-12-11T14:30:00.000Z");
});

test("a local time the clocks skip is refused, not moved to another", () => {
  // 2026-03-08, 02:00 to 03:00 does not exist in New York.
  expect(() => localTimeMs("2026-03-08T02:30")).toThrow(/does not exist/);
  expect(() => localTimeMs("2026-03-08T01:59")).not.toThrow();
  expect(() => localTimeMs("2026-03-08T03:00")).not.toThrow();
});

test("a local time that happens twice is refused, not read as its first occurrence", () => {
  // 2026-11-01, 01:00 to 02:00 happens twice in New York.
  expect(() => localTimeMs("2026-11-01T01:30")).toThrow(/happens twice/);
  expect(() => localTimeMs("2026-11-01T00:59")).not.toThrow();
  expect(() => localTimeMs("2026-11-01T02:00")).not.toThrow();
});

test("an empty or malformed field is not a time", () => {
  for (const text of ["", "tomorrow", "2026-13-40T99:99"]) expect(() => localTimeMs(text), text).toThrow(/Choose a date and time/);
});
