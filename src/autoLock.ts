// The auto-lock period: how long the wallet waits without a pointer or key press before it
// releases every open key (lifecycle.ts, `startInactivityLock`). One period serves the device. The
// lock starts before any profile opens, so the period lives in this webview's localStorage, next to
// the sidebar's display preferences (App.tsx), and never in a profile's metadata.
//
// A stored value is used only when it is exactly one of the offered periods; a missing, unreadable
// or other value gives the default. No period turns the lock off.

/** The periods the holder can choose, in minutes. */
export const LOCK_MINUTES = [1, 5, 15, 30] as const;
export type LockMinutes = (typeof LOCK_MINUTES)[number];

/** The period when none is stored, or the stored one cannot be used. */
export const DEFAULT_LOCK_MINUTES: LockMinutes = 5;

const lockMinutesKey = "iceroot.wallet.preview.lock-minutes";

/** The offered period that `text` names exactly ("1", "5", "15" or "30"), or null. */
export function parseLockMinutes(text: string | null): LockMinutes | null {
  return LOCK_MINUTES.find(minutes => String(minutes) === text) ?? null;
}

/** The period stored on this device, or the default. */
export function readLockMinutes(): LockMinutes {
  try { return parseLockMinutes(window.localStorage.getItem(lockMinutesKey)) ?? DEFAULT_LOCK_MINUTES; }
  catch { return DEFAULT_LOCK_MINUTES; }
}

/** Stores the period on this device; false when the device did not store it. */
export function writeLockMinutes(minutes: LockMinutes): boolean {
  try { window.localStorage.setItem(lockMinutesKey, String(minutes)); return true; }
  catch { return false; }
}

/** The period in milliseconds, for the timer. */
export function lockMs(minutes: LockMinutes): number {
  return minutes * 60_000;
}

/** Each period in words, for sentences that name it. */
export const LOCK_PERIOD_WORDS: Readonly<Record<LockMinutes, string>> = { 1: "one minute", 5: "five minutes", 15: "fifteen minutes", 30: "thirty minutes" };
