// One validator operation, from the form to where the transaction stands: the registration (two new keys, two key
// files, one transaction) or a resignation or its revocation. Like `TransferSession` of the shared folder, this
// holds the page's side of the rules and no secret: keys, drafts and signed transactions are handle numbers the
// native plugin gave.
//
// The order that matters, for a registration:
//   1. the plugin makes the two keys from the OS random source (the passphrase goes to it once);
//   2. the plugin builds the registration with each key's proof, and the page checks what it previewed;
//   3. only when the holder confirms: the plugin writes the two key files, reads them again, opens them with the
//      passphrase and compares the public keys (`saveValidatorKeys`);
//   4. only then the plugin signs (it refuses a registration whose files were not saved: `KeyFilesNotSaved`), and
//      the page sends.
// A review that is abandoned leaves nothing on disk. A registration is never sent before its files exist and open.

import { PqError, pqErrorText } from "./shared/wallet-ops/errors";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import {
  formatBaseUnits, openLink, closeLink, releaseDraft, releaseSigned, sendNeedsNewDraft, sendOutcomeUnknown,
  sendWasAdmitted, signDraft, submitSigned, transactionState,
} from "./shared/wallet-ops/pqSend";
import type { PqLink, StateReader, TransactionPreview, TrustedChain, TxState } from "./shared/wallet-ops/pqSend";
import { watchFinality } from "./shared/wallet-ops/finalityWatch";
import { keepUncertainty, MAY_HAVE_BEEN_RECEIVED, sentenceFor } from "./shared/wallet-ops/pqSentences";
import type { TransactionReminders } from "./transactionReminders";
import { holdUnresolved, settleUnresolved, unresolvedSend } from "./shared/wallet-ops/transferSession";
import type { WalletPlatform } from "./shared/wallet-ops/platform";
import {
  draftRegistration, draftResignation, newValidatorKeys, refusalSentence, releaseValidatorKeys, saveValidatorKeys, validatorRefusal,
  validatorNameProblem, keyFileText, sentence, REGISTRATION_SURCHARGE,
} from "./validatorOps";
import type { ResignKind, SavedKeyFiles, ValidatorKeys } from "./validatorOps";

export type RegisterForm = { readonly name: string | null; readonly heldName: string | null; readonly passphrase: string; readonly again: string };

export type ValidatorReviewRow = { readonly label: string; readonly value: string; readonly note?: string; readonly mono?: boolean };

export type ValidatorReview = {
  readonly operation: "register" | ResignKind;
  readonly draft: number;
  readonly preview: TransactionPreview;
  readonly rows: readonly ValidatorReviewRow[];
  /** The coin leaving the account: the fee (it holds the registration surcharge), shown in `ticker`. */
  readonly fee: string;
  /** The balance after the fee, in `ticker`. */
  readonly balanceAfter: string;
  /** What the network's coin is shown as (`nativeTicker`): "tROOT" on the test network. */
  readonly ticker: string;
};

type RegistrationFiles = SavedKeyFiles & { readonly nodeId: string };

export type ValidatorView = {
  readonly stage: "details" | "review" | "sent";
  readonly review: ValidatorReview | null;
  readonly sent: { readonly id: string; readonly address: string } | null;
  /** After a registration: where its key files are (they were checked before the send). */
  readonly files: RegistrationFiles | null;
  /** The chain's own network id (lower case, as the node's `--network` names it) the transaction was sent to; null before a send. */
  readonly network: string | null;
  readonly txState: TxState;
  /** The watch of the sent transaction ended with it not final: the screen says so and offers `checkAgain`. */
  readonly watchStopped: boolean;
  readonly busy: boolean;
  readonly status: string;
  readonly error: string;
  /** The node's stable refusal code, when the last try was refused for a reason the holder can act on. */
  readonly refusal: string | null;
  readonly kept: boolean;
  readonly unknown: boolean;
};

export type ValidatorDeps = {
  readonly reminders?: TransactionReminders;
  readonly platform: WalletPlatform;
  readonly profileId: string;
  readonly wallet: { readonly address: string };
  readonly keyHandle: () => Promise<number | undefined>;
  readonly pin: TrustedChain | null;
  /** The account's ROOT balance, read fresh from the node. */
  readonly balance: () => Promise<bigint>;
  readonly reader: StateReader | null;
  readonly onSent?: () => void;
};

type Pending = { readonly form: string; readonly operation: "register" | ResignKind };

