// What the open flows ask of the inactivity lock (lifecycle.ts, step 4) beyond the keys it releases.
// Desktop only: App.tsx reads it when the lock runs. The lock releases every key whatever a flow
// asks; a flow asks only what happens to its screen. App.tsx also follows "keep"
// (`subscribeOnLock`): such a screen stays while a failed read waits for its identity check.

import { useLayoutEffect, useRef } from "react";

/**
 * - "close": a flow that holds a recovery phrase or a password, or one that signs and has not
 *   submitted yet. The lock closes it, which drops what it holds, and says so.
 * - "keep": a transaction that was submitted and waits for its result or shows it, or a record that
 *   was signed. The lock leaves the screen as it is, so the outcome is never lost; signing again
 *   from there asks for the key, as after any lock.
 *
 * - "stay": a transaction form that holds no secret in the page (addresses, amounts, a memo) and has
 *   not signed. The lock releases every key as always but leaves the screen where it is: the flow
 *   drops whatever the plugin held for it (a review), keeps what the holder typed, and says that the
 *   wallet is locked and asks for its password to continue. It is still a flow that may hold a
 *   keystore's text, so a deletion is refused while it is open, as for "close".
 *
 * A screen that asks nothing holds no secret: with no key open, the lock leaves it as it is.
 */
export type OnLock = "close" | "keep" | "stay";

const asked = new Map<object, OnLock>();
const listeners = new Set<() => void>();

/** Whether an open flow asks the lock for `onLock` now. */
export function askedOnLock(onLock: OnLock): boolean {
  for (const value of asked.values()) if (value === onLock) return true;
  return false;
}

/** Calls `listener` after every change of what the open flows ask; returns the function that stops it. */
export function subscribeOnLock(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Asks the lock for `onLock` while the calling component is mounted, or for nothing with null. It
 * is set in a layout effect, so the lock never runs between a render and what it asks. The returned
 * function sets it at once, for a step the next render would come too late for, such as a
 * transaction going to the network. It asks nothing once the component unmounted: a step that ends
 * after its flow closed, such as a submission the node answers later, would otherwise leave a
 * request that no cleanup removes.
 */
export function useOnLock(onLock: OnLock | null): (now: OnLock | null) => void {
  const owner = useRef({}).current;
  // True from the layout effect until its cleanup.
  const mounted = useRef(false);
  const set = (now: OnLock | null) => {
    const before = asked.get(owner);
    if (now && mounted.current) asked.set(owner, now); else asked.delete(owner);
    if (asked.get(owner) !== before) for (const listener of listeners) listener();
  };
  useLayoutEffect(() => {
    mounted.current = true;
    set(onLock);
    return () => { mounted.current = false; set(null); };
  }, [onLock]);
  return set;
}
