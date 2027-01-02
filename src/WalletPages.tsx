import { Fragment, useCallback, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Activity, ArrowDown, ArrowDownLeft, ArrowRight, ArrowRightLeft, ArrowUp, ArrowUpDown, ArrowUpRight, AtSign,
  BadgeCheck, Check, ChevronLeft, ChevronRight, ChevronsUpDown, CircleMinus, Coins, Copy, Flame, Globe2, HandCoins, KeyRound, Layers,
  ListFilter, LockKeyhole, LockKeyholeOpen, Search, Server, ShieldCheck, Vote, WalletMinimal } from "lucide-react";
import { formatCalendarTime, gregorianToIfc, parseTimestamp, type CalendarMode } from "./calendar";
import type { Network, TxRecord, ValidatorInfo, VoteEntry } from "./chainTypes";
import { localDisplayNames } from "./storage";
import { ValidatorBadge } from "./ValidatorBadge";
import { WalletIcon } from "./WalletIcon";
import { IceLandscape } from "./Illustrations";
import { accountDetails, heartwoodOf, recordAsset, recordCredit, recordFinality } from "./heartwoodNetwork";
import { lookAlikeWarning, NATIVE_ASSET_ID, valueText } from "./shared/wallet-ops/assetText";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import { NetworkStatusPanel } from "./NetworkStatusPanel";
import { QrCode } from "./QrCode";
import { TEST_ROOT_URL, isTestNetwork } from "./testRoot";
import { canOpenPages, openPublicPage } from "./openPage";
import { useOperationRead } from "./useOperationRead";
import { activityRowsOf, incomingLockRows } from "./activityRows";
import { typeLabel, type ActivityLine, type ActivityRow } from "./activityDetail";
import { activityAddress, useActivityNames } from "./activityNames";
import { formatAmount, historyOf, safeText, type WalletData, type WalletView } from "./walletData";
import { WalletScopePicker, scopedWalletId, type WalletScope } from "./WalletScopePicker";
import { entriesNotShown } from "./shared/wallet-ops/copy";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import "./wallet-pages.css";
import "./wallet-tables.css";
import "./transfer-pages.css";

/** What every page of a connected profile reads: the network, the wallet data and the selection. */
/** `heldIds`: the wallets from a recovery phrase. The portfolio total counts only these; Receive also shows tracked addresses with a view-only note. */
export type WalletPageProps = { walletLabels?: ReadonlyMap<string, string>; fixedWallet?: boolean; net: Network; data: WalletData; selectedWalletId: string; onSelectWallet: (id: string) => void; retryDirectory?: () => Promise<void>; hideBalances?: boolean; heldIds?: ReadonlySet<string>; calendar?: CalendarMode };

const walletFor = (props: WalletPageProps) => props.data.wallets.find(wallet => wallet.ref.id === props.selectedWalletId);
const hidden = "••••";

export function WalletSelect(props: WalletPageProps) {
  if (props.fixedWallet || props.data.wallets.length < 2) return null;
  const names = props.walletLabels ?? localDisplayNames(props.data.wallets.map(wallet => wallet.ref), "Wallet");
  return <label className="wallet-select">Wallet<select value={props.selectedWalletId} onChange={event => props.onSelectWallet(event.target.value)}>{props.data.wallets.map(wallet => <option key={wallet.ref.id} value={wallet.ref.id}>{names.get(wallet.ref.id) ?? wallet.ref.name}</option>)}</select></label>;
}

/**
 * A panel of the selected wallet `walletId`, headed by `heading` and the Wallet selector, whose body
 * can open a flow in the panel's place. `body` renders the body, given the flow open for the wallet
 * (null for none) and a way to open or close one.
 *
 * The body starts over for each wallet: it is keyed by the wallet's id, so nothing typed, ticked,
 * read or built for one wallet is kept for another. The heading and its selector are outside that
 * key and stay while the wallet changes, so the selector keeps focus. An open flow belongs to the
 * wallet it was opened for: selecting another wallet closes it, and selecting that wallet again
 * does not open it again. While a flow is open, the heading and the selector are not shown.
 */
export function WalletPanel<F>({ heading, walletId, body, ...props }: WalletPageProps & {
  heading: string;
  walletId: string | undefined;
  body: (flow: F | null, onFlow: (flow: F | null) => void) => ReactNode;
}) {
  const [flow, setFlow] = useState<{ walletId: string | undefined; value: F } | null>(null);
  if (flow !== null && flow.walletId !== walletId) setFlow(null);
  const open = flow !== null && flow.walletId === walletId ? flow.value : null;
  const onFlow = (next: F | null) => setFlow(next === null ? null : { walletId, value: next });
  return <div><section className={open === null ? "panel" : undefined}>
    {open === null && <div className="panel-head"><h2>{heading}</h2><WalletSelect {...props} /></div>}
    <Fragment key={walletId}>{body(open, onFlow)}</Fragment>
  </section></div>;
}

/**
 * Each share comes from the wallet's vote. Only display an address if the directory still
 * lists that name. Expand the short address to inspect and copy the full value.
 */
export function CurrentVote({ view, validators }: { view: WalletView | undefined; validators: readonly ValidatorInfo[] }) {
  if (!view) return <p>Select a wallet that can be read on this network.</p>;
  if (accountDetails(view.info)?.voteUnavailable) return <p>Vote status unavailable</p>;
  return <VoteEntries entries={view.info.vote} validators={validators} />;
}

