// The wallet's lifecycle over the SDK, without React: the order of calls a wallet must get right
// for an open profile. App.tsx only subscribes to these; a plain-JS wallet page calls them the same
// way.
//
//   1. `connectProfile`: connect, and on first contact pin the node's chain identity before
//      anything is read. A later reset devnet fails with `NetworkMismatch` until the holder
//      approves the new identity (network.ts, `changedIdentity`).
//   2. `followWallets`: read the wallets now and after every new block, delivering only the newest
//      read (`newestOnly`), so a slow answer for an earlier block never replaces a newer one.
//   3. `checkKeptSelections`: once per connection, report the picks of each kept vote selection
//      that no longer meet their criteria. Nothing is recast.
//   4. `startInactivityLock`: release every key after a period without input, and when the page
//      goes away.
//
// Portable: steps 1 to 3 and `newestOnly`, with a browser wallet page's own storage for the pin.
// Desktop only: step 4 releases the session keys of keys.ts. In the browser wallet the sandbox
// holds a key for one operation only, and the identity page keeps its own idle lock of the vault
// (browser-wallet.md, step 5); the mobile wallet releases the native plugin's keys after each
// signing and when the app goes to the background or locks (mobile-wallet.md, step 5).

import type { Network } from "@iceroot-network/sdk";
import { lockAll } from "./keys";
import { errorText, openNetwork, type NetworkSetting } from "./network";
import { loadWalletData, safeText, type WalletData, type WalletRef } from "./walletData";
import { readKeptSelection, readSnapshot, stalePicks } from "./voteModes";
import type { VoteSnapshot } from "@iceroot-network/sdk/vote";

/**
 * Step 1. Connects to the profile's network. Without a pinned identity, `pin` stores the one the
 * node serves, and the network is returned only once it is stored: nothing is read from a chain
 * the profile has not pinned. `headers` go with every request (network.ts).
 */
export async function connectProfile(setting: NetworkSetting, pin: (nethash: string) => Promise<void>, options: { readonly headers?: Readonly<Record<string, string>> } = {}): Promise<Network> {
  const { net, nethash } = await openNetwork(setting, options);
  if (setting.nethash === undefined) await pin(nethash);
  return net;
}

/**
 * A guard for repeated reads of the same thing: only the newest read's answer is delivered, and
 * nothing after `stop`. Without it, a read started at block 10 that answers after the read of
 * block 11 would show older balances as current.
 */
export function newestOnly() {
  let newest = 0;
  let stopped = false;
  return {
    run<T>(read: () => Promise<T>, onValue: (value: T) => void, onError: (error: unknown) => void): void {
      const ticket = ++newest;
      read().then(
        (value) => { if (!stopped && ticket === newest) onValue(value); },
        (error: unknown) => { if (!stopped && ticket === newest) onError(error); },
      );
    },
    stop(): void { stopped = true; },
  };
}

/**
 * Step 2. Reads the wallets of `refs` now and after every new block, until the returned function
 * is called. `net.watch` polls the node's height once per block time and reports a block only when
 * the height moved; a failed poll is an error event and the watch goes on. On an error the
 * handler gets a sentence and the pages must stop showing the last data: it is no longer current.
 */
export function followWallets(net: Network, refs: readonly WalletRef[], handlers: { readonly onData: (data: WalletData) => void; readonly onError: (message: string) => void }): () => void {
  const reads = newestOnly();
  const reload = () => reads.run(() => loadWalletData(net, refs), handlers.onData, (error) => handlers.onError(errorText(error, "Could not read the wallets")));
  reload();
  const stop = net.watch({}, (event) => {
    if (event.type === "block") reload();
    if (event.type === "error") handlers.onError(errorText(event.error, "Could not read the network"));
  });
  return () => { reads.stop(); stop(); };
}

/** A wallet whose kept vote selection is checked: its id and name, and the text storage.ts keeps. */
export type KeptWallet = { readonly id: string; readonly name: string; readonly selection?: string };

/**
 * Step 3, without the network: the picks of each wallet's kept selection that no longer meet their
 * criteria in `snapshot`, as sentences that name the wallet. Chain text is made safe to show.
 */
export function keptSelectionWarnings(wallets: readonly KeptWallet[], snapshot: VoteSnapshot): { readonly walletId: string; readonly text: string }[] {
  return wallets.flatMap((wallet) => {
    const kept = wallet.selection ? readKeptSelection(wallet.selection) : null;
    return kept ? stalePicks(kept, snapshot).map((text) => ({ walletId: wallet.id, text: `${wallet.name}: ${safeText(text)}` })) : [];
  });
}

/**
 * Step 3. Reads one fresh vote snapshot, only when a wallet keeps a selection, and returns the
 * warnings of `keptSelectionWarnings`. Throws the node's error; the vote itself is never changed.
 */
export async function checkKeptSelections(net: Network, wallets: readonly KeptWallet[]): Promise<{ readonly walletId: string; readonly text: string }[]> {
  if (!wallets.some((wallet) => wallet.selection && readKeptSelection(wallet.selection))) return [];
  return keptSelectionWarnings(wallets, await readSnapshot(net));
}

/**
 * Step 4. Desktop only. Releases every key after `afterMs` without a pointer or key press on
 * `target` (the window), calling `onLocked` so the screens can leave any signing flow, and at once
 * when the page goes away (`pagehide`). Returns a function that stops the timer and releases every
 * key too.
 */
export function startInactivityLock(target: EventTarget, afterMs: number, onLocked: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { lockAll(); onLocked(); }, afterMs);
  };
  reset();
  target.addEventListener("pointerdown", reset);
  target.addEventListener("keydown", reset);
  target.addEventListener("pagehide", lockAll);
  return () => {
    clearTimeout(timer);
    target.removeEventListener("pointerdown", reset);
    target.removeEventListener("keydown", reset);
    target.removeEventListener("pagehide", lockAll);
    lockAll();
  };
}
