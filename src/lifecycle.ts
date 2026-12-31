// The wallet's lifecycle over the SDK, without React: the order of calls a wallet must get right
// for an open profile. App.tsx only subscribes to these; a plain-JS wallet page calls them the same
// way.
//
//   1. `connectProfile`: connect, and on first contact pin the node's chain identity before
//      anything is read. A later reset devnet fails with `NetworkMismatch` until the holder
//      approves the new identity (network.ts, `changedIdentity`). `keepConnecting` connects
//      again by itself after any other failure, waiting longer each time.
//   2. `followWallets`: read the wallets now, on block updates and on `refresh`, delivering
//      only the newest read (`newestOnly`), so a slow answer for an earlier block never replaces a
//      newer one. After a failed read or poll, `readWallets` checks the chain identity again
//      before an answer is used, and `identityChecked` is false until it did; `identitySettled`
//      waits for it. `followWallets` makes that check by itself, without waiting for a block, and
//      reads again once it passes.
//   3. `startInactivityLock`: release every key after a period without input, and when the page
//      goes away.
//
// Portable: steps 1 and 2 and `newestOnly`, with a browser wallet page's own storage for the pin.
// Desktop only: step 3 releases the session keys of keys.ts. In the browser wallet the sandbox
// holds a key for one operation only, and the identity page keeps its own idle lock of the vault;
// the mobile wallet releases the native plugin's keys after each
// signing and when the app goes to the background or locks.

import type { Network } from "./chainTypes";
import { isIceRootError } from "./iceRootErrors";
import { anyOpen, lockAll } from "./keys";
import { errorText, isNetworkChanged, openNetwork, retryAfterOf, type NetworkSetting } from "./network";
import { addressProblem, loadWalletData, WalletReadStopped, type WalletData, type WalletRef } from "./walletData";

/**
 * Step 1. Connects to the profile's network. Without a pinned identity, `pin` stores the one the
 * node serves, and the network is returned only once it is stored: nothing is read from a chain
 * the profile has not pinned.
 */
export async function connectProfile(setting: NetworkSetting, pin: (nethash: string, chainId?: string) => Promise<void>): Promise<Network> {
  const { net, nethash, chainId } = await openNetwork(setting);
  if (setting.nethash === undefined) await (chainId === undefined ? pin(nethash) : pin(nethash, chainId));
  return net;
}

/** The wait before the first connect that follows a failure, and the longest wait between two. */
export const RECONNECT_FIRST_MS = 2_000;
export const RECONNECT_MAX_MS = 30_000;

/**
 * Whether `keepConnecting` connects again after `error`: after anything but a `NetworkMismatch`,
 * whatever its reason. A node that serves another chain than the pinned one waits for the holder:
 * asked again by itself, it could show other identities while the holder reviews the new one
 * (network.ts, `changedIdentity`), and a relay of another chain would be read unattended.
 */
export function retriesConnect(error: unknown): boolean {
  return !(isIceRootError(error) && error.code === "NetworkMismatch");
}

/**
 * The wait before the next connect after `failures` failed ones in a row: RECONNECT_FIRST_MS,
 * doubling up to RECONNECT_MAX_MS, and never shorter than the wait of a rate-limited relay that
 * asked for 1 to 60 seconds, the waits the SDK honours (network.ts, `errorText`).
 */
export function reconnectDelay(failures: number, error: unknown): number {
  const backoff = Math.min(RECONNECT_MAX_MS, RECONNECT_FIRST_MS * 2 ** Math.max(0, failures - 1));
  const asked = retryAfterOf(error);
  return asked === undefined ? backoff : Math.max(backoff, asked * 1000);
}

/**
 * Step 1, kept up: `connectProfile` until it returns. After a failure that `retriesConnect`
 * accepts it connects again after `reconnectDelay`; after any other it stops. One connect runs at
 * a time. Once the returned function is called, nothing more is pinned or reported and no connect
 * follows. A failed connect pins nothing: `connectProfile` pins only an identity a node served.
 */
