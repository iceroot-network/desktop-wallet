// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic } from "@iceroot-network/sdk";
import { WalletActionFlow, type WalletAction, type WalletChange } from "./WalletFlows";
import { accountFor, lockAll } from "./keys";
import { askedOnLock } from "./onLock";
import { recordedAddresses, recordedNetwork } from "./test/replay";
import { wordsOnPage } from "./test/phraseOnPage";

// Every phrase `newPhrase` made, in order: one for each start of "Create a wallet".
const made = vi.hoisted(() => ({ phrases: [] as string[] }));
vi.mock("./keys", async original => {
  const real = await original<typeof import("./keys")>();
  return { ...real, newPhrase: () => { const phrase = real.newPhrase(); made.phrases.push(phrase); return phrase; } };
});
/** The words of the last phrase made. */
const madeWords = () => made.phrases[made.phrases.length - 1].split(" ");

afterEach(() => { cleanup(); lockAll(); made.phrases = []; });

const COVER = "Reveal recovery phrase";
const REMINDER = "Make sure no one can see your screen.";

/** The words of the create step's list once the covered list's button is used. */
function revealWords(): string[] {
  fireEvent.click(screen.getByRole("button", { name: COVER }));
  return within(screen.getByRole("list", { name: "Recovery phrase" })).getAllByRole("listitem").map(item => item.textContent ?? "");
}

const written = () => screen.getByRole<HTMLButtonElement>("button", { name: "I’ve written it down" });

/**
 * Tries every way from the covered create step to the asked words: "I’ve written it down" is
 * disabled, so it takes no focus (Tab and its keys never reach it) and no click, and a submit of the
 * form, as Enter in the name field sends, asks for nothing and saves nothing. The words stay covered.
 */
function cannotConfirm(onSave: (change: WalletChange) => unknown) {
  expect(screen.getByRole("button", { name: COVER })).toBeTruthy();
  const button = written();
  expect(button.disabled).toBe(true);
  button.focus();
  expect(document.activeElement).not.toBe(button);
  fireEvent.click(button);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Save wallet/ }).disabled).toBe(true);
  fireEvent.submit(screen.getByLabelText(/^Wallet name/).closest("form")!);
  expect(screen.queryAllByLabelText(/^Word \d+$/)).toEqual([]);
  expect(screen.queryByRole("button", { name: "Show the words again" })).toBeNull();
  expect(onSave).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: COVER })).toBeTruthy();
}

/** The page's markup, with React's `useId` values numbered in the order they appear. */
function markup(): string {
  const ids = new Map<string, string>();
  return document.body.innerHTML.replace(/_[rR]_[0-9a-zA-Z]+_/g, id => {
    if (!ids.has(id)) ids.set(id, `id-${ids.size}`);
    return ids.get(id)!;
  });
}

/** The text an element shows, without the hints only screen readers get. */
function visibleText(element: Element): string {
  const shown = element.cloneNode(true) as Element;
  shown.querySelectorAll(".recovery-phrase-link-hint").forEach(hint => hint.remove());
  return shown.textContent ?? "";
}

test("creates a wallet: the phrase is confirmed, its key opened, and only the address is saved", async () => {
  const { net } = await recordedNetwork();
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "setup", initial: "create" }} net={net} onSave={onSave} onExit={() => {}} />);

  const words = revealWords();
  expect(words).toHaveLength(24);
  // The words shown are the new phrase's, which the asked words are checked against below.
  expect(words).toEqual(madeWords());
  fireEvent.change(screen.getByLabelText(/^Wallet name/), { target: { value: "Savings" } });
  fireEvent.click(screen.getByRole("button", { name: "I’ve written it down" }));

  // Three positions are asked, at random; a wrong word is refused.
  const asked = screen.getAllByLabelText(/^Word \d+$/) as HTMLInputElement[];
  expect(asked).toHaveLength(3);
  for (const input of asked) fireEvent.change(input, { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText(/Enter the requested words/);
  expect(onSave).not.toHaveBeenCalled();

  for (const input of screen.getAllByLabelText(/^Word \d+$/) as HTMLInputElement[]) {
    const position = Number(input.labels?.[0].textContent?.replace("Word ", ""));
    fireEvent.change(input, { target: { value: words[position - 1] } });
  }
  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText("Wallet ready.");

  const change = onSave.mock.calls[0][0];
  expect(change.kind).toBe("addWallet");
  if (change.kind !== "addWallet") return;
  expect(change.wallet).toMatchObject({ kind: "phrase", name: "Savings", index: 0 });
  expect(accountFor(change.wallet.id)?.address).toBe(change.wallet.address);
  expect(change.wallet.publicKey).toBe(accountFor(change.wallet.id)?.publicKey);
  // What is saved holds no phrase: no field for one, and not its words in order.
  expect(Object.keys(change.wallet).sort()).toEqual(["address", "createdAt", "id", "index", "kind", "name", "publicKey"]);
  expect(JSON.stringify(change)).not.toContain(words.slice(0, 2).join(" "));
});

