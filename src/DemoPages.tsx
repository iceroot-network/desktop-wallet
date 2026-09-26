import { useEffect, useRef, useState } from "react";
import {
  ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronRight,
  CircleX, Clock3, Copy, Layers3, Leaf, Orbit, Search, ShieldCheck,
  Snowflake, Vote, Wallet2, X
} from "lucide-react";
import { Flow } from "./Flow";
import { IceLandscape } from "./Illustrations";
import type { DemoAsset, DemoData, DemoTransaction, DemoValidator, DemoWallet } from "./mockData";
import { formatDemoAmount } from "./mockData";
import "./demo-pages.css";

export type DemoPageProps = {
  data: DemoData;
  selectedWalletId: string;
  onSelectWallet: (walletId: string) => void;
  hideBalances?: boolean;
};
type WalletActions = { onSend: () => void; onReceive: () => void };
type DemoOverviewProps = DemoPageProps & WalletActions & { onActivity: () => void; onGovernance: () => void };
const hidden = "••••••";
const display = (value: number, hide?: boolean) => hide ? hidden : formatDemoAmount(value);
const shortDate = (value: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(value));
const fullDate = (value: string) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(value));
const walletFor = (props: DemoPageProps) => props.data.wallets.find(wallet => wallet.id === props.selectedWalletId) ?? props.data.wallets[0];
const assetFor = (data: DemoData, id: string) => data.assets.find(asset => asset.id === id) ?? data.assets[0];
const balanceFor = (wallet: DemoWallet, assetId: string) => assetId === "root" ? wallet.balance : wallet.assets.find(holding => holding.assetId === assetId)?.balance ?? 0;
const initials = (name: string) => name.split(" ").slice(0, 2).map(word => word[0]).join("");

