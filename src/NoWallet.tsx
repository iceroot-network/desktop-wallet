import { Fragment, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { readSetting, writeSetting } from "./deviceSettings";
import { SIGNING_UNAVAILABLE_TEXT } from "./signing";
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
export function NoWalletOverlay({ name, copy, notice, canCreate = true, onCreate, onImport, onTrack, children }: { name: string; copy: NoWalletCopy; notice?: string; canCreate?: boolean; onCreate: () => void; onImport: () => void; onTrack?: () => void; children: ReactNode }) {
  const [tracking, setTracking] = useState(false);
  const track = onTrack && copy.track;
  // A step change moves the focus with it: to the tracking step's heading, and back to the button
  // that opened it. The first render leaves the focus where it is.
  const heading = useRef<HTMLHeadingElement>(null);
  const trackButton = useRef<HTMLButtonElement>(null);
  const changed = useRef(false);
  useEffect(() => {
    if (!changed.current) { changed.current = true; return; }
    (tracking ? heading.current : trackButton.current)?.focus();
  }, [tracking]);
  return <div className="no-wallet">
    <div className="no-wallet-behind" inert aria-hidden="true">{children}</div>
    <section className="no-wallet-card" aria-labelledby="no-wallet-heading">
      {tracking && track ? <Fragment key="track">
        <h2 id="no-wallet-heading" ref={heading} tabIndex={-1}>{track.heading}</h2>
        <p>{track.body}</p>
        <p className="no-wallet-note">{track.note}</p>
        <div className="no-wallet-actions"><button type="button" className="button button-ghost" onClick={() => setTracking(false)}>Back</button><button type="button" className="button button-primary" onClick={onTrack}>Continue <ArrowRight size={16} /></button></div>
      </Fragment> : <Fragment key="offer">
        <p className="no-wallet-greeting">Hello, {name}.</p>
        <h2 id="no-wallet-heading" tabIndex={-1}>{copy.heading}</h2>
        <p>{copy.body}</p>
        {notice && <p className="no-wallet-note" role="status">{notice}</p>}
        {!canCreate && <p className="no-wallet-note" role="status">{SIGNING_UNAVAILABLE_TEXT}</p>}
        <div className="no-wallet-actions"><button type="button" className="button button-primary" disabled={!canCreate} onClick={onCreate}>Create a wallet</button><button type="button" className="button button-secondary" disabled={!canCreate} onClick={onImport}>Import your wallet</button></div>
        {track && <button ref={trackButton} type="button" className="text-link no-wallet-track" onClick={() => setTracking(true)}>Track a wallet instead <ArrowRight size={14} /></button>}
      </Fragment>}
    </section>
  </div>;
}

/** Today on this device, as YYYY-MM-DD in local time. */
function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Whether the reminder to add a wallet has not been shown on this device today. */
export function reminderDue(): boolean {
  try { return readSetting("walletReminder") !== today(); } catch { return false; }
}

/** Counts the reminder as shown today, as skipping the welcome step does. */
export function markReminded() {
  try { writeSetting("walletReminder", today()); } catch { return; }
}

/**
 * Asks a profile without a wallet whether to add one. Escape, like "Not now", closes it wherever
 * focus is, since the app behind it is inert. Focus starts on Create and, when the dialog closes,
 * returns to where it was, or to the page's offer when that place is gone.
 */
export function WalletReminder({ onCreate, onImport, onDismiss }: { onCreate: () => void; onImport: () => void; onDismiss: () => void }) {
  const create = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    create.current?.focus();
    return () => {
      const back = previous?.isConnected && !previous.closest("[inert]") ? previous : document.getElementById("no-wallet-heading");
      back?.focus();
    };
  }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onDismiss(); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onDismiss]);
  return <div className="modal-backdrop">
    <section className="modal wallet-reminder" role="dialog" aria-modal="true" aria-labelledby="wallet-reminder-heading">
      <div className="modal-body">
        <h2 id="wallet-reminder-heading">Ready to add your first wallet?</h2>
        <p className="modal-intro">Your profile is set up. Add a wallet when you're ready to send, receive and vote on the IceRoot network.</p>
        <div className="no-wallet-actions"><button ref={create} type="button" className="button button-primary" onClick={onCreate}>Create a wallet</button><button type="button" className="button button-secondary" onClick={onImport}>Import your wallet</button><button type="button" className="button button-ghost" onClick={onDismiss}>Not now</button></div>
      </div>
    </section>
  </div>;
}

const trackingNote = "Tracking is view-only and shows public data read from the IceRoot network. You can't send, sign or vote from a tracked wallet. Only its recovery phrase can authorize its transactions.";

export const assetsCopy: NoWalletCopy = {
  heading: "Your assets will appear here",
  body: "Create a new wallet or import one you already have to see its assets. You can also track any wallet without importing it.",
  track: { heading: "Track a wallet's assets", body: "Follow any wallet on the IceRoot network without importing it. Enter its address on the next step to see its balance.", note: trackingNote },
};

export const activityCopy: NoWalletCopy = {
  heading: "Your activity will appear here",
  body: "Create a new wallet or import one you already have to see its transactions. You can also track any wallet without importing it.",
  track: { heading: "Track a wallet's activity", body: "Follow any wallet on the IceRoot network without importing it. Enter its address on the next step to see its transactions, updated with each new block while IceRoot is connected.", note: trackingNote },
};

export const overviewCopy: NoWalletCopy = {
  heading: "You haven't added a wallet yet",
  body: "Create a new wallet or import one you already have with its recovery phrase. Your balance and recent activity will appear here.",
};