export function VoteEntries({ entries, validators }: {
  entries: readonly VoteEntry[];
  validators: readonly Pick<ValidatorInfo, "name" | "address">[];
}) {
  if (!entries.length) return <p>This wallet does not vote.</p>;
  const addresses = new Map(validators.map(row => [row.name, row.address]));
  return <ul className="vote-current" aria-label="Vote allocation">
    {entries.map(({ validator, basisPoints }) => {
      const address = addresses.get(validator);
      return <li key={validator}>
        <ValidatorBadge address={address ?? validator} />
        <strong>{safeText(validator)}</strong>
        <span>{formatShare(basisPoints)}</span>
        {address !== undefined && <details>
          <summary title={safeText(address)} aria-label={`Address of ${safeText(validator)}`}><code>{safeText(shortAddress(address))}</code></summary>
          <code>{safeText(address)}</code>
        </details>}
      </li>;
    })}
  </ul>;
}

/** Wallets the network cannot read, with the reason: never shown with a balance. */
function Unreadable({ data, labels }: { data: WalletData; labels: ReadonlyMap<string, string> }) {
  if (!data.unreadable.length) return null;
  return <div className="error-banner" role="note"><div>{data.unreadable.map(({ ref, problem }) => <p key={ref.id}>{labels.get(ref.id) ?? ref.name}: {problem}</p>)}</div></div>;
}

export function WalletOverview(props: WalletPageProps & {
  onOpenWallet: (id: string) => void; onWallets: () => void; onGovernance: () => void;
}) {
  const [scope, setScope] = useState<WalletScope>("all");
  const held = props.heldIds;
  const tracked = (id: string) => held !== undefined && !held.has(id);
  const wallets = props.data.wallets.map(({ ref }) => ({ id: ref.id, name: ref.name, icon: ref.icon, detail: tracked(ref.id) ? "Tracked" : "Wallet" }));
  const labels = props.walletLabels ?? localDisplayNames(wallets, "Wallet");
  const scoped = props.data.wallets.find(wallet => wallet.ref.id === scopedWalletId(scope));
  const counted = props.data.wallets.filter(wallet => !tracked(wallet.ref.id));
  const updating = scoped ? !!scoped.awaitingRefresh : counted.some(wallet => wallet.awaitingRefresh);
  const amount = props.hideBalances ? hidden
    : updating ? "Updating…"
      : scoped ? formatAmount(props.net, scoped.balance)
        : props.data.wallets.length ? formatAmount(props.net, counted.reduce((sum, wallet) => sum + wallet.balance, 0n)) : "No wallets yet";
  // The scope only changes this summary. A previous sender must never determine whose history is shown.
  const preview = scoped ?? (wallets.length === 1 ? props.data.wallets[0] : undefined);
  const previewProps = preview && { ...props, selectedWalletId: preview.ref.id, fixedWallet: true };
  return <div className="dashboard-view wallet-dashboard">
    <Unreadable data={props.data} labels={labels} />
    <section className="portfolio-hero">
      <div className="portfolio-copy">
        {wallets.length > 0 && <WalletScopePicker wallets={wallets} labels={labels} scope={scope} onScope={setScope} />}
        <span className="eyebrow">{scoped ? "WALLET BALANCE" : "TOTAL PORTFOLIO"}</span>
        <h2><PortfolioAmount amount={amount} symbol={nativeTicker(props.net)} /></h2>
        {!updating && <span className="connection-note">Read at block {String(props.data.height)}{!scoped && counted.length < props.data.wallets.length ? ". Tracked addresses are not counted." : ""}</span>}
        <div className="portfolio-actions">
          <button type="button" className="button button-primary" onClick={() => scoped ? props.onOpenWallet(scoped.ref.id) : props.onWallets()}>
            <WalletMinimal size={17} />{scoped ? "Open wallet" : "View wallets"}
          </button>
          <button type="button" className="button button-secondary" onClick={props.onGovernance}><Server size={17} />Browse validators</button>
        </div>
      </div>
      <IceLandscape />
    </section>
    {preview && previewProps ? <>
      <div className="wt-preview-identity">
        <span className="wt-icon"><WalletIcon name={preview.ref.name} value={preview.ref.icon} /></span><strong>{labels.get(preview.ref.id) ?? preview.ref.name}</strong>
        {tracked(preview.ref.id) && <small>Tracked · View only</small>}
        {!props.hideBalances && <code>{shortAddress(preview.ref.address)}</code>}
      </div>
      <WalletActivity {...previewProps} compact />
    </> : wallets.length > 0 && <section className="panel wt-breakdown">
      <div className="panel-head"><h2>Wallet balances</h2><span>{wallets.length} wallets</span></div>
      {props.data.wallets.map(({ ref, balance, awaitingRefresh }) => {
        const kind = tracked(ref.id) ? "Tracked · View only" : "In portfolio";
        const value = props.hideBalances ? hidden : awaitingRefresh ? "Updating…" : formatAmount(props.net, balance);
        const name = labels.get(ref.id) ?? ref.name;
        const label = props.hideBalances ? `Open ${name}, ${kind}` : `Open ${name}, ${kind}, ${shortAddress(ref.address)}, ${value}`;
        return <button type="button" key={ref.id} aria-label={label} onClick={() => props.onOpenWallet(ref.id)}>
          <span className="wt-icon"><WalletIcon name={ref.name} value={ref.icon} /></span>
          <span><strong>{name}</strong>{!props.hideBalances && <code>{shortAddress(ref.address)}</code>}</span>
          <small>{kind}</small>
          <strong>{value}</strong>
          <ChevronRight size={16} aria-hidden="true" />
        </button>;
      })}
    </section>}
    <div className="wt-account-grid">
      {previewProps && <WalletAssets {...previewProps} />}
      <NetworkStatusPanel net={props.net} height={props.data.height} calendar={props.calendar} />
    </div>
  </div>;
}

