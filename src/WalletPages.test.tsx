// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import * as activityRows from "./activityRows";
import { WalletActivity, WalletAssets, WalletOverview, WalletReceive, WalletSelect, shortAddress } from "./WalletPages";
import { qrModules, qrPath } from "./QrCode";
import { addressProblem, formatAmount, historyOf, loadWalletData, safeText } from "./walletData";
import { localDisplayNames, type WalletReference } from "./storage";
import { recordedAddresses, recordedHistories, recordedNetwork } from "./test/replay";

afterEach(cleanup);

test.each(["page", "embedded", "hidden", "other", "none"] as const)(
  "pending activity is distinct from the page count and respects privacy (%s)", async mode => {
    const { net } = await recordedNetwork();
    const [address] = recordedHistories();
    const data = await loadWalletData(net, [{ id: "wallet", name: "Sample", address }]);
    const [wallet] = data.wallets;
    const details = { address: mode === "other" ? "another" : address, pendingAtNode: mode !== "none" };
    const info = { ...wallet.info, heartwood: details };
    render(<WalletActivity net={net} data={{ ...data, wallets: [{ ...wallet, info }] }}
      selectedWalletId="wallet" onSelectWallet={() => {}} embedded={mode === "embedded"} hideBalances={mode === "hidden"} />);
    await screen.findAllByText(/confirmed in block \d+/);
    const notice = screen.queryByText("This node reports pending transactions for this wallet. They appear here once included in a block.");
    expect(!!notice).toBe(mode === "page" || mode === "embedded");
    if (mode === "embedded") expect(screen.getByRole("button", { name: "0 pending on this page" })).toBeTruthy();
    else expect(screen.getByText("Pending on page").nextElementSibling?.textContent).toBe("0");
  },
);

test("slow Activity keeps the first reply and reads again once for several blocks", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const data = await loadWalletData(net, [{ id: "wallet", name: "Sample", address }]);
  const page = await net.history.forAccount(address);
  let first!: () => void, last!: () => void;
  const initial = new Promise<void>(resolve => { first = resolve; });
  const following = new Promise<void>(resolve => { last = resolve; });
  const history = vi.spyOn(net.history, "forAccount")
    .mockImplementationOnce(async () => { await initial; return page; })
    .mockImplementation(async () => { await following; return { ...page, items: [], hasNext: false }; });
  const element = (height: bigint) => <WalletActivity net={net} data={{ ...data, height }} selectedWalletId="wallet"
    onSelectWallet={() => {}} compact />;
  const view = render(element(10n));
  for (const height of [11n, 12n, 13n]) view.rerender(element(height));
  try {
    await act(async () => { first(); });
    expect(screen.getAllByText(/confirmed in block \d+/).length).toBeGreaterThan(0);
    expect(history).toHaveBeenCalledTimes(2);
  } finally { await act(async () => { last(); }); }
  expect(screen.getByText("No transactions yet.")).toBeTruthy();
});

test("slow Activity drops a response from a replaced connection to the same chain", async () => {
  const { net } = await recordedNetwork();
  const { net: replacement } = await recordedNetwork();
  const [address] = recordedHistories();
  const data = await loadWalletData(net, [{ id: "wallet", name: "Sample", address }]);
  const page = await net.history.forAccount(address);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(net.history, "forAccount").mockImplementation(async () => { await pending; return page; });
  vi.spyOn(replacement.history, "forAccount").mockResolvedValue({ ...page, items: [], hasNext: false });
  const element = (source: typeof net) => <WalletActivity net={source} data={data} selectedWalletId="wallet"
    onSelectWallet={() => {}} compact />;
  const view = render(element(net));
  view.rerender(element(replacement));
  expect(await screen.findByText("No transactions yet.")).toBeTruthy();
  await act(async () => { release(); });
  expect(screen.getByText("No transactions yet.")).toBeTruthy();
  expect(screen.queryByText(/confirmed in block/)).toBeNull();
});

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
  // U+202E as its escape: a backslash, the letter u and 202E in braces.
  expect(shown?.textContent).toBe(`${head}\\u{202E}${tail}`);
  expect(shown?.querySelector("code")?.textContent).toBe(safeText(id));
});

