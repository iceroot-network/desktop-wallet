import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight, Check, CircleAlert, FileKey, Trash2 } from "lucide-react";
import { Flow } from "./Flow";
import { afterPaint } from "./afterPaint";
import { errorText } from "./network";
import { pqErrorText } from "./pqKeys";
import { localDisplayNames, type WalletReference } from "./storage";
import { affectsReminders } from "./reminderStore";
import { ReminderRetention } from "./TransactionReminderNotice";
import type { DeletionOutcome } from "./walletDeletion";
import "./wallet-flows.css";

/** Deletes exactly these wallets of the open profile and says what happened (App.tsx, walletDeletion.ts). */
export type DeleteWallets = (walletIds: readonly string[]) => Promise<DeletionOutcome>;

/** Only ask whether the signing wallets being removed have reminders, including on another chain. */
function useRemovalWarning(profileId: string | undefined, walletIds: readonly string[]) {
  const key = profileId && walletIds.length ? JSON.stringify([profileId, walletIds]) : "";
  const [result, setResult] = useState<{ key: string; affected: boolean | null }>();
  const request = useRef(0);
  const affected = result?.key === key ? result.affected : undefined;
  async function read() {
    const current = ++request.current;
    const next = await affectsReminders(profileId!, walletIds).catch(() => null);
    if (current !== request.current) return null;
    setResult({ key, affected: next });
    return next;
  }
  useLayoutEffect(() => {
    if (key) void read();
    return () => { ++request.current; };
  }, [key]);

  // Recheck after password confirmation. If the answer changed, show it before another click.
  // Tracked-only removal must start synchronously so the app locks keys and navigation on that click.
  const recheck = key ? async () => typeof affected === "boolean" && (await read()) === affected : undefined;
  const notice = !key ? null : affected === undefined
    ? <p role="status">Checking earlier transactions…</p>
    : affected === null ? <div>
      <p className="flow-error" role="alert">Could not read the saved transaction status. Check again before continuing.</p>
      <button className="button button-secondary" type="button" onClick={() => { setResult(undefined); void read(); }}>Check again</button>
    </div> : <ReminderRetention affected={affected} />;
  return { notice, recheck, blocked: !!key && typeof affected !== "boolean" };
}

const STEPS = [{ id: "review", title: "Review" }, { id: "confirm", title: "Confirm deletion" }, { id: "result", title: "Result" }];

/**
 * What deleting a wallet of each kind does, as the review says it. Neither text says that the
 * address leaves: another wallet, a contact or another profile may hold the same address.
 */
const REVIEW: Readonly<Record<WalletReference["kind"], string>> = {
  phrase: "This deletes the wallet from this profile, and its keystore from this device if it has one. All open wallet keys are locked too. Your funds stay on the network, and only the recovery phrase can open this wallet again.",
  watch: "This tracked wallet is deleted from this profile. It holds no key, and nothing on the network changes. Every open wallet key is locked.",
};

/** Confirm only the original ordered list, including each wallet behind its label. */
export function sameWalletChoices(shown: readonly WalletReference[], current: readonly WalletReference[]) {
  return shown.length === current.length && shown.every((wallet, index) => {
    const row = current[index];
    return row.id === wallet.id && row.name === wallet.name && row.kind === wallet.kind
      && row.address === wallet.address && row.index === wallet.index && row.createdAt === wallet.createdAt;
  });
}

/** The danger button's label while a deletion runs. */
export const DELETING = "Deleting…";

/**
 * The fallback for a failure that carries no message of its own: a keystore that could not be
 * removed, or a refusal. Never used once a keystore was removed: a failed save says so instead.
 */
export const DELETION_FALLBACK = "The deletion did not finish";

/** An address as the wallet band shows it: in full, or hidden in privacy mode; never shortened. */
export function shownAddress(address: string, privateMode: boolean): string {
  return privateMode ? "••••••••••••" : address;
}

/** A failed metadata save in words. The desktop's save rejects with a plain string, which errorText replaces by this fallback. */
export function saveFailure(reason: unknown): string {
  return errorText(reason, "Your changes could not be saved");
}