function AssetMark({ asset, small = false }: { asset: DemoAsset; small?: boolean }) {
  const Icon = asset.id === "root" ? Snowflake : asset.color === "moss" ? Leaf : Orbit;
  return <span className={`demo-asset-mark ${asset.color} ${small ? "small" : ""}`}><Icon size={small ? 16 : 24} strokeWidth={1.5} /></span>;
}
function ValidatorMark({ validator }: { validator: DemoValidator }) {
  return <span className={`demo-validator-mark ${validator.color}`}>{initials(validator.name)}</span>;
}
function WalletSelect({ data, selectedWalletId, onSelectWallet }: DemoPageProps) {
  return <label className="demo-wallet-select"><Wallet2 size={15} /><select aria-label="Demo wallet" value={selectedWalletId} onChange={event => onSelectWallet(event.target.value)}>{data.wallets.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}</select></label>;
}
function Status({ value }: { value: DemoTransaction["status"] }) {
  const Icon = value === "confirmed" ? Check : value === "pending" ? Clock3 : CircleX;
  return <span className={`demo-status ${value}`}><Icon size={12} />{value === "confirmed" ? "Confirmed" : value === "pending" ? "Pending" : "Failed"}</span>;
}
function transactionTitle(transaction: DemoTransaction, data: DemoData) {
  const validator = data.validators.find(item => item.id === transaction.validatorId);
  if (transaction.kind === "vote") return `Voted for ${validator?.name ?? "a validator"}`;
  if (transaction.kind === "unvote") return "Vote removed";
  if (transaction.kind === "migration") return `${assetFor(data, transaction.assetId).name} migrated`;
  if (transaction.status === "failed") return "Transfer failed";
  if (transaction.status === "pending") return "Transfer pending";
  const peer = transaction.direction === "incoming" ? transaction.from : transaction.to;
  const name = data.contacts.find(contact => contact.address === peer)?.name;
  return `${transaction.direction === "incoming" ? "Received" : "Sent"}${name ? ` ${transaction.direction === "incoming" ? "from" : "to"} ${name}` : " transfer"}`;
}
function TransactionRow({ transaction, data, hideBalances, onOpen }: { transaction: DemoTransaction; data: DemoData; hideBalances?: boolean; onOpen: () => void }) {
  const Icon = transaction.kind === "vote" || transaction.kind === "unvote" ? Vote : transaction.kind === "migration" ? Layers3 : transaction.direction === "incoming" ? ArrowDownLeft : ArrowUpRight;
  const asset = assetFor(data, transaction.assetId);
  const wallet = data.wallets.find(item => item.id === transaction.walletId);
  return <button className={`demo-transaction ${transaction.status}`} onClick={onOpen}>
    <span className={`demo-tx-icon ${transaction.direction}`}><Icon size={17} /></span>
    <span className="demo-tx-copy"><strong>{transactionTitle(transaction, data)}</strong><small>{wallet?.name} <span>·</span> {shortDate(transaction.timestamp)}</small></span>
    <span className="demo-tx-value"><strong>{transaction.amount > 0 ? `${hideBalances ? hidden : `${transaction.direction === "incoming" ? "+" : transaction.direction === "outgoing" ? "−" : ""}${formatDemoAmount(transaction.amount)}`} ${asset.symbol}` : transaction.kind === "unvote" ? "Unvote" : "Vote"}</strong><Status value={transaction.status} /></span>
    <ChevronRight className="demo-tx-chevron" size={15} />
  </button>;
}
function TransactionDetail({ transaction, data, hideBalances, onClose }: { transaction: DemoTransaction; data: DemoData; hideBalances?: boolean; onClose: () => void }) {
  const asset = assetFor(data, transaction.assetId);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    return () => { if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true }); };
  }, [transaction.id]);
  return <section className="demo-detail" aria-label="Transaction details">
    <div className="demo-section-heading"><h2 ref={heading} tabIndex={-1}>Transaction details</h2><button className="icon-button" aria-label="Close transaction details" onClick={onClose}><X size={17} /></button></div>
    <div className="demo-detail-amount"><AssetMark asset={asset} /><strong>{display(transaction.amount, hideBalances)} <small>{asset.symbol}</small></strong><Status value={transaction.status} /></div>
    <dl className="demo-facts"><div><dt>Type</dt><dd>{transaction.kind === "migration" ? "Asset migration" : transaction.kind === "unvote" ? "Remove vote" : transaction.kind === "vote" ? "Validator vote" : "Transfer"}</dd></div><div><dt>Wallet</dt><dd>{data.wallets.find(wallet => wallet.id === transaction.walletId)?.name}</dd></div><div><dt>Date</dt><dd>{fullDate(transaction.timestamp)} UTC</dd></div><div><dt>From</dt><dd><code>{transaction.from}</code></dd></div><div><dt>To</dt><dd><code>{transaction.to}</code></dd></div><div><dt>Fee</dt><dd>{display(transaction.fee, hideBalances)} ROOT</dd></div>{transaction.blockHeight !== null && <div><dt>Block</dt><dd>#{formatDemoAmount(transaction.blockHeight)}</dd></div>}{transaction.memo && <div><dt>Memo</dt><dd>{transaction.memo}</dd></div>}<div><dt>Reference</dt><dd><code>{transaction.id}</code></dd></div></dl>
    <p className="demo-footnote">Demo transaction. No funds were sent.</p>
  </section>;
}

