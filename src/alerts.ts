// Alerts on wallet transfers: which confirmed transfers of a wallet with an alert rule
// (storage.ts, `AlertRule`) the holder is told about, how they are found, and their words.
//
// Found on the wallet reads the lifecycle already makes (lifecycle.ts, `followWallets`): when a
// wallet with a rule reads with another balance or nonce than at its last read, the newest page of
// its history is read (walletData.ts, `historyOf`) and each confirmed transfer not seen before is
// matched against the rule. A delayed first history can already contain payments after monitoring
// began. Use the first checked wallet update as the boundary for that rule. One page holds 25 records:
// when more of a wallet's transfers arrive between two reads, the next pages are read, back to the
// newest transfer already seen (at most `MAX_PAGES` pages). Check again when a changed account has
// no new record or the first page predates that account read. Deliver any matching transfers now,
// then look again at the next wallet read and after the bounded waits in `CATCH_UP_MS`.
//
// History is read only while the connection's chain identity is checked (lifecycle.ts,
// `identityChecked`), and an answer or a failed read is used only once a check covers every
// failure before it (`identitySettled`). A node found serving another chain stops the reader, and
// its answer or failure is dropped.
//
// The direction comes from the record's addresses, not from the history it was read in, so one
// record reads the same for every wallet it touches. A saved name is shown only for an exact
// address match with a wallet or contact of the profile, so a look-alike address never borrows
// one. A memo is never part of an alert: it is the sender's own text.

import type { Network, TxRecord } from "./chainTypes";
import { Amount } from "./amount";
import { InvalidAmount } from "./iceRootErrors";
import { newestOnly } from "./lifecycle";
import { errorText } from "./network";
import type { AlertRule, Contact, WalletReference } from "./storage";
import { accountDetails, recordAsset } from "./heartwoodNetwork";
import { formatAmount, safeText, type WalletData } from "./walletData";

import { nativeTicker } from "./shared/wallet-ops/ticker";
export type Alert = {
  /** The transaction id and the wallet id: one alert per transfer and wallet. */
  readonly key: string;
  readonly walletId: string;
  readonly direction: "incoming" | "outgoing";
  /** Incoming: what the transfer paid this wallet. Outgoing: the transfer's total, fee excluded. */
  readonly units: bigint;
  readonly from: string;
  readonly to: readonly string[];
};
export type AlertTarget = { readonly id: string; readonly address: string; readonly rule: AlertRule };
export type AlertText = { readonly title: string; readonly body: string };
/** An alert as the page and the toast show it: its words, and its words in privacy mode. */
export type ShownAlert = { readonly key: string; readonly walletId: string; readonly text: AlertText; readonly hidden: AlertText; readonly network: string; readonly nethash: string };

/** The chain of `net` in words: its name, else the start of its network hash. */
export function chainLabel(net: Network): string {
  return net.chain.name ?? `chain ${net.chain.nethash.slice(0, 10)}`;
}

/** The in-app list keeps this many alerts, the newest first. */
export const MAX_SHOWN_ALERTS = 100;
/** An amount in privacy mode, as the wallet pages show it. */
const HIDDEN_AMOUNT = "••••";

const COPY = {
  received: "Received",
  sent: "Sent",
  body: (amount: string, from: string, to: readonly string[]) => `${amount} from ${from} to ${to.join(", ")}`,
  privateBody: (walletName: string) => `${walletName}. Open IceRoot for the details.`,
  oneToast: (text: AlertText) => `${text.title}: ${text.body}`,
  manyToast: (count: number) => `${count} new alerts. See Notifications.`,
  noBound: "Enter a minimum, a maximum, or both.",
  minAboveMax: "The minimum is larger than the maximum.",
  tooLarge: "Enter a smaller amount.",
  direction: { incoming: "Incoming", outgoing: "Outgoing", both: "Both" },
  noRule: "No alerts",
};

