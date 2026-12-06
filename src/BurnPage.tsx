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
export function burnProblem(amount: string, minimum: bigint | null): string | null {
  const typed = amount.trim();
  if (typed === "") return null;
  let units: bigint;
  try { units = BigInt(assetUnits(typed, ROOT_DECIMALS)); }
  catch (reason) { return reason instanceof Error ? reason.message : "Enter an amount in ROOT."; }
  if (units === 0n) return "The amount to burn must be more than zero.";
  if (minimum !== null && units < minimum) return `The network's smallest burn is ${exactAmount(minimum, ROOT_DECIMALS)} ROOT. Enter that or more.`;
  return null;
}

export function BurnPage(props: OperationScreenProps) {
  const { form, ready, setAmount, setMemo } = useBurnForm();
  const minimum = props.operations.burnMinimum();
  const problem = burnProblem(form.amount, minimum);
  return <WalletOperationFlow {...props} title={copy.burnRoot} form={form} ready={ready && problem === null && !memoTooLong(form.memo)}>
    <p className="flow-note">{copy.burnHelp}</p>
    <label className="field"><span>{copy.amountIn("ROOT")}</span><input value={form.amount} onChange={event => setAmount(event.target.value)} inputMode="decimal" autoComplete="off" aria-invalid={problem !== null || undefined} aria-describedby="burn-minimum" /></label>
    <p id="burn-minimum" className={problem ? "flow-error" : "flow-note"} role={problem ? "alert" : undefined}>{problem ?? (minimum === null ? "" : `The network's smallest burn is ${exactAmount(minimum, ROOT_DECIMALS)} ROOT.`)}</p>
    <OperationMemo memo={form.memo} onChange={setMemo} />
  </WalletOperationFlow>;
}
