// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { WalletActivity, WalletOverview, WalletReceive, shortAddress } from "./WalletPages";
import { qrModules, qrPath } from "./QrCode";
import { addressProblem, formatAmount, historyOf, loadWalletData, safeText } from "./walletData";
import type { WalletReference } from "./storage";
import { recordedAddresses, recordedHistories, recordedNetwork } from "./test/replay";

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

test("Activity escapes a listed transaction id as safeText does", async () => {
  const [address] = recordedHistories();
  const { net } = await recordedNetwork();
  const forAccount = net.history.forAccount.bind(net.history);
  const [listed] = (await historyOf(net, address)).records;
  // U+202E in the middle of the recorded id: shown as it is, it reverses the text after it. The node's ids
  // are hex, so a relay that lists one like this is simulated at the network's read, which the page trusts.
  const [head, tail] = [listed.id.slice(0, 32), listed.id.slice(32)];
  const id = `${head}${String.fromCodePoint(0x202e)}${tail}`;
  vi.spyOn(net.history, "forAccount").mockImplementation(async (...args) => {
    const page = await forAccount(...args);
    return { ...page, items: page.items.map((record, index) => index === 0 ? { ...record, id } : record) };
  });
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

test("the overview excludes tracked addresses from the portfolio total, shows Send and Receive, and narrows to one wallet", async () => {
  const [first, second] = recordedAddresses();
  const { net } = await recordedNetwork({ balances: { [second]: 5n * 10n ** 18n } });
  const refs: WalletReference[] = [
    { id: "held", name: "Main", kind: "phrase", address: first, index: 0, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: second, createdAt: "2026-01-01" },
  ];
  const data = await loadWalletData(net, refs);
  const [held, watched] = data.wallets;
  expect(watched.balance).toBe(5n * 10n ** 18n);
  const onSelectWallet = vi.fn();
  render(<WalletOverview net={net} data={data} selectedWalletId="held" onSelectWallet={onSelectWallet} heldIds={new Set(["held"])} onSend={() => {}} onReceive={() => {}} onActivity={() => {}} onGovernance={() => {}} />);

  // By default: the total counts only held wallets; tracked addresses are excluded and Send/Receive are offered.
  expect(screen.getByText("TOTAL PORTFOLIO")).toBeTruthy();
  expect(portfolioAmount()).toBe(formatAmount(net, held.balance));
  expect(screen.getByText(/Tracked addresses are not counted/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Receive" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Showing All wallets, choose a wallet" }));
  fireEvent.click(screen.getByRole("button", { name: /^Watched/ }));
  expect(screen.getByText("WALLET BALANCE")).toBeTruthy();
  expect(portfolioAmount()).toBe(formatAmount(net, watched.balance));
  expect(onSelectWallet).toHaveBeenCalledWith("watched");
  expect(screen.getByRole("button", { name: "Showing Watched, choose a wallet" })).toBeTruthy();
});

/** The address as Receive shows it: one element whose text is the bare address, written in groups. */
const address = (text: string) => [...document.querySelectorAll("code.receive-address")].find(element => element.textContent === text) ?? null;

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
  expect(address(own)).toBeTruthy();
  expect(address(tracked)).toBeNull();
  expect(screen.queryByRole("option", { name: "Tracked" })).toBeNull();
  cleanup();

  // Without the set of held wallets, no address is offered at all.
  render(<WalletReceive net={net} data={data} selectedWalletId="own" onSelectWallet={() => {}} />);
  expect(address(own)).toBeNull();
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
    expect(address(first)).toBeTruthy();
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
    expect(address(second)).toBeTruthy();
  } finally { vi.unstubAllGlobals(); }
});

test("Receive writes the address in groups of four, its text stays the bare address, and a QR code carries that address", async () => {
  const { net } = await recordedNetwork();
  const [own] = recordedAddresses();
  const refs: WalletReference[] = [{ id: "own", name: "Main", kind: "phrase", address: own, index: 0, createdAt: "2026-01-01" }];
  const data = await loadWalletData(net, refs);
  const { container, rerender } = render(<WalletReceive net={net} data={data} selectedWalletId="own" onSelectWallet={() => {}} heldIds={new Set(["own"])} />);
  const groups = [...container.querySelectorAll("code.receive-address > span")].map(span => span.textContent ?? "");
  expect(groups.join("")).toBe(own);
  expect(groups[0]).toMatch(/^[a-z]+1$/);
  for (const group of groups.slice(1, -1)) expect(group).toHaveLength(4);
  // The name and the address are separate, labelled lines.
  expect(screen.getByText("Wallet")).toBeTruthy();
  expect(screen.getByText("Address")).toBeTruthy();
  const image = screen.getByRole("img", { name: "QR code of the address of Main" });
  const modules = qrModules(own);
  expect(image.getAttribute("viewBox")).toBe(`0 0 ${modules.length + 8} ${modules.length + 8}`);
  expect(image.querySelector("path")?.getAttribute("d")).toBe(qrPath(modules));
  // Privacy mode shows no address and no code.
  rerender(<WalletReceive net={net} data={data} selectedWalletId="own" onSelectWallet={() => {}} heldIds={new Set(["own"])} hideBalances />);
  expect(screen.queryByRole("img")).toBeNull();
  expect(address(own)).toBeNull();
});

test("a collapsed transfer row shows the amount in ROOT and the other party, short, with the whole address kept in its title", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const { records } = await historyOf(net, address);
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  const rows = [...container.querySelectorAll("details.tx-detail")];
  expect(rows.length).toBe(records.length);
  let checked = 0;
  records.forEach((record, index) => {
    if (record.details.kind !== "transfer" || record.details.recipients.length === 0) return;
    const summary = rows[index]!.querySelector("summary")!;
    const direction = record.direction;
    const counted = direction === "received" ? record.details.recipients.filter(recipient => recipient.address === address) : record.details.recipients;
    expect(summary.querySelector(".tx-amount")?.textContent).toBe(formatAmount(net, counted.reduce((sum, recipient) => sum + recipient.amount, 0n)));
    expect(summary.querySelector(".tx-amount")?.textContent).toMatch(/ ROOT$/);
    const party = summary.querySelector(".tx-party");
    if (direction === "to-self") expect(party).toBeNull();
    else {
      const full = direction === "received" ? record.sender : record.details.recipients[0]!.address;
      expect(party?.getAttribute("title")).toBe(safeText(full));
      expect(party?.textContent).toContain(shortAddress(safeText(full)));
      expect(party?.textContent).toMatch(direction === "received" ? /^from / : /^to /);
    }
    checked += 1;
  });
  expect(checked).toBeGreaterThan(0);
});

test("privacy mode leaves the amount out of a collapsed row", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} hideBalances />);
  await screen.findAllByText(/confirmed in block \d+/);
  const amounts = [...container.querySelectorAll("summary .tx-amount")].map(element => element.textContent);
  expect(amounts.length).toBeGreaterThan(0);
  for (const amount of amounts) expect(amount).toBe("••••");
});
