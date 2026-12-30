import { useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { errorText, isNodeFailure } from "./network";
import { nodePost, type Post } from "./heartwood";
import { lookAtNode, type NodeLook } from "./heartwoodNetwork";
import { DEFAULT_DEVNET_RELAY_PORT, connectionNotes, customNetwork, devnetNetwork, indexerOf, isDevnetSetting, testnetNetwork, visibleNetworkChoices, type PickedNetwork, type SelectableNetwork } from "./networks";
import { hostPort } from "./shared/wallet-ops/networks";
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
 * Testnet is preselected for a new profile. Custom entry requires Dev mode. Before the holder
 * confirms, the wallet reads the node's configuration and status and shows the network name, the
 * chain id and the current height; a Custom network is confirmed once, here. Nothing is saved by
 * this component: `onConfirm` hands the choice to the caller, which stores it and pins the chain on
 * first connection.
 *
 * When the node could not be read (not reached, no answer in time, rate limiting) the choice stays and
 * the button reads Try again. With `onOffline`, a second button, Continue without a connection, hands the
 * choice on as it is, unread: the profile keeps it without a pin, and the wallet pins the node's identity
 * the first time it reaches it (lifecycle.ts, `connectProfile`).
 */
export function NetworkPicker({ devMode = false, initial, initialChoice, confirmLabel, onConfirm, onOffline, post = nodePost }: {
  devMode?: boolean;
  initialChoice?: SelectableNetwork;
  initial?: { readonly kind: string; readonly relay: string; readonly indexer?: string } | null;
  confirmLabel: string;
  onConfirm: (picked: PickedNetwork, look: NodeLook | null) => void | Promise<void>;
  onOffline?: (picked: PickedNetwork) => void;
  post?: Post;
}) {
  const choices = visibleNetworkChoices(devMode);
  const radios = useRef(new Map<string, HTMLButtonElement>());
  const [choice, setChoice] = useState<SelectableNetwork>(() => {
    if (initialChoice) return choices.some(option => option.id === initialChoice && option.available) ? initialChoice : "testnet";
    if (initial?.kind === "custom" && isDevnetSetting(initial)) return "devnet";
    return devMode && initial?.kind === "custom" ? "custom" : "testnet";
  });
  const isCustomInitial = devMode && initial?.kind === "custom" && !isDevnetSetting(initial);
  const savedNode = isCustomInitial ? hostPort(initial.relay) : null;
  const [relayText, setRelayText] = useState(savedNode ?? `127.0.0.1:${DEFAULT_DEVNET_RELAY_PORT}`);
  const [savedIndexer, setSavedIndexer] = useState(isCustomInitial && initial.indexer ? hostPort(initial.indexer) : "");
  const [override, setOverride] = useState<{ node: string; value: string } | null>(null);
  // Keep an explicit blank for the saved node, even after visiting a different preset.
  const indexerText = relayText === savedNode ? savedIndexer : override?.node === relayText ? override.value : "";
  function setIndexerText(value: string) {
    if (relayText === savedNode) setSavedIndexer(value);
    else setOverride({ node: relayText, value });
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [seen, setSeen] = useState<{ picked: PickedNetwork; look: NodeLook } | null>(null);
  // The choice whose node could not be read, kept for Try again and Continue without a connection.
  const [unread, setUnread] = useState<PickedNetwork | null>(null);

  function pick(): PickedNetwork {
    if (choice === "custom") return customNetwork(relayText, indexerText);
    const preset = choice === "devnet" ? devnetNetwork() : testnetNetwork();
    if (!preset) throw new Error("This preset is not available yet.");
    return preset;
  }
  function edited(setter: (value: string) => void) {
    return (value: string) => { setter(value); setSeen(null); setUnread(null); setError(""); };
  }
  async function check() {
    if (busy) return;
    setBusy(true); setError(""); setSeen(null); setUnread(null);
    try {
      const picked = pick();
      try {
        const { look } = await lookAtNode({ relay: picked.relay, ...(picked.indexer ? { indexer: picked.indexer } : {}) }, post);
        setSeen({ picked, look });
      } catch (reason) {
        if (isNodeFailure(reason)) setUnread(picked);
        throw reason;
      }
    } catch (reason) {
      setError(errorText(reason, "Could not read the node"));
    } finally { setBusy(false); }
  }
  function choose(id: string) {
    if (id !== "testnet" && id !== "devnet" && id !== "custom") return;
    if (!choices.some(option => option.id === id && option.available)) return;
    setChoice(id); setSeen(null); setUnread(null); setError("");
  }
  async function confirm() {
    const target = seen;
    if (!target || busy) return;
    setBusy(true); setError("");
    try { await onConfirm(target.picked, target.look); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not use this network."); }
    finally { setBusy(false); }
  }
  const indexerShown = seen ? indexerOf(seen.picked) : null;

  return <div className="network-picker">
    <div className="network-picker-choices" role="radiogroup" aria-label="Select network" onKeyDown={event => {
      // Arrow keys move the choice, as in any radio group; an unavailable choice (Mainnet) is skipped.
      const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
      if (step === 0 || busy) return;
      const open = choices.filter(option => option.available && option.id !== "mainnet");
      const at = open.findIndex(option => option.id === choice);
      const next = open[(at + step + open.length) % open.length];
      if (!next) return;
      event.preventDefault();
      choose(next.id);
      radios.current.get(next.id)?.focus();
    }}>
      {choices.map(option => <button key={option.id} ref={element => { if (element) radios.current.set(option.id, element); else radios.current.delete(option.id); }} type="button" role="radio" aria-checked={option.id === choice} tabIndex={option.id === choice ? 0 : -1} disabled={busy || !option.available} onClick={() => choose(option.id)}>
        <strong>{option.name}</strong><small>{option.detail}</small>
      </button>)}
    </div>
    {choice === "custom" && <div className="network-picker-fields">
      <label className="field"><span>Node address</span><input value={relayText} onChange={event => edited(setRelayText)(event.target.value)} placeholder="127.0.0.1:27669" autoComplete="off" spellCheck={false} disabled={busy} /><small>The relay API, host:port. https:// is accepted; plain http is the default.</small></label>
      <label className="field"><span>Indexer address (optional)</span><input value={indexerText} onChange={event => edited(setIndexerText)(event.target.value)} placeholder="Use the node address to derive it" autoComplete="off" spellCheck={false} disabled={busy} /><small>On HTTPS port 443, the default is <code>/indexer/api</code> on the same host. Otherwise it is <code>/api</code> on the next port, even if the node address ends in <code>/api</code>. Enter an indexer address to override these defaults.</small></label>
    </div>}
    {error && <p className="onboarding-error" role="alert">{error}</p>}
    {seen && <>
      <NodeSummary look={seen.look} />
      <ConnectionNotes setting={seen.picked} name={seen.look.config.name} />
      {seen.look.indexerProblem && <p className="network-note network-note-warning" role="alert">{seen.look.indexerProblem} History and blocks need it.</p>}
      <p className="profile-flow-note">The chain id and genesis hash are pinned on first connection{indexerShown ? ` (indexer ${indexerShown.replace(/^https?:\/\//, "").replace(/\/api$/, "")})` : ""}. A node that later answers for another chain is refused.</p>
    </>}
    <div className="profile-flow-actions">
      {!seen && <>
        {unread && onOffline && !busy && <button className="button button-ghost" type="button" onClick={() => onOffline(unread)}>Continue without a connection</button>}
        <button className="button button-primary" type="button" onClick={check} disabled={busy}>{busy ? "Checking…" : unread ? "Try again" : "Check connection"}</button>
      </>}
      {seen && <>
        <button className="button button-ghost" type="button" onClick={() => setSeen(null)} disabled={busy}>Change</button>
        <button className="button button-primary" type="button" onClick={confirm} disabled={busy || seen.look.indexerProblem !== null}>{confirmLabel} <ArrowRight size={16} /></button>
      </>}
    </div>
  </div>;
}
