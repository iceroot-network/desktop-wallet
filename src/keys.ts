// The session's lock: how many times the wallets were locked, who is told, and which keys are open.
//
// A wallet's key is made, held and used only by the native plugin (pqKeys.ts); the page holds no key and derives
// none. What this module keeps is the page's side of a lock: a counter a step that waited compares to learn that the
// wallets locked meanwhile (`lockCount`), the listeners a screen that shows a secret hides it by (`subscribeLocks`),
// and the checks of keys held elsewhere (`registerOpenCheck`), so that the lock button and the inactivity lock count
// them (`anyOpen`). `lockAll` is the page's own lock; the native lock is asked for by pqKeys.ts, which registers its
// check here.
//
// Also here: the wallet's rule for a password (`MIN_PASSWORD_CHARS`) and the canonical form of a tracked address
// (`watchAddress`), which needs no key.

import type { Network, ProfileSource } from "@iceroot-network/sdk";
import { addressProblem } from "./walletData";

/** The shortest password of a new keystore, in characters. The plugin enforces the same rule; this is the screens' copy of it. */
export const MIN_PASSWORD_CHARS = 12;

let locks = 0;
const lockListeners = new Set<() => void>();

/** Throws each of `errors` on a task of its own, where no caller waits for it. */
function throwLater(errors: readonly unknown[]): void {
  for (const error of errors) setTimeout(() => { throw error; }, 0);
}

/**
 * Counts a lock, then calls each listener of `subscribeLocks`. A listener that throws stops neither the others nor
 * the lock: `lockCount` has moved on whatever happens, and each error is thrown again on a task of its own, so
 * `lockAll` itself never throws and the caller's next steps run.
 */
export function lockAll(): void {
  locks += 1;
  const errors: unknown[] = [];
  for (const listener of [...lockListeners]) {
    try { listener(); } catch (error) { errors.push(error); }
  }
  throwLater(errors);
}

/**
 * Calls `listener` after every `lockAll`, once `lockCount` has moved on, and returns the function that stops it. A
 * screen that shows a secret hides it then, also when the lock leaves that screen open. A listener that throws
 * stops neither the others nor the lock.
 */
export function subscribeLocks(listener: () => void): () => void {
  lockListeners.add(listener);
  return () => { lockListeners.delete(listener); };
}

/** How many times `lockAll` ran: a step that waited compares it to tell that the wallets locked meanwhile. */
export function lockCount(): number {
  return locks;
}

const openChecks = new Set<() => boolean>();

/**
 * Adds a check of keys this module does not hold (the native post-quantum keys of pqKeys.ts), so that `anyOpen` and
 * the inactivity lock count them. Returns the function that removes it.
 */
export function registerOpenCheck(check: () => boolean): () => void {
  openChecks.add(check);
  return () => { openChecks.delete(check); };
}

/** Whether any key is open, for the lock button and the inactivity lock. */
export function anyOpen(): boolean {
  for (const check of openChecks) if (check()) return true;
  return false;
}

/**
 * The canonical form of an address of the connected network, for a watch-only wallet or a contact. Throws with a
 * sentence for text that is not an address of the network `source` is connected to.
 */
export function watchAddress(source: ProfileSource, text: string): string {
  const problem = addressProblem(source as Network, text);
  if (problem !== null) throw new Error(problem);
  return text.trim();
}
