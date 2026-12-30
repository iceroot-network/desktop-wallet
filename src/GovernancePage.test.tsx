// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network, ValidatorStatus } from "./chainTypes";
import { REQUEST_TIMEOUT_MS } from "./heartwood";
import { WalletGovernance } from "./GovernancePage";
import { accountDetails, heartwoodOf } from "./heartwoodNetwork";
import { formatShare, shortAddress } from "./WalletPages";
import { formatAmount, loadWalletData, safeText, uptime, type WalletData } from "./walletData";
import type { WalletReference } from "./storage";
import { addressFor } from "./test/addresses";
import { RECORDED } from "./test/heartwoodReplay";
import { recordedAddresses, recordedNetwork } from "./test/replay";
import { loadSheet, reachable } from "./test/stylesheets";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readdirSync(path: URL, options: { recursive: true }): string[];
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
/** The src directory, which holds this file. Built from a variable: Vite rewrites a literal one. */
const here: string = "./";
const src = new URL(here, import.meta.url);
/** Every stylesheet under src/, since the build puts them all into the one sheet every page loads. */
const sheets = fs.readdirSync(src, { recursive: true }).map(path => path.split("\\").join("/")).filter(path => path.endsWith(".css")).sort().map(file => loadSheet(file));

let net: Network;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
});
afterEach(() => { cleanup(); });

/** Replay the whole allocation through the account reader for a tracked wallet. */
async function trackedWallet(): Promise<{ wallet: WalletReference; data: WalletData }> {
  const [address] = recordedAddresses();
  const wallet: WalletReference = { id: "tracked", name: "Tracked", kind: "watch", address, createdAt: "2026-01-01" };
  const [first, second] = RECORDED.validators.validators;
  const vote = [{ validator: first.name, basis_points: 6_000 }, { validator: second.name, basis_points: 4_000 }];
  const { net: voting } = await recordedNetwork({ overrides: { "/account/details": { ...RECORDED.details, address, vote } } });
  return { wallet, data: await loadWalletData(voting, [wallet]) };
}

const block = { index: 600, hash: "b".repeat(64) };
const listed = Array.from({ length: 60 }, (_, i) => {
  const sample = RECORDED.validators.validators[0];
  return {
    ...sample, name: "v" + String.fromCharCode(97 + Math.floor(i / 26), 97 + i % 26),
    address: addressFor("directory-" + i), status: "active",
    ranking: { ...sample.ranking, rank: i + 1, seated: i < 53, within_cutoff: i < 53 },
  };
});
const listing = { block_identifier: block, validators: listed, next_offset: null, total_count: listed.length };
const roster = { block_identifier: block, validators: listed.slice(1, 54).map(({ address, name }) => ({ address, name })), seats: 53 };

async function directoryPage(round: unknown, directory: unknown = listing) {
  const { net, requests } = await recordedNetwork({ overrides: { "/validator/list": directory, "/round/validators": round } });
  const data = await loadWalletData(net, []);
  expect(requests).not.toContain("POST /round/validators");
  const page = <WalletGovernance net={net} data={data} selectedWalletId="" onSelectWallet={() => {}} selected={null} directoryOnly />;
  return { page, requests };
}

const metric = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent;

test("standby uses the round seats, even when the first ranked validator has no seat", async () => {
  const { page, requests } = await directoryPage(roster);
  render(page);
  const standby = await screen.findByRole("button", { name: "Standby 7" });
  expect(metric("Registered")).toBe("60");
  expect(metric("Seated")).toBe("53");
  expect(metric("Standby")).toBe("7");
  fireEvent.click(standby);
  expect(screen.getAllByRole("button", { name: /^Details for / })).toHaveLength(7);
  expect(screen.getByRole("button", { name: "Details for " + listed[0].name })).toBeTruthy();
  const select = screen.getByLabelText("Filter validators by status");
  fireEvent.change(select, { target: { value: "seated" } });
  expect(screen.queryByRole("button", { name: "Details for " + listed[0].name })).toBeNull();
  expect(screen.getByRole("button", { name: "Details for " + listed[53].name })).toBeTruthy();
  expect(requests.filter(route => route === "POST /round/validators")).toHaveLength(1);
  expect(requests).not.toContain("POST /finality/validator");
});

