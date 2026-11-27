// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic, NodeUnavailable, type Network, type ValidatorInfo, type VoteEntry } from "@iceroot-network/sdk";
import { InvalidSnapshot, VoteSnapshot } from "@iceroot-network/sdk/vote";
import { WalletVoting } from "./VotingPage";
import { choose, keepSelection } from "./voteModes";
import { lockAll, openNewWallet } from "./keys";
import { checkKeptSelections, readWallets } from "./lifecycle";
import { loadWalletData, type WalletData } from "./walletData";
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

// `readSnapshot` (VoteSnapshot.fromNode) looks up each validator's first block, which the
// recording does not hold; the snapshot of the recorded validator list stands in for it.
const snapshot = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./voteModes", async original => ({ ...await original<typeof import("./voteModes")>(), readSnapshot: snapshot.read }));
// Whether the rules let the account vote: the real check unless a test says otherwise.
const rules = vi.hoisted(() => ({ mayVote: vi.fn() }));
vi.mock("./vote", async original => {
  const real = await original<typeof import("./vote")>();
  rules.mayVote.mockImplementation(real.mayVote);
  return { ...real, mayVote: rules.mayVote };
});

let net: Network;
let validators: ValidatorInfo[];
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  validators = [...(await loadWalletData(net, [])).validators];
});
afterEach(() => { cleanup(); lockAll(); vi.clearAllMocks(); });

/**
 * Renders Voting for a new wallet from a recovery phrase, with its read data changed by `change`
 * when given, in privacy mode with `hideBalances`.
 */
async function setup(change: (data: WalletData) => WalletData = data => data, hideBalances = false) {
  snapshot.read.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, validators));
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  const data: WalletData = change(await loadWalletData(net, [wallet]));
  const onSelection = vi.fn(async () => {});
  render(<WalletVoting net={net} data={data} profileId="profile" selectedWalletId="wallet" onSelectWallet={() => {}} selected={wallet} onChanged={async () => {}} onSelection={onSelection} hideBalances={hideBalances} />);
  return { onSelection, address: account.address };
}

/**
 * Renders Voting for two new wallets from recovery phrases, the first one selected. `select` shows
 * the page with the wallet at `index` selected, as the app does once its Wallet selector changes.
 */
async function setupTwo() {
  snapshot.read.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, validators));
  const wallets = ["first", "second"].map((id): WalletReference => {
    const account = openNewWallet(net, id, Mnemonic.generate(), { index: 0 });
    return { id, name: id, kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  });
  const data = await loadWalletData(net, wallets);
  const page = (selected: WalletReference) => <WalletVoting net={net} data={data} profileId="profile" selectedWalletId={selected.id} onSelectWallet={() => {}} selected={selected} onChanged={async () => {}} onSelection={async () => {}} />;
  const view = render(page(wallets[0]));
  return { select: (index: number) => view.rerender(page(wallets[index])) };
}

/** The validators of the picks on the review screen, in order. */
const picks = () => within(screen.getByRole("list", { name: "Picks" })).getAllByRole("listitem").filter(item => item.parentElement?.getAttribute("aria-label") === "Picks").map(item => item.querySelector("strong")?.textContent);

test("a Diversity vote shows every pick with its reasons, and 'Draw again' builds a new draft", async () => {
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  // Diversity is the default mode, with the fewest picks the rules and the library allow.
  expect((screen.getByRole("radio", { name: /^Diversity/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));

  await screen.findByText("Diversity: 20 validators");
  const first = picks();
  expect(first).toHaveLength(20);
  expect(screen.getAllByRole("list", { name: /^Why / }).every(list => list.children.length > 0)).toBe(true);
  // The draft on screen names exactly the picks shown.
  const signed = within(screen.getByRole("list", { name: "What you sign" })).getAllByRole("listitem").map(item => item.textContent ?? "");
  expect(first.every(name => signed.some(line => line.includes(name!)))).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Draw again" }));
  await vi.waitFor(() => expect(picks()).not.toEqual(first));
  expect(picks()).toHaveLength(20);
  expect(snapshot.read).toHaveBeenCalledTimes(1);
});

test("the vote flow is titled as the button that opens it", async () => {
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Choose a vote");
});

test("a tracked wallet is told which wallet can vote, and offered no vote", async () => {
  snapshot.read.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, validators));
  const [address] = recordedAddresses();
  const wallet: WalletReference = { id: "tracked", name: "Tracked", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  render(<WalletVoting net={net} data={data} profileId="profile" selectedWalletId="tracked" onSelectWallet={() => {}} selected={wallet} onChanged={async () => {}} onSelection={async () => {}} />);
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
  expect(screen.getByRole("heading", { name: "This wallet's vote", level: 2 })).toBeTruthy();
  expect(screen.getByText("This wallet holds no key. Select a wallet from a recovery phrase to vote.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Choose a vote" })).toBeNull();
});

