// The wallet's lifecycle over the SDK, without React: the order of calls a wallet must get right
// for an open profile. App.tsx only subscribes to these; a plain-JS wallet page calls them the same
// way.
//
//   1. `connectProfile`: connect, and on first contact pin the node's chain identity before
//      anything is read. A later reset devnet fails with `NetworkMismatch` until the holder
//      approves the new identity (network.ts, `changedIdentity`). `keepConnecting` connects
//      again by itself after any other failure, waiting longer each time.
//   2. `followWallets`: read the wallets now, after every new block and on `refresh`, delivering
//      only the newest read (`newestOnly`), so a slow answer for an earlier block never replaces a
//      newer one. After a failed read or poll, `readWallets` checks the chain identity again
//      before an answer is used, and `identityChecked` is false until it did; `identitySettled`
//      waits for it. `followWallets` makes that check by itself, without waiting for a block, and
//      reads again once it passes.
//   3. `checkKeptSelections`: once per connection, for each kept vote selection whose validators
//      are still exactly the ones the account votes for, report the picks that no longer meet
//      their criteria. Nothing is recast.
//   4. `startInactivityLock`: release every key after a period without input, and when the page
//      goes away.
//
// Portable: steps 1 to 3 and `newestOnly`, with a browser wallet page's own storage for the pin.
// Desktop only: step 4 releases the session keys of keys.ts. In the browser wallet the sandbox
// holds a key for one operation only, and the identity page keeps its own idle lock of the vault;
// the mobile wallet releases the native plugin's keys after each
// signing and when the app goes to the background or locks.

import { IceRootError, type Network } from "@iceroot-network/sdk";
import { anyOpen, lockAll } from "./keys";
import { errorText, isNetworkChanged, openNetwork, type NetworkSetting } from "./network";
import { loadWalletData, safeText, type WalletData, type WalletRef } from "./walletData";
import { readKeptSelection, readSnapshot, stalePicks } from "./voteModes";
import type { VoteSnapshot } from "@iceroot-network/sdk/vote";

/**
 * Step 1. Connects to the profile's network. Without a pinned identity, `pin` stores the one the
 * node serves, and the network is returned only once it is stored: nothing is read from a chain
 * the profile has not pinned. `headers` go with every request (network.ts).
 */
export async function connectProfile(setting: NetworkSetting, pin: (nethash: string, chainId?: string) => Promise<void>, options: { readonly headers?: Readonly<Record<string, string>> } = {}): Promise<Network> {
  const { net, nethash, chainId } = await openNetwork(setting, options);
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
  return !(error instanceof IceRootError && error.code === "NetworkMismatch");
}

/**
 * The wait before the next connect after `failures` failed ones in a row: RECONNECT_FIRST_MS,
 * doubling up to RECONNECT_MAX_MS, and never shorter than the wait of a rate-limited relay that
 * asked for 1 to 60 seconds, the waits the SDK honours (network.ts, `errorText`).
 */
