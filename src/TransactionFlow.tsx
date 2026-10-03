import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Account, Draft, Network, OperationSummary } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { accountFor, lockCount, openKeystoreWallet, openWallet } from "./keys";
import { loadKeystore } from "./keystores";
import { afterPaint } from "./afterPaint";
import { identityChecked, identitySettled } from "./lifecycle";
import { errorText } from "./network";
import { useOnLock } from "./onLock";
import { feeNote, isOfflineValidator, isStaleNonce, offlineText, resultText, send, senderOf, type SendResult, type Sender } from "./session";
import { formatAmount } from "./walletData";
import type { WalletReference } from "./storage";

/**
 * Details, Review and Result for any transaction of a signing wallet (session.ts).
 *
 * - Details: the caller's fields (`children`). "Review transaction" calls `build` with the
 *   wallet's public key or address (`senderOf`): no key is opened to build.
 * - Review: exactly the draft: one line per effect, then the memo and the fee
 *   (`draft.summary.lines`, each shown as one line: a long one wraps with its continuation
 *   indented, so its end never looks like a line of its own), the sender, the fee with where it
 *   comes from (`feeNote`, with the connection), and the total. `review` adds the caller's own
 *   explanation above it (a transfer's total, a vote's picks and their reasons); it gets the
 *   draft and `rebuild`, which builds a new draft, for "Draw again". When the wallet's key is not
 *   open, its password is asked here if it has a keystore (keystores.ts), its recovery phrase
 *   otherwise or on request. Only "Sign and submit" opens the key and signs; both ways check the
 *   saved address (keys.ts).
 * - Result: confirmed, refused, dropped or not yet included. A refusal because the account sent
 *   another transaction meanwhile (nonce) builds the draft again and returns to the review. The
 *   inactivity lock leaves a submitted transaction's wait and outcome on screen (onLock.ts); it
 *   releases the key all the same, so signing again asks for it. Before the submission the lock
 *   closes the flow. So does a failed read until the chain identity is checked again (App.tsx),
 *   while a submitted transaction keeps its screen: an outcome read meanwhile waits for that check
 *   (lifecycle.ts, `identitySettled`), and one from a node that now serves another chain, or the
 *   pinned one under other rules, is never shown; the flow says it cannot know the outcome.
 *
 * Porting: in the browser wallet the Details step is the wallet page, which builds the draft and
 * serializes it; the Review step and "Sign and submit" are the identity page's approval screen,
 * fed by the sandbox's `reviewDraft` and `signDraft` (session.ts); the Result step is the wallet
 * page again, with `restoreSigned` and `submitSigned`. The sandbox reads the draft with a profile
 * alone, so its fee is `unverified`: `feeNote`, given no network there, shows it as an amount,
 * never as the network's minimum. The mobile wallet keeps the three steps in one context, as here,
 * and signs with the account the native plugin opened from its keystore (mobile-wallet.md, steps 3
 * and 5).
 */
