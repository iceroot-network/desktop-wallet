import { useEffect, useId, useRef } from "react";
import { Check, ScanEye } from "lucide-react";
import { indexOf, phraseGroups } from "./accounts";
import type { WalletReference } from "./storage";
import "./settings-wallets.css";

/** How each kind of wallet reference is labelled. */
export const KIND_LABEL: Record<WalletReference["kind"], string> = { phrase: "Wallet", watch: "Tracked", workspace: "Preview entry, no key" };

/** Up to two initials of `value`, from its first two words. */
export function initials(value: string): string {
  return value.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? "").join("");
}

/** One line of the Settings wallet list: a wallet, the kind text under its name, and the lines nested under it. */
export type SettingsLine = { readonly wallet: WalletReference; readonly kind: string; readonly nested: readonly SettingsLine[] };

/** The kind text of a recovery-phrase wallet's line: its address index, and at index 0 that it is the wallet itself. */
function phraseKind(wallet: WalletReference): string {
  const index = indexOf(wallet);
  return index === 0 ? "Wallet · address index 0" : `Address index ${index}`;
}

/**
 * The lines of the Settings wallet list, in order. Recovery-phrase wallets come first, grouped by
 * phrase as the Accounts page groups them (accounts.ts, `phraseGroups`), in the order each phrase
 * first appears: each group's lowest address index leads, index 0 when the profile holds it, and
 * the group's other addresses are nested under it by index. A wallet above index 0 saved without a
 * first address, whose phrase nothing public tells, follows every group on a line of its own. Then
 * every tracked address and every preview entry, each in profile order.
 */
export function settingsLines(wallets: readonly WalletReference[]): SettingsLine[] {
  const groups = phraseGroups(wallets);
  const line = (wallet: WalletReference, nested: readonly SettingsLine[] = []): SettingsLine => ({ wallet, kind: wallet.kind === "phrase" ? phraseKind(wallet) : KIND_LABEL[wallet.kind], nested });
  return [
    ...groups.filter(group => group.firstAddress !== null).map(({ wallets: [head, ...rest] }) => line(head, rest.map(wallet => line(wallet)))),
    ...groups.filter(group => group.firstAddress === null).map(group => line(group.wallets[0])),
    ...wallets.filter(wallet => wallet.kind === "watch").map(wallet => line(wallet)),
    ...wallets.filter(wallet => wallet.kind === "workspace").map(wallet => line(wallet)),
  ];
}

type LineActions = {
  /** The id of the wallet in use, or null. */
  readonly selectedId: string | null;
  /** Makes a wallet the one in use, from its line's Use or Track. */
  readonly onChoose: (id: string) => void;
  /** Keeps each line's heading by wallet id, for focus. */
  readonly headings: Map<string, HTMLHeadingElement>;
};

/**
 * One wallet's line: its initials, hidden from screen readers; its full name as a heading, with the
 * in-use status read after the name; its kind; and its buttons. The line in use shows the status in
 * place of its first button: "Tracking" on a tracked address, "In use" on any other kind. A
 * recovery-phrase wallet not in use offers Use, and a tracked address Track; a preview entry
 * offers neither. Every button acts on this line's wallet, and none shows an address.
 */
function WalletLine({ line, level, actions }: { line: SettingsLine; level: 3 | 4; actions: LineActions }) {
  const { wallet } = line;
  const inUse = actions.selectedId === wallet.id;
  const tracked = wallet.kind === "watch";
  const Heading = level === 3 ? "h3" : "h4";
  const status = tracked ? "Tracking" : "In use";
  const StatusIcon = tracked ? ScanEye : Check;
  return <div className="settings-wallets-line">
    <span className="wallet-avatar" aria-hidden="true">{initials(wallet.name)}</span>
    <div className="settings-wallets-name">
      <Heading tabIndex={-1} ref={element => { if (element) actions.headings.set(wallet.id, element); else actions.headings.delete(wallet.id); }}>
        {wallet.name}{inUse && <span className="settings-wallets-hidden">{`, ${status}`}</span>}
      </Heading>
      <small>{line.kind}</small>
    </div>
    <ul role="list" className="settings-wallets-actions">
      {inUse
        ? <li className="settings-wallets-action settings-wallets-status" aria-hidden="true"><StatusIcon size={16} aria-hidden="true" />{status}</li>
        : wallet.kind !== "workspace" && <li className="settings-wallets-action">
          <button type="button" className="button button-secondary" aria-label={`${tracked ? "Track" : "Use"}, ${wallet.name}`} onClick={() => actions.onChoose(wallet.id)}>
            <StatusIcon size={16} aria-hidden="true" />{tracked ? "Track" : "Use"}
          </button>
        </li>}
    </ul>
  </div>;
}

/**
 * The Wallets section of Settings: every wallet of the profile, one line each, grouped as
 * `settingsLines` orders them, with nested lines one heading level deeper in a list of their own.
 * Use and Track keep the page and move focus to that line's heading once the wallet is in use.
 * Nothing is shown while the profile holds no wallet.
 */
export function SettingsWallets({ wallets, selectedId, onChoose }: { wallets: readonly WalletReference[]; selectedId: string | null; onChoose: (id: string) => void }) {
  const headingId = useId();
  const headings = useRef(new Map<string, HTMLHeadingElement>()).current;
  // The wallet whose Use or Track was pressed: its heading takes focus once it is the one in use.
  const chosen = useRef<string | null>(null);
  useEffect(() => {
    if (chosen.current === null || chosen.current !== selectedId) return;
    chosen.current = null;
    headings.get(selectedId)?.focus();
  }, [selectedId, headings]);
  if (!wallets.length) return null;
  const actions: LineActions = { selectedId, headings, onChoose: id => { chosen.current = id; onChoose(id); } };
  return <section className="panel settings-panel settings-wallets" aria-labelledby={headingId}>
    <div className="panel-head"><h2 id={headingId} tabIndex={-1}>Wallets</h2></div>
    <p className="settings-copy">Send, Receive, Voting and Account link start from the wallet in use when it comes from a recovery phrase. A tracked address is read only.</p>
    <ul role="list" className="settings-wallets-list">
      {settingsLines(wallets).map(line => <li key={line.wallet.id}>
        <WalletLine line={line} level={3} actions={actions} />
        {line.nested.length > 0 && <ul role="list" className="settings-wallets-nested">
          {line.nested.map(nested => <li key={nested.wallet.id}><WalletLine line={nested} level={4} actions={actions} /></li>)}
        </ul>}
      </li>)}
    </ul>
  </section>;
}
