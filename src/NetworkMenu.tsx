import { useCallback, useRef, useState, type RefObject } from "react";
import { Check, ChevronDown, Globe2 } from "lucide-react";
import type { NetworkSetting } from "./network";
import { isDevnetSetting, visibleNetworkChoices, type SelectableNetwork } from "./networks";
import { useDismiss } from "./useDismiss";

/**
 * The name shown for a network: the one its configuration gave once connected ("Devnet"), else the
 * kind of the profile's setting. The Devnet preset is stored as a custom network (the saved state
 * knows testnet and custom only), so it is told apart by its addresses and labelled Devnet.
 */
export function networkLabel(setting: Pick<NetworkSetting, "kind" | "relay" | "indexer"> | null, chainName?: string | null): string {
  if (chainName) return chainName.charAt(0).toUpperCase() + chainName.slice(1);
  if (!setting) return "Network";
  if (setting.kind === "custom" && isDevnetSetting(setting)) return "Devnet";
  return setting.kind === "testnet" ? "Testnet" : "Custom network";
}

/** The network list. The profile's network is marked; Mainnet is shown and cannot be chosen yet. */
export function NetworkOptions({ current, name, devMode = false, onChoose, onClose, box }: { box?: RefObject<HTMLDivElement | null>; devMode?: boolean; current: NetworkSetting | null; name?: string | null; onChoose: (id: SelectableNetwork) => void; onClose: () => void }) {
  const choices = visibleNetworkChoices(devMode);
  return <div ref={box} className="network-options" role="group" aria-label="Networks">
    {current && <button type="button" className="selected" aria-pressed="true" onClick={onClose}>
      <span className="network-option-icon"><Globe2 size={16} /></span>
      <span><strong>{networkLabel(current, name)}</strong><small>Connected network</small></span><Check size={16} />
    </button>}
    {choices.map(choice => <button key={choice.id} type="button" disabled={!choice.available} aria-pressed="false" onClick={() => { onClose(); if (choice.id !== "mainnet") onChoose(choice.id); }}>
      <span className="network-option-icon"><Globe2 size={16} /></span>
      <span><strong>{choice.name}</strong><small>{choice.detail}</small></span>
    </button>)}
  </div>;
}

/** The network button beside a page heading, with its menu. Escape or a click outside closes it. */
export function HeadingNetworkButton({ current, name, devMode, onChoose }: { devMode?: boolean; current: NetworkSetting | null; name?: string | null; onChoose: (id: SelectableNetwork) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root);
  const label = networkLabel(current, name);
  return <div className="heading-network" ref={root}>
    <button type="button" className="heading-network-button" aria-expanded={open} aria-label={`${label}, choose network`} onClick={() => setOpen(!open)}>
      <Globe2 size={16} /><span>{label}</span><ChevronDown size={15} />
    </button>
    {open && <NetworkOptions devMode={devMode} current={current} name={name} onChoose={onChoose} onClose={() => setOpen(false)} />}
  </div>;
}