/** The portfolio figure: the number sized to the card by its length (styles.css), the symbol small beside it. Other text stays as it is. */
function PortfolioAmount({ amount, symbol }: { amount: string; symbol: string }) {
  const suffix = ` ${symbol}`;
  if (!amount.endsWith(suffix)) return <>{amount}</>;
  const number = amount.slice(0, -suffix.length);
  return <><span className="portfolio-number" style={{ "--chars": number.length } as CSSProperties}>{number}</span>{" "}<span>{symbol}</span></>;
}

/**
 * On a test network, the line under a wallet that holds nothing: it has no test ROOT yet, and where to read how to
 * get some, when that address is set (`TEST_ROOT_URL`). `url` is for tests. Never in privacy mode, and never on a
 * network whose tokens have value.
 */
export function ZeroBalanceNote({ net, wallet, hidden: concealed = false, url = TEST_ROOT_URL }: { net: Network; wallet: WalletView | undefined; hidden?: boolean; url?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!wallet || wallet.awaitingRefresh || concealed || wallet.balance !== 0n || !isTestNetwork(net.chain.name)) return null;
  // Inside the app the address can be opened in the system browser by the page's name; the address stays on the line, to copy, whatever happens.
  const open = async () => { setFailed(false); setFailed(!(await openPublicPage("test-root")).opened); };
  return <p className="settings-copy zero-balance-note" role="note">This wallet holds no test {nativeTicker(net)} yet.{url !== null && <> How to get some is explained at <code>{url}</code>.{canOpenPages() && <> <button type="button" className="zero-balance-open" onClick={() => { void open(); }}>Open in browser</button></>}{failed && <> Your browser could not be opened. Copy the address instead.</>}</>}</p>;
}

export function WalletAssets(props: WalletPageProps & { heading?: string }) {
  const wallet = walletFor(props);
  const tracked = wallet && props.heldIds && !props.heldIds.has(wallet.ref.id);
  return <section className="panel wt-currency">
    {!props.heading && <div className="panel-head"><h2>Assets</h2><WalletSelect {...props} /></div>}
    <div className="asset-row">
      <span className="wt-icon"><img src="/brand/iceroot-symbol.png" alt="" /></span>
      <div><h2>{props.heading ?? nativeTicker(props.net)}</h2><small>Network currency for transfers and fees</small></div>
      <div><small>Available balance</small><strong>{props.hideBalances ? hidden : wallet?.awaitingRefresh ? "Updating…" : wallet ? formatAmount(props.net, wallet.balance) : "No wallet selected"}</strong></div>
    </div>
    <ZeroBalanceNote net={props.net} wallet={wallet} hidden={props.hideBalances === true} />
    {tracked && <p className="settings-copy">Native assets are made and managed from a wallet that can sign.</p>}
    <AccountFacts wallet={wallet} hidden={props.hideBalances === true} />
  </section>;
}

/** What the current API reports about an account besides its balance: nonces and how it is authenticated. */
function AccountFacts({ wallet, hidden: concealed }: { wallet: WalletView | undefined; hidden: boolean }) {
  const details = wallet && !wallet.awaitingRefresh ? accountDetails(wallet.info) : null;
  if (!wallet || !details) return null;
  return <details className="wt-account-facts">
    <summary>Account details<ChevronRight size={16} aria-hidden="true" /></summary>
    <dl className="tx-facts" aria-label="Account details">
      <div><dt>Known to the chain</dt><dd>{details.exists ? "Yes" : "No, not seen yet"}</dd></div>
      <div><dt>Nonce</dt><dd>{concealed ? hidden : String(details.nonce)}</dd></div>
      {details.pendingNonce !== null && <div><dt>Nonce with waiting transactions</dt><dd>{concealed ? hidden : String(details.pendingNonce)}</dd></div>}
      {details.authentication && <div><dt>Authentication</dt><dd>{safeText(details.authentication.state)}</dd></div>}
      {details.everValidator !== null && <div><dt>Has been a validator</dt><dd>{details.everValidator ? "Yes" : "No"}</dd></div>}
      <div><dt>Read at block</dt><dd>{details.height.toLocaleString("en")}</dd></div>
    </dl>
  </details>;
}

export function WalletReceive(props: WalletPageProps) {
  const wallet = walletFor(props) ?? (props.fixedWallet ? undefined : props.data.wallets[0]);
  const labels = props.walletLabels ?? localDisplayNames(props.data.wallets.map(row => row.ref), "Wallet");
  const isTracked = wallet !== undefined && props.heldIds !== undefined && !props.heldIds.has(wallet.ref.id);
  const networkName = safeText(heartwoodOf(props.net)?.config.name ?? props.net.chain.name ?? "this network");
  if (!wallet) return <section className="panel receive-card"><p>{props.fixedWallet ? "This wallet cannot receive on this network." : "Add a wallet first."}</p></section>;

  return <section className="panel receive-card receive-share">
    <div className="receive-heading">
      <h2>Share your address</h2>
      <WalletSelect {...props} selectedWalletId={wallet.ref.id} />
    </div>
    {isTracked && <p className="receive-tracked" role="note">View-only tracked address. You do not hold the recovery phrase for this wallet on this device.</p>}
    <div className="receive-body">
      <div className="receive-qr">
        {props.hideBalances
          ? <><LockKeyhole size={28} aria-hidden="true" /><span>Address and QR code hidden</span></>
          : <QrCode text={wallet.ref.address} label={`QR code of the address of ${labels.get(wallet.ref.id) ?? wallet.ref.name}`} />}
      </div>
      <div className="receive-details">
        <div className="receive-identity">
          <div>
            <span className="wallet-avatar" aria-hidden="true"><WalletIcon name={wallet.ref.name} value={wallet.ref.icon} /></span>
            <span>Wallet</span>
            <strong className="receive-name">{labels.get(wallet.ref.id) ?? wallet.ref.name}</strong>
          </div>
          <div>
            <Globe2 size={21} aria-hidden="true" />
            <span>Network</span>
            <strong className="receive-name">{networkName}</strong>
          </div>
        </div>
        <div className="receive-value">
          <span>Address</span>
          {props.hideBalances ? <code className="receive-address">{hidden}</code> : <GroupedAddress address={wallet.ref.address} />}
        </div>
        <CopyAddress key={wallet.ref.address} address={wallet.ref.address} />
      </div>
    </div>
    <p className="receive-guidance"><ShieldCheck size={19} aria-hidden="true" />Ask the sender to use {networkName} for {nativeTicker(props.net)} and IceRoot native assets. Never share your recovery phrase.</p>
  </section>;
}