test("a validator's account where validators may not vote is told when it can vote again, and offered no vote", async () => {
  const real = rules.mayVote.getMockImplementation();
  rules.mayVote.mockReturnValue(false);
  try {
    await setup();
    await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
    expect(screen.getByText("A validator's account cannot vote on this network until its validator resigns for good.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Choose a vote" })).toBeNull();
  } finally { if (real) rules.mayVote.mockImplementation(real); }
});

test("the current vote shows the full address the validator list holds for each voted name", async () => {
  const [first] = validators;
  await setup(data => ({ ...data, wallets: data.wallets.map(view => ({ ...view, info: { ...view.info, vote: [{ validator: first.name, basisPoints: 10_000 }] } })) }));
  const panel = within(screen.getByRole("heading", { name: "This wallet's vote", level: 2 }).closest("section")!);
  const [item] = panel.getAllByRole("listitem");
  expect([item.querySelector("strong")?.textContent, item.querySelector("code")?.textContent]).toEqual([first.name, first.address]);
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
});

test("keeps the selection of the confirmed vote", async () => {
  const { onSelection } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const shown = await screen.findByText("Diversity: 20 validators").then(() => picks());
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^Confirmed in block/);
  expect(onSelection).toHaveBeenCalledTimes(1);
  const [walletId, kept] = onSelection.mock.calls[0] as unknown as [string, string];
  expect(walletId).toBe("wallet");
  expect((JSON.parse(kept) as { entries: { validator: string }[] }).entries.map(entry => entry.validator)).toEqual(shown);
});

test("checks a kept selection only while the account votes for exactly its validators", async () => {
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const kept = choose(net, VoteSnapshot.fromValidators(net.chain, net.height, validators), account.address, "diversity", 20, 0);
  const gone = kept.entries[0].validator;
  snapshot.read.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, validators.map(validator => validator.name === gone ? { ...validator, status: "resigned-temporary" as const, rank: undefined } : validator)));
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01", selection: keepSelection(kept) };
  const data = await loadWalletData(net, [wallet]);
  const page = (vote: readonly VoteEntry[]) => <WalletVoting net={net} data={{ ...data, wallets: data.wallets.map(view => ({ ...view, info: { ...view.info, vote } })) }} profileId="profile" selectedWalletId="wallet" onSelectWallet={() => {}} selected={wallet} onChanged={async () => {}} onSelection={async () => {}} />;
  // The account votes for nobody, as after a devnet reset, or for all of the kept validators but
  // one: the kept selection is not its vote, so it is not checked.
  const view = render(page([]));
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
  expect(screen.queryByLabelText("Check of your kept selection")).toBeNull();
  view.rerender(page(kept.vote.slice(1)));
  expect(screen.queryByLabelText("Check of your kept selection")).toBeNull();
  // While it votes for exactly those validators, the check reports the pick that resigned.
  view.rerender(page(kept.vote));
  expect(within(screen.getByLabelText("Check of your kept selection")).getByText(new RegExp(`^${gone}: `))).toBeTruthy();
});

/**
 * A network whose relay lists one validator address twice (the replay's `repeatedAddress`), read
 * through the real `readSnapshot`, and a new wallet that keeps a selection of the recorded validators.
 */
async function repeatedAddressSetup() {
  snapshot.read.mockImplementation((await vi.importActual<typeof import("./voteModes")>("./voteModes")).readSnapshot);
  const { net: relayed } = await recordedNetwork({ repeatedAddress: true });
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const kept = choose(net, VoteSnapshot.fromValidators(net.chain, net.height, validators), account.address, "diversity", 20, 0);
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01", selection: keepSelection(kept) };
  return { relayed, wallet };
}

