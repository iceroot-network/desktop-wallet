import { useCallback, useRef, useState } from "react";
import { Check, ChevronDown, Layers, WalletMinimal } from "lucide-react";
import { useDismiss } from "./useDismiss";

/** What the portfolio card shows: every wallet the holder holds, or one wallet. */
export type WalletScope = "all" | { readonly walletId: string };
export type ScopeWallet = { readonly id: string; readonly name: string; readonly detail: string };

export function scopedWalletId(scope: WalletScope): string | null {
  return scope === "all" ? null : scope.walletId;
}

/** The button above the portfolio total that chooses its scope, with its menu. */
export function WalletScopePicker({ wallets, scope, onScope }: { wallets: readonly ScopeWallet[]; scope: WalletScope; onScope: (scope: WalletScope) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root);
  const chosen = wallets.find(wallet => wallet.id === scopedWalletId(scope)) ?? null;
  const label = chosen ? chosen.name : "All wallets";
  const choose = (next: WalletScope) => { onScope(next); setOpen(false); };
  return <div className="scope-picker" ref={root}>
    <button type="button" className="scope-picker-button" aria-expanded={open} aria-label={`Showing ${label}, choose a wallet`} onClick={() => setOpen(!open)}>
      {chosen ? <WalletMinimal size={15} /> : <Layers size={15} />}<span>{label}</span><ChevronDown size={14} />
    </button>
    {open && <div className="scope-options" role="group" aria-label="Wallets">
      <button type="button" aria-pressed={!chosen} className={chosen ? "" : "selected"} onClick={() => choose("all")}>
        <span className="scope-option-icon"><Layers size={15} /></span><span><strong>All wallets</strong><small>Total portfolio</small></span>{!chosen && <Check size={15} />}
      </button>
      {wallets.map(wallet => {
        const selected = chosen?.id === wallet.id;
        return <button key={wallet.id} type="button" aria-pressed={selected} className={selected ? "selected" : ""} onClick={() => choose({ walletId: wallet.id })}>
          <span className="scope-option-icon"><WalletMinimal size={15} /></span><span><strong>{wallet.name}</strong><small>{wallet.detail}</small></span>{selected && <Check size={15} />}
        </button>;
      })}
    </div>}
  </div>;
}
