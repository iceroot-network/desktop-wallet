/**
 * Tracking another wallet for its alerts: what tracking is, its address checked against the
 * connected network (keys.ts, `watchAddress`), then its alert rule. The tracked wallet and its
 * rule are saved together at the end, so leaving earlier saves nothing. The rule's settings read
 * the token's decimals and symbol from the connection; while it is down, that step says to connect.
 */
import { useId, useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight, ArrowRightLeft, Bell, Eye, Wallet } from "lucide-react";
import type { Network } from "./chainTypes";
import { Flow } from "./Flow";
import { watchAddress } from "./keys";
import { useSavedAddress } from "./recipientNames";
import { errorText } from "./network";
import { AlertSettings } from "./NotificationsPage";
import { localNameInput, type WalletReference } from "./storage";
import "./track-wallet.css";

export function TrackWalletFlow({ net, wallets, onSave, onExit }: { net: Network | null; wallets: readonly WalletReference[]; onSave: (wallet: WalletReference) => Promise<void>; onExit: () => void }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [checked, setChecked] = useState("");
  const destination = useSavedAddress(net, step === 1 ? address : "");
  const [error, setError] = useState("");
  // The flow's ids, so the settings are named by the last step's heading instead of a second one.
  const flowId = useId();
  const steps = [{ id: "about", title: "Before you track" }, { id: "address", title: "Name and address", summary: name.trim() }, { id: "alerts", title: "Notification settings" }];
  function check(event: FormEvent) {
    event.preventDefault(); setError("");
    try {
      if (!net) throw new Error("Connect to the network first.");
      if (!name.trim() || destination.blocked) return;
      const canonical = watchAddress(net, destination.address);
      if (wallets.some(wallet => wallet.address === canonical)) throw new Error("This address is already a wallet of this profile.");
      setChecked(canonical); setStep(2);
    } catch (reason) { setError(errorText(reason, "Your changes could not be saved")); }
  }
  return <div className="track-wallet"><Flow id={flowId} title="Track another wallet" steps={steps} current={step} onStep={next => { if (next < step) { setStep(next); setError(""); } }} onExit={onExit}>
    {step === 0 ? <div className="flow-form track-intro">
      <ul className="track-benefits" aria-label="How tracking works">
        <li>
          <span aria-hidden="true"><Wallet size={20} /></span>
          <div><strong>Follow a wallet</strong><p>Give any public IceRoot address a name you’ll recognize. No recovery phrase needed.</p></div>
        </li>
        <li>
          <span aria-hidden="true"><ArrowRightLeft size={20} /></span>
          <div><strong>Choose which transfers matter</strong><p>Watch incoming transfers, outgoing transfers or both. Set a minimum or maximum amount.</p></div>
        </li>
        <li>
          <span aria-hidden="true"><Bell size={20} /></span>
          <div><strong>Get alerts for matching transfers</strong><p>IceRoot checks each new block while the app is open and your profile is connected.</p></div>
        </li>
      </ul>
      <p className="track-readonly" role="note"><Eye size={18} aria-hidden="true" />Tracking is read-only. You can’t send, sign or vote from a tracked wallet.</p>
      <div className="flow-actions"><button type="button" className="button button-primary" onClick={() => setStep(1)}>Continue <ArrowRight size={16} /></button></div>
    </div> : step === 1 ? <form className="flow-form" onSubmit={check}>
      <label className="field"><span>Wallet name</span><input required maxLength={80} value={name} onChange={event => setName(localNameInput(event.target.value))} placeholder="e.g. Savings" /></label>
      <label className="field"><span>Address</span><input className="mono-input" required maxLength={200} value={address}
        onChange={event => { setAddress(event.target.value); setError(""); }} placeholder="Enter an address or registered name"
        aria-describedby={destination.hintId} autoComplete="off" autoCapitalize="none" spellCheck={false} /><small>IceRoot checks the address against the connected network before you continue.</small></label>
      {destination.hint}
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" onClick={() => setStep(0)}>Back</button><button type="submit" className="button button-primary" disabled={!name.trim() || destination.blocked}>Continue <ArrowRight size={16} /></button></div>
    </form> : net ? <AlertSettings net={net} labelledBy={`${flowId}-alerts`} onSave={rule => onSave({ id: crypto.randomUUID(), name: name.trim(), kind: "watch", address: watchAddress(net, checked), createdAt: new Date().toISOString(), alerts: rule })} onCancel={onExit} />
      : <div className="flow-form"><p className="flow-note">Connect to the network first.</p></div>}
  </Flow></div>;
}
