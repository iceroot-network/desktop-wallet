// Activity displays the names accounts hold now. These labels are never inputs to a payment.
import { useEffect, useState } from "react";
import type { Network } from "./chainTypes";
import { accountDetails, heartwoodOf } from "./heartwoodNetwork";
import { identityChecked } from "./lifecycle";
import { addressProblem, type WalletData } from "./walletData";

// Keep a full 256-recipient transfer and the other visible rows across block updates.
const CACHE_LIMIT = 512;
const TTL = 300_000;
const BATCH_SIZE = 4;

type Names = Map<string, string | undefined>;
type Cache = {
  entries: Map<string, { name: string | undefined; expires: number }>;
  next: Promise<void>;
};

// A new connection has no earlier labels, even if it uses the same network name.
const connectionCaches = new WeakMap<Network, Cache>();

export function activityAddress(net: Network, address: string): boolean {
  return address === address.trim() && addressProblem(net, address) === null;
}

/**
 * The relay accepts one account per /account/details request. Batch unique addresses on the
 * current page, sharing one request queue across changes of page or wallet. Reuse the account
 * reads the wallet already made. Closed rows need only their visible counterparty.
 */
export function useActivityNames(net: Network, data: WalletData, addresses: readonly string[], hidden = false): ReadonlyMap<string, string | undefined> {
  const [loaded, setLoaded] = useState<{ net: Network; names: Names }>();
  const connected = !hidden && identityChecked(net) ? heartwoodOf(net) : null;
  const own = new Map(data.wallets.map(({ info }) => [info.address, accountDetails(info)?.registeredName]));
  const key = connected ? [...new Set(addresses)].filter(address => !own.has(address) && activityAddress(net, address)).join(" ") : "";

  useEffect(() => {
    if (!connected || !key) return;
    let stopped = false;
    const active = () => !stopped && identityChecked(net);
    const cache: Cache = connectionCaches.get(net) ?? { entries: new Map(), next: Promise.resolve() };
    connectionCaches.set(net, cache);
    cache.next = cache.next.then(async () => {
      if (!active()) return;
      const names: Names = new Map();
      const missing: string[] = [];
      for (const address of key.split(" ")) {
        const entry = cache.entries.get(address);
        if (entry && entry.expires > Date.now()) names.set(address, entry.name);
        else missing.push(address);
      }
      setLoaded({ net, names: new Map(names) });
      for (let i = 0; i < missing.length && active(); i += BATCH_SIZE) {
        await Promise.all(missing.slice(i, i + BATCH_SIZE).map(async address => {
          try {
            const name = await connected.reader.registeredName(address);
            if (!identityChecked(net)) return;
            cache.entries.delete(address);
            cache.entries.set(address, { name, expires: Date.now() + TTL });
            if (cache.entries.size > CACHE_LIMIT) cache.entries.delete(cache.entries.keys().next().value!);
            names.set(address, name);
          } catch { /* Leave the address visible and retry on a later refresh. */ }
        }));
        if (active()) setLoaded({ net, names: new Map(names) });
      }
    });
    return () => { stopped = true; };
  }, [net, connected, key, data.height]);

  if (!connected) return new Map();
  return key && loaded?.net === net ? new Map([...loaded.names, ...own]) : own;
}