/** The amount the portfolio card shows. */
const portfolioAmount = () => document.querySelector(".portfolio-copy h2")?.textContent;

test.each([true, false])("repeated wallet labels stay consistent across the summary and picker (%s)", async hideBalances => {
  const wallets = recordedAddresses().slice(0, 2).map((address, index) => ({ id: "id" + index, name: "Studio", address }));
  const { net } = await recordedNetwork();
  const data = await loadWalletData(net, wallets);
  const onSelectWallet = vi.fn();
  const full = [wallets[0]!, { id: "other-network", name: "Studio" }, wallets[1]!];
  const walletLabels = localDisplayNames(full, "Wallet");
  const props = { net, data, walletLabels, hideBalances, selectedWalletId: "id0", onSelectWallet };
  const form = render(<WalletSelect {...props} />);
  const selector = screen.getByRole<HTMLSelectElement>("combobox", { name: "Wallet" });
  expect(Array.from(selector.options, option => option.textContent)).toEqual(["Studio · Wallet 1", "Studio · Wallet 3"]);
  fireEvent.change(selector, { target: { value: "id1" } });
  expect(onSelectWallet).toHaveBeenCalledWith("id1");
  form.unmount();
  const overview = render(<WalletOverview {...props} onWallets={vi.fn()} onOpenWallet={vi.fn()} onGovernance={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Showing All wallets, choose a wallet" }));
  const group = screen.getByRole("group", { name: "Wallets" });
  if (hideBalances) expect(group.outerHTML).not.toContain(wallets[1]!.address);
  expect(within(group).queryByText("Studio · Wallet 2")).toBeNull();
  fireEvent.click(within(group).getByRole("button", { name: /Studio · Wallet 3/ }));
  expect(screen.getByRole("button", { name: "Showing Studio · Wallet 3, choose a wallet" })).toBeTruthy();
  overview.unmount();
  const view = render(<WalletReceive {...props} selectedWalletId="id1" />);
  expect(view.container.querySelector(".receive-name")?.textContent).toBe("Studio · Wallet 3");
});

test("the overview displays an exact portfolio sum above one account's u128 limit", async () => {
  const [first, second] = recordedAddresses();
  const { net } = await recordedNetwork({ balances: { [first]: (1n << 128n) - 1n, [second]: 1n } });
  const data = await loadWalletData(net, [first, second].map((address, index) => ({ id: String(index), name: `Wallet ${index}`, address })));
  render(<WalletOverview net={net} data={data} selectedWalletId="0" onSelectWallet={vi.fn()}
    onWallets={vi.fn()} onOpenWallet={vi.fn()} onGovernance={vi.fn()} />);
  expect(portfolioAmount()).toBe(`340,282,366,920,938,463,463.374607431768211456 ${net.token.symbol}`);
});

test.each(["activity", "assets"])("a payment refresh withholds earlier detail balances for %s", async screenName => {
  const Page = screenName === "activity" ? WalletActivity : WalletAssets;
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const data = await loadWalletData(net, [{ id: "waiting", name: "Sample", address }]);
  const partial = { ...data, wallets: [{ ...data.wallets[0], balance: 0n, awaitingRefresh: true as const }] };
  const props = { net, selectedWalletId: "waiting", onSelectWallet: vi.fn() };
  const view = render(<Page {...props} data={partial} />);
  const amount = () => screen.getByText("Available balance").nextElementSibling?.textContent;
  expect(amount()).toBe("Updating…");
  expect(screen.queryByText(/This wallet holds no test/)).toBeNull();
  view.rerender(<Page {...props} data={partial} hideBalances />);
  expect(amount()).toBe("••••");
  view.rerender(<Page {...props} data={data} />);
  expect(amount()).not.toBe("Updating…");
});

test("an incomplete payment refresh avoids a total across different reads", async () => {
  const [first, second] = recordedAddresses();
  const { net } = await recordedNetwork({ balances: { [second]: 5n * 10n ** 18n } });
  const data = await loadWalletData(net, [
    { id: "sent", name: "First", address: first },
    { id: "waiting", name: "Second", address: second },
  ]);
  const partial = { ...data, wallets: [data.wallets[0], { ...data.wallets[1], awaitingRefresh: true as const }] };
  const props = { net, selectedWalletId: "sent", onSelectWallet: vi.fn(), onOpenWallet: vi.fn(), onWallets: vi.fn(), onGovernance: vi.fn() };
  const view = render(<WalletOverview {...props} data={partial} />);
  expect(portfolioAmount()).toBe("Updating…");
  view.rerender(<WalletOverview {...props} data={partial} hideBalances />);
  expect(portfolioAmount()).toBe("••••");
  view.rerender(<WalletOverview {...props} data={data} />);
  expect(portfolioAmount()).toBe(formatAmount(net, data.wallets[0].balance + data.wallets[1].balance));
});

test("the overview excludes tracked balances, previews only the scoped wallet and opens it explicitly", async () => {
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
  const onWallets = vi.fn();
  const onOpenWallet = vi.fn();
  const onGovernance = vi.fn();
  const history = vi.spyOn(net.history, "forAccount");
  render(<WalletOverview net={net} data={data} selectedWalletId="held" onSelectWallet={onSelectWallet} heldIds={new Set(["held"])}
    onWallets={onWallets} onOpenWallet={onOpenWallet} onGovernance={onGovernance} />);

  expect(screen.getByText("TOTAL PORTFOLIO")).toBeTruthy();
  expect(portfolioAmount()).toBe(formatAmount(net, held.balance));
  expect(screen.getByText(/Tracked addresses are not counted/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^(Send|Receive|View activity|Validators and your vote)$/ })).toBeNull();
  expect(screen.getByRole("heading", { name: "Wallet balances" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: /^(Recent activity|Assets)$/ })).toBeNull();
  expect(history).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "View wallets" }));
  expect(onWallets).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Browse validators" }));
  expect(onGovernance).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Showing All wallets, choose a wallet" }));
  fireEvent.click(screen.getByRole("button", { name: /^Watched/ }));
  expect(screen.getByText("WALLET BALANCE")).toBeTruthy();
  expect(portfolioAmount()).toBe(formatAmount(net, watched.balance));
  expect(onSelectWallet).not.toHaveBeenCalled();
  expect(onOpenWallet).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Showing Watched, choose a wallet" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Recent activity" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Assets" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Wallet" })).toBeNull();
  await screen.findByText("No transactions yet.");
  expect(history.mock.calls.map(([address]) => address)).toEqual([second]);
  fireEvent.click(screen.getByRole("button", { name: "Open wallet" }));
  expect(onOpenWallet).toHaveBeenCalledWith("watched");
  fireEvent.click(screen.getByRole("button", { name: "Showing Watched, choose a wallet" }));
  fireEvent.click(screen.getByRole("button", { name: /^All wallets/ }));
  expect(screen.queryByRole("heading", { name: "Recent activity" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Open Main/ }));
  expect(onOpenWallet).toHaveBeenLastCalledWith("held");
  expect(onSelectWallet).not.toHaveBeenCalled();
});

