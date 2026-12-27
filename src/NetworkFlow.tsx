import { useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Flow } from "./Flow";
import { NetworkPicker } from "./NetworkPicker";
import type { NetworkSetting } from "./network";
import { networkLabel } from "./NetworkMenu";
import { isDevnetSetting, type PickedNetwork, type SelectableNetwork } from "./networks";
import type { NodeLook } from "./heartwoodNetwork";

/** The address of a node without its scheme and `/api`, as the summaries show it. */
function shortAddress(relay: string): string {
  return relay.replace(/^https?:\/\//, "").replace(/\/api$/, "");
}

/**
 * Select network, from the sidebar menu or Settings: the picker on its own page, then its own
 * question, "Switch to <network>?". The choice replaces the profile's network once confirmed, and the
 * wallet connects to it without a restart. The profile's wallets stay, but only the addresses of the
 * connected network are read: another network's addresses are listed as not readable here, so an
 * account is never shown as funded on a network it was not made on.
 *
 * `onSwitch` saves the switch and resolves once it is saved; a refusal it throws is shown under the
 * question, which stays open. `pinned` says whether the profile has already pinned its current
 * network's identity: the switch then replaces it, and the question says so before the app's own
 * dialog asks the person to confirm that (src-tauri/src/lib.rs, the pin check).
 */
export function NetworkFlow({ current, devMode = false, initialChoice = "testnet", currentName, pinned = false, onSwitch, onExit }: { devMode?: boolean; current: NetworkSetting; initialChoice?: SelectableNetwork; currentName?: string | null; pinned?: boolean; onSwitch: (picked: PickedNetwork) => void | Promise<void>; onExit: () => void }) {
  const [asking, setAsking] = useState<{ picked: PickedNetwork; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function switchNow() {
    if (!asking || busy) return;
    setBusy(true); setError("");
    try { await onSwitch(asking.picked); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "The network was not switched."); setBusy(false); }
  }
  const back = () => { if (!busy) { setError(""); setAsking(null); } };

  return <Flow title="Select network" steps={[{ id: "network", title: "Network", summary: asking ? asking.label : "Choose a network" }, { id: "switch", title: "Switch" }]} current={asking ? 1 : 0}
    onStep={index => { if (index === 0) back(); }} onExit={busy ? undefined : onExit}>
    {asking ? <div className="flow-form" aria-busy={busy}>
      <h2>Switch to {asking.label}?</h2>
      <p className="flow-intro">This profile will connect to {asking.label} instead. Your wallets stay on this device; only the addresses of the connected network are read.</p>
      <dl className="profile-flow-review">
        <div><dt>Now</dt><dd>{networkLabel(current, currentName)}, {shortAddress(current.relay)}</dd></div>
        <div><dt>Switch to</dt><dd>{asking.label}, {shortAddress(asking.picked.relay)}</dd></div>
      </dl>
      {pinned && <p className="profile-flow-note">This profile saved the identity of its current network (its chain id and genesis hash). Switching replaces it, and the wallet pins the new network's identity when it first connects. The app asks you to confirm the switch in a window of its own: choose Switch network there to switch, or Keep the current network to stay.</p>}
      {error && <p className="onboarding-error" role="alert">{error}</p>}
      <div className="profile-flow-actions">
        <button className="button button-ghost" type="button" disabled={busy} onClick={back}><ArrowLeft size={16} /> Back</button>
        <button className="button button-primary" type="button" disabled={busy} onClick={switchNow}>{busy ? "Switching…" : `Switch to ${asking.label}`} {!busy && <ArrowRight size={16} />}</button>
      </div>
    </div> : <div className="flow-form">
      <p className="flow-intro">Choose the network this profile connects to. You can change it at any time.</p>
      {!devMode && current.kind === "custom" && !isDevnetSetting(current) &&
        <p className="profile-flow-note">Turn on Dev mode in Settings to edit your custom network.</p>}
      <NetworkPicker devMode={devMode} initial={current} initialChoice={initialChoice} confirmLabel="Use this network" onConfirm={(picked, look: NodeLook | null) => setAsking({ picked, label: networkLabel(picked, look?.config.name) })} />
    </div>}
  </Flow>;
}
