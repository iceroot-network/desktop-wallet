import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { DEVNET_RELAY, errorText } from "./network";
import { classicalSigningEnabled } from "./signing";
import { nodePost, type Post } from "./heartwood";
import { lookAtNode, type NodeLook } from "./heartwoodNetwork";
import { DEFAULT_DEVNET_RELAY_PORT, PRESET_ENDPOINTS, checkEndpoint, connectionNotes, customNetwork, indexerOf, networkChoices, testnetNetwork, type PickedNetwork } from "./networks";
import "./network-picker.css";

/** The notes a connection earns, as lines. */
export function ConnectionNotes({ setting, name }: { setting: { kind: string; relay: string; indexer?: string }; name?: string }) {
  const notes = connectionNotes(setting, name);
  return notes.length === 0 ? null : <div className="network-banner">{notes.map(note => <p key={note.text} className={`network-note network-note-${note.level}`} role={note.level === "warning" ? "alert" : "status"}>{note.text}</p>)}</div>;
}

/** What the picker shows once it has read a node: name, chain id and height. */
export function NodeSummary({ look }: { look: NodeLook }) {
  const { config, status } = look;
  return <div className="network-picker-look" role="status" aria-label="The node">
    <dl>
      <dt>Network</dt><dd>{config.name}</dd>
      <dt>Chain id</dt><dd>{config.chainId}</dd>
      <dt>Current height</dt><dd>{status.height.toLocaleString("en")}</dd>
      <dt>Finality</dt><dd>{status.finalizedHeight === null ? "Not enforced on this network" : `Final up to block ${status.finalizedHeight.toLocaleString("en")}`}</dd>
      <dt>Indexer</dt><dd>{look.indexer ? `${look.indexer.state.replace("_", " ")}, at block ${look.indexer.height.toLocaleString("en")}` : look.indexerProblem ?? "Not read"}</dd>
    </dl>
  </div>;
}

/**
 * Select network: Mainnet (shown, not live yet), Testnet (a placeholder until it launches) or
 * Custom (the address of a node, host:port, and optionally of its indexer). Before the holder
 * confirms, the wallet reads the node's configuration and status and shows the network name, the
 * chain id and the current height; a Custom network is confirmed once, here. Nothing is saved by
 * this component: `onConfirm` hands the choice to the caller, which stores it and pins the chain on
 * first connection.
 */
export function NetworkPicker({ initial, confirmLabel, onConfirm, post = nodePost }: {
  initial?: { readonly kind: string; readonly relay: string; readonly indexer?: string } | null;
  confirmLabel: string;
  onConfirm: (picked: PickedNetwork, look: NodeLook | null) => void | Promise<void>;
  post?: Post;
}) {
  const choices = networkChoices(PRESET_ENDPOINTS, { legacy: classicalSigningEnabled() });
  const [choice, setChoice] = useState<"testnet" | "custom" | "legacy">(initial?.kind === "devnet" && classicalSigningEnabled() ? "legacy" : initial?.kind === "testnet" && PRESET_ENDPOINTS.testnet ? "testnet" : "custom");
  const [relayText, setRelayText] = useState(initial?.kind === "custom" ? hostPort(initial.relay) : `127.0.0.1:${DEFAULT_DEVNET_RELAY_PORT}`);
  const [indexerText, setIndexerText] = useState(initial?.kind === "custom" && initial.indexer ? hostPort(initial.indexer) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [seen, setSeen] = useState<{ picked: PickedNetwork; look: NodeLook } | null>(null);

  function pick(): PickedNetwork {
    if (choice === "legacy") return { kind: "devnet", relay: DEVNET_RELAY };
    if (choice === "testnet") {
      const preset = testnetNetwork();
      if (!preset) throw new Error("The testnet is not available yet.");
      return preset;
    }
    return customNetwork(relayText, indexerText);
  }
  function edited(setter: (value: string) => void) {
    return (value: string) => { setter(value); setSeen(null); setError(""); };
  }
  async function check() {
    if (busy) return;
    setBusy(true); setError(""); setSeen(null);
    try {
      const picked = pick();
      const { look } = await lookAtNode({ relay: picked.relay, ...(picked.indexer ? { indexer: picked.indexer } : {}) }, post);
      setSeen({ picked, look });
    } catch (reason) {
      setError(errorText(reason, "Could not read the node"));
    } finally { setBusy(false); }
  }
  async function confirm() {
    // The legacy devnet speaks the older route set, which this check does not read: it is confirmed as it is.
    const target = choice === "legacy" ? { picked: pick(), look: null } : seen;
    if (!target || busy) return;
    setBusy(true); setError("");
    try { await onConfirm(target.picked, target.look); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not use this network."); }
    finally { setBusy(false); }
  }
  const indexerShown = seen ? indexerOf(seen.picked) : null;

  return <div className="network-picker">
    <div className="network-picker-choices" role="radiogroup" aria-label="Select network">
      {choices.map(option => <button key={option.id} type="button" role="radio" aria-checked={option.id === choice} disabled={!option.available} onClick={() => { if (option.id !== "mainnet") { setChoice(option.id as "testnet" | "custom" | "legacy"); setSeen(null); setError(""); } }}>
        <strong>{option.name}</strong><small>{option.detail}</small>
      </button>)}
    </div>
    {choice === "custom" && <div className="network-picker-fields">
      <label className="field"><span>Node address</span><input value={relayText} onChange={event => edited(setRelayText)(event.target.value)} placeholder="127.0.0.1:27669" autoComplete="off" spellCheck={false} disabled={busy} /><small>The relay API, host:port. https:// is accepted; plain http is the default.</small></label>
      <label className="field"><span>Indexer address (optional)</span><input value={indexerText} onChange={event => edited(setIndexerText)(event.target.value)} placeholder="Next port after the node" autoComplete="off" spellCheck={false} disabled={busy} /><small>Left empty, the indexer is the node's port plus one.</small></label>
    </div>}
    {error && <p className="onboarding-error" role="alert">{error}</p>}
    {seen && <>
      <NodeSummary look={seen.look} />
      <ConnectionNotes setting={seen.picked} name={seen.look.config.name} />
      {seen.look.indexerProblem && <p className="network-note network-note-warning" role="alert">{seen.look.indexerProblem} History and blocks need it.</p>}
      <p className="profile-flow-note">The chain id and genesis hash are pinned on first connection{indexerShown ? ` (indexer ${indexerShown.replace(/^https?:\/\//, "").replace(/\/api$/, "")})` : ""}. A node that later answers for another chain is refused.</p>
    </>}
    <div className="profile-flow-actions">
      {choice === "legacy" && <button className="button button-primary" type="button" onClick={confirm} disabled={busy}>{confirmLabel} <ArrowRight size={16} /></button>}
      {choice !== "legacy" && !seen && <button className="button button-primary" type="button" onClick={check} disabled={busy}>{busy ? "Checking…" : "Check connection"}</button>}
      {choice !== "legacy" && seen && <>
        <button className="button button-ghost" type="button" onClick={() => setSeen(null)} disabled={busy}>Change</button>
        <button className="button button-primary" type="button" onClick={confirm} disabled={busy || seen.look.indexerProblem !== null}>{confirmLabel} <ArrowRight size={16} /></button>
      </>}
    </div>
  </div>;
}

/** `host:port` of a stored node address, for the form. */
function hostPort(base: string): string {
  const check = checkEndpoint(base);
  return check.ok ? `${check.secure ? "https://" : ""}${check.host}:${check.port}` : base;
}