const KIND_NAME: Readonly<Record<ResignKind, string>> = {
  temporary: "Resign as a validator for now",
  permanent: "Resign as a validator for good",
  revoke: "Revoke the resignation",
};
const RESIGN_NOTE: Readonly<Record<ResignKind, string>> = {
  temporary: "A validator that holds a seat keeps it and keeps forging until another validator replaces it. The resignation can be revoked after the network's delay (106 blocks).",
  permanent: "A validator that holds a seat keeps it and keeps forging until another validator replaces it. The resignation is permanent and the validator's name stays with this account.",
  revoke: "The validator becomes active again, if the network's revoke delay has passed.",
};

export class ValidatorSession {
  #deps: ValidatorDeps;
  #view: ValidatorView = { stage: "details", review: null, sent: null, files: null, network: null, txState: { kind: "waiting" }, watchStopped: false, busy: false, status: "", error: "", refusal: null, kept: false, unknown: false };
  #listeners = new Set<() => void>();
  #link: PqLink | null = null;
  #keys: ValidatorKeys | null = null;
  #saved: RegistrationFiles | null = null;
  #signed: number | null = null;
  #pending: Pending | null = null;
  #working = false;
  #closed = false;
  #stopWatch: (() => void) | null = null;

  constructor(deps: ValidatorDeps) {
    this.#deps = deps;
    // An earlier send of this wallet that got no answer is still unsettled in a new session: it is kept for the chain and the address.
    if (!deps.reminders && unresolvedSend(deps.wallet.address, deps.pin) !== undefined) this.#view = { ...this.#view, unknown: true };
  }

