import { PqError } from "./shared/wallet-ops/errors";
import { lateRefusalDetail } from "./pqSentences";
import { sendWasAdmitted, type TrustedChain } from "./shared/wallet-ops/pqSend";
import type { ReminderSnapshot, ReminderStore } from "./reminderStore";
import type { EarlierStatus } from "./reminderHistory";

type Sender = TrustedChain & { readonly sender: string; readonly profileId: string };
type Check = (ids: readonly string[], older: boolean, current: () => boolean) => Promise<readonly EarlierStatus[]>;
type Submit = () => Promise<{ readonly id: string }>;
type Phase = "idle" | "loading" | "unchecked" | "checking" | "checked" | "busy" | "read-error" | "write-error" | "update-error";
export type EarlierResult = Omit<EarlierStatus, "id"> & { readonly id: string | null; readonly height?: number };
export type ReminderView = {
  readonly phase: Phase;
  readonly rows: readonly EarlierResult[];
  readonly canContinue: boolean;
  readonly canReadOlder: boolean;
};

const empty: ReminderView = { phase: "idle", rows: [], canContinue: false, canReadOlder: false };
type Account = { readonly owners: Map<string, Set<string>>; generation: number; submitting?: symbol };
const accounts = new Map<string, Account>();

function accountFor(key: string) {
  let account = accounts.get(key);
  if (!account) {
    account = { owners: new Map(), generation: 0 };
    accounts.set(key, account);
  }
  return account;
}

/** A successful reset clears all in-process hints. Removing one wallet keeps its hints. */
export function forgetReminders(profileId?: string) {
  if (profileId === undefined) accounts.clear();
  else for (const account of accounts.values()) account.owners.delete(profileId);
}

// A second profile holding this sender keeps the in-session warning. It gets
// neither an ID for display nor permission to update the first profile's vault.
function remember(account: Account, owner: string, snapshot: ReminderSnapshot) {
  if (snapshot.ids.length) account.owners.set(owner, new Set(snapshot.ids));
  else account.owners.delete(owner);
}
function outstanding(account: Account, saved: ReminderSnapshot) {
  const ids = [...new Set([...saved.ids, ...Array.from(account.owners.values()).flatMap(values => [...values])])].sort();
  return { saved, ids, stamp: JSON.stringify([saved.revision, ids]) };
}
type Outstanding = ReturnType<typeof outstanding>;

export class TransactionReminders {
  readonly #account: Account;
  readonly #key: string;
  readonly #owner: string;
  readonly #store: ReminderStore;
  readonly #check: Check;
  readonly #resetHistory: () => void;
  readonly #lateRefusal?: (detail: string) => void;
  #view = empty;
  #epoch = 0;
  #checking = false;
  #checked?: string;
  #permission?: { form: string; stamp: string };
  #displayed?: string;
  #edits = 0;
  #review?: { form: string; stamp: string };
  #attempt?: { id: string; epoch: number; before: Outstanding };
  #retry?: string;
  #listeners = new Set<() => void>();

  constructor(sender: Sender, store: ReminderStore, check: Check, resetHistory: () => void = () => {},
    lateRefusal?: (detail: string) => void) {
    this.#owner = sender.profileId;
    this.#key = JSON.stringify([sender.chainId, sender.genesisHash, sender.sender]);
    this.#account = accountFor(this.#key);
    this.#store = store;
    this.#check = check;
    this.#resetHistory = resetHistory;
    this.#lateRefusal = lateRefusal;
  }

  get view() { return this.#view; }
  get unresolved() { return this.#account.owners.size > 0; }
  subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => { this.#listeners.delete(notify); };
  };

  #show(phase: Phase, rows: readonly EarlierResult[] = []) {
    this.#view = {
      phase, rows,
      canContinue: phase === "checked" && rows.length > 0 && rows.every(row => row.kind === "missing"),
      canReadOlder: phase === "checked" && rows.some(row => row.kind === "incomplete"),
    };
    for (const notify of this.#listeners) notify();
  }

  #active(epoch: number) {
    return epoch === this.#epoch && this.#store.current() && this.#account === accounts.get(this.#key);
  }

