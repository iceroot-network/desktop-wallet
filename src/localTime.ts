// A local date and time typed into a datetime-local field, as the instant it means.
//
// `new Date("2026-03-08T02:30")` quietly moves a time that does not exist (the hour clocks skip when daylight-saving
// time starts) to a different one, and takes the first of a time that happens twice (when it ends). A time lock is
// final and cannot be taken back, so neither is guessed here: the holder is asked for another time, and the review
// then shows the exact UTC time that was meant.

const FIELD = /^(\d{4,6})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const HOUR_MS = 3_600_000;

/** The text a datetime-local field holds for the instant `ms`, in the device's time zone. */
export function toLocalInput(ms: number): string {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/**
 * The instant, in milliseconds, of the local time `when` ("YYYY-MM-DDTHH:mm"). Throws with a sentence when the field
 * is empty or not a date, when the local time does not exist, or when it happens twice.
 */
export function localTimeMs(when: string): number {
  const match = FIELD.exec(when);
  const ms = match ? new Date(when).getTime() : Number.NaN;
  if (!Number.isFinite(ms)) throw new Error("Choose a date and time.");
  // A time that exists reads back as itself; a skipped one has moved.
  if (toLocalInput(ms) !== when) throw new Error("That local time does not exist: the clocks skip it when daylight-saving time starts. Choose a time before or after it.");
  // A repeated time also reads back as itself an hour (or the shift's size) earlier or later.
  for (const shift of [HOUR_MS / 2, HOUR_MS, 2 * HOUR_MS]) {
    if (toLocalInput(ms - shift) === when || toLocalInput(ms + shift) === when) throw new Error("That local time happens twice: the clocks go back when daylight-saving time ends. Choose a time before or after it.");
  }
  return ms;
}
