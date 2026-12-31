import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { afterPaint } from "./afterPaint";
import type { AssetReview } from "./assetOps";
import { requireNoPending } from "./chainReads";
import { Flow } from "./Flow";
import { subscribeLocks } from "./keys";
import { useOnLock } from "./onLock";
import type { FillMax } from "./MaxAmount";
import { prepareAssetMax, type AssetMax } from "./maxTransfer";
import { PqError, pqErrorText } from "./pqKeys";
import type { TransferEntry } from "./pqSend";
import { keepUncertainty, MAY_HAVE_BEEN_RECEIVED, needsDifferentMember } from "./pqSentences";
import { LOOK_ALIKE_CONFIRM } from "./shared/wallet-ops/assetText";
import { bytes, walletCopy as copy } from "./shared/wallet-ops/copy";
import { nameExpiryProblem } from "./shared/wallet-ops/forms";
import { assetUnits, exactAmount, permissionRows, type OperationForm, type ReviewRow, type VoteEntry } from "./shared/wallet-ops/pqOperations";
import { stateText } from "./shared/wallet-ops/pqSend";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import { unchangedVoteMessage, VoteReview, type VoteContext } from "./VoteReview";
import { RecipientAddress, type RecipientNames } from "./recipientNames";
import { WatchStopped } from "./WatchStopped";
import { TransactionReminders } from "./transactionReminders";
import { TransactionReminderNotice, useReminderProtection } from "./TransactionReminderNotice";
import { memoTooLong, type Review, type Sent, type TransferSession } from "./shared/wallet-ops/transferSession";
import type { CheckedRequest } from "./requestGuards";
import { operationMessage, safeText } from "./walletData";
import type { WalletOperations } from "./walletOperations";
import "./wallet-flows.css";

/** Shown on the details after a lock released the key while the form was open. */
const LOCKED_NOTICE = "The wallet is locked. Your details are kept. Review again to continue.";
export const PERMISSION_EXPIRY = "Enter a whole block number after the next block, up to 4,294,967,295.";

const steps = [
  { id: "details", title: "Details" },
  { id: "review", title: "Review" },
  { id: "sent", title: "Result" },
];

