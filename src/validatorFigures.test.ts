import { expect, test } from "vitest";
import { UTC_DAY_MS, basisPointsText, blocksBehind, daysBetween, ppmText, reliabilityReasonText, rewardsActive, seatText, sumUnits, utcDayLabel, utcDayStart } from "./validatorFigures";

test("parts per million are cut to two decimals by integer division, never rounded up", () => {
  expect(ppmText(999_500)).toBe("99.95%");
  expect(ppmText(1_000_000)).toBe("100.00%");
  expect(ppmText(999_999)).toBe("99.99%");
  expect(ppmText(318_984)).toBe("31.89%");
  expect(ppmText(0)).toBe("0.00%");
  expect(ppmText(99)).toBe("0.00%");
  expect(ppmText(100)).toBe("0.01%");
  expect(ppmText(-1)).toBe("");
  expect(ppmText(1.5)).toBe("");
});

test("basis points are a percentage without needless zeros", () => {
  expect(basisPointsText(500)).toBe("5%");
  expect(basisPointsText(525)).toBe("5.25%");
  expect(basisPointsText(250)).toBe("2.5%");
  expect(basisPointsText(5)).toBe("0.05%");
  expect(basisPointsText(0)).toBe("0%");
  expect(basisPointsText(10_000)).toBe("100%");
});

test("the reasons a production figure is absent are told in words", () => {
  expect(reliabilityReasonText("insufficient_history")).toBe("Shown after 7 days on a seat.");
  expect(reliabilityReasonText("no_slots")).toBe("No slots in this window.");
  expect(reliabilityReasonText(undefined)).toBe("No figure for this window.");
});

test("a UTC day starts at 00:00 UTC and days are listed newest first", () => {
  const noon = Date.UTC(2026, 11, 11, 12, 30, 5);
  expect(utcDayStart(noon)).toBe(Date.UTC(2026, 11, 11));
  expect(utcDayStart(Date.UTC(2026, 11, 11))).toBe(Date.UTC(2026, 11, 11));
  expect(utcDayStart(Date.UTC(2026, 11, 11) - 1)).toBe(Date.UTC(2026, 11, 10));
  expect(utcDayLabel(Date.UTC(2026, 11, 11))).toBe("2026-12-11");
  const days = daysBetween(Date.UTC(2026, 11, 9, 23), noon);
  expect(days.map(day => utcDayLabel(day.start))).toEqual(["2026-12-11", "2026-12-10", "2026-12-09"]);
  expect(days[0]).toEqual({ start: Date.UTC(2026, 11, 11), end: Date.UTC(2026, 11, 11) + UTC_DAY_MS - 1 });
  expect(daysBetween(noon, noon)).toHaveLength(1);
});

test("amounts are summed exactly as bigint, beyond what a double holds", () => {
  const big = 9_007_199_254_740_993_000_000_000_000_000n;
  expect(sumUnits([big, 1n, 2n])).toBe(big + 3n);
  expect(sumUnits([])).toBe(0n);
});

test("the indexer is reported behind only when it lags the app by more than two blocks", () => {
  expect(blocksBehind(100, 102n)).toBeNull();
  expect(blocksBehind(100, 103n)).toBe(3n);
  expect(blocksBehind(100, 99n)).toBeNull();
});

test("rewards are active when any tier pays", () => {
  expect(rewardsActive([0n, 0n])).toBe(false);
  expect(rewardsActive([])).toBe(false);
  expect(rewardsActive([0n, 1_800_000_000_000_000_000n])).toBe(true);
});

test("the seat is worded as the finality answer states it", () => {
  const base = { seated: true, seatedRank: 1, eligible: true, jailedUntilRound: null, withheldUntilRound: null, change: null } as const;
  expect(seatText(base)).toBe("Holds a seat");
  expect(seatText({ ...base, seated: false })).toBe("Holds no seat");
  expect(seatText({ ...base, jailedUntilRound: 40, withheldUntilRound: 44 })).toBe("Holds a seat. Jailed until round 40 (rewards withheld until round 44)");
  expect(seatText({ ...base, change: "leaving" })).toBe("Holds a seat. Leaving the seat set");
  expect(seatText({ ...base, seated: false, change: "entering" })).toBe("Holds no seat. Entering the seat set");
});
