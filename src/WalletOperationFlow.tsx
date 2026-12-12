import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { afterPaint } from "./afterPaint";
import { Flow } from "./Flow";
import { subscribeLocks } from "./keys";
import { useOnLock } from "./onLock";
import { PqError, pqErrorText } from "./pqKeys";
import { MAY_HAVE_BEEN_RECEIVED } from "./pqSentences";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { exactAmount, permissionRows, type OperationForm } from "./shared/wallet-ops/pqOperations";
import { stateText } from "./shared/wallet-ops/pqSend";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import { WatchStopped } from "./WatchStopped";
import { memoTooLong, type DraftRequest, type Review, type TransferSession } from "./shared/wallet-ops/transferSession";
import { operationMessage, safeText } from "./walletData";
import type { WalletOperations } from "./walletOperations";
import "./wallet-flows.css";

/** Shown on the details after a lock released the key while the form was open. */
const LOCKED_NOTICE = "The wallet is locked. Your details are kept. Review again to continue.";

const steps = [
  { id: "details", title: "Details" },
  { id: "review", title: "Review" },
  { id: "sent", title: "Result" },
];

export type OperationScreenProps = {
  privateMode?: boolean;
  operations: WalletOperations;
  walletName: string;
  onExit: () => void;
  onActivity: () => void;
  onChanged: () => void;
};

/**
 * A transaction of this app's own (the asset group, the locks, the swaps, the key and the validator operations): the
 * page builds the request from what was typed (`make` throws the sentence that names the wrong field), and `key` is
 * the one text of everything typed, so that a preview is signed only for the form it was made from.
 */
export type RequestForm = { readonly kind: "request"; readonly key: string; readonly make: () => DraftRequest };

type FlowProps = OperationScreenProps & {
  title: string; form: OperationForm | RequestForm; ready: boolean; children: ReactNode;
  /** The wallet's balance of the network's coin in base units, when the page read it: the review then states the balance after the fee and the debit. */
  balance?: bigint | null;
  /** What the result says in place of "N <coin> left the account" (a flow that moves no ROOT, a lock, a swap). */
  sentSummary?: (total: string) => string;
  /** The vote table supplies its own submit button and needs the full content width before review. */
  voteTable?: { reviewAddresses: ReactNode };
};

export function WalletOperationFlow(props: FlowProps) {
  const { operations, onChanged } = props;
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const nextId = useRef(0);
  const [active, setActive] = useState<{ id: number; session: TransferSession; signal: AbortSignal } | null>(null);
  // Set when a lock released the key while the form was open: the form stays and asks for the password.
  const [locked, setLocked] = useState(false);
  const [lockedWarning, setLockedWarning] = useState("");
  useLayoutEffect(() => {
    const open = () => {
      const id = ++nextId.current;
      const session = operations.session(() => changed.current());
      const controller = new AbortController();
      setActive({ id, session, signal: controller.signal });
      return { id, session, controller };
    };
    let current = open();
    // A lock drops the session (its review and signed transaction are wiped with the key) and starts a new
    // one on the details, so the page's form keeps what was typed. A sent transaction's outcome or an
    // active submit in flight stays so uncertainty is never erased.
    const lock = () => {
      const currentView = current.session.view;
      if (current.controller.signal.aborted || currentView.stage === "sent") return;
      if (currentView.stage === "review" && currentView.busy) return;
      const carryWarning = currentView.kept && currentView.unknown ? MAY_HAVE_BEEN_RECEIVED : "";
      current.controller.abort();
      void current.session.close();
      current = open();
      setLocked(true);
      setLockedWarning(carryWarning);
    };
    const unsubscribe = subscribeLocks(lock);
    return () => {
      unsubscribe();
      current.controller.abort();
      void current.session.close();
      setActive(null);
    };
  }, [operations]);
  return active && <OperationPane key={active.id} {...props} {...active} locked={locked} lockedWarning={lockedWarning} />;
}

/** What the receipt says was done with an amount, from the label the review gave it: a burn, an exit and a lock are not a transfer. */
function doneWord(label: string): string {
  switch (label) {
    case "BURN AMOUNT": return "burned";
    case "EXIT AMOUNT": return "taken out of this network";
    case "LOCKED AMOUNT": return "locked";
    default: return "sent";
  }
}