export function DemoOverview(props: DemoOverviewProps) {
  const { data, hideBalances, onSend, onReceive, onActivity, onGovernance } = props;
  const wallet = walletFor(props);
  const transactions = data.transactions.filter(transaction => transaction.walletId === wallet.id);
  const validator = data.validators.find(item => item.id === wallet.voteValidatorId);
  const [detailId, setDetailId] = useState<string | null>(null);
  const detail = transactions.find(transaction => transaction.id === detailId);
  return <div className="demo-page demo-overview">
    <section className="demo-balance-hero">
      <div className="demo-balance-copy"><WalletSelect {...props} /><span className="eyebrow">AVAILABLE BALANCE</span><h2>{display(wallet.balance, hideBalances)} <span>ROOT</span></h2><p>{wallet.assets.length} other assets <span>·</span> Demo Testnet</p><div className="demo-actions"><button className="button button-primary" onClick={onSend}><ArrowUpRight size={16} /> Send</button><button className="button button-secondary" onClick={onReceive}><ArrowDownLeft size={16} /> Receive</button></div></div>
      <IceLandscape />
    </section>
    <div className="demo-overview-summary"><div className="demo-holdings-strip">{wallet.assets.map(holding => { const asset = assetFor(data, holding.assetId); return <div key={asset.id}><AssetMark asset={asset} small /><span><strong>{display(holding.balance, hideBalances)} <small>{asset.symbol}</small></strong><small>{asset.name}</small></span></div>; })}</div><button className="demo-vote-summary" onClick={onGovernance}><span className="demo-tx-icon"><Vote size={18} /></span><span><small>Your validator</small><strong>{validator?.name ?? "Choose a validator"}</strong></span><ChevronRight size={16} /></button></div>
    <section className="demo-recent"><div className="demo-section-heading"><h2>Recent activity</h2><button className="text-link" onClick={onActivity}>View all <ArrowRight size={14} /></button></div><div className="demo-transactions">{transactions.slice(0, 5).map(transaction => <TransactionRow key={transaction.id} transaction={transaction} data={data} hideBalances={hideBalances} onOpen={() => setDetailId(transaction.id)} />)}</div>{detail && <TransactionDetail transaction={detail} data={data} hideBalances={hideBalances} onClose={() => setDetailId(null)} />}</section>
  </div>;
}

export function DemoWallets(props: DemoPageProps & WalletActions) {
  const { data, selectedWalletId, onSelectWallet, hideBalances, onSend, onReceive } = props;
  const selected = walletFor(props);
  const validator = data.validators.find(item => item.id === selected.voteValidatorId);
  return <div className="demo-page">
    <div className="demo-wallet-grid">{data.wallets.map((wallet, index) => <button key={wallet.id} className={`demo-wallet-card ${wallet.id === selectedWalletId ? "selected" : ""}`} onClick={() => onSelectWallet(wallet.id)} aria-pressed={wallet.id === selectedWalletId}><span className="demo-wallet-card-heading"><span className="wallet-avatar">{initials(wallet.name)}</span><span className="eyebrow">0{index + 1}</span>{wallet.id === selectedWalletId && <Check size={16} />}</span><strong className="demo-wallet-name">{wallet.name}</strong><span className="demo-wallet-balance">{display(wallet.balance, hideBalances)} <small>ROOT</small></span><span className="demo-wallet-card-footer">{wallet.assets.length + 1} assets <span>{wallet.voteValidatorId ? "Voting" : "No vote"}</span></span></button>)}</div>
    <section className="demo-wallet-detail"><div className="demo-section-heading"><div><span className="eyebrow">SELECTED WALLET</span><h2>{selected.name}</h2></div><div className="demo-actions"><button className="button button-secondary" onClick={onReceive}><ArrowDownLeft size={15} /> Receive</button><button className="button button-primary" onClick={onSend}><ArrowUpRight size={15} /> Send</button></div></div><dl className="demo-facts"><div><dt>Demo reference</dt><dd><code>{selected.address}</code></dd></div><div><dt>Validator</dt><dd>{validator?.name ?? "No active vote"}</dd></div></dl><div className="demo-wallet-holdings">{data.assets.filter(asset => balanceFor(selected, asset.id) > 0).map(asset => <div key={asset.id}><AssetMark asset={asset} small /><span>{asset.name}<small>{asset.symbol}</small></span><strong>{display(balanceFor(selected, asset.id), hideBalances)}</strong></div>)}</div></section>
  </div>;
}

