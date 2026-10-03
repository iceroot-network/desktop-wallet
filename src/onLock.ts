// What the open flows ask of the inactivity lock (lifecycle.ts, step 4) beyond the keys it releases.
// Desktop only: App.tsx reads it when the lock runs. The lock releases every key whatever a flow
// asks; a flow asks only what happens to its screen.

import { useLayoutEffect, useRef } from "react";

/**
 * "keep": a transaction that was submitted and waits for its result or shows it, or a record that
 * was signed. The lock leaves the screen as it is, so the outcome is never lost; signing again from
 * there asks for the key, as after any lock.
 */
export type OnLock = "keep";

const asked = new Map<object, OnLock>();

/** Whether an open flow asks the lock for `onLock` now. */
export function askedOnLock(onLock: OnLock): boolean {
  for (const value of asked.values()) if (value === onLock) return true;
  return false;
}

/**
 * Asks the lock for `onLock` while the calling component is mounted, or for nothing with null. It
 * is set in a layout effect, so the lock never runs between a render and what it asks. The returned
 * function sets it at once, for a step the next render would come too late for, such as a
 * transaction going to the network.
 */
export function useOnLock(onLock: OnLock | null): (now: OnLock | null) => void {
  const owner = useRef({}).current;
  const set = (now: OnLock | null) => { if (now) asked.set(owner, now); else asked.delete(owner); };
  useLayoutEffect(() => {
    set(onLock);
    return () => set(null);
  }, [onLock]);
  return set;
}