export function keepConnecting(
  setting: NetworkSetting,
  pin: (nethash: string, chainId?: string) => Promise<void>,
  handlers: { readonly onConnected: (net: Network) => void; readonly onFailed: (error: unknown, retrying: boolean) => void },
): () => void {
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pinWhileRunning = (nethash: string, chainId?: string) => (stopped ? Promise.resolve() : chainId === undefined ? pin(nethash) : pin(nethash, chainId));
  const attempt = () => {
    connectProfile(setting, pinWhileRunning).then(
      (net) => { if (!stopped) handlers.onConnected(net); },
      (error: unknown) => {
        if (stopped) return;
        failures += 1;
        const retrying = retriesConnect(error);
        handlers.onFailed(error, retrying);
        if (retrying) timer = setTimeout(attempt, reconnectDelay(failures, error));
      },
    );
  };
  attempt();
  return () => { stopped = true; clearTimeout(timer); };
}

/**
 * A guard for repeated reads of the same thing: only the newest read's answer is delivered, and
 * nothing after `stop`. Without it, a read started at block 10 that answers after the read of
 * block 11 would show older balances as current. `run` settles once its read was delivered or
 * dropped.
 */
export function newestOnly() {
  let newest = 0;
  let stopped = false;
  return {
    run<T>(read: () => Promise<T>, onValue: (value: T) => void, onError: (error: unknown) => void): Promise<void> {
      const ticket = ++newest;
      return read().then(
        (value) => { if (!stopped && ticket === newest) onValue(value); },
        (error: unknown) => { if (!stopped && ticket === newest) onError(error); },
      );
    },
    stop(): void { stopped = true; },
  };
}

/**
 * Per connection: its failed reads and polls so far, how many of them an identity check covers,
 * the refusal of a node found serving another chain or refused by a check with `NetworkMismatch`,
 * and the waits of `identitySettled`.
 */
type ReadFailures = {
  failed: number;
  checked: number;
  changed?: { readonly error: unknown };
  readonly waiting: { readonly pass: () => void; readonly refuse: (error: unknown) => void }[];
};
const readFailures = new WeakMap<Network, ReadFailures>();

function failuresOf(net: Network): ReadFailures {
  let failures = readFailures.get(net);
  if (!failures) { failures = { failed: 0, checked: 0, waiting: [] }; readFailures.set(net, failures); }
  return failures;
}

/** Counts a failed read or poll of `net`; one that found another chain refuses as a check does. */
function countFailure(net: Network, error: unknown): void {
  const failures = failuresOf(net);
  failures.failed += 1;
  if (isNetworkChanged(error)) refuseAll(failures, error);
}

/**
 * Ends every wait of `identitySettled` on a connection whose node serves another chain, or whose
 * identity check was refused with `NetworkMismatch`, and every later one.
 */
function refuseAll(failures: ReadFailures, error: unknown): void {
  failures.changed = { error };
  for (const wait of failures.waiting.splice(0)) wait.refuse(error);
}

/**
 * Whether an identity check covers every failed read and poll of `net` so far (`readWallets`).
 * False from a failure until the node's configuration was read again, and while that read fails:
 * until then nothing should be read from or signed through `net`.
 */
export function identityChecked(net: Network): boolean {
  const failures = failuresOf(net);
  return failures.checked >= failures.failed;
}

/**
 * Settles once `identityChecked(net)` holds: at once when it does, otherwise when a check covers
 * every failed read and poll so far. Refuses with the node's error once a read or poll finds that
 * the node serves another chain (network.ts, `isNetworkChanged`), or a check is refused with
 * `NetworkMismatch` whatever its reason, and at once after that. An outcome read through `net`
 * while it is unchecked, such as a submitted transaction's, is shown only once this settles, and
 * never after a refusal.
 */
export function identitySettled(net: Network): Promise<void> {
  const failures = failuresOf(net);
  if (failures.changed) return Promise.reject(failures.changed.error);
  if (failures.checked >= failures.failed) return Promise.resolve();
  return new Promise((pass, refuse) => { failures.waiting.push({ pass, refuse }); });
}

