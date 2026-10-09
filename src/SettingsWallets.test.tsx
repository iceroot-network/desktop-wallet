// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SettingsWallets, settingsLines } from "./SettingsWallets";
import type { WalletReference } from "./storage";
import { declared, loadSheet, reachable } from "./test/stylesheets";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const created = "2026-01-01";
const phrase = (id: string, index: number | undefined, address: string, firstAddress?: string): WalletReference =>
  ({ id, name: id, kind: "phrase", address, ...(index === undefined ? {} : { index }), ...(firstAddress ? { firstAddress } : {}), createdAt: created });
const tracked = (id: string): WalletReference => ({ id, name: id, kind: "watch", address: `addr-${id}`, createdAt: created });
const preview = (id: string): WalletReference => ({ id, name: id, kind: "workspace", address: "", createdAt: created });

/**
 * In profile order: an address above index 0 saved without a first address (O3); a group whose
 * index-0 wallet is gone (G5, G7); a phrase with one wallet (B0); a phrase whose addresses were
 * saved out of index order (A2, A0, A1); a phrase imported at index 3 alone (I3); two tracked
 * addresses (T, T2) and a preview entry (P) spread among them.
 */
const FIXTURE: WalletReference[] = [
  phrase("O3", 3, "addr-O3"),
  tracked("T"),
  phrase("G5", 5, "addr-G5", "addr-G0"),
  phrase("B0", 0, "addr-B0"),
  phrase("A2", 2, "addr-A2", "addr-A0"),
  preview("P"),
  phrase("A0", 0, "addr-A0"),
  phrase("A1", 1, "addr-A1", "addr-A0"),
  phrase("G7", 7, "addr-G7", "addr-G0"),
  phrase("I3", 3, "addr-I3", "addr-I0"),
  tracked("T2"),
];

type ListProps = ComponentProps<typeof SettingsWallets>;

/** The section's props: every callback a mock, no network read yet (`readIds` null) and Send available, then `props`. */
function listProps(wallets: WalletReference[], selectedId: string | null, props: Partial<ListProps> = {}): ListProps {
  return { wallets, selectedId, onChoose: vi.fn(), readIds: null, sendable: true, onReceive: vi.fn(), onSend: vi.fn(), onRename: vi.fn(), onRemove: vi.fn(), focusId: null, onFocusTaken: vi.fn(), offered: new Set(), onShowPhrase: vi.fn(), ...props };
}

/** `section` inside the elements Settings places it in. */
const inSettings = (section: ReactNode) => <div className="app-shell"><main className="content" data-page="settings"><div className="page-frame"><div className="settings-grid">{section}</div></div></main></div>;

/** Renders the section with `selectedId` in use, and returns its callbacks' mocks unless `props` gives its own. */
function renderList(wallets: WalletReference[] = FIXTURE, selectedId: string | null = "B0", props: Partial<ListProps> = {}) {
  const callbacks = { onChoose: vi.fn<(id: string) => void>(), onReceive: vi.fn<(id: string) => void>(), onSend: vi.fn<(id: string) => void>(),
    onRename: vi.fn<(wallet: WalletReference) => void>(), onRemove: vi.fn<(wallet: WalletReference) => void>(), onShowPhrase: vi.fn<(wallet: WalletReference) => void>() };
  const view = render(inSettings(<SettingsWallets {...listProps(wallets, selectedId, { ...callbacks, ...props })} />));
  return { ...view, ...callbacks, section: screen.getByRole("region", { name: "Wallets" }) };
}

/** A line's element (the heading's line container) for the wallet named `name`. */
function lineOf(name: string): HTMLElement {
  const heading = screen.getAllByRole("heading").find(element => element.firstChild?.textContent === name);
  if (!heading) throw new Error(`no line for ${name}`);
  return heading.closest<HTMLElement>(".settings-wallets-line")!;
}

test("the lines follow the phrase groups, then old unlinked addresses, then tracked addresses, then preview entries", () => {
  expect(settingsLines(FIXTURE).map(line => [line.wallet.id, line.nested.map(nested => nested.wallet.id)])).toEqual([
    ["G5", ["G7"]], ["B0", []], ["A0", ["A1", "A2"]], ["I3", []], ["O3", []], ["T", []], ["T2", []], ["P", []],
  ]);
});

