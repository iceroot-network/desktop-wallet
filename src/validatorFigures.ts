// The figures of the Validator page in words: integer arithmetic only. No amount or ratio here passes through a
// floating-point number; a percentage is cut from parts per million or basis points by integer division, never rounded up.

import type { SeatState } from "./validatorReads";

/** The length of one UTC day in milliseconds. */
export const UTC_DAY_MS = 86_400_000;

const pad2 = (value: number) => String(value).padStart(2, "0");

/** Parts per million as a percentage with two decimals, cut off: 999500 is "99.95%". */
export function ppmText(ppm: number): string {
  if (!Number.isSafeInteger(ppm) || ppm < 0) return "";
  const hundredths = Math.floor(ppm / 100);
  return `${Math.floor(hundredths / 100)}.${pad2(hundredths % 100)}%`;
}

/** Basis points as a percentage without needless zeros: 500 is "5%", 525 is "5.25%". */
export function basisPointsText(basisPoints: number): string {
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0) return "";
  const fraction = basisPoints % 100;
  return `${Math.floor(basisPoints / 100)}${fraction === 0 ? "" : `.${pad2(fraction).replace(/0$/, "")}`}%`;
}

/** Why the indexer shows no production figure for a window. */
export function reliabilityReasonText(reason: string | undefined): string {
  if (reason === "insufficient_history") return "Shown after 7 days on a seat.";
  if (reason === "no_slots") return "No slots in this window.";
  return "No figure for this window.";
}

/** The start of the UTC day that holds `ms`. */
export function utcDayStart(ms: number): number {
  return ms - (((ms % UTC_DAY_MS) + UTC_DAY_MS) % UTC_DAY_MS);
}

/** The UTC date of a day start as ISO text, such as "2026-12-11". */
export function utcDayLabel(dayStart: number): string {
  const date = new Date(dayStart);
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** One UTC day as a closed range of milliseconds, as the indexer's `min_time_ms` and `max_time_ms` take it. */
export type DayRange = { readonly start: number; readonly end: number };

/** Count both endpoint days without materializing the registration history. */
export function utcDayCount(fromMs: number, toMs: number): number {
  return Math.max(0, (utcDayStart(toMs) - utcDayStart(fromMs)) / UTC_DAY_MS + 1);
}

/** The UTC days from the one that holds `fromMs` to the one that holds `toMs`, newest first. */
export function daysBetween(fromMs: number, toMs: number): DayRange[] {
  const days: DayRange[] = [];
  for (let start = utcDayStart(toMs); start >= utcDayStart(fromMs); start -= UTC_DAY_MS) days.push({ start, end: start + UTC_DAY_MS - 1 });
  return days;
}

/** How many blocks the indexer is behind the app, when it is more than two; null otherwise. */
export function blocksBehind(answerHeight: number, appHeight: bigint | number): bigint | null {
  const behind = BigInt(appHeight) - BigInt(answerHeight);
  return behind > 2n ? behind : null;
}

/** The sum of a list of amounts, exact. */
export function sumUnits(values: readonly bigint[]): bigint {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}

/** The reward tiers of the network's configuration: whether any block reward is paid at all. */
export function rewardsActive(tiers: readonly bigint[]): boolean {
  return tiers.some(tier => tier > 0n);
}

/** A round's seat as the wording of the page. */
export function seatText(seat: SeatState, waiting = false): string {
  const parts: string[] = [seat.seated ? "Holds a seat" : waiting ? "Waiting for a seat" : "Holds no seat"];
  if (seat.jailedUntilRound !== null) parts.push(`Jailed until round ${seat.jailedUntilRound}${seat.withheldUntilRound === null ? "" : ` (rewards withheld until round ${seat.withheldUntilRound})`}`);
  if (seat.change === "leaving") parts.push("Leaving the seat set");
  if (seat.change === "entering") parts.push("Entering the seat set");
  return parts.join(". ");
}