/** The wallets of a profile that have an alert rule. */
export function alertTargets(wallets: readonly WalletReference[]): AlertTarget[] {
  return wallets.flatMap(wallet => wallet.alerts ? [{ id: wallet.id, address: wallet.address, rule: wallet.alerts }] : []);
}

/**
 * The alert `record` raises for `target`, or null. Only a confirmed transfer counts; bounds are
 * inclusive. A transfer the wallet sends, to itself included, is outgoing with the transfer's total.
 */
export function transferAlert(record: TxRecord, target: AlertTarget): Alert | null {
  if (record.details.kind !== "transfer" || record.block === undefined) return null;
  if (recordAsset(record) !== null) return null;
  const { recipients } = record.details;
  const outgoing = record.sender === target.address;
  const paid = recipients.filter(payment => payment.address === target.address);
  if (!outgoing && paid.length === 0) return null;
  const direction = outgoing ? "outgoing" : "incoming";
  const units = (outgoing ? recipients : paid).reduce((sum, payment) => sum + payment.amount, 0n);
  if (!ruleReports(target.rule, { direction, units })) return null;
  return { key: `${record.id}:${target.id}`, walletId: target.id, direction, units, from: record.sender, to: outgoing ? recipients.map(payment => payment.address) : [target.address] };
}

/** Whether `rule` reports a transfer in this direction of this amount. Both bounds are inclusive. */
export function ruleReports(rule: AlertRule, transfer: { readonly direction: Alert["direction"]; readonly units: bigint }): boolean {
  if (rule.direction !== "both" && rule.direction !== transfer.direction) return false;
  if (rule.minUnits !== undefined && transfer.units < BigInt(rule.minUnits)) return false;
  return rule.maxUnits === undefined || transfer.units <= BigInt(rule.maxUnits);
}

/** The saved name of `address`: a wallet of the profile first, then a contact; exact matches only. */
export function savedName(address: string, wallets: readonly WalletReference[], contacts: readonly Contact[]): string | null {
  return wallets.find(wallet => wallet.address === address)?.name ?? contacts.find(contact => contact.address === address)?.name ?? null;
}

/**
 * An alert in words. Without `privacy`: "Received" or "Sent", the amount with the network's
 * symbol, and where it came from and went, each address in full after its saved name. With
 * `privacy`, as privacy mode hides them in the app: no amount and no address.
 */
export function alertText(alert: Alert, options: { readonly net: Network; readonly walletName: string; readonly nameOf: (address: string) => string | null; readonly privacy: boolean }): AlertText {
  const title = alert.direction === "incoming" ? COPY.received : COPY.sent;
  if (options.privacy) return { title, body: COPY.privateBody(options.walletName) };
  const party = (address: string) => { const name = options.nameOf(address); return name ? `${name} ${safeText(address)}` : safeText(address); };
  return { title, body: COPY.body(formatAmount(options.net, alert.units), party(alert.from), alert.to.map(party)) };
}

/** An alert with both of its texts, so turning privacy mode on later masks it in the list. */
export function shownAlert(alert: Alert, options: { readonly net: Network; readonly walletName: string; readonly nameOf: (address: string) => string | null }): ShownAlert {
  return { key: alert.key, walletId: alert.walletId, text: alertText(alert, { ...options, privacy: false }), hidden: alertText(alert, { ...options, privacy: true }), network: chainLabel(options.net), nethash: options.net.chain.nethash };
}

/** The toast for alerts that arrived together. */
export function alertToast(alerts: readonly ShownAlert[], privacy: boolean): string {
  if (alerts.length !== 1) return COPY.manyToast(alerts.length);
  return COPY.oneToast(privacy ? alerts[0].hidden : alerts[0].text);
}

/**
 * A wallet's rule in one line; in privacy mode its amounts are hidden. Without a connection the
 * token's decimals and symbol are unknown, so only the rule's direction is given.
 */
