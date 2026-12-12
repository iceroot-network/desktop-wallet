import { useCallback, useEffect, useId, useLayoutEffect, useRef } from "react";
import { ArrowDownLeft, ArrowUpRight, Check, FileKey, ScanEye, Tag, Trash2, Wallet2 } from "lucide-react";
import { indexOf, phraseGroups } from "./accounts";
import { DescribedButton } from "./DescribedButton";
import type { WalletReference } from "./storage";
import "./settings-wallets.css";

/**
 * What Delete wallet does, by the kind of wallet it deletes. It opens Delete this wallet, which
 * locks every open key and deletes the wallet's own keystore before the metadata that names it
 * (`deleteWalletsNow` in App.tsx, walletDeletion.ts); only a recovery-phrase wallet at index 0 can
 * have a keystore. No description says that the address leaves: another wallet, a contact or
 * another profile may hold it.
 */
const DELETE_DESCRIPTION: Record<WalletReference["kind"], string> = {
  phrase: "Shows what is deleted and asks to confirm, then deletes it from this profile and any copy of its recovery phrase kept on this device. Every open wallet key is locked. The funds stay on the network; only its recovery phrase opens it again.",
  watch: "Shows what is deleted and asks to confirm, then deletes this tracked wallet from this profile. Every open wallet key is locked.",
};

/**
 * What Delete wallet does on a recovery-phrase wallet above address index 0. A keystore is saved
 * only when a profile's first wallet is created, at index 0 (App.tsx, `finishWalletSetup`):
 * deleting an address above it deletes no stored recovery phrase, so this description names none.
 */
const DELETE_ADDRESS_DESCRIPTION = "Shows what is deleted and asks to confirm, then deletes it from this profile. Every open wallet key is locked. The funds stay on the network; its recovery phrase opens it again.";

/** How each kind of wallet reference is labelled. */
export const KIND_LABEL: Record<WalletReference["kind"], string> = { phrase: "Wallet", watch: "Tracked" };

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
 * every tracked address, in profile order.
 */
export function settingsLines(wallets: readonly WalletReference[]): SettingsLine[] {
  const groups = phraseGroups(wallets);
  const line = (wallet: WalletReference, nested: readonly SettingsLine[] = []): SettingsLine => ({ wallet, kind: wallet.kind === "phrase" ? phraseKind(wallet) : KIND_LABEL[wallet.kind], nested });
  return [
    ...groups.filter(group => group.firstAddress !== null).map(({ wallets: [head, ...rest] }) => line(head, rest.map(wallet => line(wallet)))),
    ...groups.filter(group => group.firstAddress === null).map(group => line(group.wallets[0])),
    ...wallets.filter(wallet => wallet.kind === "watch").map(wallet => line(wallet)),
  ];
}

export type SettingsWalletsProps = {
  /** The profile's wallets, in profile order. */
  readonly wallets: readonly WalletReference[];
  /** The id of the wallet in use, or null. */
  readonly selectedId: string | null;
  /** Makes a wallet the one in use, from its line's Use or Track. */
  readonly onChoose: (id: string) => void;
  /**
   * The ids of the wallets the last network read returned, while connected; null while not
   * connected or before the first read. A recovery-phrase line offers Receive while this is null or
   * holds its id, so never for a wallet the connected network could not read, or has not read yet.
   */
  readonly readIds: ReadonlySet<string> | null;
  /** Whether a transfer can be prepared now: Send is offered only then. */
  readonly sendable: boolean;
  /** Makes a wallet the one in use, then opens Receive for it. */
  readonly onReceive: (id: string) => void;
  /** Makes a wallet the one in use, then opens Send from it. */
  readonly onSend: (id: string) => void;
  /** Opens the rename of this wallet. */
  readonly onRename: (wallet: WalletReference) => void;
  /** Opens Delete this wallet for this wallet, which shows what is deleted and asks to confirm. */
  readonly onRemove: (wallet: WalletReference) => void;
  /**
   * The wallet whose line opened the flow that just closed, or null: its heading takes focus, or
   * the section's heading when that wallet is gone. `onFocusTaken` is called once it has.
   */
  readonly focusId: string | null;
  readonly onFocusTaken: () => void;
  /**
   * The ids whose recovery phrase this device offers to show again, from the shared check
   * (phraseOffer.ts). Each line asks for its own wallet's id: a nested address never takes its
   * phrase's index-0 wallet's offer.
   */
  readonly offered: ReadonlySet<string>;
  /** Opens the reveal of this wallet's recovery phrase, which asks for its password first. */
  readonly onShowPhrase: (wallet: WalletReference) => void;
};

type LineActions = Omit<SettingsWalletsProps, "wallets"> & {
  /** Keeps each line's heading by wallet id, for focus. */
  readonly headings: Map<string, HTMLHeadingElement>;
};

/**
 * One wallet's line: its initials, hidden from screen readers; its full name as a heading, with the
 * in-use status read after the name; its kind; and its buttons. The line in use shows the status in
 * place of its first button: "Tracking" on a tracked address, "In use" on any other kind. A
 * recovery-phrase wallet not in use offers Use, and a tracked address Track. A recovery-phrase
 * wallet then offers Receive and Send, as `readIds` and `sendable` allow, and Recovery phrase when
 * `offered` holds its own id; a recovery-phrase wallet and a tracked address offer Rename; every
 * line ends with Delete wallet. Every button acts on this line's wallet, and none shows an address. When
 * Receive or Send goes while it holds focus, as `readIds` and `sendable` change, the line's heading
 * takes focus.
 */