/** Keep the result with the address, even if the wallet changes before the clipboard responds. */
function CopyAddress({ address, inline }: { address: string; inline?: boolean }) {
  const [message, setMessage] = useState("");
  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      setMessage("Address copied");
    } catch {
      setMessage("Clipboard unavailable");
    }
  }
  const Icon = message === "Address copied" ? Check : Copy;
  if (inline) return <>
    <button type="button" className="icon-button wt-copy" title="Copy address" aria-label={`Copy address ${address}`} onClick={copyAddress}>
      <Icon size={14} aria-hidden="true" />
    </button>
    {message && <span role="status">{message}</span>}
  </>;
  return <div className="receive-copy">
    <button type="button" className="button button-primary" onClick={copyAddress}><Icon size={17} aria-hidden="true" /> Copy address</button>
    <span role="status">{message}</span>
  </div>;
}

/**
 * An address written in groups of four characters after its prefix, so that it can be read and compared. The groups are
 * separated by space in the layout only: the text of the element, and so a selection of it, is the bare address.
 */
function GroupedAddress({ address }: { address: string }) {
  const split = address.lastIndexOf("1") + 1;
  const groups = [address.slice(0, split), ...(address.slice(split).match(/.{1,4}/g) ?? [])];
  return <code className="receive-address">{groups.map((group, index) => <span key={index}>{group}</span>)}</code>;
}

/** SDK records have a typed kind. Heartwood supplies the operation name even before detailed history arrives. */
function activityType(record: TxRecord, row?: ActivityRow) {
  switch (record.details.kind) {
    case "transfer": return "TRANSFER";
    case "burn": return "BURN";
    case "genesis": return "GENESIS_ISSUE";
    case "vote": return "VOTE";
    case "register-validator": return "VALIDATOR_REGISTER";
    case "resign-validator": return "VALIDATOR_RESIGN";
    case "register-second-key": return "SECOND_KEY_REGISTER";
    case "other": return ((record as TxRecord & { typeName?: string }).typeName ?? row?.type ?? "OTHER").toUpperCase();
  }
}

/** Direction alone would turn a vote or validator registration into a red transfer arrow. */
function activitySymbol(type: string, direction: TxRecord["direction"]) {
  switch (type) {
    case "TRANSFER":
      if (direction === "sent") return { Icon: ArrowUpRight, tone: "sent" };
      if (direction === "received") return { Icon: ArrowDownLeft, tone: "received" };
      return { Icon: ArrowUpDown, tone: "neutral" };
    case "VOTE": return { Icon: Vote, tone: "vote" };
    case "VALIDATOR_REGISTER": return { Icon: BadgeCheck, tone: "validator" };
    case "VALIDATOR_RESIGN": return { Icon: CircleMinus, tone: "exit" };
    case "VALIDATOR_UPDATE": return { Icon: Server, tone: "validator" };
    case "BURN": return { Icon: Flame, tone: "exit" };
    case "SWAP": return { Icon: ArrowRightLeft, tone: "swap" };
    case "BLOCK_DONATION": case "SHARE_DECLARE": return { Icon: HandCoins, tone: "reward" };
    case "GENESIS_ISSUE": case "BLOCK_REWARD": case "BLOCK_FEE_SHARE": case "BLOCK_PAYOUT": return { Icon: Coins, tone: "reward" };
    case "NAME_REGISTER": case "NAME_CLAIM": return { Icon: AtSign, tone: "name" };
    case "TIME_LOCK_TRANSFER": case "HTLC_LOCK": return { Icon: LockKeyhole, tone: "security" };
    case "TIME_LOCK_CLAIM": case "HTLC_CLAIM": case "HTLC_REFUND": return { Icon: LockKeyholeOpen, tone: "security" };
    case "KEY_ROTATE": case "SECOND_KEY_REGISTER": case "MULTISIG_REGISTER": return { Icon: KeyRound, tone: "security" };
    case "AUTHORITY_PROPOSE": case "AUTHORITY_ACCEPT": case "AUTHORITY_CANCEL": case "AUTHORITY_RENOUNCE":
    case "EVIDENCE": return { Icon: ShieldCheck, tone: "security" };
    case "ASSET_CREATE": case "ASSET_METADATA_UPDATE": case "ASSET_EXIT": return { Icon: Layers, tone: "asset" };
    default: return { Icon: Activity, tone: "neutral" };
  }
}

/** An address shortened for a collapsed row: its start and its end. The whole address is in the row's details. */
export function shortAddress(address: string): string {
  return address.length > 24 ? `${address.slice(0, 10)}…${address.slice(-6)}` : address;
}

