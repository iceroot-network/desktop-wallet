// One wallet operation, from the form to where the transaction stands: the page's side of the send rules, apart from
// the screen so that it is tested against the plugin's contract. The native plugin builds, previews, signs and
// sends (pqSend.ts); this session keeps the rules the page must keep:
// - a preview belongs to one exact form; a changed form drops the draft and asks for a new review;
// - the plugin's preview must say what the form said, on the chain the holder pinned;
// - the signed id must be the id that was shown;
// - a failed send keeps the signed transaction (sending the same one again cannot apply it twice), unless the
//   node's refusal makes it stale; an unanswered try is never turned into "nothing was sent".
// No key, phrase, password or signature passes through here: the key is a handle number the plugin gave.

import { PqError, pqErrorText } from './errors.ts';
import { bytes, memoLimitText } from './copy.ts';
import {
  closeLink, draftTransfer, formatBaseUnits, formKey, openLink, previewChainProblem, previewProblem, releaseDraft, releaseSigned, sendNeedsNewDraft,
  sendOutcomeUnknown, sendWasAdmitted, signDraft, submitSigned, transactionState, transferOutputs, TRANSFER_LIMITS,
} from './pqSend.ts';
import type { DraftExtras, PqLink, StateReader, TransactionPreview, TransferEntry, TrustedChain, TxState } from './pqSend.ts';
import { watchFinality } from './finalityWatch.ts';
import { keepUncertainty, MAY_HAVE_BEEN_RECEIVED, sentenceFor } from './pqSentences.ts';
import type { WalletPlatform } from './platform.ts';
import { exactAmount, requestOperation, requestPermission, signNamePermission, transferRows } from './pqOperations.ts';
import type { Asset, OperationForm, OperationReview, PermissionPreview, ReviewRow } from './pqOperations.ts';
import { nativeTicker } from './ticker.ts';

/**
 * A transaction of a host's own (the asset group, the locks, swaps and key operations): the host builds the draft with
 * the plugin and checks the preview against its own form. The session keeps the rules it keeps for every send: the
 * chain, the sender and the memo of the preview, one signature, and the kept signed transaction.
 */
export type DraftRequest = {
  readonly memo: string;
  /** Builds the draft natively; `key` is the wallet's open key handle. */
  readonly build: (link: PqLink, key: number) => Promise<{ readonly draft: number; readonly preview: TransactionPreview } & DraftExtras>;
  /** Throws when the preview is not the transaction the form asked for; answers what the holder reads. */
  readonly check: (preview: TransactionPreview, extras: DraftExtras) => OperationReview;
};

type TransactionReview = {
  readonly kind: 'transaction';
  readonly draft: number;
  readonly preview: TransactionPreview;
  readonly shown: { readonly sum: string; readonly fee: string; readonly floor: string; readonly total: string };
  readonly details: OperationReview;
};
type PermissionReview = { readonly kind: 'permission'; readonly draft: number; readonly preview: PermissionPreview; readonly shown?: never };
export type Review = (TransactionReview | PermissionReview) & { readonly form: string };
type FeeCheck = (fee: bigint) => Promise<void>;
type DraftContext = { readonly key: number; readonly pin: TrustedChain; readonly link: PqLink };

/** A sent transaction: `total` is the amount that left the account, written in `ticker` (the network's coin as the wallet shows it). */
/** What a sent transaction shows: `total` is every native coin that leaves the account (what is locked or paid in, and the fee), `fee` only the network fee. */
export type Sent = { readonly id: string; readonly address: string; readonly total: string; readonly fee: string; readonly ticker: string; readonly after?: readonly ReviewRow[] };

export type SessionView = {
  readonly stage: 'details' | 'review' | 'sent';
  readonly review: Review | null;
  readonly sent: Sent | null;
  readonly permission: string | null;
  readonly txState: TxState;
  /** The watch of the sent transaction ended with it not final: the screen says so and offers `checkAgain`. */
  readonly watchStopped: boolean;
  readonly busy: boolean;
  readonly status: string;
  readonly error: string;
  /** A send failed with its signed transaction kept: it may be sent again, or dropped. */
  readonly kept: boolean;
  /** An earlier try of this send got no answer: the node may hold the transaction. */
  readonly unknown: boolean;
};