  get reminders() { return this.#deps.reminders; }
  get view(): ValidatorView { return this.#view; }
  get #ticker(): string { return nativeTicker(this.#deps.pin); }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  #set(change: Partial<ValidatorView>): void {
    this.#view = { ...this.#view, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  /** Whether key files of this session are on disk and a registration may be reviewed again with them. */
  get savedFiles(): SavedKeyFiles | null { return this.#saved; }

  /** Closing drops every draft and signed transaction and the held keys, natively. Key files already written stay. */
  async close(): Promise<void> {
    this.#closed = true;
    this.reminders?.invalidate();
    this.#stopWatch?.();
    this.#signed = null;
    const keys = this.#keys;
    this.#keys = null;
    if (keys) await releaseValidatorKeys(this.#deps.platform, keys.keys);
    if (this.#link) { const { link } = this.#link; this.#link = null; await closeLink(this.#deps.platform, link); }
  }

  async #step(run: () => Promise<void>): Promise<void> {
    if (this.#working || this.#closed) return;
    this.#working = true;
    this.#set({ busy: true, error: "", refusal: null, status: "Working with the network…" });
    try { await run(); } finally { this.#working = false; if (!this.#closed) this.#set({ busy: false, status: "" }); }
  }

  async #releaseKeys(): Promise<void> {
    const keys = this.#keys;
    this.#keys = null;
    if (keys) await releaseValidatorKeys(this.#deps.platform, keys.keys);
  }

  async #dropReview(current: ValidatorReview | null): Promise<void> {
    this.#set({ review: null, kept: false, stage: "details" });
    this.#pending = null;
    if (current) await releaseDraft(this.#deps.platform, current.draft);
  }

  async #context() {
    const { pin, wallet, reader } = this.#deps;
    if (pin === null) throw new Error("This network's chain is not confirmed yet. Confirm the network first.");
    const earlier = this.reminders ? undefined : unresolvedSend(wallet.address, pin);
    if (earlier && reader) {
      const state = await transactionState(reader, wallet.address, earlier).catch(() => null);
      if (this.#closed) throw new Error("closed");
      if (!state || unresolvedSend(wallet.address, pin) !== earlier) {
        this.#set({ unknown: true });
        throw new Error(MAY_HAVE_BEEN_RECEIVED);
      }
      if (state.kind !== "waiting") {
        settleUnresolved(wallet.address, earlier, pin);
        this.#set({ unknown: false });
        throw new Error(sentenceFor("NotSent", { refusal: "already_confirmed" }, "send")!);
      }
      this.#set({ unknown: true });
    }
    const key = await this.#deps.keyHandle();
    if (this.#closed) throw new Error("closed");
    if (key === undefined) throw new PqError("KeyReleased", "The wallet is locked. Enter its password again.");
    if (!this.#link) {
      const opened = await openLink(this.#deps.platform, this.#deps.profileId);
      if (this.#closed) { void closeLink(this.#deps.platform, opened.link); throw new Error("closed"); }
      this.#link = opened;
    }
    return { pin, key, link: this.#link };
  }

  async #checked(draft: number, preview: TransactionPreview) {
    if (!/^[a-f0-9]{64}$/.test(preview.id) || !/^[0-9]{1,39}$/.test(preview.nonce) || !/^[0-9]{1,39}$/.test(preview.fee)
      || preview.fee !== preview.feeFloor || typeof preview.network !== "string") {
      await releaseDraft(this.#deps.platform, draft);
      throw new Error("The fee, nonce or transaction id could not be verified. Nothing was signed.");
    }
  }

  /** Reads the balance fresh, then states what the fee leaves. A fee above the balance is refused here, before signing. */
  async #money(draft: number, preview: TransactionPreview, operation: "register" | ResignKind) {
    const balance = await this.#deps.balance();
    const fee = BigInt(preview.fee);
    if (operation === "register" && fee < REGISTRATION_SURCHARGE) {
      await releaseDraft(this.#deps.platform, draft);
      throw new Error(`The fee of this registration is below its 250 ${this.#ticker} surcharge, so it cannot be right. Nothing was signed.`);
    }
    if (fee > balance) {
      await releaseDraft(this.#deps.platform, draft);
      const [need, have] = await Promise.all([formatBaseUnits(this.#deps.platform, fee.toString()), formatBaseUnits(this.#deps.platform, balance.toString())]);
      throw new PqError("InsufficientRoot", `This needs ${need} ${this.#ticker} for the fee, and the account holds ${have} ${this.#ticker}. Nothing was sent.`);
    }
    const [shownFee, after] = await Promise.all([formatBaseUnits(this.#deps.platform, fee.toString()), formatBaseUnits(this.#deps.platform, (balance - fee).toString())]);
    return { fee: shownFee, balanceAfter: after, ticker: this.#ticker };
  }

  /** Makes (or reuses) the keys, builds the registration and shows its review. Nothing is written to disk yet. */
  prepareRegistration(form: RegisterForm): Promise<void> {
    return this.#step(async () => {
      let draft: number | null = null;
      try {
        const name = form.heldName === null ? (form.name ?? "").trim() : null;
        const label = form.heldName ?? name ?? "";
        const problem = form.heldName === null ? validatorNameProblem(name ?? "", new Set()) : null;
        if (problem) throw new Error(problem);
        if (form.heldName === null && name === "") throw new Error("Enter the validator's name: 1 to 20 lowercase letters.");
        const details = JSON.stringify([label, name]);
        if (this.reminders && (!await this.reminders.review(details) || this.#closed)) return;
        const { pin, key, link } = await this.#context();
        // Keys already written to disk by this session are reused: new ones would need new files.
        if (!this.#keys) this.#keys = await newValidatorKeys(this.#deps.platform, form.passphrase, form.again, label);
        const keys = this.#keys;
        const made = await draftRegistration(this.#deps.platform, link, key, keys, name, this.#deps.wallet.address, pin);
        draft = made.draft;
        await this.#checked(made.draft, made.preview);
        const money = await this.#money(made.draft, made.preview, "register");
        draft = made.draft;
        const files = this.#saved;
        const rows: ValidatorReviewRow[] = [
          { label: "Validator name", value: name ?? form.heldName ?? "" },
          { label: "Consensus key id", value: keys.consensusKeyId, mono: true, note: "The forger host signs blocks with this key." },
          { label: "Node key id", value: keys.nodeKeyId, mono: true, note: "The relay host proves itself to other nodes with this key." },
          { label: "Node id", value: keys.nodeId, mono: true },
          { label: "Registration surcharge", value: `250 ${this.#ticker}`, note: "Included in the fee below." },
          { label: "Key files", value: files ? `${files.consensusFile}\n${files.nodeFile}` : `${keys.consensusFile}\n${keys.nodeFile}`, mono: true, note: files ? "Saved and checked." : "Written and checked when you confirm, before anything is signed." },
        ];
        if (this.#closed) return;
        this.#pending = { form: details, operation: "register" };
        this.#set({ stage: "review", review: { operation: "register", draft: made.draft, preview: made.preview, rows, ...money } });
        draft = null;
      } catch (reason) {
        if (!this.#closed) this.#set({ error: this.#words(reason, "The registration could not be prepared.", "register") });
        // Keys that were never saved are wiped with a failed preparation: the next try makes new ones.
        if (this.#keys && !this.#saved && !this.#closed && this.#view.stage !== "review") {
          const keys = this.#keys;
          this.#keys = null;
          await releaseValidatorKeys(this.#deps.platform, keys.keys);
        }
      } finally {
        if (draft !== null) await releaseDraft(this.#deps.platform, draft);
      }
    });
  }

  /** Builds a resignation or the revocation of one and shows its review. */
  prepareResignation(kind: ResignKind): Promise<void> {
    return this.#step(async () => {
      let draft: number | null = null;
      try {
        if (this.reminders && (!await this.reminders.review(kind) || this.#closed)) return;
        const { pin, key, link } = await this.#context();
        const made = await draftResignation(this.#deps.platform, link, key, kind, this.#deps.wallet.address, pin);
        draft = made.draft;
        await this.#checked(made.draft, made.preview);
        const money = await this.#money(made.draft, made.preview, kind);
        const rows: ValidatorReviewRow[] = [{ label: "What happens", value: KIND_NAME[kind], note: RESIGN_NOTE[kind] }];
        if (this.#closed) return;
        this.#pending = { form: kind, operation: kind };
        this.#set({ stage: "review", review: { operation: kind, draft: made.draft, preview: made.preview, rows, ...money } });
        draft = null;
      } catch (reason) {
        if (!this.#closed) this.#set({ error: this.#words(reason, "The transaction could not be prepared.", kind) });
      } finally {
        if (draft !== null) await releaseDraft(this.#deps.platform, draft);
      }
    });
  }

  #words(reason: unknown, fallback: string, operation: "register" | ResignKind): string {
    const code = validatorRefusal(reason, operation);
    if (code) { this.#set({ refusal: code }); return refusalSentence(code, operation, this.#ticker); }
    return keyFileText(reason) ?? pqErrorText(reason, fallback, this.#ticker);
  }

  /** Leaves the review for the details: the draft is dropped. Held keys not yet saved are wiped; saved ones stay for the next review. */
  async editDetails(): Promise<void> {
    await this.#dropReview(this.#view.review);
    if (this.#keys && !this.#saved) {
      const keys = this.#keys;
      this.#keys = null;
      await releaseValidatorKeys(this.#deps.platform, keys.keys);
    }
    this.#set({ error: "", refusal: null });
  }

  /** The holder confirmed `form` (the same the review was made for): files first, then the signature, then the send. */
  confirm(form: string): Promise<void> {
    return this.#step(async () => {
      const review = this.#view.review;
      if (!review || !this.#link || this.#view.kept) return;
      if (!this.#pending || this.#pending.form !== form) {
        await this.#dropReview(review);
        this.#set({ error: "The details changed after the preview. Nothing was signed. Review again." });
        return;
      }
      if (review.operation === "register") {
        const keys = this.#keys;
        if (!keys) { await this.#dropReview(review); this.#set({ error: "The keys are gone, so nothing was signed. Review again." }); return; }
        if (!this.#saved) {
          this.#set({ status: "Saving and checking the key files…" });
          try {
            const files = await saveValidatorKeys(this.#deps.platform, keys);
            this.#saved = { ...files, nodeId: keys.nodeId };
            this.#set({ files: this.#saved });
          } catch (reason) {
            // Nothing is signed. The plugin removed what it wrote; the keys are wiped so the next try makes new ones.
            await this.#dropReview(review);
            this.#keys = null;
            await releaseValidatorKeys(this.#deps.platform, keys.keys);
            this.#set({ error: `${sentence(keyFileText(reason) ?? pqErrorText(reason, "The key files could not be saved.", this.#ticker))} Nothing was signed or sent.` });
            return;
          }
        }
      }
      // Recheck after writing key files, immediately before signing.
      if (!this.reminders) return this.#sign(review);
      const started = await this.reminders.sign(form, review.preview.id, () => this.#sign(review));
      if (!started && !this.#closed) await this.#dropReview(review);
    });
  }

  async #sign(review: ValidatorReview): Promise<void> {
    if (this.#closed) return;
    let id: string;
    try {
      const made = await signDraft(this.#deps.platform, review.draft);
      this.#signed = made.signed;
      id = made.id;
      if (id !== review.preview.id) throw new Error("The signed transaction is not the one that was shown, so it was not sent.");
    } catch (reason) {
      if (this.#signed !== null) { const held = this.#signed; this.#signed = null; await releaseSigned(this.#deps.platform, held); }
      await this.#dropReview(review);
      this.#set({ error: this.#words(reason, "The transaction could not be signed.", review.operation) });
      return;
    }
    await this.#send(id, review);
  }

  async #send(id: string, from: ValidatorReview): Promise<void> {
    const handle = this.#signed;
    if (handle === null || !this.#link) return;
    const { address } = this.#deps.wallet;
    const guard = this.reminders;
    const previous = guard ? undefined : unresolvedSend(address, this.#deps.pin);
    if (!guard) holdUnresolved(address, id, this.#deps.pin);
    this.#set({ status: "Sending to the network…" });
    const done = async () => {
      if (!guard && unresolvedSend(address, this.#deps.pin) === id) settleUnresolved(address, undefined, this.#deps.pin);
      // The keys are no longer needed: the files are written and checked, and the transaction is signed and in
      // the network's hands. Release them now (seeds and passphrase are wiped natively), not when the page closes.
      await this.#releaseKeys();
      this.#set({ review: null, kept: false, unknown: false, stage: "sent", sent: { id, address: this.#deps.wallet.address }, files: from.operation === "register" ? this.#saved : null, network: from.preview.network, txState: { kind: "waiting" }, watchStopped: false });
      this.#pending = null;
      this.#deps.onSent?.();
      this.#watch();
    };
    try {
      const send = () => submitSigned(this.#deps.platform, handle);
      if (guard) {
        const sent = this.#view.kept ? await guard.retry(id, send) : await guard.submit(id, send);
        if (!sent) {
          this.#signed = null;
          await releaseSigned(this.#deps.platform, handle);
          if (!this.#closed) await this.#dropReview(null);
          return;
        }
      } else await send();
      if (this.#closed) return;
      this.#signed = null;
      await done();
    } catch (reason) {
      if (this.#closed) return;
      const refusal = validatorRefusal(reason, from.operation);
      const unanswered = sendOutcomeUnknown(reason);
      // A try that got an answer (a refusal that is final for this transaction) leaves the send the wallet was tracking where it is.
      if (!guard && !sendWasAdmitted(reason) && !unanswered && unresolvedSend(address, this.#deps.pin) === id) {
        if (previous !== undefined) holdUnresolved(address, previous, this.#deps.pin);
        else settleUnresolved(address, undefined, this.#deps.pin);
      }
      if (sendWasAdmitted(reason)) {
        this.#signed = null;
        await releaseSigned(this.#deps.platform, handle);
        await done();
      } else if (refusal || sendNeedsNewDraft(reason)) {
        this.#signed = null;
        await releaseSigned(this.#deps.platform, handle);
        const maybe = this.#view.unknown || previous !== undefined || unanswered || !!guard?.unresolved;
        await this.#dropReview(null);
        const sentence = refusal ? refusalSentence(refusal, from.operation, this.#ticker) : pqErrorText(reason, "The network did not take the transaction.", this.#ticker);
        this.#set({ unknown: maybe, refusal: refusal ?? null, error: keepUncertainty(sentence, maybe) });
      } else {
        const earlier = this.#view.unknown || previous !== undefined || !!guard?.unresolved;
        this.#set({ kept: true, unknown: earlier || unanswered, error: keepUncertainty(pqErrorText(reason, "The transaction could not be sent.", this.#ticker), earlier) });
      }
    }
  }

  resend(): Promise<void> {
    return this.#step(async () => { const review = this.#view.review; if (review) await this.#send(review.preview.id, review); });
  }

  async cancelSend(): Promise<void> {
    if (this.#signed !== null) { const held = this.#signed; this.#signed = null; await releaseSigned(this.#deps.platform, held); }
    const unknown = this.#view.unknown;
    await this.#dropReview(this.#view.review);
    this.#set({ error: unknown ? MAY_HAVE_BEEN_RECEIVED : "Nothing was sent." });
  }

  /** Reads where the sent transaction stands until it is settled, or for 30 minutes (finalityWatch.ts). */
  #watch(): void {
    const sent = this.#view.sent;
    const reader = this.#deps.reader;
    if (!sent || !reader) return;
    this.#stopWatch?.();
    this.#stopWatch = watchFinality({
      read: () => transactionState(reader, sent.address, sent.id),
      onState: txState => {
        if (txState.kind !== "waiting" && this.#view.txState.kind === "waiting") void this.reminders?.included(sent.id);
        this.#set({ txState });
      },
      onStopped: () => this.#set({ watchStopped: true }),
    });
  }

  /** Starts the watch again after it stopped with the transaction not final. */
  checkAgain(): void {
    if (this.#closed || !this.#view.sent || !this.#view.watchStopped) return;
    this.#set({ watchStopped: false });
    this.#watch();
  }
}
