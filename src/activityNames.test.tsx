// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { describeTransaction } from "./activityDetail";
import { useActivityNames } from "./activityNames";
import * as rows from "./activityRows";
import type { TxRecord } from "./chainTypes";
import { heartwoodOf } from "./heartwoodNetwork";
import { readWallets } from "./lifecycle";
import { addressFor } from "./test/addresses";
import { FUNDED_ADDRESS as me, RECORDED, type Call } from "./test/heartwoodReplay";
import { recordedNetwork, switchableNetwork } from "./test/replay";
import { loadWalletData } from "./walletData";
import { shortAddress, WalletActivity } from "./WalletPages";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const [sender, first, second, unnamed, memo] = ["sender", "first", "second", "unnamed", "memo"].map(addressFor);
const labels = new Map([[me, "myname"], [sender, "pine"], [first, "genesisbr"], [second, "cedar"]]);

async function activity() {
  const { net, requests } = await recordedNetwork({ overrides: {
    "/account/details": (call: Call) => {
      const { address } = call.body.account_identifier as { address: string };
      return { ...RECORDED.details, address, name: labels.get(address) };
    },
  } });
  const data = await loadWalletData(net, [{ id: "main", name: "Main", address: me }]);
  const original = await net.history.forAccount(me);
  const transfer = (id: string, from: string, ...to: string[]): TxRecord => ({
    ...original.items[0]!, id: id.repeat(64), memo, sender: from, direction: from === me ? "sent" : "received",
    details: { kind: "transfer", recipients: to.map(address => ({ address, amount: 500n })) },
  });
  const items = [
    transfer("a", sender, me),
    { ...transfer("b", me, first, second), asset: { id: "cd".repeat(32), symbol: "PAX", decimals: 2 } },
    transfer("c", me, first), transfer("d", me, unnamed),
  ];
  const history = vi.spyOn(net.history, "forAccount").mockResolvedValue({ ...original, items });
  const incoming = vi.spyOn(rows, "incomingLockRows").mockResolvedValue([]);
  const words = vi.spyOn(rows, "activityRowsOf").mockResolvedValue(new Map());
  requests.length = 0;
  const props = { net, data, selectedWalletId: "main", onSelectWallet: vi.fn() };
  return { props, requests, history, original, incoming, words };
}

test.each(["full", "embedded", "compact"])("%s history labels each party, keeps the full address and copies the address alone", async mode => {
  const { props, requests } = await activity();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const { container } = render(<WalletActivity {...props} embedded={mode === "embedded"} compact={mode === "compact"} />);
  await waitFor(() => expect(container.querySelector("summary .wt-registered-name")?.textContent).toBe("pine"));
  const [received, sent, , missing] = container.querySelectorAll<HTMLDetailsElement>("details");
  const from = received.querySelector(".tx-party")!;
  const to = sent.querySelector(".tx-party")!;
  expect(from.getAttribute("title")).toBe(sender);
  expect(from.textContent).toBe(`from pine ${shortAddress(sender)}`);
  expect(to.getAttribute("title")).toBe(first);
  expect(to.textContent).toBe(`to genesisbr ${shortAddress(first)} and 1 more`);
  expect(missing.querySelector(".tx-party")?.textContent).toBe(`to ${shortAddress(unnamed)}`);
  // Deduplicate repeated rows and use existing wallet data. Closed rows need no other recipients.
  expect(requests).toEqual([sender, first, unnamed].map(address => "POST /account/details " + address));
  fireEvent.click(sent.querySelector("summary")!);
  expect(await within(sent).findByText("cedar")).toBeTruthy();
  expect(sent.querySelector("dd .wt-registered-name")?.textContent).toBe("myname");
  expect([...sent.querySelectorAll("dt > code")].map(node => node.textContent)).toEqual([first, second]);
  expect([...sent.querySelectorAll("dt > .wt-registered-name")].map(node => node.textContent)).toEqual(["genesisbr", "cedar"]);
  expect(sent.querySelector("summary .tx-amount")?.textContent).toBe("10 PAX (asset cdcd…cdcd, named by its creator)");
  fireEvent.click(within(sent).getByRole("button", { name: "Copy address " + second }));
  expect(await within(sent).findByText("Address copied")).toBeTruthy();
  fireEvent.click(received.querySelector("summary")!);
  expect(received.querySelector("dd .wt-registered-name")?.textContent).toBe("pine");
  fireEvent.click(await within(received).findByRole("button", { name: "Copy address " + sender }));
  expect(await within(received).findByText("Address copied")).toBeTruthy();
  expect(writeText.mock.calls).toEqual([[second], [sender]]);
  expect(requests.slice(3)).toEqual(["POST /account/details " + second]);
  if (mode !== "compact") {
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "GeNeSiSbR" } });
    expect(container.querySelectorAll("details")).toHaveLength(2);
  }
});

