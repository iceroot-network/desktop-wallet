import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { Mnemonic, connect, profiles, type Network, type ValidatorInfo } from "@iceroot-network/sdk";
import { VoteSnapshot } from "@iceroot-network/sdk/vote";
import { checkKeptSelections, connectProfile, followWallets, keptSelectionWarnings, newestOnly, startInactivityLock } from "./lifecycle";
import { anyOpen, lockAll, openNewWallet } from "./keys";
import { changedIdentity, defaultNetwork } from "./network";
import { choose, keepSelection } from "./voteModes";
import { loadWalletData, type WalletData } from "./walletData";
import { RELAY, recordedAddresses, recordedNetwork, replayTransport } from "./test/replay";

// `openNetwork` connects through the page's fetch; here it connects to the recorded devnet.
const opened = vi.hoisted(() => ({ net: undefined as unknown }));
vi.mock("./network", async original => ({
  ...await original<typeof import("./network")>(),
  openNetwork: async () => ({ net: opened.net, nethash: (opened.net as Network).chain.nethash }),
}));

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); opened.net = net; });
afterEach(() => { lockAll(); vi.useRealTimers(); });

test("pins the chain identity on first contact, before the network is handed out", async () => {
  const pin = vi.fn(async (_nethash: string) => {});
  expect(await connectProfile(defaultNetwork, pin)).toBe(net);
  expect(pin).toHaveBeenCalledExactlyOnceWith(net.chain.nethash);
  pin.mockClear();
  await connectProfile({ ...defaultNetwork, nethash: net.chain.nethash }, pin);
  expect(pin).not.toHaveBeenCalled();
});

test("names both identities when the node serves another chain than the pinned one", async () => {
  const pinned = "00".repeat(32);
  const error = await connect(profiles.devnet({ relays: [RELAY], nethash: pinned }), { transport: replayTransport().transport, rateLimit: false }).catch((reason: unknown) => reason);
  expect(changedIdentity(error)).toEqual({ pinned, served: net.chain.nethash });
});

test("delivers only the newest read, and nothing after stop", async () => {
  const reads = newestOnly();
  const seen: string[] = [];
  let answerSlow!: (value: string) => void;
  reads.run(() => new Promise<string>(resolve => { answerSlow = resolve; }), value => seen.push(value), () => {});
  reads.run(async () => "block 11", value => seen.push(value), () => {});
  await vi.waitFor(() => expect(seen).toEqual(["block 11"]));
  answerSlow("block 10");
  await Promise.resolve();
  expect(seen).toEqual(["block 11"]);

  reads.run(async () => "block 12", value => seen.push(value), () => {});
  reads.stop();
  await Promise.resolve();
  expect(seen).toEqual(["block 11"]);
});

test("follows the wallets until stopped", async () => {
  const [address] = recordedAddresses();
  const received: WalletData[] = [];
  const stop = followWallets(net, [{ id: "w", name: "W", address }], { onData: data => received.push(data), onError: message => { throw new Error(message); } });
  await vi.waitFor(() => expect(received).toHaveLength(1));
  stop();
  expect(received[0].wallets[0].ref.address).toBe(address);
});

test("reports the picks of a kept selection that no longer meet their criteria, and nothing else", async () => {
  const validators: ValidatorInfo[] = [...(await loadWalletData(net, [])).validators];
  const snapshotOf = (list: readonly ValidatorInfo[]) => VoteSnapshot.fromValidators(net.chain, net.height, list);
  const account = net.keys.fromPhrase(Mnemonic.generate());
  const selection = choose(net, snapshotOf(validators), account.address, "diversity", 20, 0);
  account.release();
  const wallets = [{ id: "a", name: "Savings", selection: keepSelection(selection) }, { id: "b", name: "Spending" }];
  expect(keptSelectionWarnings(wallets, snapshotOf(validators))).toEqual([]);

  const gone = selection.entries[0].validator;
  const later = validators.map(validator => validator.name === gone ? { ...validator, status: "resigned-temporary" as const, rank: undefined } : validator);
  const warnings = keptSelectionWarnings(wallets, snapshotOf(later));
  expect(warnings).toEqual([{ walletId: "a", text: expect.stringMatching(new RegExp(`^Savings: ${gone}: `)) }]);

  // No kept selection: no snapshot is read at all.
  const { net: quiet, requests } = await recordedNetwork();
  const before = requests.length;
  expect(await checkKeptSelections(quiet, [{ id: "b", name: "Spending" }])).toEqual([]);
  expect(requests.length).toBe(before);
});

test("releases every key after the inactivity period, or at once when the page goes away", () => {
  vi.useFakeTimers();
  const page = new EventTarget();
  const onLocked = vi.fn();
  const stop = startInactivityLock(page, 1_000, onLocked);
  openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });

  vi.advanceTimersByTime(900);
  page.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(900);
  // Input restarted the period.
  expect(anyOpen()).toBe(true);
  vi.advanceTimersByTime(100);
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenCalledTimes(1);

  openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  page.dispatchEvent(new Event("pagehide"));
  expect(anyOpen()).toBe(false);

  openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  stop();
  expect(anyOpen()).toBe(false);
});