/** That `count` other wallets keep the deleted wallet's address as their phrase's first address. */
function firstAddressNote(count: number): string {
  return count === 1
    ? "Its address stays in this profile: 1 other wallet from the same recovery phrase keeps it as its first address."
    : `Its address stays in this profile: ${count} other wallets from the same recovery phrase keep it as their first address.`;
}

/**
 * "Delete this wallet": the wallet and what goes with it, an extra confirmation, then the outcome.
 * Nothing is deleted before the confirmation, and the flow cannot be left while the deletion runs.
 * `sharedFirstAddress`: how many other wallets keep this wallet's address as their first address.
 * `phraseOffered`: this device offers to show the wallet's recovery phrase (phraseOffer.ts), so the
 * confirmation offers `onShowPhrase`, which leaves this flow for the reveal and asks for the
 * wallet's password there. A deletion that removed the keystore but could not save the wallet list
 * ends that offer for as long as the flow is open: the reveal has no stored words to read then.
 */
export function DeleteWalletFlow({ profileId, wallet, wallets = [wallet], kindLabel, privateMode, sharedFirstAddress, phraseOffered, onShowPhrase, onVerifyPassword, onDelete, onExit }: {
  profileId?: string; wallets?: readonly WalletReference[];
  wallet: WalletReference; kindLabel: string; privateMode: boolean; sharedFirstAddress: number; phraseOffered: boolean;
  onShowPhrase: () => void; onVerifyPassword?: (password: string) => Promise<void>; onDelete: DeleteWallets; onExit: () => void;
}) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [keystoreGone, setKeystoreGone] = useState(false);
  const question = useRef<HTMLHeadingElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const [failures, setFailures] = useState(0);
  useEffect(() => { if (failures > 0) question.current?.focus(); }, [failures]);
  const [review] = useState(() => ({
    wallets, wallet, name: localDisplayNames(wallets, "Wallet").get(wallet.id) ?? wallet.name,
  }));
  const changed = useRef(false);
  useLayoutEffect(() => {
    if (!sameWalletChoices(review.wallets, wallets) || !sameWalletChoices([review.wallet], [wallet])
      || !wallets.some(row => sameWalletChoices([row], [wallet]))) changed.current = true;
  }, [review, wallet, wallets]);

  const phrase = wallet.kind === "phrase";
  const keyNotice = phrase && <>
    <p className="flow-note">Other accounts may also rely on this wallet’s key. Keep its recovery phrase before deleting it.</p>
    <p className="flow-note">If another wallet’s key signs for this account, keep that wallet’s recovery phrase too.</p>
  </>;
  const warning = useRemovalWarning(profileId, phrase && step !== 2 ? [wallet.id] : []);
  const needsPassword = phrase && onVerifyPassword !== undefined;
  const offered = phrase && phraseOffered && !keystoreGone;
  async function confirm(event?: FormEvent) {
    event?.preventDefault();
    if (busy || warning.blocked) return;
    const password = passwordField.current?.value ?? "";
    if (needsPassword && !password) {
      setError("Enter your profile password to delete this wallet.");
      return;
    }
    setBusy(true); setError("");
    let deleted = false;
    try {
      if (needsPassword) {
        await afterPaint();
        await onVerifyPassword!(password);
      }
      if (warning.recheck && !await warning.recheck()) return;
      if (changed.current || (needsPassword && !passwordField.current)) {
        setError("The wallet list changed since this screen opened. Nothing was deleted.");
        return;
      }
      const outcome = await onDelete([wallet.id]);
      deleted = outcome.deleted.includes(wallet.id);
      if (deleted) setStep(2);
      else if (outcome.metadataError) {
        setKeystoreGone(true);
        setError(phrase
          ? `${saveFailure(outcome.metadataError.reason)} The keystore is gone, but the wallet is still listed. Finish deleting this wallet before importing its recovery phrase again.`
          : saveFailure(outcome.metadataError.reason));
      } else setError(errorText(outcome.keystoreError?.reason, DELETION_FALLBACK));
    } catch (reason) { setError(pqErrorText(reason, DELETION_FALLBACK)); }
    finally {
      if (passwordField.current) passwordField.current.value = "";
      setBusy(false);
      if (!deleted) setFailures(count => count + 1);
    }
  }
  return <Flow title="Delete this wallet" steps={STEPS} current={step} onStep={busy || step === 2 ? undefined : next => { setStep(next); setError(""); }} onExit={busy ? undefined : onExit} outcome={step === 2 ? "success" : undefined}>
    {step === 0 ? <div className="flow-form">
        <dl className="flow-facts"><div><dt>Wallet name</dt><dd><strong>{review.name}</strong></dd></div><div><dt>Wallet type</dt><dd><strong>{kindLabel}</strong></dd></div>{wallet.address && <div><dt>Address</dt><dd><code>{shownAddress(wallet.address, privateMode)}</code></dd></div>}</dl>
        <p className="flow-intro">{REVIEW[wallet.kind]}</p>
        {keyNotice}
        {warning.notice}
        {sharedFirstAddress > 0 && <p className="flow-note">{firstAddressNote(sharedFirstAddress)}</p>}
        {wallet.alerts && <p className="flow-note">Its alerts stop, and its notification settings are deleted with it.</p>}
        <div className="flow-actions"><button className="button button-ghost" onClick={onExit}>Cancel</button><button className="button button-primary" onClick={() => setStep(1)}>Continue <ArrowRight size={16} /></button></div></div>
      : step === 1 ? <form className="flow-form" onSubmit={confirm}><span className="flow-symbol danger-text"><Trash2 size={24} /></span><h3 className="flow-question" ref={question} tabIndex={-1}>{`Delete ${review.name} now? This cannot be undone.`}</h3>
        {warning.notice}
        {phrase && <p className="flow-note">Make sure you have its recovery phrase. Without it, this wallet cannot be opened again.</p>}
        {keyNotice}
        {offered && <p className="flow-note">Not sure you wrote it down? Cancel, then show its words with your profile password from the wallet's page or its line in Settings.</p>}
        {offered && <button type="button" className="button button-secondary" disabled={busy} onClick={onShowPhrase}><FileKey size={16} /> Show recovery phrase</button>}
        {needsPassword && <label className="field"><span>Profile password</span><input ref={passwordField} type="password" autoComplete="current-password" disabled={busy} /></label>}
        {error && <p className="flow-error" role="alert">{error}</p>}
        <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button><button type="submit" className="button button-danger" disabled={busy || warning.blocked}>{busy ? DELETING : "Delete this wallet"}</button></div></form>
      : <div className="flow-result" role="status"><span className="flow-result-icon"><Check size={32} /></span><h3>Wallet deleted.</h3><p>{`${review.name} was deleted from this profile and this device.`}</p><div className="flow-actions"><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div></div>}
  </Flow>;
}