test("activity respects privacy when reading, rendering and hiding names", async () => {
  const { props, requests } = await activity();
  const view = render(<WalletActivity {...props} hideBalances />);
  await screen.findAllByText(memo);
  expect(requests).toEqual([]);
  expect(view.container.querySelector(".wt-registered-name")).toBeNull();
  view.rerender(<WalletActivity {...props} />);
  await screen.findAllByText("genesisbr");
  view.rerender(<WalletActivity {...props} hideBalances />);
  expect(view.container.querySelector(".wt-registered-name")).toBeNull();
});

test("account fields in a lock and asset distribution get labels, while metadata and memos stay text", async () => {
  const { props, requests, history, original, words, incoming } = await activity();
  const row = (id: string, from: string, type_name: string, body: object) => describeTransaction({
    block_identifier: { index: 20 },
    transaction: { transaction_identifier: { hash: id.repeat(64) }, metadata: { type_name, sender: from, memo, body } },
  }, me)!;
  const lock = row("e", sender, "TIME_LOCK_TRANSFER", { entries: [{ recipient: me, amount: "15", unlock_slot: 90 }] });
  const asset = row("f", me, "ASSET_CREATE", { symbol: "PAX", decimals: 0, distribution: [{ recipient: first, amount: "7" }], metadata: { uri: memo } });
  history.mockResolvedValue({ ...original, items: [{ ...original.items[0]!, id: asset.id, sender: me, details: { kind: "other", typeGroup: 0, typeId: 0 } }] });
  incoming.mockResolvedValue([lock]);
  words.mockResolvedValue(new Map([[asset.id, asset]]));
  const { container } = render(<WalletActivity {...props} />);
  await screen.findByText("Given to");
  await waitFor(() => expect(container.querySelector(".wt-locks summary")?.textContent).toContain("from pine"));
  fireEvent.click(container.querySelector(".wt-entry summary")!);
  const given = screen.getByText("Given to").nextElementSibling!;
  await waitFor(() => expect(given.textContent).toBe(`genesisbr ${first} · 7 PAX`));
  expect(given.querySelector("code")?.textContent).toBe(first);
  expect(screen.getByText("Metadata").nextElementSibling?.textContent).toBe(memo);
  expect(container.querySelector(".wt-locks dd .wt-registered-name")?.textContent).toBe("pine");
  expect(requests).toEqual([sender, first].map(address => "POST /account/details " + address));
});

test("Activity shows the first incoming locks while a single refresh catches up with later blocks", async () => {
  const { props, incoming } = await activity();
  const lock = describeTransaction({
    block_identifier: { index: 20 },
    transaction: { transaction_identifier: { hash: "e".repeat(64) }, metadata: {
      type_name: "TIME_LOCK_TRANSFER", sender, body: { entries: [{ recipient: me, amount: "15", unlock_slot: 90 }] },
    } },
  }, me)!;
  let finish!: () => void, refresh!: () => void;
  incoming.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve([lock]); }))
    .mockReturnValueOnce(new Promise(resolve => { refresh = () => resolve([]); }));
  const page = (height: bigint) => <WalletActivity {...props} data={{ ...props.data, height }} />;
  const view = render(page(1n));
  for (const height of [2n, 3n, 4n]) await act(async () => { view.rerender(page(height)); });
  expect(incoming).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(incoming).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector(".wt-locks summary")?.textContent).toContain(lock.headline);
  await act(async () => refresh());
  expect(view.container.querySelector(".wt-locks")).toBeNull();
  expect(incoming).toHaveBeenCalledTimes(2);
});

test("an expanded transfer keeps all 256 recipient names across blocks and refreshes each once after five minutes", async () => {
  const { props: { net, data } } = await activity();
  const addresses = Array.from({ length: 256 }, (_, i) => addressFor("recipient" + i));
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  const read = vi.spyOn(heartwoodOf(net)!.reader, "registeredName").mockResolvedValue("pine");
  const view = renderHook(height => useActivityNames(net, { ...data, height }, addresses), { initialProps: 1n });
  await waitFor(() => expect(view.result.current.get(addresses[255])).toBe("pine"));
  for (const seconds of [8, 32, 60, 240]) {
    now.mockReturnValue(start + seconds * 1000);
    await act(async () => { view.rerender(BigInt(seconds)); });
    expect(read).toHaveBeenCalledTimes(256);
  }
  read.mockResolvedValue("cedar");
  now.mockReturnValue(start + 301_000);
  view.rerender(301n);
  await waitFor(() => expect(view.result.current.get(addresses[255])).toBe("cedar"));
  expect(read.mock.calls.flat()).toEqual([...addresses, ...addresses]);
});

test("batched reads share positive and negative results, expire and skip malformed addresses", async () => {
  const { props: { net, data } } = await activity();
  const addresses = Array.from({ length: 10 }, (_, i) => addressFor("row" + i));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let name = "initial";
  const read = vi.spyOn(heartwoodOf(net)!.reader, "registeredName").mockImplementation(async address => {
    await gate;
    return address === addresses[0] ? name : undefined;
  });
  const view = renderHook(height => useActivityNames(net, { ...data, height }, [...addresses, addresses[0], me, " " + first, "bad", sender.slice(0, -1)]), { initialProps: 1n });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(4));
  view.rerender(2n);
  release();
  await waitFor(() => expect(view.result.current.get(addresses[0])).toBe("initial"));
  expect(read.mock.calls.flat()).toEqual(addresses);
  name = "current";
  await act(async () => { view.rerender(3n); });
  expect(read).toHaveBeenCalledTimes(10);
  const later = Date.now() + 301_000;
  vi.spyOn(Date, "now").mockReturnValue(later);
  view.rerender(4n);
  await waitFor(() => expect(view.result.current.get(addresses[0])).toBe("current"));
  expect(read).toHaveBeenCalledTimes(20);
});

