import { useState, type ReactNode } from "react";
import { ArrowRight, Coins, Globe2, Infinity as Forever, MailOpen, RefreshCw } from "lucide-react";
import { WalletIcon } from "./WalletIcon";
import "./names.css";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { nameExpiryProblem, useNameForm, type NameAction } from "./shared/wallet-ops/forms";
import { exactAmount, nameProblem } from "./shared/wallet-ops/pqOperations";
import type { AssetRelease } from "./chainReads";
import { useRelease, useWholePaste } from "./requestKit";
import type { AccountOperations } from "./walletOperations";
import { useOperationRead } from "./useOperationRead";
import { PERMISSION_EXPIRY, WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";

const actions = {
  "name-register": copy.register,
  "name-claim": copy.claim,
  "name-authorization": copy.authorize,
} satisfies Record<NameAction, string>;

const ROOT_DECIMALS = 18;

type FeeRead = { readonly release: AssetRelease | null; readonly error: string };

/** The sentence that states what registering or claiming a name costs, from the network's own fee schedule, or why none can be given. The draft supplies the complete fee at review. */
function nameCost(kind: "register" | "claim", ticker: string, { release, error }: FeeRead): string {
  const unknown = kind === "register" ? copy.nameFeeUnknown : "The claim fee could not be read. You will see the full fee before you sign.";
  if (!release) return error ? unknown : copy.reading;
  const surcharge = kind === "register" ? release.nameRegisterSurcharge : release.nameClaimSurcharge;
  if (surcharge === null) return unknown;
  if (surcharge === 0n) return copy.nameFeeNone;
  const amount = exactAmount(surcharge, ROOT_DECIMALS);
  return kind === "register" ? copy.nameFee(amount, ticker) : `Claiming a name costs ${amount} ${ticker} plus the network fee.`;
}

/** What the new holder of a transferred name pays when they claim it. */
function authorizationCost(ticker: string, { release, error }: FeeRead): string {
  const unknown = "You pay nothing to give permission. The new holder pays the fees when they claim the name.";
  if (!release) return error ? unknown : copy.reading;
  const surcharge = release.nameClaimSurcharge;
  if (surcharge === null) return unknown;
  if (surcharge === 0n) return "The new holder pays only the network fee when they claim.";
  return `The new holder pays ${exactAmount(surcharge, ROOT_DECIMALS)} ${ticker} plus the network fee when they claim.`;
}

const permanent = "One name per account. No expiry or renewal. You can’t rename or release it.";
const validatorRule = "A name that has ever belonged to a validator cannot be transferred.";

type NamesPageProps = Omit<OperationScreenProps, "onExit" | "operations"> & { operations: OperationScreenProps["operations"] & Pick<AccountOperations, "read">; canSign: boolean; walletIcon?: string; height?: bigint; signingPrompt?: ReactNode };

export function NamesPage(props: NamesPageProps) {
  const { value, error, retry } = useOperationRead(props.operations.identity, copy.namesError, props.height);
  const fees = useRelease(props.operations, props.height);
  const [action, setAction] = useState<NameAction | null>(null);
  const open = action && { kind: action, held: value?.name ?? "" };
  if (open) return <NameFlow {...props} {...open} fees={fees} onExit={() => { setAction(null); retry(); }} />;

  if (error || !value) return <section className="panel name-status">
    {error ? <><p role="alert">{error}</p><button className="button button-secondary" onClick={retry}><RefreshCw size={16} /> Try again</button></>
      : <p role="status">{copy.reading}</p>}
  </section>;

  const { name, validator, nonce } = value;
  const canClaim = !name && nonce === 0n;
  const { ticker } = props.operations;
  const title = name ? (props.canSign ? "Your name on the blockchain" : "This wallet’s public name")
    : props.canSign ? "Ready to name your wallet?" : "No public name yet";
  const registration = props.canSign
    ? "Give your wallet a name people will recognize on the blockchain. Your local wallet label stays the same."
    : "If the holder registers a name, it will appear here. Your local label will stay the same.";
  const transfer = validator ? validatorRule
    : "The holder can sign a permission to transfer this name. The new holder must claim it as their first transaction.";
  return <section className="panel name-panel">
    <div className="name-hero">
      <div className="name-story">
        <span className="name-kicker"><Globe2 size={16} aria-hidden="true" />Public on IceRoot</span>
        <h2>{title}</h2>
        <p>{name ? transfer : registration}</p>
        <div className="name-facts">
          {!name && <p><Coins size={16} aria-hidden="true" /><strong>{nameCost("register", ticker, fees)}</strong></p>}
          <p><Forever size={16} aria-hidden="true" />{permanent}</p>
        </div>
        {props.canSign && !name && <button className="button button-primary" onClick={() => setAction("name-register")}>{copy.register}<ArrowRight size={17} aria-hidden="true" /></button>}
        {props.canSign && name && !validator && <button className="button button-primary" onClick={() => setAction("name-authorization")}>{copy.authorize}<ArrowRight size={17} aria-hidden="true" /></button>}
      </div>
      <NameCard wallet={props} label={name ? "Registered name" : "Example name"} text={name || "everpine"} />
    </div>
    {!props.canSign && props.signingPrompt}
    {props.canSign && !name && <div className="name-claim">
      <span className="name-mail"><MailOpen size={20} aria-hidden="true" /></span>
      <div>
        <h3>Claiming a name from someone else?</h3>
        <p>{canClaim ? "Use the current holder’s signed permission as this wallet’s first transaction." : <>{copy.cannotClaim} You can still register a new one here.</>}</p>
        <p>{nameCost("claim", ticker, fees)}</p>
      </div>
      {canClaim && <button className="button button-secondary" onClick={() => setAction("name-claim")}>{copy.claim}</button>}
    </div>}
  </section>;
}

function NameCard({ wallet, label, text }: {
  wallet: { walletName: string; walletIcon?: string }; label: string; text: string;
}) {
  return <div className="name-card" role="group" aria-label={label}>
    <div className="name-card-top">
      <span className="name-card-icon"><WalletIcon name={wallet.walletName} value={wallet.walletIcon} /></span>
      <span>{label}</span>
    </div>
    <strong dir="ltr" className={text.length > 12 ? "long" : undefined}>{text}</strong>
  </div>;
}

function NameFlow({ fees, ...props }: OperationScreenProps & { kind: NameAction; held: string; height?: bigint; walletIcon?: string; fees: FeeRead }) {
  const { kind, held, height } = props;
  const { ticker } = props.operations;
  const name = useNameForm(kind, held);
  const field = useWholePaste(name.name, name.setName, 20);
  const expiry = useWholePaste(name.expiry, name.setExpiry, 20);
  const existingExpiry = name.form.kind === "name-authorization" ? name.form.expiry : 0;
  const expiryProblem = expiry.problem ?? (name.expiry === "" ? null
    : !/^\d+$/.test(name.expiry) ? "Enter the block number using digits only."
    : nameExpiryProblem(existingExpiry, height) ? PERMISSION_EXPIRY : null);
  const badName = kind === "name-register" && nameProblem(name.name.trim()) !== null;

  return <WalletOperationFlow {...props} title={actions[kind]} form={name.form} permissionHeight={height} ready={name.ready && !badName && !expiryProblem}>
    {kind !== "name-authorization" && <div className="name-terms">
      <strong>{nameCost(kind === "name-register" ? "register" : "claim", ticker, fees)}</strong>
      <span>{permanent}</span>
    </div>}
    {kind === "name-register" && <div className="name-editor">
      <div className="name-fields">
        <label className="field"><span>{copy.name}</span>
          <input value={field.value} onChange={event => field.onChange(event.target.value)} onPaste={field.onPaste} maxLength={field.maxLength} autoComplete="off"
            autoCapitalize="none" spellCheck={false} placeholder="e.g. everpine" aria-describedby={field.problem ? "name-paste name-guide" : "name-guide"}
            aria-invalid={!!field.problem || (!!name.name && badName)} />
        </label>
        {field.problem && <p id="name-paste" className="flow-error" role="alert">{field.problem}</p>}
        <div className="name-guide" id="name-guide">
          <span className={name.name && badName ? "flow-error" : undefined}>{copy.nameHelp}</span><span>{name.name.length}/20</span>
        </div>
        <p>Pick an unused name. Reserved names and forbidden words aren’t allowed. This preview doesn’t check availability.</p>
      </div>
      <NameCard wallet={props} label="Name preview" text={name.name.trim() || "Your name"} />
    </div>}
    {kind === "name-claim" && <>
      <p className="flow-note">{copy.claimHelp} {validatorRule}</p>
      <label className="field"><span>{copy.pastedPermission}</span><textarea value={name.authorization} onChange={event => name.setAuthorization(event.target.value)} rows={6} spellCheck={false} /></label>
    </>}
    {kind === "name-authorization" && <>
      <p className="flow-note">{copy.authorizeHelp}</p>
      <div className="name-terms">
        <strong>{authorizationCost(ticker, fees)}</strong>
        <span>They must claim as their first transaction. This permission is tied to your account’s current nonce.</span>
      </div>
      <dl className="flow-facts"><div><dt>{copy.name}</dt><dd>{held}</dd></div>{height !== undefined && <div><dt>Current block</dt><dd>{height.toLocaleString("en")}</dd></div>}</dl>
      <label className="field"><span>{copy.newHolderAddress}</span><input value={name.claimant} onChange={event => name.setClaimant(event.target.value)} autoComplete="off" spellCheck={false} /></label>
      <label className="field"><span>{copy.expiry}</span><input value={expiry.value} onChange={event => expiry.onChange(event.target.value)} onPaste={expiry.onPaste} maxLength={expiry.maxLength} inputMode="numeric" aria-invalid={expiryProblem ? true : undefined} /></label>
      {expiryProblem && <p className="flow-error" role="alert">{expiryProblem}</p>}
    </>}
  </WalletOperationFlow>;
}
