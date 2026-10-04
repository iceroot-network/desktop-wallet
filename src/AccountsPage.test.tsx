// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic, type Network } from "@iceroot-network/sdk";
import { AccountsPage, AddAddressFlow } from "./AccountsPage";
import { phraseGroups, type PhraseGroup } from "./accounts";
import { accountFor, anyOpen, deriveAccount, lockAll, phraseFirstAddress } from "./keys";
import { askedOnLock } from "./onLock";
import { MAX_INDEX, type WalletReference } from "./storage";
import type { WalletChange } from "./WalletFlows";
import { recordedNetwork } from "./test/replay";

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { cleanup(); lockAll(); });

const OPEN_NOTE = "The wallet is open for this session. Next time, enter its recovery phrase when you sign.";
const LOCKED = "The wallets locked before this address was saved. Nothing was saved; enter the phrase again.";
const SAVED_LOCKED = "The wallet is saved. Enter its recovery phrase when you sign.";
const HIDDEN = "••••••••••••";

/**
 * A saved wallet named Main at `index` of a new phrase, as the import saves it: above index 0 with
 * the phrase's first address, unless `linked` is false (a wallet saved before that address was kept).
 */
function savedWallet(index: number, linked = true): { phrase: string; wallet: WalletReference; group: PhraseGroup } {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index });
  const wallet: WalletReference = { id: "main", name: "Main", kind: "phrase", address: derived.address, publicKey: derived.publicKey, index, createdAt: "2026-01-01",
    ...(index > 0 && linked ? { firstAddress: phraseFirstAddress(net, phrase) } : {}) };
  derived.release();
  return { phrase, wallet, group: phraseGroups([wallet])[0] };
}

/** A wallet at `index` of `phrase` saved without a first address, as wallets were before they kept one. */
function unlinkedAt(phrase: string, index: number, id: string): WalletReference {
  const derived = deriveAccount(net, phrase, { index });
  const wallet: WalletReference = { id, name: id, kind: "phrase", address: derived.address, publicKey: derived.publicKey, index, createdAt: "2026-01-01" };
  derived.release();
  return wallet;
}

/** A tracked address: the address at `index` of `phrase`, without its key. */
function trackedAt(phrase: string, index: number, id: string): WalletReference {
  const derived = deriveAccount(net, phrase, { index });
  const wallet: WalletReference = { id, name: id, kind: "watch", address: derived.address, createdAt: "2026-01-01" };
  derived.release();
  return wallet;
}

/** Two words of `phrase` in order: text that holds them holds the phrase. */
const wordsOf = (phrase: string) => phrase.split(" ").slice(0, 2).join(" ");

/** Renders the flow for `group`, in a profile that holds `wallets` (the group's own by default). */
function renderFlow(group: PhraseGroup, options: { onSave?: (change: WalletChange) => Promise<void>; net?: Network | null; wallets?: readonly WalletReference[] } = {}) {
  const onSave = vi.fn(options.onSave ?? (async (_change: WalletChange) => {}));
  const onExit = vi.fn();
  const flow = (current: Network | null) => <AddAddressFlow group={group} wallets={options.wallets ?? group.wallets} net={current} onSave={onSave} onExit={onExit} />;
  const view = render(flow(options.net === undefined ? net : options.net));
  return { onSave, onExit, rerender: (current: Network | null) => view.rerender(flow(current)), unmount: view.unmount };
}

/** The phrase field. The step's title labels its section too, so the field is asked for by its element. */
const phraseField = () => screen.getByLabelText<HTMLTextAreaElement>(/^Recovery phrase/, { selector: "textarea" });

/**
 * Expects the phrase step, and not the review. A step that folds away keeps its fields in the page
 * for a moment, hidden from assistive technology, so the phrase field alone cannot tell the steps
 * apart: the steps' buttons are asked for by role, which leaves the hidden step out.
 */
function expectPhraseStep() {
  expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Check the phrase/ })).toBeTruthy();
}

/** Enters `phrase` on the first step and checks it. */
function check(phrase: string) {
  fireEvent.change(phraseField(), { target: { value: phrase } });
  fireEvent.click(screen.getByRole("button", { name: /Check the phrase/ }));
}

