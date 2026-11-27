// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { connect, init, profiles, type Transport } from "@iceroot-network/sdk";
import { WalletActivity, WalletOverview, WalletReceive } from "./WalletPages";
import { addressProblem, formatAmount, historyOf, loadWalletData, safeText } from "./walletData";
import type { WalletReference } from "./storage";
import { RELAY, recordedAddresses, recordedHistories, recordedNetwork, replayTransport } from "./test/replay";

afterEach(cleanup);

test("Activity marks every transaction in a block as not final", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  const summaries = await screen.findAllByText(/confirmed in block \d+/);
  expect(summaries.length).toBeGreaterThan(0);
  for (const summary of summaries) expect(summary.textContent).toMatch(/confirmed in block \d+ · Not final: this network has no finality\.$/);
});

test("an expanded transfer shows its sender's whole address, as the node reported it", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const { records } = await historyOf(net, address);
  const transfers = records.flatMap((record, index) => record.details.kind === "transfer" ? [{ record, index }] : []);
  expect(transfers.length).toBeGreaterThan(0);

  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  const transactions = container.querySelectorAll("details");
  expect(transactions.length).toBe(records.length);
  for (const { record, index } of transfers) {
    const transaction = transactions[index];
    fireEvent.click(within(transaction).getByText(/confirmed in block \d+/));
    expect(transaction.open).toBe(true);
    // The node's sender is a whole address of the network, so the text is compared with all of it.
    expect(addressProblem(net, record.sender)).toBeNull();
    const sender = within(transaction).getByText("Sender").nextElementSibling;
    expect(sender?.textContent).toBe(record.sender);
    expect(sender?.querySelector("code")?.textContent).toBe(record.sender);
  }
});

/**
 * A network connected through the replay whose relay lists the first record of a history's first
 * page under `id` in place of its recorded id.
 */
async function relayListing(id: string) {
  await init();
  const { transport } = replayTransport();
  const relay: Transport = async (input, options) => {
    const answer = await transport(input, options);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^\/wallets\/[^/?]+\/transactions\?page=1&/.test(url.slice(RELAY.length))) return answer;
    const body = JSON.parse(await answer.text()) as { data: { id: string }[] };
    body.data[0].id = id;
    return new Response(JSON.stringify(body), { status: answer.status, headers: answer.headers });
  };
  return connect(profiles.devnet({ relays: [RELAY] }), { transport: relay, rateLimit: false });
}

test("Activity escapes a listed transaction id as safeText does", async () => {
  const [address] = recordedHistories();
  const { net: recorded } = await recordedNetwork();
  const [listed] = (await historyOf(recorded, address)).records;
  // U+202E in the middle of the recorded id: shown as it is, it reverses the text after it.
  const [head, tail] = [listed.id.slice(0, 32), listed.id.slice(32)];
  const id = `${head}${String.fromCodePoint(0x202e)}${tail}`;
  const net = await relayListing(id);
  // The SDK hands a listed id on as the relay wrote it.
  expect((await historyOf(net, address)).records[0].id).toBe(id);

  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  const shown = within(container.querySelectorAll("details")[0]).getByText("Transaction").nextElementSibling;
  // U+202E as its six-character escape: a backslash, the letter u and 202E.
  expect(shown?.textContent).toBe(`${head}\\u202E${tail}`);
  expect(shown?.querySelector("code")?.textContent).toBe(safeText(id));
});

/** The amount the portfolio card shows. */
const portfolioAmount = () => document.querySelector(".portfolio-copy h2")?.textContent;

