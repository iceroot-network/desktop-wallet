import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import type { Network } from "./chainTypes";
import { heartwoodOf } from "./heartwoodNetwork";
import { lockCount, subscribeLocks } from "./keys";
import { identityChecked } from "./lifecycle";
import type { TransferEntry } from "./pqSend";
import { addressProblem } from "./walletData";
import type { AccountOperations } from "./walletOperations";
import "./transfer-pages.css";

type Resolve = AccountOperations["resolveName"];
type Answer = { address: string; problem: string | null; unavailable?: boolean; previous?: string };
type Addresses = ReadonlyMap<string, Answer>;
type Recipient = Answer & { name: string };
type Move = { name: string; previous: string; current: string };
type NameReview = {
  recipients: Recipient[];
  moves: Move[];
  acknowledged: boolean;
  stale: boolean;
  problem?: string;
};

const NameContext = createContext<{ network: Network | null; holders: Map<string, string> } | null>(null);

/** Comparisons only. Never use a previous lookup as a destination or persist it in the profile. */
export function RecipientSession({ network, profile, children }: { network: Network | null; profile: string; children: ReactNode }) {
  const [generation, setGeneration] = useState(lockCount);
  const session = useMemo(() => ({ network, holders: new Map<string, string>() }), [network, profile, generation]);
  useEffect(() => subscribeLocks(() => {
    session.holders.clear();
    setGeneration(lockCount());
  }), [session]);
  return <NameContext.Provider value={session}>{children}</NameContext.Provider>;
}

function asName(text: string): string {
  // Check ASCII before folding case. Unicode mappings must never turn an unrelated input into a recipient.
  return /^[a-zA-Z]{1,20}$/.test(text) ? text.toLowerCase() : "";
}

// Only timing and in-flight counts are shared. Answers must be read again at each step.
const nameBudgets = new WeakMap<Network | Resolve, { next: number; running: number }>();
const concurrentNames = 4;
const burst = 30;
const spacing = 400; // After the initial burst, allow 150 more starts per minute.

async function readName(network: Network | null, resolve: Resolve, name: string, active: () => boolean) {
  const key = network ?? resolve;
  let budget = nameBudgets.get(key);
  if (!budget) {
    budget = { next: 0, running: 0 };
    nameBudgets.set(key, budget);
  }
  while (active()) {
    const now = performance.now();
    const wait = budget.next - (burst - 1) * spacing - now;
    if (wait <= 0 && budget.running < concurrentNames) {
      budget.next = Math.max(now, budget.next) + spacing;
      budget.running++;
      try { return await resolve(name); }
      finally { budget.running--; }
    }
    await new Promise(done => setTimeout(done, wait > 0 ? Math.ceil(wait) : 50));
  }
}

export function nameCheckNotice(values: readonly string[]) {
  return new Set(values.map(asName).filter(Boolean)).size > burst
    ? "Checking registered names. Large lists can take several minutes. Keep this page open." : "";
}

async function lookup(names: string[], resolve: Resolve | undefined, active: () => boolean, network: Network | null,
  completed?: (name: string, address: string) => void) {
  const answers = new Map<string, Answer>();
  // A transfer can have many recipients. Ask once per distinct name with bounded concurrency.
  let next = 0;
  let unavailable = false;
  async function worker() {
    while (active() && !unavailable && next < names.length) {
      const name = names[next++];
      try {
        const holder = resolve && await readName(network, resolve, name, () => !unavailable && active());
        if (holder === null) answers.set(name, { address: "", problem: `No registered name found for ${name}.` });
        else if (holder) {
          answers.set(name, { address: holder, problem: null });
          if (active()) completed?.(name, holder);
        }
        else throw new Error();
      } catch {
        // Stop queuing work on a failed connection. Other requests may already be in flight.
        unavailable = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(names.length, concurrentNames) }, worker));
  for (const name of names) {
    if (!answers.has(name)) answers.set(name, { address: "", problem: `Could not check ${name}.`, unavailable: true });
  }
  return answers;
}

/** Check an import before touching the form. The form still looks up each name independently. */
export function useImportLookup(resolve: Resolve | undefined, check: AccountOperations["addressCheck"]) {
  const session = useContext(NameContext);
  return async (values: string[], active: () => boolean) => {
    const labels = values.map(asName);
    const answers = await lookup([...new Set(labels.filter(Boolean))], resolve, active, session?.network ?? null);
    if (!active()) return null;
    return values.map((value, index) => {
      const name = labels[index];
      const answer = answers.get(name);
      const address = answer?.address ?? value;
      const problem = answer?.problem ?? check(address);
      // Keep the earlier comparison until the form can display any change to the user.
      if (name && !problem && session && !session.holders.has(name)) session.holders.set(name, address);
      return { address, problem, unavailable: answer?.unavailable };
    });
  };
}