/** A host can bind each attempt to its unlocked profile instead of the legacy single-ID store. */
export type SubmissionGuard = {
  readonly unresolved: boolean;
  review(form: string): Promise<boolean>;
  sign(form: string, id: string, send: () => Promise<void>): Promise<boolean>;
  submit(id: string, send: () => Promise<{ id: string }>): Promise<boolean>;
  retry(id: string, send: () => Promise<{ id: string }>): Promise<boolean>;
  included(id: string): Promise<void>;
  invalidate(): void;
};

export type SessionDeps = {
  readonly reminders?: SubmissionGuard;
  readonly platform: WalletPlatform;
  readonly profileId: string;
  readonly wallet: { readonly address: string };
  /**
   * The key handle that signs this draft, or undefined when the wallet is locked. It is asked for before every draft, and may
   * wait: a wallet whose account is signed by other keys than its own (after a key rotation, with a second key, as a
   * multisig) reads the account's current record and answers the signer made for it.
   */
  readonly keyHandle: () => number | undefined | Promise<number | undefined>;
  /** The chain the holder confirmed for this network (the saved pin). */
  readonly pin: TrustedChain | null;
  /** Why `text` is not an address of this network, or null. */
  readonly addressCheck: (text: string) => string | null;
  readonly reader: StateReader | null;
  readonly onSent?: () => void;
  /** Persistent storage for public transaction IDs, when supplied by the host. */
  readonly pendingStore?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
};

/**
 * Sends that may have reached the node and are not settled, by the chain and the address that sent them. It outlives a
 * session (a lock, a new review): a try that got no answer is never forgotten until a send of that wallet is admitted
 * on that chain. The chain is part of the key: the same address on another network is another account, and what
 * happens there neither raises nor clears this warning.
 */
const UNRESOLVED = new Map<string, string>();
/** The key of a wallet on a chain: the chain the holder pinned (its id and genesis hash), or none when none is pinned. */
const keyOf = (address: string, chain: TrustedChain | null | undefined): string => `${chain ? `${chain.chainId}/${chain.genesisHash}` : ''}|${address}`;
/** The id of an unsettled send of `address` on `chain`, or undefined. */
export const unresolvedSend = (address: string, chain?: TrustedChain | null): string | undefined => UNRESOLVED.get(keyOf(address, chain));
/** Forgets the unsettled sends (the app's own reset: a wallet is removed or the app starts over). */
export const forgetUnresolved = (): void => UNRESOLVED.clear();
/** Keeps that a send of `address` on `chain` may have reached the node (a host's own send screen). */
export const holdUnresolved = (address: string, id: string, chain?: TrustedChain | null): void => { UNRESOLVED.set(keyOf(address, chain), id); };
/** Forgets it: a send of `address` was admitted, or the chain shows that transaction. With `id`, only if it is still the one kept. */
export const settleUnresolved = (address: string, id?: string, chain?: TrustedChain | null): void => { const key = keyOf(address, chain); if (id === undefined || UNRESOLVED.get(key) === id) UNRESOLVED.delete(key); };

export const memoTooLong = (memo: string) => bytes(memo.trim()) > TRANSFER_LIMITS.maxMemoBytes;

export class TransferSession {
  #deps: SessionDeps;
  #view: SessionView = { stage: 'details', review: null, sent: null, permission: null, txState: { kind: 'waiting' }, watchStopped: false, busy: false, status: '', error: '', kept: false, unknown: false };
  #listeners = new Set<() => void>();
  #link: PqLink | null = null;
  #signed: number | null = null;
  #working = false;
  #closed = false;
  #stopWatch: (() => void) | null = null;

