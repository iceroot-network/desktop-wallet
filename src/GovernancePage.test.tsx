// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network, ValidatorStatus } from "./chainTypes";
import { WalletGovernance } from "./GovernancePage";
import { formatShare, shortAddress } from "./WalletPages";
import { formatAmount, loadWalletData, safeText, uptime, type WalletData } from "./walletData";
import type { WalletReference } from "./storage";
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

/**
 * A tracked wallet on the first recorded address and its data, as read from the recorded node. The current API
 * reports no vote, so the wallet's account is given a vote naming the first two validators of the directory, as
 * a node that reports votes would.
 */
async function trackedWallet(): Promise<{ wallet: WalletReference; data: WalletData }> {
  const [address] = recordedAddresses();
  const wallet: WalletReference = { id: "tracked", name: "Tracked", kind: "watch", address, createdAt: "2026-01-01" };
  const read = await loadWalletData(net, [wallet]);
  const [first, second] = read.validators;
  const vote = [{ validator: first.name, basisPoints: 6_000 }, { validator: second.name, basisPoints: 4_000 }];
  return { wallet, data: { ...read, wallets: read.wallets.map(view => ({ ...view, info: { ...view.info, vote } })) } };
}

/** The "This wallet's vote" panel. */
const yourVote = () => within(screen.getByRole("heading", { name: "This wallet's vote" }).closest("section")!);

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
  const words: [ValidatorStatus, string][] = [["active", "registered"], ["resigned-temporary", "resigned for now"], ["resigned-permanent", "resigned for good"]];
  // The recording lists two validators; the statuses are spread over copies of them.
  const spread = { ...data, validators: words.map(([status], index) => ({ ...data.validators[index % data.validators.length], name: `validator-${index}`, rank: index + 1, status })) };
  const { container } = render(<WalletGovernance net={net} data={spread} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);
  const rows = [...container.querySelectorAll("tbody tr")];
  expect(rows.map(row => row.querySelector(".vt-status")?.textContent)).toEqual(words.map(([, word]) => word));
  expect(container.textContent).not.toMatch(/standby/i);
  expect([...container.querySelectorAll(".validator-metrics dt")].map(item => item.textContent)).toEqual(["All validators", "Registered"]);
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
  const page = (status: ValidatorStatus) => <WalletGovernance net={net} selected={selected} selectedWalletId={selected.id}
    onSelectWallet={() => {}} onVote={() => {}} data={{ ...data,
      wallets: [{ ...view, info: { ...view.info, validatorName: "alder" } }],
      validators: [{ ...data.validators[0], name: "alder", address: wallet.address, status }],
    }} />;
  const { rerender } = render(page("active"));
  expect(screen.getByText("Validators vote from a separate wallet.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Go to voting" })).toBeNull();
  rerender(page("resigned-permanent"));
  expect(screen.queryByText("Validators vote from a separate wallet.")).toBeNull();
});
