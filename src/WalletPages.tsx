import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { Network, TxRecord, ValidatorInfo } from "./chainTypes";
import { IceLandscape } from "./Illustrations";
import { errorText } from "./network";
import { accountDetails, heartwoodOf, recordFinality } from "./heartwoodNetwork";
import { NetworkStatusPanel } from "./NetworkStatusPanel";
import { QrCode } from "./QrCode";
import { formatAmount, historyOf, safeText, type WalletData, type WalletView } from "./walletData";
import { WalletScopePicker, scopedWalletId, type WalletScope } from "./WalletScopePicker";
import "./wallet-pages.css";

/** What every page of a connected profile reads: the network, the wallet data and the selection. */
/** `heldIds`: the wallets from a recovery phrase. The portfolio total counts only these and Receive offers only these; a tracked address is neither. */
export type WalletPageProps = { net: Network; data: WalletData; selectedWalletId: string; onSelectWallet: (id: string) => void; hideBalances?: boolean; heldIds?: ReadonlySet<string> };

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
  // A network the wallet only reads has no wallet it holds: every followed address counts.
  const counted = props.data.wallets.filter(wallet => heartwoodOf(props.net) !== null || !held || held.has(wallet.ref.id));
  const total = counted.reduce((sum, wallet) => sum + wallet.balance, 0n);
  const amount = props.hideBalances ? hidden : scoped ? formatAmount(props.net, scoped.balance) : props.data.wallets.length ? formatAmount(props.net, total) : "No wallets yet";
  const pick = (next: WalletScope) => { setScope(next); const id = scopedWalletId(next); if (id) props.onSelectWallet(id); };
  return <div className="dashboard-view">
    <Unreadable data={props.data} />
    <section className="portfolio-hero"><div className="portfolio-copy">{wallets.length > 0 && <WalletScopePicker wallets={wallets} scope={scope} onScope={pick} />}<span className="eyebrow">{scoped ? "WALLET BALANCE" : "TOTAL PORTFOLIO"}</span><h2><PortfolioAmount amount={amount} symbol={props.net.token.symbol} /></h2><span className="connection-note">Read at block {String(props.data.height)}{!scoped && counted.length < props.data.wallets.length ? ". Tracked addresses are not counted." : ""}</span>{(!held || held.size > 0) && heartwoodOf(props.net) === null && <div className="portfolio-actions"><button className="button button-primary" onClick={props.onSend}>Send</button><button className="button button-secondary" onClick={props.onReceive}>Receive</button></div>}</div><IceLandscape /></section>
    <div className="overview-summary"><button onClick={props.onActivity}>View activity</button><button onClick={props.onGovernance}>Validators and your vote</button></div>
    <WalletAssets {...props} />
    <NetworkStatusPanel net={props.net} height={props.data.height} />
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

export function WalletAssets(props: WalletPageProps) {
  const wallet = walletFor(props);
  // Today's devnet has one asset, ROOT; other assets arrive with the "assets" capability.
  return <section className="panel"><div className="panel-head"><h2>Assets</h2><WalletSelect {...props} /></div><div className="asset-row"><strong>{props.net.token.symbol}</strong><span>{props.hideBalances ? hidden : wallet ? formatAmount(props.net, wallet.balance) : "No wallet selected"}</span></div>
    <AccountFacts wallet={wallet} hidden={props.hideBalances === true} /></section>;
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
  // Only a wallet from a recovery phrase (`heldIds`) is the holder's to receive into. A tracked
  // address belongs to someone else, so it is never offered here, even while it is the selected
  // wallet; without `heldIds` nothing is offered.
  const own = { ...props, data: { ...props.data, wallets: props.data.wallets.filter(item => props.heldIds?.has(item.ref.id) ?? false) } };
  const wallet = walletFor(own) ?? own.data.wallets[0];
  // A note about a copied address never outlives the address it was about.
  useEffect(() => setMessage(""), [wallet?.ref.id]);
  // The address was checked against the connected network when the data was read. The wallet's
  // name is always shown, so a fallback from a tracked selection never reads as that address.
  return <section className="panel receive-card"><WalletSelect {...own} selectedWalletId={wallet?.ref.id ?? ""} /><h2>Receive {props.net.token.symbol}</h2>{wallet
    ? <div className="receive-body">
      <div className="receive-details">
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

const DIRECTION: Record<string, string> = { sent: "Sent", received: "Received", "to-self": "To yourself", other: "Other" };

/**
 * A wallet's history, a page at a time, read again on each new block. Everything a record holds
 * comes from the node, so its text (memo, addresses) is shown through `safeText`.
 */
export function WalletActivity(props: WalletPageProps & { compact?: boolean }) {
  const wallet = walletFor(props);
  const [page, setPage] = useState(1);
  const [records, setRecords] = useState<readonly TxRecord[] | null>(null);
  const [hasNext, setHasNext] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => { setPage(1); }, [wallet?.ref.address]);
  useEffect(() => {
    let cancelled = false; setError("");
    if (wallet) void historyOf(props.net, wallet.ref.address, page).then(
      result => { if (!cancelled) { setRecords(result.records); setHasNext(result.hasNext); } },
      reason => { if (!cancelled) { setRecords(null); setError(errorText(reason, "The history could not be read")); } });
    return () => { cancelled = true; };
  }, [props.net, wallet?.ref.address, props.data.height, page, retry]);
  const shown = props.compact ? records?.slice(0, 5) : records;
  return <section className="panel"><div className="panel-head"><h2>{props.compact ? "Recent activity" : "Activity"}</h2><WalletSelect {...props} /></div>
    {error && <p role="alert">{error} <button className="text-link" onClick={() => setRetry(retry + 1)}>Retry</button></p>}
    {!error && !records && wallet && <p role="status">Reading the history…</p>}
    {records?.length === 0 && <p>No transactions {page === 1 ? "yet" : "on this page"}.</p>}
    {shown?.map(record => <details className="tx-detail" key={record.id}>
      <summary>{recordKind(record)} · {DIRECTION[record.direction ?? "other"]} · {record.block ? `confirmed in block ${record.block.height} · ${recordFinality(record) === null ? notFinalText(props.net) : recordFinality(record) ? "Final." : "Not final yet."}` : "pending"}</summary>
      <dl className="tx-facts">
        <div><dt>Transaction</dt><dd><code>{safeText(record.id)}</code></dd></div>
        <div><dt>Sender</dt><dd><code>{safeText(record.sender)}</code></dd></div>
        <div><dt>Fee</dt><dd>{props.hideBalances ? hidden : formatAmount(props.net, record.fee)}</dd></div>
        {record.memo && <div><dt>Memo</dt><dd>{safeText(record.memo)}</dd></div>}
        {record.details.kind === "transfer" && record.details.recipients.map((recipient, index) => <div key={index}><dt><code>{safeText(recipient.address)}</code></dt><dd>{props.hideBalances ? hidden : formatAmount(props.net, recipient.amount)}</dd></div>)}
        {record.details.kind === "vote" && <div><dt>Vote</dt><dd>{record.details.entries.length ? `${record.details.entries.length} validators` : "Withdrawn"}</dd></div>}
      </dl>
    </details>)}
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
