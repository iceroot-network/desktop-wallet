import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { useBurnForm } from "./shared/wallet-ops/forms";
import { memoTooLong } from "./shared/wallet-ops/transferSession";
import { OperationMemo, WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";

export function BurnPage(props: OperationScreenProps) {
  const { form, ready, setAmount, setMemo } = useBurnForm();
  return <WalletOperationFlow {...props} title={copy.burnRoot} form={form} ready={ready && !memoTooLong(form.memo)}>
    <p className="flow-note">{copy.burnHelp}</p>
    <label className="field"><span>{copy.amountIn("ROOT")}</span><input value={form.amount} onChange={event => setAmount(event.target.value)} inputMode="decimal" autoComplete="off" /></label>
    <OperationMemo memo={form.memo} onChange={setMemo} />
  </WalletOperationFlow>;
}