export function TransactionFlow({ title, net, profileId, wallet, build, children, review, onConfirmed, onExit, resultActions }: {
  title: string;
  net: Network;
  /** The profile of `wallet`: a keystore is stored under both ids. */
  profileId: string;
  /** A `phrase` wallet: the only kind that can sign. */
  wallet: WalletReference;
  /** Builds the draft for `from`, the wallet's public key or address. */
  build: (from: Sender) => Promise<Draft>;
  children: ReactNode;
  review?: (draft: Draft, rebuild: () => void) => ReactNode;
  /** After a confirmed result, with the draft that was signed. */
  onConfirmed: (result: SendResult, draft: Draft) => Promise<void> | void;
  onExit: () => void;
  /** Extra buttons after a confirmed result, such as "View activity". */
  resultActions?: ReactNode;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);
  // The operation of the transaction that was sent: its draft is gone once the result shows.
  const [sent, setSent] = useState<OperationSummary | null>(null);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState("Working with the network…");
  // The wallet's keystore while its key is locked: undefined while it is read, null when it has none.
  const [keystore, setKeystore] = useState<string | null | undefined>(undefined);
  const [keystoreError, setKeystoreError] = useState("");
  // The holder chose to open a keystore wallet with its recovery phrase (a forgotten password).
  const [usePhrase, setUsePhrase] = useState(false);
  // The password is read once at submit and cleared at once; React state never holds it.
  const passwordField = useRef<HTMLInputElement>(null);
  // Set at once, not at the next render as `busy` is: two quick clicks on "Sign and submit" must
  // not submit the same signed draft twice.
  const working = useRef(false);
  // True from the first effect until unmount: a step that waited while the flow closed stops.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // From the moment the signed transaction goes to the network until the holder leaves its
  // outcome: the inactivity lock then leaves this screen as it is, and closes it at any other step,
  // since it signs (onLock.ts).
  const [submitted, setSubmitted] = useState(false);
  const askNow = useOnLock(submitted ? "keep" : "close");
  const locked = accountFor(wallet.id) === undefined;
  const askPassword = locked && typeof keystore === "string" && !usePhrase;

  useEffect(() => {
    if (!locked || keystore !== undefined) return;
    let cancelled = false;
    loadKeystore(profileId, wallet.id).then(
      text => { if (!cancelled) setKeystore(text); },
      // An unreadable keystore opens nothing; the recovery phrase still opens the wallet.
      reason => { if (!cancelled) { setKeystore(null); setKeystoreError(errorText(reason, "The wallet's keystore could not be read")); } });
    return () => { cancelled = true; };
  }, [locked, keystore, profileId, wallet.id]);

  /** Builds a draft with no key, or refuses one this wallet cannot sign. */
  async function draftFor(): Promise<Draft> {
    const next = await build(senderOf(net, wallet));
    // The builder read whether the sender registered a second key; such a draft needs that key too.
    if (next.summary.secondSignature) throw new Error("This account has a second key. This wallet cannot sign with a second key yet.");
    return next;
  }

  /** Runs one step at a time; a click while a step runs does nothing. */
  async function step(run: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true); setError(""); setNotice(""); setStatus("Working with the network…");
    try { await run(); }
    finally { working.current = false; setBusy(false); }
  }

  const prepare = () => step(async () => {
    setResult(null); setSubmitted(false);
    // Nothing is built through a connection whose chain identity a failed read left unchecked:
    // having left its outcome, the flow is closed with its page until a check passes (App.tsx).
    if (!identityChecked(net)) return;
    try { setDraft(await draftFor()); }
    catch (reason) { setError(errorText(reason, "The transaction could not be prepared")); }
  });

  const rebuild = () => step(async () => {
    try { setDraft(await draftFor()); }
    catch (reason) { setDraft(null); setError(errorText(reason, "The transaction could not be prepared")); }
  });

  const submit = () => step(async () => {
    if (!draft) return;
    let account: Account;
    try {
      // The key is opened only to sign. The stored address must match: a keystore or a phrase of
      // another wallet, or this phrase at another index, is refused (keys.ts).
      const place = { index: wallet.index ?? 0, address: wallet.address };
      const open = accountFor(wallet.id);
      if (open) account = open;
      else if (askPassword && keystore) {
        const password = passwordField.current?.value ?? "";
        if (passwordField.current) passwordField.current.value = "";
        // Argon2id blocks this thread for about a second: the status is painted first.
        setStatus("Opening the wallet…");
        const locksBefore = lockCount();
        await afterPaint();
        // A hidden window can hold the paint past the inactivity lock: nothing opens after a lock.
        if (lockCount() !== locksBefore) throw new Error("The wallets locked before the key opened. Nothing was signed.");
        // Nor once the flow closed meanwhile, as its page does while a failed read waits for its
        // identity check (App.tsx): nobody would see the outcome.
        if (!mounted.current) return;
        account = openKeystoreWallet(net, wallet.id, keystore, password, place);
      } else {
        account = openWallet(net, wallet.id, phrase, place);
        setPhrase("");
      }
      setStatus("Working with the network…");
    } catch (reason) {
      setError(errorText(reason, "The wallet could not be opened"));
      return;
    }
    // Nothing is signed through a connection whose chain identity a failed read left unchecked
    // (lifecycle.ts, `identityChecked`): the page that holds this flow closes until a check passes.
    if (!identityChecked(net)) return;
    try {
      // Asked at once: `send` signs and submits before it first waits, so a lock from now on finds
      // the transaction submitted.
      askNow("keep"); setSubmitted(true);
      const outcome = await send(net, draft, account);
      // An outcome read while a failed read leaves the chain identity unchecked waits for a check
      // that passes. One that finds another chain, or the pinned one under other rules, throws
      // here: the outcome is then unknown.
      await identitySettled(net);
      if (isStaleNonce(outcome)) {
        // The account sent another transaction since this draft was built: its nonce is taken.
        // Build again and let the holder review the new draft; never sign it unreviewed.
        askNow("close"); setSubmitted(false);
        setDraft(await draftFor());
        setNotice("The account sent another transaction since this was prepared. This is a new draft: review it again.");
        return;
      }
      setSent(draft.summary.operation);
      setDraft(null);
      setResult(outcome);
      if (outcome.state === "confirmed") await onConfirmed(outcome, draft);
    } catch (reason) {
      // It may or may not have reached the network.
      setDraft(null);
      setError(`${errorText(reason, "The transaction could not be sent")} Check the history before sending it again.`);
    }
  });

  return <Flow title={title} steps={[{ id: "details", title: "Details" }, { id: "review", title: "Review" }, { id: "result", title: "Result" }]} current={result ? 2 : draft ? 1 : 0} onExit={busy ? undefined : onExit} exitLabel={result ? "Close" : "Cancel"}>
    <fieldset disabled={busy} className="flow-form transaction-fields">
      {!draft && !result && <>
        {children}
        <button className="button button-primary" onClick={() => void prepare()}>Review transaction</button>
      </>}
      {draft && !result && <div className="transfer-review">
        {notice && <p className="flow-note" role="status">{notice}</p>}
        {review?.(draft, () => void rebuild())}
        <p className="flow-intro">This is exactly what you sign:</p>
        <ul className="signed-lines" aria-label="What you sign">{draft.summary.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
        <dl className="flow-facts">
          <div><dt>From</dt><dd><code>{draft.summary.from}</code></dd></div>
          <div><dt>Fee</dt><dd>{formatAmount(net, draft.fee)}<small>{feeNote(draft.summary, net)}</small></dd></div>
          <div><dt>Total leaving the account</dt><dd>{formatAmount(net, draft.summary.total)}</dd></div>
        </dl>
        {locked && keystore === undefined && <p className="flow-note" role="status">Looking for the wallet’s keystore…</p>}
        {keystoreError && <p className="flow-note" role="alert">{keystoreError} Its recovery phrase still opens it.</p>}
        {askPassword && <label className="field"><span>Password of {wallet.name}</span><input ref={passwordField} type="password" autoComplete="off" /><small>Opens the wallet’s key from its keystore to sign, and keeps it open for this session.</small></label>}
        {askPassword && <button type="button" className="text-link" onClick={() => setUsePhrase(true)}>Use the recovery phrase instead</button>}
        {locked && keystore !== undefined && !askPassword && <label className="field"><span>Recovery phrase of {wallet.name}</span><textarea autoComplete="off" autoCapitalize="off" spellCheck={false} value={phrase} onChange={event => setPhrase(event.target.value)} /><small>Opens the wallet's key to sign, and keeps it open for this session. Never saved.</small></label>}
        {locked && typeof keystore === "string" && usePhrase && <button type="button" className="text-link" onClick={() => { setUsePhrase(false); setPhrase(""); }}>Use the password instead</button>}
        <div className="flow-actions"><button className="button button-secondary" onClick={() => { setDraft(null); setNotice(""); }}>Edit details</button><button className="button button-primary" disabled={locked && keystore === undefined} onClick={() => void submit()}>Sign and submit</button></div>
      </div>}
      {result && <div className="flow-result" role="status">
        <h3>{resultText(net, result)}</h3>
        <code>{result.id}</code>
        {isOfflineValidator(result) && sent && offlineText(sent) && <p>{offlineText(sent)}</p>}
        <div className="flow-actions">
          {(result.state === "rejected" || result.state === "dropped") && <button className="button button-secondary" onClick={() => { setResult(null); setSubmitted(false); }}>Back to details</button>}
          {result.state === "confirmed" && resultActions}
          <button className="button button-primary" onClick={onExit}>Done</button>
        </div>
      </div>}
      {busy && <p role="status">{status}</p>}
      {error && <p className="flow-error" role="alert">{error}</p>}
    </fieldset>
  </Flow>;
}
