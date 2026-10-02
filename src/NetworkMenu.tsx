import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Globe2 } from "lucide-react";
import type { NetworkSetting } from "./network";

/**
 * The networks the menu lists, in order. A profile can only be on the devnet today: the SDK has no
 * testnet or mainnet profile, so those are listed but cannot be chosen.
 */
const NETWORKS: readonly { id: string; name: string; detail: string; available: boolean }[] = [
  { id: "devnet", name: "IceRoot Devnet", detail: "Development network", available: true },
  { id: "testnet", name: "IceRoot Testnet", detail: "Not available yet", available: false },
  { id: "mainnet", name: "IceRoot Mainnet", detail: "Not available yet", available: false },
];

export function networkName(kind: NetworkSetting["kind"]): string {
  return NETWORKS.find(network => network.id === kind)?.name ?? "IceRoot Devnet";
}

/** The network list. The profile's network is marked; a network the wallet cannot open is disabled. */
export function NetworkOptions({ current, onClose }: { current: NetworkSetting["kind"]; onClose: () => void }) {
  return <div className="network-options" role="group" aria-label="Networks">
    {NETWORKS.map(network => {
      const selected = network.id === current;
      return <button key={network.id} type="button" className={selected ? "selected" : ""} disabled={!network.available} aria-pressed={selected} onClick={onClose}>
        <span className="network-option-icon"><Globe2 size={16} /></span>
        <span><strong>{network.name}</strong><small>{network.detail}</small></span>
        {selected && <Check size={16} />}
      </button>;
    })}
  </div>;
}

/** The network button beside a page heading, with its menu. Escape or a click outside closes it. */
export function HeadingNetworkButton({ current }: { current: NetworkSetting["kind"] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", escape); };
  }, [open]);
  const name = networkName(current);
  return <div className="heading-network" ref={root}>
    <button type="button" className="heading-network-button" aria-expanded={open} aria-label={`${name}, choose network`} onClick={() => setOpen(!open)}>
      <Globe2 size={16} /><span>{name}</span><ChevronDown size={15} />
    </button>
    {open && <NetworkOptions current={current} onClose={() => setOpen(false)} />}
  </div>;
}
