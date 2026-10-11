import { useState } from "react";
import { ArrowRight, Check, FileKey, Trash2 } from "lucide-react";
import { Flow } from "./Flow";
import { errorText } from "./network";
import type { WalletReference } from "./storage";
import type { DeletionOutcome } from "./walletDeletion";
import "./wallet-flows.css";

/** Deletes exactly these wallets of the open profile and says what happened (App.tsx, walletDeletion.ts). */
export type DeleteWallets = (walletIds: readonly string[]) => Promise<DeletionOutcome>;

const STEPS = [{ id: "review", title: "Review" }, { id: "confirm", title: "Confirm deletion" }, { id: "result", title: "Result" }];

/**
 * What deleting a wallet of each kind does, as the review says it. Neither text says that the
 * address leaves: another wallet, a contact or another profile may hold the same address.
 */
const REVIEW: Readonly<Record<WalletReference["kind"], string>> = {
  phrase: "This deletes the wallet from this profile, and its keystore from this device if it has one. All open wallet keys are locked too. Your funds stay on the network, and only the recovery phrase can open this wallet again.",
  watch: "This tracked wallet is deleted from this profile. It holds no key, and nothing on the network changes. Every open wallet key is locked, so the next signing with any wallet asks for its password or recovery phrase.",
};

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
 * wallet's password there.
 */
export function DeleteWalletFlow({ wallet, kindLabel, privateMode, sharedFirstAddress, phraseOffered, onShowPhrase, onDelete, onExit }: {
  wallet: WalletReference; kindLabel: string; privateMode: boolean; sharedFirstAddress: number; phraseOffered: boolean;
  onShowPhrase: () => void; onDelete: DeleteWallets; onExit: () => void;
}) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const phrase = wallet.kind === "phrase";
  const offered = phrase && phraseOffered;
  async function confirm() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const outcome = await onDelete([wallet.id]);
      if (outcome.deleted.includes(wallet.id)) setStep(2);
      else if (outcome.metadataError) setError(phrase
        ? `${saveFailure(outcome.metadataError.reason)} Any keystore it had is deleted, but the wallet list could not be saved. Delete it again to finish; until then, only its recovery phrase opens it.`
        : saveFailure(outcome.metadataError.reason));
      else setError(errorText(outcome.keystoreError?.reason, DELETION_FALLBACK));
    } catch (reason) { setError(errorText(reason, DELETION_FALLBACK)); }
    finally { setBusy(false); }
  }
  return <Flow title="Delete this wallet" steps={STEPS} current={step} onStep={busy || step === 2 ? undefined : next => { setStep(next); setError(""); }} onExit={busy ? undefined : onExit} outcome={step === 2 ? "success" : undefined}>
    {step === 0 ? <div className="flow-form">
        <dl className="flow-facts"><div><dt>Wallet name</dt><dd><strong>{wallet.name}</strong></dd></div><div><dt>Wallet type</dt><dd><strong>{kindLabel}</strong></dd></div>{wallet.address && <div><dt>Address</dt><dd><code>{shownAddress(wallet.address, privateMode)}</code></dd></div>}</dl>
        <p className="flow-intro">{REVIEW[wallet.kind]}</p>
        {sharedFirstAddress > 0 && <p className="flow-note">{firstAddressNote(sharedFirstAddress)}</p>}
        {wallet.alerts && <p className="flow-note">Its alerts stop, and its notification settings are deleted with it.</p>}
        <div className="flow-actions"><button className="button button-ghost" onClick={onExit}>Cancel</button><button className="button button-primary" onClick={() => setStep(1)}>Continue <ArrowRight size={16} /></button></div></div>
      : step === 1 ? <div className="flow-form"><span className="flow-symbol danger-text"><Trash2 size={24} /></span><h3 className="flow-question">{`Delete ${wallet.name} now? This cannot be undone.`}</h3>
        {phrase && <p className="flow-note">Make sure you have its recovery phrase. Without it, this wallet cannot be opened again.</p>}
        {offered && <p className="flow-note">Not sure you wrote it down? Cancel, then show its words with its password from the wallet's page or its line in Settings.</p>}
        {offered && <button className="button button-secondary" disabled={busy} onClick={onShowPhrase}><FileKey size={16} /> Show recovery phrase</button>}
        {error && <p className="flow-error" role="alert">{error}</p>}
        <div className="flow-actions"><button className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button><button className="button button-danger" disabled={busy} onClick={confirm}>{busy ? DELETING : "Delete this wallet"}</button></div></div>
      : <div className="flow-result" role="status"><span className="flow-result-icon"><Check size={32} /></span><h3>Wallet deleted.</h3><p>{`${wallet.name} was deleted from this profile and this device.`}</p><div className="flow-actions"><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div></div>}
  </Flow>;
}