test("a resigned seat holder is seated and a resigned non-holder is never on standby", async () => {
  const validators = listed.slice(0, 3).map((v, i) => i === 0 ? v : { ...v, status: "resigned_permanent" });
  const { page } = await directoryPage({ ...roster, validators: [validators[1]], seats: 1 }, { ...listing, validators, total_count: 3 });
  render(page);
  fireEvent.click(await screen.findByRole("button", { name: "Seated 1" }));
  expect(metric("Registered")).toBe("1");
  expect(metric("Standby")).toBe("1");
  expect(screen.getByRole("button", { name: "Details for " + validators[1].name })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Filter validators by status"), { target: { value: "standby" } });
  expect(screen.getAllByRole("button", { name: /^Details for / })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Details for " + validators[0].name })).toBeTruthy();
});

test.each([
  ["unavailable", new Error("offline")],
  ["different block", { block_identifier: { ...block, hash: "c".repeat(64) }, validators: [listed[1]], seats: 1 }],
  ["missing seat", { ...roster, validators: [listed[1]], seats: 2 }],
  ["duplicate seat", { ...roster, validators: [listed[0], listed[0]], seats: 2 }],
  ["wrong holder", { ...roster, validators: [{ ...listed[1], name: "changed" }], seats: 1 }],
] as const)("an invalid roster leaves the directory usable: %s", async (_, round) => {
  const { page } = await directoryPage(round, { ...listing, validators: listed.slice(0, 3), total_count: 3 });
  render(page);
  await screen.findByText("Seat data unavailable.");
  expect(metric("Registered")).toBe("3");
  for (const label of ["Seated", "Standby"]) {
    expect(metric(label)).toBe("—");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: label + " —" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLOptionElement>("option", { name: new RegExp(label, "i") }).disabled).toBe(true);
  }
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Registered 3" }).disabled).toBe(false);
});

test("a verified empty roster differs from missing seat data", async () => {
  const { page } = await directoryPage({ ...roster, validators: [], seats: 0 }, { ...listing, validators: listed.slice(0, 2), total_count: 2 });
  render(page);
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Seated 0" });
  expect(button.disabled).toBe(false);
  expect(metric("Standby")).toBe("2");
  expect(screen.queryByText("Seat data unavailable.")).toBeNull();
});

test("a late roster cannot replace the current network's seat data", async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise(done => { resolve = done; });
  const small = { ...listing, validators: listed.slice(0, 2), total_count: 2 };
  const first = await directoryPage(() => pending, small);
  const second = await directoryPage({ ...roster, validators: [listed[0]], seats: 1 }, small);
  const { rerender } = render(first.page);
  expect(metric("Standby")).toBe("—");
  rerender(second.page);
  fireEvent.click(await screen.findByRole("button", { name: "Standby 1" }));
  await act(async () => resolve({ ...roster, validators: [], seats: 0 }));
  expect(metric("Seated")).toBe("1");
  expect(screen.queryByRole("button", { name: "Details for " + listed[0].name })).toBeNull();
  expect(screen.getByRole("button", { name: "Details for " + listed[1].name })).toBeTruthy();
});

async function changingSeats() {
  const directory = { ...listing, validators: listed.slice(0, 2), total_count: 2 };
  const { net } = await recordedNetwork({ overrides: {
    "/validator/list": directory, "/round/validators": { ...roster, validators: [listed[0]], seats: 1 },
  } });
  const data = await loadWalletData(net, []);
  const page = (view: WalletData) =>
    <WalletGovernance net={net} data={view} selectedWalletId="" onSelectWallet={() => {}} selected={null} directoryOnly />;
  const { rerender } = render(page(data));
  await screen.findByRole("button", { name: "Standby 1" });
  const reader = vi.spyOn(heartwoodOf(net)!.reader, "roundValidators");
  function advance(block: string, validators = [...data.validators]) {
    let finish!: (seats: Map<string, string>) => void;
    reader.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    rerender(page({ ...data, validators, directoryBlock: block }));
    expect(reader).toHaveBeenLastCalledWith(block);
    return (seat: typeof listed[number]) => act(async () => finish(new Map([[seat.address, seat.name]])));
  }
  return { advance, rerender, data };
}