test("each line's kind tells its address index, the wallet itself at index 0", () => {
  const kinds = Object.fromEntries(settingsLines(FIXTURE).flatMap(line => [line, ...line.nested]).map(line => [line.wallet.id, line.kind]));
  expect(kinds).toEqual({
    G5: "Address index 5", G7: "Address index 7", B0: "Wallet · address index 0", A0: "Wallet · address index 0", A1: "Address index 1", A2: "Address index 2",
    I3: "Address index 3", O3: "Address index 3", T: "Tracked", T2: "Tracked", P: "Preview entry, no key",
  });
  // A recovery-phrase wallet saved without an index is at index 0.
  expect(settingsLines([phrase("Old", undefined, "addr-Old")])[0].kind).toBe("Wallet · address index 0");
});

test("the section lists every line as rendered: top lines as level-3 headings, nested ones as level 4 in lists of their own", () => {
  const { section } = renderList();
  expect(within(section).getByRole("heading", { level: 2, name: "Wallets" })).toBeTruthy();
  expect(within(section).getByText("Send, Receive, Voting and Account link start from the wallet in use when it comes from a recovery phrase. A tracked address is read only.")).toBeTruthy();
  const top = within(section).getAllByRole("heading", { level: 3 }).map(heading => heading.firstChild?.textContent);
  expect(top).toEqual(["G5", "B0", "A0", "I3", "O3", "T", "T2", "P"]);
  expect(within(section).getAllByRole("heading", { level: 4 }).map(heading => heading.firstChild?.textContent)).toEqual(["G7", "A1", "A2"]);
  const nestedOf = (name: string) => [...(lineOf(name).parentElement!.querySelector(":scope > ul.settings-wallets-nested")?.querySelectorAll("h4") ?? [])].map(heading => heading.firstChild?.textContent);
  expect(nestedOf("A0")).toEqual(["A1", "A2"]);
  expect(nestedOf("G5")).toEqual(["G7"]);
  expect(nestedOf("B0")).toEqual([]);
  for (const list of section.querySelectorAll("ul")) expect(list.getAttribute("role")).toBe("list");
  expect(within(lineOf("A1")).getByText("Address index 1")).toBeTruthy();
  expect(within(lineOf("P")).getByText("Preview entry, no key")).toBeTruthy();
});

test("initials are hidden from screen readers, and nothing before a heading reads them", () => {
  const { section } = renderList();
  for (const avatar of section.querySelectorAll(".wallet-avatar")) expect(avatar.getAttribute("aria-hidden")).toBe("true");
  expect(lineOf("A0").querySelector(".wallet-avatar")?.textContent).toBe("A");
  const line = lineOf("A0");
  const heading = within(line).getByRole("heading");
  for (let node = heading.previousElementSibling ?? heading.parentElement!.previousElementSibling; node; node = node.previousElementSibling) expect(node.closest("[aria-hidden=true]")).not.toBeNull();
});

test("the phrase line in use shows In use in Use's place, read with its heading, and the others offer Use", () => {
  renderList(FIXTURE, "B0");
  const line = lineOf("B0");
  expect(within(line).getByRole("heading", { level: 3, name: "B0, In use" })).toBeTruthy();
  expect(within(line).queryByRole("button", { name: /^Use,/ })).toBeNull();
  const status = line.querySelector(".settings-wallets-status")!;
  expect(status.textContent).toBe("In use");
  expect(status.closest("[aria-hidden=true]")).not.toBeNull();
  expect(status.querySelector("svg")?.classList.contains("lucide-check")).toBe(true);
  for (const name of ["G5", "G7", "A0", "A1", "A2", "I3", "O3"]) {
    const use = within(lineOf(name)).getByRole("button", { name: `Use, ${name}` });
    expect(use.textContent).toBe("Use");
    expect(use.hasAttribute("aria-describedby")).toBe(false);
    expect(use.hasAttribute("title")).toBe(false);
    expect(use.querySelector("svg")?.classList.contains("lucide-check")).toBe(true);
    expect(within(lineOf(name)).queryByText("In use")).toBeNull();
  }
  expect(screen.getAllByText("In use")).toHaveLength(1);
});