test("a single-wallet preview identifies the account and protects balances when the selection is stale", async () => {
  const [address] = recordedHistories();
  const { net } = await recordedNetwork();
  const data = await loadWalletData(net, [{ id: "held", name: "Main", address }]);
  render(<WalletOverview net={net} data={data} selectedWalletId="removed" onSelectWallet={vi.fn()} hideBalances
    onWallets={vi.fn()} onOpenWallet={vi.fn()} onGovernance={vi.fn()} />);
  expect(portfolioAmount()).toBe("••••");
  expect(screen.getByRole("button", { name: "View wallets" })).toBeTruthy();
  expect(screen.getByText("Main")).toBeTruthy();
  expect(screen.queryByText(shortAddress(address))).toBeNull();
  expect(screen.queryByText(formatAmount(net, data.wallets[0].balance))).toBeNull();
  expect(screen.getByRole("heading", { name: "Assets" })).toBeTruthy();
  await screen.findAllByText(/confirmed in block \d+/);
});

/** The address as Receive shows it: one element whose text is the bare address, written in groups. */
const address = (text: string) => [...document.querySelectorAll("code.receive-address")].find(element => element.textContent === text) ?? null;

test("Receive shows tracked addresses with a clear view-only note and supports both signing and tracked wallets", async () => {
  const { net } = await recordedNetwork();
  const [own, tracked] = recordedAddresses();
  const refs: WalletReference[] = [
    { id: "tracked", name: "Tracked", kind: "watch", address: tracked, createdAt: "2026-01-01" },
    { id: "own", name: "Main", kind: "phrase", address: own, index: 0, createdAt: "2026-01-01" },
  ];
  const data = await loadWalletData(net, refs);
  // Selecting a tracked wallet shows its address + QR code alongside a view-only note.
  render(<WalletReceive net={net} data={data} selectedWalletId="tracked" onSelectWallet={() => {}} heldIds={new Set(["own"])} />);
  expect(address(tracked)).toBeTruthy();
  expect(screen.getByRole("note").textContent).toMatch(/View-only tracked address/);
  expect(screen.getByRole("option", { name: "Tracked" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Main" })).toBeTruthy();
  cleanup();

  // Selecting a signing wallet shows its address with no view-only note.
  render(<WalletReceive net={net} data={data} selectedWalletId="own" onSelectWallet={() => {}} heldIds={new Set(["own"])} />);
  expect(address(own)).toBeTruthy();
  expect(screen.queryByRole("note")).toBeNull();
  cleanup();

  // With no wallets in the profile, Receive asks to add a wallet first.
  const empty = await loadWalletData(net, []);
  render(<WalletReceive net={net} data={empty} selectedWalletId="" onSelectWallet={() => {}} heldIds={new Set()} />);
  expect(screen.getByText("Add a wallet first.")).toBeTruthy();
});

test("Receive names the wallet it shows, copies that address, and keeps its picker on it", async () => {
  const { net } = await recordedNetwork();
  const [first, second] = recordedAddresses();
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    // A tracked address is selected: the card shows and copies the tracked address with a view-only note.
    const withTracked: WalletReference[] = [{ id: "own", name: "Main", kind: "phrase", address: first, index: 0, createdAt: "2026-01-01" }, { id: "tracked", name: "Tracked", kind: "watch", address: second, createdAt: "2026-01-01" }];
    const tracked = await loadWalletData(net, withTracked);
    render(<WalletReceive net={net} data={tracked} selectedWalletId="tracked" onSelectWallet={() => {}} heldIds={new Set(["own"])} />);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("tracked");
    expect(screen.getByText("Tracked", { selector: "strong" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(writeText).toHaveBeenCalledWith(second);
    cleanup();

    // Two held wallets: the picker's value is the wallet whose address is shown and copied.
    const bothHeld: WalletReference[] = [{ id: "a", name: "First", kind: "phrase", address: first, index: 0, createdAt: "2026-01-01" }, { id: "b", name: "Second", kind: "phrase", address: second, index: 1, createdAt: "2026-01-01" }];
    const held = await loadWalletData(net, bothHeld);
    render(<WalletReceive net={net} data={held} selectedWalletId="b" onSelectWallet={() => {}} heldIds={new Set(["a", "b"])} />);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("b");
    expect(address(second)).toBeTruthy();
    writeText.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(writeText).toHaveBeenCalledWith(second);
  } finally { vi.unstubAllGlobals(); }
});

test("Receive keeps clipboard feedback with the displayed address and handles a missing clipboard", async () => {
  const { net } = await recordedNetwork();
  const [first, second] = recordedAddresses();
  const data = await loadWalletData(net, [
    { id: "a", name: "Main", address: first },
    { id: "b", name: "Savings", address: second }
  ]);
  const props = { net, data, onSelectWallet() {} };
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const writeText = vi.fn(() => pending);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    const view = render(<WalletReceive {...props} selectedWalletId="a" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(writeText).toHaveBeenCalledWith(first);
    view.rerender(<WalletReceive {...props} selectedWalletId="b" />);
    await act(async () => { finish(); await pending; });
    expect(screen.queryByText("Address copied")).toBeNull();
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(screen.getByText("Clipboard unavailable")).toBeTruthy();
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

test.each([[0, "Withdrawn"], [1, "1 validator"], [2, "2 validators"]] as const)(
  "Activity labels a vote with %i entries", async (count, label) => {
    const { net } = await recordedNetwork();
    const [address] = recordedHistories();
    const wallet = { id: "wallet", name: "Sample", address };
    const data = await loadWalletData(net, [wallet]);
    const page = await net.history.forAccount(address);
    const row = page.items.find(item => item.block);
    if (!row) throw new Error("A confirmed row is required.");
    const entries = Array.from({ length: count }, (_, i) => ({ validator: "sample" + i, basisPoints: 10000 / count }));
    const items = [{ ...row, details: { kind: "vote" as const, entries } }];
    vi.spyOn(net.history, "forAccount").mockResolvedValue({ ...page, items, hasNext: false });
    const { container } = render(<WalletActivity net={net} data={data} selectedWalletId={wallet.id} onSelectWallet={() => {}} />);
    await screen.findAllByText(/confirmed in block \d+/);
    const field = [...container.querySelectorAll("details dt")].find(node => node.textContent === "Vote");
    expect(field?.nextElementSibling?.textContent).toBe(label);
  },
);

test.each(["foreign", "none"] as const)("Activity explains an unreadable selection (%s)", async mode => {
  const { net } = await recordedNetwork();
  const ref = { id: "example", name: "Selected", address: "other-network-fixture" };
  const data = await loadWalletData(net, [ref]);
  expect(data.unreadable[0]?.ref.id).toBe(ref.id);
  const history = vi.spyOn(net.history, "forAccount");
  render(<WalletActivity net={net} data={data} selectedWalletId={mode === "foreign" ? ref.id : ""} onSelectWallet={() => {}} />);
  expect(screen.getByText(mode === "foreign"
    ? "Select a wallet that can be read on this network."
    : "Select a wallet to read its activity.")).toBeTruthy();
  expect(history).not.toHaveBeenCalled();
});

test.each(["iso", "ifc"] as const)("Activity shows other years in the collapsed %s date", async calendar => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const wallet = { id: "wallet", name: "Sample", address };
  const data = await loadWalletData(net, [wallet]);
  const page = await net.history.forAccount(address);
  const record = page.items.find(item => item.block);
  if (!record?.block) throw new Error("A confirmed row is required.");
  const block = record.block;
  const times = ["2029-01-01T00:05Z", "2028-12-31T23:55Z", "2028-06-17T12:34Z", "2028-01-01T00:05Z"];
  const items = times.map((time, index) => ({
    ...record, id: String(index + 1).repeat(64),
    block: { ...block, time: { chain: 1n, unix: BigInt(Date.parse(time) / 1000) } },
  }));
  vi.spyOn(net.history, "forAccount").mockResolvedValue({ ...page, items, hasNext: false });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2029-01-01T00:10Z"));
    const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}}
      calendar={calendar} compact={calendar === "ifc"} />);
    await screen.findAllByText(/confirmed in block \d+/);
    const labels = [...container.querySelectorAll(".wt-when time")].map(element => element.textContent);
    expect(labels).toEqual(calendar === "iso"
      ? ["1 Jan, 00:05", "31 Dec 2028, 23:55", "17 Jun 2028, 12:34", "1 Jan 2028, 00:05"]
      : ["1 Jan, 00:05", "Year Day 2028, 23:55", "Leap Day 2028, 12:34", "1 Jan 2028, 00:05"]);
  } finally { vi.useRealTimers(); }
});

test.each(["available", "retry", "empty"] as const)("private Activity shows only incoming lock status when %s", async mode => {
  const { net } = await recordedNetwork();
  const [address, sender] = recordedAddresses();
  const data = await loadWalletData(net, [{ id: "w", name: "Main", address }]);
  const read = vi.spyOn(activityRows, "incomingLockRows");
  if (mode === "retry") read.mockRejectedValueOnce(new Error("Read failed"));
  read.mockResolvedValue(mode === "empty" ? [] : [{
    id: "sample-lock", type: "TIME_LOCK", headline: "Incoming 25 OAK", sender, height: 731, fee: 0n,
    memo: "Lock note", finalized: null, direction: "received", lines: [],
  }]);
  const page = (hideBalances: boolean, compact = false) =>
    <WalletActivity net={net} data={data} selectedWalletId="w" onSelectWallet={() => {}} hideBalances={hideBalances} compact={compact} />;
  try {
    const { container, rerender } = render(page(true));
    await act(async () => {});
    const heading = () => screen.queryByRole("heading", { name: "Incoming locks" });
    if (mode === "empty") {
      expect(read).toHaveBeenCalled();
      expect(heading()).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      return;
    }
    if (mode === "retry") {
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Some incoming locks could not be checked.");
      expect(heading()).toBeTruthy();
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await act(async () => {});
      expect(read).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).toBeNull();
    }
    expect(heading()).toBeTruthy();
    expect(container.querySelector(".wt-locks")?.textContent).toBe("Incoming locks");
    expect(container.querySelector(".wt-locks [title], .wt-locks details")).toBeNull();
    rerender(page(false));
    const row = await screen.findByText(/Incoming 25 OAK/);
    expect(row.textContent).toContain("731");
    expect(container.querySelector(".wt-locks [title]")?.getAttribute("title")).toBe(sender);
    rerender(page(true));
    expect(container.querySelector(".wt-locks")?.textContent).toBe("Incoming locks");
    expect(screen.queryByText("Lock note")).toBeNull();
    rerender(page(true, true));
    expect(heading()).toBeNull();
  } finally {
    read.mockRestore();
  }
});

test.each([true, false])("Activity distinguishes a filtered first page from no history in compact mode %s", async compact => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const data = await loadWalletData(net, [{ id: "wallet", name: "Sample", address }]);
  const original = net.history.forAccount.bind(net.history);
  const page = await original(address);
  const history = vi.spyOn(net.history, "forAccount").mockImplementation(async (_, options) =>
    options?.page === 2 ? { ...page, hasNext: false } : { ...page, items: [], hasNext: true, skipped: 0 });
  try {
    render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} compact={compact} />);
    expect(await screen.findByText("No transactions on this page.")).toBeTruthy();
    expect(screen.queryByText("No transactions yet.")).toBeNull();
    if (compact) expect(screen.queryByRole("button", { name: "Older" })).toBeNull();
    else {
      fireEvent.click(screen.getByRole("button", { name: "Older" }));
      await screen.findAllByText(/confirmed in block \d+/);
    }
  } finally {
    history.mockRestore();
  }
});