test("the overview totals the wallets with a key, and the picker narrows it to one wallet", async () => {
  const { net } = await recordedNetwork();
  const [first, second] = recordedAddresses();
  const refs: WalletReference[] = [
    { id: "held", name: "Main", kind: "watch", address: first, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: second, createdAt: "2026-01-01" },
  ];
  const data = await loadWalletData(net, refs);
  const [held, watched] = data.wallets;
  const onSelectWallet = vi.fn();
  render(<WalletOverview net={net} data={data} selectedWalletId="held" onSelectWallet={onSelectWallet} heldIds={new Set(["held"])} onSend={() => {}} onReceive={() => {}} onActivity={() => {}} onGovernance={() => {}} />);

  // By default: the total of the wallets with a key; a watched address is never counted.
  expect(screen.getByText("TOTAL PORTFOLIO")).toBeTruthy();
  expect(portfolioAmount()).toBe(formatAmount(net, held.balance));
  expect(screen.getByText(/Tracked addresses are not counted/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Showing All wallets, choose a wallet" }));
  fireEvent.click(screen.getByRole("button", { name: /^Watched/ }));
  expect(screen.getByText("WALLET BALANCE")).toBeTruthy();
  expect(portfolioAmount()).toBe(formatAmount(net, watched.balance));
  expect(onSelectWallet).toHaveBeenCalledWith("watched");
  expect(screen.getByRole("button", { name: "Showing Watched, choose a wallet" })).toBeTruthy();
});

test("Receive offers only wallets from a recovery phrase, never a tracked address", async () => {
  const { net } = await recordedNetwork();
  const [own, tracked] = recordedAddresses();
  const refs: WalletReference[] = [
    { id: "tracked", name: "Tracked", kind: "watch", address: tracked, createdAt: "2026-01-01" },
    { id: "own", name: "Main", kind: "phrase", address: own, index: 0, createdAt: "2026-01-01" },
  ];
  const data = await loadWalletData(net, refs);
  // The tracked address is the selected wallet, yet Receive shows the wallet that can sign.
  render(<WalletReceive net={net} data={data} selectedWalletId="tracked" onSelectWallet={() => {}} heldIds={new Set(["own"])} />);
  expect(screen.getByText(own)).toBeTruthy();
  expect(screen.queryByText(tracked)).toBeNull();
  expect(screen.queryByRole("option", { name: "Tracked" })).toBeNull();
  cleanup();

  // Without the set of held wallets, no address is offered at all.
  render(<WalletReceive net={net} data={data} selectedWalletId="own" onSelectWallet={() => {}} />);
  expect(screen.queryByText(own)).toBeNull();
  expect(screen.getByText("Add a wallet first.")).toBeTruthy();
});

test("Receive names the wallet it shows, copies that address, and keeps its picker on it", async () => {
  const { net } = await recordedNetwork();
  const [first, second] = recordedAddresses();
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    // A tracked address is selected: the card shows and copies the held wallet, under its name.
    const withTracked: WalletReference[] = [{ id: "own", name: "Main", kind: "phrase", address: first, index: 0, createdAt: "2026-01-01" }, { id: "tracked", name: "Tracked", kind: "watch", address: second, createdAt: "2026-01-01" }];
    const tracked = await loadWalletData(net, withTracked);
    render(<WalletReceive net={net} data={tracked} selectedWalletId="tracked" onSelectWallet={() => {}} heldIds={new Set(["own"])} />);
    expect(screen.getByText("Main")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(writeText).toHaveBeenCalledWith(first);
    cleanup();

    // A tracked selection beside two held wallets: the card falls back to the first held wallet, and
    // the picker, the name, the address and the copy all agree on it. The recording holds two
    // addresses, so the tracked entry is a read wallet given the second one under another id.
    const pair: WalletReference[] = [{ id: "a", name: "First", kind: "phrase", address: first, index: 0, createdAt: "2026-01-01" }, { id: "b", name: "Second", kind: "phrase", address: second, index: 1, createdAt: "2026-01-01" }];
    const read = await loadWalletData(net, pair);
    const [readFirst, readSecond] = read.wallets;
    const mixed = { ...read, wallets: [{ ...readSecond, ref: { id: "tracked", name: "Tracked", address: second } }, readFirst, readSecond] };
    render(<WalletReceive net={net} data={mixed} selectedWalletId="tracked" onSelectWallet={() => {}} heldIds={new Set(["a", "b"])} />);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("a");
    expect(screen.getByText("First", { selector: "strong" })).toBeTruthy();
    expect(screen.getByText(first)).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Tracked" })).toBeNull();
    writeText.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(writeText).toHaveBeenCalledWith(first);
    cleanup();

    // Two held wallets: the picker's value is the wallet whose address is shown.
    const bothHeld: WalletReference[] = [{ id: "a", name: "First", kind: "phrase", address: first, index: 0, createdAt: "2026-01-01" }, { id: "b", name: "Second", kind: "phrase", address: second, index: 1, createdAt: "2026-01-01" }];
    const held = await loadWalletData(net, bothHeld);
    render(<WalletReceive net={net} data={held} selectedWalletId="b" onSelectWallet={() => {}} heldIds={new Set(["a", "b"])} />);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("b");
    expect(screen.getByText(second)).toBeTruthy();
  } finally { vi.unstubAllGlobals(); }
});