/**
 * Step 2's read: the wallets of `refs` (walletData.ts, `loadWalletData`). The SDK checks a relay's
 * chain identity only before its first answer, so a devnet reset behind the same relay would be
 * read as the pinned chain. After a failed read or poll of `net`, including one during this read,
 * its answer is therefore returned only once `net.node.configuration()` has read the node's
 * configuration again, which refuses a node that now serves another chain with `NetworkMismatch`
 * (network.ts, `changedIdentity`). Reads with no failure before them ask nothing more.
 */
export async function readWallets(net: Network, refs: readonly WalletRef[], options: { readonly afterWatch?: boolean; readonly stopped?: () => boolean } = {}): Promise<WalletData> {
  let data: WalletData;
  try {
    data = await loadWalletData(net, refs, {
      ...options,
      onDirectoryError: error => countFailure(net, error),
    });
  } catch (error) {
    if (!(error instanceof WalletReadStopped)) countFailure(net, error);
    throw error;
  }
  if (options.stopped?.()) throw new WalletReadStopped();
  await checkIdentity(net);
  return data;
}

/**
 * Reads the node's configuration again (`net.node.configuration()`) until a read covers every
 * failed read and poll of `net` so far; it refuses a node that now serves another chain with
 * `NetworkMismatch`. Asks nothing when no read or poll failed since the last check. Ends the waits
 * of `identitySettled` once it passes or fails with `NetworkMismatch`, whatever its reason.
 */
async function checkIdentity(net: Network): Promise<void> {
  const failures = failuresOf(net);
  while (failures.checked < failures.failed) {
    const covered = failures.failed;
    try {
      await net.node.configuration();
    } catch (error) {
      // Refused on the error code, whatever the reason: once a check is refused with
      // `NetworkMismatch`, an outcome read through `net` meanwhile is unknown.
      if (isIceRootError(error) && error.code === "NetworkMismatch") refuseAll(failures, error);
      throw error;
    }
    failures.checked = covered;
  }
  if (!failures.changed) for (const wait of failures.waiting.splice(0)) wait.pass();
}

/** Wallets followed by `followWallets`. */
export type FollowedWallets = {
  /**
   * Manual refresh reads all wallets now. After a transaction, give its watched address
   * priority if the other accounts would have to wait for the next poll.
   */
  readonly refresh: (changedAddress?: string) => Promise<void>;
  /** Nothing more is read, checked or delivered. */
  readonly stop: () => void;
};

/** Reserve room for status polls and other reads within the default relay allowance.
 * One directory page and two requests per distinct account are the usual refresh cost.
 * The actual service limits may differ. Pace boundary cases to leave room for payments.
 */
function automaticInterval(net: Network, refs: readonly WalletRef[]): number {
  const unique = new Set(refs.map(ref => ref.address));
  const count = [...unique].filter(address => !addressProblem(net, address)).length;
  const polls = Math.ceil(60 / Math.max(1, net.configuration.blockTime));
  // Leave at least twenty requests for other pages.
  const allowance = 300 - polls - 20;
  const reads = Math.max(1, Math.floor(allowance / (2 * count + 1)));
  return reads > polls ? 0 : Math.ceil(60_000 / reads);
}