/** The summary and amount sorting use the same exact units, never a rounded display value. */
function activityItem(record: TxRecord, own: string | undefined, row: ActivityRow | undefined, net: Network) {
  const { details, direction = "other", block } = record;
  const credit = recordCredit(record);
  const type = activityType(record, row);
  const registration = type === "VALIDATOR_REGISTER";
  const resignation = details.kind === "resign-validator" ? details.resignation : undefined;
  const kind = safeText(typeLabel(type, resignation));
  let units: bigint | undefined;
  let party: { prefix: string; text: string; address: string } | undefined;
  if (credit) units = credit.reward > 0n ? credit.reward : credit.donation;
  if (details.kind === "burn" || details.kind === "genesis") units = BigInt(details.amount);
  // The recorded fee includes the registration surcharge.
  if (registration) units = record.fee;
  if (details.kind === "transfer" && details.recipients.length) {
    const received = direction === "received";
    const counted = received ? details.recipients.filter(entry => entry.address === own) : details.recipients;
    units = counted.reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
    if (direction !== "to-self") {
      const address = safeText(received ? record.sender : details.recipients[0]!.address);
      const more = received ? 0 : details.recipients.length - 1;
      const text = `${shortAddress(address)}${more ? ` and ${more} more` : ""}`;
      party = { prefix: received ? "from" : "to", text, address };
    }
  }
  const time = parseTimestamp(row?.timestampMs ?? (block?.time ? Number(block.time.unix) * 1000 : undefined));
  const finality = recordFinality(record);
  const final = !block || credit ? "" : finality === null ? notFinalText(net) : finality ? "Final." : "Not final yet.";
  const status = block ? `confirmed in block ${block.height}${final ? ` · ${final}` : ""}` : "pending";
  const state = !block ? "Pending" : credit ? "Confirmed" : finality ? "Final" : "Not final";
  const symbol = resignation === "revoke" ? { Icon: BadgeCheck, tone: "validator" } : activitySymbol(type, direction);
  return { record, kind, direction, credit, registration, party, units, time, state, status, ...symbol };
}

const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function shortDate(date: Date, calendar: CalendarMode | undefined, currentYear: number) {
  const year = date.getUTCFullYear() === currentYear ? "" : ` ${date.getUTCFullYear()}`;
  const clock = date.toISOString().slice(11, 16);
  if (calendar !== "ifc") return `${dayMonth.format(date)}${year}, ${clock}`;
  const fixed = gregorianToIfc(date);
  const label = fixed.kind === "regular" ? `${fixed.day} ${fixed.month}` : fixed.kind === "leap-day" ? "Leap Day" : "Year Day";
  return `${label}${year}, ${clock}`;
}

export function TableSearch({ label, value, onChange }: { label: string; value: string; onChange: (text: string) => void }) {
  return <label className="wt-search"><Search size={16} aria-hidden="true" />
    <input type="search" aria-label={label} placeholder={label} value={value} onChange={event => onChange(event.target.value)} />
  </label>;
}

export function SortControl({ label, order, onClick }: { label: string; order: "asc" | "desc" | null; onClick: () => void }) {
  const Arrow = order === null ? ChevronsUpDown : order === "asc" ? ArrowUp : ArrowDown;
  return <button type="button" className="wt-sort" data-order={order} onClick={onClick}
    aria-label={`Sort by ${label}${order ? `, currently ${order}ending` : ""}`}>
    {label}<Arrow size={13} aria-hidden="true" />
  </button>;
}

export function PageControls({ page, hasNext, onPage, history = false }: {
  page: number; hasNext: boolean; onPage: (page: number) => void; history?: boolean;
}) {
  return <nav className="wt-pages" aria-label={history ? "Activity pages" : "Asset pages"}>
    <button type="button" disabled={page === 1} onClick={() => onPage(page - 1)}><ChevronLeft size={16} />{history ? "Newer" : "Previous"}</button>
    <span aria-current="page">Page {page}</span>
    <button type="button" disabled={!hasNext} onClick={() => onPage(page + 1)}>{history ? "Older" : "Next"}<ChevronRight size={16} /></button>
  </nav>;
}

type ActivitySort = "date" | "type" | "party" | "status" | "amount";
type ActivityItem = ReturnType<typeof activityItem>;

// The endpoint gives a newest-first page, without a total. Preserve its order for ties.
function compareRows(a: ActivityItem, b: ActivityItem, column: ActivitySort) {
  switch (column) {
    case "date": return 0;
    case "type": return a.kind.localeCompare(b.kind) || a.direction.localeCompare(b.direction);
    case "party": return (a.party?.address ?? "").localeCompare(b.party?.address ?? "");
    case "status": return a.state.localeCompare(b.state);
    case "amount": {
      const asset = (recordAsset(a.record)?.id ?? "").localeCompare(recordAsset(b.record)?.id ?? "");
      const first = a.units ?? -1n, second = b.units ?? -1n;
      return asset || (first < second ? -1 : first > second ? 1 : 0);
    }
  }
}

/**
 * An amount a transfer moved: in the transferred asset and its precision, or in the network coin for a plain transfer. An
 * asset other than the coin carries its short id and the words "named by its creator", so it never reads like the coin.
 */
function transferredAmount(net: Network, record: TxRecord, units: bigint): string {
  const asset = recordAsset(record);
  if (!asset || asset.id === NATIVE_ASSET_ID) return formatAmount(net, units);
  return valueText({ id: asset.id, symbol: safeText(asset.symbol) }, nativeTicker(net), exactAmount(units, asset.decimals));
}

/** The sentence for a transferred asset whose symbol equals or resembles the coin's ticker; null for the coin and for any other asset. */
function transferredLookAlike(net: Network, record: TxRecord): string | null {
  const asset = recordAsset(record);
  return asset ? lookAlikeWarning([{ id: asset.id, symbol: safeText(asset.symbol) }], nativeTicker(net)) : null;
}