test("the create step asks to save the recovery phrase, and its first mention opens what the phrase is", async () => {
  const { net } = await recordedNetwork();
  render(<div data-theme="light"><WalletActionFlow action={{ kind: "setup", initial: "create" }} net={net} onSave={async () => {}} onExit={() => {}} /></div>);
  const shownWords = () => within(screen.getByRole("list", { name: "Recovery phrase" })).getAllByRole("listitem").map(item => item.textContent ?? "");
  const words = revealWords();
  // With a name, a submit of the form before the words are confirmed shows an error.
  fireEvent.change(screen.getByLabelText(/^Wallet name/), { target: { value: "Savings" } });

  const heading = screen.getByRole("heading", { level: 3, name: "Save your recovery phrase" });
  // A screen reader also hears what the link opens; it shows only the words "recovery phrase".
  const link = screen.getByRole("button", { name: "recovery phrase, what is a recovery phrase?" });
  expect(visibleText(link)).toBe("recovery phrase");
  const intro = link.closest("p")!;
  expect(heading.nextElementSibling).toBe(intro);
  expect(visibleText(intro)).toBe("This is your wallet's recovery phrase. Write it down in the correct order and keep it in a secure place. Keep no digital copy: no screenshots, photos, files or copy and paste. Anyone who has your recovery phrase can access your wallet. Never share it with anyone. IceRoot cannot recover it. This wallet does not keep it, so you enter it again to sign after this session.");
  // Only the first mention is the link.
  expect(within(intro).getAllByRole("button")).toEqual([link]);
  expect(intro.firstChild?.textContent).toBe("This is your wallet's ");
  expect(intro.childNodes[1]).toBe(link);
  expect(link.getAttribute("type")).toBe("button");

  // A wallet that keeps neither the phrase nor a password: the session variant, in the page's theme.
  fireEvent.click(link);
  const dialog = screen.getByRole("dialog", { name: "What is a recovery phrase?" });
  expect(within(dialog).getByText(/This wallet does not keep your recovery phrase, so you enter it each time you sign after this session/)).toBeTruthy();
  expect(dialog.textContent).not.toMatch(/password/i);
  expect(dialog.closest("[data-theme]")?.getAttribute("data-theme")).toBe("light");
  fireEvent.click(within(dialog).getByRole("button", { name: "Got it" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(link);

  // Opening it changes nothing in the flow: the same words, still shown and to be confirmed, and the form not submitted.
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
  expect(shownWords()).toEqual(words);
  expect(screen.getByRole("button", { name: "I’ve written it down" })).toBeTruthy();
  expect(screen.queryAllByLabelText(/^Word \d+$/)).toEqual([]);
  expect(screen.queryByRole("alert")).toBeNull();
});

/**
 * The values that loaded stylesheet rules declare for `property` on `element`, in rules for the
 * screen or, with `media`, only in `@media` rules whose condition is `media`. jsdom computes no
 * cascade for these properties, so the rules are read directly (wallet-flows.css loads in tests,
 * vite.config.ts).
 */
function declared(element: Element, property: string, media = ""): string[] {
  const values: string[] = [];
  const visit = (rules: CSSRuleList, inMedia: string) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (inMedia === media && element.matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if (rule instanceof CSSMediaRule) visit(rule.cssRules, rule.media.mediaText);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) visit(sheet.cssRules, "");
  return values.filter(Boolean);
}

type Medium = "screen" | "print";

/**
 * Whether the rules of an `@media` rule with the list `media` can apply in `medium`: some query
 * names it or `all`, names no media type, or is negated (read as possibly applying).
 */
function reaches(media: MediaList, medium: Medium): boolean {
  return Array.from(media).some(query => {
    const type = /^(?:only\s+)?([a-z-]+)/i.exec(query)?.[1].toLowerCase();
    return type === undefined || type === "not" || type === "all" || type === medium;
  });
}

/**
 * The values that every loaded rule that can apply in `medium` declares for `property` on
 * `element`: rules at the top level, in `@media` rules that reach the medium, and in other
 * conditional groups (`@supports`, `@container`, `@layer`), read as if their condition held.
 */
function reachable(element: Element, property: string, medium: Medium): string[] {
  const values: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (element.matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if (rule instanceof CSSMediaRule) { if (reaches(rule.media, medium)) visit(rule.cssRules); }
      else if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) visit(sheet.cssRules);
  return values.filter(Boolean);
}

/**
 * Fails when a loaded rule that can apply in `medium` declares a value other than `safe` for
 * `property` on `element`, or on any element from it up to `upTo`: a later or more specific rule
 * would undo the pinned one, and a `visibility` of a descendant overrides the hidden one it inherits.
 */
function nothingElse(element: Element, property: string, safe: string, medium: Medium, upTo = element) {
  for (let node: Element | null = element; node; node = node === upTo ? null : node.parentElement)
    expect(reachable(node, property, medium).filter(value => value !== safe), `${property} on ${node.tagName} "${node.className}"`).toEqual([]);
}

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

/**
 * Adds the stylesheet `file`, next to this test, to the document, read from disk: in tests Vite
 * loads only the stylesheets vite.config.ts names, and this one is not among them.
 */
function loadSheet(file: string): CSSStyleSheet {
  const style = document.createElement("style");
  style.textContent = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  document.head.append(style);
  return style.sheet!;
}

test("while the create step shows the words, copy, the menu and Ctrl+S are cancelled, and paste in the name field is not", async () => {
  const { net } = await recordedNetwork();
  // The cover brings phrase-grid.css onto the page, so its rules are read too.
  const phraseSheet = loadSheet("phrase-grid.css");
  try {
    render(<WalletActionFlow action={{ kind: "setup", initial: "create" }} net={net} onSave={async () => {}} onExit={() => {}} />);
    // The guard is on from the step's start, while the words are still covered.
    expect(fireEvent.copy(screen.getByRole("button", { name: COVER }))).toBe(false);
    revealWords();
    const list = screen.getByRole("list", { name: "Recovery phrase" });
    const word = list.querySelector("code")!;
    const field = screen.getByLabelText(/^Wallet name/);
    expect(fireEvent.copy(word)).toBe(false);
    expect(fireEvent.contextMenu(word)).toBe(false);
    expect(fireEvent.keyDown(word, { key: "s", code: "KeyS", ctrlKey: true })).toBe(false);
    // The name field shares the form: it can still be pasted into.
    expect(fireEvent.paste(field)).toBe(true);
    // The words cannot be selected, and print leaves them out; no rule that can apply allows either.
    expect(declared(word, "user-select")).toContain("none");
    expect(declared(list, "visibility", "print")).toContain("hidden");
    const shown = [...list.querySelectorAll("code")];
    expect(shown).toHaveLength(24);
    for (const each of shown) {
      for (const property of ["user-select", "-webkit-user-select"]) nothingElse(each, property, "none", "screen");
      nothingElse(each, "visibility", "hidden", "print", list);
    }

    fireEvent.click(screen.getByRole("button", { name: "I’ve written it down" }));
    expect(screen.queryByRole("list", { name: "Recovery phrase" })).toBeNull();
    expect(fireEvent.copy(field)).toBe(true);
    expect(fireEvent.contextMenu(field)).toBe(true);
    expect(fireEvent.keyDown(field, { key: "s", code: "KeyS", ctrlKey: true })).toBe(true);

    // Showing the words again guards them again, covered until the button is used.
    fireEvent.click(screen.getByRole("button", { name: "Show the words again" }));
    expect(fireEvent.copy(screen.getByRole("button", { name: COVER }))).toBe(false);
    revealWords();
    expect(fireEvent.copy(screen.getByRole("list", { name: "Recovery phrase" }))).toBe(false);
  } finally { phraseSheet.ownerNode?.remove(); }
});

test("the create step starts covered: no word of the new phrase is on the page until its button is used", async () => {
  const { net } = await recordedNetwork();
  render(<WalletActionFlow action={{ kind: "setup", initial: "create" }} net={net} onSave={async () => {}} onExit={() => {}} />);
  const words = madeWords();
  const cover = screen.getByRole("button", { name: COVER, description: REMINDER });
  const covered = cover.closest(".phrase-cover")!;
  expect(document.querySelectorAll(".phrase-words code")).toHaveLength(0);
  expect(wordsOnPage(covered, words)).toEqual([]);
  expect(screen.queryByRole("list", { name: "Recovery phrase" })).toBeNull();
  // One placeholder for each word, holding nothing, and none of them read by screen readers.
  const placeholders = [...covered.querySelectorAll(".phrase-placeholder")];
  expect(placeholders).toHaveLength(24);
  expect(placeholders.every(placeholder => placeholder.childNodes.length === 0)).toBe(true);
  expect(within(covered as HTMLElement).queryAllByRole("listitem")).toEqual([]);
  // The words cannot be confirmed as written down before they were shown.
  expect(written().disabled).toBe(true);

  fireEvent.click(cover);
  const list = screen.getByRole("list", { name: "Recovery phrase" });
  expect([...list.querySelectorAll("code")].map(word => word.textContent)).toEqual(words);
  // Control for the check above: it finds every word once they show.
  expect(wordsOnPage(list, words)).toEqual(words);
  expect(document.activeElement).toBe(list);
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
  expect(written().disabled).toBe(false);
});

test("I’ve written it down waits for the words to be shown, on every return to them, and nothing else asks the words", async () => {
  const { net } = await recordedNetwork();
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "setup", initial: "create" }} net={net} onSave={onSave} onExit={() => {}} />);
  fireEvent.change(screen.getByLabelText(/^Wallet name/), { target: { value: "Savings" } });
  cannotConfirm(onSave);
  const words = revealWords();
  // Shown once, the button takes focus and leads to the asked words.
  expect(written().disabled).toBe(false);
  written().focus();
  expect(document.activeElement).toBe(written());
  fireEvent.click(written());
  expect(screen.getAllByLabelText(/^Word \d+$/)).toHaveLength(3);

  // Show the words again: covered again, and so is the wait.
  fireEvent.click(screen.getByRole("button", { name: "Show the words again" }));
  cannotConfirm(onSave);
  expect(revealWords()).toEqual(words);
  expect(written().disabled).toBe(false);

  // Back, then a new start: a new phrase, covered, with the same wait.
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: /^Create a wallet/ }));
  cannotConfirm(onSave);
  expect(revealWords()).toEqual(madeWords());
  expect(written().disabled).toBe(false);
  fireEvent.click(written());
  expect(screen.getAllByLabelText(/^Word \d+$/)).toHaveLength(3);
});