export type OperationScreenProps = {
  privateMode?: boolean;
  /** Permit an interrupted flow to display its outcome while awaiting a new network read. */
  connectionPending?: boolean;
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
export type RequestForm = { readonly kind: "request"; readonly key: string; readonly make: (entries: readonly TransferEntry[]) => CheckedRequest };

function needsNativeBalance(form: OperationForm | RequestForm) {
  return form.kind === "burn" || form.kind === "name-register" || form.kind === "name-claim" || form.kind === "vote";
}

type FlowProps = OperationScreenProps & {
  permissionHeight?: bigint;
  title: string; form: OperationForm | RequestForm; ready: boolean;
  children: ReactNode | ((onMax: FillMax, busy: boolean, reminderBlocked: boolean) => ReactNode);
  assetMax?: AssetMax;
  assetFeeCheck?: (fee: bigint) => Promise<void>;
  recipientNames?: RecipientNames;
  /** The wallet's balance of the network's coin in base units, when the page read it: the review then states the balance after the fee and the debit. */
  balance?: bigint | null;
  /** What the result says in place of "N <coin> left the account" after inclusion. */
  sentSummary?: (total: string) => string;
  /** Optional extra action rendered on the sent receipt (for example, opening the newly created asset's authority view). */
  sentAction?: (sent: { readonly id: string; readonly after?: readonly ReviewRow[] }) => ReactNode;
  /** The vote table supplies its own submit button and needs the full content width before review. */
  voteTable?: VoteContext;
};

export function WalletOperationFlow(props: FlowProps) {
  const { operations, onChanged } = props;
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const vote = useRef(props.voteTable);
  vote.current = props.voteTable;
  const nextId = useRef(0);
  const [active, setActive] = useState<{ id: number; session: TransferSession; signal: AbortSignal } | null>(null);
  // Set when a lock released the key while the form was open: the form stays and asks for the password.
  const [locked, setLocked] = useState(false);
  const [lockedWarning, setLockedWarning] = useState("");
  useLayoutEffect(() => {
    const open = () => {
      const id = ++nextId.current;
      const session: TransferSession = operations.session(() => changed.current(), vote.current && (async validator => {
        const review = session.view.review;
        const names = review?.kind === "transaction" ? review.details.rows.map(row => row.label) : [];
        return vote.current!.refused(validator, names);
      }));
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

type Receipt = {
  readonly id: string;
  readonly amount?: AssetReview["amount"];
  readonly swap?: AssetReview["swap"];
};

function receiptText(sent: Sent, receipt: Receipt | undefined, waiting: boolean, summary: FlowProps["sentSummary"]): string {
  const { amount, swap } = receipt ?? {};
  if (swap) {
    const pay = safeText(swap.pay.summary);
    const receive = safeText(swap.receive.summary);
    const result = waiting ? `If included, you will pay ${pay} and receive ${receive}` : `You paid ${pay} and received ${receive}`;
    return `${result}. Network fee: ${sent.fee} ${sent.ticker}.`;
  }
  if (amount) {
    const shown = `${amount.value} ${safeText(amount.symbol)}`;
    const action = doneWord(amount.label);
    const result = waiting ? `If included, ${shown} will be ${action}` : `${shown} ${action}`;
    return `${result}. Network fee: ${sent.fee} ${sent.ticker}.`;
  }
  if (waiting) return `If included, ${sent.total} ${sent.ticker} will leave the account, fee included.`;
  return summary ? summary(sent.total) : copy.totalPaid(sent.total, sent.ticker);
}

function OperationPane({ operations, connectionPending, walletName, title, form, ready, children, assetMax, assetFeeCheck, recipientNames, onExit, onActivity, session, signal, locked, lockedWarning, balance, privateMode, sentSummary, sentAction, voteTable, permissionHeight }: FlowProps & {
  session: TransferSession; signal: AbortSignal; locked: boolean; lockedWarning: string;
}) {
  const view = useSyncExternalStore(session.subscribe, () => session.view);
  const [opening, setOpening] = useState(false);
  const [checkingMax, setCheckingMax] = useState(false);
  const [checkingBalance, setCheckingBalance] = useState(false);
  const verifyBalance = useRef<CheckedRequest["verifyBalance"]>(undefined);
  const [checkingVote, setCheckingVote] = useState(false);
  const [matchingVote, setMatchingVote] = useState<readonly VoteEntry[] | null>(null);
  const [checkingNames, setCheckingNames] = useState(false);
  const [legacyPasswordNeeded, setLegacyPasswordNeeded] = useState(false);
  const [message, setMessage] = useState(lockedWarning);
  const [copied, setCopied] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const starting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const reviewed = useRef<Receipt | undefined>(undefined);
  const busy = view.busy || opening || checkingVote || checkingMax || checkingBalance || checkingNames;
  const flagged = !!voteTable?.flagged.length;
  const signBlocked = flagged || !!voteTable?.refreshFailed || !!recipientNames?.blocked;
  // An asset on this review reads like the network's coin: the holder ticks that the asset ids were compared before signing.
  const lookAlike = view.review?.kind === "transaction" ? view.review.details.lookAlike : undefined;
  const [lookAlikeSeenFor, setLookAlikeSeenFor] = useState<string | null>(null);
  const reviewId = view.review?.kind === "transaction" ? view.review.preview.id : null;
  const lookAlikeOpen = lookAlike !== undefined && !view.kept && lookAlikeSeenFor !== reviewId;
  // Keep quotes and unchecked balance changes on Details, away from the signing controls.
  const stage = checkingMax ? 0 : steps.findIndex(step => step.id === view.stage);
  const askNow = useOnLock(stage === 2 || view.kept || (stage === 1 && view.busy) ? "keep" : "stay");
  const permission = form.kind === "name-authorization";
  const reminders = !permission && session.reminders instanceof TransactionReminders ? session.reminders : undefined;
  const details = form.kind === "request" ? form.key : JSON.stringify(form);
  const reminderBlocked = useReminderProtection(reminders, details);
  const { sent, permission: signedPermission } = view;
  // The session drops the review on submission. Retain only this transaction's display amounts.
  useLayoutEffect(() => {
    if (!checkingMax && view.review?.kind === "transaction") {
      const { amount, swap }: AssetReview = view.review.details;
      reviewed.current = { id: view.review.preview.id, amount: amount?.native ? undefined : amount, swap };
    } else if (view.stage === "details") {
      reviewed.current = undefined;
    }
  }, [checkingMax, view.review, view.stage]);
  const receipt = sent && reviewed.current?.id === sent.id ? reviewed.current : undefined;
  const returnToDetails = () => { setMessage(""); void session.editDetails(); };

  // Refresh in an isolated session so its temporary draft cannot replace
  // the active review, even if the network replies after the form changes.
  async function refreshMax(refresh: AbortSignal) {
    if (!assetMax || form.kind !== "asset-transfer" || busy || !operations.isUnlocked()) return;
    const temporary = operations.session(() => {});
    try {
      operations.requireIdentity();
      setMessage("");
      await prepareAssetMax(form, temporary, assetMax, "refresh", refresh);
    } catch (error) {
      if (signal.aborted || refresh.aborted || starting.current) return;
      assetMax.update(null, "");
      setMessage(pqErrorText(error, "The network fee could not be verified."));
    } finally {
      await temporary.close();
    }
  }

  const latestHeight = useRef(permissionHeight);
  useLayoutEffect(() => { latestHeight.current = permissionHeight; }, [permissionHeight]);

  async function checkPermission(claimant: string, expiry: number, reviewedNonce?: string) {
    setCheckingNames(true);
    const record = await operations.accountNonces();
    if (signal.aborted) return;
    operations.requireIdentity();
    requireNoPending(record, "Give the permission");
    if (reviewedNonce !== undefined && record.nonce.toString() !== reviewedNonce) {
      throw new Error("The holder’s account changed. Review the permission again.");
    }
    // Use the reviewed recipient on confirmation. Neither read is shared with an earlier review.
    const recipient = await operations.accountNonces(claimant).catch(() => null);
    if (signal.aborted) return;
    operations.requireIdentity();
    if (!recipient) throw new Error("Could not verify the new holder. Please try again.");
    if (recipient.nonce !== 0n) throw new Error("The new holder has already sent a transaction. Choose an account that has never sent one.");
    if (recipient.mempoolNonce !== 0n) throw new Error("The new holder has a pending transaction. Check the account again before giving permission.");
    // The claim needs a block before expiry. Either account read or the page may be newer.
    const height = Math.max(record.height, recipient.height, Number(latestHeight.current ?? 0n));
    if (!Number.isSafeInteger(height) || height < 0 || nameExpiryProblem(expiry, height)) throw new Error(PERMISSION_EXPIRY);
    setCheckingNames(false);
  }

  async function checkNativeBalance(debit: bigint, fee: bigint) {
    const available = await operations.balance().catch(() => null);
    if (signal.aborted) return;
    operations.requireIdentity();
    if (typeof available !== "bigint" || available < 0n) throw new Error("Could not verify the balance. Please try again.");
    if (available < debit + fee) {
      throw new Error(debit > 0n
        ? `There is not enough ${operations.ticker} to cover the amount and the network fee.`
        : `There is not enough ${operations.ticker} to cover the network fee.`);
    }
  }

  async function checkVoteChange(entries: readonly VoteEntry[]) {
    setCheckingVote(true);
    setMatchingVote(null);
    const { vote } = await operations.identity();
    if (signal.aborted) return false;
    operations.requireIdentity();
    if (!unchangedVoteMessage(entries, vote)) return true;
    setMatchingVote(vote);
    return false;
  }

  async function prepare(fillMax = false) {
    if (connectionPending || starting.current || busy || (!ready && !fillMax)) return;
    if (fillMax && (!assetMax || form.kind !== "asset-transfer")) return;
    starting.current = true;
    setMessage("");
    try {
      operations.requireIdentity();
      if (form.kind === "vote") {
        if (!await checkVoteChange(form.entries)) return;
        setCheckingVote(false);
      }
      if (voteTable) {
        setCheckingVote(true);
        await voteTable.recheck(signal);
        if (signal.aborted) return;
        setCheckingVote(false);
      }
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
      if (signal.aborted) return;
      if (permission) {
        await checkPermission(form.claimant.trim(), form.expiry);
        if (signal.aborted) return;
      }
      let draftForm = form;
      let requestEntries: readonly TransferEntry[] = [];
      if (recipientNames && !fillMax) {
        setCheckingNames(true);
        const entries = await recipientNames.prepare(() => !signal.aborted);
        if (signal.aborted) return;
        if (!entries) {
          if (assetMax?.quote) assetMax.update("refresh", "");
          return;
        }
        operations.requireIdentity();
        if (form.kind === "asset-transfer") draftForm = { ...form, entries };
        else requestEntries = entries;
        setCheckingNames(false);
      }
      if (draftForm.kind === "asset-transfer" && assetMax && (fillMax || assetMax.quote)) {
        setCheckingMax(true);
        const notice = await prepareAssetMax(draftForm, session, assetMax, fillMax, signal);
        if (!signal.aborted) setMessage(notice);
      } else if (draftForm.kind === "request") {
        const request = draftForm.make(requestEntries);
        verifyBalance.current = request.verifyBalance;
        await session.prepareRequest(draftForm.key, request);
      } else if (needsNativeBalance(draftForm)) {
        // The reviewed fee already includes any name surcharge. Only a burn also debits an amount.
        const debit = draftForm.kind === "burn" ? BigInt(assetUnits(draftForm.amount.trim(), 18)) : 0n;
        await session.prepareOperation(draftForm, fee => checkNativeBalance(debit, fee));
      } else {
        await session.prepareOperation(draftForm, draftForm.kind === "asset-transfer" ? assetFeeCheck : undefined);
      }
    } catch (error) {
      if (!signal.aborted && mounted.current) setMessage(pqErrorText(error, "The wallet could not prepare this operation."));
    } finally {
      starting.current = false;
      if (mounted.current) { setOpening(false); setCheckingVote(false); setCheckingMax(false); setCheckingNames(false); }
    }
  }

  async function checkVoteAgain() {
    if (!voteTable || starting.current || busy || view.kept) return;
    starting.current = true;
    setCheckingVote(true);
    try {
      await voteTable.recheck(signal);
    } finally {
      starting.current = false;
      if (!signal.aborted) setCheckingVote(false);
    }
  }

  async function confirm() {
    if (connectionPending || starting.current || busy || lookAlikeOpen || (view.kept ? flagged : signBlocked)) return;
    starting.current = true;
    setMessage("");
    try {
      operations.requireIdentity();
      if (!view.kept && voteTable) {
        setCheckingVote(true);
        const allowed = await voteTable.recheck(signal);
        if (signal.aborted || !allowed) return;
        operations.requireIdentity();
      }
      if (!view.kept && form.kind === "vote" && !await checkVoteChange(form.entries)) return;
      if (view.review?.kind === "permission") {
        await checkPermission(view.review.preview.claimant, view.review.preview.expiry, view.review.preview.holderNonce);
        if (signal.aborted) return;
      }
      if (!view.kept && view.review?.kind === "transaction" && needsNativeBalance(form)) {
        setCheckingBalance(true);
        await checkNativeBalance(view.review.details.rootDebit, BigInt(view.review.preview.fee));
        if (signal.aborted) return;
        setCheckingBalance(false);
      }
      if (!view.kept && form.kind === "request" && verifyBalance.current) {
        setCheckingBalance(true);
        await verifyBalance.current();
        if (signal.aborted) return;
        operations.requireIdentity();
        setCheckingBalance(false);
      }
      if (!view.kept && recipientNames) {
        setCheckingNames(true);
        const unchanged = await recipientNames.verify(() => !signal.aborted);
        if (signal.aborted) return;
        if (!unchanged) {
          if (assetMax?.quote) assetMax.update("refresh", "");
          return;
        }
        operations.requireIdentity();
      }
      askNow("keep");
      if (view.kept) void session.resend();
      else void (form.kind === "request" ? session.confirmRequest(form.key) : session.confirmOperation(form));
    } catch (error) {
      if (signal.aborted) return;
      askNow(view.kept ? "keep" : "stay");
      setMessage(pqErrorText(error, "The network could not be confirmed."));
    } finally {
      starting.current = false;
      if (!signal.aborted) { setCheckingNames(false); setCheckingVote(false); setCheckingBalance(false); }
    }
  }

  async function copyValue(value: string, message: string) {
    try { await navigator.clipboard.writeText(value); setCopied(message); }
    catch { setCopied(copy.copyUnavailable); }
  }

  // An earlier send of this wallet that got no answer may already be in the pool: until it is settled the details and the review say so,
  // as the Send page does. A permission signed off-chain sends nothing.
  const unsettled = view.unknown && !sent && !permission && (!reminders || view.kept);
  const unchanged = matchingVote && form.kind === "vote" ? unchangedVoteMessage(form.entries, matchingVote) : null;
  const shownMessage = keepUncertainty(message || unchanged || (view.error && !(flagged && view.kept) ? view.error : ""), unsettled);

  const contents = <>
    <TransactionReminderNotice gate={reminders} stage={view.kept ? "retry" : view.stage} form={details}
      privateMode={privateMode} disabled={busy || connectionPending} ready={ready}
      onActivity={onActivity} onReview={() => void prepare()} />
    {stage === 0 && <form onSubmit={event => { event.preventDefault(); if (!reminderBlocked) void prepare(); }}>
      <fieldset className="flow-form transaction-fields" disabled={busy || connectionPending}>
        {!voteTable && <p className="flow-intro">From {walletName}</p>}
        {!busy && recipientNames?.checking && recipientNames.listNotice && <p role="status">{recipientNames.listNotice}</p>}
        {typeof children === "function" ? children(refresh => void (refresh ? refreshMax(refresh) : prepare(true)), busy, reminderBlocked) : children}
        {locked && !operations.isUnlocked() && <p className="flow-note" role="status">{LOCKED_NOTICE}</p>}
        {legacyPasswordNeeded && !operations.isUnlocked() && <label className="field"><span>Previous password of {walletName}</span><input ref={password} type="password" autoComplete="off" required /><small>Enter this wallet’s previous password once to update it to your profile password.</small></label>}
        {!voteTable && <button className="button button-primary" type="submit" disabled={!ready || reminderBlocked}>{permission ? copy.reviewPermission : copy.reviewTransaction}</button>}
      </fieldset>
    </form>}
    {!checkingMax && view.review && <fieldset className="flow-form transaction-fields" disabled={busy}>
      {voteTable && view.review.kind === "transaction" && view.review.preview.kind === "vote" && view.review.details.rows.length > 0
        ? <VoteReview review={view.review} {...voteTable} checkAgain={checkVoteAgain} refusal={view.kept ? view.error : undefined}
            remove={async () => {
              if (view.kept) await session.cancelSend();
              else await session.editDetails();
              if (!signal.aborted) voteTable.remove();
            }} />
        : <OperationReview review={view.review} balance={privateMode || connectionPending ? null : balance ?? null} recipients={recipientNames?.reviewed} />}
      {!view.kept && recipientNames?.warning}
      {lookAlike !== undefined && !view.kept && <label className="operation-choice"><input type="checkbox" checked={!lookAlikeOpen} onChange={event => setLookAlikeSeenFor(event.target.checked ? reviewId : null)} /><span>{LOOK_ALIKE_CONFIRM}</span></label>}
      {view.kept && !view.unknown && view.review.kind === "transaction"
        && ["multisig-register", "second-key-register", "key-rotate"].includes(view.review.preview.kind) && needsDifferentMember(view.error)
        ? <div className="flow-actions"><button className="button button-primary" onClick={() => void session.cancelSend()}>
          {view.review.preview.kind === "multisig-register" ? "Edit members" : copy.edit}
        </button></div>
        : view.kept
        ? <div className="flow-actions"><button className="button button-secondary" onClick={() => void session.cancelSend()}>{copy.doNotSend}</button><button className="button button-primary" disabled={connectionPending || flagged} onClick={confirm}>{copy.sendAgain}</button></div>
        : <div className="flow-actions"><button className="button button-secondary" onClick={returnToDetails}>{copy.edit}</button><button className="button button-primary" disabled={connectionPending || signBlocked || lookAlikeOpen} onClick={confirm}>{permission ? copy.signPermission : copy.signAndSend}</button></div>}
    </fieldset>}
    {sent && <div className="flow-result">
      <div role="status"><h3>{stateText(view.txState)}</h3><code>{sent.id}</code>
        <p>{receiptText(sent, receipt, view.txState.kind === "waiting", sentSummary)}</p>
        {receipt?.swap && <dl className="flow-facts">
          {[receipt.swap.pay.row, receipt.swap.receive.row].map(row =>
            <div key={row.label}><dt>{row.label}</dt><dd>{safeText(row.note ?? "")}</dd></div>)}
        </dl>}
        {view.watchStopped && <WatchStopped onAgain={() => session.checkAgain()} />}
        {sent.after && sent.after.length > 0 && <dl className="flow-facts" aria-label="What the transaction made">{sent.after.map(row => <div key={row.label}><dt>{safeText(row.label)}</dt><dd>{row.mono ? <code>{safeText(row.value)}</code> : safeText(row.value)}{row.note && <small>{safeText(row.note)}</small>}</dd></div>)}</dl>}</div>
      <div className="flow-actions">
        <button className="button button-secondary" onClick={() => void copyValue(sent.id, copy.copiedId)}><Copy size={16} /> {copy.copyId}</button>
        {!connectionPending && sentAction?.(sent)}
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
    {busy && <p role="status">{checkingVote ? "Checking validator attestations…" : checkingNames ? (permission ? "Checking the holder’s account…" : recipientNames?.listNotice || "Checking registered names…") : checkingMax || checkingBalance ? "Checking balances and fee…" : view.status || "Opening the wallet…"}</p>}
    {shownMessage && <p className="flow-error" role="alert">{operationMessage(shownMessage, privateMode)}</p>}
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

function OperationReview({ review, balance, recipients }: { review: Review; balance: bigint | null; recipients?: RecipientNames["reviewed"] }) {
  const transaction = review.kind === "transaction" ? review : null;
  const details: AssetReview | undefined = transaction?.details;
  const { amount, swap, rootCredit = 0n } = details ?? {};
  const debit = transaction ? transaction.details.rootDebit + BigInt(transaction.preview.fee) : 0n;
  const rows = (review.kind === "permission" ? permissionRows(review.preview) : review.details.rows).map(row => shownRow(row, amount));
  const ticker = nativeTicker(review.preview);
  const isNonRootAsset = Boolean(amount && !amount.native);
  // Drafts can sort distributions. Bind each label to its verified full address, consuming repeated outputs in order.
  const labels = new Map<string, string[]>();
  for (const row of recipients ?? []) {
    if (!row.address) continue;
    const key = row.address.toLowerCase();
    const names = labels.get(key) ?? [];
    names.push(row.name);
    labels.set(key, names);
  }
  return <div className="transfer-review">
    {amount && <div className="transfer-total"><span className="eyebrow">{amount.label}</span><strong>{amount.value} {safeText(amount.symbol)}</strong></div>}
    <p className="flow-intro">{copy.reviewIntro}</p>
    <dl className="flow-facts" aria-label={copy.reviewLabel}>
      <div><dt>Operation</dt><dd>{transaction?.details.title ?? copy.authorize}</dd></div>
      {transaction && <>
        <div><dt>Transaction id</dt><dd><code>{transaction.preview.id}</code></dd></div>
        <div><dt>From</dt><dd><code>{safeText(transaction.preview.sender)}</code></dd></div>
      </>}
      {rows.map(row => {
        const name = row.mono ? labels.get(row.value.toLowerCase())?.shift() : undefined;
        return <div key={row.label}><dt>{safeText(row.label)}</dt><dd>{row.mono
          ? <RecipientAddress name={name} address={safeText(row.value)} /> : safeText(row.value)}{row.note && <small>{safeText(row.note)}</small>}</dd></div>;
      })}
      {transaction && <>
        <div><dt>Memo</dt><dd>{safeText(transaction.preview.memo) || "No memo"}{transaction.preview.memo !== "" && <small>{bytes(transaction.preview.memo)} bytes, shown exactly as signed</small>}</dd></div>
        <div><dt>Fee</dt><dd>{transaction.shown.fee} {ticker}
          {transaction.preview.kind === "name-register" && <small>Includes the name registration surcharge.</small>}
          {transaction.preview.kind === "name-claim" && <small>Includes the name claim surcharge.</small>}
        </dd></div>
        <div><dt>Nonce</dt><dd>{transaction.preview.nonce}</dd></div>
        <div><dt>{isNonRootAsset ? `Total ${ticker} leaving the account` : "Total leaving the account"}</dt><dd>{swap && !swap.paysNative && `${safeText(swap.pay.summary)} + `}{transaction.shown.total} {ticker}</dd></div>
        {balance !== null && rootCredit !== null && balance >= debit && <div><dt>{ticker} balance after</dt><dd>{exactAmount(balance - debit + rootCredit, 18)} {ticker}</dd></div>}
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