/**
 * Step 2. Reads the wallets of `refs` with `readWallets` now, on blocks and on `refresh`.
 * A large profile combines blocks until its next automatic read. Manual reads and the
 * paying account do not wait. `net.watch` polls the node's height once per block time and reports a
 * block only when the height moved; a failed poll is an error event and the watch goes on. On an
 * error the handler gets a sentence and the error itself, which tells a node that did not answer
 * from any other failure (network.ts, `isNodeFailure`) and from a node that now serves another
 * chain (network.ts, `isNetworkChanged`), and the pages must stop showing the last data: it is no
 * longer current. No read starts while one runs: blocks and `refresh` calls during a read are
 * covered by one more read after it, and such a `refresh` settles with that read.
 *
 * A node that comes back at the height it had, or a devnet reset that starts again lower, reports
 * no block for a while. So after a failed read or poll the chain identity is checked again by
 * itself (`checkIdentity`), without waiting for a block: after `reconnectDelay`, one check at a
 * time, each wait longer while they fail and never shorter than a rate-limited relay asked. Once a
 * check passes the wallets are read at once; a node that serves another chain is reported, and
 * nothing more is asked of it, since the holder decides (`retriesConnect`). With no failed read or
 * poll, nothing more is asked.
 */
export function followWallets(net: Network, refs: readonly WalletRef[], handlers: {
  readonly onData: (data: WalletData) => void;
  readonly onError: (message: string, error: unknown) => void;
  readonly onSync?: (height: bigint, synced: boolean | null) => void;
  /** The watch saw a new block. The read for it can start later (`automaticInterval`). */
  readonly onBlock?: (height: bigint, synced: boolean | null) => void;
}): FollowedWallets {
  const reads = newestOnly();
  const interval = automaticInterval(net, refs);
  let latest: WalletData | undefined;
  let lastStart = -Infinity;
  let automatic: ReturnType<typeof setTimeout> | undefined;
  const cancelAutomatic = () => { clearTimeout(automatic); automatic = undefined; };
  let stopped = false;
  // Failures that led to a check since the last answer, for the wait before the next check.
  let failures = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  let syncDuringRead: { height: bigint; synced: boolean | null } | undefined;
  const answered = (data: WalletData) => {
    failures = 0;
    clearTimeout(next);
    next = undefined;
    // A poll can finish while accounts are loading. Only carry its flag into the same
    // height, and only if a later status read has not superseded it.
    const notice = syncDuringRead;
    const newer = notice?.height === data.height && net.height === data.height && net.synced === notice.synced;
    latest = newer ? { ...data, synced: notice.synced } : data;
    handlers.onData(latest);
  };
  const failed = (error: unknown, fallback: string) => {
    latest = undefined;
    cancelAutomatic();
    handlers.onError(errorText(error, fallback), error);
    if (!retriesConnect(error)) {
      clearTimeout(next);
      next = undefined;
      return;
    }
    if (stopped || checking || next !== undefined) return;
    failures += 1;
    next = setTimeout(check, reconnectDelay(failures, error));
  };
  const check = () => {
    next = undefined;
    checking = true;
    checkIdentity(net).then(
      () => { checking = false; if (!stopped) reload(); },
      (error: unknown) => { checking = false; if (!stopped) failed(error, "Could not read the network"); },
    );
  };
  // A failure is reported as the read fails. No read starts while one runs, so none is superseded.
  const read = (accounts: readonly WalletRef[], afterWatch: boolean) => readWallets(net, accounts, { afterWatch, stopped: () => stopped }).catch((error: unknown) => {
    if (!stopped) failed(error, "Could not read the wallets");
    throw error;
  });
  // At most one read in flight and one waiting. A block event or `refresh` during a read asks for
  // the read after it; every caller settles with the read that covers its call. A read for block
  // events only takes the height the watch's poll has just read (walletData.ts, `loadWalletData`);
  // one that also covers a `refresh` or a check asks the node.
  let running: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  type Request = "all" | "block" | ReadonlySet<string>;
  let waiting: Request = "block";
  const reload = (request: Request = "all"): Promise<void> => {
    if (stopped) return Promise.resolve();
    const remaining = Math.ceil(lastStart + interval - performance.now());
    if (interval > 0 && remaining > 0 && request === "block") {
      automatic ??= setTimeout(() => { automatic = undefined; void reload("block"); }, remaining);
      return Promise.resolve();
    }
    if (running) {
      if (!queued || request === "all" || waiting === "block") waiting = request;
      else if (waiting !== "all" && request !== "block") waiting = new Set([...waiting, ...request]);
      queued ??= running.then(() => { queued = null; return reload(waiting); });
      return queued;
    }
    syncDuringRead = undefined;
    if (typeof request !== "string" && interval > 0 && remaining > 0 && latest) {
      const priority = refs.filter(ref => request.has(ref.address));
      const previous = latest;
      // Keep the original deadline even without a block. Ask for status at that point.
      cancelAutomatic();
      automatic = setTimeout(() => { automatic = undefined; void reload(); }, remaining);
      running = reads.run(() => read(priority, false), fresh => {
        if (latest !== previous) return;
        if (fresh.height < previous.height) {
          void reload();
          return;
        }
        const updated = new Map(fresh.wallets.map(row => [row.ref.id, row]));
        const wallets = previous.wallets.map(row => updated.get(row.ref.id) ?? { ...row, awaitingRefresh: true as const });
        answered({ ...fresh, wallets, unreadable: previous.unreadable });
      }, () => {}).finally(() => { running = null; });
    } else {
      cancelAutomatic();
      lastStart = performance.now();
      running = reads.run(() => read(refs, request === "block"), answered, () => {}).finally(() => { running = null; });
    }
    return running;
  };
  void reload();
  const unwatch = net.watch({}, (event) => {
    if (stopped) return;
    if (event.type === "block") {
      handlers.onBlock?.(event.block.height, net.synced ?? null);
      void reload("block");
    }
    if (event.type === "sync") {
      if (running) syncDuringRead = event;
      handlers.onSync?.(event.height, event.synced);
    }
    if (event.type === "error") {
      countFailure(net, event.error);
      failed(event.error, "Could not read the network");
    }
  });
  const refresh = (address?: string) => {
    if (address === undefined) return reload();
    if (!refs.some(ref => ref.address === address) || addressProblem(net, address)) return Promise.resolve();
    return reload(new Set([address]));
  };
  return { refresh, stop: () => {
    stopped = true;
    cancelAutomatic();
    clearTimeout(next);
    reads.stop();
    unwatch();
  } };
}