test.each(["seated", "standby"])("keeps the %s filter and verified rows until the next roster arrives", async filter => {
  const { advance } = await changingSeats();
  const select = screen.getByLabelText<HTMLSelectElement>("Filter validators by status");
  fireEvent.change(select, { target: { value: filter } });
  const before = filter === "seated" ? 0 : 1;
  const details = () => screen.getAllByRole("button", { name: /^Details for / }).map(row => row.getAttribute("aria-label"));
  const metrics = screen.getByText("Seated", { selector: "dt" }).closest("dl")!;
  const finish = advance("next");
  expect(select.value).toBe(filter);
  expect(details()).toEqual(["Details for " + listed[before].name]);
  expect(metrics.getAttribute("aria-busy")).toBe("true");
  for (const label of ["Seated", "Standby"]) {
    expect(metric(label)).toBe("1");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: label + " 1" }).disabled).toBe(false);
  }
  await finish(listed[1]);
  expect(select.value).toBe(filter);
  expect(details()).toEqual(["Details for " + listed[1 - before].name]);
  expect(metrics.getAttribute("aria-busy")).toBe("false");
});

test("successive block updates cannot extend the life of stale seats", async () => {
  const { advance } = await changingSeats();
  vi.useFakeTimers();
  try {
    advance("slow");
    act(() => vi.advanceTimersByTime(REQUEST_TIMEOUT_MS / 2));
    const finish = advance("slower");
    expect(metric("Seated")).toBe("1");
    act(() => vi.advanceTimersByTime(REQUEST_TIMEOUT_MS / 2));
    expect(metric("Seated")).toBe("—");
    await finish(listed[1]);
    expect(metric("Seated")).toBe("1");
  } finally {
    vi.useRealTimers();
  }
});

test("the seat snapshot swaps together with its directory", async () => {
  const { advance, data } = await changingSeats();
  const finish = advance("changed", data.validators.slice(0, 1));
  expect(metric("All validators")).toBe("2");
  expect(metric("Standby")).toBe("1");
  await finish(listed[0]);
  expect(metric("All validators")).toBe("1");
  expect(metric("Standby")).toBe("0");
});

test("a failed refresh discards the last roster and ignores late responses", async () => {
  const { advance } = await changingSeats();
  const late = advance("slow");
  const finish = advance("newer");
  await finish(listed[2]); // The holder is missing from this directory.
  await late(listed[1]);
  expect(screen.getByText("Seat data unavailable.")).toBeTruthy();
  expect(metric("Seated")).toBe("—");
  expect(metric("Standby")).toBe("—");
  const recover = advance("retry");
  expect(metric("Seated")).toBe("—");
  await recover(listed[1]);
  expect(metric("Seated")).toBe("1");
});

test("an unavailable seat notice stays in place while the same connection retries", async () => {
  const { advance, data, rerender } = await changingSeats();
  await advance("missing")(listed[2]);
  const notice = screen.getByText("Seat data unavailable.");
  const retry = advance("retry", data.validators.slice(0, 1));
  expect(screen.getByText("Seat data unavailable.")).toBe(notice);
  expect(metric("All validators")).toBe("1");
  expect(metric("Seated")).toBe("—");
  expect(metric("Standby")).toBe("—");
  await retry(listed[2]);
  expect(screen.getByText("Seat data unavailable.")).toBe(notice);
  await advance("recovered")(listed[1]);
  expect(screen.queryByText("Seat data unavailable.")).toBeNull();
  expect(metric("Seated")).toBe("1");

  await advance("missing-again")(listed[2]);
  expect(screen.getByText("Seat data unavailable.")).toBeTruthy();
  const other = await directoryPage(roster);
  rerender(other.page);
  expect(screen.queryByText("Seat data unavailable.")).toBeNull();
  await screen.findByRole("button", { name: "Seated 53" });
});

test("a new connection cannot borrow seats from the previous directory", async () => {
  const { rerender } = await changingSeats();
  const other = await directoryPage({ ...roster, validators: [], seats: 0 });
  rerender(other.page);
  expect(metric("Seated")).toBe("—");
  await screen.findByRole("button", { name: "Seated 0" });
});