export function DemoAssets(props: DemoPageProps) {
  const { data, hideBalances } = props;
  const [assetId, setAssetId] = useState("root");
  const asset = assetFor(data, assetId);
  const total = data.wallets.reduce((sum, wallet) => sum + balanceFor(wallet, asset.id), 0);
  const holdings = data.wallets.filter(wallet => balanceFor(wallet, asset.id) > 0);
  return <div className="demo-page">
    <div className="demo-asset-tabs" role="group" aria-label="Choose an asset">{data.assets.map(item => <button key={item.id} onClick={() => setAssetId(item.id)} className={item.id === assetId ? "selected" : ""} aria-pressed={item.id === assetId}><AssetMark asset={item} /><span><strong>{item.name}</strong><small>{item.symbol}</small></span>{item.id === assetId && <Check size={15} />}</button>)}</div>
    <section className="demo-asset-detail"><div className={`demo-asset-feature ${asset.color}`}><AssetMark asset={asset} /><span className="eyebrow">TOTAL ACROSS YOUR WALLETS</span><h2>{display(total, hideBalances)} <small>{asset.symbol}</small></h2><p>{asset.description}</p><div className="demo-allocation-bar" aria-label={`Held in ${holdings.length} wallets`}>{holdings.map((wallet, index) => <span key={wallet.id} className={`part-${index}`} style={{ flex: balanceFor(wallet, asset.id) / (total || 1) }} />)}</div></div><div className="demo-asset-wallets"><div className="demo-section-heading"><h2>Held in {holdings.length} wallets</h2></div>{holdings.map((wallet, index) => <button className="demo-holding-row" key={wallet.id} onClick={() => props.onSelectWallet(wallet.id)} aria-pressed={wallet.id === props.selectedWalletId}><span className={`demo-allocation-dot part-${index}`} /><span><strong>{wallet.name}</strong><small>{hideBalances ? hidden : `${formatDemoAmount(balanceFor(wallet, asset.id) / total * 100, 1)}%`} of your {asset.symbol}</small></span><strong>{display(balanceFor(wallet, asset.id), hideBalances)} <small>{asset.symbol}</small></strong>{wallet.id === props.selectedWalletId ? <Check size={15} /> : <Wallet2 size={15} />}</button>)}<dl className="demo-facts"><div><dt>Asset reference</dt><dd><code>{asset.reference}</code></dd></div><div><dt>Precision</dt><dd>{asset.decimals} decimal places</dd></div></dl></div></section>
  </div>;
}

export function DemoActivity(props: DemoPageProps) {
  const { data, hideBalances } = props;
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("all");
  const [status, setStatus] = useState("all");
  const [walletId, setWalletId] = useState("all");
  const [detailId, setDetailId] = useState<string | null>(null);
  const detail = data.transactions.find(transaction => transaction.id === detailId);
  const query = search.trim().toLowerCase();
  const filtered = data.transactions.filter(transaction => (walletId === "all" || transaction.walletId === walletId)
    && (status === "all" || transaction.status === status)
    && (kind === "all" || (kind === "voting" ? transaction.kind === "vote" || transaction.kind === "unvote" : transaction.kind === kind))
    && (!query || [transaction.id, transaction.from, transaction.to, transaction.memo, transactionTitle(transaction, data), assetFor(data, transaction.assetId).symbol].join(" ").toLowerCase().includes(query)));
  return <div className="demo-page">
    <div className="demo-activity-tools"><label className="demo-search"><Search size={16} /><input aria-label="Search transactions" placeholder="Search transactions" value={search} onChange={event => setSearch(event.target.value)} /></label><select aria-label="Filter by wallet" value={walletId} onChange={event => setWalletId(event.target.value)}><option value="all">All wallets</option>{data.wallets.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}</select><select aria-label="Filter by transaction status" value={status} onChange={event => setStatus(event.target.value)}><option value="all">All statuses</option><option value="confirmed">Confirmed</option><option value="pending">Pending</option><option value="failed">Failed</option></select></div>
    <div className="demo-activity-tabs" role="group" aria-label="Transaction type">{[["all", "All activity"], ["transfer", "Transfers"], ["voting", "Voting"], ["migration", "Migrations"]].map(([value, label]) => <button key={value} className={kind === value ? "selected" : ""} aria-pressed={kind === value} onClick={() => setKind(value)}>{label}</button>)}<span>{filtered.length} transactions</span></div>
    <div className={`demo-activity-layout ${detail ? "has-detail" : ""}`}><div className="demo-transactions">{filtered.map(transaction => <TransactionRow key={transaction.id} transaction={transaction} data={data} hideBalances={hideBalances} onOpen={() => setDetailId(transaction.id)} />)}{!filtered.length && <div className="demo-empty"><Search size={23} /><h3>No matching transactions</h3><p>Try another name, reference, or filter.</p><button className="text-link" onClick={() => { setSearch(""); setKind("all"); setStatus("all"); setWalletId("all"); }}>Clear filters</button></div>}</div>{detail && <TransactionDetail transaction={detail} data={data} hideBalances={hideBalances} onClose={() => setDetailId(null)} />}</div>
  </div>;
}