test("covered, the create step's page is the same whatever the phrase: nothing of the words is on it", async () => {
  const { net } = await recordedNetwork();
  const pages: { covered: string; shown: string }[] = [];
  for (const _mount of [1, 2]) {
    render(<WalletActionFlow action={{ kind: "setup", initial: "create" }} net={net} onSave={async () => {}} onExit={() => {}} />);
    const covered = markup();
    revealWords();
    pages.push({ covered, shown: markup() });
    cleanup();
  }
  expect(made.phrases).toHaveLength(2);
  expect(made.phrases[1]).not.toBe(made.phrases[0]);
  expect(pages[1].covered).toBe(pages[0].covered);
  // Control: with the words shown, the two pages differ.
  expect(pages[1].shown).not.toBe(pages[0].shown);
});

test("each return to the words comes covered: Show the words again, and a new start after Back", async () => {
  const { net } = await recordedNetwork();
  render(<WalletActionFlow action={{ kind: "setup", initial: "create" }} net={net} onSave={async () => {}} onExit={() => {}} />);
  const words = revealWords();
  fireEvent.click(screen.getByRole("button", { name: "I’ve written it down" }));
  fireEvent.click(screen.getByRole("button", { name: "Show the words again" }));
  expect(screen.getByRole("button", { name: COVER })).toBeTruthy();
  expect(document.querySelectorAll(".phrase-words code")).toHaveLength(0);
  expect(revealWords()).toEqual(words);

  // Back to the start: the step that folds away holds no word.
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  const leaving = document.querySelector(".flow-panel-content.is-leaving")!;
  expect(leaving).not.toBeNull();
  expect(leaving.querySelectorAll("code")).toHaveLength(0);
  expect(wordsOnPage(leaving.querySelector(".phrase-cover")!, words)).toEqual([]);
  // Creating again makes a new phrase, covered.
  fireEvent.click(screen.getByRole("button", { name: /^Create a wallet/ }));
  expect(madeWords()).not.toEqual(words);
  expect(screen.getByRole("button", { name: COVER })).toBeTruthy();
  expect(revealWords()).toEqual(madeWords());
});