function OperationPane({ operations, walletName, title, form, ready, children, onExit, onActivity, session, signal, locked, lockedWarning, balance, privateMode, sentSummary, voteTable }: FlowProps & {
  session: TransferSession; signal: AbortSignal; locked: boolean; lockedWarning: string;
}) {
  const view = useSyncExternalStore(session.subscribe, () => session.view);
  const [opening, setOpening] = useState(false);
  const [legacyPasswordNeeded, setLegacyPasswordNeeded] = useState(false);
  const [message, setMessage] = useState(lockedWarning);
  const [copied, setCopied] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const starting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const sentAmount = useRef<{ readonly value: string; readonly symbol: string; readonly label: string } | undefined>(undefined);
  const busy = view.busy || opening;
  const stage = steps.findIndex(step => step.id === view.stage);
  const askNow = useOnLock(stage === 2 || view.kept || (stage === 1 && view.busy) ? "keep" : "stay");
  const permission = form.kind === "name-authorization";
  const { sent, permission: signedPermission } = view;
  if (view.review?.kind === "transaction") {
    const amount = view.review.details.amount;
    sentAmount.current = amount && !amount.native ? { value: amount.value, symbol: amount.symbol, label: amount.label } : undefined;
  } else if (view.stage === "details") {
    sentAmount.current = undefined;
  }
  const returnToDetails = () => { setMessage(""); void session.editDetails(); };

  async function prepare(event: FormEvent) {
    event.preventDefault();
    if (starting.current || busy || !ready) return;
    starting.current = true;
    setMessage("");
    try {
      operations.requireIdentity();
      if (!operations.isUnlocked()) {
        const entered = legacyPasswordNeeded ? (password.current?.value ?? "") : undefined;
        if (password.current) password.current.value = "";
        if (legacyPasswordNeeded && !entered) {
          throw new Error(`Enter the previous password of ${walletName} to update it to your profile password.`);
        }
        setOpening(true);
        await afterPaint();
        if (signal.aborted) return;
        try {
          await operations.unlock(() => !signal.aborted, entered);
        } catch (unlockError) {
          if (unlockError instanceof PqError && unlockError.code === "LegacyWalletPasswordRequired") {
            setLegacyPasswordNeeded(true);
          }
          throw unlockError;
        }
        setLegacyPasswordNeeded(false);
      }
      if (!signal.aborted) await (form.kind === "request" ? session.prepareRequest(form.key, form.make()) : session.prepareOperation(form));
    } catch (error) {
      if (!signal.aborted && mounted.current) setMessage(pqErrorText(error, "The wallet could not prepare this operation."));
    } finally {
      starting.current = false;
      if (mounted.current) setOpening(false);
    }
  }

  function confirm() {
    setMessage("");
    try {
      operations.requireIdentity();
      askNow("keep");
      if (view.kept) void session.resend();
      else void (form.kind === "request" ? session.confirmRequest(form.key) : session.confirmOperation(form));
    } catch (error) {
      askNow("stay");
      setMessage(pqErrorText(error, "The network could not be confirmed."));
    }
  }

  async function copyValue(value: string, message: string) {
    try { await navigator.clipboard.writeText(value); setCopied(message); }
    catch { setCopied(copy.copyUnavailable); }
  }

  const contents = <>
    {stage === 0 && <form onSubmit={prepare}>
      <fieldset className="flow-form transaction-fields" disabled={busy}>
        {!voteTable && <p className="flow-intro">From {walletName}</p>}
        {children}
        {locked && !operations.isUnlocked() && <p className="flow-note" role="status">{LOCKED_NOTICE}</p>}
        {legacyPasswordNeeded && !operations.isUnlocked() && <label className="field"><span>Previous password of {walletName}</span><input ref={password} type="password" autoComplete="off" required /><small>Enter this wallet’s previous password once to update it to your profile password.</small></label>}
        {!voteTable && <button className="button button-primary" type="submit" disabled={!ready}>{permission ? copy.reviewPermission : copy.reviewTransaction}</button>}
      </fieldset>
    </form>}
    {view.review && <fieldset className="flow-form transaction-fields" disabled={busy}>
      <OperationReview review={view.review} balance={privateMode ? null : balance ?? null} />
      {voteTable?.reviewAddresses}
      {view.kept
        ? <div className="flow-actions"><button className="button button-secondary" onClick={() => void session.cancelSend()}>{copy.doNotSend}</button><button className="button button-primary" onClick={confirm}>{copy.sendAgain}</button></div>
        : <div className="flow-actions"><button className="button button-secondary" onClick={returnToDetails}>{copy.edit}</button><button className="button button-primary" onClick={confirm}>{permission ? copy.signPermission : copy.signAndSend}</button></div>}
    </fieldset>}
    {sent && <div className="flow-result">
      <div role="status"><h3>{stateText(view.txState)}</h3><code>{sent.id}</code><p>{sentAmount.current ? `${sentAmount.current.value} ${safeText(sentAmount.current.symbol)} ${doneWord(sentAmount.current.label)}. Network fee: ${sent.total} ${sent.ticker}.` : sentSummary ? sentSummary(sent.total) : copy.totalPaid(sent.total, sent.ticker)}</p>
        {view.watchStopped && <WatchStopped onAgain={() => session.checkAgain()} />}
        {sent.after && sent.after.length > 0 && <dl className="flow-facts" aria-label="What the transaction made">{sent.after.map(row => <div key={row.label}><dt>{safeText(row.label)}</dt><dd>{row.mono ? <code>{safeText(row.value)}</code> : safeText(row.value)}{row.note && <small>{safeText(row.note)}</small>}</dd></div>)}</dl>}</div>
      <div className="flow-actions">
        <button className="button button-secondary" onClick={() => void copyValue(sent.id, copy.copiedId)}><Copy size={16} /> {copy.copyId}</button>
        <button className="button button-secondary" onClick={onActivity}>{copy.viewActivity}</button>
        <button className="button button-primary" onClick={onExit}>{copy.done}</button>
      </div>
    </div>}
    {signedPermission && <div className="flow-result">
      <h3>{copy.permissionSigned}</h3>
      <p>{copy.sharePermission}</p>
      <label className="field"><span>{copy.signedPermission}</span><textarea readOnly rows={5} value={signedPermission} /></label>
      <div className="flow-actions">
        <button className="button button-secondary" onClick={() => void copyValue(signedPermission, copy.copiedPermission)}><Copy size={16} /> {copy.copyPermission}</button>
        <button className="button button-primary" onClick={onExit}>{copy.done}</button>
      </div>
    </div>}
    {copied && <p role="status">{copied}</p>}
    {busy && <p role="status">{view.status || "Opening the wallet…"}</p>}
    {(message || view.error) && <p className="flow-error" role="alert">{operationMessage(message || view.error, privateMode)}</p>}
  </>;
  if (voteTable && stage === 0) return contents;
  return <Flow title={title} steps={steps} current={stage} outcome={stage === 2 ? "success" : undefined}
    onExit={busy ? undefined : onExit} exitLabel={stage === 2 ? copy.close : copy.cancel}
    onStep={stage === 1 && !busy && !view.kept ? returnToDetails : undefined}>{contents}</Flow>;
}

