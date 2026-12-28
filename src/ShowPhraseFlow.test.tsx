// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ShowPhraseFlow } from "./ShowPhraseFlow";
import { lockAll, subscribeLocks } from "./keys";
import { askedOnLock } from "./onLock";
import type { WalletReference } from "./storage";
import { wordsOnPage } from "./test/phraseOnPage";

// The wallet's stored keystore, as a test gives it, and the keystore save, which nothing here may call.
const stores = vi.hoisted(() => ({ load: vi.fn(async (_profile: string, _wallet: string): Promise<string | null> => null), save: vi.fn(async () => {}) }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), loadKeystore: stores.load, saveKeystore: stores.save }));

// The paint before the keystore opens; a test can hold it to lock, blur or close meanwhile.
const paint = vi.hoisted(() => ({ hold: null as Promise<void> | null }));
vi.mock("./afterPaint", () => ({ afterPaint: () => paint.hold ?? Promise.resolve() }));

// The native `vault_reveal_phrase` command as profileVault.ts calls it, replaced by a fake that knows two
// wallets: it counts every call (`started`), records each answer it gave (`calls`), and runs `during` first.
const fx = vi.hoisted(() => ({
  PASSWORD: "correct horse battery",
  LEGACY_PASSWORD: "old wallet passphrase",
  PHRASE: "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual",
  OTHER_PHRASE: "adapt add addict address adjust admit adult advance advice aerobic affair afford afraid again age agent agree ahead aim air airport aisle alarm album",
  ADDRESS: "tice1qsavings",
  OTHER_ADDRESS: "tice1qother",
  activeWallet: "main" as "main" | "other" | "missing" | "legacy",
  started: 0, calls: [] as string[], during: null as (() => void) | null
}));
const { PASSWORD, LEGACY_PASSWORD, PHRASE } = fx;
const opened = fx;
vi.mock("./profileVault", async original => {
  const real = await original<typeof import("./profileVault")>();
  const { PqError } = await import("./pqKeys");
  const owners: Record<string, { address: string; phrase: string; legacy?: boolean }> = {
    main: { address: fx.ADDRESS, phrase: fx.PHRASE },
    other: { address: fx.OTHER_ADDRESS, phrase: fx.OTHER_PHRASE },
    legacy: { address: fx.ADDRESS, phrase: fx.PHRASE, legacy: true }
  };
  return {
    ...real,
    revealPhraseWithVault: async (_profile: string, _walletId: string, password: string, place: { address: string }, legacyPassword?: string) => {
      fx.started += 1;
      fx.during?.();
      if (password !== fx.PASSWORD) throw new PqError("WrongPassword", "That password did not unlock this profile.");
      if (fx.activeWallet === "missing") throw new PqError("KeystoreMissing", "The saved keystore file for this wallet could not be found.");
      const owner = owners[fx.activeWallet];
      if (owner.legacy) {
        if (!legacyPassword) throw new PqError("LegacyWalletPasswordRequired", "This wallet still uses its previous wallet password. Enter it once to update it to your profile password.");
        if (legacyPassword !== fx.LEGACY_PASSWORD) throw new PqError("WrongPasswordOrCorrupt", "The password is wrong, or this keystore is damaged.");
      }
      if (!owner || owner.address !== place.address) throw new PqError("WrongWallet", "This keystore belongs to another wallet.");
      fx.calls.push(owner.phrase);
      return owner.phrase.split(" ");
    }
  };
});

// The lock subscriptions the flow makes, and how many of them were stopped.
const locks = vi.hoisted(() => ({ made: 0, stopped: 0 }));
vi.mock("./keys", async original => {
  const real = await original<typeof import("./keys")>();
  return { ...real, subscribeLocks: (listener: () => void) => {
    locks.made += 1;
    const stop = real.subscribeLocks(listener);
    return () => { locks.stopped += 1; stop(); };
  } };
});

const HIDDEN = "Hidden because this window lost focus or was hidden, printing started, or the profile locked. Enter your profile password to show the words again.";
const LOCKED_BEFORE = "The profile locked before the password was checked. Unlock it and try again.";
const COVER = "Reveal recovery phrase";
const REMINDER = "Make sure no one can see your screen.";