const DIRECTION: Record<string, string> = { sent: "Sent", received: "Received", "to-self": "To yourself", other: "Other" };

/**
 * A wallet's history, a page at a time, read again on each new block. Everything a record holds
 * comes from the node, so its text (memo, addresses) is shown through `safeText`.
 */
export function WalletActivity(props: WalletPageProps & { compact?: boolean; embedded?: boolean; onManageAsset?: (id: string) => void }) {
  const wallet = walletFor(props)?.ref;
  const address = wallet?.address;
  return <section className={props.compact ? "wt-history wt-compact panel" : "wt-history"}>
    <div className={props.compact ? "panel-head" : "wt-activity-heading"}>
      <h2 className={props.compact ? undefined : "wt-sr"}>{props.compact ? "Recent activity" : "Activity"}</h2>
      <WalletSelect {...props} />
    </div>
    <ActivityRows key={`${props.net.chain.nethash}:${wallet?.id ?? ""}:${address ?? ""}`} {...props} address={address} />
  </section>;
}

function ActivityRows(props: WalletPageProps & { address: string | undefined; compact?: boolean; embedded?: boolean; onManageAsset?: (id: string) => void }) {
  const { address } = props;
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const listed = useRef<Promise<unknown> | null>(null);
  const readHistory = useCallback(async () => {
    if (!address) return null;
    const read = historyOf(props.net, address, page);
    listed.current = read;
    return read;
  }, [props.net, address, page, retry]);
  const options = { discardOnError: true, resetOnChange: true };
  const { value: current, error } = useOperationRead(readHistory, "The history could not be read", props.data.height, options);
  const records = current?.records ?? null;
  const hasNext = current?.hasNext ?? false;
  const skipped = current?.skipped ?? 0;
  // Every kind of transaction in words (activityRows.ts). The list reads without it.
  // From row 1,000 the indexer refuses a client's second read of this kind while its first is under way.
  const readWords = useCallback(async () => {
    if (page > 40) await listed.current?.catch(() => undefined);
    return address ? activityRowsOf(props.net, address, page) : null;
  }, [props.net, address, page, retry]);
  const details = useOperationRead(readWords, "", props.data.height, options);
  const words = details.value ?? new Map<string, ActivityRow>();
  // The indexer does not list incoming locks in the account history.
  const lockWarning = "Some incoming locks could not be checked. Please try again.";
  const readIncoming = useCallback(async (stopped: () => boolean) =>
    address && !props.compact && page === 1 ? incomingLockRows(props.net, address, 10, stopped) : [],
  [props.net, address, props.compact, page, retry]);
  const locks = useOperationRead(readIncoming, lockWarning, props.data.height, options);
  const incoming = locks.value ?? [];
  const [direction, setDirection] = useState("all");
  const [query, setQuery] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [showVote, setShowVote] = useState(false);
  const [sort, setSort] = useState<{ key: ActivitySort; desc: boolean }>({ key: "date", desc: true });
  const wallet = walletFor(props);
  const activityAccount = wallet && !wallet.awaitingRefresh && !props.compact && !props.hideBalances ? accountDetails(wallet.info) : null;
  const pendingAtNode = activityAccount?.pendingAtNode === true && activityAccount.address === address;
  const currentYear = new Date().getUTCFullYear();
  const data = (props.compact ? records?.slice(0, 5) : records)?.map(record => activityItem(record, address, words.get(record.id), props.net)) ?? [];
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const toggle = (id: string, open: boolean) => setExpanded(previous => {
    const next = new Set(previous);
    if (open) next.add(id);
    else next.delete(id);
    return next;
  });
  const addresses: string[] = [];
  const readLines = (row?: ActivityRow) => {
    for (const line of row?.lines ?? []) if (line.address) addresses.push(line.address);
  };
  for (const { record, party } of data) {
    if (party) addresses.push(party.address);
    if (expanded.has(record.id)) {
      addresses.push(record.sender);
      if (record.details.kind === "transfer") {
        for (const recipient of record.details.recipients) addresses.push(recipient.address);
      } else readLines(words.get(record.id));
    }
  }
  if (!props.compact && page === 1) for (const row of incoming) {
    addresses.push(row.sender);
    if (expanded.has(row.id)) readLines(row);
  }
  const names = useActivityNames(props.net, props.data, addresses, props.hideBalances);
  const label = (value: string) => {
    const name = names.get(value);
    return name && <><strong className="wt-registered-name" aria-description="Current registered name">{name}</strong>{" "}</>;
  };
  const account = (id: string, value: string) => props.hideBalances ? <code>{hidden}</code> : <>
    {label(value)}<code>{safeText(value)}</code>{expanded.has(id) && activityAddress(props.net, value) && <CopyAddress key={value} address={value} inline />}
  </>;
  const detail = (id: string, line: ActivityLine) => line.address
    ? <>{account(id, line.address)}{safeText(line.value.slice(line.address.length))}</>
    : line.mono ? <code>{safeText(line.value)}</code> : safeText(line.value);
  const filter = query.trim().toLowerCase();
  const shown = props.compact ? data : data.filter(item => {
    if (direction !== "all" && item.direction !== direction) return false;
    if (status && (status === "confirmed") !== !!item.record.block) return false;
    if (!filter) return true;
    const { record, kind, party } = item;
    const fields = [kind, record.id, record.memo, item.state, item.status, party?.prefix];
    if (!props.hideBalances) {
      fields.push(record.sender, names.get(record.sender), party && `${party.prefix} ${party.text}`);
      if (record.details.kind === "transfer") {
        for (const entry of record.details.recipients) fields.push(entry.address, names.get(entry.address));
      }
    }
    return fields.some(value => value && value.toLowerCase().includes(filter));
  });
  const hiddenColumn = (key: ActivitySort) => props.hideBalances && (key === "amount" || key === "party");
  const order = hiddenColumn(sort.key) ? { key: "date" as const, desc: true } : sort;
  if (order.key === "date") { if (!order.desc) shown.reverse(); }
  else shown.sort((a, b) => compareRows(a, b, order.key) * (order.desc ? -1 : 1));
  const header = (key: ActivitySort, label: string) => props.compact || hiddenColumn(key)
    ? label
    : <SortControl label={label} order={order.key === key ? order.desc ? "desc" : "asc" : null}
        onClick={() => setSort({ key, desc: order.key === key ? !order.desc : key === "amount" })} />;
  const clear = () => { setQuery(""); setDirection("all"); setStatus(""); };
  return <>
    {!props.compact && !props.embedded && <dl className="wt-stats">
      <div><dt>Available balance</dt><dd>{props.hideBalances ? hidden : wallet?.awaitingRefresh ? "Updating…" : wallet
        ? <PortfolioAmount amount={formatAmount(props.net, wallet.balance)} symbol={nativeTicker(props.net)} /> : "—"}</dd></div>
      <div><dt>Transactions on page</dt><dd>{records?.length ?? "—"}</dd></div>
      <div><dt>Pending on page</dt><dd>{records?.filter(record => !record.block).length ?? "—"}</dd></div>
    </dl>}
    <div className={props.compact ? "wt-history-body" : "wt-history-body panel"}>
      {!props.compact && <div className="wt-toolbar">
        <div className="wt-tabs" role="group" aria-label="Direction on this page">
          {["all", "sent", "received"].map(value => <button type="button" key={value} aria-pressed={value === direction}
            onClick={() => setDirection(value)}>{value === "all" ? <>All activity {records && <span>{records.length}</span>}</> : DIRECTION[value]}</button>)}
        </div>
        {props.embedded && records && <button type="button" className="wt-pending" aria-pressed={status === "pending"}
          title="Pending transactions on this page" onClick={() => { setDirection("all"); setStatus(status === "pending" ? "" : "pending"); }}>
          {records.filter(record => !record.block).length} pending on this page
        </button>}
        <TableSearch label="Search this page" value={query} onChange={setQuery} />
        <button type="button" className="wt-outline" aria-expanded={filterOpen} onClick={() => setFilterOpen(!filterOpen)}>
          <ListFilter size={16} />{status ? status === "confirmed" ? "Confirmed" : "Pending" : "Filters"}
        </button>
      </div>}
      {filterOpen && <div className="wt-filters">
        <label>Status<select value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">All statuses</option><option value="confirmed">Confirmed</option><option value="pending">Pending</option>
        </select></label>
        <button type="button" className="text-link" onClick={clear}>Reset filters</button>
      </div>}
      {pendingAtNode && <p className="wt-message" role="status">This node reports pending transactions for this wallet. They appear here once included in a block.</p>}
      {error && <p className="wt-message" role="alert">{error} <button className="text-link" onClick={() => setRetry(retry + 1)}>Retry</button></p>}
      {!error && !records && address && <p className="wt-message" role="status">Reading the history…</p>}
      {!address && <p className="wt-message">{props.data.unreadable.some(item => item.ref.id === props.selectedWalletId)
        ? "Select a wallet that can be read on this network." : "Select a wallet to read its activity."}</p>}
      {records?.length === 0 && skipped === 0 && (page === 1 && !hasNext && !pendingAtNode ? <div className="wt-welcome">
        <span className="wt-icon"><Activity aria-hidden="true" /></span>
        <div><strong>No transactions yet.</strong><p>When this wallet sends or receives funds, you’ll see the details here.</p></div>
      </div> : <p className="wt-message">No transactions on this page.</p>)}
      {records && records.length > 0 && !shown.length && <p className="wt-message">No matches on this page. <button className="text-link" onClick={clear}>Clear filters</button></p>}
      {shown.length > 0 && <div className="wt-records">
        <div className="wt-columns">
          <span>{header("date", shown.some(item => item.time) ? "Date (UTC)" : "Block")}</span>
          <span>{header("type", "Type")}</span>
          <span>{header("party", "Details")}</span>
          <span>{header("status", "Status")}</span>
          <span>{header("amount", "Amount")}</span>
        </div>
        {shown.map(({ record, kind, time, direction: flow, units, party, state, status: description, credit, registration, Icon, tone }) =>
          <div className="wt-entry" key={record.id}>
            <span className="wt-when">{time ? <time dateTime={time.toISOString()}>{shortDate(time, props.calendar, currentYear)}</time> :
              record.block ? `Block ${record.block.height.toLocaleString("en")}` : "—"}</span>
            <span className="wt-state" data-state={state} aria-hidden="true">
              {state === "Not final" ? <span><span className="wt-confirmed">Confirmed</span><small>Not final</small></span> : state}
            </span>
            <details className="tx-detail wt-entry-detail" onToggle={event => toggle(record.id, event.currentTarget.open)}>
              <summary title={description}>
                <span className="wt-kind">
                  <span className="wt-icon" data-tone={tone}><Icon aria-hidden="true" /></span>
                  <span className={record.details.kind === "transfer" ? "wt-sr" : ""}>{kind}</span>
                  <span className="wt-sr"> · </span>
                  <span className={record.details.kind !== "transfer" ? "wt-sr" : ""}>{DIRECTION[flow]}</span>
                </span>
                {units !== undefined && <><span className="wt-sr"> · </span><strong className="tx-amount" data-flow={flow}>
                  {props.hideBalances ? hidden : transferredAmount(props.net, record, units)}
                </strong></>}
                {party && <><span className="wt-sr"> · </span><span className="tx-party" title={props.hideBalances ? undefined : party.address}>
                  {party.prefix} {!props.hideBalances && label(party.address)}<span>{props.hideBalances ? hidden : party.text}</span>
                </span></>}
                <span className="wt-sr"> · </span><span className="wt-sr">{description}</span>
                <ChevronRight size={16} className="wt-expand" aria-hidden="true" />
              </summary>
              <dl className="tx-facts">
                {time && <div><dt>Date</dt><dd><time dateTime={time.toISOString()} title={time.toISOString()}>{formatCalendarTime(time, props.calendar)}</time></dd></div>}
                {record.block && <div><dt>Block</dt><dd>{String(record.block.height)}</dd></div>}
                {!credit && record.block && <div><dt>Finality</dt><dd>{recordFinality(record) === null ? notFinalText(props.net) : recordFinality(record) ? "Final." : "Not final yet."}</dd></div>}
                {credit
                  ? <div><dt>Block id</dt><dd><code>{safeText(record.id)}</code></dd></div>
                  : <>
                    <div><dt>Transaction</dt><dd><code>{safeText(record.id)}</code></dd></div>
                    <div><dt>Sender</dt><dd>{account(record.id, record.sender)}</dd></div>
                    <div><dt>{registration ? "Registration and network fee" : "Fee"}</dt><dd>{props.hideBalances ? hidden : formatAmount(props.net, record.fee)}</dd></div>
                  </>}
                {record.memo && <div><dt>Memo</dt><dd>{safeText(record.memo)}</dd></div>}
                {!props.hideBalances && words.get(record.id) && record.details.kind !== "transfer" && <div><dt>What it did</dt><dd>{safeText(words.get(record.id)!.headline)}</dd></div>}
                {!props.hideBalances && words.get(record.id) && record.details.kind !== "transfer" && words.get(record.id)!.lines.map((line, index) => <div key={`word-${index}`}><dt>{safeText(line.label)}</dt><dd>{detail(record.id, line)}</dd></div>)}
                {record.details.kind === "transfer" && record.details.recipients.map((recipient, index) => <div key={index}><dt>{account(record.id, recipient.address)}</dt><dd>{props.hideBalances ? hidden : transferredAmount(props.net, record, BigInt(recipient.amount))}</dd></div>)}
                {record.details.kind === "transfer" && recordAsset(record) && <div><dt>Asset</dt><dd><code>{safeText(recordAsset(record)!.id)}</code></dd></div>}
                {record.details.kind === "transfer" && transferredLookAlike(props.net, record) !== null && <div><dt>Check the asset</dt><dd>{transferredLookAlike(props.net, record)}</dd></div>}
                {record.details.kind === "vote" && <div><dt>Vote</dt><dd>{record.details.entries.length === 1
                  ? "1 validator" : record.details.entries.length ? `${record.details.entries.length} validators` : "Withdrawn"}</dd></div>}
              </dl>
              {props.onManageAsset && words.get(record.id)?.assetId && <div className="flow-actions">
                <button type="button" className="button button-secondary" onClick={() => props.onManageAsset!(words.get(record.id)!.assetId!)}>Manage asset authority</button>
              </div>}
            </details>
          </div>)}
      </div>}
      {skipped > 0 && <p className="wt-message" role="status">{entriesNotShown(skipped)}</p>}
      {!props.compact && page === 1 && (locks.error || incoming.length > 0) && <div className="wt-locks">
        {props.hideBalances ? <h3>Incoming locks</h3> : !locks.error && <h3>Locks sent to you, not claimed yet</h3>}
        {locks.error && <p className="wt-message" role="alert">
          {lockWarning} <button type="button" className="text-link" onClick={locks.retry}>Retry</button>
        </p>}
        {!props.hideBalances && incoming.map(row => <details className="tx-detail" key={`lock-${row.id}`} onToggle={event => toggle(row.id, event.currentTarget.open)}>
          <summary>{safeText(row.headline)} · Received <span title={safeText(row.sender)}>from {label(row.sender)}{shortAddress(safeText(row.sender))}</span> · confirmed in block {row.height}</summary>
          <dl className="tx-facts">
            <div><dt>Transaction</dt><dd><code>{safeText(row.id)}</code></dd></div>
            <div><dt>Sender</dt><dd>{account(row.id, row.sender)}</dd></div>
            {row.memo && <div><dt>Memo</dt><dd>{safeText(row.memo)}</dd></div>}
            {row.lines.map((line, index) => <div key={`lock-line-${index}`}><dt>{safeText(line.label)}</dt><dd>{detail(row.id, line)}</dd></div>)}
          </dl>
        </details>)}
      </div>}
      {!props.compact && <footer className="wt-footer">
        <PageControls page={page} hasNext={hasNext} onPage={next => { setExpanded(new Set()); setPage(next); }} history />
        {wallet && <button type="button" className="wt-outline" aria-expanded={showVote} onClick={() => setShowVote(!showVote)}>
          Current vote <ArrowRight size={16} />
        </button>}
      </footer>}
      {showVote && <div className="wt-current"><CurrentVote view={wallet} validators={props.hideBalances ? [] : props.data.validators} /></div>}
    </div>
  </>;
}

/** A share as a percentage: 500 basis points are "5%". */
export const formatShare = (basisPoints: number) => `${basisPoints / 100}%`;

/**
 * What follows every inclusion in a block. Only the node's report that a transaction is final may
 * drop it; a send waits for inclusion only and reads no such report. On a network without
 * finality nothing ever becomes final.
 */
export function notFinalText(net: Pick<Network, "capabilities">): string {
  return net.capabilities.has("finality") ? "Not final yet." : "Not final: this network has no finality.";
}