test("an incomplete directory clears prior rows and seats until a retry succeeds", async () => {
  const { page } = await directoryPage(roster);
  const { rerender } = render(page);
  await screen.findByRole("button", { name: "Standby 7" });
  let finish!: () => void;
  const retry = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const unavailable: WalletData = { ...page.props.data, validators: [], directoryBlock: undefined, directoryUnavailable: true };
  rerender(<WalletGovernance {...page.props} data={unavailable} retryDirectory={retry} />);
  for (const label of ["All validators", "Registered", "Seated", "Standby"]) expect(metric(label)).toBe("—");
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByText("Seat data unavailable.")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Could not load all validators. Check your connection and try again.");
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Retry" });
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(retry).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(button.disabled).toBe(false);
  rerender(page);
  await screen.findByRole("button", { name: "Standby 7" });
  expect(metric("All validators")).toBe("60");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("mixed directory pages cannot be combined with a roster", async () => {
  const parts = [
    { ...listing, validators: listed.slice(0, 2), total_count: 3, next_offset: 2 },
    { ...listing, validators: listed.slice(2, 3), total_count: 3, block_identifier: { ...block, index: 601 } },
  ];
  const { page, requests } = await directoryPage(roster, () => parts.shift());
  render(page);
  expect(metric("Registered")).toBe("3");
  expect(screen.getByText("Seat data unavailable.")).toBeTruthy();
  expect(requests).not.toContain("POST /round/validators");
});

/** The "This wallet's vote" panel. */
const yourVote = () => within(screen.getByRole("heading", { name: "This wallet's vote" }).closest("section")!);

test.each([
  { status: "resigned_permanent", kind: "phrase", offered: true },
  { status: "resigned_permanent", kind: "watch", offered: false },
  { status: "resigned_temporary", kind: "phrase", offered: false },
  { status: "active", kind: "phrase", offered: false },
] as const)("the voting shortcut respects $status and $kind access", async ({ status, kind, offered }) => {
  const [address] = recordedAddresses();
  const wallet: WalletReference = { id: "sample", name: "Sample", kind, address, createdAt: "2026-01-01" };
  const sample = await recordedNetwork({ overrides: {
    "/account/details": { address, ever_validator: true, validator: { name: "alder", status } },
  } });
  const data = await loadWalletData(sample.net, [wallet]);
  render(<WalletGovernance net={sample.net} data={data} selectedWalletId={wallet.id}
    onSelectWallet={() => {}} selected={wallet} onVote={() => {}} />);
  expect(!!screen.queryByRole("button", { name: "Go to voting" })).toBe(offered);
});

test("an omitted vote on a matching account shows no votes", async () => {
  const { wallet } = await trackedWallet();
  const data = await loadWalletData(net, [wallet]);
  render(<WalletGovernance net={net} data={data} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);
  expect(screen.getByText("This wallet does not vote.")).toBeTruthy();
  expect(screen.getByText("0 validators")).toBeTruthy();
  expect(screen.queryByText("Vote status unavailable")).toBeNull();
});

test("an invalid vote has no validator count or allocation", async () => {
  const { wallet } = await trackedWallet();
  const { net: invalid } = await recordedNetwork({ overrides: {
    "/account/details": { ...RECORDED.details, address: wallet.address, vote: null },
  } });
  const data = await loadWalletData(invalid, [wallet]);
  render(<WalletGovernance net={invalid} data={data} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);
  expect(screen.getByText("Vote status unavailable")).toBeTruthy();
  expect(screen.queryByText("0 validators")).toBeNull();
  expect(screen.queryByRole("list", { name: "Vote allocation" })).toBeNull();
});

test("a tracked wallet's vote shows as the node reports it, read-only, with no way to Voting when the profile cannot sign", async () => {
  const { wallet, data } = await trackedWallet();
  const { vote } = data.wallets[0].info;
  expect(vote.length).toBeGreaterThan(0);
  render(<WalletGovernance net={net} data={data} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);

  // Each validator shows its name, vote share and the same shortened address as the directory.
  const listed = new Map(data.validators.map(validator => [validator.name, validator.address]));
  expect(vote.every(entry => listed.has(entry.validator))).toBe(true);
  expect(yourVote().getAllByRole("listitem").map(item => [item.querySelector("strong")?.textContent, item.querySelector("span")?.textContent, item.querySelector("code")?.textContent]))
    .toEqual(vote.map(entry => [safeText(entry.validator), formatShare(entry.basisPoints), shortAddress(listed.get(entry.validator)!)]));
  for (const name of [/^Choose a vote$/, /^Register as a validator$/, /^Open Voting$/]) expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.getByRole("heading", { name: "Validator directory" })).toBeTruthy();
});

test("a voted name the validator list no longer holds shows no address, and privacy mode still shows the others", async () => {
  const { wallet, data } = await trackedWallet();
  const [gone, ...others] = data.wallets[0].info.vote;
  expect(others.length).toBeGreaterThan(0);
  const listed = new Map(data.validators.map(validator => [validator.name, validator.address]));
  const without = { ...data, validators: data.validators.filter(validator => validator.name !== gone.validator) };
  render(<WalletGovernance net={net} data={without} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} hideBalances />);
  expect(yourVote().getAllByRole("listitem").map(item => [item.querySelector("strong")?.textContent, item.querySelector("code")?.textContent ?? null]))
    .toEqual([[safeText(gone.validator), null], ...others.map(entry => [safeText(entry.validator), shortAddress(listed.get(entry.validator)!)])]);
});