/**
 * A review row as the page shows it: an amount of base units is written in ROOT when the review states the amount
 * (a burn), and a single unit is not pluralised ("1 base unit").
 */
export function shownRow<Row extends { readonly label: string; readonly value: string }>(row: Row, amount?: { readonly value: string; readonly symbol: string }): Row {
  const units = /^(\d+) base units?$/.exec(row.value);
  if (!units) return row;
  if (amount && row.label === "Burned") return { ...row, value: `${amount.value} ${amount.symbol}` };
  return { ...row, value: `${units[1]} base ${units[1] === "1" ? "unit" : "units"}` };
}

function OperationReview({ review, balance }: { review: Review; balance: bigint | null }) {
  const transaction = review.kind === "transaction" ? review : null;
  const amount = transaction?.details.amount;
  const rows = (review.kind === "permission" ? permissionRows(review.preview) : review.details.rows).map(row => shownRow(row, amount));
  const ticker = nativeTicker(review.preview);
  const isNonRootAsset = Boolean(amount && !amount.native);
  return <div className="transfer-review">
    {amount && <div className="transfer-total"><span className="eyebrow">{amount.label}</span><strong>{amount.value} {safeText(amount.symbol)}</strong></div>}
    <p className="flow-intro">{copy.reviewIntro}</p>
    <dl className="flow-facts" aria-label={copy.reviewLabel}>
      <div><dt>Operation</dt><dd>{transaction?.details.title ?? copy.authorize}</dd></div>
      {transaction && <>
        <div><dt>Transaction id</dt><dd><code>{transaction.preview.id}</code></dd></div>
        <div><dt>From</dt><dd><code>{safeText(transaction.preview.sender)}</code></dd></div>
      </>}
      {rows.map(row => <div key={row.label}><dt>{safeText(row.label)}</dt><dd>{row.mono ? <code>{safeText(row.value)}</code> : safeText(row.value)}{row.note && <small>{safeText(row.note)}</small>}</dd></div>)}
      {transaction && <>
        <div><dt>Memo</dt><dd>{safeText(transaction.preview.memo) || "No memo"}</dd></div>
        <div><dt>Fee</dt><dd>{transaction.shown.fee} {ticker}
          {transaction.preview.kind === "name-register" && <small>Includes the name registration surcharge.</small>}
          {transaction.preview.kind === "name-claim" && <small>Includes the name claim surcharge.</small>}
        </dd></div>
        <div><dt>Nonce</dt><dd>{transaction.preview.nonce}</dd></div>
        <div><dt>{isNonRootAsset ? `Total ${ticker} leaving the account` : "Total leaving the account"}</dt><dd>{transaction.shown.total} {ticker}</dd></div>
        {balance !== null && balance >= transaction.details.rootDebit + BigInt(transaction.preview.fee) && <div><dt>{ticker} balance after</dt><dd>{exactAmount(balance - transaction.details.rootDebit - BigInt(transaction.preview.fee), 18)} {ticker}</dd></div>}
      </>}
      <div><dt>Network</dt><dd>{safeText(review.preview.network)} · chain {review.preview.chainId}</dd></div>
    </dl>
  </div>;
}

export function OperationMemo({ memo, onChange }: { memo: string; onChange: (value: string) => void }) {
  const id = useId();
  return <div className="field">
    <label htmlFor={id}>{copy.memo}</label>
    <textarea id={id} aria-describedby={`${id}-help`} aria-invalid={memoTooLong(memo) || undefined} value={memo} onChange={event => onChange(event.target.value)} rows={2} />
    <small id={`${id}-help`}>{copy.memoHelp(memo)}</small>
  </div>;
}
