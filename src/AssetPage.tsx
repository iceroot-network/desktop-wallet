import { useId, useState, type ReactNode } from "react";
import { Coins, Plus, X } from "lucide-react";
import { PageControls, SortControl, TableSearch } from "./WalletPages";
import { safeText } from "./walletData";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { useAssetTransferForm } from "./shared/wallet-ops/forms";
import type { AssetBalance } from "./shared/wallet-ops/heartwood";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import { TRANSFER_LIMITS } from "./shared/wallet-ops/pqSend";
import { memoTooLong } from "./shared/wallet-ops/transferSession";
import { useOperationRead } from "./useOperationRead";
import { OperationMemo, WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";
import { BurnAsset, CreateAsset, ExitAsset, ManageAsset, MyAssets } from "./AssetTools";
import type { HeldAsset } from "./requestKit";
import type { AccountOperations } from "./walletOperations";

type AssetPageProps = Omit<OperationScreenProps, "onExit"> & {
  children: ReactNode;
  canSign: boolean;
  privateMode: boolean;
  height?: bigint;
  /** The wallet's full operations: with them the page also burns, takes out, makes and manages assets. */
  account?: AccountOperations;
};

type View =
  | { kind: "list" }
  | { kind: "send"; asset: AssetBalance }
  | { kind: "burn"; asset: AssetBalance }
  | { kind: "exit"; asset: AssetBalance }
  | { kind: "create" }
  | { kind: "mine" }
  | { kind: "manage"; id: string };

export function AssetPage({ account, ...props }: AssetPageProps) {
  const { value, error, retry } = useOperationRead(props.operations.assetBalances, copy.assetsError, props.height);
  const [view, setView] = useState<View>({ kind: "list" });
  const back = () => { setView({ kind: "list" }); retry(); };
  const held = (asset: AssetBalance): HeldAsset => ({ id: asset.id, symbol: asset.symbol, decimals: asset.decimals, balance: value?.find(item => item.id === asset.id)?.balance ?? 0n });
  if (view.kind === "send") return <AssetTransfer {...props} asset={view.asset} balance={value?.find(item => item.id === view.asset.id)?.balance ?? 0n} onExit={back} />;
  if (account) {
    const data = { ...props, operations: account, onExit: back };
    if (view.kind === "burn") return <BurnAsset {...data} asset={held(view.asset)} />;
    if (view.kind === "exit") return <ExitAsset {...data} asset={held(view.asset)} />;
    if (view.kind === "create") return <CreateAsset {...data} />;
    if (view.kind === "mine") return <MyAssets {...data} onOpen={id => setView({ kind: "manage", id })} />;
    if (view.kind === "manage") return <ManageAsset {...data} id={view.id} onExit={() => setView({ kind: "mine" })} />;
  }

  return <div className="operation-asset-panels">
    {props.children}
    <section className="panel wt-assets">
      <div className="panel-head">
        <h2>Native assets</h2>
        {account && props.canSign && <div className="wt-asset-tools">
          <button className="button button-secondary" onClick={() => setView({ kind: "mine" })}>Assets I manage</button>
          <button className="button button-primary" onClick={() => setView({ kind: "create" })}><Plus size={15} />Create an asset</button>
        </div>}
      </div>
      {error ? <div className="wt-message"><p role="alert">{error}</p><button className="button button-secondary" onClick={retry}>Try again</button></div>
        : !value ? <p className="wt-message" role="status">{copy.reading}</p>
        : !value.length ? <div className="wt-welcome">
          <span className="wt-icon"><Coins aria-hidden="true" /></span>
          <div><strong>{copy.noAssets}</strong><p>Assets sent to this wallet will appear here alongside their balances.</p></div>
        </div>
        : <AssetBalances items={value} privateMode={props.privateMode} canSign={props.canSign}
            actions={(item, id) => <div className="wt-asset-actions">
              <button className="button button-secondary" aria-describedby={id} onClick={() => setView({ kind: "send", asset: item })}>{copy.sendAsset(item.symbol)}</button>
              {account && <button className="button button-secondary" aria-label={`Burn ${item.symbol}`} aria-describedby={id} onClick={() => setView({ kind: "burn", asset: item })}>Burn</button>}
              {account && <button className="button button-secondary" aria-label={`Take ${item.symbol} out of this network`} aria-describedby={id} onClick={() => setView({ kind: "exit", asset: item })}>Take out</button>}
            </div>} />}
    </section>
  </div>;
}

const assetPageSize = 8;
type AssetSort = "symbol" | "balance";

function AssetBalances({ items, privateMode, canSign, actions }: {
  items: readonly AssetBalance[]; privateMode: boolean; canSign: boolean;
  actions: (item: AssetBalance, id: string) => ReactNode;
}) {
  const listId = useId();
  const [search, setSearch] = useState("");
  const [requested, setRequested] = useState(1);
  const [sort, setSort] = useState<{ key: AssetSort; desc: boolean } | null>(null);
  const current = privateMode && sort?.key === "balance" ? null : sort;
  const query = search.trim().toLowerCase();
  const filtered = items.filter(item => item.symbol.toLowerCase().includes(query) || item.id.toLowerCase().includes(query));
  if (current) filtered.sort((a, b) => {
    if (current.key === "symbol") return a.symbol.localeCompare(b.symbol) * (current.desc ? -1 : 1);
    // Compare displayed quantities without converting base units to floating point.
    const first = a.balance * 10n ** BigInt(b.decimals);
    const second = b.balance * 10n ** BigInt(a.decimals);
    return (first < second ? -1 : first > second ? 1 : 0) * (current.desc ? -1 : 1);
  });
  const page = Math.min(requested, Math.max(1, Math.ceil(filtered.length / assetPageSize)));
  const start = (page - 1) * assetPageSize;
  const visible = filtered.slice(start, start + assetPageSize);
  const heading = (key: AssetSort, label: string) => <th scope="col" aria-sort={current?.key === key ? current.desc ? "descending" : "ascending" : undefined}>
    {privateMode && key === "balance" ? label : <SortControl label={label}
      order={current?.key === key ? current.desc ? "desc" : "asc" : null}
      onClick={() => { setRequested(1); setSort({ key, desc: current?.key === key ? !current.desc : key === "balance" }); }} />}
  </th>;
  return <>
    <div className="wt-toolbar">
      <span>Holdings <span className="wt-badge">{items.length}</span></span>
      <TableSearch label="Search symbol or asset ID" value={search} onChange={text => { setSearch(text); setRequested(1); }} />
    </div>
    {visible.length ? <table aria-label="Asset holdings">
      <thead><tr>{heading("symbol", "Asset")}{heading("balance", "Balance")}{canSign && <th scope="col">Actions</th>}</tr></thead>
      <tbody>{visible.map(item => {
        const id = `${listId}-${item.id}`;
        return <tr key={item.id}>
          <th scope="row"><div className="wt-asset-name">
            <span className="wt-icon"><Coins /></span>
            <div><strong>{safeText(item.symbol)}</strong><code id={id}>{safeText(item.id)}</code></div>
          </div></th>
          <td>{privateMode ? "••••" : exactAmount(item.balance, item.decimals)}</td>
          {canSign && <td>{item.balance > 0n && actions(item, id)}</td>}
        </tr>;
      })}</tbody>
    </table> : <p className="wt-message">No assets match this search.</p>}
    {filtered.length > assetPageSize && <footer className="wt-footer">
      <span>{start + 1}–{start + visible.length} of {filtered.length}</span>
      <PageControls page={page} hasNext={start + visible.length < filtered.length} onPage={setRequested} />
    </footer>}
  </>;
}

function AssetTransfer(props: OperationScreenProps & { asset: AssetBalance; balance: bigint; privateMode: boolean }) {
  const { asset, balance, privateMode } = props;
  const { recipients, form } = useAssetTransferForm(asset);
  return <WalletOperationFlow {...props} title={copy.sendAsset(asset.symbol)} form={form} ready={recipients.ready && !memoTooLong(form.memo)}>
    {!privateMode && <p className="flow-note">{copy.assetBalance(exactAmount(balance, asset.decimals), asset.symbol)}</p>}
    <p className="flow-note">Fee is paid in {props.operations.ticker}.</p>
    <dl className="flow-facts"><div><dt>Asset id</dt><dd><code>{asset.id}</code></dd></div></dl>
    {recipients.rows.map((row, index) => {
      const suffix = recipients.rows.length > 1 ? ` ${index + 1}` : "";
      return <fieldset className="operation-recipient" key={index}>
        <legend>{copy.recipient(suffix)}</legend>
        <label className="field"><span>{copy.recipientAddress(suffix)}</span><input value={row.recipient} onChange={event => recipients.change(index, { recipient: event.target.value })} autoComplete="off" spellCheck={false} /></label>
        <label className="field"><span>{copy.recipientAmountLabel(asset.symbol, suffix)}</span><input value={row.amount} onChange={event => recipients.change(index, { amount: event.target.value })} inputMode="decimal" autoComplete="off" /></label>
        {suffix && <button type="button" className="button button-secondary" onClick={() => recipients.remove(index)}><X size={16} /> {copy.removeRecipient(suffix)}</button>}
      </fieldset>;
    })}
    {recipients.rows.length < TRANSFER_LIMITS.maxRecipients && <button type="button" className="button button-secondary" onClick={recipients.add}><Plus size={16} /> {copy.addRecipient}</button>}
    <OperationMemo memo={form.memo} onChange={recipients.setMemo} />
  </WalletOperationFlow>;
}
