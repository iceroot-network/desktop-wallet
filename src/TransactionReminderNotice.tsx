import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { EarlierResult, ReminderView, TransactionReminders } from "./transactionReminders";
import "./transaction-notice.css";

const previous = "An earlier transaction may still go through. Check Activity before continuing.";
const failed = "Could not verify the earlier transaction. Check again before continuing.";
const checking = "Checking earlier transactions…";
const messages = {
  loading: checking,
  unchecked: previous,
  checking,
  busy: "A payment is still being submitted. Wait for the result before sending again.",
  "read-error": "Could not read the saved transaction status. Check again before continuing.",
  "write-error": "The wallet could not save the transaction status. This attempt was not sent. Please try again.",
  "update-error": "The saved status could not be updated. Check Activity before trying again.",
};

function status(row: EarlierResult) {
  switch (row.kind) {
    case "missing": return previous;
    case "pending": return "An earlier transaction is waiting for a block. Check again before continuing.";
    case "incomplete": return "The check is incomplete. Check older transactions before continuing.";
    case "included": return row.height && Number.isSafeInteger(row.height) && row.height > 0
      ? `An earlier transaction is in block ${row.height}. No new transaction was sent.`
      : failed;
    default: return failed;
  }
}

const noSubscription = () => () => {};
function useView(gate?: TransactionReminders) {
  return useSyncExternalStore(gate?.subscribe ?? noSubscription, () => gate?.view);
}

/** Restore once per session, including when the form and review live in different panels. */
export function useReminderProtection(gate: TransactionReminders | undefined, form: string) {
  const view = useView(gate);
  useLayoutEffect(() => {
    if (!gate) return;
    void gate.open();
    return () => gate.invalidate();
  }, [gate]);
  useLayoutEffect(() => { gate?.formChanged(form); }, [gate, form]);
  return !!view && view.phase !== "idle" &&
    !(view.phase === "checked" && view.rows.length > 0 && view.rows.every(row => row.kind === "included"));
}

export function ReminderRetention({ affected }: { affected: boolean }) {
  if (!affected) return null;
  return <p className="transaction-notice" role="status">
    Deleting a wallet does not cancel a transaction. This profile will keep the address, network and transaction ID encrypted. Checks stop until you import the wallet into this profile again.
  </p>;
}

type NoticeProps = {
  readonly gate?: TransactionReminders;
  readonly stage: "details" | "review" | "retry" | "sent";
  readonly form: string;
  readonly privateMode?: boolean;
  readonly disabled?: boolean;
  readonly ready?: boolean;
  readonly onActivity?: () => void;
  readonly onReview?: () => void;
};

export function TransactionReminderNotice({ gate, stage, form, privateMode, disabled, ready = true, onActivity, onReview }: NoticeProps) {
  const view = useView(gate);
  const panel = useRef<HTMLDivElement>(null);
  const [accepted, setAccepted] = useState<ReminderView | null>(null);
  const details = stage === "details";
  const phase = view?.phase;
  const error = phase === "write-error" || phase === "read-error" || phase === "update-error" || phase === "busy";
  const waiting = phase === "loading" || phase === "checking";

  useLayoutEffect(() => { setAccepted(null); }, [gate, view, stage, form]);
  useLayoutEffect(() => {
    if (error || (details && phase === "checked")) panel.current?.focus();
  }, [details, view, error, phase]);

  if (!gate || !view || !phase || (!error && (stage === "retry" || stage === "sent"))) return null;
  if (phase === "idle" && details) return null;
  const allow = details && view.canContinue && onReview;
  const recheck = details && !waiting && (phase !== "checked" || view.rows.some(row => row.kind !== "included"));
  function review() {
    if (!gate || !ready || disabled || !allow || accepted !== view) return;
    setAccepted(null);
    if (gate.acknowledge(form)) onReview?.();
  }

  return <div className="transaction-notice" tabIndex={-1} ref={panel}>
    <div role={error ? "alert" : "status"} aria-live={error ? "assertive" : "polite"} aria-atomic="true">
      {phase !== "idle" && phase !== "checked" && <p><strong>{messages[phase]}</strong></p>}
      {view.rows.length > 0 && <ol>{view.rows.map((row, index) => <li key={index}>
        <strong>{status(row)}</strong>
        {!privateMode && row.id && <code>{row.id}</code>}
      </li>)}</ol>}
      {stage === "review" && <p>Older wallet versions may not open this profile while a transaction reminder is saved.</p>}
    </div>
    {details && !waiting && <div className="transaction-notice-controls">
      {onActivity && <button type="button" className="button button-secondary" disabled={disabled} onClick={onActivity}>Activity</button>}
      {recheck && <button type="button" className="button button-secondary" disabled={disabled} onClick={() => void gate.checkAgain()}>Check again</button>}
      {view.canReadOlder && <button type="button" className="button button-secondary" disabled={disabled} onClick={() => void gate.checkAgain(true)}>Check older transactions</button>}
    </div>}
    {allow && <>
      <label><input type="checkbox" disabled={disabled} checked={accepted === view} onChange={event => setAccepted(event.target.checked ? view : null)} />
        <span>{view.rows.length > 1
          ? "I checked each earlier transaction and understand that sending again could repeat a payment or action."
          : "I checked Activity and understand that sending again could repeat a payment or action."}</span>
      </label>
      <button type="button" className="button button-primary" disabled={disabled || !ready || accepted !== view} onClick={review}>Review new transaction</button>
    </>}
  </div>;
}
