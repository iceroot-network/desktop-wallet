import { useState, type ReactNode } from "react";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { useNameForm, type NameAction } from "./shared/wallet-ops/forms";
import { nameProblem } from "./shared/wallet-ops/pqOperations";
import { useOperationRead } from "./useOperationRead";
import { WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";

const actions = {
  "name-register": copy.register,
  "name-claim": copy.claim,
  "name-authorization": copy.authorize,
} satisfies Record<NameAction, string>;

type NamesPageProps = Omit<OperationScreenProps, "onExit"> & { canSign: boolean; height?: bigint; signingPrompt?: ReactNode };

export function NamesPage(props: NamesPageProps) {
  const { value, error, retry } = useOperationRead(props.operations.identity, copy.namesError, props.height);
  const [action, setAction] = useState<NameAction | null>(null);
  const open = action && { kind: action, held: value?.name ?? "" };
  if (open) return <NameFlow {...props} {...open} onExit={() => { setAction(null); retry(); }} />;

  return <section className="panel">
    <div className="panel-head"><h2>{copy.heldNames}</h2><span>{props.walletName}</span></div>
    <div className="panel-body operation-panel">
      {error ? <><p role="alert">{error}</p><button className="button button-secondary" onClick={retry}>Try again</button></>
        : !value ? <p role="status">{copy.reading}</p>
        : <>
          {value.name ? <p><strong>{value.name}</strong></p> : <p>{copy.noneHeld}</p>}
          {!props.canSign && props.signingPrompt}
          {props.canSign && <>
            <div className="flow-actions">
              {!value.name && <button className="button button-primary" onClick={() => setAction("name-register")}>{copy.register}</button>}
              {value.nonce === 0n && <button className="button button-secondary" onClick={() => setAction("name-claim")}>{copy.claim}</button>}
              {value.name && !value.validator && <button className="button button-primary" onClick={() => setAction("name-authorization")}>{copy.authorize}</button>}
            </div>
            {value.validator && value.name && <p>{copy.validatorName}</p>}
            {!value.name && value.nonce !== 0n && <p>{copy.cannotClaim}</p>}
          </>}
        </>}
    </div>
  </section>;
}

function NameFlow(props: OperationScreenProps & { kind: NameAction; held: string; height?: bigint }) {
  const { kind, held, height } = props;
  const name = useNameForm(kind, held);
  const existingExpiry = name.form.kind === "name-authorization" ? name.form.expiry : 0;
  const expiryProblem = name.expiry !== "" && (!Number.isInteger(existingExpiry) || existingExpiry <= Number(height ?? 0n) + 1 || existingExpiry > 0xffff_ffff);
  const badName = kind === "name-register" && nameProblem(name.name.trim()) !== null;

  return <WalletOperationFlow {...props} title={actions[kind]} form={name.form} ready={name.ready && !badName && !expiryProblem}>
    {kind === "name-register" && <>
      <p className="flow-note">{copy.nameHelp}</p>
      <label className="field"><span>{copy.name}</span><input value={name.name} onChange={event => name.setName(event.target.value)} maxLength={20} autoComplete="off" spellCheck={false} /></label>
    </>}
    {kind === "name-claim" && <>
      <p className="flow-note">{copy.claimHelp}</p>
      <label className="field"><span>{copy.pastedPermission}</span><textarea value={name.authorization} onChange={event => name.setAuthorization(event.target.value)} rows={6} spellCheck={false} /></label>
    </>}
    {kind === "name-authorization" && <>
      <p className="flow-note">{copy.authorizeHelp}</p>
      <dl className="flow-facts"><div><dt>{copy.name}</dt><dd>{held}</dd></div>{height !== undefined && <div><dt>Current block</dt><dd>{height.toLocaleString("en")}</dd></div>}</dl>
      <label className="field"><span>{copy.newHolderAddress}</span><input value={name.claimant} onChange={event => name.setClaimant(event.target.value)} autoComplete="off" spellCheck={false} /></label>
      <label className="field"><span>{copy.expiry}</span><input value={name.expiry} onChange={event => name.setExpiry(event.target.value)} inputMode="numeric" aria-invalid={expiryProblem || undefined} /></label>
      {expiryProblem && <p className="flow-error" role="alert">Enter a whole block number after the next block, up to 4,294,967,295.</p>}
    </>}
  </WalletOperationFlow>;
}