/** The first change the flow asked to save. */
function savedChange(onSave: ReturnType<typeof vi.fn>): WalletChange & { kind: "addWallet" } {
  const change = onSave.mock.calls[0][0] as WalletChange;
  if (change.kind !== "addWallet") throw new Error(`expected addWallet, got ${change.kind}`);
  return change;
}

/**
 * The values that the loaded stylesheet rules matching `element` declare for `property`. jsdom
 * computes no cascade for it, so the rules are read directly (wallet-flows.css loads in tests).
 */
function declared(element: Element, property: string): string[] {
  const values: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (element.matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) visit(sheet.cssRules);
  return values.filter(Boolean);
}

test("nothing is saved or opened before the phrase gives the saved address", async () => {
  const { group } = savedWallet(0);
  const { onSave } = renderFlow(group);
  check(Mnemonic.generate());
  await screen.findByText("This recovery phrase belongs to another wallet.");
  expect(onSave).not.toHaveBeenCalled();
  expect(anyOpen()).toBe(false);
  expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
});

test("the saved address is the import's address at the next index, with the phrase's first address", async () => {
  const { phrase, wallet, group } = savedWallet(0);
  const imported = net.keys.fromPhrase(phrase, { account: 0, index: 1 });
  const { onSave } = renderFlow(group);
  expect(screen.getByText("Enter the recovery phrase of Main. It must give Main's address before the next address is made, and it is not kept.")).toBeTruthy();
  fireEvent.change(phraseField(), { target: { value: phrase } });
  // Control: while typed, the phrase is in the field and the page's text, so the checks below can fail.
  expect(Array.from(document.querySelectorAll("textarea")).map(field => field.value)).toContain(phrase);
  expect(document.body.textContent).toContain(wordsOf(phrase));
  fireEvent.click(screen.getByRole("button", { name: /Check the phrase/ }));

  // Shown for review, with nothing saved yet, and the phrase is gone from every field and the page.
  await screen.findByText(imported.address);
  expect(screen.getByText("This is address 1 of the same phrase. Name it, then save it to this profile.")).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
  // The step folding away still shows its field, emptied before the review showed.
  expect(Array.from(document.querySelectorAll("textarea")).map(field => field.value)).toEqual([""]);
  expect(document.body.textContent).not.toContain(wordsOf(phrase));
  expect(screen.getByLabelText<HTMLInputElement>("Wallet name").value).toBe("Main 1");

  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  const change = savedChange(onSave);
  expect(change.wallet).toMatchObject({ kind: "phrase", name: "Main 1", address: imported.address, publicKey: imported.publicKey, index: 1, firstAddress: wallet.address });
  // Only public fields, no phrase, and nothing to link: the group is known by its first address.
  expect(Object.keys(change.wallet).sort()).toEqual(["address", "createdAt", "firstAddress", "id", "index", "kind", "name", "publicKey"]);
  expect(Object.keys(change).sort()).toEqual(["kind", "wallet"]);
  expect(JSON.stringify(change)).not.toContain(wordsOf(phrase));
  // Open for the session, as after an import.
  expect(accountFor(change.wallet.id)?.address).toBe(imported.address);
  expect(screen.getByText(OPEN_NOTE)).toBeTruthy();
  expect(screen.queryByText(SAVED_LOCKED)).toBeNull();
  imported.release();
});

