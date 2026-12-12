import { Flame } from "lucide-react";
import "./transfer-pages.css";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { useBurnForm } from "./shared/wallet-ops/forms";
import { assetUnits, exactAmount } from "./shared/wallet-ops/pqOperations";
import { memoTooLong } from "./shared/wallet-ops/transferSession";
import { OperationMemo, WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";

/** ROOT has 18 decimals on every IceRoot network (the wallet refuses a node that says otherwise). */
const ROOT_DECIMALS = 18;

/**
 * Why `amount` cannot be burned yet, or null: not an amount, not above zero, or under the network's smallest burn
 * (`minimum`, in base units, null when the network does not state one). An empty field has no problem to show yet.
 */
export function burnProblem(amount: string, minimum: bigint | null, ticker: string = "ROOT"): string | null {
  const typed = amount.trim();
  if (typed === "") return null;
  let units: bigint;
  try { units = BigInt(assetUnits(typed, ROOT_DECIMALS)); }
  catch (reason) { return reason instanceof Error ? reason.message : `Enter an amount in ${ticker}.`; }
  if (units === 0n) return "The amount to burn must be more than zero.";
  if (minimum !== null && units < minimum) return `The network's smallest burn is ${exactAmount(minimum, ROOT_DECIMALS)} ${ticker}. Enter that or more.`;
  return null;
}

export function BurnPage(props: OperationScreenProps) {
  const { form, ready, setAmount, setMemo } = useBurnForm();
  const minimum = props.operations.burnMinimum();
  const { ticker } = props.operations;
  const problem = burnProblem(form.amount, minimum, ticker);
  return <WalletOperationFlow {...props} title={copy.burnRoot(ticker)} form={form} ready={ready && problem === null && !memoTooLong(form.memo)}>
    <div className="burn-details">
      <div className="burn-warning">
        <span aria-hidden="true"><Flame size={22} /></span>
        <div>
          <h3>You can’t undo a burn</h3>
          <p>{copy.burnHelp(ticker)}</p>
        </div>
      </div>
      <div className="field">
        <label htmlFor="burn-amount">{copy.amountIn(ticker)}</label>
        <div className="amount-input">
          <input id="burn-amount" value={form.amount} onChange={event => setAmount(event.target.value)} inputMode="decimal" autoComplete="off" placeholder="0.00" aria-invalid={problem !== null || undefined} aria-describedby="burn-minimum" />
          <span aria-hidden="true">{ticker}</span>
        </div>
        <p id="burn-minimum" className={problem ? "flow-error" : "flow-note"} role={problem ? "alert" : undefined}>{problem ?? (minimum === null ? "" : `The network's smallest burn is ${exactAmount(minimum, ROOT_DECIMALS)} ${ticker}.`)}</p>
      </div>
      <OperationMemo memo={form.memo} onChange={setMemo} />
    </div>
  </WalletOperationFlow>;
}