function movesBetween(previous: Recipient[], current: Recipient[]): Move[] {
  const moves = new Map<string, Move>();
  current.forEach(({ name, address }, index) => {
    const before = previous[index];
    if (name && address && before?.address && before.address !== address) {
      moves.set(name, { name, previous: before.address, current: address });
    }
  });
  return [...moves.values()];
}

type NameOptions = {
  editing?: boolean;
  ignoreBlankRows?: boolean;
  history?: Map<string, string>;
  allEntries?: readonly TransferEntry[];
};

export function useRecipientNames(entries: readonly TransferEntry[], resolve?: Resolve, check?: AccountOperations["addressCheck"], options: NameOptions = {}) {
  const session = useContext(NameContext);
  const local = useMemo(() => new Map<string, string>(), [session]);
  const { editing = true, allEntries = entries, history = local } = options;
  const typed = entries.map(row => row.recipient.trim());
  const labels = typed.map(asName);
  const key = [...new Set(labels.filter(Boolean))].join(",");
  const [saved, setSaved] = useState<{ resolve?: Resolve; session: typeof session; answers: Addresses }>({ resolve, session, answers: new Map() });
  const sameConnection = saved.resolve === resolve && saved.session === session;
  const [review, setReview] = useState<NameReview | null>(null);
  // Only this editing pass can reuse answers from a list interrupted by a row change.
  // Both review and confirmation always look up the complete current list.
  const epoch = lockCount();
  const finished = useMemo(() => new Map<string, string>(), [resolve, session, history, editing, epoch]);

  // A comparison can survive a mode or sender switch. It never provides an address for a payment.
  useEffect(() => {
    const retained = new Set(allEntries.map(row => asName(row.recipient.trim())));
    for (const name of history.keys()) if (!retained.has(name)) history.delete(name);
  }, [history, allEntries]);

  // Keep only the names still present on this form and network. An edit invalidates the pending read.
  useEffect(() => {
    if (!editing) return;
    const names = key ? key.split(",") : [];
    const answers = new Map(sameConnection ? saved.answers : []);
    for (const name of answers.keys()) if (!names.includes(name)) answers.delete(name);
    function remember(name: string, answer: Answer) {
      if (!answer.address || check?.(answer.address)) return false;
      const previous = session?.holders.get(name);
      if (previous && previous !== answer.address) answer.previous = previous;
      if (!history.has(name)) history.set(name, previous ?? answer.address);
      session?.holders.set(name, answer.address);
      return true;
    }
    let changed = !sameConnection || answers.size !== saved.answers.size;
    for (const [name, address] of finished) {
      if (!names.includes(name) || answers.has(name)) continue;
      const answer = { address, problem: null };
      if (!remember(name, answer)) continue;
      answers.set(name, answer);
      changed = true;
    }
    finished.clear();
    if (changed) {
      setSaved({ resolve, session, answers });
      return;
    }
    const missing = names.filter(name => !answers.has(name));
    if (!missing.length) return;
    const generation = lockCount();
    let active = true;
    const pending = () => active && generation === lockCount();
    const timer = setTimeout(async () => {
      const found = await lookup(missing, resolve, pending, session?.network ?? null,
        (name, address) => { if (!check?.(address)) finished.set(name, address); });
      if (!pending()) return;
      finished.clear();
      for (const [name, answer] of found) remember(name, answer);
      setSaved({ resolve, session, answers: new Map([...answers, ...found]) });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [key, resolve, saved, editing, history, session, sameConnection, finished]);

  function retry(name: string) {
    const answers = new Map(saved.answers);
    if (answers.get(name)?.unavailable) {
      for (const [other, answer] of answers) if (answer.unavailable) answers.delete(other);
    } else answers.delete(name);
    setSaved({ resolve, session, answers });
  }
  function recipients(answers: Addresses): Recipient[] {
    return typed.map((text, index) => {
      const name = labels[index];
      const answer = name ? answers.get(name) : { address: text, problem: null };
      const address = answer?.address ?? "";
      const problem = address ? check?.(address) : answer?.problem;
      return { name, address, problem: problem ?? null, previous: answer?.previous };
    });
  }
  const rows = recipients(sameConnection ? saved.answers : new Map());
  const payments = (to: Recipient[]) => entries.map(({ amount }, index) => ({ recipient: to[index].address, amount }));
  // Initial distributions may contain fully empty rows. Keep their positions for the form.
  const valid = (row: Recipient, index: number) => (!!row.address && !row.problem) ||
    (!!options.ignoreBlankRows && !typed[index] && !entries[index].amount.trim());
  const ready = rows.every(valid);

  async function fresh(active: () => boolean) {
    const generation = lockCount();
    const pending = () => active() && generation === lockCount();
    const answers = await lookup(key.split(","), resolve, pending, session?.network ?? null);
    if (!pending()) return null;
    const current = recipients(answers);
    for (const row of current) if (row.name && row.address && !row.problem) session?.holders.set(row.name, row.address);
    setSaved({ resolve, session, answers });
    return current;
  }

  // Bind the new draft to the addresses at review. The labels are for display only.
  async function prepare(active: () => boolean) {
    const current = await fresh(active);
    if (!current) return null;
    // Keep comparisons even when a different lookup, a fee change or a draft error interrupts review.
    const before = rows.map((row, index) => {
      if (!row.name) return row;
      const latest = current[index];
      if (latest.address && !latest.problem && row.address !== latest.address) history.set(row.name, row.address);
      return { ...row, address: history.get(row.name) ?? row.address };
    });
    if (!current.every(valid)) return null;
    setReview({ recipients: current, moves: movesBetween(before, current), acknowledged: false, stale: false });
    return payments(current);
  }

  const blocked = !review || review.stale || (!!review.moves.length && !review.acknowledged);
  // This check can only veto the draft. It never supplies a replacement output to the signer.
  async function verify(active: () => boolean) {
    if (!review || blocked) return false;
    const current = await fresh(active);
    if (!current) return false;
    // The review now shows these changes. Retain the previous comparison for names still unavailable.
    for (const row of current) if (row.name && row.address && !row.problem) history.set(row.name, row.address);
    if (current.every((row, index) => valid(row, index) && row.name === review.recipients[index]?.name
      && row.address === review.recipients[index].address) && current.length === review.recipients.length) return true;
    const problem = current.find(row => row.problem)?.problem;
    const moves = movesBetween(review.recipients, current);
    setReview({ ...review, moves, stale: true, problem: problem ?? undefined });
    return false;
  }

  const warning = review && (review.stale || review.moves.length > 0) && <div className="recipient-change">
    <div role="alert">
      {review.problem}
      {review.moves.map(move => <HolderChange key={move.name} {...move} />)}
      {review.stale && <div>Nothing was signed. Choose Edit details and review the recipient again.</div>}
    </div>
    {!review.stale && <label><input type="checkbox" checked={review.acknowledged}
      onChange={event => setReview({ ...review, acknowledged: event.target.checked })} />
      I checked the new {review.moves.length === 1 ? "address" : "addresses"} and want to continue.</label>}
  </div>;

  const listNotice = nameCheckNotice(typed);
  const checking = rows.some(row => row.name && !row.address && !row.problem);
  return { rows, ready, retry, payments: payments(rows), named: !!key, prepare, verify, blocked, warning, reviewed: review?.recipients, listNotice, checking };
}

export type RecipientNames = ReturnType<typeof useRecipientNames>;

function HolderChange({ name, previous, current }: Move) {
  return <div>
    <strong>The registered owner of {name} has changed.</strong>
    <div>Previous address <code>{previous}</code></div>
    <div>New address <code>{current}</code></div>
  </div>;
}

/** A contact or tracked wallet keeps the address displayed at save time, even if the name later moves. */
export function useSavedAddress(net: Network | null, text: string) {
  const id = useId();
  const resolve = useCallback(async (name: string) => {
    const connected = net && heartwoodOf(net);
    if (!net || !connected || !identityChecked(net)) throw new Error("Confirm the network before looking up names.");
    const holder = await connected.reader.resolveName(name, connected.config.hrp);
    if (!identityChecked(net)) throw new Error("Confirm the network before looking up names.");
    return holder;
  }, [net]);
  const names = useRecipientNames([{ recipient: text, amount: "" }], resolve, address => net && addressProblem(net, address));
  const row = names.rows[0];
  return {
    address: row.address,
    blocked: names.named && !names.ready,
    hintId: names.named ? id : undefined,
    hint: names.named && <RecipientHint id={id} row={row} retry={names.retry} />,
  };
}

export function RecipientAddress({ name, address }: { name?: string; address: string }) {
  return name ? <span className="recipient-resolution" dir="ltr"><strong>{name}</strong> → <code>{address}</code></span>
    : <code>{address}</code>;
}

export function RecipientHint({ row, id, number, retry }: {
  row: Recipient; id: string; number?: number; retry: (name: string) => void;
}) {
  if (row.problem) return <p className="flow-error" role="alert" id={id}>
    {number ? `Recipient ${number}: ` : ""}{row.problem}
    {row.name && <> <button type="button" className="text-link" onClick={() => retry(row.name)}>Try again</button></>}
  </p>;
  if (!row.name) return null;
  if (row.previous) return <div className="recipient-change" role="alert" id={id}>
    <HolderChange name={row.name} previous={row.previous} current={row.address} />
  </div>;
  return <small role="status" id={id}>{row.address ? <RecipientAddress name={row.name} address={row.address} /> : "Checking registered name…"}</small>;
}