export type LockReason = "idle" | "system" | "pagehide";

export type InactivityLock = {
  /** Null turns off only the inactivity timer. */
  readonly restart: (afterMs: number | null) => void;
  readonly systemLock: () => void;
  readonly stop: () => void;
};

/** End the session on page exit or a native lock regardless of the selected idle period. */
export function startInactivityLock(
  target: EventTarget,
  afterMs: number | null,
  onLocked: (keysWereOpen: boolean, reason: LockReason) => void,
): InactivityLock {
  let period = afterMs;
  let deadline: number | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function lock(reason: LockReason) {
    if (stopped) return;
    clearTimeout(timer);
    deadline = null;
    const keysWereOpen = anyOpen();
    lockAll();
    onLocked(keysWereOpen, reason);
  }
  const reset = () => {
    clearTimeout(timer);
    deadline = period === null ? null : Date.now() + period;
    if (period !== null) timer = setTimeout(() => lock("idle"), period);
  };
  // Timers can pause while the device sleeps. Never let the first press
  // after waking silently renew an expired session.
  const checkDeadline = () => {
    if (deadline === null || Date.now() < deadline) return false;
    lock("idle");
    return true;
  };
  const input = () => { if (!checkDeadline()) reset(); };
  const hide = () => lock("pagehide");
  reset();
  target.addEventListener("pointerdown", input);
  target.addEventListener("keydown", input);
  target.addEventListener("pagehide", hide);
  target.addEventListener("focus", checkDeadline);
  target.addEventListener("visibilitychange", checkDeadline);
  return {
    restart: next => { if (stopped) return; period = next; reset(); },
    systemLock: () => lock("system"),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      target.removeEventListener("pointerdown", input);
      target.removeEventListener("keydown", input);
      target.removeEventListener("pagehide", hide);
      target.removeEventListener("focus", checkDeadline);
      target.removeEventListener("visibilitychange", checkDeadline);
      lockAll();
    },
  };
}