test("private address filters remove all parties from Activity rows, details and search", async () => {
  const { net } = await recordedNetwork();
  const [address, other] = recordedAddresses();
  const data = await loadWalletData(net, [{ id: "wallet", name: "Example", address }]);
  const read = net.history.forAccount.bind(net.history);
  vi.spyOn(net.history, "forAccount").mockImplementation(async (...args) => {
    const page = await read(...args);
    const transfer = { ...page.items[0], sender: address, direction: "sent" as const, memo: "orchard",
      details: { kind: "transfer" as const, recipients: [{ address: other, amount: 5n }, { address, amount: 1n }] } };
    return { ...page, items: [transfer] };
  });
  const page = (hidden: boolean, compact = false) =>
    <WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} hideBalances={hidden} compact={compact} />;
  const { container, rerender } = render(page(false));
  await screen.findByText("orchard");
  const row = () => container.querySelector<HTMLDetailsElement>("details.tx-detail");
  const id = row()!.querySelector("dd code")!.textContent!;
  const search = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  search(other.slice(-12));
  expect(row()).toBeTruthy();
  rerender(page(true));
  expect(row()).toBeNull();
  search(address.slice(-12));
  expect(row()).toBeNull();
  for (const word of ["orchard", id]) {
    search(word);
    expect(row()).toBeTruthy();
  }
  const check = () => {
    for (const party of [address, other]) {
      expect(row()!.outerHTML.includes(party)).toBe(false);
      expect(row()!.textContent!.includes(shortAddress(party))).toBe(false);
    }
    expect(row()!.querySelector(".tx-party")!.textContent).toContain("••••");
    expect(row()!.querySelector("[aria-label^='Copy address']")).toBeNull();
  };
  row()!.open = true;
  fireEvent(row()!, new Event("toggle"));
  check();
  rerender(page(true, true));
  check();
  rerender(page(false));
  expect(row()!.outerHTML.includes(other)).toBe(true);
});