export function ruleSummary(net: Network | null, rule: AlertRule | undefined, privacy: boolean): string {
  if (!rule) return COPY.noRule;
  const direction = COPY.direction[rule.direction];
  if (!net) return direction;
  const amount = (units: string) => privacy ? HIDDEN_AMOUNT : Amount.format(BigInt(units), net.token.decimals, { grouping: true });
  const symbol = nativeTicker(net);
  if (rule.minUnits !== undefined && rule.maxUnits !== undefined) return `${direction} · ${amount(rule.minUnits)} to ${amount(rule.maxUnits)} ${symbol}`;
  if (rule.minUnits !== undefined) return `${direction} · at least ${amount(rule.minUnits)} ${symbol}`;
  // A stored rule holds at least one bound (storage.ts, `validAlertRule`).
  return `${direction} · up to ${amount(rule.maxUnits ?? "0")} ${symbol}`;
}

/** A bound typed in the network's token, in base units, or undefined for an empty field. Throws with a sentence. */
export function parseBound(net: Network, text: string): bigint | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  let units: bigint;
  try {
    units = Amount.parse(trimmed, net.token.decimals);
  } catch (error) {
    // An amount past what an amount can hold is the same refusal as one past the network's largest.
    if (error instanceof InvalidAmount && error.details["reason"] === "too-large") throw new Error(COPY.tooLarge);
    throw error;
  }
  if (units > net.rules.maxAmount) throw new Error(COPY.tooLarge);
  return units;
}

/** A stored bound as the settings show it: the token's decimal text, without grouping or symbol. */
export function boundText(net: Network, units: string | undefined): string {
  return units === undefined ? "" : Amount.format(BigInt(units), net.token.decimals);
}

/** The rule the settings describe. Throws with a sentence when no bound is set or the minimum is above the maximum. */
export function ruleFrom(net: Network, direction: AlertRule["direction"], minimum: string, maximum: string): AlertRule {
  const min = parseBound(net, minimum);
  const max = parseBound(net, maximum);
  if (min === undefined && max === undefined) throw new Error(COPY.noBound);
  if (min !== undefined && max !== undefined && min > max) throw new Error(COPY.minAboveMax);
  return { direction, ...(min !== undefined ? { minUnits: String(min) } : {}), ...(max !== undefined ? { maxUnits: String(max) } : {}) };
}

/** Keeps no more transaction ids per wallet than this. */
const SEEN_LIMIT = 1_000;
/** The most history pages one read of a wallet follows back to the newest transfer already seen. */
export const MAX_PAGES = 8;
/** The waits, from the read that found nothing new, of the reads made again for an indexer that lags: independent of the wallet's balance and nonce. */
export const CATCH_UP_MS: readonly number[] = [10_000, 30_000, 90_000];
/** A page of a wallet's history, newest first, as `historyOf` reads it. */
export type HistoryPage = { readonly records: readonly TxRecord[]; readonly hasNext: boolean; readonly indexedHeight?: bigint };

/** Whether the connection's chain identity is checked now, and a wait until a check covers every failure so far (lifecycle.ts). */
export type IdentityGate = { readonly checked: () => boolean; readonly settled: () => Promise<void> };
/** The failure of a wallet's newest history read: its sentence, and the wallet whose read failed. */
export type ReadFailure = { readonly message: string; readonly walletId: string };
export type AlertReader = { readonly update: (data: WalletData, targets: readonly AlertTarget[]) => void; readonly stop: () => void };

/** The read-error line of the Notifications page: the failure's sentence and the wallet's name. */
export function readErrorText(failure: ReadFailure, walletName: string): string {
  return `${failure.message} (${walletName})`;
}

/** An identity check refused the connection: the answer or failure is dropped and nothing more is read. */
const REFUSED = Symbol("refused");

/**
 * Follows the wallets with an alert rule across wallet reads: `update` takes each read and the
 * targets as they are then; `read` returns the newest history page of an address. `onError` gets
 * the newest failure while the newest read of at least one followed wallet has failed, and null
 * once none has. A failed read waits for the identity check as an answer does. A wallet that is no
 * longer a target stops counting at once, and a read of it under way is dropped.
 */