test("imports at an address index and releases the key when saving fails", async () => {
  const { net } = await recordedNetwork();
  const phrase = Mnemonic.generate();
  const expected = net.keys.fromPhrase(phrase, { account: 0, index: 2 });
  const first = net.keys.fromPhrase(phrase, { account: 0, index: 0 });
  const onSave = vi.fn(async () => { throw new Error("The disk is full."); });
  render(<WalletActionFlow action={{ kind: "setup", initial: "import" }} net={net} onSave={onSave} onExit={() => {}} />);
  fireEvent.change(screen.getByLabelText(/^Wallet name/), { target: { value: "Imported" } });
  fireEvent.change(screen.getByLabelText(/^Recovery phrase/), { target: { value: phrase } });
  fireEvent.change(screen.getByLabelText(/^Address index/), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText("The disk is full.");
  const saved = (onSave.mock.calls[0] as unknown as [WalletChange])[0];
  // Above index 0 the phrase's first address is kept too, so it joins the other wallets of its phrase.
  expect(saved).toMatchObject({ kind: "addWallet", wallet: { kind: "phrase", address: expected.address, publicKey: expected.publicKey, index: 2, firstAddress: first.address } });
  if (saved.kind === "addWallet") {
    expect(Object.keys(saved.wallet).sort()).toEqual(["address", "createdAt", "firstAddress", "id", "index", "kind", "name", "publicKey"]);
    expect(accountFor(saved.wallet.id)).toBeUndefined();
  }
  expect(screen.getByLabelText(/^Recovery phrase/)).toBeTruthy();
  expected.release(); first.release();
});

test("an import's address index is held at 2^31 - 1, the largest a derivation path takes, and the wallet is derived there", async () => {
  const { net } = await recordedNetwork();
  // The largest address index of a derivation path (MAX_ADDRESS_INDEX in src-tauri/src/lib.rs).
  const last = 2 ** 31 - 1;
  const phrase = Mnemonic.generate();
  const expected = net.keys.fromPhrase(phrase, { account: 0, index: last });
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "setup", initial: "import" }} net={net} onSave={onSave} onExit={() => {}} />);
  fireEvent.change(screen.getByLabelText(/^Wallet name/), { target: { value: "Imported" } });
  fireEvent.change(screen.getByLabelText(/^Recovery phrase/), { target: { value: phrase } });
  const field = screen.getByLabelText<HTMLInputElement>(/^Address index/);
  // One above it: the field holds the largest index, not the typed one, and states its bound.
  fireEvent.change(field, { target: { value: String(last + 1) } });
  expect(field.value).toBe(String(last));
  expect(field.max).toBe(String(last));
  // Saved, the wallet is the phrase's key at that index.
  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText("Wallet ready.");
  expect(onSave.mock.calls[0][0]).toMatchObject({ kind: "addWallet", wallet: { kind: "phrase", index: last, address: expected.address, publicKey: expected.publicKey } });
  expected.release();
});

