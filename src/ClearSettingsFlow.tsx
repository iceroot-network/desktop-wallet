import { useState } from "react";
import { ArrowRight, Check, RotateCcw } from "lucide-react";
import { Flow } from "./Flow";
import "./wallet-flows.css";

/** One device preference as Clear settings lists it: its name in the app and the value it returns to. */
export type SettingReset = { readonly label: string; readonly value: string };

/**
 * Clear settings: each device preference and the value it returns to, then the result. Nothing
 * changes before the holder confirms. `onClear` returns the names of the preferences this device
 * did not reset.
 */
export function ClearSettingsFlow({ resets, onClear, onExit }: { resets: readonly SettingReset[]; onClear: () => readonly string[]; onExit: () => void }) {
  const [kept, setKept] = useState<readonly string[] | null>(null);
  const done = kept !== null;
  return <Flow title="Clear settings" steps={[{ id: "review", title: "Review" }, { id: "result", title: "Result" }]} current={done ? 1 : 0} onExit={onExit} outcome={done ? (kept.length ? "neutral" : "success") : undefined}>
    {done ? <div className="flow-result" role="status"><span className={`flow-result-icon${kept.length ? " neutral" : ""}`}><Check size={32} /></span>
        <h3>Settings reset.</h3><p>{kept.length ? `This device could not reset: ${kept.join(", ")}. They keep their stored values when the wallet starts again.` : "This device's settings are back to their defaults."}</p>
        <div className="flow-actions"><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div></div>
      : <div className="flow-form"><span className="flow-symbol"><RotateCcw size={24} /></span><h3 className="flow-question">Reset settings on this device?</h3><p className="flow-intro">Each setting below goes back to its default for every profile on this device.</p>
        <dl className="flow-facts">{resets.map(reset => <div key={reset.label}><dt>{reset.label}</dt><dd><strong>{reset.value}</strong></dd></div>)}</dl>
        <p className="flow-note">Profiles, wallets, contacts, keystores and each profile's network and preferences stay as they are. Permissions you gave in your system settings, such as notifications, do not change.</p>
        <div className="flow-actions"><button className="button button-ghost" onClick={onExit}>Cancel</button><button className="button button-primary" onClick={() => setKept(onClear())}>Clear settings</button></div></div>}
  </Flow>;
}
