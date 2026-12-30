import { LoaderCircle, Pause, RefreshCw, ShieldAlert, Unlink } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { calendarTooltip, formatCalendarTime, type CalendarMode } from "./calendar";
import { blockHeightText, connectionOrder, connectionStates } from "./connection";
import type { ConnectionSnapshot, ConnectionState } from "./connection";
import "./connection-status.css";

const icons: Record<Exclude<ConnectionState, "live">, LucideIcon> = {
  syncing: LoaderCircle,
  "sync-unknown": RefreshCw,
  connecting: LoaderCircle,
  reconnecting: RefreshCw,
  stalled: Pause,
  offline: Unlink,
  "untrusted-rpc": ShieldAlert
};

/** A still icon draws the state's shape without its motion, as in the status guide. */
function ConnectionIcon({ state, size, still = false }: { state: ConnectionState; size: number; still?: boolean }) {
  if (state === "live") return <span className={`connection-dot${still ? "" : " is-pulsing"}`} aria-hidden="true" />;
  const Icon = icons[state];
  const motion = still ? "" : state === "connecting" || state === "syncing" ? " is-turning" : state === "reconnecting" ? " is-turning-slow" : "";
  return <Icon size={size} className={`connection-icon${motion}`} aria-hidden="true" />;
}

/** A developer detail: callers pass showBlock only in dev mode, and the tag marks it as such. */
function BlockHeight({ text }: { text: string }) {
  return <span className="connection-block">block {text}<span className="dev-tag">dev</span></span>;
}

/** The chip and the block height share the top bar's theme. */
export function ConnectionRow({ snapshot, showBlock, onOpen }: { snapshot: ConnectionSnapshot; showBlock: boolean; onOpen: () => void }) {
  const copy = connectionStates[snapshot.state];
  const block = showBlock ? blockHeightText(snapshot) : null;
  // Only the chip is live, so a moving block height is never announced.
  return <div className="connection-row">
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
export function ConnectionDetails({ snapshot, network, calendar = "iso" }: { snapshot: ConnectionSnapshot; network: string; calendar?: CalendarMode }) {
  const copy = connectionStates[snapshot.state];
  const block = blockHeightText(snapshot);
  const lastErrorIso = snapshot.lastError ? new Date(snapshot.lastError.at).toISOString() : undefined;
  return <div className="connection-page">
    <section className="panel connection-summary" data-tone={copy.tone}>
      <span className="connection-art"><ConnectionIcon state={snapshot.state} size={30} /></span>
      <h2>{copy.label}</h2>
      <p className="connection-meaning">{copy.meaning}</p>
      <p className="connection-action">{copy.action}</p>
      <dl className="connection-facts">
        <div><dt>Network</dt><dd>{network}</dd></div>
        <div><dt>Relay</dt><dd><code>{snapshot.relay ?? "None"}</code></dd></div>
        <div><dt>Chain identity</dt><dd>{snapshot.nethash ? <code>{snapshot.nethash}</code> : "Pinned on first connection"}</dd></div>
        <div><dt>Block height</dt><dd>{block ?? "Not read yet"}</dd></div>
        <div><dt>Last error</dt><dd>{snapshot.lastError ? <>{snapshot.lastError.text} (<time dateTime={lastErrorIso} title={calendarTooltip(snapshot.lastError.at, calendar, "time")}>{formatCalendarTime(snapshot.lastError.at, calendar)}</time>)</> : "None"}</dd></div>
      </dl>
    </section>
    <section className="panel connection-guide-panel" aria-labelledby="connection-guide">
      <div className="panel-head"><h2 id="connection-guide">What the states mean</h2></div>
      <ConnectionStatesGuide />
    </section>
  </div>;
}

/** Every connection state with its mark and what it means: the Connection page and Settings show it. */
export function ConnectionStatesGuide() {
  return <ul className="connection-guide">{connectionOrder.map(state => <li key={state}>
    <span className="connection-mark" data-tone={connectionStates[state].tone}><ConnectionIcon state={state} size={17} still /></span>
    <span><strong>{connectionStates[state].label}</strong><small>{connectionStates[state].meaning}</small></span>
  </li>)}</ul>;
}
