import { useState } from "react";
import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import "./no-wallet.css";

/** The copy of one page's card, and, where the page offers it, of tracking a wallet instead. */
export type NoWalletCopy = {
  readonly heading: string;
  readonly body: string;
  readonly track?: { readonly heading: string; readonly body: string; readonly note: string };
};

/**
 * A page of a profile without any wallet: the page's own empty state, blurred and inert, behind a
 * card that offers to create or import a wallet and, on pages that read one, to track a wallet
 * instead. What sits behind the blur is the real page, never sample data.
 */
export function NoWalletOverlay({ name, copy, onCreate, onImport, onTrack, children }: { name: string; copy: NoWalletCopy; onCreate: () => void; onImport: () => void; onTrack?: () => void; children: ReactNode }) {
  const [tracking, setTracking] = useState(false);
  const track = onTrack && copy.track;
  return <div className="no-wallet">
    <div className="no-wallet-behind" inert aria-hidden="true">{children}</div>
    <section className="no-wallet-card" aria-labelledby="no-wallet-heading">
      {tracking && track ? <>
        <h2 id="no-wallet-heading">{track.heading}</h2>
        <p>{track.body}</p>
        <p className="no-wallet-note">{track.note}</p>
        <div className="no-wallet-actions"><button type="button" className="button button-ghost" onClick={() => setTracking(false)}>Back</button><button type="button" className="button button-primary" onClick={onTrack}>Continue <ArrowRight size={16} /></button></div>
      </> : <>
        <p className="no-wallet-greeting">Hello, {name}.</p>
        <h2 id="no-wallet-heading">{copy.heading}</h2>
        <p>{copy.body}</p>
        <div className="no-wallet-actions"><button type="button" className="button button-primary" onClick={onCreate}>Create a wallet</button><button type="button" className="button button-secondary" onClick={onImport}>Import your wallet</button></div>
        {track && <button type="button" className="text-link no-wallet-track" onClick={() => setTracking(true)}>Track a wallet instead <ArrowRight size={14} /></button>}
      </>}
    </section>
  </div>;
}

export const overviewCopy: NoWalletCopy = {
  heading: "You haven't added a wallet yet",
  body: "Create a new wallet or import one you already have with its recovery phrase. Your balance and recent activity will appear here.",
};