test("a tracked line never offers Use: Track when not in use, Tracking when it is, both with the ScanEye icon", () => {
  renderList(FIXTURE, "T2");
  const track = within(lineOf("T")).getByRole("button", { name: "Track, T" });
  expect(track.textContent).toBe("Track");
  expect(track.querySelector("svg")?.classList.contains("lucide-scan-eye")).toBe(true);
  expect(track.querySelector("svg")?.classList.contains("lucide-check")).toBe(false);
  expect(track.hasAttribute("aria-describedby")).toBe(false);
  expect(track.hasAttribute("title")).toBe(false);
  const inUse = lineOf("T2");
  expect(within(inUse).getByRole("heading", { level: 3, name: "T2, Tracking" })).toBeTruthy();
  const status = inUse.querySelector(".settings-wallets-status")!;
  expect(status.textContent).toBe("Tracking");
  expect(status.closest("[aria-hidden=true]")).not.toBeNull();
  expect(status.querySelector("svg")?.classList.contains("lucide-scan-eye")).toBe(true);
  for (const name of ["T", "T2"]) {
    expect(within(lineOf(name)).queryByRole("button", { name: /^Use/ })).toBeNull();
    expect(within(lineOf(name)).queryByText("In use")).toBeNull();
  }
  expect(within(inUse).queryByRole("button", { name: /^Track/ })).toBeNull();
  expect(screen.queryByText("In use")).toBeNull();
});

test("a preview entry offers neither Use nor Track, and shows In use while it is the one in use", () => {
  renderList(FIXTURE, "B0");
  expect(within(lineOf("P")).queryByRole("button", { name: /^(Use|Track)/ })).toBeNull();
  cleanup();
  renderList(FIXTURE, "P");
  const line = lineOf("P");
  expect(within(line).getByRole("heading", { name: "P, In use" })).toBeTruthy();
  expect(line.querySelector(".settings-wallets-status")?.textContent).toBe("In use");
  expect(within(line).queryByRole("button", { name: /^(Use|Track)/ })).toBeNull();
});

test("an in-use nested line shows it on that line only", () => {
  renderList(FIXTURE, "A1");
  expect(within(lineOf("A1")).getByRole("heading", { level: 4, name: "A1, In use" })).toBeTruthy();
  expect(within(lineOf("A0")).getByRole("button", { name: "Use, A0" })).toBeTruthy();
  expect(screen.getAllByText("In use")).toHaveLength(1);
});

test("Use and Track choose their own line's wallet, nested ones included", () => {
  const { onChoose } = renderList(FIXTURE, "B0");
  fireEvent.click(screen.getByRole("button", { name: "Use, A2" }));
  fireEvent.click(screen.getByRole("button", { name: "Track, T" }));
  fireEvent.click(screen.getByRole("button", { name: "Use, G7" }));
  expect(onChoose.mock.calls).toEqual([["A2"], ["T"], ["G7"]]);
});

test("once the chosen wallet is in use, focus moves to its heading; a refused choice leaves focus where it is", () => {
  const { rerender, onChoose } = renderList(FIXTURE, "B0");
  const use = screen.getByRole("button", { name: "Use, A1" });
  use.focus();
  fireEvent.click(use);
  // Refused: the selection stays, so the button stays and keeps focus.
  expect(document.activeElement).toBe(use);
  rerender(inSettings(<SettingsWallets {...listProps(FIXTURE, "A1", { onChoose })} />));
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 4, name: "A1, In use" }));
});

const RECEIVE_OTHER = "Makes it the wallet in use, then opens Receive for it.";
const RECEIVE_IN_USE = "Opens Receive for this wallet.";
const SEND_OTHER = "Makes it the wallet in use, then prepares a transfer from it. Nothing is sent before you confirm.";
const SEND_IN_USE = "Prepares a transfer from this wallet. Nothing is sent before you confirm.";
const PHRASE_LINES = ["G5", "G7", "B0", "A0", "A1", "A2", "I3", "O3"];

/** The visible labels of a line's buttons and status, in order. */
const labels = (name: string) => [...lineOf(name).querySelectorAll(".settings-wallets-actions > li")].map(item => item.querySelector("button")?.textContent ?? item.textContent);

test("every recovery-phrase line offers Receive and Send after Use, and tracked and preview lines offer neither", () => {
  renderList(FIXTURE, "B0");
  for (const name of PHRASE_LINES) expect(labels(name).slice(0, 3), name).toEqual([name === "B0" ? "In use" : "Use", "Receive", "Send"]);
  for (const name of ["T", "T2", "P"]) {
    expect(within(lineOf(name)).queryByRole("button", { name: /^(Receive|Send)/ }), name).toBeNull();
  }
  const receive = screen.getByRole("button", { name: "Receive, A0" });
  const send = screen.getByRole("button", { name: "Send, A0" });
  expect(receive.querySelector("svg")?.classList.contains("lucide-arrow-down-left")).toBe(true);
  expect(send.querySelector("svg")?.classList.contains("lucide-arrow-up-right")).toBe(true);
  expect(receive.hasAttribute("title") || send.hasAttribute("title")).toBe(false);
});