export function createAlertReader(read: (address: string, page: number) => Promise<HistoryPage>, gate: IdentityGate, handlers: { readonly onAlerts: (alerts: readonly Alert[]) => void; readonly onError: (failure: ReadFailure | null) => void }): AlertReader {
  type Followed = {
    /** The target as the newest update gave it: its rule applies to what the next answer finds. */
    target: AlertTarget;
    /** Shared tip of the first checked update for this target, independent of when its history answers. */
    readonly startHeight: bigint;
    readonly startState: string;
    /** `balance:nonce` at the last read the seen set stands for. */
    state: string | null;
    /** Preserve the account height that prompted the check even as the chain advances. */
    recheck: { state: string; height: bigint } | null;
    /** The state a history read is under way for, until its answer or failure arrives: the same state is not read again meanwhile. */
    scanning: string | null;
    seen: Set<string> | null;
    /** Keep the starting boundary when a limited or delayed initial scan found no confirmed record. */
    floor: bigint | null;
    /** The block the first answer reached, when that is before the starting block: what lies between them arrives later and is not new. */
    behind: bigint | null;
    /** A delayed lookup to resume at the next checked wallet update, without resetting its budget. */
    retry: { state: string; late: number; height: bigint } | null;
    /** The failure of this wallet's newest read, numbered in the order failures happened. */
    failure: { readonly message: string; readonly order: number } | null;
    readonly reads: ReturnType<typeof newestOnly>;
    /** The wait that reads the history again for a lagging indexer. */
    timer: ReturnType<typeof setTimeout> | null;
  };
  const followed = new Map<string, Followed>();
  let stopped = false;
  let failures = 0;
  let reported: ReadFailure | null = null;
  const report = () => {
    let newest: Followed | null = null;
    for (const entry of followed.values()) if (entry.failure && (!newest?.failure || entry.failure.order > newest.failure.order)) newest = entry;
    const failure = newest?.failure ? { message: newest.failure.message, walletId: newest.target.id } : null;
    if (failure?.message === reported?.message && failure?.walletId === reported?.walletId) return;
    reported = failure;
    handlers.onError(failure);
  };
  const unschedule = (entry: Followed) => { if (entry.timer !== null) { clearTimeout(entry.timer); entry.timer = null; } };
  const stop = () => { stopped = true; for (const entry of followed.values()) { entry.reads.stop(); unschedule(entry); } followed.clear(); };
  function schedule(entry: Followed, state: string, late: number, height: bigint) {
    if (late >= CATCH_UP_MS.length || stopped || followed.get(entry.target.address) !== entry) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (stopped || followed.get(entry.target.address) !== entry) return;
      if (gate.checked()) scan(entry, state, late + 1, height);
      else entry.retry = { state, late: late + 1, height };
    }, CATCH_UP_MS[late]);
  }
  /**
   * Reads the newest history of a followed wallet, page after page back to a transfer already seen, and alerts on
   * each confirmed transfer not seen before. `late` is the number of waits of `CATCH_UP_MS` that came before this
   * read, which is made for a lagging indexer and leaves the wallet's state as it is.
   */
  function scan(entry: Followed, state: string, late: number, height: bigint) {
    entry.retry = null;
    entry.scanning = state;
    void entry.reads.run(async () => {
      const outcome = await readBack(entry).catch((error: unknown) => ({ error }));
      try { await gate.settled(); } catch { throw REFUSED; }
      if ("error" in outcome) throw outcome.error;
      return outcome;
    }, ({ records, limited, indexedHeight }) => {
      entry.scanning = null;
      // Oldest first, so the seen set drops the oldest ids when it is full.
      const confirmed = records.reverse();
      const before = entry.seen;
      const changed = state !== entry.startState;
      if (!before && !confirmed.length && (limited || changed)) entry.floor = entry.startHeight;
      if (!before && indexedHeight !== undefined && indexedHeight < entry.startHeight) entry.behind = indexedHeight;
      // A record after this block, up to the starting block, is from before the start.
      const known = before ? entry.behind : 0n;
      const fresh = confirmed.filter(({ block }) => known === null || block!.height <= known || block!.height > entry.startHeight);
      const seen = before ?? new Set<string>();
      for (const record of confirmed) { seen.delete(record.id); seen.add(record.id); }
      for (const id of seen) { if (seen.size <= SEEN_LIMIT) break; seen.delete(id); }
      entry.seen = seen;
      entry.failure = null;
      const behind = indexedHeight !== undefined && indexedHeight < height;
      const needsMore = (before !== null || changed) && (fresh.length === 0 || behind);
      const checkedTwice = late > 0 || entry.recheck?.state === state;
      if (late === 0) {
        if (!needsMore || checkedTwice) { entry.state = state; entry.recheck = null; }
        else entry.recheck = { state, height };
      }
      report();
      const alerts = fresh.flatMap(record => transferAlert(record, entry.target) ?? []);
      if (alerts.length) handlers.onAlerts(alerts);
      if (needsMore && checkedTwice) schedule(entry, state, late, height);
    }, error => {
      entry.scanning = null;
      if (error === REFUSED) { stop(); return; }
      if (late > 0) {
        entry.retry = { state, late, height };
        schedule(entry, state, late, height);
      }
      entry.failure = { message: errorText(error, "The history could not be read"), order: ++failures };
      report();
    });
  }
  /** The indexer returns newest first. Never surface older rows on the page containing our boundary. */
  async function readBack(entry: Followed) {
    const records: TxRecord[] = [];
    const ids = new Set<string>();
    let indexedHeight: bigint | undefined;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const got = await read(entry.target.address, page);
      // A later page can catch up while we read. It cannot add rows to the first page we already have.
      if (page === 1) indexedHeight = got.indexedHeight;
      for (const record of got.records) {
        if (!record.block) continue;
        if (entry.seen?.has(record.id) || (entry.floor !== null && record.block.height <= entry.floor)) {
          return { records, indexedHeight, limited: false };
        }
        if (ids.has(record.id)) continue;
        ids.add(record.id);
        records.push(record);
      }
      // The first successful read may span several pages of new transfers before it reaches the starting block.
      if (!got.hasNext || (!entry.seen && records.some(record => record.block!.height <= entry.startHeight))) {
        return { records, indexedHeight, limited: false };
      }
    }
    return { records, indexedHeight, limited: true };
  }
  return {
    update(data, targets) {
      if (stopped) return;
      // A wallet whose rule was turned off or removed stops counting, checked or not.
      const wanted = new Map(targets.map(target => [target.address, target]));
      for (const [address, entry] of followed) if (wanted.get(address)?.id !== entry.target.id) {
        entry.reads.stop();
        unschedule(entry);
        followed.delete(address);
      }
      report();
      if (!gate.checked()) return;
      for (const view of data.wallets) {
        if (view.awaitingRefresh) continue;
        const target = wanted.get(view.ref.address);
        if (!target) continue;
        const state = `${view.balance}:${view.info.nonce}`;
        const entry = followed.get(target.address) ?? {
          target, startHeight: data.height, startState: state, state: null, recheck: null, scanning: null,
          seen: null, floor: null, behind: null, retry: null, failure: null, reads: newestOnly(), timer: null,
        };
        entry.target = target;
        followed.set(target.address, entry);
        const retry = entry.retry?.state === state ? entry.retry : null;
        if (entry.seen && entry.state === state && !retry) continue;
        // A read for this very state is still under way: restarting it at every block would drop its answer each time.
        if (entry.scanning === state) continue;
        unschedule(entry);
        const recheck = entry.recheck?.state === state ? entry.recheck : null;
        const height = retry?.height ?? recheck?.height ?? BigInt(accountDetails(view.info)?.height ?? data.height);
        scan(entry, state, retry?.late ?? 0, height);
      }
    },
    stop,
  };
}