export function reconnectDelay(failures: number, error: unknown): number {
  const backoff = Math.min(RECONNECT_MAX_MS, RECONNECT_FIRST_MS * 2 ** Math.max(0, failures - 1));
  const asked = error instanceof IceRootError && error.code === "RateLimited" ? error.details["retryAfterSeconds"] : undefined;
  return typeof asked === "number" && Number.isInteger(asked) && asked > 0 && asked <= 60 ? Math.max(backoff, asked * 1000) : backoff;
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
  options: { readonly headers?: Readonly<Record<string, string>> } = {},
): () => void {
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pinWhileRunning = (nethash: string, chainId?: string) => (stopped ? Promise.resolve() : chainId === undefined ? pin(nethash) : pin(nethash, chainId));
  const attempt = () => {
    connectProfile(setting, pinWhileRunning, options).then(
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
export async function readWallets(net: Network, refs: readonly WalletRef[], options: { readonly afterWatch?: boolean } = {}): Promise<WalletData> {
  let data: WalletData;
  try {
    data = await loadWalletData(net, refs, options);
  } catch (error) {
    countFailure(net, error);
    throw error;
  }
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
      if (error instanceof IceRootError && error.code === "NetworkMismatch") refuseAll(failures, error);
      throw error;
    }
    failures.checked = covered;
  }
  if (!failures.changed) for (const wait of failures.waiting.splice(0)) wait.pass();
}

/** Wallets followed by `followWallets`. */
export type FollowedWallets = {
  /**
   * Reads the wallets now, as after a new block, such as after a confirmed transaction. Settles
   * once that read was delivered or dropped; a failure goes to the handler as any other.
   */
  readonly refresh: () => Promise<void>;
  /** Nothing more is read, checked or delivered. */
  readonly stop: () => void;
};

/**
 * Step 2. Reads the wallets of `refs` with `readWallets` now, after every new block and on
 * `refresh`, until `stop`. `net.watch` polls the node's height once per block time and reports a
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
export function followWallets(net: Network, refs: readonly WalletRef[], handlers: { readonly onData: (data: WalletData) => void; readonly onError: (message: string, error: unknown) => void }): FollowedWallets {
  const reads = newestOnly();
  let stopped = false;
  // Failures that led to a check since the last answer, for the wait before the next check.
  let failures = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  const answered = (data: WalletData) => {
    failures = 0;
    clearTimeout(next);
    next = undefined;
    handlers.onData(data);
  };
  const failed = (error: unknown, fallback: string) => {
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
  const read = (afterWatch: boolean) => readWallets(net, refs, { afterWatch }).catch((error: unknown) => {
    if (!stopped) failed(error, "Could not read the wallets");
    throw error;
  });
  // At most one read in flight and one waiting. A block event or `refresh` during a read asks for
  // the read after it; every caller settles with the read that covers its call. A read for block
  // events only takes the height the watch's poll has just read (walletData.ts, `loadWalletData`);
  // one that also covers a `refresh` or a check asks the node.
  let running: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  let queuedAfterWatch = true;
  const reload = (afterWatch = false): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (!running) {
      running = reads.run(() => read(afterWatch), answered, () => {}).finally(() => { running = null; });
      return running;
    }
    queuedAfterWatch = queued ? queuedAfterWatch && afterWatch : afterWatch;
    queued ??= running.then(() => { queued = null; return reload(queuedAfterWatch); });
    return queued;
  };
  void reload();
  const unwatch = net.watch({}, (event) => {
    if (event.type === "block") void reload(true);
    if (event.type === "error") {
      countFailure(net, event.error);
      failed(event.error, "Could not read the network");
    }
  });
  return { refresh: () => reload(), stop: () => { stopped = true; clearTimeout(next); reads.stop(); unwatch(); } };
}

/**
 * A wallet whose kept vote selection is checked: its id, name and address, and the text
 * storage.ts keeps.
 */
export type KeptWallet = { readonly id: string; readonly name: string; readonly address: string; readonly selection?: string };

/**
 * Whether two lists name the same validators, in any order. A list that names a validator twice is
 * never the same as another, as with `sameVote` (vote.ts).
 */
export function sameNames(a: readonly string[], b: readonly string[]): boolean {
  const named = new Set(a);
  return named.size === a.length && new Set(b).size === b.length && a.length === b.length && b.every((name) => named.has(name));
}

/**
 * Step 3, without the network: the picks of each wallet's kept selection that no longer meet their
 * criteria in `snapshot`, as sentences that name the wallet, for the wallets whose account votes for
 * exactly the selection's validators (`votes`: the names each account votes for, by wallet id).
 * Chain text is made safe to show.
 */
export function keptSelectionWarnings(wallets: readonly KeptWallet[], snapshot: VoteSnapshot, votes: ReadonlyMap<string, readonly string[]>): { readonly walletId: string; readonly text: string }[] {
  return wallets.flatMap((wallet) => {
    const kept = wallet.selection ? readKeptSelection(wallet.selection) : null;
    // A kept selection speaks for the vote only while the account votes for exactly its names.
    return kept && sameNames(kept.entries.map(entry => entry.validator), votes.get(wallet.id) ?? []) ? stalePicks(kept, snapshot).map((text) => ({ walletId: wallet.id, text: `${wallet.name}: ${safeText(text)}` })) : [];
  });
}

/**
 * Step 3. Reads the account of each wallet that keeps a selection and one fresh vote snapshot,
 * only when a wallet keeps one, and returns the warnings of `keptSelectionWarnings`. Throws the
 * node's error; the vote itself is never changed.
 */
export async function checkKeptSelections(net: Network, wallets: readonly KeptWallet[]): Promise<{ readonly walletId: string; readonly text: string }[]> {
  const keeping = wallets.filter((wallet) => wallet.selection && readKeptSelection(wallet.selection));
  if (keeping.length === 0) return [];
  const votes = new Map(await Promise.all(keeping.map(async wallet => [wallet.id, (await net.accounts.get(wallet.address)).vote.map(entry => entry.validator)] as const)));
  return keptSelectionWarnings(wallets, await readSnapshot(net), votes);
}

/** A running inactivity lock (`startInactivityLock`). */
export type InactivityLock = {
  /**
   * Sets a new period and starts it from now. Releases no key and leaves `lockCount` as it is, so a
   * step that is waiting for a key goes on.
   */
  readonly restart: (afterMs: number) => void;
  /** Stops the timer and the listeners, and releases every key. A later `restart` does nothing. */
  readonly stop: () => void;
};

/**
 * Step 4. Desktop only. Releases every key after `afterMs` without a pointer or key press on
 * `target` (the window), calling `onLocked` with whether any key was open before, so the screens
 * can close what holds a secret and say so, and at once when the page goes away (`pagehide`). A
 * period set with `restart` counts from that call, so a shorter period never waits out the rest of
 * the longer one it replaces.
 */
export function startInactivityLock(target: EventTarget, afterMs: number, onLocked: (keysWereOpen: boolean) => void): InactivityLock {
  let period = afterMs;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const keysWereOpen = anyOpen();
      lockAll();
      onLocked(keysWereOpen);
    }, period);
  };
  reset();
  target.addEventListener("pointerdown", reset);
  target.addEventListener("keydown", reset);
  target.addEventListener("pagehide", lockAll);
  return {
    restart: next => { if (stopped) return; period = next; reset(); },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      target.removeEventListener("pointerdown", reset);
      target.removeEventListener("keydown", reset);
      target.removeEventListener("pagehide", lockAll);
      lockAll();
    },
  };
}