test("Receive and Send act on their own line's wallet, nested ones included", () => {
  const { onReceive, onSend } = renderList(FIXTURE, "B0");
  fireEvent.click(screen.getByRole("button", { name: "Receive, A1" }));
  fireEvent.click(screen.getByRole("button", { name: "Send, G7" }));
  fireEvent.click(screen.getByRole("button", { name: "Send, B0" }));
  expect(onReceive.mock.calls).toEqual([["A1"]]);
  expect(onSend.mock.calls).toEqual([["G7"], ["B0"]]);
});

test("the descriptions of Receive and Send say whether the line becomes the one in use", () => {
  renderList(FIXTURE, "B0");
  expect(screen.getByRole("button", { name: "Receive, B0", description: RECEIVE_IN_USE })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send, B0", description: SEND_IN_USE })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Receive, A1", description: RECEIVE_OTHER })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send, A1", description: SEND_OTHER })).toBeTruthy();
});

test("once read from the network, Receive shows only on the lines the last read returned", () => {
  renderList(FIXTURE, "B0", { readIds: new Set(["A0", "A1", "T"]) });
  expect(PHRASE_LINES.filter(name => within(lineOf(name)).queryByRole("button", { name: `Receive, ${name}` }))).toEqual(["A0", "A1"]);
  expect(within(lineOf("T")).queryByRole("button", { name: /^Receive/ })).toBeNull();
  cleanup();
  renderList(FIXTURE, "B0", { readIds: new Set() });
  expect(screen.queryAllByRole("button", { name: /^Receive,/ })).toEqual([]);
  // Control: before any read, every recovery-phrase line offers it.
  cleanup();
  renderList(FIXTURE, "B0", { readIds: null });
  expect(screen.getAllByRole("button", { name: /^Receive,/ })).toHaveLength(PHRASE_LINES.length);
});

test("Send shows only while a transfer can be prepared", () => {
  renderList(FIXTURE, "B0", { sendable: false });
  expect(screen.queryAllByRole("button", { name: /^Send,/ })).toEqual([]);
  expect(screen.getAllByRole("button", { name: /^Receive,/ })).toHaveLength(PHRASE_LINES.length);
});

/** Renders the section again with `props` changed, keeping every line mounted. */
const relist = (rerender: (ui: ReactNode) => void, props: Partial<ListProps>) => rerender(inSettings(<SettingsWallets {...listProps(FIXTURE, "B0", props)} />));

test("when a focused Send or Receive goes with a connection change, focus moves to its own line's heading", () => {
  const { rerender } = renderList(FIXTURE, "B0");
  screen.getByRole("button", { name: "Send, A1" }).focus();
  relist(rerender, { sendable: false });
  expect(screen.queryByRole("button", { name: "Send, A1" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 4, name: "A1" }));

  relist(rerender, { sendable: false, readIds: null });
  screen.getByRole("button", { name: "Receive, G5" }).focus();
  relist(rerender, { sendable: false, readIds: new Set(["A0"]) });
  expect(screen.queryByRole("button", { name: "Receive, G5" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 3, name: "G5" }));
});

test("focus stays where it is when Send or Receive goes while it holds no focus", () => {
  const { rerender } = renderList(FIXTURE, "B0");
  // A focused Send that stays keeps focus while the line renders again.
  const send = screen.getByRole("button", { name: "Send, A1" });
  send.focus();
  relist(rerender, { readIds: new Set(["A1"]) });
  expect(document.activeElement).toBe(send);
  relist(rerender, {});
  // Another button of the same line keeps focus.
  const rename = screen.getByRole("button", { name: "Rename, A1" });
  rename.focus();
  relist(rerender, { sendable: false, readIds: new Set(["A0"]) });
  expect(screen.queryByRole("button", { name: "Receive, A1" })).toBeNull();
  expect(document.activeElement).toBe(rename);
  // Focus outside the section stays there.
  relist(rerender, {});
  const outside = document.createElement("button");
  document.body.append(outside);
  outside.focus();
  relist(rerender, { sendable: false, readIds: new Set(["A0"]) });
  expect(document.activeElement).toBe(outside);
  outside.remove();
  // Nothing focused: no heading takes focus.
  relist(rerender, {});
  relist(rerender, { sendable: false, readIds: new Set(["A0"]) });
  expect(document.activeElement).toBe(document.body);
});