test("tracks only an address of the connected network", async () => {
  const { net } = await recordedNetwork();
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "setup", initial: "watch" }} net={net} onSave={onSave} onExit={() => {}} />);
  fireEvent.change(screen.getByLabelText(/^Wallet name/), { target: { value: "Watched" } });
  fireEvent.change(screen.getByLabelText(/^Address(?! index)/), { target: { value: "NOT-AN-ADDRESS" } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText(/not an address of the connected network/);
  expect(onSave).not.toHaveBeenCalled();

  const [address] = recordedAddresses();
  fireEvent.change(screen.getByLabelText(/^Address(?! index)/), { target: { value: ` ${address} ` } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Address saved.");
  expect(onSave.mock.calls[0][0]).toMatchObject({ kind: "addWallet", wallet: { kind: "watch", address } });
});

test("without a network, the chooser says why and its options wait for the connection", async () => {
  const { net } = await recordedNetwork();
  const options = [/^Create a wallet/, /^Import a wallet/, /^Track an address/];
  const flow = (current: typeof net | null) => <WalletActionFlow action={{ kind: "setup", initial: "choose" }} net={current} onSave={async () => {}} onExit={() => {}} />;
  const { rerender } = render(flow(null));
  expect(screen.getByRole("status").textContent).toMatch(/connect/i);
  for (const name of options) expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);

  rerender(flow(net));
  expect(screen.queryByRole("status")).toBeNull();
  for (const name of options) expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false);
});