test("a snapshot that fails its own validation is a failed read, which the page shows also with a kept selection", async () => {
  const { relayed, wallet } = await repeatedAddressSetup();
  const data = await loadWalletData(net, [wallet]);
  render(<WalletVoting net={relayed} data={data} profileId="profile" selectedWalletId="wallet" onSelectWallet={() => {}} selected={wallet} onChanged={async () => {}} onSelection={async () => {}} />);
  const [first] = validators;
  expect((await screen.findByRole("alert")).textContent).toBe(`The validators could not be read: the snapshot lists address ${first.address} twice.`);
  expect(screen.getByRole("heading", { name: "This wallet's vote", level: 2 })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Choose a vote" }).disabled).toBe(true);
});

test("the check of kept selections fails as a read on a snapshot that fails its own validation", async () => {
  const { relayed, wallet } = await repeatedAddressSetup();
  // The new account votes for nobody, so no kept selection is checked: the refusal is the read's.
  await expect(checkKeptSelections(relayed, [wallet])).rejects.toBeInstanceOf(InvalidSnapshot);
});

test("a vote's result left while a failed read waits for the identity check reads the validators no more", async () => {
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("Diversity: 20 validators");
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^Confirmed in block/);
  // A read fails: the connection's identity is unchecked until a read checks it again.
  const refresh = vi.spyOn(net, "refresh").mockRejectedValueOnce(new NodeUnavailable("no relay answered"));
  try {
    await expect(readWallets(net, [])).rejects.toBeInstanceOf(NodeUnavailable);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByRole("button", { name: "Read validators again" });
    expect(snapshot.read).toHaveBeenCalledTimes(1);
  } finally {
    refresh.mockRestore();
    // Checked again, for the tests that follow.
    await readWallets(net, []);
  }
});

test("the validators are read once per visit: a vote chosen and cancelled reads them no more", async () => {
  // A read lists the validators through the page's network, as `readSnapshot` does, and the
  // recorded list is one page: the replay's listing requests count the reads.
  const { net: shown, requests } = await recordedNetwork();
  snapshot.read.mockImplementation(async (given: Network) => VoteSnapshot.fromValidators(given.chain, given.height, (await given.validators.list({ page: 1, limit: 100 })).items));
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  render(<WalletVoting net={shown} data={data} profileId="profile" selectedWalletId="wallet" onSelectWallet={() => {}} selected={wallet} onChanged={async () => {}} onSelection={async () => {}} />);
  await chooseVote();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
  // The read on arrival only, counted at the replay and at the read itself.
  expect([requests.filter(request => request.startsWith("GET /delegates?")).length, snapshot.read.mock.calls.length]).toEqual([1, 1]);
});

test("a vote open for one wallet closes once another wallet is selected, and its choices start over for each wallet", async () => {
  const { select } = await setupTwo();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
  select(1);
  expect(screen.queryByRole("radio", { name: /^Manual/ })).toBeNull();
  expect(screen.getByRole("heading", { name: "This wallet's vote", level: 2 })).toBeTruthy();
  // Selected again, the first wallet opens no vote by itself, and a new vote starts from the first mode.
  select(0);
  expect(screen.queryByRole("radio", { name: /^Manual/ })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: /^Diversity/ }).checked).toBe(true);
});

test("Voting offers no validator action, also to a validator's wallet", async () => {
  const actions = [/^Register as a validator$/, /^Resign for/, /^Revoke the resignation$/];
  // A wallet that does not vote and is no validator.
  await setup();
  await screen.findByRole("button", { name: "Choose a vote" });
  for (const name of actions) expect(screen.queryByRole("button", { name })).toBeNull();
  cleanup(); lockAll();

  // The account as the first listed validator, under its own address, active.
  const [first] = validators;
  await setup(data => ({ ...data, wallets: data.wallets.map(view => ({ ...view, info: { ...view.info, validatorName: first.name } })),
    validators: data.validators.map(each => each.name === first.name ? { ...each, address: data.wallets[0].info.address, status: "active" as const } : each) }));
  await screen.findByRole("button", { name: "Choose a vote" });
  for (const name of actions) expect(screen.queryByRole("button", { name })).toBeNull();
});

/** Each name of `source` with its full address. */
const addressesOf = (source: VoteSnapshot) => new Map(source.records.map(record => [record.name, record.address]));
/** Each pick of the review screen as [its name, the address under it or null]. */
const pickAddresses = () => [...document.querySelectorAll("ol.vote-picks > li")].map(item => [item.querySelector("strong")?.textContent, item.querySelector(":scope > code")?.textContent ?? null]);
/** Clicks "Choose a vote" once the validators are read. */
async function chooseVote() {
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Choose a vote" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Choose a vote" }));
}

