/**
 * Tracking another wallet for its alerts: what tracking is, its address checked against the
 * connected network (keys.ts, `watchAddress`), then its alert rule. The tracked wallet and its
 * rule are saved together at the end, so leaving earlier saves nothing. The rule's settings read
 * the token's decimals and symbol from the connection; while it is down, that step says to connect.
 */
import { useId, useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight } from "lucide-react";
import type { Network } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { watchAddress } from "./keys";
import { errorText } from "./network";
import { AlertSettings } from "./NotificationsPage";
import type { WalletReference } from "./storage";

export function TrackWalletFlow({ net, wallets, onSave, onExit }: { net: Network | null; wallets: readonly WalletReference[]; onSave: (wallet: WalletReference) => Promise<void>; onExit: () => void }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [checked, setChecked] = useState("");
  const [error, setError] = useState("");
  // The flow's ids, so the settings are named by the last step's heading instead of a second one.
  const flowId = useId();
  const steps = [{ id: "about", title: "Before you track" }, { id: "address", title: "Name and address", summary: name.trim() }, { id: "alerts", title: "Notification settings" }];
  function check(event: FormEvent) {
    event.preventDefault(); setError("");
    try {
      if (!net) throw new Error("Connect to the network first.");
      if (!name.trim()) return;
      const canonical = watchAddress(net, address);
      if (wallets.some(wallet => wallet.address === canonical)) throw new Error("This address is already a wallet of this profile.");
      setChecked(canonical); setStep(2);
    } catch (reason) { setError(errorText(reason, "Your changes could not be saved")); }
  }
  return <Flow id={flowId} title="Track another wallet" steps={steps} current={step} onStep={next => { if (next < step) { setStep(next); setError(""); } }} onExit={onExit}>
    {step === 0 ? <div className="flow-form">
      <p className="flow-intro">Get alerts about any address on the IceRoot network without creating or importing a wallet. You name it and enter its address next, then set the amount range. Checks run with each new block while the app is open and this profile is connected.</p>
      <p className="flow-note">Tracking is read-only and uses public data read from the IceRoot network. You can't send, sign or vote from a tracked wallet; only its recovery phrase can authorize its transactions. Alerts work while IceRoot is open and connected.</p>
      <div className="flow-actions"><button type="button" className="button button-primary" onClick={() => setStep(1)}>Continue <ArrowRight size={16} /></button></div>
    </div> : step === 1 ? <form className="flow-form" onSubmit={check}>
      <label className="field"><span>Wallet name</span><input required maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Northern account" /></label>
      <label className="field"><span>Address</span><input className="mono-input" required maxLength={200} value={address} onChange={event => setAddress(event.target.value)} placeholder="Paste an address" autoComplete="off" spellCheck={false} /><small>Checked against the connected network before it is saved.</small></label>
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" onClick={() => setStep(0)}>Back</button><button type="submit" className="button button-primary" disabled={!name.trim()}>Continue <ArrowRight size={16} /></button></div>
    </form> : net ? <AlertSettings net={net} labelledBy={`${flowId}-alerts`} onSave={rule => onSave({ id: crypto.randomUUID(), name: name.trim(), kind: "watch", address: checked, createdAt: new Date().toISOString(), alerts: rule })} onCancel={onExit} />
      : <div className="flow-form"><p className="flow-note">Connect to the network first.</p></div>}
  </Flow>;
}