const RENAME = "Gives it another name in this profile. Nothing else changes.";
const REMOVE = {
  phrase: "Asks to confirm, then removes it from this profile and deletes any copy of its recovery phrase kept on this device. The funds stay on the network; only its recovery phrase opens it again.",
  address: "Asks to confirm, then removes this address from this profile. The funds stay on the network; its recovery phrase opens it again.",
  watch: "Asks to confirm, then removes its name and address from this profile.",
  workspace: "Asks to confirm, then removes this entry from this profile.",
};

test("Rename and Remove close every line, Remove last and in the danger style; a preview entry offers Remove only", () => {
  renderList(FIXTURE, "B0");
  expect(labels("A0")).toEqual(["Use", "Receive", "Send", "Rename", "Remove"]);
  expect(labels("A1")).toEqual(["Use", "Receive", "Send", "Rename", "Remove"]);
  expect(labels("B0")).toEqual(["In use", "Receive", "Send", "Rename", "Remove"]);
  expect(labels("T")).toEqual(["Track", "Rename", "Remove"]);
  expect(labels("P")).toEqual(["Remove"]);
  const rename = screen.getByRole("button", { name: "Rename, A0" });
  const remove = screen.getByRole("button", { name: "Remove, A0" });
  expect(rename.querySelector("svg")?.classList.contains("lucide-tag")).toBe(true);
  expect(remove.querySelector("svg")?.classList.contains("lucide-trash-2")).toBe(true);
  expect(remove.classList.contains("danger-text")).toBe(true);
  expect(rename.classList.contains("danger-text")).toBe(false);
  expect(rename.hasAttribute("title") || remove.hasAttribute("title")).toBe(false);
});

test("Rename's description says nothing else changes, and Remove's what it removes for each kind", () => {
  renderList(FIXTURE, "B0");
  for (const name of ["A0", "T"]) expect(screen.getByRole("button", { name: `Rename, ${name}`, description: RENAME })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove, A0", description: REMOVE.phrase })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove, G7", description: REMOVE.address })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove, T", description: REMOVE.watch })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove, P", description: REMOVE.workspace })).toBeTruthy();
});

test("Remove on a recovery-phrase line above address index 0 says it removes the address, never a stored recovery phrase", () => {
  renderList([...FIXTURE, phrase("Old", undefined, "addr-Old")], "B0");
  // Nested lines, a group led above index 0, a phrase imported above index 0, and an unlinked address.
  for (const name of ["G5", "G7", "A1", "A2", "I3", "O3"]) {
    expect(screen.getByRole("button", { name: `Remove, ${name}`, description: REMOVE.address }), name).toBeTruthy();
  }
  // Index 0, also when saved without an index, keeps the text that names the stored recovery phrase.
  for (const name of ["B0", "A0", "Old"]) expect(screen.getByRole("button", { name: `Remove, ${name}`, description: REMOVE.phrase }), name).toBeTruthy();
});

test("Rename and Remove act on their own line's wallet, nested ones included", () => {
  const { onRename, onRemove } = renderList(FIXTURE, "B0");
  fireEvent.click(screen.getByRole("button", { name: "Rename, A1" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove, G7" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove, T" }));
  fireEvent.click(screen.getByRole("button", { name: "Rename, B0" }));
  expect(onRename.mock.calls.map(([wallet]) => wallet)).toEqual([FIXTURE.find(wallet => wallet.id === "A1"), FIXTURE.find(wallet => wallet.id === "B0")]);
  expect(onRemove.mock.calls.map(([wallet]) => wallet)).toEqual([FIXTURE.find(wallet => wallet.id === "G7"), FIXTURE.find(wallet => wallet.id === "T")]);
});

const REVEAL_DESCRIPTION = "Asks for this wallet's password, then shows its words on this screen only. If this device cannot read its stored copy, it says so instead.";