test("from a wallet above index 0 saved without a first address, the new address is saved with it and links that wallet", async () => {
  const { phrase, group } = savedWallet(2, false);
  expect(group.firstAddress).toBeNull();
  const { onSave } = renderFlow(group);
  check(phrase);
  fireEvent.click(await screen.findByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  const change = savedChange(onSave);
  expect(change.wallet).toMatchObject({ name: "Main 3", index: 3, firstAddress: phraseFirstAddress(net, phrase) });
  expect(change.linked).toEqual(["main"]);
});

test("a wallet saved without a first address at the next index is linked, and the review offers the index after it", async () => {
  const { phrase, wallet } = savedWallet(0);
  const wallets = [wallet, unlinkedAt(phrase, 1, "sibling")];
  const imported = net.keys.fromPhrase(phrase, { account: 0, index: 2 });
  const { onSave } = renderFlow(phraseGroups(wallets)[0], { wallets });
  // The phrase step names no index: the one made is known only once the phrase is checked.
  expect(screen.getByText("Enter the recovery phrase of Main. It must give Main's address before the next address is made, and it is not kept.")).toBeTruthy();
  check(phrase);
  await screen.findByText(imported.address);
  expect(screen.getByText("This is address 2 of the same phrase. Name it, then save it to this profile.")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Wallet name").value).toBe("Main 2");
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  // The link is saved with the new wallet, in the same change, and opens no key of its own.
  const change = savedChange(onSave);
  expect(change.wallet).toMatchObject({ name: "Main 2", address: imported.address, publicKey: imported.publicKey, index: 2, firstAddress: wallet.address });
  expect(change.linked).toEqual(["sibling"]);
  expect(accountFor(change.wallet.id)?.address).toBe(imported.address);
  expect(accountFor("sibling")).toBeUndefined();
  imported.release();
});

test("a tracked address at the next index is passed over and left as it is", async () => {
  const { phrase, wallet } = savedWallet(0);
  const wallets = [wallet, trackedAt(phrase, 1, "tracked")];
  const imported = net.keys.fromPhrase(phrase, { account: 0, index: 2 });
  const { onSave } = renderFlow(phraseGroups(wallets)[0], { wallets });
  check(phrase);
  await screen.findByText(imported.address);
  expect(screen.getByText("This is address 2 of the same phrase. Name it, then save it to this profile.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  const change = savedChange(onSave);
  expect(change.wallet).toMatchObject({ address: imported.address, index: 2 });
  // The change holds the new wallet alone: the tracked address is not touched.
  expect(Object.keys(change).sort()).toEqual(["kind", "wallet"]);
  imported.release();
});

test("a run of held addresses is passed over up to the first free index, linking each wallet saved without a first address", async () => {
  const { phrase, wallet } = savedWallet(0);
  const wallets = [wallet, unlinkedAt(phrase, 1, "one"), trackedAt(phrase, 2, "two"), unlinkedAt(phrase, 3, "three")];
  const imported = net.keys.fromPhrase(phrase, { account: 0, index: 4 });
  const { onSave } = renderFlow(phraseGroups(wallets)[0], { wallets });
  check(phrase);
  await screen.findByText(imported.address);
  expect(screen.getByText("This is address 4 of the same phrase. Name it, then save it to this profile.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  const change = savedChange(onSave);
  expect(change.wallet).toMatchObject({ address: imported.address, index: 4, firstAddress: wallet.address });
  expect(change.linked).toEqual(["one", "three"]);
  imported.release();
});

test("wallets grouped under the phrase's first address at the next indices are passed over and not linked", async () => {
  const { phrase, wallet, group } = savedWallet(1, false);
  const firstAddress = phraseFirstAddress(net, phrase);
  // Indices 2 and 3 were added from another wallet of this phrase: they are grouped apart from Main.
  const wallets = [wallet, { ...unlinkedAt(phrase, 2, "two"), firstAddress }, { ...unlinkedAt(phrase, 3, "three"), firstAddress }];
  expect(group.nextIndex).toBe(2);
  const imported = net.keys.fromPhrase(phrase, { account: 0, index: 4 });
  const { onSave } = renderFlow(group, { wallets });
  check(phrase);
  await screen.findByText(imported.address);
  expect(screen.getByText("This is address 4 of the same phrase. Name it, then save it to this profile.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  const change = savedChange(onSave);
  expect(change.wallet).toMatchObject({ name: "Main 4", address: imported.address, publicKey: imported.publicKey, index: 4, firstAddress });
  expect(Object.keys(change.wallet).sort()).toEqual(["address", "createdAt", "firstAddress", "id", "index", "kind", "name", "publicKey"]);
  // Only the wallet the phrase was checked against is linked: the wallets passed over keep what they have.
  expect(change.linked).toEqual(["main"]);
  expect(accountFor(change.wallet.id)?.address).toBe(imported.address);
  for (const id of ["two", "three"]) expect(accountFor(id)).toBeUndefined();
  imported.release();
});

test("leaving before Save saves and links nothing, and keeps no key open", async () => {
  const { phrase, wallet } = savedWallet(0);
  const wallets = [wallet, unlinkedAt(phrase, 1, "sibling")];
  const { onSave, onExit } = renderFlow(phraseGroups(wallets)[0], { wallets });
  check(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  expect(anyOpen()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
  expect(onExit).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();
  expect(anyOpen()).toBe(false);
});

test("when every index up to the last is held, nothing opens and the flow says the phrase has no next address", async () => {
  const { phrase, wallet } = savedWallet(MAX_INDEX - 1);
  const wallets = [wallet, trackedAt(phrase, MAX_INDEX, "tracked")];
  const group = phraseGroups(wallets)[0];
  expect(group.nextIndex).toBe(MAX_INDEX);
  const { onSave } = renderFlow(group, { wallets });
  check(phrase);
  await screen.findByText("This phrase has no next address: index 2147483647 is the last one.");
  expect(onSave).not.toHaveBeenCalled();
  expect(anyOpen()).toBe(false);
  expectPhraseStep();
});

test("a group whose kept first address the phrase does not give saves and opens nothing", async () => {
  const { phrase, wallet } = savedWallet(2, false);
  // Edited metadata: the wallet keeps another phrase's first address.
  const group = phraseGroups([{ ...wallet, firstAddress: phraseFirstAddress(net, Mnemonic.generate()) }])[0];
  const { onSave } = renderFlow(group);
  check(phrase);
  expect((await screen.findByRole("alert")).textContent).toBe("This phrase does not match the other addresses in this group. Nothing was saved.");
  expect(onSave).not.toHaveBeenCalled();
  expect(anyOpen()).toBe(false);
  expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
});

test("Back releases the key the check opened, and the phrase field is empty", async () => {
  const { phrase, group } = savedWallet(0);
  renderFlow(group);
  check(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  expect(anyOpen()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(anyOpen()).toBe(false);
  expect(phraseField().value).toBe("");
});

test("a failed save keeps no open key and returns to the phrase", async () => {
  const { phrase, group } = savedWallet(0);
  const { onSave } = renderFlow(group, { onSave: async () => { throw new Error("The disk is full."); } });
  check(phrase);
  fireEvent.click(await screen.findByRole("button", { name: /Save address/ }));
  await screen.findByText("The disk is full.");
  expect(accountFor(savedChange(onSave).wallet.id)).toBeUndefined();
  expect(anyOpen()).toBe(false);
  expectPhraseStep();
});

test("leaving the flow, or its unmount, releases the key the check opened", async () => {
  const { phrase, group } = savedWallet(0);
  const { onExit } = renderFlow(group);
  check(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
  expect(onExit).toHaveBeenCalledOnce();
  expect(anyOpen()).toBe(false);
  cleanup();

  const { unmount } = renderFlow(group);
  check(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  expect(anyOpen()).toBe(true);
  unmount();
  expect(anyOpen()).toBe(false);
});

test("a lock after the check saves nothing, and a lock while saving never says the key is open", async () => {
  const { phrase, group } = savedWallet(0);
  const { onSave } = renderFlow(group);
  check(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  // As the page going away does: every key is released, and the flow is not told.
  lockAll();
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  expect(onSave).not.toHaveBeenCalled();
  expectPhraseStep();
  expect(screen.getByRole("alert").textContent).toBe(LOCKED);
  expect(anyOpen()).toBe(false);
  // The phrase checked again opens the review, and the note is gone.
  check(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  expect(screen.queryByRole("alert")).toBeNull();
  cleanup();

  let finish!: () => void;
  const waiting = renderFlow(group, { onSave: () => new Promise<void>(resolve => { finish = resolve; }) });
  check(phrase);
  fireEvent.click(await screen.findByRole("button", { name: /Save address/ }));
  expect(waiting.onSave).toHaveBeenCalledOnce();
  lockAll();
  await act(async () => finish());
  await screen.findByText("Wallet ready.");
  expect(screen.queryByText(OPEN_NOTE)).toBeNull();
  expect(screen.getByText(SAVED_LOCKED)).toBeTruthy();
});

test("a lock that reconnects leaves the review for the phrase, and a check without a network says to connect", async () => {
  const { phrase, group } = savedWallet(0);
  const { onSave, rerender } = renderFlow(group);
  check(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  // As the banner's Retry does: every key is released and the connection dropped.
  lockAll();
  rerender(null);
  expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe(LOCKED);
  check(phrase);
  expect(await screen.findByText("Connect to the network first.")).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
  expect(anyOpen()).toBe(false);
});

test("a lock that reconnects while saving keeps the save on screen until it is done, and then shows its outcome", async () => {
  const { phrase, group } = savedWallet(0);
  /** Checks the phrase and saves; then, as the banner's Retry does while the save is pending, releases every key and drops the connection. */
  async function lockWhileSaving(onSave: () => Promise<void>) {
    const { rerender } = renderFlow(group, { onSave });
    check(phrase);
    fireEvent.click(await screen.findByRole("button", { name: /Save address/ }));
    lockAll();
    rerender(null);
    // The save's outcome is not known yet: nothing says nothing was saved, and nothing leaves the flow.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Saving/ }).disabled).toBe(true);
    expect(screen.getAllByRole<HTMLButtonElement>("button").filter(button => !button.disabled).map(button => button.textContent)).toEqual([]);
  }

  let finish!: () => void;
  await lockWhileSaving(() => new Promise<void>(resolve => { finish = resolve; }));
  await act(async () => finish());
  await screen.findByText("Wallet ready.");
  expect(screen.getByText(SAVED_LOCKED)).toBeTruthy();
  expect(screen.queryByText(LOCKED)).toBeNull();
  cleanup();

  let fail!: (reason: Error) => void;
  await lockWhileSaving(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  await act(async () => fail(new Error("The disk is full.")));
  expectPhraseStep();
  expect(screen.getByRole("alert").textContent).toBe("The disk is full.");
  expect(anyOpen()).toBe(false);
});

test("asks the inactivity lock to close it until the address is saved", async () => {
  const { phrase, group } = savedWallet(0);
  renderFlow(group);
  expect(askedOnLock("close")).toBe(true);
  check(phrase);
  fireEvent.click(await screen.findByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  expect(askedOnLock("close")).toBe(false);
});

/** A profile's wallets: a phrase at index 0 and 2, a tracked address, and an index-3 wallet saved without a first address. */
const profileWallets: WalletReference[] = [
  { id: "second", name: "Second", kind: "phrase", address: "dSecondAddress", index: 2, firstAddress: "dMainAddress", createdAt: "2026-01-01" },
  { id: "tracked", name: "Tracked", kind: "watch", address: "dTrackedAddress", createdAt: "2026-01-01" },
  { id: "main", name: "Main", kind: "phrase", address: "dMainAddress", index: 0, createdAt: "2026-01-01" },
  { id: "old", name: "Old", kind: "phrase", address: "dOldAddress", index: 3, createdAt: "2026-01-01" },
];

test("the page lists each phrase's wallets by address index, with name and full address on lines of their own, and no tracked address", () => {
  const onAdd = vi.fn();
  const { rerender } = render(<AccountsPage wallets={profileWallets} hideBalances={false} net={net} onAdd={onAdd} />);
  const main = within(screen.getByRole("region", { name: "Main's recovery phrase" }));
  expect(Array.from(main.getAllByText(/^Address index \d+$/), term => term.textContent)).toEqual(["Address index 0", "Address index 2"]);
  for (const text of ["Main", "dMainAddress", "Second", "dSecondAddress"]) expect(declared(main.getByText(text), "display")).toContain("block");
  expect(main.queryByText("This phrase has one address here so far.")).toBeNull();
  fireEvent.click(main.getByRole("button", { name: /Add the next address/ }));
  const offered = onAdd.mock.calls[0][0] as PhraseGroup;
  expect([offered.wallets.map(wallet => wallet.id), offered.nextIndex]).toEqual([["main", "second"], 3]);

  const old = within(screen.getByRole("region", { name: "Old's recovery phrase" }));
  expect(old.getByText("Address index 3")).toBeTruthy();
  expect(old.getByText("Saved before addresses were grouped by phrase. Adding its next address groups it.")).toBeTruthy();
  expect(old.queryByText("This phrase has one address here so far.")).toBeNull();
  expect(screen.getByText("An address index numbers the addresses of one recovery phrase: 0 is its first address, 1 the next one. Each address is its own account, with its own balance.")).toBeTruthy();
  expect(screen.queryByText("dTrackedAddress")).toBeNull();
  expect(screen.queryByText("Tracked")).toBeNull();

  // Privacy mode hides every address, as the wallet band does.
  rerender(<AccountsPage wallets={profileWallets} hideBalances={true} net={net} onAdd={onAdd} />);
  for (const address of ["dMainAddress", "dSecondAddress", "dOldAddress"]) expect(screen.queryByText(address)).toBeNull();
  expect(screen.getAllByText(HIDDEN)).toHaveLength(3);
});

test("a wallet saved without a first address shows only its own note, and a phrase known by its first address with one address says so", () => {
  render(<AccountsPage wallets={[{ id: "solo", name: "Solo", kind: "phrase", address: "dSoloAddress", index: 0, createdAt: "2026-01-01" }, { id: "old", name: "Old", kind: "phrase", address: "dOldAddress", index: 3, createdAt: "2026-01-01" }]} hideBalances={false} net={net} onAdd={() => {}} />);
  const notes = (name: string) => Array.from(screen.getByRole("region", { name: `${name}'s recovery phrase` }).querySelectorAll("p"), note => note.textContent);
  expect(notes("Old")).toEqual(["Saved before addresses were grouped by phrase. Adding its next address groups it."]);
  expect(notes("Solo")).toEqual(["This phrase has one address here so far."]);
});

test("offline, the page says why its add buttons wait for the network", () => {
  render(<AccountsPage wallets={profileWallets} hideBalances={false} net={null} onAdd={() => {}} />);
  expect(screen.getByRole("status").textContent?.trim()).toBe("Connect to the network to add a wallet. Its address is made for the network it is saved on.");
  const buttons = screen.getAllByRole<HTMLButtonElement>("button", { name: /Add the next address/ });
  expect(buttons).toHaveLength(2);
  for (const button of buttons) expect(button.disabled).toBe(true);
});

test("each add button keeps its label and is described by its phrase group's heading", () => {
  render(<AccountsPage wallets={profileWallets} hideBalances={false} net={net} onAdd={() => {}} />);
  for (const name of ["Main", "Old"]) {
    const group = within(screen.getByRole("region", { name: `${name}'s recovery phrase` }));
    expect(group.getByRole("button", { name: "Add the next address", description: `${name}'s recovery phrase` })).toBeTruthy();
  }
});

test("a phrase at the last index offers no next address and says so", () => {
  render(<AccountsPage wallets={[{ id: "last", name: "Last", kind: "phrase", address: "dLastAddress", index: MAX_INDEX, firstAddress: "dFirstAddress", createdAt: "2026-01-01" }]} hideBalances={false} net={net} onAdd={() => {}} />);
  const last = within(screen.getByRole("region", { name: "Last's recovery phrase" }));
  expect(last.queryByRole("button", { name: /Add the next address/ })).toBeNull();
  expect(last.getByText("This phrase has no next address: index 2147483647 is the last one.")).toBeTruthy();
});

test("a wallet saved without a first address at the last index shows only the last-index note", () => {
  render(<AccountsPage wallets={[{ id: "last", name: "Last", kind: "phrase", address: "dLastAddress", index: MAX_INDEX, createdAt: "2026-01-01" }]} hideBalances={false} net={net} onAdd={() => {}} />);
  const last = screen.getByRole("region", { name: "Last's recovery phrase" });
  expect(within(last).queryByRole("button", { name: /Add the next address/ })).toBeNull();
  expect(Array.from(last.querySelectorAll("p"), note => note.textContent)).toEqual(["This phrase has no next address: index 2147483647 is the last one."]);
});

test("with no phrase wallet the page renders nothing", () => {
  const { container } = render(<AccountsPage wallets={profileWallets.filter(wallet => wallet.kind === "watch")} hideBalances={false} net={net} onAdd={() => {}} />);
  expect(container.innerHTML).toBe("");
});