test("a slow response cannot cross connections, failures fall back to addresses and unchecked networks stop lookups", async () => {
  const { props: { net, data } } = await activity();
  const other = await switchableNetwork();
  let release!: (name: string) => void;
  const slow = new Promise<string>(resolve => { release = resolve; });
  const read = vi.spyOn(heartwoodOf(net)!.reader, "registeredName").mockReturnValue(slow);
  const fresh = vi.spyOn(heartwoodOf(other.net)!.reader, "registeredName").mockRejectedValueOnce(new Error("offline")).mockResolvedValue("newname");
  const view = renderHook(({ connection, height }) => useActivityNames(connection, { ...data, height }, [sender]), { initialProps: { connection: net, height: 1n } });
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  view.rerender({ connection: other.net, height: 2n });
  await waitFor(() => expect(fresh).toHaveBeenCalledOnce());
  expect(view.result.current.get(sender)).toBeUndefined();
  view.rerender({ connection: other.net, height: 3n });
  await waitFor(() => expect(view.result.current.get(sender)).toBe("newname"));
  await act(async () => release("oldname"));
  expect(view.result.current.get(sender)).toBe("newname");
  other.node.state = "down";
  await expect(readWallets(other.net, [])).rejects.toThrow();
  view.rerender({ connection: other.net, height: 4n });
  expect(view.result.current.size).toBe(0);
  expect(fresh).toHaveBeenCalledTimes(2);
});

test("the connection cache evicts the oldest lookup and keeps recent addresses across pages", async () => {
  const { props: { net, data } } = await activity();
  const entries = Array.from({ length: 513 }, (_, i) => addressFor("entry" + i));
  const read = vi.spyOn(heartwoodOf(net)!.reader, "registeredName").mockResolvedValue("cedar");
  const view = renderHook(addresses => useActivityNames(net, data, addresses), { initialProps: entries });
  await waitFor(() => expect(view.result.current.get(entries[512])).toBe("cedar"));
  expect(read).toHaveBeenCalledTimes(513);
  view.rerender([entries[0], entries[512]]);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(514));
  expect(read).toHaveBeenLastCalledWith(entries[0]);
});

test("Activity retries an incomplete lock search without reloading ordinary history", async () => {
  const { props, incoming, history, words } = await activity();
  incoming.mockRejectedValueOnce(new Error("untrusted upstream text"));
  render(<WalletActivity {...props} />);
  const warning = await screen.findByRole("alert");
  expect(warning.textContent).toContain("Some incoming locks could not be checked. Please try again.");
  expect(warning.textContent).not.toContain("untrusted upstream text");
  expect((await screen.findAllByText(memo)).length).toBeGreaterThan(0);
  fireEvent.click(within(warning).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(incoming).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(history).toHaveBeenCalledOnce();
  expect(words).toHaveBeenCalledOnce();
});

test("Activity cancels the lock search on leaving the page", async () => {
  const { props, incoming } = await activity();
  let finish!: () => void;
  incoming.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve([]); }));
  const view = render(<WalletActivity {...props} />);
  await screen.findAllByText(memo);
  const stopped = incoming.mock.calls[0]![3]!;
  expect(stopped()).toBe(false);
  view.unmount();
  expect(stopped()).toBe(true);
  await act(async () => finish());
});

test("a lock retry keeps earlier unverified locks hidden until a new response arrives", async () => {
  const { props, incoming } = await activity();
  const lock = describeTransaction({
    block_identifier: { index: 20 },
    transaction: { transaction_identifier: { hash: "e".repeat(64) }, metadata: {
      type_name: "TIME_LOCK_TRANSFER", sender, body: { entries: [{ recipient: me, amount: "15", unlock_slot: 90 }] },
    } },
  }, me)!;
  let finish!: () => void;
  incoming.mockResolvedValueOnce([lock]).mockRejectedValueOnce(new Error("incomplete"))
    .mockReturnValueOnce(new Promise(resolve => { finish = () => resolve([]); }));
  const page = (height: bigint) => <WalletActivity {...props} data={{ ...props.data, height }} />;
  const view = render(page(1n));
  await screen.findByText("Locks sent to you, not claimed yet");
  view.rerender(page(2n));
  const warning = await screen.findByRole("alert");
  fireEvent.click(within(warning).getByRole("button", { name: "Retry" }));
  expect(incoming).toHaveBeenCalledTimes(3);
  expect(view.container.querySelector(".wt-locks")).toBeNull();
  await act(async () => finish());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(view.container.querySelector(".wt-locks")).toBeNull();
});
