import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { CalendarMode } from "./calendar";
import type { Network, TxRecord, ValidatorInfo } from "./chainTypes";
import { IceLandscape } from "./Illustrations";
import { errorText } from "./network";
import { accountDetails, heartwoodOf, recordAsset, recordCredit, recordFinality } from "./heartwoodNetwork";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import { NetworkStatusPanel } from "./NetworkStatusPanel";
import { QrCode } from "./QrCode";
import { TEST_ROOT_URL, isTestNetwork } from "./testRoot";
import { canOpenPages, openPublicPage } from "./openPage";
import { activityRowsOf, incomingLockRows } from "./activityRows";
import { typeLabel, type ActivityRow } from "./activityDetail";
import { formatAmount, historyOf, safeText, type WalletData, type WalletView } from "./walletData";
import { WalletScopePicker, scopedWalletId, type WalletScope } from "./WalletScopePicker";
import { entriesNotShown } from "./shared/wallet-ops/copy";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import "./wallet-pages.css";

/** What every page of a connected profile reads: the network, the wallet data and the selection. */
/** `heldIds`: the wallets from a recovery phrase. The portfolio total counts only these; Receive also shows tracked addresses with a view-only note. */
export type WalletPageProps = { net: Network; data: WalletData; selectedWalletId: string; onSelectWallet: (id: string) => void; hideBalances?: boolean; heldIds?: ReadonlySet<string>; calendar?: CalendarMode };

const walletFor = (props: WalletPageProps) => props.data.wallets.find(wallet => wallet.ref.id === props.selectedWalletId);
const hidden = "••••";