const phrase = PHRASE;
const wallet: WalletReference = { id: "wallet", name: "Savings", kind: "phrase", address: fx.ADDRESS, publicKey: "ab".repeat(8), index: 0, createdAt: "2026-01-01" };
// The wallet `other` belongs to: the same id and name as `wallet`, another phrase.
const otherWallet: WalletReference = { ...wallet, address: fx.OTHER_ADDRESS };
beforeEach(() => {
  fx.activeWallet = "main";
  // jsdom reports focus only once an element was focused; the app window has it.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => {
  cleanup(); lockAll(); vi.restoreAllMocks();
  stores.load.mockReset(); stores.save.mockClear();
  paint.hold = null; opened.started = 0; opened.calls = []; opened.during = null;
  fx.activeWallet = "main";
});

const view = (onExit: () => void = () => {}, shown: WalletReference = wallet) => <ShowPhraseFlow profileId="profile" wallet={shown} onExit={onExit} />;
/** Every word on the page, in every pane, hidden ones included. */
const shownWords = () => [...document.querySelectorAll(".phrase-word")].map(word => word.textContent ?? "");
/** The phrase card of the current step. */
const card = () => document.querySelector(".flow-panel.is-current .phrase-card");
const passwordField = () => screen.findByLabelText<HTMLInputElement>(/^Profile password/);
/** A promise the paint waits on, and the function that ends the wait. */
function holdPaint(): () => void {
  let painted!: () => void;
  paint.hold = new Promise(resolve => { painted = resolve; });
  return painted;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

/** Types `password` and submits it. */
async function submit(password = PASSWORD) {
  fireEvent.change(await passwordField(), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Show recovery phrase" }));
}
/** Submits the right password and returns the covered card's button once it shows. */
async function covered(): Promise<HTMLElement> {
  await submit();
  return screen.findByRole("button", { name: COVER }, { timeout: 10_000 });
}
/** Submits the right password, uses the covered card's button and waits for the words. */
async function reveal() {
  fireEvent.click(await covered());
  await waitFor(() => expect(shownWords()).toHaveLength(24), { timeout: 10_000 });
}
/** The text an element shows, without the hints only screen readers get. */
function visibleText(element: Element): string {
  const shown = element.cloneNode(true) as Element;
  shown.querySelectorAll(".recovery-phrase-link-hint").forEach(hint => hint.remove());
  return shown.textContent ?? "";
}
const currentStep = () => document.querySelector(".flow-panel.is-current h2")?.textContent;

test("asks the profile password, then shows the words in order with their card and notes, in the approved words", async () => {
  render(view());
  expect(screen.getByRole("heading", { level: 1, name: "Recovery phrase of Savings" })).toBeTruthy();
  const field = await passwordField();
  expect(currentStep()).toBe("Password");
  expect(screen.getByText("Re-enter your profile password to show the recovery phrase of Savings. Check that no one can see your screen and that it is not shared or recorded.")).toBeTruthy();
  expect(field.type).toBe("password");
  expect(field.autocomplete).toBe("off");
  expect(field.closest("label")?.querySelector("small")?.textContent).toBe("Shows the words on this screen only. The field is emptied as soon as you submit, and the password is never stored.");
  expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(2);

  const painted = holdPaint();
  await submit();
  await screen.findByText("Verifying password…");
  expect(field.value).toBe("");
  painted();
  // The card comes covered: no word of the phrase is on the page until its button is used.
  const cover = await screen.findByRole("button", { name: COVER, description: REMINDER }, { timeout: 10_000 });
  expect(currentStep()).toBe("Recovery phrase");
  expect(card()?.contains(cover)).toBe(true);
  expect(document.querySelector(".phrase-card .phrase-card-head")?.textContent).toBe("24 WORDS");
  expect(shownWords()).toEqual([]);
  expect(wordsOnPage(card()!, phrase.split(" "))).toEqual([]);
  expect(screen.queryByRole("list", { name: "Recovery phrase" })).toBeNull();
  fireEvent.click(cover);
  expect(shownWords()).toEqual(phrase.split(" "));
  // Control for the check above: it finds every word once they show.
  expect(wordsOnPage(card()!, phrase.split(" "))).toEqual(phrase.split(" "));
  expect(document.activeElement).toBe(screen.getByRole("list", { name: "Recovery phrase" }));
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
  const intro = document.querySelector(".flow-panel.is-current .flow-intro")!;
  expect(visibleText(intro)).toBe("This is your wallet's recovery phrase. Write it down in the correct order and keep it in a secure place. Keep no digital copy: no screenshots, photos, files or copy and paste. Anyone who has your recovery phrase can access your wallet. Never share it with anyone. IceRoot cannot recover it.");
  expect(document.querySelector(".phrase-card .phrase-card-head")?.textContent).toBe("24 WORDS");
  expect(screen.getByRole("list", { name: "Recovery phrase" })).toBeTruthy();
  expect(screen.getByText("The words hide when you go back, when the profile locks, when you switch to another window or when printing starts. Showing them again asks for your profile password.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
});

test("a wrong password shows no word, empties the field and stays on the password; the right one shows the words", async () => {
  render(view());
  await submit("not the password");
  await screen.findByText("That password did not unlock this profile.");
  expect(shownWords()).toEqual([]);
  expect((await passwordField()).value).toBe("");
  expect(currentStep()).toBe("Password");
  await reveal();
  expect(shownWords()).toEqual(phrase.split(" "));
});

test("a lock during an unused keystore reveal discards the reply without opening a profile", async () => {
  const revealOrphan = vi.fn(async (_password: string) => {
    lockAll();
    return PHRASE.split(" ");
  });
  render(<ShowPhraseFlow profileId="old" wallet={{ id: "w1", name: "an unused keystore" }} revealOrphan={revealOrphan} onExit={() => {}} />);
  fireEvent.change(screen.getByLabelText(/^Keystore password/), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Show recovery phrase" }));
  expect((await screen.findByRole("alert")).textContent).toContain("The wallet locked");
  expect(revealOrphan).toHaveBeenCalledExactlyOnceWith(PASSWORD);
  expect(opened.started).toBe(0);
  expect(card()).toBeNull();
  expect(shownWords()).toEqual([]);
});

/** The step that folds away after a step change (Flow.tsx), kept for a moment and hidden from screen readers. */
const foldingStep = () => document.querySelector(".flow-panel-content.is-leaving");

test("Back takes every word off the page at once, the step that folds away included", async () => {
  render(view());
  await reveal();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(shownWords()).toEqual([]);
  // Nothing hid the words but Back: the folding step does not say a blur, a print or a lock did.
  expect(foldingStep()).not.toBeNull();
  expect(foldingStep()?.textContent).not.toContain(HIDDEN);
  expect(currentStep()).toBe("Password");
  expect((await passwordField()).value).toBe("");
});

test("Back while the words are covered leaves no card in the step that folds away", async () => {
  render(view());
  await covered();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(foldingStep()).not.toBeNull();
  expect(document.querySelector(".phrase-card")).toBeNull();
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
  expect(shownWords()).toEqual([]);
  expect(currentStep()).toBe("Password");
});

/** The page's markup, with React's `useId` values numbered in the order they appear. */
function markup(): string {
  const ids = new Map<string, string>();
  return document.body.innerHTML.replace(/_[rR]_[0-9a-zA-Z]+_/g, id => {
    if (!ids.has(id)) ids.set(id, `id-${ids.size}`);
    return ids.get(id)!;
  });
}

test("covered, the page is the same whatever the phrase: nothing of the words is on it", async () => {
  const pages: { covered: string; shown: string }[] = [];
  for (const [shown, kind] of [[wallet, "main"], [otherWallet, "other"]] as const) {
    fx.activeWallet = kind;
    render(view(undefined, shown));
    const cover = await covered();
    // The password step that folds away is gone, so both pages are taken at rest.
    await waitFor(() => expect(foldingStep()).toBeNull());
    const coveredPage = markup();
    fireEvent.click(cover);
    expect(shownWords()).toHaveLength(24);
    pages.push({ covered: coveredPage, shown: markup() });
    cleanup();
  }
  expect(pages[1].covered).toBe(pages[0].covered);
  // Control: with the words shown, the two pages differ.
  expect(pages[1].shown).not.toBe(pages[0].shown);
});

test("the folded step and the progress button go back the same way", async () => {
  render(view());
  for (const at of [0, 1]) {
    await reveal();
    const returns = screen.getAllByRole("button", { name: "Return to step 1: Password" });
    expect(returns).toHaveLength(2);
    fireEvent.click(returns[at]);
    expect(shownWords()).toEqual([]);
    expect(foldingStep()).not.toBeNull();
    expect(foldingStep()?.textContent).not.toContain(HIDDEN);
    expect(currentStep()).toBe("Password");
  }
});

test("a lock takes the words off the page before it returns, and the step shows why", async () => {
  render(view());
  await reveal();
  // Heard right after the flow's own listener, inside the same lock.
  const seen: number[] = [];
  const stop = subscribeLocks(() => seen.push(shownWords().length));
  try { act(() => lockAll()); } finally { stop(); }
  expect(seen).toEqual([0]);
  expect(shownWords()).toEqual([]);
  expect(screen.getByRole("status").textContent).toBe(HIDDEN);
  expect(currentStep()).toBe("Recovery phrase");
  // Its button goes back to the password, which shows the words again.
  fireEvent.click(screen.getByRole("button", { name: "Enter the password again" }));
  expect(currentStep()).toBe("Password");
  await reveal();
});

test.each([
  ["a window blur", () => window, "blur"],
  ["a print", () => window, "beforeprint"],
  ["a hidden window", () => document, "visibilitychange"],
] as const)("%s takes the words off the page before its listener returns", async (_name, target, type) => {
  render(view());
  await reveal();
  const seen: number[] = [];
  const probe = () => seen.push(shownWords().length);
  target().addEventListener(type, probe);
  if (type === "visibilitychange") Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  try {
    act(() => { target().dispatchEvent(new Event(type)); });
  } finally {
    target().removeEventListener(type, probe);
    Reflect.deleteProperty(document, "visibilityState");
  }
  expect(seen).toEqual([0]);
  expect(screen.getByRole("status").textContent).toBe(HIDDEN);
});

// While the card is covered no word is on the page, so these look for the card itself.
test("a lock while the words are still covered takes the card off the page before it returns", async () => {
  render(view());
  await covered();
  const seen: boolean[] = [];
  const stop = subscribeLocks(() => seen.push(document.querySelector(".phrase-card") !== null));
  try { act(() => lockAll()); } finally { stop(); }
  expect(seen).toEqual([false]);
  expect(screen.getByRole("status").textContent).toBe(HIDDEN);
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
});

test.each([
  ["a window blur", () => window, "blur"],
  ["a print", () => window, "beforeprint"],
  ["a hidden window", () => document, "visibilitychange"],
] as const)("%s while the words are still covered takes the card off the page before its listener returns", async (_name, target, type) => {
  render(view());
  await covered();
  const seen: boolean[] = [];
  const probe = () => seen.push(document.querySelector(".phrase-card") !== null);
  target().addEventListener(type, probe);
  if (type === "visibilitychange") Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  try {
    act(() => { target().dispatchEvent(new Event(type)); });
  } finally {
    target().removeEventListener(type, probe);
    Reflect.deleteProperty(document, "visibilityState");
  }
  expect(seen).toEqual([false]);
  expect(screen.getByRole("status").textContent).toBe(HIDDEN);
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
});

test("after a hide, the password shows the card covered again", async () => {
  render(view());
  await reveal();
  act(() => { window.dispatchEvent(new Event("blur")); });
  expect(shownWords()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Enter the password again" }));
  await covered();
  expect(shownWords()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: COVER }));
  expect(shownWords()).toEqual(phrase.split(" "));
});

test("a field's blur, a window focus and a visible window hide nothing", async () => {
  render(view());
  await reveal();
  // A blur inside the page does not bubble to the window.
  fireEvent.blur(screen.getByRole("button", { name: "Done" }));
  act(() => { window.dispatchEvent(new Event("focus")); });
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(shownWords()).toHaveLength(24);
});

test("a blur that waited behind the key derivation still hides the words", async () => {
  render(view());
  opened.during = () => queueMicrotask(() => window.dispatchEvent(new Event("blur")));
  await submit();
  await screen.findByText(HIDDEN, {}, { timeout: 10_000 });
  expect(shownWords()).toEqual([]);
  expect(opened.calls).toHaveLength(1);
});

test("a blur while the paint waits shows the hidden state once the keystore opens", async () => {
  render(view());
  const painted = holdPaint();
  await submit();
  await screen.findByText("Verifying password…");
  act(() => { window.dispatchEvent(new Event("blur")); });
  painted();
  await screen.findByText(HIDDEN, {}, { timeout: 10_000 });
  expect(shownWords()).toEqual([]);
});

test("a window without focus when the keystore opens shows the hidden state", async () => {
  render(view());
  vi.mocked(document.hasFocus).mockReturnValue(false);
  await submit();
  await screen.findByText(HIDDEN, {}, { timeout: 10_000 });
  expect(shownWords()).toEqual([]);
});

test("while it is open the inactivity lock closes it, and nothing stays subscribed once it is gone", async () => {
  const before = { made: locks.made, stopped: locks.stopped };
  const { unmount } = render(view());
  expect(askedOnLock("close")).toBe(true);
  expect(locks.made - before.made).toBe(1);
  await reveal();
  unmount();
  expect(askedOnLock("close")).toBe(false);
  expect(locks.stopped - before.stopped).toBe(1);
  expect(shownWords()).toEqual([]);
});

test("Done, Close and Cancel leave the flow, and leaving takes the words with it", async () => {
  const onExit = vi.fn();
  render(view(onExit));
  for (const cancel of screen.getAllByRole("button", { name: "Cancel" })) fireEvent.click(cancel);
  expect(onExit).toHaveBeenCalledTimes(2);
  await reveal();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onExit).toHaveBeenCalledTimes(4);
  cleanup();

  function Host() {
    const [open, setOpen] = useState(true);
    return open ? <ShowPhraseFlow profileId="profile" wallet={wallet} onExit={() => setOpen(false)} /> : <p>Closed</p>;
  }
  render(<Host />);
  await reveal();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.getByText("Closed")).toBeTruthy();
  expect(shownWords()).toEqual([]);
});

test("a lock while the paint waits shows nothing and opens no keystore", async () => {
  render(view());
  const painted = holdPaint();
  await submit();
  await screen.findByText("Verifying password…");
  act(() => lockAll());
  painted();
  await screen.findByText(LOCKED_BEFORE);
  expect(shownWords()).toEqual([]);
  expect(opened.calls).toHaveLength(0);
  expect(currentStep()).toBe("Password");
});

test("a flow closed while the paint waits opens no keystore", async () => {
  render(view());
  const painted = holdPaint();
  await submit();
  await screen.findByText("Verifying password…");
  cleanup();
  painted();
  await settle();
  expect(opened.calls).toHaveLength(0);
});

test("a second submit while the first waits starts no second key derivation", async () => {
  render(view());
  const painted = holdPaint();
  await submit();
  await screen.findByText("Verifying password…");
  // The password again and a second submit, before the first one's paint.
  fireEvent.change(await passwordField(), { target: { value: PASSWORD } });
  fireEvent.submit(document.querySelector("form")!);
  painted();
  fireEvent.click(await screen.findByRole("button", { name: COVER }, { timeout: 10_000 }));
  await waitFor(() => expect(shownWords()).toHaveLength(24), { timeout: 10_000 });
  await settle();
  expect(opened.started).toBe(1);
});

test("offers no copy of the words and writes nothing to the clipboard; copying is cancelled while they show", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    render(view());
    const cover = await covered();
    // Covered, no word is on the page, and copy does its default.
    expect(fireEvent.copy(document)).toBe(true);
    fireEvent.click(cover);
    expect(shownWords()).toHaveLength(24);
    expect(screen.queryByRole("button", { name: /copy/i })).toBeNull();
    expect(screen.queryByText(/clipboard/i)).toBeNull();
    expect(fireEvent.copy(document)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(fireEvent.copy(document)).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  } finally { Reflect.deleteProperty(navigator, "clipboard"); }
});

test("nothing is stored, logged or set as a cookie through a reveal", async () => {
  const setItem = vi.spyOn(Storage.prototype, "setItem");
  const logs = (["log", "info", "warn", "error", "debug"] as const).map(level => vi.spyOn(console, level));
  const cookie = vi.spyOn(document, "cookie", "set");
  // Control: the spies see what is done before the reveal.
  window.localStorage.setItem("probe", "1");
  console.info("probe");
  expect(setItem).toHaveBeenCalledOnce();
  expect(logs[1]).toHaveBeenCalledOnce();
  window.localStorage.clear();
  setItem.mockClear(); for (const log of logs) log.mockClear();

  render(view());
  await reveal();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await reveal();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(setItem).not.toHaveBeenCalled();
  for (const log of logs) expect(log).not.toHaveBeenCalled();
  expect(cookie).not.toHaveBeenCalled();
  expect(stores.save).not.toHaveBeenCalled();
});

test("a missing keystore, wrong wallet, or legacy wallet password shows the right prompt and no word", async () => {
  fx.activeWallet = "missing";
  render(view());
  await submit();
  expect((await screen.findByRole("alert")).textContent).toBe("The saved keystore file for this wallet could not be found.");
  expect(shownWords()).toEqual([]);
  cleanup();

  // Another wallet's keystore under the same password is refused by the saved address.
  fx.activeWallet = "other";
  render(view());
  await submit();
  expect((await screen.findByRole("alert", {}, { timeout: 10_000 })).textContent).toBe("This keystore belongs to another wallet.");
  expect(shownWords()).toEqual([]);
  cleanup();

  // A pre-migration legacy wallet prompts for its previous wallet password alongside the profile password.
  fx.activeWallet = "legacy";
  render(view());
  await submit();
  expect((await screen.findByRole("alert")).textContent).toContain("previous wallet password");
  const legacyField = await screen.findByLabelText<HTMLInputElement>(/^Previous password of Savings/);
  fireEvent.change(await passwordField(), { target: { value: PASSWORD } });
  fireEvent.change(legacyField, { target: { value: LEGACY_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Show recovery phrase" }));
  fireEvent.click(await screen.findByRole("button", { name: COVER }));
  await waitFor(() => expect(shownWords()).toHaveLength(24));
  expect(shownWords().join(" ")).toBe(PHRASE);
});

test("shows the wallet's name and never its address", async () => {
  render(view());
  await passwordField();
  expect(document.body.textContent).not.toContain(wallet.address);
  await reveal();
  expect(document.body.textContent).not.toContain(wallet.address);
});

test("the intro's recovery phrase link names what it opens and opens the keystore wallet's dialog", async () => {
  render(view());
  await reveal();
  const intro = document.querySelector(".flow-panel.is-current .flow-intro") as HTMLElement;
  const link = within(intro).getByRole("button", { name: "recovery phrase, what is a recovery phrase?" });
  fireEvent.click(link);
  const dialog = screen.getByRole("dialog", { name: "What is a recovery phrase?" });
  expect(within(dialog).getByText("Your profile password protects the encrypted copy on this device. It does not replace your recovery words.")).toBeTruthy();
  expect(within(dialog).getByText(/You can also import a phrase of 18, 21 or 24 words\./)).toBeTruthy();
});

test("a hide that takes the focused link or its open dialog with the words leaves focus on the step's button", async () => {
  render(view());
  await reveal();
  const link = () => within(document.querySelector(".flow-panel.is-current .flow-intro") as HTMLElement).getByRole("button", { name: "recovery phrase, what is a recovery phrase?" });
  fireEvent.click(link());
  const dialog = screen.getByRole("dialog", { name: "What is a recovery phrase?" });
  expect(dialog.contains(document.activeElement)).toBe(true);
  // What was inert around each element as it took focus: a browser focuses nothing inside an inert
  // subtree, which jsdom does not model, so the dialog's `inert` must be gone by then.
  const inertAround: (Element | null)[] = [];
  const record = (event: Event) => inertAround.push((event.target as Element).closest("[inert]"));
  document.addEventListener("focus", record, true);
  try {
    act(() => { window.dispatchEvent(new Event("blur")); });
  } finally { document.removeEventListener("focus", record, true); }
  expect(inertAround).toEqual([null]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Enter the password again" }));

  // A lock while the link itself has focus.
  fireEvent.click(screen.getByRole("button", { name: "Enter the password again" }));
  await reveal();
  link().focus();
  expect(document.activeElement).toBe(link());
  act(() => lockAll());
  expect(shownWords()).toEqual([]);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Enter the password again" }));

  // Control: focus that stays on the page stays where it was.
  fireEvent.click(screen.getByRole("button", { name: "Enter the password again" }));
  await reveal();
  const done = screen.getByRole("button", { name: "Done" });
  done.focus();
  act(() => { window.dispatchEvent(new Event("blur")); });
  expect(shownWords()).toEqual([]);
  expect(document.activeElement).toBe(done);
});

test("a hide that takes the focused button of the covered card leaves focus on the step's button", async () => {
  render(view());
  const cover = await covered();
  cover.focus();
  expect(document.activeElement).toBe(cover);
  act(() => { window.dispatchEvent(new Event("blur")); });
  expect(cover.isConnected).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Enter the password again" }));

  // A lock while it has focus.
  fireEvent.click(screen.getByRole("button", { name: "Enter the password again" }));
  const again = await covered();
  again.focus();
  act(() => lockAll());
  expect(again.isConnected).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Enter the password again" }));
});
