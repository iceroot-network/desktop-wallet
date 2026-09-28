import { FlaskConical, LoaderCircle, Pause, RefreshCw, ShieldAlert, Unlink } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { blockHeightText, connectionOrder, connectionStates } from "./connection";
import type { ConnectionSnapshot, ConnectionState } from "./connection";
import "./connection-status.css";

const icons: Record<Exclude<ConnectionState, "live">, LucideIcon> = {
  connecting: LoaderCircle,
  reconnecting: RefreshCw,
  stalled: Pause,
  offline: Unlink,
  "untrusted-rpc": ShieldAlert,
  demo: FlaskConical
};

/** A still icon draws the state's shape without its motion, as in the status guide. */
function ConnectionIcon({ state, size, still = false }: { state: ConnectionState; size: number; still?: boolean }) {
  if (state === "live") return <span className={`connection-dot${still ? "" : " is-pulsing"}`} aria-hidden="true" />;
  const Icon = icons[state];
  const motion = still ? "" : state === "connecting" ? " is-turning" : state === "reconnecting" ? " is-turning-slow" : "";
  return <Icon size={size} className={`connection-icon${motion}`} aria-hidden="true" />;
}

/** A developer detail: callers pass showBlock only in dev mode, and the tag marks it as such. */
function BlockHeight({ text }: { text: string }) {
  return <span className="connection-block">block {text}<span className="dev-tag">dev</span></span>;
}

/** The topbar chip. The topbar sits on the dark app frame in both themes, so the row resolves the dark tokens. */
export function ConnectionRow({ snapshot, showBlock, onOpen }: { snapshot: ConnectionSnapshot; showBlock: boolean; onOpen: () => void }) {
  const copy = connectionStates[snapshot.state];
  const block = showBlock ? blockHeightText(snapshot) : null;
  // Only the chip is live, so a moving block height is never announced.
  return <div className="connection-row" data-theme="dark">
    <span aria-live="polite" aria-atomic="true"><button type="button" className="connection-chip" data-tone={copy.tone} onClick={onOpen} title={copy.meaning}>
      <ConnectionIcon state={snapshot.state} size={13} />
      <span className="connection-sr">Connection status: </span>{copy.label}
    </button></span>
    {block && <BlockHeight text={block} />}
  </div>;
}

/**
 * The Connection page: the state, and the facts behind it from the network module and the SDK
 * lifecycle: the relay, the pinned chain identity, the height of the last block read and the last
 * error. The block height here is a fact of the link, so it shows in every mode.
 */
export function ConnectionDetails({ snapshot, network, mock = false }: { snapshot: ConnectionSnapshot; network: string; mock?: boolean }) {
  const copy = connectionStates[snapshot.state];
  const block = blockHeightText(snapshot);
  return <div className="connection-page">
    <section className="panel connection-summary" data-tone={copy.tone}>
      <span className="connection-art"><ConnectionIcon state={snapshot.state} size={30} /></span>
      <h2>{copy.label}{import.meta.env.DEV && mock && <span className="connection-mock-tag">[mock]</span>}</h2>
      <p className="connection-meaning">{copy.meaning}</p>
      <p className="connection-action">{copy.action}</p>
      <dl className="connection-facts">
        <div><dt>Network</dt><dd>{network}</dd></div>
        <div><dt>Relay</dt><dd><code>{snapshot.relay ?? "None"}</code></dd></div>
        <div><dt>Chain identity</dt><dd>{snapshot.nethash ? <code>{snapshot.nethash}</code> : "Pinned on first connection"}</dd></div>
        <div><dt>Block height</dt><dd>{block ?? "Not read yet"}</dd></div>
        <div><dt>Last error</dt><dd>{snapshot.lastError ? `${snapshot.lastError.text} (${new Date(snapshot.lastError.at).toLocaleTimeString()})` : "None"}</dd></div>
      </dl>
    </section>
    <section className="panel connection-guide-panel" aria-labelledby="connection-guide">
      <div className="panel-head"><h2 id="connection-guide">What the states mean</h2></div>
      <ul className="connection-guide">{connectionOrder.map(state => <li key={state}>
        <span className="connection-mark" data-tone={connectionStates[state].tone}><ConnectionIcon state={state} size={17} still /></span>
        <span><strong>{connectionStates[state].label}</strong><small>{connectionStates[state].meaning}</small></span>
      </li>)}</ul>
    </section>
  </div>;
}

const mockBlockHeight = 1_284_391;

/**
 * Development builds only: `actual` with a sample state and height, so every state, and the block
 * row, can be viewed. The page marks it [mock].
 */
export function mockSnapshot(state: ConnectionState, actual: ConnectionSnapshot): ConnectionSnapshot {
  return { ...actual, state, blockHeight: state === "live" || state === "stalled" || state === "reconnecting" ? mockBlockHeight : null };
}

export function ConnectionMockPicker({ value, onChange }: { value: ConnectionState | ""; onChange: (value: ConnectionState | "") => void }) {
  return <label className="connection-mock" data-theme="dark"><span>[mock]</span><select value={value} onChange={event => onChange(connectionOrder.find(state => state === event.target.value) ?? "")} aria-label="Mock connection state">
    <option value="">Actual state</option>
    {connectionOrder.map(state => <option key={state} value={state}>{connectionStates[state].label}</option>)}
  </select></label>;
}