test("a step opened while the network connects stays open", () => {
  render(<WalletActionFlow action={{ kind: "setup", initial: "import" }} net={null} onSave={async () => {}} onExit={() => {}} />);
  expect(screen.getByLabelText(/^Recovery phrase/)).toBeTruthy();
});

test("asks the inactivity lock to close it while it holds a recovery phrase, and nothing otherwise", async () => {
  const { net } = await recordedNetwork();
  render(<WalletActionFlow action={{ kind: "setup", initial: "create" }} net={net} onSave={async () => {}} onExit={() => {}} />);
  expect(askedOnLock("close")).toBe(true);
  cleanup();
  expect(askedOnLock("close")).toBe(false);

  // An import until its wallet is saved: the phrase is then cleared.
  render(<WalletActionFlow action={{ kind: "setup", initial: "import" }} net={net} onSave={async () => {}} onExit={() => {}} />);
  expect(askedOnLock("close")).toBe(true);
  fireEvent.change(screen.getByLabelText(/^Wallet name/), { target: { value: "Imported" } });
  fireEvent.change(screen.getByLabelText(/^Recovery phrase/), { target: { value: Mnemonic.generate() } });
  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText("Wallet ready.");
  expect(askedOnLock("close")).toBe(false);
  cleanup();

  // Tracking an address and saving a contact hold no secret.
  render(<WalletActionFlow action={{ kind: "setup", initial: "watch" }} net={net} onSave={async () => {}} onExit={() => {}} />);
  expect(askedOnLock("close")).toBe(false);
  cleanup();
  render(<WalletActionFlow action={{ kind: "contact" }} net={net} onSave={async () => {}} onExit={() => {}} />);
  expect(askedOnLock("close")).toBe(false);
});

test("Clear all data asks once, names what it removes, and saves exactly the reset", async () => {
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "reset" }} net={null} onSave={onSave} onExit={() => {}} />);
  expect(screen.getByRole("heading", { name: "Clear local data", level: 1 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Clear every profile on this device?" })).toBeTruthy();
  expect(screen.getByText("This removes all profiles, wallet references, contacts, preferences and stored keystores, and releases every open key. Only their recovery phrases open those wallets again. Export a copy in Settings first if you need one.")).toBeTruthy();
  const danger = screen.getByRole("button", { name: "Clear local data" });
  expect(danger.classList.contains("button-danger")).toBe(true);
  fireEvent.click(danger);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave.mock.calls[0]).toEqual([{ kind: "reset" }]);
});

test("an action kind that no case of the save handles saves nothing, and never clears all data", async () => {
  const onSave = vi.fn(async (_change: WalletChange) => {});
  // A kind the union does not hold, as a later kind without its own case would arrive.
  const forged = { kind: "probe", wallet: { id: "probe", name: "Probe", kind: "watch", address: "address", createdAt: "2026-01-01" } } as unknown as WalletAction;
  render(<WalletActionFlow action={forged} net={null} onSave={onSave} onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Clear local data" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Your changes could not be saved.");
  expect(onSave).not.toHaveBeenCalled();
});
