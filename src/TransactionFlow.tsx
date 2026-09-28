import { useState, type ReactNode } from "react";
import type { Account, Draft, Network } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { accountFor, openWallet } from "./keys";
import { errorText } from "./network";
import { isOfflineValidator, isStaleNonce, resultText, send, type SendResult } from "./session";
import { formatAmount } from "./walletData";
import type { WalletReference } from "./storage";

/**
 * Details, Review and Result for any transaction of a signing wallet (session.ts).
 *
 * - Details: the caller's fields (`children`), and the recovery phrase when the wallet's key is
 *   not open. "Review" opens the key if needed and calls `build`.
 * - Review: exactly the draft: one line per effect, then the memo and the fee
 *   (`draft.summary.lines`), the sender, the fee and the total. `review` adds the caller's own
 *   explanation above it (a transfer's total, a vote's picks and their reasons); it gets the
 *   draft and `rebuild`, which builds a new draft, for "Draw again". Only "Sign and submit" signs.
 * - Result: confirmed, refused, dropped or not yet included. A refusal because the account sent
 *   another transaction meanwhile (nonce) builds the draft again and returns to the review.
 */
export function TransactionFlow({ title, net, wallet, build, children, review, onConfirmed, onExit, resultActions }: {
  title: string;
  net: Network;
  /** A `phrase` wallet: the only kind that can sign. */
  wallet: WalletReference;
  build: (account: Account) => Promise<Draft>;
  children: ReactNode;
  review?: (draft: Draft, rebuild: () => void) => ReactNode;
  onConfirmed: (result: SendResult) => Promise<void> | void;
  onExit: () => void;
  /** Extra buttons after a confirmed result, such as "View activity". */
  resultActions?: ReactNode;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const locked = accountFor(wallet.id) === undefined;

  /** Builds a draft with the open key, or refuses one this wallet cannot sign. */
  async function draftFor(account: Account): Promise<Draft> {
    const next = await build(account);
    // The builder read whether the sender registered a second key; such a draft needs that key too.
    if (next.summary.secondSignature) throw new Error("This account has a second key. This wallet cannot sign with a second key yet.");
    return next;
  }

  async function prepare() {
    if (busy) return;
    setBusy(true); setError(""); setNotice(""); setResult(null);
    try {
      // The stored address must match: a phrase of another wallet is refused.
      const account = accountFor(wallet.id) ?? openWallet(net, wallet.id, phrase, { index: wallet.index ?? 0, address: wallet.address });
      setPhrase("");
      setDraft(await draftFor(account));
    } catch (reason) {
      setError(errorText(reason, "The transaction could not be prepared"));
    } finally { setBusy(false); }
  }

  async function rebuild() {
    const account = accountFor(wallet.id);
    if (!account || busy) return;
    setBusy(true); setError(""); setNotice("");
    try { setDraft(await draftFor(account)); }
    catch (reason) { setDraft(null); setError(errorText(reason, "The transaction could not be prepared")); }
    finally { setBusy(false); }
  }

  async function submit() {
    if (!draft || busy) return;
    const account = accountFor(wallet.id);
    if (!account) {
      setDraft(null);
      setError("The wallet was locked. Enter its recovery phrase and review the transaction again.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const outcome = await send(net, draft, account);
      if (isStaleNonce(outcome)) {
        // The account sent another transaction since this draft was built: its nonce is taken.
        // Build again and let the holder review the new draft; never sign it unreviewed.
        setDraft(await draftFor(account));
        setNotice("The account sent another transaction since this was prepared. This is a new draft: review it again.");
        return;
      }
      setDraft(null);
      setResult(outcome);
      if (outcome.state === "confirmed") await onConfirmed(outcome);
    } catch (reason) {
      // It may or may not have reached the network.
      setDraft(null);
      setError(`${errorText(reason, "The transaction could not be sent")} Check the history before sending it again.`);
    } finally { setBusy(false); }
  }

  return <Flow title={title} steps={[{ id: "details", title: "Details" }, { id: "review", title: "Review" }, { id: "result", title: "Result" }]} current={result ? 2 : draft ? 1 : 0} onExit={busy ? undefined : onExit} exitLabel={result ? "Close" : "Cancel"}>
    <fieldset disabled={busy} className="flow-form transaction-fields">
      {!draft && !result && <>
        {children}
        {locked && <label className="field"><span>Recovery phrase of {wallet.name}</span><textarea autoComplete="off" autoCapitalize="off" spellCheck={false} value={phrase} onChange={event => setPhrase(event.target.value)} /><small>Opens the wallet's key for this session. Never saved.</small></label>}
        <button className="button button-primary" onClick={prepare}>Review transaction</button>
      </>}
      {draft && !result && <div className="transfer-review">
        {notice && <p className="flow-note" role="status">{notice}</p>}
        {review?.(draft, () => void rebuild())}
        <p className="flow-intro">This is exactly what you sign:</p>
        <ul aria-label="What you sign">{draft.summary.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
        <dl className="flow-facts">
          <div><dt>From</dt><dd><code>{draft.summary.from}</code></dd></div>
          <div><dt>Fee</dt><dd>{formatAmount(net, draft.fee)}</dd></div>
          <div><dt>Total leaving the account</dt><dd>{formatAmount(net, draft.summary.total)}</dd></div>
        </dl>
        <div className="flow-actions"><button className="button button-secondary" onClick={() => { setDraft(null); setNotice(""); }}>Edit details</button><button className="button button-primary" onClick={submit}>Sign and submit</button></div>
      </div>}
      {result && <div className="flow-result" role="status">
        <h3>{resultText(net, result)}</h3>
        <code>{result.id}</code>
        {isOfflineValidator(result) && <p>A validator named in this vote stopped running since the validators were read. Read them again and make a new selection.</p>}
        <div className="flow-actions">
          {(result.state === "rejected" || result.state === "dropped") && <button className="button button-secondary" onClick={() => setResult(null)}>Back to details</button>}
          {result.state === "confirmed" && resultActions}
          <button className="button button-primary" onClick={onExit}>Done</button>
        </div>
      </div>}
      {busy && <p role="status">Working with the network…</p>}
      {error && <p className="flow-error" role="alert">{error}</p>}
    </fieldset>
  </Flow>;
}
