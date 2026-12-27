// What the sections of the Validator page share: the read hook, the status lines and the formatters. Every read goes
// through one queue (validatorReads.ts), so a section that is not open reads nothing.

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Network, ValidatorInactivity } from "./chainTypes";
import { formatCalendarTime, type CalendarMode } from "./calendar";
import { errorText } from "./network";
import { blocksBehind } from "./validatorFigures";
import { isBusy, isNotFound, type ReadQueue, type Stamp } from "./validatorReads";
import { formatAmount } from "./walletData";

/** Describe automatic resignations without assuming a validator is forging or eligible to revoke. */
export function InactivityNotice({ details }: { details: ValidatorInactivity }) {
  return <div className="flow-note validator-banner" role="note">
    <p>The network temporarily resigned this validator for inactivity.</p>
    <dl className="flow-facts">
      <div><dt>Last inactive round</dt><dd>{details.lastRound}</dd></div>
      {details.earliestRevoke !== null && <div><dt>Earliest block to revoke</dt><dd>{details.earliestRevoke}</dd></div>}
    </dl>
    <p>Revocation still depends on the network’s other checks.</p>
  </div>;
}

/** Reuse the wallet refresh so a retry checks the network identity and the accounts as well. */
export function DirectoryError({ retry }: { retry?: () => Promise<void> }) {
  const [pending, setPending] = useState(false);
  async function reload() {
    if (!retry || pending) return;
    setPending(true);
    try {
      await retry();
    } finally {
      setPending(false);
    }
  }
  return <div className="error-banner" role="alert">
    <span>Could not load all validators. Check your connection and try again.</span>
    {retry && <button type="button" className="button button-secondary" disabled={pending} aria-busy={pending} onClick={reload}>Retry</button>}
  </div>;
}

export type ReadState<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "error"; readonly message: string; readonly notFound: boolean; readonly busy: boolean };

/** The words of a failed read. A busy indexer is named as such; an unknown validator says so. */
export function failure(error: unknown, what: string): { message: string; notFound: boolean; busy: boolean } {
  if (isNotFound(error)) return { message: "The indexer has not seen this validator yet.", notFound: true, busy: false };
  if (isBusy(error)) return { message: "The indexer is busy. Try again in a moment.", notFound: false, busy: true };
  // The shared reader's own error class is another class than the desktop's: read it by its fields.
  if (typeof error === "object" && error !== null && (error as { name?: unknown }).name === "ChainError" && (error as { code?: unknown }).code === "bad-answer") return { message: `${what}: the node's answer was not in the form this wallet reads.`, notFound: false, busy: false };
  return { message: errorText(error, what), notFound: false, busy: false };
}

/**
 * Reads when the identity changes or Retry is pressed. Refreshes received during a read are coalesced
 * into one follow-up read so the last update is always fetched.
 */
export function useRead<T>(load: () => Promise<T>, identity: string, refresh: unknown, what: string) {
  const [state, setState] = useState<ReadState<T>>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const active = useRef<{ cancelled: boolean; running: boolean; refresh: unknown } | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const request = { cancelled: false, running: false, refresh: undefined as unknown };
    active.current = request;
    setState({ status: "loading" });
    return () => { request.cancelled = true; };
  }, [identity, attempt]);

  useEffect(() => {
    const request = active.current!;
    request.refresh = refresh;
    setRefreshing(true);
    if (request.running) return;

    const read = async () => {
      const requested = request.refresh;
      request.running = true;
      try {
        const data = await loadRef.current();
        if (!request.cancelled) setState({ status: "ready", data });
      } catch (error) {
        if (!request.cancelled) setState({ status: "error", ...failure(error, what) });
      }
      if (request.cancelled) return;
      if (!Object.is(requested, request.refresh)) {
        void read();
      } else {
        request.running = false;
        setRefreshing(false);
      }
    };
    void read();
  }, [identity, attempt, refresh, what]);
  return { state, refreshing, retry: () => setAttempt(value => value + 1) };
}

/** Whether the queue is waiting to repeat a busy read. */
export function useQueueBusy(queue: ReadQueue): boolean {
  return useSyncExternalStore(listener => queue.subscribe(listener), () => queue.busy);
}

/** The line a section shows while it reads or after it failed; null when the data is there. */
export function ReadStatus({ state, retry, reading, busyNow }: { state: ReadState<unknown>; retry: () => void; reading: string; busyNow?: boolean }): ReactNode {
  if (state.status === "loading") return <p role="status" className="flow-note">{busyNow ? "The indexer is busy. Trying again." : reading}</p>;
  if (state.status === "error") return <p role="alert" className={state.notFound ? "flow-note" : "flow-error"}>{state.message} {!state.notFound && <button type="button" className="text-link" onClick={retry}>Retry</button>}</p>;
  return null;
}

/** "Read at block N", and when the indexer is more than two blocks behind the app, how far. */
export function ReadAt({ stamp, appHeight, calendar }: { stamp: Stamp; appHeight: bigint; calendar?: CalendarMode }): ReactNode {
  const behind = blocksBehind(stamp.height, appHeight);
  return <p className="flow-note validator-stamp">Read at block {stamp.height} · {formatCalendarTime(stamp.timeMs, calendar)}{behind !== null && <> · The indexer is {String(behind)} blocks behind.</>}</p>;
}

export const HIDDEN = "••••";

/** An amount of the network's coin, or dots in privacy mode. */
export function money(net: Network, units: bigint, privacy: boolean): string {
  return privacy ? HIDDEN : formatAmount(net, units);
}

/** Seconds as whole days and hours: 90000 is "1 day 1 hour". */
export function durationText(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const part = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"}`;
  if (days === 0 && hours === 0) return seconds === 0 ? "0 hours" : "less than an hour";
  return [days > 0 ? part(days, "day") : "", hours > 0 ? part(hours, "hour") : ""].filter(Boolean).join(" ");
}

/** A short form of a long address: its first and last characters. The whole address is the text of the full cell. */
export function shortAddress(address: string): string {
  return address.length > 20 ? `${address.slice(0, 10)}…${address.slice(-6)}` : address;
}