test("the full validator address appears on hover or expansion and wraps on any screen", async () => {
  const { wallet, data } = await trackedWallet();
  const { container } = render(<WalletGovernance net={net} data={data} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);
  const addresses = [...container.querySelectorAll(".vote-current details > code")];
  expect(addresses.map(address => address.textContent)).toEqual(data.wallets[0].info.vote.map(entry => data.validators.find(validator => validator.name === entry.validator)?.address));
  for (const address of addresses) {
    const details = address.closest("details")!;
    const summary = details.querySelector("summary")!;
    expect(summary.title).toBe(address.textContent);
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    const elements: Element[] = [];
    for (let node: Element | null = address; node && node !== container; node = node.parentElement) elements.push(node);
    const declared = (...properties: string[]) => elements.flatMap(element => properties.flatMap(property => reachable(sheets, element, property, "screen")));
    expect(reachable(sheets, address, "overflow-wrap", "screen")).toContain("anywhere");
    // On a line of its own: the whole width of its item's flex row, which wraps.
    const item = details.parentElement!;
    expect(item.tagName).toBe("LI");
    expect(reachable(sheets, item, "display", "screen")).toContain("flex");
    expect(reachable(sheets, item, "flex-wrap", "screen")).toContain("wrap");
    expect(reachable(sheets, details, "flex-basis", "screen")).toContain("100%");
    expect(declared("overflow-wrap", "word-wrap").filter(value => value !== "anywhere")).toEqual([]);
    expect(declared("white-space").filter(value => !["normal", "pre-wrap", "pre-line", "break-spaces"].includes(value))).toEqual([]);
    expect(declared("text-wrap", "text-wrap-mode").filter(value => !["wrap", "balance", "pretty", "stable"].includes(value))).toEqual([]);
    expect(declared("text-overflow").filter(value => value !== "clip")).toEqual([]);
    expect(declared("line-clamp", "-webkit-line-clamp").filter(value => value !== "none")).toEqual([]);
  }
}, 30_000);

test("a profile without a wallet is told there is no vote to show", async () => {
  const data = await loadWalletData(net, []);
  render(<WalletGovernance net={net} data={data} selectedWalletId="" onSelectWallet={() => {}} selected={null} />);
  expect(yourVote().getByText("No wallet yet, so there is no vote to show. Create or import a wallet to vote.")).toBeTruthy();
  expect(yourVote().queryByRole("listitem")).toBeNull();
  expect(screen.getByRole("heading", { name: "Validator directory" })).toBeTruthy();
});

test("the directory words each validator's status", async () => {
  const { wallet, data } = await trackedWallet();
  const words: [ValidatorStatus, string][] = [["active", "registered"], ["standby", "on standby"], ["resigned-temporary", "resigned for now"], ["resigned-permanent", "resigned for good"]];
  // The recording lists two validators; the four statuses are spread over copies of them.
  const spread = { ...data, validators: words.map(([status], index) => ({ ...data.validators[index % data.validators.length], name: `validator-${index}`, rank: index + 1, status })) };
  const { container } = render(<WalletGovernance net={net} data={spread} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);
  const rows = [...container.querySelectorAll("tbody tr")];
  expect(rows.map(row => row.querySelector(".vt-status")?.textContent)).toEqual(words.map(([, word]) => word));
  expect(rows.map(row => row.textContent).join(" ")).not.toMatch(/resigned-|(?<!on )standby/);
  fireEvent.change(screen.getByLabelText("Filter validators by status"), { target: { value: "resigned-temporary" } });
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(container.querySelector("tbody")?.textContent).toContain("resigned for now");
});

