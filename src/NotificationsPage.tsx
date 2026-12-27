// The Notifications page: each wallet's alert rule, and the alerts that arrived while the profile
// is open (alerts.ts). Its rule settings also serve the track flow (TrackWalletFlow.tsx). Full
// addresses wrap and are never cut short. Privacy mode hides addresses and the rule's amounts on
// the page; the settings' inputs show what the holder types, as the send flow's amount input does.
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Bell, Plus } from "lucide-react";
import type { Network } from "./chainTypes";
import { boundText, ruleFrom, ruleSummary, type ShownAlert } from "./alerts";
import { errorText } from "./network";
import type { AlertRule, WalletReference } from "./storage";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import "./notifications.css";

/** An address in privacy mode, as the wallet band, Contacts and Accounts show it. */
const HIDDEN_ADDRESS = "••••••••••••";

/**
 * The visible label of a row's button. Its accessible name adds the wallet's name, such as
 * "Edit alerts, Main", so the buttons stay apart when read out of their rows.
 */
const toggleLabel = (wallet: WalletReference) => wallet.alerts ? "Edit alerts" : "Set alerts";

/**
 * The alert rule of a wallet: its range in the network's token and its direction. `labelledBy`:
 * the id of a heading on the page that already names the settings, such as a flow step's, which
 * then names them in place of a heading of their own.
 */
export function AlertSettings({ net, rule, labelledBy, onSave, onRemove, onCancel }: { net: Network; rule?: AlertRule; labelledBy?: string; onSave: (rule: AlertRule) => Promise<void>; onRemove?: () => Promise<void>; onCancel: () => void }) {
  const id = useId();
  const [direction, setDirection] = useState<AlertRule["direction"]>(rule?.direction ?? "both");
  const [minimum, setMinimum] = useState(boundText(net, rule?.minUnits));
  const [maximum, setMaximum] = useState(boundText(net, rule?.maxUnits));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault(); if (busy) return; setError("");
    let next: AlertRule;
    try { next = ruleFrom(net, direction, minimum, maximum); }
    catch (reason) { setError(errorText(reason, `Enter an amount in ${nativeTicker(net)}`)); return; }
    setBusy(true);
    try { await onSave(next); }
    catch (reason) { setError(errorText(reason, "Your changes could not be saved")); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!onRemove || busy) return; setError(""); setBusy(true);
    try { await onRemove(); }
    catch (reason) { setError(errorText(reason, "Your changes could not be saved")); }
    finally { setBusy(false); }
  }
  const choices = [["incoming", "Incoming"], ["outgoing", "Outgoing"], ["both", "Both"]] as const;
  return <form className="alert-settings" onSubmit={save} aria-labelledby={labelledBy ?? `${id}-heading`}>
    {!labelledBy && <h3 id={`${id}-heading`}>Notification settings</h3>}
    <fieldset className="alert-range"><legend>Amount in {nativeTicker(net)}</legend>
      <label className="field"><span>Minimum</span><input inputMode="decimal" maxLength={40} value={minimum} disabled={busy} onChange={event => setMinimum(event.target.value)} /></label>
      <label className="field"><span>Maximum</span><input inputMode="decimal" maxLength={40} value={maximum} disabled={busy} onChange={event => setMaximum(event.target.value)} /></label>
    </fieldset>
    <p className="flow-note">You're notified when a transfer to or from this wallet falls within this range. It's checked with each new block while IceRoot is open and connected. Transfers made while it's closed aren't reported.</p>
    <div className="segmented" role="group" aria-label="Direction">{choices.map(([value, label]) => <button key={value} type="button" aria-pressed={direction === value} className={direction === value ? "selected" : ""} disabled={busy} onClick={() => setDirection(value)}>{label}</button>)}</div>
    {error && <p className="flow-error" role="alert">{error}</p>}
    <div className="flow-actions">{onRemove && <button type="button" className="button button-ghost" disabled={busy} onClick={() => void remove()}>Turn off alerts</button>}<button type="button" className="button button-ghost" disabled={busy} onClick={onCancel}>Cancel</button><button type="submit" className="button button-primary" disabled={busy}>Save settings</button></div>
  </form>;
}

