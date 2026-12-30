import { useCallback, useRef, useState } from "react";
import { Check, ChevronDown, Layers } from "lucide-react";
import { localDisplayNames } from "./storage";
import { WalletIcon } from "./WalletIcon";
import { useDismiss } from "./useDismiss";

/** What the portfolio card shows: every wallet the holder holds, or one wallet. */
export type WalletScope = "all" | { readonly walletId: string };
export type ScopeWallet = { readonly id: string; readonly name: string; readonly icon?: string; readonly detail: string };

export function scopedWalletId(scope: WalletScope): string | null {
  return scope === "all" ? null : scope.walletId;
}

/** The button above the portfolio total that chooses its scope, with its menu. */
export function WalletScopePicker({ wallets, labels, scope, onScope }: { labels?: ReadonlyMap<string, string>; wallets: readonly ScopeWallet[]; scope: WalletScope; onScope: (scope: WalletScope) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root);
  const chosen = wallets.find(wallet => wallet.id === scopedWalletId(scope)) ?? null;
  const names = labels ?? localDisplayNames(wallets, "Wallet");
  const label = chosen ? names.get(chosen.id) ?? chosen.name : "All wallets";
  // Closing from inside the menu (a choice, or Escape) hands the focus back to the button; a press outside leaves it where the holder put it.
  const closeToTrigger = () => { setOpen(false); trigger.current?.focus(); };
  const choose = (next: WalletScope) => { onScope(next); closeToTrigger(); };
  return <div className="scope-picker" ref={root} onKeyDown={event => { if (event.key === "Escape" && open) closeToTrigger(); }}>
    <button type="button" ref={trigger} className="scope-picker-button" aria-expanded={open} aria-label={`Showing ${label}, choose a wallet`} onClick={() => setOpen(!open)}>
      {chosen ? <WalletIcon name={chosen.name} value={chosen.icon} /> : <Layers size={15} />}<span>{label}</span><ChevronDown size={14} />
    </button>
    {open && <div className="scope-options" role="group" aria-label="Wallets">
      <button type="button" aria-pressed={!chosen} className={chosen ? "" : "selected"} onClick={() => choose("all")}>
        <span className="scope-option-icon"><Layers size={15} /></span><span><strong>All wallets</strong><small>Total portfolio</small></span>{!chosen && <Check size={15} />}
      </button>
      {wallets.map(wallet => {
        const selected = chosen?.id === wallet.id;
        return <button key={wallet.id} type="button" aria-pressed={selected} className={selected ? "selected" : ""} onClick={() => choose({ walletId: wallet.id })}>
          <span className="scope-option-icon"><WalletIcon name={wallet.name} value={wallet.icon} /></span><span><strong>{names.get(wallet.id) ?? wallet.name}</strong><small>{wallet.detail}</small></span>{selected && <Check size={15} />}
        </button>;
      })}
    </div>}
  </div>;
}
