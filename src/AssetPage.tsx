import { useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { useAssetTransferForm } from "./shared/wallet-ops/forms";
import type { AssetBalance } from "./shared/wallet-ops/heartwood";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import { TRANSFER_LIMITS } from "./shared/wallet-ops/pqSend";
import { memoTooLong } from "./shared/wallet-ops/transferSession";
import { useOperationRead } from "./useOperationRead";
import { OperationMemo, WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";

type AssetPageProps = Omit<OperationScreenProps, "onExit"> & {
  children: ReactNode;
  canSign: boolean;
  privateMode: boolean;
  height?: bigint;
};

export function AssetPage(props: AssetPageProps) {
  const { value, error, retry } = useOperationRead(props.operations.assetBalances, copy.assetsError, props.height);
  const [asset, setAsset] = useState<AssetBalance | null>(null);
  if (asset) return <AssetTransfer {...props} asset={asset} balance={value?.find(item => item.id === asset.id)?.balance ?? 0n}
    onExit={() => { setAsset(null); retry(); }} />;

  return <div className="operation-asset-panels">
    {props.children}
    <section className="panel">
      <div className="panel-head"><h2>Native assets</h2><span>{props.walletName}</span></div>
      <div className="panel-body operation-panel">
        {error ? <><p role="alert">{error}</p><button className="button button-secondary" onClick={retry}>Try again</button></>
          : !value ? <p role="status">{copy.reading}</p>
          : !value.length ? <p>{copy.noAssets}</p>
          : <ul className="operation-assets">{value.map(item =>
            <li key={item.id}>
              <div><strong>{item.symbol}</strong><code>{item.id}</code></div>
              <span>{props.privateMode ? "••••" : exactAmount(item.balance, item.decimals)}</span>
              {props.canSign && item.balance > 0n && <button className="button button-secondary" onClick={() => setAsset(item)}>{copy.sendAsset(item.symbol)}</button>}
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
    <p className="flow-note">Fee is paid in ROOT.</p>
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