/**
 * `net`: the connection, for the token's decimals and symbol; without one the settings stay
 * closed. `error`: the read-error line, or "" when no read of an alerted wallet has failed.
 */
export function NotificationsPage(props: { net: Network | null; wallets: readonly WalletReference[]; alerts: readonly ShownAlert[]; error: string; privacy: boolean; kindLabel: (wallet: WalletReference) => string; onTrack?: () => void; onSave: (id: string, alerts: AlertRule | null) => Promise<void> }) {
  const id = useId();
  const [editing, setEditing] = useState<string | null>(null);
  // Each row's Set alerts or Edit alerts button, which stays on the page while the row's settings
  // are open. When the settings close with focus inside the row, or with focus lost to the page as
  // a disabled button loses it, that button takes the focus once they are gone; focus the holder
  // moved elsewhere stays there.
  const toggles = useRef(new Map<string, HTMLButtonElement>()).current;
  const focusBack = useRef<string | null>(null);
  useLayoutEffect(() => {
    const walletId = focusBack.current;
    focusBack.current = null;
    if (walletId !== null && editing === null) toggles.get(walletId)?.focus();
  }, [editing, toggles]);
  function close(walletId: string) {
    const active = document.activeElement;
    if (!active || active === document.body || toggles.get(walletId)?.closest("li")?.contains(active)) focusBack.current = walletId;
    setEditing(null);
  }
  const anyRule = props.wallets.some(wallet => wallet.alerts);
  const alerts = props.alerts.filter(alert => alert.nethash === props.net?.chain.nethash);
  return <div className="notifications-page">
    {!anyRule && <section className="panel notifications-empty" aria-labelledby={`${id}-empty`}>
      <span className="simple-empty-icon"><Bell size={27} /></span>
      <h2 id={`${id}-empty`}>Get alerts for wallet activity</h2>
      <p>Set alerts for your own wallets, or track any other wallet, then choose which transfers should alert you. Alerts appear in IceRoot while this profile is open and connected.</p>
      {props.onTrack && <button type="button" className="button button-primary" disabled={!props.net} onClick={props.onTrack}><Plus size={16} /> Track a wallet</button>}
      {!props.net && <p className="flow-note">Connect to the network first.</p>}
    </section>}
    {props.error && <div className="error-banner" role="alert">{props.error}</div>}
    {props.wallets.length > 0 && <section className="panel" aria-labelledby={`${id}-wallets`}><div className="panel-head"><h2 id={`${id}-wallets`}>Your wallets and tracked wallets</h2></div>
      <ul className="notification-wallets">{props.wallets.map(wallet => <li key={wallet.id}>
        <div className="notification-wallet"><strong>{wallet.name}</strong><small>{props.kindLabel(wallet)}</small><code>{props.privacy ? HIDDEN_ADDRESS : wallet.address}</code>
          <span>{ruleSummary(props.net, wallet.alerts, props.privacy)}</span>
          <button type="button" className="button button-secondary" ref={element => { if (element) toggles.set(wallet.id, element); else toggles.delete(wallet.id); }} disabled={!props.net} aria-expanded={editing === wallet.id} aria-label={`${toggleLabel(wallet)}, ${wallet.name}`} onClick={() => setEditing(editing === wallet.id ? null : wallet.id)}>{toggleLabel(wallet)}</button></div>
        {editing === wallet.id && props.net && <AlertSettings net={props.net} rule={wallet.alerts} onSave={async rule => { await props.onSave(wallet.id, rule); close(wallet.id); }}
          onRemove={wallet.alerts ? async () => { await props.onSave(wallet.id, null); close(wallet.id); } : undefined} onCancel={() => close(wallet.id)} />}
      </li>)}</ul></section>}
    {anyRule && <section className="panel" aria-labelledby={`${id}-recent`}><div className="panel-head"><h2 id={`${id}-recent`}>Alerts while this profile is open</h2></div>
      {alerts.length === 0 ? <p className="notifications-none">New alerts for this network appear here.</p> : <ol className="alert-list" aria-labelledby={`${id}-recent`}>{alerts.map(alert => { const text = props.privacy ? alert.hidden : alert.text; return <li key={alert.key}><strong>{text.title}</strong><span>{text.body}</span><small className="alert-network">{alert.network}</small></li>; })}</ol>}</section>}
  </div>;
}