  constructor(deps: SessionDeps) {
    this.#deps = deps;
    // An earlier try that may have reached the node is still unsettled in a new session.
    if (!deps.reminders && this.#pending()) this.#view = { ...this.#view, unknown: true };
  }

  get #pendingKey(): string { return `iceroot.wallet.pending.v1:${keyOf(this.#deps.wallet.address, this.#deps.pin)}`; }

  #pending(): string | undefined {
    const { wallet, pin, pendingStore } = this.#deps;
    const cached = unresolvedSend(wallet.address, pin);
    if (cached || !pin || !pendingStore) return cached;
    try {
      const id = pendingStore.getItem(this.#pendingKey);
      return id && /^[0-9a-f]{64}$/.test(id) ? id : undefined;
    } catch { return undefined; }
  }

  #savePending(id: string | undefined): void {
    const { wallet, pin, pendingStore } = this.#deps;
    if (id) holdUnresolved(wallet.address, id, pin);
    else settleUnresolved(wallet.address, undefined, pin);
    if (!pin || !pendingStore) return;
    try {
      if (id) pendingStore.setItem(this.#pendingKey, id);
      else pendingStore.removeItem(this.#pendingKey);
    } catch { /* The in-memory warning is still available until the app closes. */ }
  }

  get reminders() { return this.#deps.reminders; }
  get view(): SessionView { return this.#view; }
  /** What the coin of the chain the holder pinned is shown as (`nativeTicker`). */
  get #ticker(): string { return nativeTicker(this.#deps.pin); }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  #set(change: Partial<SessionView>): void {
    this.#view = { ...this.#view, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  /** Closing the link drops every draft and signed transaction made on it, natively. A lock does the same. */
  async close(): Promise<void> {
    this.#closed = true;
    this.reminders?.invalidate();
    this.#stopWatch?.();
    this.#signed = null;
    if (this.#link) { const { link } = this.#link; this.#link = null; await closeLink(this.#deps.platform, link); }
  }

  async #step(run: () => Promise<void>): Promise<void> {
    if (this.#working || this.#closed) return;
    this.#working = true;
    this.#set({ busy: true, error: '', status: 'Working with the network…' });
    try { await run(); } finally { this.#working = false; if (!this.#closed) this.#set({ busy: false, status: '' }); }
  }

  async #dropReview(current: Review | null): Promise<void> {
    // `unknown` stays: dropping a review settles nothing about a try that got no answer.
    this.#set({ review: null, kept: false, stage: 'details' });
    if (current) await releaseDraft(this.#deps.platform, current.draft);
  }

  /** Builds a draft natively and keeps it only if its preview was checked and can be shown. */
  #prepare(form: string, memo: string, build: (context: DraftContext, hold: (draft: number) => void) => Promise<TransactionReview | PermissionReview>, checkFee?: FeeCheck, localPermission = false): Promise<void> {
    return this.#step(async () => {
      let draft: number | null = null;
      try {
        if (memoTooLong(memo)) throw new Error(memoLimitText);
        const { pin, reader, wallet } = this.#deps;
        if (pin === null) throw new Error("This network's chain is not confirmed yet. Confirm the network first.");
        // A local permission never submits a transaction. Check earlier sends before any new network draft.
        if (!localPermission && this.reminders && (!await this.reminders.review(form) || this.#closed)) return;
        const earlier = !this.reminders && !localPermission && reader ? this.#pending() : undefined;
        if (earlier && reader) {
          const state = await transactionState(reader, wallet.address, earlier).catch(() => null);
          if (this.#closed) return;
          if (!state || this.#pending() !== earlier) {
            this.#set({ unknown: true, error: MAY_HAVE_BEEN_RECEIVED });
            return;
          }
          if (state.kind !== 'waiting') {
            this.#savePending(undefined);
            this.#set({ unknown: false, error: sentenceFor('NotSent', { refusal: 'already_confirmed' }, 'send')! });
            return;
          }
          this.#set({ unknown: true });
        }
        const key = await this.#deps.keyHandle();
        if (this.#closed) return;
        if (key === undefined) throw new PqError('KeyReleased', 'The wallet is locked. Enter its password again.');
        if (!this.#link) {
          const opened = await openLink(this.#deps.platform, this.#deps.profileId);
          if (this.#closed) { void closeLink(this.#deps.platform, opened.link); return; }
          this.#link = opened;
        }
        const review = await build({ key, pin, link: this.#link }, (handle) => { draft = handle; });
        if (this.#closed) return;
        if (checkFee && review.kind === 'transaction') {
          await checkFee(BigInt(review.preview.fee));
          if (this.#closed) return;
        }
        this.#set({ stage: 'review', review: { ...review, form } });
        draft = null;
      } catch (reason) {
        if (!this.#closed) this.#set({ error: pqErrorText(reason, 'The transaction could not be prepared.', this.#ticker) });
      } finally {
        if (draft !== null) await releaseDraft(this.#deps.platform, draft);
      }
    });
  }

  async #transaction(draft: number, preview: TransactionPreview, details: OperationReview, sum?: string): Promise<TransactionReview> {
    if (!/^[a-f0-9]{64}$/.test(preview.id) || !/^[0-9]{1,39}$/.test(preview.nonce)
      || typeof preview.fee !== 'string' || !/^(0|[1-9][0-9]{0,38})$/.test(preview.fee)
      || preview.fee !== preview.feeFloor || BigInt(preview.fee) >= (1n << 128n)
      || typeof preview.network !== 'string') {
      throw new Error('The fee, nonce or transaction id could not be verified. Nothing was signed.');
    }
    const [paid, fee, floor, total] = await Promise.all([
      sum ?? formatBaseUnits(this.#deps.platform, details.rootDebit.toString()), formatBaseUnits(this.#deps.platform, preview.fee),
      formatBaseUnits(this.#deps.platform, preview.feeFloor), formatBaseUnits(this.#deps.platform, (details.rootDebit + BigInt(preview.fee)).toString()),
    ]);
    return { kind: 'transaction', draft, preview, shown: { sum: paid, fee, floor, total }, details };
  }

  /**
   * Quote one output through the normal unsigned builder. Each wire output is exactly 32 address bytes
   * and 16 amount bytes. One base unit avoids overflow, and the wallet address works before a recipient
   * is entered. Only the actual transfer can reach this session's review.
   */
  async transferFee(recipient: string, memo: string, asset?: Asset, signal?: AbortSignal, amount?: string): Promise<bigint> {
    if (this.#closed || signal?.aborted) throw new Error('Transfer cancelled.');
    // A fee estimate cannot be sent and must not consume the earlier transaction's warning.
    const probe = new TransferSession({ ...this.#deps, reader: null, reminders: undefined });
    const cancel = () => { void probe.close(); };
    signal?.addEventListener('abort', cancel, { once: true });
    const entries = [{ recipient: recipient.trim() || this.#deps.wallet.address, amount: amount ?? exactAmount(1n, asset?.decimals ?? 18) }];
    try {
      if (asset) await probe.prepareOperation({ kind: 'asset-transfer', asset, entries, memo });
      else await probe.prepare(entries, memo);
      const { review, error } = probe.view;
      if (review?.kind !== 'transaction') throw new Error(error || 'The transfer fee could not be verified.');
      return BigInt(review.preview.fee);
    } finally {
      signal?.removeEventListener('abort', cancel);
      await probe.editDetails();
      await probe.close();
    }
  }

  prepare(entries: readonly TransferEntry[], memo: string, checkFee?: FeeCheck): Promise<void> {
    return this.#prepare(formKey(entries, memo), memo, async ({ link, key, pin }, hold) => {
      const outputs = await transferOutputs(this.#deps.platform, entries, this.#deps.addressCheck, this.#ticker);
      const made = await draftTransfer(this.#deps.platform, link.link, key, outputs, memo);
      hold(made.draft);
      const problem = previewProblem(made.preview, outputs, memo, this.#deps.wallet.address, pin, link, this.#ticker);
      if (problem) throw new Error(`${problem} Nothing was signed.`);
      const lines = made.preview.operation.outputs;
      const sum = lines.reduce((total, line) => total + BigInt(line.amount), 0n);
      const [payments, paid] = await Promise.all([
        Promise.all(lines.map(line => formatBaseUnits(this.#deps.platform, line.amount))), formatBaseUnits(this.#deps.platform, sum.toString()),
      ]);
      return this.#transaction(made.draft, made.preview, {
        title: `Transfer of ${this.#ticker}`, rootDebit: sum, rows: transferRows(lines, payments, this.#ticker),
        amount: { label: 'TRANSFER AMOUNT', value: paid, symbol: this.#ticker, native: true },
      }, paid);
    }, checkFee);
  }

  prepareOperation(form: OperationForm, checkFee?: FeeCheck): Promise<void> {
    const { wallet, addressCheck } = this.#deps;
    return this.#prepare(JSON.stringify(form), 'memo' in form ? form.memo : '', async ({ link, key, pin }, hold) => {
      if (form.kind === 'name-authorization') {
        const request = requestPermission(this.#deps.platform, form, wallet.address, addressCheck);
        const made = await request.build(link.link, key);
        hold(made.draft);
        request.check(made.preview, pin, link);
        return { kind: 'permission', ...made };
      }
      const request = await requestOperation(this.#deps.platform, form, wallet.address, addressCheck, this.#ticker);
      const { draft, preview } = await request.build(link.link, key);
      hold(draft);
      const details = request.check(preview, pin, link);
      if (form.kind === 'burn') {
        const burned = await formatBaseUnits(this.#deps.platform, details.rootDebit.toString());
        return this.#transaction(draft, preview, { ...details, amount: { label: 'BURN AMOUNT', value: burned, symbol: this.#ticker, native: true } }, burned);
      }
      return this.#transaction(draft, preview, details);
    }, checkFee, form.kind === 'name-authorization');
  }

  /** Prepares a transaction of the host's own (`DraftRequest`); `form` is the one text of everything the holder typed. */
  prepareRequest(form: string, request: DraftRequest): Promise<void> {
    const { wallet } = this.#deps;
    return this.#prepare(form, request.memo, async ({ link, key, pin }, hold) => {
      const made = await request.build(link, key);
      hold(made.draft);
      const problem = previewChainProblem(made.preview, pin, link);
      if (problem) throw new Error(`${problem} Nothing was signed.`);
      if (made.preview.sender !== wallet.address || made.preview.memo !== request.memo.trim()) {
        throw new Error('The preview shows different transaction details. Nothing was signed.');
      }
      const details = request.check(made.preview, made);
      return this.#transaction(made.draft, made.preview, details);
    });
  }

  /** Signs and sends what `prepareRequest` made, when `form` is still the one it was made from. */
  confirmRequest(form: string): Promise<void> {
    return this.#confirm(form);
  }

  /** Leaves the review for the details: the draft is dropped, a new review is needed. */
  async editDetails(): Promise<void> {
    await this.#dropReview(this.#view.review);
    this.#set({ error: '' });
  }

  /** Signs the confirmed draft and sends it, if the form is still the one the preview was made from. */
  confirm(entries: readonly TransferEntry[], memo: string): Promise<void> {
    return this.#confirm(formKey(entries, memo));
  }

  confirmOperation(form: OperationForm): Promise<void> {
    return this.#confirm(JSON.stringify(form));
  }

  #confirm(form: string): Promise<void> {
    return this.#step(async () => {
      const review = this.#view.review;
      if (!review || !this.#link || this.#view.kept) return;
      if (form !== review.form) {
        await this.#dropReview(review);
        this.#set({ error: 'The details changed after the preview. Nothing was signed. Review the transaction again.' });
        return;
      }
      if (review.kind === 'permission') {
        try {
          const permission = await signNamePermission(this.#deps.platform, review.draft, review.preview);
          if (!this.#closed) this.#set({ stage: 'sent', review: null, permission });
        } catch (reason) {
          await this.#dropReview(review);
          this.#set({ error: pqErrorText(reason, 'The name permission could not be signed.', this.#ticker) });
        }
        return;
      }
      if (!this.reminders) return this.#sign(review);
      const started = await this.reminders.sign(form, review.preview.id, () => this.#sign(review));
      if (!started && !this.#closed) await this.#dropReview(review);
    });
  }

  async #sign(review: Extract<Review, { kind: 'transaction' }>): Promise<void> {
    if (this.#closed) return;
    let id: string;
    try {
      // The plugin signs this draft only and reads the signed bytes back: a difference from the preview
      // refuses here (`PreviewMismatch`), and nothing is sent.
      const made = await signDraft(this.#deps.platform, review.draft);
      this.#signed = made.signed;
      id = made.id;
      if (id !== review.preview.id) throw new Error('The signed transaction is not the one that was shown, so it was not sent.');
    } catch (reason) {
      if (this.#signed !== null) { const held = this.#signed; this.#signed = null; await releaseSigned(this.#deps.platform, held); }
      await this.#dropReview(review);
      this.#set({ error: pqErrorText(reason, 'The transaction could not be signed.', this.#ticker) });
      return;
    }
    await this.#send(id, review);
  }

  async #send(id: string, from: TransactionReview): Promise<void> {
    const handle = this.#signed;
    if (handle === null || !this.#link) return;
    const guard = this.reminders;
    const previous = guard ? undefined : this.#pending();
    if (!guard) this.#savePending(id);
    this.#set({ status: 'Sending to the network…' });
    const done = () => {
      if (!guard && this.#pending() === id) this.#savePending(undefined);
      this.#set({ review: null, kept: false, unknown: false, stage: 'sent', sent: { id, address: this.#deps.wallet.address, total: from.shown.total, fee: from.shown.fee, ticker: nativeTicker(from.preview), ...(from.details.after ? { after: from.details.after } : {}) }, txState: { kind: 'waiting' }, watchStopped: false });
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
      done();
    } catch (reason) {
      if (this.#closed) return;
      if (sendWasAdmitted(reason)) {
        // The node already holds this very transaction (in its waiting list or in a block): it was admitted.
        this.#signed = null;
        await releaseSigned(this.#deps.platform, handle);
        done();
      } else {
        const earlier = previous !== undefined || this.#view.unknown || !!guard?.unresolved;
        const unanswered = sendOutcomeUnknown(reason);
        const maybe = earlier || unanswered;
        if (!guard && !unanswered && this.#pending() === id) this.#savePending(previous);
        if (sendNeedsNewDraft(reason)) {
          this.#signed = null;
          await releaseSigned(this.#deps.platform, handle);
          await this.#dropReview(null);
          // A refused nonce can also follow a try that was admitted but went unanswered.
          this.#set({ unknown: maybe, error: keepUncertainty(pqErrorText(reason, 'The network did not take the transaction.', this.#ticker), maybe) });
        } else {
          // Retrying the same signed transaction cannot apply it twice.
          this.#set({ kept: true, unknown: maybe, error: keepUncertainty(pqErrorText(reason, 'The transaction could not be sent.', this.#ticker), earlier) });
        }
      }
    }
  }

  /** Sends the kept signed transaction again. */
  resend(): Promise<void> {
    return this.#step(async () => { const review = this.#view.review; if (review?.kind === 'transaction') await this.#send(review.preview.id, review); });
  }

  /** Drops a kept signed transaction. After an answer that never came nothing is promised. */
  async cancelSend(): Promise<void> {
    if (this.#signed !== null) { const held = this.#signed; this.#signed = null; await releaseSigned(this.#deps.platform, held); }
    const unknown = this.#view.unknown;
    await this.#dropReview(this.#view.review);
    this.#set({ error: unknown ? MAY_HAVE_BEEN_RECEIVED : 'Nothing was sent.' });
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
        if (txState.kind !== 'waiting' && this.#view.txState.kind === 'waiting') void this.reminders?.included(sent.id);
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