test("Manual lists each validator with the full address of its record, also in privacy mode", async () => {
  const expected = addressesOf(VoteSnapshot.fromValidators(net.chain, net.height, validators));
  for (const hideBalances of [false, true]) {
    await setup(undefined, hideBalances);
    await chooseVote();
    fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
    const rows = [...document.querySelectorAll("fieldset.vote-manual label.choice")];
    expect(rows.length).toBe(expected.size);
    expect(new Map(rows.map(row => [row.querySelector("strong")?.textContent, row.querySelector("code")?.textContent]))).toEqual(expected);
    cleanup(); lockAll();
  }
});

test("the review shows under each pick the full address its name has in the snapshot, also in privacy mode, and signs the same lines", async () => {
  const expected = addressesOf(VoteSnapshot.fromValidators(net.chain, net.height, validators));
  for (const hideBalances of [false, true]) {
    await setup(undefined, hideBalances);
    await chooseVote();
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await screen.findByText("Diversity: 20 validators");
    const shown = pickAddresses();
    expect(shown).toHaveLength(20);
    expect(shown).toEqual(shown.map(([name]) => [name, expected.get(name ?? "") ?? "a listed address"]));
    // What is signed names the validators only, as before.
    const signed = within(screen.getByRole("list", { name: "What you sign" })).getAllByRole("listitem").map(item => item.textContent ?? "");
    expect(signed.some(line => [...expected.values()].some(address => line.includes(address)))).toBe(false);
    cleanup(); lockAll();
  }
});

test("the review keeps the addresses of the snapshot its draft was built from once a newer snapshot is read", async () => {
  const first = VoteSnapshot.fromValidators(net.chain, net.height, validators);
  snapshot.read.mockResolvedValue(first);
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const page = (given: Network) => <WalletVoting net={given} data={data} profileId="profile" selectedWalletId="wallet" onSelectWallet={() => {}} selected={wallet} onChanged={async () => {}} onSelection={async () => {}} />;
  const view = render(page(net));
  await chooseVote();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("Diversity: 20 validators");
  const before = pickAddresses();
  expect(before.every(([, address]) => typeof address === "string" && address.length > 0)).toBe(true);
  /** The height of the snapshot the draft on screen was built from, as its review states it. */
  const draftHeight = () => /at height (\d+):/.exec(screen.getByText(/^Validator data from the node at height /).textContent ?? "")?.[1];
  expect(draftHeight()).toBe(String(first.height));

  // A newer snapshot, one block later, in which each name holds the address of the next listed
  // validator: every address is still unique, and none is where it was.
  const rotated = validators.map((validator, index) => ({ ...validator, address: validators[(index + 1) % validators.length].address }));
  const newer = VoteSnapshot.fromValidators(net.chain, net.height + 1n, rotated);
  const moved = addressesOf(newer);
  expect([...addressesOf(first)].every(([name, address]) => moved.has(name) && moved.get(name) !== address)).toBe(true);
  // Answered inside act, so the newer snapshot has reached the page before the review is checked.
  let answer: (value: VoteSnapshot) => void = () => {};
  snapshot.read.mockImplementationOnce(() => new Promise<VoteSnapshot>(resolve => { answer = resolve; }));
  const { net: later } = await recordedNetwork();
  view.rerender(page(later));
  await vi.waitFor(() => expect(snapshot.read).toHaveBeenCalledTimes(2));
  await act(async () => answer(newer));
  expect(pickAddresses()).toEqual(before);

  // Control, in the same review and with no further read: "Draw again" builds from the snapshot the
  // page holds now. Its review states the newer height, and each pick shows its newer address.
  fireEvent.click(screen.getByRole("button", { name: "Draw again" }));
  await vi.waitFor(() => expect(draftHeight()).toBe(String(newer.height)));
  const rebuilt = pickAddresses();
  expect(rebuilt).toHaveLength(20);
  expect(rebuilt).toEqual(rebuilt.map(([name]) => [name, moved.get(name ?? "") ?? "a listed address"]));
  expect(snapshot.read).toHaveBeenCalledTimes(2);
});

