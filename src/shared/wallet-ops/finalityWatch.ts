// How long a wallet screen keeps asking where a sent transaction stands. Finality can arrive about 14.4 minutes
// after inclusion (rounds of 424 s on the public networks), so the watch reads every 4 s for the first minute,
// then every 10 s, and gives up only after 30 minutes. When it gives up with the transaction unsettled the screen
// says so (`WATCH_STOPPED_TEXT`) and offers to check again: a screen that goes quiet must never look as if it
// were still checking.

import { isSettled } from './pqSend.ts';
import type { TxState } from './pqSend.ts';

/** The wait between two reads in the first minute, in milliseconds. */
export const WATCH_FAST_MS = 4_000;
/** How long the short wait is kept. */
export const WATCH_FAST_WINDOW_MS = 60_000;
/** The wait between two reads after that. */
export const WATCH_SLOW_MS = 10_000;
/** How long one watch lasts: more than twice the worst case between inclusion and finality. */
export const WATCH_LIMIT_MS = 30 * 60_000;

/** What the screen says when the watch ended with the transaction not final. */
export const WATCH_STOPPED_TEXT = 'Stopped checking.';
/** Where to look next: the wallet's own list of what happened. */
export const WATCH_STOPPED_HINT = 'Open Activity to see where this stands.';
/** The button that starts the watch again. */
export const WATCH_AGAIN_TEXT = 'Check again';

/** The wait before the next read when the watch has waited `waitedMs` so far, or null when the watch is over. */
export function nextWatchDelay(waitedMs: number): number | null {
  if (waitedMs >= WATCH_LIMIT_MS) return null;
  return waitedMs < WATCH_FAST_WINDOW_MS ? WATCH_FAST_MS : WATCH_SLOW_MS;
}

export type FinalityWatch = {
  /** Reads where the transaction stands; a failed read is tried again at the next turn. */
  readonly read: () => Promise<TxState>;
  /** Each state that was read. Not called after `stop`. */
  readonly onState: (state: TxState) => void;
  /** The limit was reached with the transaction unsettled. Not called after `stop`. */
  readonly onStopped: () => void;
};

/** Starts a watch: the first read is at once. Returns the function that ends it. */
export function watchFinality(watch: FinalityWatch): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waited = 0;
  const tick = async (): Promise<void> => {
    let state: TxState | null = null;
    try { state = await watch.read(); if (!stopped) watch.onState(state); } catch { /* the next read tries again */ }
    if (stopped || (state !== null && isSettled(state))) return;
    const delay = nextWatchDelay(waited);
    if (delay === null) { watch.onStopped(); return; }
    waited += delay;
    timer = setTimeout(() => void tick(), delay);
  };
  void tick();
  return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); };
}
