import { KeyRound, ScanEye, Wallet2, WalletMinimal } from "lucide-react";
import type { WalletReference } from "./storage";
import "./no-wallet.css";

/** The copy of one empty-state card. */
export type NoWalletCopy = {
  readonly heading: string;
  readonly body: string;
};

/**
 * Clean, non-blocking inline empty-state card for profiles with zero wallets.
 * Always offers Create wallet, Import wallet, and Track wallet without blurring or blocking the page.
 */
export function EmptyWalletCard({
  name,
  copy,
  notice,
  onCreate,
  onImport,
  onTrack,
}: {
  name: string | null;
  copy: NoWalletCopy;
  notice?: string;
  onCreate: () => void;
  onImport: () => void;
  onTrack: () => void;
}) {
  return (
    <section className="panel empty-wallet-card" aria-labelledby="empty-wallet-heading">
      {name && <p className="no-wallet-greeting">Hello, {name}.</p>}
      <h2 id="empty-wallet-heading">{copy.heading}</h2>
      <p>{copy.body}</p>
      {notice && <p className="no-wallet-note" role="status">{notice}</p>}
      <div className="no-wallet-actions">
        <button type="button" className="button button-primary" onClick={onCreate}>
          <WalletMinimal size={16} /> Create wallet
        </button>
        <button type="button" className="button button-secondary" onClick={onImport}>
          <KeyRound size={16} /> Import wallet
        </button>
        <button type="button" className="button button-ghost" onClick={onTrack}>
          <ScanEye size={16} /> Track wallet
        </button>
      </div>
    </section>
  );
}

/**
 * Clean inline prompt for signing operations (Send, Burn, Vote, Names) when a profile has zero
 * wallets or currently has a Track-only wallet selected. When the profile also holds signing
 * wallets, offers a one-click wallet switcher right in place.
 */
export function SigningWalletPrompt({
  actionLabel,
  trackedWalletName,
  signingWallets,
  limitNotice,
  onSelectWallet,
  onCreate,
  onImport,
}: {
  actionLabel: string;
  trackedWalletName?: string;
  signingWallets: readonly WalletReference[];
  limitNotice?: string;
  onSelectWallet: (id: string) => void;
  onCreate: () => void;
  onImport: () => void;
}) {
  return (
    <section className="panel signing-wallet-prompt" aria-label={`Signing wallet required to ${actionLabel}`}>
      <div className="signing-wallet-head">
        <span className="signing-wallet-icon" aria-hidden="true"><Wallet2 size={22} /></span>
        <div>
          <h2>{trackedWalletName ? `${trackedWalletName} is view-only` : "No signing wallet yet"}</h2>
          <p>
            {limitNotice ?? (trackedWalletName
              ? `Tracked wallets follow public on-chain data and cannot sign transactions. Switch to a signing wallet, or create or import one to ${actionLabel}.`
              : `Create a new wallet or import an existing recovery phrase to ${actionLabel}.`)}
          </p>
        </div>
      </div>
      {signingWallets.length > 0 && (
        <div className="signing-wallet-switcher">
          <span className="signing-wallet-label">Switch to a signing wallet</span>
          <div className="signing-wallet-list">
            {signingWallets.map(wallet => (
              <button
                key={wallet.id}
                type="button"
                className="button button-secondary"
                onClick={() => onSelectWallet(wallet.id)}
              >
                Use {wallet.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {!limitNotice && <div className="no-wallet-actions">
        <button type="button" className="button button-primary" onClick={onCreate}>
          <WalletMinimal size={16} /> Create wallet
        </button>
        <button type="button" className="button button-secondary" onClick={onImport}>
          <KeyRound size={16} /> Import wallet
        </button>
      </div>}
    </section>
  );
}

export const assetsCopy: NoWalletCopy = {
  heading: "Your assets will appear here",
  body: "Create a new wallet, import an existing recovery phrase, or track any public address to view balances and native assets.",
};

export const activityCopy: NoWalletCopy = {
  heading: "Your activity will appear here",
  body: "Create a new wallet, import an existing recovery phrase, or track any public address to follow its transaction history.",
};

export const receiveCopy: NoWalletCopy = {
  heading: "Add a wallet to receive",
  body: "Create a new wallet, import one you already have, or track an address to view its receive details and QR code.",
};

export const overviewCopy: NoWalletCopy = {
  heading: "You haven't added a wallet yet",
  body: "Explore Validators and Settings anytime, or create, import, or track a wallet here when you’re ready.",
};