test("the addresses in Manual and in the review show whole and wrap on any screen", async () => {
  await setup();
  await chooseVote();
  fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
  const container = document.body;
  const expectWraps = (address: Element) => {
    const elements: Element[] = [];
    for (let node: Element | null = address; node && node !== container; node = node.parentElement) elements.push(node);
    const declared = (...properties: string[]) => elements.flatMap(element => properties.flatMap(property => reachable(sheets, element, property, "screen")));
    expect(reachable(sheets, address, "overflow-wrap", "screen")).toContain("anywhere");
    // On a line of its own.
    expect(reachable(sheets, address, "display", "screen")).toContain("block");
    expect(declared("overflow-wrap", "word-wrap").filter(value => value !== "anywhere")).toEqual([]);
    expect(declared("white-space").filter(value => !["normal", "pre-wrap", "pre-line", "break-spaces"].includes(value))).toEqual([]);
    expect(declared("text-wrap", "text-wrap-mode").filter(value => !["wrap", "balance", "pretty", "stable"].includes(value))).toEqual([]);
    expect(declared("text-overflow").filter(value => value !== "clip")).toEqual([]);
    expect(declared("line-clamp", "-webkit-line-clamp").filter(value => value !== "none")).toEqual([]);
  };
  const manual = [...document.querySelectorAll("fieldset.vote-manual code")];
  expect(manual.length).toBeGreaterThan(0);
  for (const address of manual) expectWraps(address);

  fireEvent.click(screen.getByRole("radio", { name: /^Diversity/ }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("Diversity: 20 validators");
  const picked = [...document.querySelectorAll("ol.vote-picks > li > code")];
  expect(picked).toHaveLength(20);
  for (const address of picked) expectWraps(address);
}, 60_000);

test("Manual says which validators it lists, directly under its legend, and the mode choices do not", async () => {
  const note = "Only the validators a vote may name now are listed; Validators lists them all.";
  await setup();
  await chooseVote();
  expect(screen.queryByText(note)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
  const shown = screen.getByText(note);
  expect([shown.className, shown.previousElementSibling?.tagName, shown.parentElement?.className]).toEqual(["flow-note", "LEGEND", "vote-manual"]);
});

test("Manual shows a resigned validator without a rank by its status, and a ranked one by its rank", async () => {
  const [first, second] = validators;
  const later = validators.map(validator => validator.name === first.name ? { ...validator, status: "resigned-temporary" as const, rank: undefined }
    : validator.name === second.name ? { ...validator, status: "resigned-permanent" as const, rank: undefined } : validator);
  const source = VoteSnapshot.fromValidators(net.chain, net.height, later);
  const ranked = source.records.find(record => record.rank !== null);
  expect(ranked).toBeDefined();
  await setup();
  snapshot.read.mockResolvedValue(source);
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Read validators again" }));
  await chooseVote();
  fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
  /** The words after the name in the row of `name`. */
  const standing = (name: string) => {
    const row = [...document.querySelectorAll("fieldset.vote-manual label.choice")].find(each => each.querySelector("strong")?.textContent === name);
    return [...(row?.querySelector("span")?.childNodes ?? [])].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join("").trim();
  };
  expect([standing(first.name), standing(second.name), standing(ranked?.name ?? "")]).toEqual(["resigned for now", "resigned for good", `Rank ${ranked?.rank}`]);
});

test("a new read of the validators keeps only the Manual picks its snapshot lists", async () => {
  const [gone, stays] = validators;
  await setup();
  await chooseVote();
  fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
  /** The checkbox of the Manual row of `name`, if Manual lists it. */
  const box = (name: string) => [...document.querySelectorAll("fieldset.vote-manual label.choice")].find(row => row.querySelector("strong")?.textContent === name)?.querySelector("input");
  /** Manual's legend, which counts the picks. */
  const legend = () => document.querySelector("fieldset.vote-manual legend")?.textContent;
  /** Leaves the vote, reads the validators again and opens the vote once more, in Manual as before. */
  async function readAgain() {
    const reads = snapshot.read.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Read validators again" }));
    await vi.waitFor(() => expect(snapshot.read).toHaveBeenCalledTimes(reads + 1));
    await chooseVote();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /^Manual/ }).checked).toBe(true);
  }
  fireEvent.click(box(gone.name)!);
  expect(legend()).toMatch(/^1 chosen\./);

  // A newer snapshot without that pick: the node lists its validator without a version, as once
  // the chain's record of running nodes has expired its entry, and the SDK leaves out a validator
  // that has not resigned and has no version.
  const newer = VoteSnapshot.fromValidators(net.chain, net.height, validators.map(validator => validator.name === gone.name ? { ...validator, version: undefined } : validator));
  expect([gone.name, stays.name].map(name => newer.records.some(record => record.name === name))).toEqual([false, true]);
  snapshot.read.mockResolvedValue(newer);
  await readAgain();
  expect(box(gone.name)).toBeUndefined();
  expect(legend()).toMatch(/^0 chosen\./);

  // A pick the newer snapshot lists stays chosen across a read.
  fireEvent.click(box(stays.name)!);
  expect(legend()).toMatch(/^1 chosen\./);
  await readAgain();
  expect(box(stays.name)?.checked).toBe(true);
  expect(legend()).toMatch(/^1 chosen\./);
});