  /** The same form, vault session and account, also while the network is not confirmed after a failed read. */
  #held(epoch: number) {
    return epoch === this.#epoch && (this.#store.open ?? this.#store.current)() && this.#account === accounts.get(this.#key);
  }

  invalidate() {
    this.#epoch++;
    this.#checked = this.#permission = this.#review = this.#retry = undefined;
    this.#resetHistory();
    this.#show(this.unresolved ? "unchecked" : "idle");
  }

  /** The displayed form may include names that resolve to an address before drafting. */
  formChanged(key: string) {
    if (this.#displayed !== undefined && key !== this.#displayed) {
      this.#edits++;
      this.#permission = this.#review = undefined;
    }
    this.#displayed = key;
  }

  /** Only an explicit action after a complete check arms one new review. */
  acknowledge(form: string) {
    if (!this.#view.canContinue || !this.#checked) return false;
    if (this.#displayed !== undefined && form !== this.#displayed) return false;
    this.#permission = { form, stamp: this.#checked };
    return true;
  }

  async #read(epoch: number) {
    if (!this.#active(epoch)) return;
    const { submitting, generation } = this.#account;
    const saved = await this.#store.list();
    if (!this.#active(epoch) || submitting !== this.#account.submitting || generation !== this.#account.generation) return;
    remember(this.#account, this.#owner, saved);
    return outstanding(this.#account, saved);
  }

  /** Restore a warning without a network request, draft or submission. */
  async open() {
    const epoch = ++this.#epoch;
    this.#checked = this.#permission = this.#review = this.#retry = undefined;
    this.#resetHistory();
    this.#show("loading");
    try {
      const current = await this.#read(epoch);
      if (current && this.#active(epoch)) this.#show(current.ids.length ? "unchecked" : "idle");
      else if (this.#epoch === epoch) this.#show("read-error");
    } catch {
      if (this.#epoch === epoch) this.#show("read-error");
    }
  }

  async #inspect(older: boolean, token?: symbol): Promise<Outstanding | undefined> {
    const epoch = this.#epoch;
    const generation = this.#account.generation;
    const live = () => this.#active(epoch) && this.#account.submitting === token && generation === this.#account.generation;
    if (this.#checking || this.#view.phase === "loading") return;
    if (!live()) {
      this.#show(this.#account.submitting ? "busy" : "read-error");
      return;
    }
    this.#checking = true;
    this.#checked = undefined;
    this.#show("checking");
    try {
      const before = await this.#read(epoch);
      if (!live() || !before) throw new Error();
      if (!before.ids.length) {
        this.#show("idle");
        return before;
      }
      const results = await this.#check(before.ids, older, live);
      if (!live() || results.length !== before.ids.length || results.some((item, i) => item.id !== before.ids[i])) throw new Error();
      const latest = await this.#read(epoch);
      if (!live() || latest?.stamp !== before.stamp) throw new Error();
      const rows = results.map(item => ({ ...item, id: before.saved.ids.includes(item.id) ? item.id : null }));
      let saved = before.saved;
      for (const item of results) {
        if (item.kind !== "included") continue;
        if (!Number.isSafeInteger(item.height) || item.height < 1 || !live()) throw new Error();
        if (saved.ids.includes(item.id)) {
          try {
            saved = await this.#store.resolve(saved, item.id);
          } catch {
            if (live()) this.#show("update-error", rows);
            return;
          }
          if (!live()) throw new Error();
        }
        if (this.#retry === item.id) this.#retry = undefined;
        for (const [owner, ids] of this.#account.owners) {
          ids.delete(item.id);
          if (!ids.size) this.#account.owners.delete(owner);
        }
      }
      this.#show("checked", rows);
      if (this.#view.canContinue) {
        this.#checked = before.stamp;
        return before;
      }
    } catch {
      if (epoch === this.#epoch) this.#show("read-error");
    } finally {
      this.#checking = false;
    }
  }

  async checkAgain(older = false) {
    if (this.#checking || (older && !this.#view.canReadOlder)) return;
    this.#permission = this.#review = undefined;
    await this.#inspect(older);
  }

  async review(form: string) {
    const epoch = this.#epoch;
    const edits = this.#edits;
    const permission = this.#permission;
    this.#permission = this.#review = this.#retry = undefined;
    const result = await this.#inspect(false);
    if (!result || !this.#active(epoch) || edits !== this.#edits) return false;
    if (result.ids.length || permission) {
      if (!permission || result.stamp !== permission.stamp || permission.form !== (this.#displayed ?? form)) return false;
    }
    this.#review = { form, stamp: result.stamp };
    return true;
  }

  /** Hold the same account across the final check, signing and the network call. */
  async #exclusive(run: (token: symbol) => Promise<boolean>) {
    if (this.#account.submitting) {
      this.#show("busy");
      return false;
    }
    const token = Symbol();
    this.#account.generation++;
    this.#account.submitting = token;
    try {
      return await run(token);
    } finally {
      if (this.#account.submitting === token) this.#account.submitting = undefined;
    }
  }

  async sign(form: string, id: string, signAndSend: () => Promise<void>) {
    const edits = this.#edits;
    const reviewed = this.#review;
    this.#review = this.#retry = undefined;
    if (!reviewed || reviewed.form !== form || !/^[a-f0-9]{64}$/.test(id)) {
      this.#show("read-error");
      return false;
    }
    return this.#exclusive(async token => {
      const epoch = this.#epoch;
      const before = await this.#inspect(false, token);
      if (!before || !this.#active(epoch)) return false;
      if (before.stamp !== reviewed.stamp || edits !== this.#edits) {
        if (this.#view.phase === "idle") this.#show("read-error");
        return false;
      }
      this.#attempt = { id, before, epoch };
      try {
        await signAndSend();
        return true;
      } finally {
        this.#attempt = undefined;
      }
    });
  }

  /** The caller has checked the signed ID against the displayed draft. */
  async submit(id: string, network: Submit) {
    const attempt = this.#attempt;
    if (!attempt || attempt.id !== id) return false;
    this.#attempt = undefined;
    return this.#send(attempt, network, false);
  }

  /** False means that there is nothing to repeat. If the request could not start, this throws and the caller keeps the transaction. */
  async retry(id: string, network: Submit) {
    if (id !== this.#retry) return false;
    const epoch = this.#epoch;
    const sent = await this.#exclusive(async () => {
      let before: Outstanding | undefined;
      try {
        before = await this.#read(epoch);
      } catch {
        if (this.#active(epoch)) this.#show("read-error");
        return false;
      }
      if (!before || !this.#active(epoch) || id !== this.#retry) return false;
      return this.#send({ id, before, epoch }, network, true);
    });
    if (sent || id !== this.#retry || !this.#held(epoch)) return sent;
    throw new Error("Could not send the transaction again. Check the connection and try again.");
  }

  async #send(attempt: { id: string; epoch: number; before: Outstanding }, network: Submit, retry: boolean) {
    const { id, before, epoch } = attempt;
    if (!this.#active(epoch)) return false;
    let saved: ReminderSnapshot;
    try {
      const result = await this.#store.record(before.saved, id);
      saved = result.snapshot;
      if (!this.#active(epoch)) return this.#unsent(before, saved, id);
      if (!saved.ids.includes(id) || result.existed !== before.saved.ids.includes(id)) throw new Error();
      remember(this.#account, this.#owner, saved);
    } catch {
      if (this.#active(epoch)) this.#show("write-error");
      return false;
    }
    this.#retry = this.#checked = undefined;
    this.#show("unchecked");
    if (!this.#active(epoch)) return this.#unsent(before, saved, id);
    try {
      const reply = await network();
      if (reply?.id !== id) throw new PqError("BadResponse", "Could not verify the earlier transaction. Check again before continuing.");
      return true;
    } catch (error) {
      if (sendWasAdmitted(error)) throw error;
      if (this.#held(epoch)) this.#retry = id;
      // A negative reply to a retry says nothing about the first request.
      const refusal = !retry && !before.ids.includes(id) && error instanceof PqError && error.code === "NotSent" &&
        typeof error.details.refusal === "string" ? error.details.refusal : "";
      if (refusal && this.#active(epoch)) {
        try {
          const after = await this.#store.resolve(saved, id);
          if (this.#active(epoch)) {
            remember(this.#account, this.#owner, after);
            this.#show(this.unresolved ? "unchecked" : "idle");
          }
        } catch {
          if (this.#active(epoch)) this.#show("update-error");
        }
      }
      // Navigation may close the form while waiting for the reply or for the saved status to update.
      if (refusal && epoch !== this.#epoch && this.#store.current() && this.#account === accounts.get(this.#key)) {
        this.#lateRefusal?.(lateRefusalDetail(refusal));
      }
      throw error;
    }
  }

  /** The request never started: take its new record back. A record of an earlier request, of any profile, stays. */
  async #unsent(before: Outstanding, saved: ReminderSnapshot, id: string) {
    const epoch = this.#epoch;
    if (before.ids.includes(id) || !saved.ids.includes(id) || !this.#held(epoch)) return false;
    try {
      const after = await this.#store.resolve(saved, id);
      if (!this.#held(epoch)) return false;
      remember(this.#account, this.#owner, after);
      this.#show(this.unresolved ? "unchecked" : "idle");
    } catch {
      if (this.#held(epoch)) this.#show("update-error");
    }
    return false;
  }

  /** A result watcher can request a fresh check. Its display label alone is insufficient. */
  async included(id: string) {
    const epoch = this.#epoch;
    const generation = this.#account.generation;
    const current = () => this.#active(epoch) && !this.#account.submitting && this.#account.generation === generation;
    if (!current() || this.#checking) return;
    try {
      const before = await this.#read(epoch);
      if (!before?.saved.ids.includes(id) || !current()) return;
      const results = await this.#check([id], false, current);
      const item = results[0];
      if (!current() || results.length !== 1 || item?.id !== id || item.kind !== "included" ||
          !Number.isSafeInteger(item.height) || item.height < 1) return;
      const after = await this.#store.resolve(before.saved, id);
      if (current()) {
        remember(this.#account, this.#owner, after);
        if (this.#retry === id) this.#retry = undefined;
        this.#show(this.unresolved ? "unchecked" : "idle");
      }
    } catch {
      if (current()) this.#show("update-error");
    }
  }
}