test("the directory labels each validator's vote weight and lifetime block production, in both forms and in privacy mode", async () => {
  const { wallet, data } = await trackedWallet();
  const [first, second] = data.validators;
  // The first has never had a slot; the second has produced and missed some.
  const spread = { ...data, validators: [{ ...first, production: { produced: 0n, missed: 0n } }, { ...second, production: { produced: 98n, missed: 2n } }] };
  expect(uptime(spread.validators[1])).toBe(98);
  const figures = () => [...document.querySelectorAll("tbody tr")].map(row => [
    row.querySelector(".vt-weight")?.getAttribute("title"), row.querySelector(".vt-production")?.textContent, row.querySelector(".vt-blocks")?.textContent,
  ]);
  render(<WalletGovernance net={net} data={spread} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);
  expect(figures()).toEqual([
    [formatAmount(net, first.voteWeight), "No slots yet", "0"],
    [formatAmount(net, second.voteWeight), "98.00%", "98"],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Production" }));
  expect(figures()[0][1]).toBe("98.00%");
  fireEvent.click(screen.getByRole("button", { name: `Details for ${second.name}` }));
  expect(screen.getByText("Lifetime block production")).toBeTruthy();
  expect(screen.getByText(formatAmount(net, second.voteWeight))).toBeTruthy();
  cleanup();
  render(<WalletGovernance net={net} data={spread} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} hideBalances />);
  expect(figures().map(([weight]) => weight)).toEqual(["••••", "••••"]);
  fireEvent.click(screen.getByRole("button", { name: `Details for ${second.name}` }));
  expect(within(screen.getByRole("dialog")).getAllByText("••••")).toHaveLength(2);
  expect(screen.queryByText(formatAmount(net, second.voteWeight))).toBeNull();
});

test.each([
  [1n, 1n, "Produced 1 block · missed 1 slot"],
  [1n, 0n, "Produced 1 block · missed 0 slots"],
  [98n, 2n, "Produced 98 blocks · missed 2 slots"],
])("the production figure counts %i produced and %i missed in words", async (produced, missed, title) => {
  const { wallet, data } = await trackedWallet();
  const validators = [{ ...data.validators[0], production: { produced, missed } }];
  render(<WalletGovernance net={net} data={{ ...data, validators }} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);
  expect(document.querySelector("tbody span.vt-production")?.getAttribute("title")).toBe(title);
});

test("a relay without slot counters shows real voters and relative weight, with privacy masking", async () => {
  const { wallet, data } = await trackedWallet();
  const validators = data.validators.map((row, index) => ({
    ...row, voteWeight: index ? 250n : 1_000n, voters: index ? 100n : 9n,
  }));
  const props = { net, data: { ...data, validators }, selectedWalletId: wallet.id, onSelectWallet: () => {}, selected: wallet };
  const { container, rerender } = render(<WalletGovernance {...props} />);
  expect(screen.queryByText("Production")).toBeNull();
  expect(screen.queryByText("No slots yet")).toBeNull();
  expect(screen.getByText("25.00%")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Voters" }));
  expect(container.querySelector("tbody tr .vt-blocks")?.textContent).toBe("100");
  rerender(<WalletGovernance {...props} hideBalances />);
  expect(screen.queryByText("25.00%")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Vs. highest" }).disabled).toBe(true);
});

test("the voting hint applies to an active validator and disappears after permanent resignation", async () => {
  const { wallet, data } = await trackedWallet();
  const selected = { ...wallet, kind: "phrase" as const };
  const view = data.wallets[0];
  const page = (status: ValidatorStatus, listed: ValidatorStatus = status) => {
    const heartwood = { ...accountDetails(view.info), validatorName: "alder", everValidator: true, canVote: status === "resigned-permanent" };
    const info = { ...view.info, validatorName: "alder", heartwood };
    return <WalletGovernance net={net} selected={selected} selectedWalletId={selected.id}
      onSelectWallet={() => {}} onVote={() => {}} data={{ ...data,
        wallets: [{ ...view, info }],
        validators: [{ ...data.validators[0], name: "alder", address: wallet.address, status: listed }],
      }} />;
  };
  const { rerender } = render(page("active"));
  expect(screen.getByText("Validators vote from a separate wallet.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Go to voting" })).toBeNull();
  // A directory refresh may lag behind the account read.
  rerender(page("resigned-permanent", "active"));
  expect(screen.getByRole("button", { name: "Go to voting" })).toBeTruthy();
  expect(screen.queryByText("Validators vote from a separate wallet.")).toBeNull();
  rerender(page("resigned-permanent"));
  expect(screen.getByRole("button", { name: "Go to voting" })).toBeTruthy();
  expect(screen.queryByText("Validators vote from a separate wallet.")).toBeNull();
});
