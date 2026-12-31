import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { CircleAlert, Coins, Copy, FileKey2, Globe2, Info, ScanEye, SlidersHorizontal, Tag, WalletMinimal } from "lucide-react";
import { afterPaint } from "./afterPaint";
import { PortalSignIn } from "./PortalSignIn";
import { Flow } from "./Flow";
import { lockCount, subscribeLocks } from "./keys";
import { PRESETS } from "./shared/wallet-ops/networks";
import { TransactionReminderNotice, useReminderProtection } from "./TransactionReminderNotice";
import { useOnLock } from "./onLock";
import { pqErrorText, walletUpdateHint } from "./pqKeys";
import { useOperationRead } from "./useOperationRead";
import { useWholePaste } from "./requestKit";
import { keyFolderText, nextSteps, onWindows, passphraseProblem, REGISTRATION_SURCHARGE, registrationBlocker, rootText, validatorNameProblem, wslDriveMount, type ResignKind } from "./validatorOps";
import { ValidatorSession, type ValidatorReview } from "./validatorSession";
import { stateText } from "./shared/wallet-ops/pqSend";
import { WatchStopped } from "./WatchStopped";
import { keepUncertainty } from "./shared/wallet-ops/pqSentences";
import { openPublicPage, type PublicPageName } from "./openPage";
import { PUBLIC_PAGES } from "./publicPages";
import { operationMessage, safeText } from "./walletData";
import type { ValidatorStatus } from "./chainTypes";
import type { AccountOperations, ValidatorWalletOperations } from "./walletOperations";
import { ShareDeclareFlow, ValidatorUpdateFlow, VALIDATOR_KEY_CHANGE_AVAILABLE, VALIDATOR_KEY_CHANGE_OFF_TEXT } from "./ValidatorKeyFlows";
import "./wallet-flows.css";
import "./wallet-operations.css";
import "./validator-profile.css";

export type ValidatorActionsProps = {
  operations: ValidatorWalletOperations;
  /** The wallet's full operations: with them a validator can also declare how it shares its rewards (desktop only). */
  account?: AccountOperations;
  walletName: string;
  address: string;
  canSign: boolean;
  /** The status of this account's validator as the network's list shows it, if it is listed. */
  status: ValidatorStatus | undefined;
  directoryUnavailable?: boolean;
  connectionPending?: boolean;
  /** The names of the validators the wallet has listed. */
  takenNames: ReadonlySet<string>;
  balance: bigint | null;
  balancePending?: boolean;
  hideBalances?: boolean;
  height?: bigint;
  onVote: () => void;
  onActivity: () => void;
  onChanged: () => void;
};

type Action = "register" | ResignKind;

const TITLES: Readonly<Record<Action, string>> = {
  register: "Register as a validator",
  temporary: "Resign as a validator for now",
  permanent: "Resign as a validator for good",
  revoke: "Revoke the resignation",
};
const STEPS = [{ id: "details", title: "Details" }, { id: "review", title: "Review" }, { id: "sent", title: "Result" }];
const LOCKED_NOTICE = "The wallet is locked. Review again to continue.";

/** The validator page's actions for the selected wallet: register, resign, revoke. Nothing is signed from this panel itself. */
export function ValidatorActions(props: ValidatorActionsProps) {
  const pin = props.operations.pin();
  // A network switch must discard both the acknowledgement and any open form.
  return <WalletValidatorActions key={JSON.stringify([props.address, pin?.chainId, pin?.genesisHash])} {...props} />;
}