function WalletLine({ line, level, actions }: { line: SettingsLine; level: 3 | 4; actions: LineActions }) {
  const { wallet } = line;
  const inUse = actions.selectedId === wallet.id;
  const tracked = wallet.kind === "watch";
  const Heading = level === 3 ? "h3" : "h4";
  const status = tracked ? "Tracking" : "In use";
  const StatusIcon = tracked ? ScanEye : Check;
  // React runs a ref's cleanup before it removes the element, while the element still holds any
  // focus it had; the callback is stable, so the cleanup runs only on removal. Once that commit is
  // in the page, the heading takes the focus the removed button held.
  const focusLost = useRef(false);
  const keepsFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => { if (button === document.activeElement) focusLost.current = true; };
  }, []);
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    actions.headings.get(wallet.id)?.focus();
  });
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
        : <li className="settings-wallets-action">
          <button type="button" className="button button-secondary" aria-label={`${tracked ? "Track" : "Use"}, ${wallet.name}`} onClick={() => actions.onChoose(wallet.id)}>
            <StatusIcon size={16} aria-hidden="true" />{tracked ? "Track" : "Use"}
          </button>
        </li>}
      {wallet.kind === "phrase" && actions.sendable && <DescribedButton label="Send" name={`Send, ${wallet.name}`} icon={ArrowUpRight} ref={keepsFocus}
        description={inUse ? "Prepares a transfer from this wallet. Nothing is sent before you confirm." : "Makes it the wallet in use, then prepares a transfer from it. Nothing is sent before you confirm."} onClick={() => actions.onSend(wallet.id)} />}
      {(actions.readIds === null || actions.readIds.has(wallet.id)) && <DescribedButton label="Receive" name={`Receive, ${wallet.name}`} icon={ArrowDownLeft} ref={keepsFocus}
        description={inUse ? "Opens Receive for this wallet." : "Makes it the wallet in use, then opens Receive for it."} onClick={() => actions.onReceive(wallet.id)} />}
      {wallet.kind === "phrase" && actions.offered.has(wallet.id) && <DescribedButton label="Recovery phrase" name={`Recovery phrase, ${wallet.name}`} icon={FileKey}
        description="Asks for your profile password, then shows its words on this screen only. If this device cannot read its stored copy, it says so instead." onClick={() => actions.onShowPhrase(wallet)} />}
      <DescribedButton label="Rename" name={`Rename, ${wallet.name}`} icon={Tag}
        description="Gives it another name in this profile. Nothing else changes." onClick={() => actions.onRename(wallet)} />
      <DescribedButton label="Delete wallet" name={`Delete wallet, ${wallet.name}`} icon={Trash2} className="button button-ghost danger-text"
        description={wallet.kind === "phrase" && indexOf(wallet) > 0 ? DELETE_ADDRESS_DESCRIPTION : DELETE_DESCRIPTION[wallet.kind]} onClick={() => actions.onRemove(wallet)} />
    </ul>
  </div>;
}

/**
 * The Wallets section of Settings: every wallet of the profile, one line each, grouped as
 * `settingsLines` orders them, with nested lines one heading level deeper in a list of their own.
 * Use and Track keep the page and move focus to that line's heading once the wallet is in use.
 * After a line's flow closes, focus returns as `focusId` says. Nothing is shown while the profile
 * holds no wallet.
 */
export function SettingsWallets({ wallets, ...props }: SettingsWalletsProps) {
  const { selectedId, onChoose, focusId, onFocusTaken } = props;
  const headingId = useId();
  const headings = useRef(new Map<string, HTMLHeadingElement>()).current;
  const sectionHeading = useRef<HTMLHeadingElement>(null);
  const hasWallets = wallets.length > 0;
  useEffect(() => {
    if (focusId === null || !hasWallets) return;
    (headings.get(focusId) ?? sectionHeading.current)?.focus();
    onFocusTaken();
  }, [focusId, hasWallets, headings, onFocusTaken]);
  // The wallet whose Use or Track was pressed: its heading takes focus once it is the one in use.
  const chosen = useRef<string | null>(null);
  useEffect(() => {
    if (chosen.current === null || chosen.current !== selectedId) return;
    chosen.current = null;
    headings.get(selectedId)?.focus();
  }, [selectedId, headings]);
  if (!wallets.length) return null;
  const actions: LineActions = { ...props, headings, onChoose: id => { chosen.current = id; onChoose(id); } };
  return <section className="panel settings-panel settings-wallets" aria-labelledby={headingId}>
    <div className="panel-head"><h2 id={headingId} ref={sectionHeading} tabIndex={-1}><Wallet2 aria-hidden="true" size={19} /> Wallets</h2></div>
    <p className="settings-copy">Send, Burn, Names and Voting sign from the wallet in use when it comes from a recovery phrase. A tracked address is view-only and can still show Receive, balances, activity and read-only network data.</p>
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
