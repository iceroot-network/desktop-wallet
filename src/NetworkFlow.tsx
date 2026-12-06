import { Flow } from "./Flow";
import { NetworkPicker } from "./NetworkPicker";
import type { NetworkSetting } from "./network";
import type { PickedNetwork } from "./networks";

/**
 * Select network, from the sidebar menu or Settings: the picker on its own page. The choice replaces
 * the profile's network once confirmed, and the wallet connects to it without a restart. The
 * profile's wallets stay, but only the addresses of the connected network are read: another
 * network's addresses are listed as not readable here, so an account is never shown as funded on a
 * network it was not made on.
 */
export function NetworkFlow({ current, onSwitch, onExit }: { current: NetworkSetting; onSwitch: (picked: PickedNetwork) => void | Promise<void>; onExit: () => void }) {
  return <Flow title="Select network" steps={[{ id: "network", title: "Network", summary: "Mainnet, Testnet, Devnet or Custom" }]} current={0} onExit={onExit}>
    <div className="flow-form">
      <p className="flow-intro">Choose the network this profile connects to. You can change it at any time.</p>
      <NetworkPicker initial={current} confirmLabel="Use this network" onConfirm={onSwitch} />
    </div>
  </Flow>;
}