function WalletValidatorActions(props: ValidatorActionsProps) {
  const [action, setAction] = useState<Action | null>(null);
  const [own, setOwn] = useState<"update" | "share" | "portal" | null>(null);
  const { value, error, retry } = useOperationRead(props.operations.identity, "Could not read the wallet's validator state.", props.height);
  const close = () => { setAction(null); retry(); props.onChanged(); };
  const closeOwn = () => { setOwn(null); retry(); props.onChanged(); };
  if (own && props.account) {
    if (own === "portal") return <PortalSignIn operations={props.account} onExit={() => setOwn(null)} />;
    const data = {
      operations: props.account, walletName: props.walletName, height: props.height, privateMode: props.hideBalances,
      connectionPending: props.connectionPending,
      onExit: closeOwn, onActivity: props.onActivity, onChanged: props.onChanged,
    };
    return own === "update" && VALIDATOR_KEY_CHANGE_AVAILABLE ? <ValidatorUpdateFlow {...data} /> : <ShareDeclareFlow {...data} />;
  }
  if (action) return <ValidatorFlow {...props} action={action} heldName={value?.name ?? null} onExit={close} />;
  // Keep an open session mounted, including its receipt or an unanswered send.
  if (props.directoryUnavailable) return null;
  const body = () => {
    if (error) return <><p role="alert">{error}</p><button className="button button-secondary" onClick={retry}>Try again</button></>;
    if (!value) return <p role="status">Reading from the network…</p>;
    if (!value.validator) {
      if (props.balancePending) return <p role="status">Updating…</p>;
      const blocker = registrationBlocker({ canSign: props.canSign, heldName: value.name, everValidator: value.validator, takenNames: props.takenNames, hasVote: value.vote.length > 0, balance: props.balance }, props.operations.ticker);
      return <>
        <dl className="validator-setup">
          <div>
            <dt><Tag size={17} aria-hidden="true" />Validator name</dt>
            <dd>{value.name === null ? "Choose a public name when you register." : <>Your validator will use this account’s name, <strong>{safeText(value.name)}</strong>.</>}</dd>
          </div>
          <div>
            <dt><FileKey2 size={17} aria-hidden="true" />Node keys</dt>
            <dd>This computer creates two keys and saves each in an encrypted file for your node.</dd>
          </div>
          <div>
            <dt><Coins size={17} aria-hidden="true" />Registration cost</dt>
            <dd><strong>{rootText(REGISTRATION_SURCHARGE)} {props.operations.ticker}</strong> plus the network fee.</dd>
          </div>
        </dl>
        {blocker && <p className="flow-note" role="status" data-refusal={blocker.code}>
          {blocker.code === "watch-only" ? <ScanEye size={17} aria-hidden="true" /> : <CircleAlert size={17} aria-hidden="true" />}
          {props.hideBalances && blocker.code === "balance" ? "This account has insufficient funds for registration." : blocker.text}
        </p>}
        <NodeConfirmation key={blocker?.code ?? "ready"} chainId={props.operations.pin()?.chainId}
          blocked={!!blocker} watchOnly={!props.canSign} onRegister={() => setAction("register")}
          onWithdraw={blocker?.code === "active-vote" ? props.onVote : undefined} />
      </>;
    }
    if (!props.canSign) return <p className="flow-note" role="status" data-refusal="watch-only"><ScanEye size={17} aria-hidden="true" />This wallet is tracked only: its key is not on this computer, so it cannot sign.</p>;
    const status = props.status;
    const permanent = status === "resigned-permanent";
    return <>
      {permanent && <p className="flow-note" role="status">{props.account
        ? "Permanent resignation cannot be undone. Reward sharing is still available."
        : "This validator resigned for good."}</p>}
      {props.account && <>
        {!permanent && (VALIDATOR_KEY_CHANGE_AVAILABLE
          ? <p className="flow-note">Change one of the validator's keys, or declare how much of its rewards the voters receive.</p>
          : <><p className="flow-note" data-refusal="key-change-off"><Info size={17} aria-hidden="true" />{VALIDATOR_KEY_CHANGE_OFF_TEXT}</p><p className="flow-note">Declare how much of the validator's rewards the voters receive.</p></>)}
        <div className="flow-actions">
          {!permanent && VALIDATOR_KEY_CHANGE_AVAILABLE && <button className="button button-secondary" onClick={() => setOwn("update")}>Change a validator key</button>}
          <button className="button button-secondary" onClick={() => setOwn("share")}>Declare the reward share</button>
        </div>
      </>}
      <p className="flow-note">After resignation, a seated validator keeps producing blocks until another validator takes its seat. You can review each action before signing.</p>
      {!permanent && <div className="flow-actions">
        {(status === "active" || status === "standby" || status === undefined) &&
          <button className="button button-secondary" onClick={() => setAction("temporary")}>{TITLES.temporary}</button>}
        {/* A temporary resignation may be made permanent (a second resignation of the other kind is accepted by the network). */}
        {(status === "active" || status === "standby" || status === "resigned-temporary" || status === undefined) &&
          <button className="button button-secondary validator-permanent" onClick={() => setAction("permanent")}>{TITLES.permanent}</button>}
        {(status === "resigned-temporary" || status === undefined) && <button className="button button-primary" onClick={() => setAction("revoke")}>{TITLES.revoke}</button>}
      </div>}
    </>;
  };
  return <section className="panel validator-actions">
    <div className="panel-head"><h2><SlidersHorizontal size={18} aria-hidden="true" />{value && !value.validator ? "Before you register" : "Validator actions"}</h2>
      <span className="validator-wallet-name"><WalletMinimal size={15} aria-hidden="true" />{props.walletName}</span></div>
    <div className="panel-body operation-panel">
      {props.canSign && props.account && props.operations.pin()?.chainId === PRESETS.testnet.chainId &&
        <div className="validator-portal"><span>Manage your proposal and contributions at validators.iceroot.com.</span>
          <button type="button" className="button button-secondary" onClick={() => setOwn("portal")}>Portal sign-in</button>
        </div>}
      {body()}
    </div>
  </section>;
}

/** The wallet knows its own pinned chain, but only the operator can check a separate relay.
 * Selecting a node network here never switches the wallet's network. */
function NodeConfirmation({ chainId, blocked, watchOnly, onRegister, onWithdraw }: {
  chainId?: string; blocked: boolean; watchOnly: boolean; onRegister: () => void; onWithdraw?: () => void;
}) {
  const network = chainId === PRESETS.testnet.chainId ? "Testnet" : chainId === PRESETS.devnet.chainId ? "Devnet"
    : chainId === PRESETS.mainnet.chainId ? "Mainnet" : chainId ? "Custom network" : null;
  const [choice, setChoice] = useState("");
  const [confirmation, setConfirmation] = useState<number | null>(null);
  const locks = useSyncExternalStore(subscribeLocks, lockCount);
  const description = useId();
  const matches = network !== null && choice === network;
  const mismatch = choice !== "" && !matches;
  const ready = !blocked && !watchOnly && matches && confirmation === locks;
  return <>
    {!watchOnly && (network ? <div className="validator-confirm">
      <div className="validator-network">
        <label>Which network is your node on?
          <select value={choice} aria-invalid={mismatch} aria-describedby={description}
            onChange={event => { setChoice(event.target.value); setConfirmation(null); }}>
            <option value="">Select node network</option>
            <option>Testnet</option><option>Mainnet</option><option>Devnet</option>
            {network === "Custom network" && <option value={network}>Custom network · Chain {chainId}</option>}
          </select>
        </label>
        <div className="validator-connected" id={description}>
          <Globe2 aria-hidden="true" size={16} />Wallet network <strong>{network} · Chain {chainId}</strong>
        </div>
      </div>
      {mismatch ? <p role="alert" className="validator-mismatch">
        Your node and wallet are on different networks. Connect both to the same network before registering.
      </p> : <label className="validator-attestation">
        <input type="checkbox" checked={matches && confirmation === locks} disabled={!matches}
          onChange={event => setConfirmation(event.target.checked ? locks : null)} />
        <span>I’ve set up my relay and it’s fully synced on <strong>{network}{network === "Custom network" && ` · Chain ${chainId}`}</strong>. I understand I still need to set up my forger.</span>
      </label>}
    </div> : <p className="flow-note" role="status">Confirm your wallet’s network before registering.</p>)}
    <div className="flow-actions">
      {onWithdraw && <button type="button" className="button button-secondary" onClick={onWithdraw}>Withdraw the vote first</button>}
      <button type="button" className={ready ? "button button-primary" : "button button-secondary"} disabled={!ready}
        onClick={event => {
          if (!ready || confirmation !== lockCount()) return;
          const content = event.currentTarget.closest("main");
          if (content) content.scrollTop = 0;
          onRegister();
        }}>{TITLES.register}</button>
    </div>
  </>;
}

function ValidatorFlow(props: ValidatorActionsProps & { action: Action; heldName: string | null; onExit: () => void }) {
  const { operations, onChanged } = props;
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const nextId = useRef(0);
  const [active, setActive] = useState<{ id: number; session: ValidatorSession; signal: AbortSignal } | null>(null);
  const [locked, setLocked] = useState(false);
  useLayoutEffect(() => {
    const open = () => {
      const id = ++nextId.current;
      const session = operations.validatorSession(() => changed.current());
      const controller = new AbortController();
      setActive({ id, session, signal: controller.signal });
      return { id, session, controller };
    };
    let current = open();
    const lock = () => {
      const view = current.session.view;
      if (current.controller.signal.aborted || view.stage === "sent") return;
      if (view.stage === "review" && view.busy) return;
      current.controller.abort();
      void current.session.close();
      current = open();
      setLocked(true);
    };
    const unsubscribe = subscribeLocks(lock);
    return () => { unsubscribe(); current.controller.abort(); void current.session.close(); setActive(null); };
  }, [operations]);
  return active && <ValidatorPane key={active.id} {...props} {...active} locked={locked} />;
}

function ValidatorPane({ operations, walletName, address, action, heldName, onExit, onActivity, onVote, takenNames, directoryUnavailable, session, signal, locked, hideBalances }: ValidatorActionsProps & {
  action: Action; heldName: string | null; onExit: () => void; session: ValidatorSession; signal: AbortSignal; locked: boolean;
}) {
  const view = useSyncExternalStore(session.subscribe, () => session.view);
  const [name, setName] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [opening, setOpening] = useState(false);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState("");
  const starting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const busy = view.busy || opening;
  const stage = STEPS.findIndex(step => step.id === view.stage);
  const askNow = useOnLock(stage === 2 || view.kept || (stage === 1 && view.busy) ? "keep" : "stay");
  const registering = action === "register";
  const typed = heldName === null ? name.trim() : heldName;
  const field = useWholePaste(name, setName, 20);
  const nameBad = registering && heldName === null ? field.problem ?? validatorNameProblem(name, takenNames) : null;
  const filesKept = view.files !== null;
  const passBad = registering && !filesKept ? passphraseProblem(passphrase) : null;
  const mismatch = registering && !filesKept && again !== "" && again !== passphrase ? "The two passphrases are not the same." : null;
  const ready = !directoryUnavailable && (!registering || (typed !== "" && nameBad === null && (filesKept || (passBad === null && passphrase === again))));
  const formKey = registering ? JSON.stringify([typed, heldName === null ? typed : null]) : action;
  // Count edits without copying a key file passphrase into the form identity.
  const [edits, setEdits] = useState(0);
  const details = JSON.stringify([formKey, name, edits]);
  const reminderBlocked = useReminderProtection(session.reminders, details);
  const returnToDetails = () => { setMessage(""); void session.editDetails(); };

  async function prepare(event?: FormEvent) {
    event?.preventDefault();
    if (event && reminderBlocked) return;
    if (starting.current || busy || !ready) return;
    starting.current = true;
    setMessage("");
    try {
      operations.requireIdentity();
      if (!operations.isUnlocked()) {
        setOpening(true);
        await afterPaint();
        if (signal.aborted) return;
        await operations.unlock(() => !signal.aborted);
      }
      if (signal.aborted) return;
      if (registering) await session.prepareRegistration({ name: heldName === null ? typed : null, heldName, passphrase, again });
      else await session.prepareResignation(action);
    } catch (error) {
      if (!signal.aborted && mounted.current) {
        setMessage(walletUpdateHint(error) ?? pqErrorText(error, "The wallet could not prepare this operation."));
      }
    } finally {
      // The typed passphrases are not kept past the call that used them: the plugin holds the keys.
      setPassphrase("");
      setAgain("");
      starting.current = false;
      if (mounted.current) setOpening(false);
    }
  }

  function confirm() {
    if (directoryUnavailable) return;
    setMessage("");
    try {
      operations.requireIdentity();
      askNow("keep");
      if (view.kept) void session.resend();
      else void session.confirm(formKey);
    } catch (error) {
      askNow(view.kept ? "keep" : "stay");
      setMessage(pqErrorText(error, "The network could not be confirmed."));
    }
  }

  async function copyValue(value: string, note: string) {
    try { await navigator.clipboard.writeText(value); setCopied(note); }
    catch { setCopied("Copying is not available."); }
  }

  const windows = onWindows();
  const steps = view.files ? nextSteps(view.files, address, view.network ?? "") : null;
  async function openGuide(page: PublicPageName, url: string) {
    setMessage("");
    if (!(await openPublicPage(page)).opened) setMessage(`Your browser could not be opened. Copy ${url} to read the guide.`);
  }
  // An earlier send of this wallet that got no answer may already be in the pool: until it is settled the details and the review say so,
  // as the Send page does, whether or not a signed transaction is kept.
  const shownMessage = keepUncertainty(message || view.error, view.unknown && !view.sent && (!session.reminders || view.kept));
  return <Flow title={TITLES[action]} steps={STEPS} current={stage} outcome={stage === 2 ? "success" : undefined}
    onExit={busy ? undefined : onExit} exitLabel={stage === 2 ? "Close" : "Cancel"}
    onStep={stage === 1 && !busy && !view.kept ? returnToDetails : undefined}>
    <TransactionReminderNotice gate={session.reminders} stage={view.kept ? "retry" : view.stage} form={details}
      privateMode={hideBalances} disabled={busy} ready={ready} onActivity={onActivity} onReview={() => void prepare()} />
    {stage === 0 && <form onSubmit={prepare} onChange={() => setEdits(value => value + 1)}>
      <fieldset className="flow-form transaction-fields" disabled={busy}>
        <p className="flow-intro">From {walletName}</p>
        {registering ? <>
          <ul className="guidance-list">
            <li><strong>Two encrypted files.</strong> The wallet generates both keys on this computer and saves them in <code>{keyFolderText(windows)}</code>.</li>
            <li><strong>Protect your passphrase.</strong> You need it to open the files. Anyone with both the files and passphrase can act as your validator.</li>
            <li><strong>After registration,</strong> copy the consensus file to your forger host and the node file to your relay host{windows ? ", both running Linux" : ""}.</li>
          </ul>
          {heldName === null
            ? <label className="field"><span>Validator name</span>
              <input value={field.value} onChange={event => field.onChange(event.target.value)} onPaste={field.onPaste} maxLength={field.maxLength}
                autoComplete="off" spellCheck={false} aria-invalid={nameBad !== null || undefined} aria-describedby={nameBad ? "validator-name-error" : undefined} />
              <small>Use 1 to 20 lowercase letters. The name is registered to this account.</small></label>
            : <p className="flow-note">This account already holds the name <strong>{safeText(heldName)}</strong>, which the validator will use.</p>}
          {nameBad && <p id="validator-name-error" className="flow-error" role="alert">{nameBad}</p>}
          {filesKept
            ? <p className="flow-note" role="status">Your key files are already saved. Review again to send the registration with them.</p>
            : <>
              <label className="field"><span>Key file passphrase</span><input type="password" value={passphrase} onChange={event => setPassphrase(event.target.value)} autoComplete="new-password" aria-invalid={(passphrase !== "" && passBad !== null) || undefined} /><small>At least 8 bytes. It is asked again when the node opens a file. It is not stored.</small></label>
              <label className="field"><span>Repeat the passphrase</span><input type="password" value={again} onChange={event => setAgain(event.target.value)} autoComplete="new-password" /></label>
              {passphrase !== "" && passBad && <p className="flow-error" role="alert">{passBad}</p>}
              {mismatch && <p className="flow-error" role="alert">{mismatch}</p>}
            </>}
        </> : <p className="flow-note">{TITLES[action]}. The next screen shows exactly what you sign. Nothing is sent before you confirm.</p>}
        {locked && !operations.isUnlocked() && <p className="flow-note" role="status">{LOCKED_NOTICE}</p>}
        <button className="button button-primary" type="submit" disabled={!ready || reminderBlocked}>Review transaction</button>
      </fieldset>
    </form>}
    {view.review && <fieldset className="flow-form transaction-fields" disabled={busy}>
      <Review review={view.review} address={address} hideBalances={hideBalances} />
      {view.kept
        ? <div className="flow-actions"><button className="button button-secondary" onClick={() => void session.cancelSend()}>Do not send</button><button className="button button-primary" disabled={directoryUnavailable} onClick={confirm}>Send again</button></div>
        : <div className="flow-actions"><button className="button button-secondary" onClick={returnToDetails}>Edit details</button><button className="button button-primary" disabled={directoryUnavailable} onClick={confirm}>{registering ? "Save the key files, sign and send" : "Sign and send"}</button></div>}
    </fieldset>}
    {view.sent && <div className="flow-result">
      <div role="status"><h3>{stateText(view.txState)}</h3><code>{view.sent.id}</code>{view.watchStopped && <WatchStopped onAgain={() => session.checkAgain()} />}</div>
      {steps && view.files && <div className="validator-next-steps">
        <h4>Your key files</h4>
        <p className="flow-note">Saved, opened again with your passphrase and checked before the registration was sent. {windows ? "Only your Windows user can open them: nothing is inherited from the folder and no other account is listed." : "Keep them private (mode 0600)."}</p>
        <p><code>{view.files.consensusFile}</code><br /><code>{view.files.nodeFile}</code></p>
        <h4>Set up the relay and forger</h4>
        <p className="flow-note"><strong>Already running a forger?</strong> Keep the existing validator list, pending changes and signing history. The setup below is for a new forger. Do not replace an existing configuration to add a validator.</p>
        <p className="flow-note">Choose one setup below. If the relay already has a key, keep its original key, <code>node-key.json</code> and passphrase. The relay commands stop the relay and replace its key reference with <code>--force</code>. If there is no existing key reference, omit <code>--force</code>. Skip the stop command if the relay is already stopped.</p>
        <p className="flow-note">The registered key gives the relay a new node ID. Compare the output of <code>--show-node-id</code> with the ID below. In the forger’s <code>app.json</code>, use the new node ID for <code>nodeId</code> in the <code>heartwood-forger</code> plugin’s <code>relays</code> entry. The old ID no longer works.</p>
        <p>Registered node ID<br /><code>{view.files.nodeId}</code></p>
        <details>
          <summary>Forger and relay on the same computer</summary>
          {windows && <p className="flow-note">Run these commands in WSL2. WSL mounts the Windows C drive at <code>{wslDriveMount("C")}</code> by default. Adjust the paths if you use another mount point.</p>}
          <p className="flow-note">Use the relay’s configured P2P port if you changed the default. The relay allows local connections by default.</p>
          <pre>{steps.local.join("\n")}</pre>
          <p className="flow-note">Keep the forger’s <code>validators.json</code> when the relay and forger share a configuration folder. It contains the consensus key reference.</p>
        </details>
        <details>
          <summary>Forger and relay on separate computers</summary>
          <p className="flow-note">Run the copy commands on this computer{windows ? " in PowerShell" : ""}. Replace the host placeholders with your own destinations. Run the <code>heartwood</code> commands on the indicated Linux hosts.</p>
          <h4>Forger host</h4>
          <pre>{steps.forger.join("\n")}</pre>
          <h4>Relay host</h4>
          <pre>{steps.relay.join("\n")}</pre>
          <p className="flow-note">In the relay’s <code>app.json</code>, add the forger’s IP address to <code>remoteAccess</code> in <code>heartwood-p2p</code>. In the forger’s <code>relays</code> entry, use the relay’s IP address, P2P port and new node ID.</p>
          <p className="flow-note">Current Core releases (v0.1.0-testnet.4 and later, including v0.2.0-testnet.1) can attest a waiting validator on a relay without a hosted list. For testnet.3 or earlier, create the relay’s <code>validators.json</code> with mode 0600 using the example below. If the relay already has a hosted list, add this address to its existing entries. Keep the consensus key file and signing record on the forger host.</p>
          <pre>{JSON.stringify({ format: "heartwood-validator-keys/1", validators: [{ address }] }, null, 2)}</pre>
        </details>
        <p className="flow-note">The relay and the forger cannot prompt for a passphrase when running as services. Save the wallet key file passphrase separately from the keys in a private file (mode 0600) inside a private folder (mode 0700) on each host. Give each service the absolute path with <code>--passphrase-file</code> so it can start after a reboot.</p>
        <p className="flow-note">After the registration is in a block, restart the relay and let it sync before starting the forger.</p>
        <p className="flow-note"><button type="button" className="text-link" onClick={() => void openGuide("validator-setup", PUBLIC_PAGES.validatorSetup)}>Open the validator setup guide</button></p>
        <h4>Start the forger and sign the first block</h4>
        <p className="flow-note">On a slot-based network, use <code>--never-signed</code> only if this validator has never signed a block on this chain, including a block that did not reach the chain. Keep one active forger per validator. Use the normal start with an existing signing record. If a record was lost or you moved hosts, stay stopped and follow the recovery procedure in the guide; never repeat <code>--never-signed</code> to recover a record.</p>
        <p className="flow-note">On current Core releases (v0.1.0-testnet.5 and later, including v0.2.0-testnet.1), install and start the user service once the relay is synced. Replace the placeholder with the absolute path to your private passphrase file as shown in the guide.</p>
        <pre>{steps.firstService}</pre>
        <p className="flow-note">After your validator signs its first block, verify the written signing record, then reinstall the service without <code>--never-signed</code> and restart normally with the existing record. Keep the same <code>--passphrase-file</code> path on this reinstall.</p>
        <pre>{steps.afterFirstBlock}</pre>
        <p className="flow-note">On Core testnet.4 or earlier, keep the service stopped and run this command on the forger host using the same data directory as the service. After the first block writes the signing record, stop the foreground forger and start the service normally.</p>
        <pre>{steps.firstRun}</pre>
        <p className="flow-note"><button type="button" className="text-link" onClick={() => void openGuide("validator-first-block", PUBLIC_PAGES.validatorFirstBlock)}>Open the first-block and signing-record guide</button></p>
      </div>}
      <div className="flow-actions">
        <button className="button button-secondary" onClick={() => void copyValue(view.sent?.id ?? "", "Transaction id copied")}><Copy size={16} /> Copy id</button>
        <button className="button button-secondary" onClick={onActivity}>View activity</button>
        <button className="button button-primary" onClick={onExit}>Done</button>
      </div>
    </div>}
    {copied && <p role="status">{copied}</p>}
    {busy && <p role="status">{view.status || "Opening the wallet…"}</p>}
    {view.refusal === "has_active_vote" && <div className="flow-actions"><button className="button button-secondary" onClick={onVote}>Withdraw the vote</button></div>}
    {shownMessage && <p className="flow-error" role="alert">{operationMessage(shownMessage, hideBalances)}</p>}
  </Flow>;
}

function Review({ review, address, hideBalances }: { review: ValidatorReview; address: string; hideBalances?: boolean }) {
  return <div className="transfer-review">
    <p className="flow-intro">This is exactly what you sign:</p>
    <dl className="flow-facts" aria-label="What you sign">
      <div><dt>Operation</dt><dd>{review.operation === "register" ? "Register as a validator" : TITLES[review.operation]}</dd></div>
      <div><dt>Transaction id</dt><dd><code>{review.preview.id}</code></dd></div>
      <div><dt>From</dt><dd><code>{safeText(address)}</code></dd></div>
      {review.rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value.split("\n").map(line => row.mono ? <code key={line}>{safeText(line)}<br /></code> : <span key={line}>{safeText(line)}</span>)}{row.note && <small>{row.note}</small>}</dd></div>)}
      <div><dt>Fee</dt><dd>{review.fee} {review.ticker}{review.operation === "register" && <small>Includes the 250 {review.ticker} registration surcharge.</small>}</dd></div>
      {!hideBalances && <div><dt>Balance after</dt><dd>{review.balanceAfter} {review.ticker}</dd></div>}
      <div><dt>Nonce</dt><dd>{review.preview.nonce}</dd></div>
      <div><dt>Network</dt><dd>{safeText(review.preview.network)} · chain {review.preview.chainId}</dd></div>
    </dl>
  </div>;
}