test("a Manual vote's review counts the validators the draft on screen names, and none withdraws", async () => {
  const [first, second] = validators;
  // The account votes for the first validator, so a vote for none is a withdrawal.
  await setup(data => ({ ...data, wallets: data.wallets.map(view => ({ ...view, info: { ...view.info, vote: [{ validator: first.name, basisPoints: 10_000 }] } })) }));
  await chooseVote();
  fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
  /** The checkbox of the Manual row of `name`. */
  const box = (name: string) => [...document.querySelectorAll("fieldset.vote-manual label.choice")].find(row => row.querySelector("strong")?.textContent === name)?.querySelector("input");
  /** What is signed, one line each. */
  const signed = () => within(screen.getByRole("list", { name: "What you sign" })).getAllByRole("listitem").map(item => item.textContent ?? "");
  fireEvent.click(box(first.name)!);
  fireEvent.click(box(second.name)!);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("Signing replaces your current vote with these 2 validators, shared evenly.");
  expect(signed().filter(line => line.startsWith("Vote ")).length).toBe(2);

  // With both picks unchecked, the draft withdraws the vote.
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  fireEvent.click(box(first.name)!);
  fireEvent.click(box(second.name)!);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("Signing withdraws your vote.");
  expect(signed().filter(line => line.startsWith("Vote ")).length).toBe(0);
  expect(signed()).toContain("Withdraw the current vote");
});

test("above the vote modes, a note says what a node's snapshot lacks, and none shows for an indexer's", async () => {
  const note = "This node reports lifetime production only, and no declarations or payouts. So Diversity spreads by rank band alone, Reliability uses lifetime production, and Maximum Rewards and Support Newcomers top up from Diversity.";
  const source = VoteSnapshot.fromValidators(net.chain, net.height, validators);
  expect(source.source).toBe("relay-approximate");
  await setup();
  await chooseVote();
  const shown = screen.getByText(note);
  // Inside the mode choices, under their legend and above the first mode.
  expect([shown.className, shown.parentElement?.className, shown.previousElementSibling?.tagName, shown.nextElementSibling?.querySelector("strong")?.textContent]).toEqual(["flow-note", "vote-modes", "LEGEND", "Diversity"]);
  cleanup(); lockAll();

  await setup();
  snapshot.read.mockResolvedValue({ ...source, source: "indexer" });
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Read validators again" }));
  await vi.waitFor(() => expect(snapshot.read).toHaveBeenCalledTimes(3));
  await chooseVote();
  expect(screen.getByRole("group", { name: "How should the wallet choose?" })).toBeTruthy();
  expect(screen.queryByText(note)).toBeNull();
});

test("an account with a second key is told why it cannot vote here, and offered no vote", async () => {
  const sentence = "This account has a second key. This wallet cannot sign with a second key yet.";
  const [recorded] = validators;
  await setup(data => ({ ...data, wallets: data.wallets.map(view => ({ ...view, info: { ...view.info, secondPublicKey: recorded.publicKey } })) }));
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Read validators again" }).disabled).toBe(false));
  expect(screen.getByText(sentence).className).toBe("flow-note");
  expect(screen.queryByRole("button", { name: "Choose a vote" })).toBeNull();
  cleanup(); lockAll();

  // Control: the same wallet without a second key is offered the vote, with no such note.
  await setup();
  await chooseVote();
  expect(screen.queryByText(sentence)).toBeNull();
});
