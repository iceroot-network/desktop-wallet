import { useId, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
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
  const listId = useId();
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
    <section className="panel">
      <div className="panel-head"><h2>Native assets</h2><span>{props.walletName}</span></div>
      {account && props.canSign && <div className="panel-body operation-panel"><div className="flow-actions">
        <button className="button button-secondary" onClick={() => setView({ kind: "create" })}>Create an asset</button>
        <button className="button button-secondary" onClick={() => setView({ kind: "mine" })}>Assets I manage</button>
      </div></div>}
      <div className="panel-body operation-panel">
        {error ? <><p role="alert">{error}</p><button className="button button-secondary" onClick={retry}>Try again</button></>
          : !value ? <p role="status">{copy.reading}</p>
          : !value.length ? <p>{copy.noAssets}</p>
          : <ul className="operation-assets">{value.map(item =>
            <li key={item.id}>
              <div><strong>{item.symbol}</strong><code id={`${listId}-${item.id}`}>{item.id}</code></div>
              <span>{props.privateMode ? "••••" : exactAmount(item.balance, item.decimals)}</span>
              {props.canSign && item.balance > 0n && <span className="operation-row-actions">
                <button className="button button-secondary" aria-describedby={`${listId}-${item.id}`} onClick={() => setView({ kind: "send", asset: item })}>{copy.sendAsset(item.symbol)}</button>
                {account && <button className="button button-secondary" aria-label={`Burn ${item.symbol}`} aria-describedby={`${listId}-${item.id}`} onClick={() => setView({ kind: "burn", asset: item })}>Burn</button>}
                {account && <button className="button button-secondary" aria-label={`Take ${item.symbol} out of this network`} aria-describedby={`${listId}-${item.id}`} onClick={() => setView({ kind: "exit", asset: item })}>Take out</button>}
              </span>}
            </li>
          )}</ul>}
      </div>
    </section>
  </div>;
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
