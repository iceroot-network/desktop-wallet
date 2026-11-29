// A stand-in for "a key is open", for the tests of the lock: the wallet holds no key in the page any more (the native
// plugin does), so a test that needs `anyOpen()` to be true holds one here. `lockAll()` drops every held key, as the
// lock drops the real ones, and the check is registered once with keys.ts like the native keys' check is.

import { registerOpenCheck, subscribeLocks } from "../keys";

const held = new Set<string>();

// Registered when this module loads, so that a lock drops the held keys before any listener a test adds hears it, as the
// lock drops the real keys before it calls its listeners.
registerOpenCheck(() => held.size > 0);
subscribeLocks(() => { held.clear(); });

/** Holds a key for `walletId` until the next lock; returns an object whose `released` turns true when the lock drops it. */
export function holdKey(walletId: string): { readonly released: boolean } {
  held.add(walletId);
  return { get released() { return !held.has(walletId); } };
}

/** Whether a key is held for `walletId`. */
export function isHeld(walletId: string): boolean {
  return held.has(walletId);
}