test("private address filters disable party ordering and omit the validator address from Current vote", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const data = await loadWalletData(net, [{ id: "wallet", name: "Example", address }]);
  const [wallet] = data.wallets;
  const [validator] = data.validators;
  const info = { ...wallet.info, vote: [{ validator: validator.name, basisPoints: 10000 }] };
  const page = (hidden: boolean) => <WalletActivity net={net} data={{ ...data, wallets: [{ ...wallet, info }] }}
    selectedWalletId="wallet" onSelectWallet={() => {}} hideBalances={hidden} />;
  const { rerender } = render(page(false));
  await screen.findAllByText(/confirmed in block \d+/);
  fireEvent.click(screen.getByRole("button", { name: "Sort by Details" }));
  fireEvent.click(screen.getByRole("button", { name: "Current vote" }));
  const vote = () => screen.getByRole("list", { name: "Vote allocation" });
  expect(vote().outerHTML.includes(validator.address)).toBe(true);
  rerender(page(true));
  expect(vote().outerHTML.includes(validator.address)).toBe(false);
  expect(vote().textContent).toContain(validator.name);
  expect(screen.queryByRole("button", { name: /Sort by Details/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Sort by (Date.*|Block), currently descending/ })).toBeTruthy();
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

test("an expanded custom asset transfer shows each recipient's amount in that asset, with its ID, and the fee in the network coin", async () => {
  const [address, other] = recordedAddresses();
  const { net } = await recordedNetwork();
  const forAccount = net.history.forAccount.bind(net.history);
  const assetId = "cd".repeat(32);
  vi.spyOn(net.history, "forAccount").mockImplementation(async (...args) => {
    const page = await forAccount(...args);
    const [first, ...rest] = page.items;
    const asset = { id: assetId, symbol: "SWP", decimals: 2 };
    const custom = { ...first, asset, sender: address, direction: "sent" as const, fee: 9_875_000_000_000n, details: { kind: "transfer" as const, recipients: [{ address: other, amount: 5_000n }, { address, amount: 25n }] } };
    return { ...page, items: [custom, ...rest] };
  });
  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  const transaction = container.querySelectorAll("details")[0];
  const rows = [...transaction.querySelectorAll("dl > div")].map(div => [div.querySelector("dt")!.textContent, div.querySelector("dd")!.textContent] as const);
  const amountsOf = (label: string) => rows.filter(([name]) => name === label).map(([, value]) => value);
  const named = "(asset cdcd…cdcd, named by its creator)";
  expect(amountsOf(other)).toEqual([`50 SWP ${named}`]);
  // The sender's own address also names the "Sender" row: only the recipient row is an amount.
  expect(amountsOf(address)).toContain(`0.25 SWP ${named}`);
  expect(amountsOf("Asset")).toEqual([assetId]);
  // The network fee stays in the network coin.
  expect(amountsOf("Fee")).toEqual([formatAmount(net, 9_875_000_000_000n)]);
  expect(transaction.querySelector("summary")?.textContent).toContain(`50.25 SWP ${named}`);
  // An ordinary symbol raises no warning.
  expect(amountsOf("Check the asset")).toEqual([]);
});

test("selecting another account clears the rows of the previous one at once and never recomputes them with the new address", async () => {
  const [first, second] = recordedAddresses();
  const { net } = await recordedNetwork();
  const forAccount = net.history.forAccount.bind(net.history);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const locks = vi.spyOn(activityRows, "incomingLockRows").mockImplementation(async (_net, address) => {
    if (address === first) return [{ id: "first-lock", type: "TIME_LOCK", headline: "Incoming lock for First", height: 5, sender: second, fee: 0n, memo: "", finalized: null, direction: "received", lines: [] }];
    await gate;
    return [];
  });
  let hold = false;
  vi.spyOn(net.history, "forAccount").mockImplementation(async (account, ...rest) => {
    const page = await forAccount(account, ...rest);
    if (hold && account === second) await gate;
    return page;
  });
  const refs: WalletReference[] = [
    { id: "a", name: "First", kind: "watch", address: first, createdAt: "2026-01-01" },
    { id: "b", name: "Second", kind: "watch", address: second, createdAt: "2026-01-01" },
  ];
  const data = await loadWalletData(net, refs);
  const view = render(<WalletActivity net={net} data={data} selectedWalletId="a" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  await screen.findByText(/Incoming lock for First/);
  const picker = screen.getByRole("combobox", { name: "Wallet" });
  picker.focus();
  expect(document.querySelectorAll("details").length).toBeGreaterThan(0);
  hold = true;
  view.rerender(<WalletActivity net={net} data={data} selectedWalletId="b" onSelectWallet={() => {}} />);
  expect(document.querySelectorAll("details")).toHaveLength(0);
  expect(screen.getByRole("status").textContent).toBe("Reading the history…");
  expect(document.activeElement === picker).toBe(true);
  expect(screen.queryByText(/Incoming lock for First/)).toBeNull();
  await act(async () => release());
  await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  locks.mockRestore();
});

test("the portfolio scope menu hands the focus back to its button on Escape and on a choice, but not on a press elsewhere", async () => {
  const [first, second] = recordedAddresses();
  const { net } = await recordedNetwork();
  const refs: WalletReference[] = [
    { id: "held", name: "Main", kind: "phrase", address: first, index: 0, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: second, createdAt: "2026-01-01" },
  ];
  const data = await loadWalletData(net, refs);
  render(<WalletOverview net={net} data={data} selectedWalletId="held" onSelectWallet={() => {}} heldIds={new Set(["held"])}
    onWallets={vi.fn()} onOpenWallet={vi.fn()} onGovernance={vi.fn()} />);
  const button = () => screen.getByRole("button", { name: /^Showing .*, choose a wallet$/ });
  fireEvent.click(button());
  const option = screen.getByRole("button", { name: /^Watched/ });
  option.focus();
  fireEvent.keyDown(option, { key: "Escape" });
  expect(screen.queryByRole("button", { name: /^Watched/ })).toBeNull();
  expect(document.activeElement).toBe(button());
  fireEvent.click(button());
  const choice = screen.getByRole("button", { name: /^Watched/ });
  choice.focus();
  fireEvent.click(choice);
  expect(document.activeElement).toBe(button());
  // A press outside closes the menu and leaves the focus where the holder put it.
  fireEvent.click(button());
  const elsewhere = screen.getByRole("button", { name: "Open wallet" });
  elsewhere.focus();
  fireEvent.pointerDown(elsewhere);
  expect(screen.queryByRole("group", { name: "Wallets" })).toBeNull();
  expect(document.activeElement).toBe(elsewhere);
});

test("a received asset named like the coin never reads like the coin in a collapsed row, and its row says to check it", async () => {
  const [address, other] = recordedAddresses();
  const { net } = await recordedNetwork();
  const forAccount = net.history.forAccount.bind(net.history);
  const fakeId = "cc".repeat(32);
  vi.spyOn(net.history, "forAccount").mockImplementation(async (...args) => {
    const page = await forAccount(...args);
    const [first, ...rest] = page.items;
    const coin = { ...first, sender: other, direction: "received" as const, details: { kind: "transfer" as const, recipients: [{ address, amount: 500_000_000_000_000_000_000n }] } };
    const fake = { ...coin, id: "ab".repeat(32), asset: { id: fakeId, symbol: "ROOT", decimals: 18 } };
    return { ...page, items: [coin, fake, ...rest] };
  });
  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  const [coinRow, fakeRow] = [...container.querySelectorAll("details")];
  const amount = (row: Element) => row.querySelector("summary .tx-amount")?.textContent;
  const factsOf = (row: Element) => [...row.querySelectorAll("dl > div")].map(div => [div.querySelector("dt")!.textContent, div.querySelector("dd")!.textContent] as const);
  expect(amount(coinRow)).toBe(formatAmount(net, 500_000_000_000_000_000_000n));
  expect(amount(fakeRow)).toBe("500 ROOT (asset cccc…cccc, named by its creator)");
  expect(amount(fakeRow)).not.toBe(amount(coinRow));
  expect(factsOf(coinRow).some(([name]) => name === "Check the asset")).toBe(false);
  const warning = factsOf(fakeRow).find(([name]) => name === "Check the asset");
  expect(warning?.[1]).toContain("This is not the network's coin");
  expect(warning?.[1]).toContain("cccc…cccc");
});