export function WalletSelect(props: WalletPageProps) {
  if (props.data.wallets.length < 2) return null;
  return <label className="wallet-select">Wallet<select value={props.selectedWalletId} onChange={event => props.onSelectWallet(event.target.value)}>{props.data.wallets.map(wallet => <option key={wallet.ref.id} value={wallet.ref.id}>{wallet.ref.name}</option>)}</select></label>;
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
 * The selected wallet's current vote as the node reported it in the last read: each validator by
 * name, through `safeText`, with its share, and below them the full address that `validators`, the
 * network's validator list, holds for that name, through `safeText` and never shortened, in privacy
 * mode too. A name the list no longer holds shows no address. Read-only; Voting and Governance
 * both show it.
 */
export function CurrentVote({ view, validators }: { view: WalletView | undefined; validators: readonly ValidatorInfo[] }) {
  if (!view) return <p>Select a wallet that can be read on this network.</p>;
  const addresses = new Map(validators.map(validator => [validator.name, validator.address]));
  return view.info.vote.length
    ? <ul className="vote-current">{view.info.vote.map(entry => {
      const address = addresses.get(entry.validator);
      return <li key={entry.validator}><strong>{safeText(entry.validator)}</strong><span>{formatShare(entry.basisPoints)}</span>{address !== undefined && <code>{safeText(address)}</code>}</li>;
    })}</ul>
    : <p>This wallet does not vote.</p>;
}

/** Wallets the network cannot read, with the reason: never shown with a balance. */
function Unreadable({ data }: { data: WalletData }) {
  if (!data.unreadable.length) return null;
  return <div className="error-banner" role="note"><div>{data.unreadable.map(({ ref, problem }) => <p key={ref.id}>{ref.name}: {problem}</p>)}</div></div>;
}

export function WalletOverview(props: WalletPageProps & { onSend: () => void; onReceive: () => void; onActivity: () => void; onGovernance: () => void }) {
  const [scope, setScope] = useState<WalletScope>("all");
  const held = props.heldIds;
  const wallets = props.data.wallets.map(wallet => ({ id: wallet.ref.id, name: wallet.ref.name, detail: held && !held.has(wallet.ref.id) ? "Tracked" : "Wallet" }));
  const scoped = props.data.wallets.find(wallet => wallet.ref.id === scopedWalletId(scope));
  const counted = props.data.wallets.filter(wallet => !held || held.has(wallet.ref.id));
  const total = counted.reduce((sum, wallet) => sum + wallet.balance, 0n);
  const amount = props.hideBalances ? hidden : scoped ? formatAmount(props.net, scoped.balance) : props.data.wallets.length ? formatAmount(props.net, total) : "No wallets yet";
  const pick = (next: WalletScope) => { setScope(next); const id = scopedWalletId(next); if (id) props.onSelectWallet(id); };
  return <div className="dashboard-view">
    <Unreadable data={props.data} />
    <section className="portfolio-hero"><div className="portfolio-copy">{wallets.length > 0 && <WalletScopePicker wallets={wallets} scope={scope} onScope={pick} />}<span className="eyebrow">{scoped ? "WALLET BALANCE" : "TOTAL PORTFOLIO"}</span><h2><PortfolioAmount amount={amount} symbol={nativeTicker(props.net)} /></h2><span className="connection-note">Read at block {String(props.data.height)}{!scoped && counted.length < props.data.wallets.length ? ". Tracked addresses are not counted." : ""}</span>{props.data.wallets.length > 0 && <div className="portfolio-actions"><button className="button button-primary" onClick={props.onSend}>Send</button><button className="button button-secondary" onClick={props.onReceive}>Receive</button></div>}</div><IceLandscape /></section>
    <div className="overview-summary"><button onClick={props.onActivity}>View activity</button><button onClick={props.onGovernance}>Validators and your vote</button></div>
    <WalletAssets {...props} />
    <NetworkStatusPanel net={props.net} height={props.data.height} calendar={props.calendar} />
    <WalletActivity {...props} compact />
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
  if (!wallet || concealed || wallet.balance !== 0n || !isTestNetwork(net.chain.name)) return null;
  // Inside the app the address can be opened in the system browser by the page's name; the address stays on the line, to copy, whatever happens.
  const open = async () => { setFailed(false); setFailed(!(await openPublicPage("test-root")).opened); };
  return <p className="settings-copy zero-balance-note" role="note">This wallet holds no test {nativeTicker(net)} yet.{url !== null && <> How to get some is explained at <code>{url}</code>.{canOpenPages() && <> <button type="button" className="zero-balance-open" onClick={() => { void open(); }}>Open in browser</button></>}{failed && <> Your browser could not be opened. Copy the address instead.</>}</>}</p>;
}

export function WalletAssets(props: WalletPageProps & { heading?: string }) {
  const wallet = walletFor(props);
  return <section className="panel"><div className="panel-head"><h2>{props.heading ?? "Assets"}</h2><WalletSelect {...props} /></div><div className="asset-row"><strong>{nativeTicker(props.net)}</strong><span>{props.hideBalances ? hidden : wallet ? formatAmount(props.net, wallet.balance) : "No wallet selected"}</span></div>
    <ZeroBalanceNote net={props.net} wallet={wallet} hidden={props.hideBalances === true} />
    <AccountFacts wallet={wallet} hidden={props.hideBalances === true} />
    <p className="settings-copy">Native assets are made and managed from a wallet that can sign.</p></section>;
}

/** What the current API reports about an account besides its balance: nonces and how it is authenticated. */
function AccountFacts({ wallet, hidden: concealed }: { wallet: WalletView | undefined; hidden: boolean }) {
  const details = wallet ? accountDetails(wallet.info) : null;
  if (!wallet || !details) return null;
  return <dl className="tx-facts" aria-label="Account details">
    <div><dt>Known to the chain</dt><dd>{details.exists ? "Yes" : "No, not seen yet"}</dd></div>
    <div><dt>Nonce</dt><dd>{concealed ? hidden : String(details.nonce)}</dd></div>
    {details.pendingNonce !== null && <div><dt>Nonce with waiting transactions</dt><dd>{concealed ? hidden : String(details.pendingNonce)}</dd></div>}
    {details.authentication && <div><dt>Authentication</dt><dd>{safeText(details.authentication.state)}</dd></div>}
    {details.everValidator !== null && <div><dt>Has been a validator</dt><dd>{details.everValidator ? "Yes" : "No"}</dd></div>}
    <div><dt>Read at block</dt><dd>{details.height.toLocaleString("en")}</dd></div>
  </dl>;
}

export function WalletReceive(props: WalletPageProps) {
  const [message, setMessage] = useState("");
  const wallet = walletFor(props) ?? props.data.wallets[0];
  const isTracked = wallet !== undefined && props.heldIds !== undefined && !props.heldIds.has(wallet.ref.id);
  // A note about a copied address never outlives the address it was about.
  useEffect(() => setMessage(""), [wallet?.ref.id]);
  const networkName = safeText(heartwoodOf(props.net)?.config.name ?? props.net.chain.name ?? "this network");
  return <section className="panel receive-card"><WalletSelect {...props} selectedWalletId={wallet?.ref.id ?? ""} /><h2>Receive</h2><p>Use this address on {networkName} to receive {nativeTicker(props.net)} and IceRoot native assets.</p>{isTracked && <p className="settings-copy" role="note">View-only tracked address. You do not hold the recovery phrase for this wallet on this device.</p>}{wallet
    ? <div className="receive-body">
      <div className="receive-details">
        <span className="receive-label">Network</span>
        <span className="wallet-band-status"><span className="tiny-dot" aria-hidden="true" /> {networkName}</span>
        <span className="receive-label">Wallet</span>
        <strong className="receive-name">{wallet.ref.name}</strong>
        <span className="receive-label">Address</span>
        {props.hideBalances ? <code className="receive-address">{hidden}</code> : <GroupedAddress address={wallet.ref.address} />}
        <button className="button button-secondary" onClick={() => { void navigator.clipboard.writeText(wallet.ref.address).then(() => setMessage("Address copied"), () => setMessage("Clipboard unavailable")); }}>Copy address</button>
      </div>
      {!props.hideBalances && <QrCode text={wallet.ref.address} label={`QR code of the address of ${wallet.ref.name}`} />}
    </div>
    : <p>Add a wallet first.</p>}<p role="status">{message}</p></section>;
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

/** The kind of a record as the summary words it: the current API's operation name, else the SDK's kind. */
function recordKind(record: TxRecord): string {
  const named = (record as unknown as { typeName?: string }).typeName;
  return named ? safeText(named.toLowerCase().replaceAll("_", " ")) : record.details.kind;
}

/** An address shortened for a collapsed row: its start and its end. The whole address is in the row's details. */
export function shortAddress(address: string): string {
  return address.length > 24 ? `${address.slice(0, 10)}…${address.slice(-6)}` : address;
}

/**
 * What a collapsed history row says besides its kind and direction: the amount in ROOT and the other party. A transfer
 * you sent shows what all its recipients got and the first recipient; one you received shows what reached this wallet
 * and the sender; a burn shows the amount. Other records show nothing more. Privacy mode leaves the amount out.
 */
function summaryOf(record: TxRecord, own: string | undefined, net: Network, concealed: boolean): { key: string; element: ReactNode }[] {
  const parts: { key: string; element: ReactNode }[] = [];
  const customAsset = recordAsset(record);
  const amount = (units: bigint) => <strong className="tx-amount">{concealed ? hidden : customAsset ? transferredAmount(net, record, units) : formatAmount(net, units)}</strong>;
  const { details } = record;
  const credit = recordCredit(record);
  if (credit) parts.push({ key: "amount", element: amount(credit.reward > 0n ? credit.reward : credit.donation) });
  if (details.kind === "burn") parts.push({ key: "amount", element: amount(BigInt(details.amount)) });
  if (details.kind !== "transfer" || details.recipients.length === 0) return parts;
  const direction = record.direction ?? "other";
  const counted = direction === "received" ? details.recipients.filter(recipient => recipient.address === own) : details.recipients;
  parts.push({ key: "amount", element: amount(counted.reduce((sum, recipient) => sum + BigInt(recipient.amount), 0n)) });
  if (direction === "received") parts.push({ key: "party", element: <span className="tx-party" title={safeText(record.sender)}>from {shortAddress(safeText(record.sender))}</span> });
  else if (direction !== "to-self") {
    const first = safeText(details.recipients[0]!.address);
    const more = details.recipients.length - 1;
    parts.push({ key: "party", element: <span className="tx-party" title={first}>to {shortAddress(first)}{more > 0 ? ` and ${more} more` : ""}</span> });
  }
  return parts;
}

/** An amount a transfer moved: in the transferred asset and its precision, or in the network coin for a plain transfer. */
function transferredAmount(net: Network, record: TxRecord, units: bigint): string {
  const asset = recordAsset(record);
  return asset ? `${exactAmount(units, asset.decimals)} ${safeText(asset.symbol)}` : formatAmount(net, units);
}

const DIRECTION: Record<string, string> = { sent: "Sent", received: "Received", "to-self": "To yourself", other: "Other" };

/**
 * A wallet's history, a page at a time, read again on each new block. Everything a record holds
 * comes from the node, so its text (memo, addresses) is shown through `safeText`.
 */
export function WalletActivity(props: WalletPageProps & { compact?: boolean }) {
  const wallet = walletFor(props);
  const [page, setPage] = useState(1);
  // The page read last, with the account, network and page it was read for: rows of another account are never shown
  // (nor computed with this one's address) while the read of the selected account is pending.
  const [loaded, setLoaded] = useState<{ address: string; nethash: string; page: number; records: readonly TxRecord[]; hasNext: boolean; skipped: number } | null>(null);
  const [failure, setFailure] = useState<{ address: string; message: string } | null>(null);
  const forThis = loaded !== null && loaded.address === wallet?.ref.address && loaded.nethash === props.net.chain.nethash && loaded.page === page ? loaded : null;
  const records = forThis?.records ?? null;
  const hasNext = forThis?.hasNext ?? false;
  // How many records of the page were left out because their shape is not known.
  const skipped = forThis?.skipped ?? 0;
  const error = failure !== null && failure.address === wallet?.ref.address ? failure.message : "";
  const [retry, setRetry] = useState(0);
  // Every kind of transaction in words (activityRows.ts); the list reads without it.
  const [words, setWords] = useState<ReadonlyMap<string, ActivityRow>>(() => new Map());
  // The locks others opened for this address that are not claimed yet: the indexer lists no history of them (activityRows.ts).
  const [incoming, setIncoming] = useState<readonly ActivityRow[]>([]);
  useEffect(() => { setPage(1); }, [wallet?.ref.address]);
  useEffect(() => {
    let cancelled = false;
    if (wallet && !props.compact && page === 1) void incomingLockRows(props.net, wallet.ref.address).then(rows => { if (!cancelled) setIncoming(rows); }, () => { if (!cancelled) setIncoming([]); });
    else setIncoming([]);
    return () => { cancelled = true; };
  }, [props.net, wallet?.ref.address, props.data.height, page, retry, props.compact]);
  useEffect(() => {
    let cancelled = false;
    if (wallet) void activityRowsOf(props.net, wallet.ref.address, page).then(rows => { if (!cancelled) setWords(rows); }, () => { if (!cancelled) setWords(new Map()); });
    return () => { cancelled = true; };
  }, [props.net, wallet?.ref.address, props.data.height, page, retry]);
  useEffect(() => {
    let cancelled = false; setFailure(null);
    if (wallet) {
      const address = wallet.ref.address, nethash = props.net.chain.nethash;
      void historyOf(props.net, address, page).then(
        result => { if (!cancelled) { setLoaded({ address, nethash, page, records: result.records, hasNext: result.hasNext, skipped: result.skipped }); } },
        reason => { if (!cancelled) { setLoaded(null); setFailure({ address, message: errorText(reason, "The history could not be read") }); } });
    }
    return () => { cancelled = true; };
  }, [props.net, wallet?.ref.address, props.data.height, page, retry]);
  const shown = props.compact ? records?.slice(0, 5) : records;
  return <section className="panel"><div className="panel-head"><h2>{props.compact ? "Recent activity" : "Activity"}</h2><WalletSelect {...props} /></div>
    {error && <p role="alert">{error} <button className="text-link" onClick={() => setRetry(retry + 1)}>Retry</button></p>}
    {!error && !records && wallet && <p role="status">Reading the history…</p>}
    {records?.length === 0 && skipped === 0 && <p>No transactions {page === 1 ? "yet" : "on this page"}.</p>}
    {shown?.map(record => <details className="tx-detail" key={record.id}>
      <summary>{recordCredit(record) ? safeText(typeLabel((record as unknown as { typeName: string }).typeName)) : words.get(record.id) && record.details.kind !== "transfer" ? safeText(typeLabel(words.get(record.id)!.type)) : recordKind(record)} · {DIRECTION[record.direction ?? "other"]}{summaryOf(record, wallet?.ref.address, props.net, props.hideBalances === true).map(part => <Fragment key={part.key}> · {part.element}</Fragment>)} · {record.block ? `confirmed in block ${record.block.height}${recordCredit(record) ? "" : ` · ${recordFinality(record) === null ? notFinalText(props.net) : recordFinality(record) ? "Final." : "Not final yet."}`}` : "pending"}</summary>
      <dl className="tx-facts">
        {recordCredit(record)
          ? <div><dt>Block id</dt><dd><code>{safeText(record.id)}</code></dd></div>
          : <>
            <div><dt>Transaction</dt><dd><code>{safeText(record.id)}</code></dd></div>
            <div><dt>Sender</dt><dd><code>{safeText(record.sender)}</code></dd></div>
            <div><dt>Fee</dt><dd>{props.hideBalances ? hidden : formatAmount(props.net, record.fee)}</dd></div>
          </>}
        {record.memo && <div><dt>Memo</dt><dd>{safeText(record.memo)}</dd></div>}
        {!props.hideBalances && words.get(record.id) && record.details.kind !== "transfer" && <div><dt>What it did</dt><dd>{safeText(words.get(record.id)!.headline)}</dd></div>}
        {!props.hideBalances && words.get(record.id) && record.details.kind !== "transfer" && words.get(record.id)!.lines.map((line, index) => <div key={`word-${index}`}><dt>{safeText(line.label)}</dt><dd>{line.mono ? <code>{safeText(line.value)}</code> : safeText(line.value)}</dd></div>)}
        {record.details.kind === "transfer" && record.details.recipients.map((recipient, index) => <div key={index}><dt><code>{safeText(recipient.address)}</code></dt><dd>{props.hideBalances ? hidden : transferredAmount(props.net, record, BigInt(recipient.amount))}</dd></div>)}
        {record.details.kind === "transfer" && recordAsset(record) && <div><dt>Asset</dt><dd><code>{safeText(recordAsset(record)!.id)}</code></dd></div>}
        {record.details.kind === "vote" && <div><dt>Vote</dt><dd>{record.details.entries.length ? `${record.details.entries.length} validators` : "Withdrawn"}</dd></div>}
      </dl>
    </details>)}
    {skipped > 0 && <p role="status">{entriesNotShown(skipped)}</p>}
    {!props.hideBalances && incoming.length > 0 && <>
      <h3>Locks sent to you, not claimed yet</h3>
      {incoming.map(row => <details className="tx-detail" key={`lock-${row.id}`}>
        <summary>{safeText(row.headline)} · Received · confirmed in block {row.height}</summary>
        <dl className="tx-facts">
          <div><dt>Transaction</dt><dd><code>{safeText(row.id)}</code></dd></div>
          <div><dt>Sender</dt><dd><code>{safeText(row.sender)}</code></dd></div>
          {row.memo && <div><dt>Memo</dt><dd>{safeText(row.memo)}</dd></div>}
          {row.lines.map((line, index) => <div key={`lock-line-${index}`}><dt>{safeText(line.label)}</dt><dd>{line.mono ? <code>{safeText(line.value)}</code> : safeText(line.value)}</dd></div>)}
        </dl>
      </details>)}
    </>}
    {!props.compact && <div className="flow-actions"><button className="button button-ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</button><span>Page {page}</span><button className="button button-ghost" disabled={!hasNext} onClick={() => setPage(page + 1)}>Older</button></div>}
  </section>;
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