test("Recovery phrase shows only on the lines whose own wallet is offered, between Send and Rename, never inherited by nested lines", () => {
  renderList(FIXTURE, "B0", { offered: new Set(["A0", "G7", "B0"]) });
  expect(labels("A0")).toEqual(["Use", "Receive", "Send", "Recovery phrase", "Rename", "Remove"]);
  expect(labels("B0")).toEqual(["In use", "Receive", "Send", "Recovery phrase", "Rename", "Remove"]);
  expect(labels("G7")).toEqual(["Use", "Receive", "Send", "Recovery phrase", "Rename", "Remove"]);
  for (const name of ["A1", "A2", "G5", "I3", "O3"]) expect(within(lineOf(name)).queryByRole("button", { name: /^Recovery phrase/ }), name).toBeNull();
  const button = screen.getByRole("button", { name: "Recovery phrase, A0", description: REVEAL_DESCRIPTION });
  expect(button.querySelector("svg")?.classList.contains("lucide-file-key")).toBe(true);
  expect(button.hasAttribute("title")).toBe(false);
  cleanup();
  // Offered ids of tracked addresses or preview entries never give them the button.
  renderList(FIXTURE, "B0", { offered: new Set(["T", "P"]) });
  expect(screen.queryAllByRole("button", { name: /^Recovery phrase/ })).toEqual([]);
});

test("Recovery phrase opens for its own line's wallet, nested ones included", () => {
  const { onShowPhrase } = renderList(FIXTURE, "B0", { offered: new Set(["A0", "A1"]) });
  fireEvent.click(screen.getByRole("button", { name: "Recovery phrase, A1" }));
  fireEvent.click(screen.getByRole("button", { name: "Recovery phrase, A0" }));
  expect(onShowPhrase.mock.calls.map(([wallet]) => wallet.id)).toEqual(["A1", "A0"]);
});

test("no line shows an address", () => {
  const { section } = renderList();
  const addresses = FIXTURE.map(wallet => wallet.address).filter(Boolean);
  const shown = (root: Element) => addresses.filter(address => root.textContent?.includes(address));
  expect(shown(section)).toEqual([]);
  // Control: the same check finds an address that is on the page.
  const control = document.createElement("code");
  control.textContent = FIXTURE[0].address;
  document.body.append(control);
  expect(shown(document.body)).toEqual([FIXTURE[0].address]);
  control.remove();
});

test("no section while the profile holds no wallet", () => {
  render(<SettingsWallets {...listProps([], null)} />);
  expect(screen.queryByRole("region", { name: "Wallets" })).toBeNull();
});

test("the section's rules: full width, full names that wrap, lines and buttons that wrap, nested lines indented, larger targets on a small screen", () => {
  const sheet = loadSheet("settings-wallets.css");
  const sheets = [sheet, loadSheet("styles.css")];
  const { section } = renderList(FIXTURE, "B0");
  expect(declared(sheet, section, "grid-column")).toContain("1 / -1");
  for (const heading of [within(lineOf("A0")).getByRole("heading"), within(lineOf("A1")).getByRole("heading")]) {
    expect(declared(sheet, heading, "overflow-wrap")).toContain("anywhere");
    expect(declared(sheet, heading, "min-width")).toContain("0px");
    expect(reachable(sheets, heading, "text-overflow", "screen")).not.toContain("ellipsis");
    expect(reachable(sheets, heading, "white-space", "screen")).not.toContain("nowrap");
    expect(reachable(sheets, heading, "overflow", "screen")).not.toContain("hidden");
    // The headings keep the global focus ring.
    expect(reachable(sheets, heading, "outline", "screen").filter(value => /none|^0/.test(value))).toEqual([]);
    expect(reachable(sheets, heading.closest(".settings-wallets-name")!, "min-width", "screen")).toContain("0px");
  }
  const line = lineOf("A0");
  const actionList = line.querySelector(".settings-wallets-actions")!;
  expect(declared(sheet, line, "flex-wrap")).toContain("wrap");
  expect(declared(sheet, actionList, "flex-wrap")).toContain("wrap");
  // Every rule that reaches a nested list indents it.
  const nested = section.querySelector(".settings-wallets-nested")!;
  const indents = reachable([sheet], nested, "padding-left", "screen");
  expect(indents.length).toBeGreaterThan(0);
  for (const value of indents) expect(parseFloat(value), value).toBeGreaterThan(0);
  // On a small screen, buttons are at least 44px tall and the lists keep 18px from the panel's sides.
  const button = within(line).getByRole("button", { name: "Use, A0" });
  expect(declared(sheet, button, "min-height", "(max-width: 600px)")).toContain("44px");
  const list = section.querySelector(".settings-wallets-list")!;
  expect(declared(sheet, list, "padding-left", "(max-width: 600px)")).toContain("18px");
  expect(declared(sheet, list, "padding-right", "(max-width: 600px)")).toContain("18px");
  // The status read with a heading is hidden visually only.
  const hidden = within(line).queryByText(", In use") ?? section.querySelector(".settings-wallets-hidden")!;
  expect(declared(sheet, hidden, "clip-path")).toContain("inset(50%)");
});