type DemoGovernanceProps = DemoPageProps & { votes: Record<string, string | null>; onVote: (walletId: string, validatorId: string | null) => void };

export function DemoGovernance(props: DemoGovernanceProps) {
  const { data, hideBalances, votes, onVote } = props;
  const wallet = walletFor(props);
  const currentId = Object.hasOwn(votes, wallet.id) ? votes[wallet.id] : wallet.voteValidatorId;
  const current = data.validators.find(validator => validator.id === currentId);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<{ validatorId: string | null; walletId: string } | null>(null);
  const [step, setStep] = useState(0);
  const [result, setResult] = useState<"success" | "failed">("success");
  const [failureMessage, setFailureMessage] = useState("");
  const chosen = data.validators.find(validator => validator.id === draft?.validatorId);
  const draftWallet = data.wallets.find(item => item.id === draft?.walletId) ?? wallet;
  const previousId = Object.hasOwn(votes, draftWallet.id) ? votes[draftWallet.id] : draftWallet.voteValidatorId;
  const previous = data.validators.find(validator => validator.id === previousId);
  function begin(validatorId: string | null) { setDraft({ validatorId, walletId: wallet.id }); setResult("success"); setFailureMessage(""); setStep(0); }
  function finish() {
    if (!draft) return;
    if (draftWallet.balance < 1) { setFailureMessage("This wallet needs 1 ROOT for the sample vote fee. No demo balance or vote was changed."); setResult("failed"); setStep(2); return; }
    try {
      onVote(draft.walletId, draft.validatorId);
      props.onSelectWallet(draft.walletId);
      setResult("success");
    } catch (error) {
      setFailureMessage(error instanceof Error ? error.message : "The demo vote could not be updated. Review the wallet and try again.");
      setResult("failed");
    }
    setStep(2);
  }
  if (draft) return <Flow title={draft.validatorId ? "Vote for a validator" : "Remove your vote"} steps={[
    { id: "validator", title: draft.validatorId ? "Choose your validator" : "Your current vote", summary: <><strong>{chosen?.name ?? previous?.name ?? "Remove vote"}</strong><span>{draftWallet.name}</span></> },
    { id: "review", title: "Review vote", summary: <><strong>{draft.validatorId ? "Validator vote" : "Remove vote"}</strong><span>1 ROOT demo fee</span></> },
    { id: "result", title: "Result", summary: step === 2 ? result === "success" ? "Demo vote updated" : "Demo vote failed" : "Vote status" }
  ]} current={step} onStep={step === 2 ? undefined : setStep} onExit={() => setDraft(null)} exitLabel={step === 2 ? "Close" : "Cancel"} outcome={step === 2 ? result === "success" ? "neutral" : "error" : undefined}>
    {step === 0 && <div className="demo-vote-flow"><p className="flow-intro">{draft.validatorId ? "Support the validator you want to participate in the network." : "Your wallet will no longer vote for a validator."}</p><label className="field"><span>Voting wallet</span><select value={draft.walletId} onChange={event => setDraft({ ...draft, walletId: event.target.value })}>{data.wallets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>{draft.validatorId ? <label className="field"><span>Validator</span><select value={draft.validatorId} onChange={event => setDraft({ ...draft, validatorId: event.target.value })}>{data.validators.map(validator => <option key={validator.id} value={validator.id}>{validator.name} · {validator.status === "active" ? "Active" : "Standby"}</option>)}</select></label> : <div className="demo-vote-selected">{previous ? <><ValidatorMark validator={previous} /><div><strong>{previous.name}</strong><span>Your current validator</span></div></> : <p>This wallet does not have a vote to remove.</p>}</div>}{chosen && <div className="demo-vote-selected"><ValidatorMark validator={chosen} /><div><strong>{chosen.name}</strong><span>{chosen.tagline}</span></div><ShieldCheck size={20} /></div>}<dl className="demo-facts"><div><dt>Wallet balance</dt><dd>{display(draftWallet.balance, hideBalances)} ROOT</dd></div><div><dt>Current validator</dt><dd>{previous?.name ?? "None"}</dd></div></dl><p className="flow-note">This is a demo vote using sample balances.</p><div className="flow-actions"><button className="button button-ghost" onClick={() => setDraft(null)}>Cancel</button><button className="button button-primary" disabled={draft.validatorId === previousId || (!draft.validatorId && !previousId)} onClick={() => setStep(1)}>Review vote <ArrowRight size={16} /></button></div></div>}
    {step === 1 && <div className="demo-vote-flow"><div className="demo-vote-review"><span className="flow-symbol"><Vote size={25} /></span><span className="eyebrow">{draft.validatorId ? "YOUR NEW VALIDATOR" : "REMOVE VOTE"}</span><h3>{chosen?.name ?? previous?.name}</h3><p>{draftWallet.name} · Demo Testnet</p></div><dl className="demo-facts"><div><dt>Action</dt><dd>{draft.validatorId ? previous ? "Change validator" : "Vote for validator" : "Remove vote"}</dd></div>{previous && draft.validatorId && <div><dt>Replaces</dt><dd>{previous.name}</dd></div>}<div><dt>Demo fee</dt><dd>{display(1, hideBalances)} ROOT</dd></div><div><dt>Balance after fee</dt><dd>{draftWallet.balance >= 1 ? `${display(draftWallet.balance - 1, hideBalances)} ROOT` : "Insufficient demo balance"}</dd></div></dl><p className="flow-note">Only this demo session changes. No vote is broadcast.</p><div className="flow-actions"><button className="button button-ghost" onClick={() => setStep(0)}><ArrowLeft size={15} /> Edit choice</button><button className="button button-primary" onClick={finish}>Confirm demo {draft.validatorId ? "vote" : "unvote"} <ArrowRight size={16} /></button></div></div>}
    {step === 2 && <div className="flow-result" role="status"><span className={`flow-result-icon ${result === "success" ? "neutral" : "error"}`}>{result === "success" ? <Check size={32} /> : <CircleX size={32} />}</span><span className="eyebrow">DEMO RESULT</span><h3>{result === "failed" ? "The demo vote wasn’t updated." : draft.validatorId ? "Your vote is in place." : "Your vote was removed."}</h3><p>{result === "failed" ? failureMessage : `${draftWallet.name}${draft.validatorId ? ` now supports ${chosen?.name}.` : " is no longer voting."} This is a simulation; no vote was broadcast.`}</p>{result === "success" && chosen && <div className="flow-result-detail"><strong>{chosen.name}</strong><span>Demo Testnet</span></div>}<div className="flow-actions">{result === "failed" && <button className="button button-secondary" onClick={() => setStep(0)}>Edit vote</button>}<button className="button button-primary" onClick={() => setDraft(null)}>Back to validators <ArrowRight size={16} /></button></div></div>}
  </Flow>;
  const validators = data.validators.filter(validator => `${validator.name} ${validator.tagline}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="demo-page demo-governance"><div className="demo-governance-top"><WalletSelect {...props} /><span className="demo-caption">Sample validator directory</span></div><section className="demo-current-vote"><div className="demo-current-vote-copy"><span className="eyebrow">YOUR VOTE</span><h2>{current?.name ?? "Choose your validator"}</h2><p>{current ? `${wallet.name} is supporting ${current.name}.` : "Take part in the network with a validator vote."}</p><div className="demo-actions"><button className="button button-primary" onClick={() => begin(data.validators.find(validator => validator.id !== currentId)?.id ?? null)}>{current ? "Change vote" : "Choose validator"} <ArrowRight size={15} /></button>{current && <button className="text-link" onClick={() => begin(null)}>Remove vote</button>}</div></div><div className="demo-vote-emblem" aria-hidden="true"><svg viewBox="0 0 220 170" fill="none"><g stroke="currentColor" opacity=".35"><path d="M110 72v30l-25 16v26M110 91l35 18v33M110 84 65 106l-31 8M110 84l48 13 31 20M85 118l-25 14M145 123l25 13" /><circle cx="85" cy="145" r="4" /><circle cx="145" cy="145" r="4" /><circle cx="32" cy="115" r="4" /><circle cx="190" cy="119" r="4" /><circle cx="58" cy="133" r="3" /><circle cx="172" cy="137" r="3" /></g><path d="m74 79 36-60 37 60H74Z" fill="currentColor" opacity=".14" stroke="currentColor" /><path d="m110 19-9 60h46l-37-60Z" fill="currentColor" opacity=".18" /><path d="m93 78 8-24 12 24" stroke="currentColor" opacity=".5" /></svg></div></section><div className="demo-section-heading"><h2>Validators <span className="count-badge">{data.validators.length}</span></h2><label className="demo-search"><Search size={16} /><input aria-label="Search validators" value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a validator" /></label></div><div className="demo-validator-list">{validators.map(validator => <button key={validator.id} className={`demo-validator-row ${currentId === validator.id ? "selected" : ""}`} onClick={() => begin(validator.id)}><span className="demo-validator-rank">{String(validator.rank).padStart(2, "0")}</span><ValidatorMark validator={validator} /><span className="demo-validator-name"><strong>{validator.name}{currentId === validator.id && <span>Your vote</span>}</strong><small>{validator.tagline}</small></span><span className="demo-validator-uptime"><strong>{formatDemoAmount(validator.uptime)}%</strong><small>Uptime</small></span><span className={`demo-validator-status ${validator.status}`}>{validator.status === "active" ? "Active" : "Standby"}</span><ChevronRight size={16} /></button>)}{!validators.length && <div className="demo-empty"><Search size={23} /><h3>No matching validators</h3><p>Try another name.</p><button className="text-link" onClick={() => setSearch("")}>Clear search</button></div>}</div></div>;
}

export function DemoReceive(props: DemoPageProps) {
  const wallet = walletFor(props);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  useEffect(() => { setCopied(false); setCopyError(false); }, [wallet.id]);
  async function copy() {
    try { await navigator.clipboard.writeText(wallet.address); setCopied(true); setCopyError(false); }
    catch { setCopyError(true); }
  }
  return <div className="demo-page"><section className="demo-receive"><div className="demo-receive-art" aria-hidden="true"><IceLandscape /></div><div className="demo-receive-copy"><span className="eyebrow">DEMO TESTNET</span><h2>A place for your next transfer.</h2><p>Choose a sample wallet to view its reference.</p><WalletSelect {...props} /><label className="field"><span>Demo reference</span><input aria-label="Demo receive reference" readOnly className="mono-input" value={wallet.address} /></label><button className="button button-primary" onClick={copy}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? "Reference copied" : "Copy demo reference"}</button><p className="demo-footnote" role="status">{copyError ? "Could not access the clipboard. Select the reference above to copy it." : "Sample reference only. Do not send funds here."}</p></div></section></div>;
}