/** A wallet as Delete all wallets lists it, captured when the flow opens. */
type Listed = Pick<WalletReference, "id" | "name" | "kind" | "address">;

/** One run after another on what was left: the later run decides what is still unsaved or kept. */
export function merge(before: DeletionOutcome | null, after: DeletionOutcome): DeletionOutcome {
  return before ? { ...after, deleted: [...before.deleted, ...after.deleted] } : after;
}

/** The count line of Delete all wallets: the total, then each kind it holds, in the singular for one. */
function walletCounts(total: number, phrase: number, tracked: number): string {
  const parts = [phrase > 0 && `${phrase} with a recovery phrase`, tracked > 0 && `${tracked} tracked`].filter(Boolean);
  return `${total} ${total === 1 ? "wallet" : "wallets"} in total (${parts.join(", ")})`;
}

/**
 * "Delete all wallets" of the open profile: every wallet it deletes, by name, kind and address, and
 * what stays; an extra confirmation that takes a typed word; then what was and was not deleted. It
 * deletes exactly the wallets it listed when it opened, and "Try again" only those still left.
 */
export function DeleteAllWalletsFlow({ profileId, profileName, wallets, kindLabel, privateMode, onVerifyPassword, onDelete, onExit }: {
  profileId?: string; profileName: string; wallets: readonly WalletReference[]; kindLabel: (kind: WalletReference["kind"]) => string; privateMode: boolean; onVerifyPassword?: (password: string) => Promise<void>; onDelete: DeleteWallets; onExit: () => void;
}) {
  const [shown] = useState<readonly Listed[]>(() => wallets.map(({ id, name, kind, address }) => ({ id, name, kind, address })));
  // Whether a wallet it deletes carries an alert rule, as the flow opened.
  const [alerting] = useState(() => wallets.some(wallet => wallet.alerts));
  const [step, setStep] = useState(0);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<DeletionOutcome | null>(null);
  const [error, setError] = useState("");
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const [retries, setRetries] = useState(0);
  useEffect(() => { if (retries > 0) resultHeading.current?.focus(); }, [retries]);
  const question = useRef<HTMLHeadingElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const [failures, setFailures] = useState(0);
  useEffect(() => { if (failures > 0) question.current?.focus(); }, [failures]);
  const labels = localDisplayNames(shown, "Wallet");

  const byId = new Map(shown.map(wallet => [wallet.id, wallet]));
  const remaining = outcome ? [...outcome.unsaved, ...outcome.kept] : shown.map(wallet => wallet.id);
  const complete = outcome !== null && remaining.length === 0;
  const warning = useRemovalWarning(profileId, remaining.filter(id => byId.get(id)?.kind === "phrase"));
  const matches = typed.trim() === "DELETE ALL";
  const needsPassword = step === 1 && onVerifyPassword !== undefined;
  const count = (kind: WalletReference["kind"]) => shown.filter(wallet => wallet.kind === kind).length;
  const keyNotice = count("phrase") > 0 && <>
    <p className="flow-note">Other accounts may also rely on these wallets’ keys. Keep their recovery phrases before deleting them.</p>
    <p className="flow-note">If another wallet’s key signs for any of these accounts, keep that wallet’s recovery phrase too.</p>
  </>;
  const unsavedPhrase = outcome ? outcome.unsaved.filter(id => byId.get(id)?.kind === "phrase") : [];
  const notDeleted = outcome ? [...outcome.unsaved.filter(id => !unsavedPhrase.includes(id)), ...outcome.kept] : [];
  const reason = outcome?.keystoreError ? errorText(outcome.keystoreError.reason, DELETION_FALLBACK) : outcome?.metadataError ? saveFailure(outcome.metadataError.reason) : "";
  async function run(event?: FormEvent) {
    event?.preventDefault();
    if (busy || !remaining.length || warning.blocked) return;
    const retry = step === 2;
    const password = passwordField.current?.value ?? "";
    if (!retry && needsPassword && !password) {
      setError("Enter your profile password to delete all wallets.");
      return;
    }
    let failed = false;
    setBusy(true); setError("");
    try {
      if (!retry && needsPassword) {
        await afterPaint();
        await onVerifyPassword!(password);
      }
      if (warning.recheck && !await warning.recheck()) { failed = true; return; }
      const next = await onDelete(remaining); setOutcome(current => merge(current, next)); setStep(2);
    } catch (failure) { failed = true; setError(pqErrorText(failure, DELETION_FALLBACK)); }
    finally {
      if (passwordField.current) passwordField.current.value = "";
      setBusy(false);
      if (retry) setRetries(count => count + 1); else if (failed) setFailures(count => count + 1);
    }
  }
  /** Each wallet on a row of its own: name, kind and the address in full, or hidden in privacy mode. */
  const list = (ids: readonly string[]) => <dl className="flow-facts">{ids.flatMap(id => {
    const wallet = byId.get(id);
    return wallet ? [<div key={id}><dt>{labels.get(id) ?? wallet.name}</dt><dd>{kindLabel(wallet.kind)}{wallet.address && <small><code>{shownAddress(wallet.address, privateMode)}</code></small>}</dd></div>] : [];
  })}</dl>;
  return <Flow title="Delete all wallets" steps={STEPS} current={step} onStep={busy || step === 2 ? undefined : next => { setStep(next); setError(""); }} onExit={busy ? undefined : onExit}
    outcome={step === 2 ? (!complete ? "error" : outcome?.leftoverError ? "neutral" : "success") : undefined}>
    {step === 0 ? <div className="flow-form">
        <p className="flow-intro">{walletCounts(shown.length, count("phrase"), count("watch"))}</p>
        {list(shown.map(wallet => wallet.id))}
        {keyNotice}
        {warning.notice}
        <ul className="guidance-list" aria-label="What happens when you delete all wallets">
          <li><strong>This deletes all wallets</strong> and stored keystores for {profileName} on this device.{!alerting && " Each wallet’s notification settings will be removed."}</li>
          {alerting && <li><strong>Alerts stop.</strong> Each wallet’s notification settings are deleted with it.</li>}
          <li><strong>{profileName} keeps its name, contacts and profile settings.</strong> Nothing on the network changes.</li>
          {count("phrase") > 0 && <li><strong>Save each recovery phrase.</strong> You’ll need it to import that wallet again.</li>}
          <li><strong>Export all metadata first</strong> if you need a copy of the names and addresses.{count("watch") > 0 && " You can add tracked addresses again."}</li>
        </ul>
        <div className="flow-actions"><button className="button button-ghost" onClick={onExit}>Cancel</button><button className="button button-primary" onClick={() => setStep(1)}>Continue <ArrowRight size={16} /></button></div></div>
      : step === 1 ? <form className="flow-form" onSubmit={run}><span className="flow-symbol danger-text"><Trash2 size={24} /></span>
        <h3 className="flow-question" ref={question} tabIndex={-1}>{`Delete every wallet in ${profileName} now? This cannot be undone.`}</h3>
        {keyNotice}
        {warning.notice}
        <label className="field"><span>Type DELETE ALL to confirm</span><input value={typed} disabled={busy} onChange={event => setTyped(event.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} /></label>
        {needsPassword && <label className="field"><span>Profile password</span><input ref={passwordField} type="password" autoComplete="current-password" disabled={busy} /></label>}
        {error && <p className="flow-error" role="alert">{error}</p>}
        <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button><button type="submit" className="button button-danger" disabled={busy || !matches || warning.blocked}>{busy ? DELETING : "Delete all wallets"}</button></div></form>
      : <div className="flow-result" role="status">
        <span className={`flow-result-icon${complete && !outcome?.leftoverError ? "" : " neutral"}`}>{complete ? <Check size={32} /> : <CircleAlert size={32} />}</span>
        <h3 ref={resultHeading} tabIndex={-1}>{complete ? "All wallets deleted." : "Some wallets were not deleted."}</h3>
        {complete && !outcome?.leftoverError && <p>{`${profileName} has no wallets now. Create or import one whenever you are ready.`}</p>}
        {complete && outcome?.leftoverError && <p>{`Every wallet was deleted, but a leftover file in this profile's keystore folder could not be removed: ${errorText(outcome.leftoverError.reason, DELETION_FALLBACK)} Clear all data or removing the profile removes it.`}</p>}
        {!complete && outcome && <>
          {outcome.deleted.length > 0 && <><p>These wallets were deleted:</p>{list(outcome.deleted)}</>}
          {unsavedPhrase.length > 0 && <><p>These wallets are still listed without their keystores. Finish deleting them before importing their recovery phrases again.</p>{list(unsavedPhrase)}</>}
          {notDeleted.length > 0 && <><p>These wallets are unchanged, with any keystore they had:</p>{list(notDeleted)}</>}
          {reason && <p className="flow-error" role="alert">{reason}</p>}
        </>}
        {error && <p className="flow-error" role="alert">{error}</p>}
        {warning.notice}
        <div className="flow-actions">{remaining.length > 0 && <button className="button button-secondary" disabled={busy || warning.blocked} onClick={run}>{busy ? DELETING : "Try again"}</button>}<button className="button button-primary" disabled={busy} onClick={onExit}>Done <ArrowRight size={16} /></button></div>
      </div>}
  </Flow>;
}
