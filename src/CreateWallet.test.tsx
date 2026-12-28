// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CreateWalletFlow } from "./CreateWallet";
import { nextPhrase } from "./test/phrases";
import { lockAll } from "./keys";
import type { WalletReference } from "./storage";
import { wordsOnPage } from "./test/phraseOnPage";

// The native side, as a recording fake: a new phrase is held under a number and its words are given once; sealing
// takes the profile id, wallet id, and handle (or typed phrase) under the unlocked profile vault and returns the
// public fields. The words are real BIP-39 phrases (test/phrases.ts).
const made = vi.hoisted(() => ({
  phrases: [] as string[],
  held: new Map<number, string>(),
  next: 1,
  sealed: [] as { profileId: string; walletId: string; words: string; how: "new" | "typed" }[],
  discarded: [] as number[],
  sealFailure: null as Error | null
}));
const addressOf = (words: string) => `tice1q${[...words].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 1_000_003, 7).toString(36)}`;
vi.mock("./pqKeys", async original => {
  const real = await original<typeof import("./pqKeys")>();
  return {
    ...real,
    newPhrase: async () => {
      if (prepare.failure) throw prepare.failure;
      const words = nextPhrase();
      made.phrases.push(words);
      const phrase = made.next++;
      made.held.set(phrase, words);
      return { phrase, words };
    },
    discardPhrase: async (phrase: number) => { made.discarded.push(phrase); made.held.delete(phrase); },
    phraseProblem: async (text: string) => (text.trim().split(/\s+/).length === 24 ? null : "Use your 18, 21 or 24 word recovery phrase. Shorter phrases are not accepted.")
  };
});
vi.mock("./profileVault", async original => {
  const real = await original<typeof import("./profileVault")>();
  const seal = async (profileId: string, walletId: string, words: string, how: "new" | "typed") => {
    if (made.sealFailure) throw made.sealFailure;
    made.sealed.push({ profileId, walletId, words, how });
    return { address: addressOf(words), publicKey: "ab".repeat(8) };
  };
  return {
    ...real,
    sealNewWithVault: async (profileId: string, walletId: string, phrase: number) => {
      const words = made.held.get(phrase);
      if (words === undefined) throw new Error("the plugin holds no such phrase");
      const sealed = await seal(profileId, walletId, words, "new");
      made.held.delete(phrase);
      return sealed;
    },
    sealTypedWithVault: async (profileId: string, walletId: string, phrase: string) => seal(profileId, walletId, phrase.trim(), "typed"),
  };
});
/** The words of the phrase the last mount made (its first call; the second made the decoys). */
const madeWords = () => made.phrases[made.phrases.length - 2].split(" ");

// A phrase the plugin cannot make, as a test sets it.
const prepare = vi.hoisted(() => ({ failure: null as Error | null }));

beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
// The paint before sealing; a test can hold it to lock the wallets meanwhile.
const paint = vi.hoisted(() => ({ hold: null as Promise<void> | null }));
vi.mock("./afterPaint", () => ({ afterPaint: () => paint.hold ?? Promise.resolve() }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); prepare.failure = null; paint.hold = null; made.phrases = []; made.held = new Map(); made.sealed = []; made.discarded = []; made.sealFailure = null; });

type Finish = (wallet: WalletReference) => Promise<void>;
const COVER = "Reveal recovery phrase";
const REMINDER = "Make sure no one can see your screen.";

/**
 * The words the backup step shows, once the SDK has made them: the covered card's button is used
 * first when the card is covered.
 */
async function backupWords(): Promise<string[]> {
  const found = await vi.waitFor(() => {
    const shown = screen.queryByRole("button", { name: COVER }) ?? screen.queryByRole("list", { name: "Recovery phrase" });
    expect(shown).not.toBeNull();
    return shown!;
  });
  if (found.tagName === "BUTTON") fireEvent.click(found);
  const grid = screen.getByRole("list", { name: "Recovery phrase" });
  return within(grid).getAllByRole("listitem").map(item => item.querySelector(".phrase-word")?.textContent ?? "");
}

/** The page's markup, with React's `useId` values numbered in the order they appear. */
function markup(): string {
  const ids = new Map<string, string>();
  return document.body.innerHTML.replace(/_[rR]_[0-9a-zA-Z]+_/g, id => {
    if (!ids.has(id)) ids.set(id, `id-${ids.size}`);
    return ids.get(id)!;
  });
}

/** Moves from the backup step to the verify step. */
function confirmBackup() {
  fireEvent.click(screen.getByRole("button", { name: /written it down/ }));
}

const written = () => screen.getByRole<HTMLButtonElement>("button", { name: /written it down/ });

/**
 * Tries every way from a covered backup step to Verify: "I’ve written it down" is disabled, so it
 * takes no focus (Tab and its keys never reach it) and no click; the step has no form for Enter to
 * submit; and the steps ahead cannot be opened. Backup stays, covered.
 */
function cannotLeaveBackup() {
  expect(screen.getByRole("button", { name: COVER })).toBeTruthy();
  const button = written();
  expect(button.disabled).toBe(true);
  button.focus();
  expect(document.activeElement).not.toBe(button);
  fireEvent.click(button);
  expect(document.querySelector(".flow-panel.is-current form")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Return to step [23]/ })).toBeNull();
  for (const name of ["step 2: Verify", "step 3: Name & save"]) {
    const ahead = screen.getByRole<HTMLButtonElement>("button", { name });
    expect(ahead.disabled).toBe(true);
    fireEvent.click(ahead);
  }
  expect(screen.queryByRole("group", { name: "Word bank" })).toBeNull();
  expect(screen.getByRole("heading", { level: 2, name: "Save your recovery phrase" })).toBeTruthy();
  expect(screen.getByRole("button", { name: COVER })).toBeTruthy();
}

/** The positions (1-based) the verify step leaves empty, in order. */
function openSlots(): number[] {
  return [...document.querySelectorAll(".verify-open .phrase-index")].map(slot => Number(slot.textContent));
}

/** Places the right words and checks them. */
function verifyWords(words: string[]) {
  const bank = screen.getByRole("group", { name: "Word bank" });
  for (const slot of openSlots()) fireEvent.click(within(bank).getByRole("button", { name: words[slot - 1] }));
  fireEvent.click(screen.getByRole("button", { name: /Verify phrase/ }));
}

const createButton = () => screen.getByRole<HTMLButtonElement>("button", { name: /^(Create wallet|Securing…|Save wallet|Saving…)/ });

/** The recovery phrase link's accessible name: the words it shows, then the hint only screen readers get. */
const LINK_NAME = "recovery phrase, what is a recovery phrase?";

/** The text an element shows, without the hints only screen readers get. */
function visibleText(element: Element): string {
  const shown = element.cloneNode(true) as Element;
  shown.querySelectorAll(".recovery-phrase-link-hint").forEach(hint => hint.remove());
  return shown.textContent ?? "";
}

test.each([
  ["create", [], "Main wallet"],
  ["create", ["Savings"], "Wallet 2"],
  ["import", ["Main wallet", "wallet 2", "Wallet 4"], "Wallet 3"],
  ["import", ["Wallet 2", "Wallet 3", " Wallet 4 "], "Wallet 5"],
] as const)("a suggested wallet name is unused in this profile (%s, %j)", async (mode, existingNames, expected) => {
  const onFinish = vi.fn<Finish>();
  const view = (names: readonly string[]) => <CreateWalletFlow theme="dark" mode={mode} profileId="sample"
    existingNames={names} onFinish={onFinish} onExit={() => {}} />;
  const { rerender } = render(view(existingNames));
  if (mode === "create") {
    const words = await backupWords();
    confirmBackup();
    verifyWords(words);
  } else {
    const first = await screen.findByLabelText("Word 1 of 24");
    fireEvent.paste(first, { clipboardData: { getData: () => Array(24).fill("test").join(" ") } });
    const next = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });
    await vi.waitFor(() => expect(next.disabled).toBe(false));
    fireEvent.click(next);
  }
  const input = await screen.findByLabelText<HTMLInputElement>("Wallet name");
  expect(input.value).toBe(expected);
  fireEvent.change(input, { target: { value: "Personal" } });
  rerender(view(["Wallet 2"]));
  expect(input.value).toBe("Personal");
  expect(onFinish).not.toHaveBeenCalled();
});

test("shows the phrase, checks it, then seals it under the unlocked profile vault with no extra password step", async () => {
  const onFinish = vi.fn<Finish>(async () => {});
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={onFinish} onExit={() => {}} />);
  const words = await backupWords();
  expect(words).toHaveLength(24);
  // The words shown are the new phrase's, which Verify checks and the profile vault seals below.
  expect(words).toEqual(madeWords());
  // Backup comes first: no name or password is asked before the words.
  expect(screen.queryByLabelText(/^Password/, { selector: "input" })).toBeNull();
  expect(screen.queryByLabelText("Wallet name")).toBeNull();
  // The words on screen are enough to go on, with nothing to tick: the Verify step proves the backup.
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /written it down/ }).disabled).toBe(false);
  confirmBackup();

  expect(screen.queryByLabelText(/^Password/, { selector: "input" })).toBeNull();
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });
  expect(document.querySelector("input[type='password']")).toBeNull();
  expect(onFinish).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText("Wallet name"), { target: { value: "" } });
  expect(createButton().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Wallet name"), { target: { value: "Savings" } });
  expect(createButton().disabled).toBe(false);
  fireEvent.click(createButton());
  await vi.waitFor(() => expect(onFinish).toHaveBeenCalledOnce(), { timeout: 10_000 });

  const [wallet] = onFinish.mock.calls[0];
  expect(made.sealed).toEqual([{ profileId: "profile-1", walletId: wallet.id, words: words.join(" "), how: "new" }]);
  expect(wallet).toMatchObject({ kind: "phrase", name: "Savings", index: 0, address: addressOf(words.join(" ")), publicKey: "ab".repeat(8) });
  expect(Object.keys(wallet).sort()).toEqual(["address", "createdAt", "id", "index", "kind", "name", "publicKey"]);
  expect(JSON.stringify(wallet)).not.toContain(words.slice(0, 2).join(" "));

  // Once sealed, the words are gone from the page.
  await vi.waitFor(() => expect(document.querySelector(".phrase-word")).toBeNull(), { timeout: 1_000 });
  expect(screen.queryByRole("group", { name: "Word bank" })).toBeNull();
});

test("the backup step starts covered: no word of the new phrase is on the page until its button is used", async () => {
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  // While the phrase is prepared, its status stands in the card, with no button.
  expect(screen.getByText("Preparing a new recovery phrase…").closest("[role=status]")).not.toBeNull();
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();

  const cover = await screen.findByRole("button", { name: COVER, description: REMINDER });
  const words = madeWords();
  const card = cover.closest(".phrase-card")!;
  expect(card.querySelector(".phrase-card-head")?.textContent).toBe("24 WORDS");
  expect(document.querySelectorAll(".phrase-word")).toHaveLength(0);
  expect(wordsOnPage(card, words)).toEqual([]);
  expect(screen.queryByRole("list", { name: "Recovery phrase" })).toBeNull();
  // The words cannot be confirmed as written down before they were shown.
  expect(written().disabled).toBe(true);

  fireEvent.click(cover);
  const list = screen.getByRole("list", { name: "Recovery phrase" });
  expect([...list.querySelectorAll(".phrase-word")].map(word => word.textContent)).toEqual(words);
  // Control for the check above: it finds every word once they show.
  expect(wordsOnPage(card, words)).toEqual(words);
  expect(document.activeElement).toBe(list);
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
  expect(written().disabled).toBe(false);
});

test("I’ve written it down waits for the words to be shown, each time Backup opens, and nothing else reaches Verify", async () => {
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  await screen.findByRole("button", { name: COVER });
  cannotLeaveBackup();
  const words = await backupWords();
  // Shown once, the button takes focus and leads to Verify.
  expect(written().disabled).toBe(false);
  written().focus();
  expect(document.activeElement).toBe(written());
  confirmBackup();
  await screen.findByRole("group", { name: "Word bank" });

  // Back from Verify: the card comes covered again, and so does the wait.
  fireEvent.click(screen.getAllByRole("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!);
  await screen.findByRole("button", { name: COVER });
  cannotLeaveBackup();
  expect(await backupWords()).toEqual(words);
  expect(written().disabled).toBe(false);
  confirmBackup();
  // A move from Backup to Verify after the first draws a new challenge, natively: it shows once that is made.
  await screen.findByRole("group", { name: "Word bank" });
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });

  // Back to Backup from the Name & save step's steps: covered again, and the same wait.
  fireEvent.click(screen.getAllByRole("button", { name: "Return to step 1: Backup" })[0]);
  await screen.findByRole("button", { name: COVER });
  cannotLeaveBackup();
  expect(await backupWords()).toEqual(words);
  expect(written().disabled).toBe(false);
});

test("covered, the backup step's page is the same whatever the phrase: nothing of the words is on it", async () => {
  const pages: { covered: string; shown: string }[] = [];
  for (const _mount of [1, 2]) {
    render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
    const cover = await screen.findByRole("button", { name: COVER });
    const covered = markup();
    fireEvent.click(cover);
    pages.push({ covered, shown: markup() });
    cleanup();
  }
  // Two mounts, two phrases (each mount also made its decoys).
  expect(made.phrases).toHaveLength(4);
  expect(made.phrases[2]).not.toBe(made.phrases[0]);
  expect(pages[1].covered).toBe(pages[0].covered);
  // Control: with the words shown, the two pages differ.
  expect(pages[1].shown).not.toBe(pages[0].shown);
});

test("after I’ve written it down, the backup step that folds away holds no word", async () => {
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  const words = await backupWords();
  confirmBackup();
  const leaving = document.querySelector(".flow-panel-content.is-leaving")!;
  expect(leaving).not.toBeNull();
  expect(leaving.querySelectorAll(".phrase-word")).toHaveLength(0);
  expect(wordsOnPage(leaving, words)).toEqual([]);
  // It folds away as a new card, covered.
  expect(leaving.querySelector(".phrase-cover-button")).not.toBeNull();
});

test("the backup step asks to save the recovery phrase, and its first mention opens what the phrase is", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    render(<CreateWalletFlow theme="light" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
    const words = await backupWords();
    expect(screen.getByRole("heading", { level: 2, name: "Save your recovery phrase" })).toBeTruthy();
    const intro = document.querySelector(".profile-flow-lead")!;
    expect(visibleText(intro)).toBe("This is your wallet's recovery phrase. Write it down in the correct order and keep it in a secure place. Keep no digital copy: no screenshots, photos, files or copy and paste. Anyone who has your recovery phrase can access your wallet. Never share it with anyone. IceRoot cannot recover it.");
    // Only the first mention is the link, and the intro replaces the warning box.
    const link = within(intro as HTMLElement).getByRole("button");
    expect(intro.firstChild?.textContent).toBe("This is your wallet's ");
    expect(intro.childNodes[1]).toBe(link);
    expect(visibleText(link)).toBe("recovery phrase");
    // A screen reader also hears what it opens.
    expect(within(intro as HTMLElement).getByRole("button", { name: LINK_NAME })).toBe(link);
    expect(document.querySelector(".phrase-warning")).toBeNull();

    // A wallet with a password: the keystore variant.
    fireEvent.click(link);
    const dialog = screen.getByRole("dialog", { name: "What is a recovery phrase?" });
    expect(within(dialog).getByText("Your profile password protects the encrypted copy on this device. It does not replace your recovery words.")).toBeTruthy();
    expect(within(dialog).getByText(/You can also import a phrase of 18, 21 or 24 words\./)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Got it" }));
    expect(document.activeElement).toBe(link);

    // Opening it changes nothing in the flow: the same words, still shown, the same step.
    expect(screen.queryByRole("button", { name: COVER })).toBeNull();
    expect(await backupWords()).toEqual(words);
    confirmBackup();
    const bank = screen.getByRole("group", { name: "Word bank" });
    const [slot] = openSlots();
    fireEvent.click(within(bank).getByRole("button", { name: words[slot - 1] }));
    fireEvent.click(screen.getAllByRole("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!);
    // Back from Verify comes to the card covered again; its button shows the same words.
    expect(await screen.findByRole("button", { name: COVER })).toBeTruthy();
    expect(document.querySelector(".flow-panel.is-current .phrase-word")).toBeNull();
    fireEvent.click(within(await screen.findByText("This is your wallet's", { exact: false })).getByRole("button", { name: LINK_NAME }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(await backupWords()).toEqual(words);
    fireEvent.click(screen.getByRole("button", { name: /written it down/ }));
    await screen.findByRole("group", { name: "Word bank" });
    // Verify again after Backup: a new challenge, with nothing placed.
    expect(document.querySelector(".verify-placed input")).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  } finally { Reflect.deleteProperty(navigator, "clipboard"); }
});

test("refuses words in the wrong places, asks for no password, and saves nothing", async () => {
  const onFinish = vi.fn<Finish>(async () => {});
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={onFinish} onExit={() => {}} />);
  const words = await backupWords();
  confirmBackup();

  const bank = screen.getByRole("group", { name: "Word bank" });
  const right = new Set(openSlots().map(slot => words[slot - 1]));
  const decoys = within(bank).getAllByRole("button").map(button => button.textContent ?? "").filter(word => !right.has(word));
  // The bank is in alphabetical order, so its order gives nothing away.
  const offered = within(bank).getAllByRole("button").map(button => button.textContent ?? "");
  expect(offered).toEqual([...offered].sort());
  for (const word of decoys) fireEvent.click(within(bank).getByRole("button", { name: word }));
  fireEvent.click(screen.getByRole("button", { name: /Verify phrase/ }));
  await screen.findByText(/aren’t in the right place/);
  expect(screen.queryByLabelText(/^Password/, { selector: "input" })).toBeNull();
  expect(onFinish).not.toHaveBeenCalled();
});

test("verification compares every pasted word, allows a single correction and clears the fields on leaving", async () => {
  render(<CreateWalletFlow theme="light" profileId="test" onFinish={vi.fn()} onExit={vi.fn()} />);
  const words = await backupWords();
  confirmBackup();
  const covered = document.querySelector<HTMLInputElement>(".verify-filled input")!;
  const number = Number(covered.closest("li")!.querySelector(".phrase-index")!.textContent);
  const candidate = [...words];
  candidate[number - 1] = words[number % words.length];
  fireEvent.paste(covered, { clipboardData: { getData: () => candidate.join(" ").toUpperCase() } });
  const verify = screen.getByRole<HTMLButtonElement>("button", { name: /Verify phrase/ });
  expect(verify.disabled).toBe(true);
  expect(covered.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(new RegExp(`Check word ${number}\\.`))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide words" }));
  expect(screen.queryByRole("group", { name: "Word bank" })).toBeNull();
  fireEvent.change(covered, { target: { value: words[number - 1] } });
  expect(verify.disabled).toBe(false);
  fireEvent.click(verify);
  expect(covered.value).toBe("");
  expect(document.querySelector(".word-fields")).toBeNull();
  expect(made.sealed).toHaveLength(0);
});

test("Back from Verify shows the same words, and Back from Backup leaves without saving", async () => {
  const onFinish = vi.fn<Finish>(async () => {});
  const onExit = vi.fn();
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={onFinish} onExit={onExit} />);
  const words = await backupWords();
  confirmBackup();
  await screen.findByRole("group", { name: "Word bank" });

  fireEvent.click(screen.getAllByRole("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!);
  expect(await screen.findByRole("button", { name: COVER })).toBeTruthy();
  expect(await backupWords()).toEqual(words);
  fireEvent.click(screen.getAllByRole("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!);
  expect(onExit).toHaveBeenCalledOnce();
  expect(onFinish).not.toHaveBeenCalled();
});

test.each(["new", "import"] as const)("local names are checked on the %s wallet screen", async mode => {
  const onFinish = vi.fn<Finish>(async () => {});
  render(<CreateWalletFlow mode={mode === "import" ? "import" : undefined} theme="dark" profileId="profile"
    onFinish={onFinish} onExit={() => {}} />);
  if (mode === "new") {
    const words = await backupWords();
    confirmBackup();
    verifyWords(words);
  } else {
    const first = await screen.findByLabelText("Word 1 of 24");
    fireEvent.paste(first, { clipboardData: { getData: () => Array(24).fill("test").join(" ") } });
    const next = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });
    await vi.waitFor(() => expect(next.disabled).toBe(false));
    fireEvent.click(next);
  }
  const field = await screen.findByLabelText<HTMLInputElement>("Wallet name");
  fireEvent.change(field, { target: { value: "Savings\taccount" } });
  expect(field.value).toBe("Savings account");
  expect(onFinish).not.toHaveBeenCalled();
});

test("a duplicate import is distinct from a store that is already busy", async () => {
  const onFinish = vi.fn<Finish>().mockRejectedValueOnce(new Error("Storage is already busy.")).mockResolvedValue(undefined);
  render(<CreateWalletFlow mode="import" theme="dark" profileId="profile" onFinish={onFinish} onExit={() => {}} />);
  const first = await screen.findByLabelText("Word 1 of 24");
  fireEvent.paste(first, { clipboardData: { getData: () => Array(24).fill("test").join(" ") } });
  const next = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });
  await vi.waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  fireEvent.change(await screen.findByLabelText("Wallet name"), { target: { value: "Sample" } });
  fireEvent.click(screen.getByRole("button", { name: "Import wallet" }));
  await screen.findByText("Storage is already busy.");
  fireEvent.click(screen.getByRole("button", { name: "Save wallet" }));
  await vi.waitFor(() => expect(onFinish).toHaveBeenCalledTimes(2));
  expect(made.sealed).toHaveLength(1);
  expect(onFinish.mock.calls[0]![0].id).toBe(onFinish.mock.calls[1]![0].id);
});

test.each(["early", "late"] as const)("new wallet save respects when the held item was consumed (%s)", async stage => {
  const { toPqError } = await import("./pqKeys");
  const message = "The wallet could not be saved. Keep your written recovery phrase. Leave setup and use Import wallet to try again.";
  made.sealFailure = stage === "early" ? new Error("Try again.") : toPqError({ code: "NewWalletNotSaved", message });
  const onFinish = vi.fn<Finish>().mockResolvedValue(undefined);
  const exit = vi.fn();
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={onFinish} onExit={exit} />);
  const words = await backupWords();
  confirmBackup();
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });
  fireEvent.click(createButton());
  if (stage === "early") {
    await screen.findByText("Try again.");
    made.sealFailure = null;
    fireEvent.click(createButton());
    await vi.waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));
    return;
  }
  await screen.findByText(message);
  expect(screen.queryByRole("button", { name: "Create wallet" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Return to step/ })).toBeNull();
  expect(screen.queryByLabelText("Wallet name")).toBeNull();
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  expect(onFinish).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(exit).toHaveBeenCalledTimes(1);
});

test("after a failed save the sealed wallet is kept, and saving again reuses the sealed wallet without re-sealing", async () => {
  const onFinish = vi.fn<Finish>().mockRejectedValueOnce(new Error("The disk is full.")).mockResolvedValue(undefined);
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={onFinish} onExit={() => {}} />);
  const words = await backupWords();
  confirmBackup();
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });
  fireEvent.click(createButton());

  await screen.findByText("The disk is full.", {}, { timeout: 10_000 });
  expect(createButton().textContent).toMatch(/^Save wallet/);
  expect(createButton().disabled).toBe(false);
  // The phrase is gone: the steps that showed it cannot be reopened.
  expect(screen.queryByRole("button", { name: /Return to step/ })).toBeNull();
  expect(screen.getAllByRole<HTMLButtonElement>("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!.disabled).toBe(true);

  fireEvent.click(createButton());
  await vi.waitFor(() => expect(onFinish).toHaveBeenCalledTimes(2));
  expect(made.sealed).toHaveLength(1);
  const [[first], [second]] = onFinish.mock.calls;
  expect(second.address).toBe(first.address);
  expect(second.id).toBe(first.id);
});

test("a lock while sealing waits for the paint seals nothing and saves nothing", async () => {
  const onFinish = vi.fn<Finish>(async () => {});
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={onFinish} onExit={() => {}} />);
  const words = await backupWords();
  confirmBackup();
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });
  let painted!: () => void;
  paint.hold = new Promise(resolve => { painted = resolve; });
  fireEvent.click(createButton());
  await vi.waitFor(() => expect(createButton().textContent).toMatch(/^Securing/));

  lockAll();
  painted();
  await screen.findByText("The profile locked before this wallet was secured. Nothing was saved.");
  expect(onFinish).not.toHaveBeenCalled();
});

test("a phrase that cannot be prepared shows why, and the backup cannot be confirmed", async () => {
  prepare.failure = new Error("The SDK could not load.");
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  expect((await screen.findByRole("alert")).textContent).toBe("The SDK could not load.");
  expect(screen.queryByRole("list", { name: "Recovery phrase" })).toBeNull();
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
  expect(screen.queryByText("Preparing a new recovery phrase…")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /written it down/ }).disabled).toBe(true);
});

test("the backup step offers no copy of the phrase and no clipboard control, and writes nothing there", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
    await backupWords();
    // A copy would leave the new phrase in the system clipboard, readable by any other program.
    expect(screen.queryByRole("button", { name: /copy/i })).toBeNull();
    expect(screen.queryByText(/clears (automatically|in about)|auto-clears/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /clipboard/i })).toBeNull();
    expect(screen.queryByText(/clipboard/i)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  } finally { Reflect.deleteProperty(navigator, "clipboard"); }
});

/** Whether each way of carrying shown words off the screen does its default on `target`: false when it is cancelled. */
function carried(target: Element) {
  return {
    copy: fireEvent.copy(target), cut: fireEvent.cut(target), menu: fireEvent.contextMenu(target), drag: fireEvent.dragStart(target),
    save: fireEvent.keyDown(target, { key: "s", code: "KeyS", ctrlKey: true }),
    print: fireEvent.keyDown(target, { key: "p", code: "KeyP", ctrlKey: true }),
    saveOnMac: fireEvent.keyDown(target, { key: "s", code: "KeyS", metaKey: true }),
  };
}
const CANCELLED = { copy: false, cut: false, menu: false, drag: false, save: false, print: false, saveOnMac: false };
const DONE = { copy: true, cut: true, menu: true, drag: true, save: true, print: true, saveOnMac: true };

test("while the words show, copy, cut, the menu, a drag and the save and print keys are cancelled, and only then", async () => {
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  // Covered, no word is on the page and nothing is cancelled.
  expect(carried(await screen.findByRole("button", { name: COVER }))).toEqual(DONE);
  const words = await backupWords();
  expect(carried(document.querySelector(".phrase-word")!)).toEqual(CANCELLED);
  // Other shortcuts and plain typing do their default.
  expect(fireEvent.keyDown(document.body, { key: "a", code: "KeyA", ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(document.body, { key: "s", code: "KeyS" })).toBe(true);

  // The Verify step's own guard: its covered fields and its word bank, once the Backup pane is gone
  // (looked up in the whole document, since the pane that folds away is hidden from roles).
  confirmBackup();
  const bank = await screen.findByRole("group", { name: "Word bank" });
  await vi.waitFor(() => expect(document.querySelector("[aria-label='Recovery phrase']")).toBeNull(), { timeout: 1_000 });
  expect(carried(bank)).toEqual(CANCELLED);
  expect(carried(document.querySelector(".verify-filled input")!)).toEqual(CANCELLED);

  // On the Name & save step, once the Verify pane is gone, nothing is cancelled any more.
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });
  await vi.waitFor(() => expect(document.querySelector(".phrase-word")).toBeNull(), { timeout: 1_000 });
  expect(screen.queryByRole("group", { name: "Word bank" })).toBeNull();
  expect(carried(screen.getByLabelText("Wallet name"))).toEqual(DONE);
});

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

/**
 * Adds the stylesheet `file`, next to this test, to the document, read from disk: in tests Vite
 * loads only the stylesheets vite.config.ts names, and the phrase's are not among them.
 */
function loadSheet(file: string): CSSStyleSheet {
  const style = document.createElement("style");
  style.textContent = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  document.head.append(style);
  return style.sheet!;
}

/**
 * The values that the rules of `sheet` declare for `property` on `element`, in rules for the
 * screen or, with `media`, only in `@media` rules whose condition is `media`. jsdom computes no
 * cascade for these properties, so the rules are read directly.
 */
function declared(sheet: CSSStyleSheet, element: Element, property: string, media = ""): string[] {
  const values: string[] = [];
  const visit = (rules: CSSRuleList, inMedia: string) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (inMedia === media && element.matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if (rule instanceof CSSMediaRule) visit(rule.cssRules, rule.media.mediaText);
    }
  };
  visit(sheet.cssRules, "");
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
 * The values that every rule of `sheets` that can apply in `medium` declares for `property` on
 * `element`: rules at the top level, in `@media` rules that reach the medium, and in other
 * conditional groups (`@supports`, `@container`, `@layer`), read as if their condition held.
 */
function reachable(sheets: CSSStyleSheet[], element: Element, property: string, medium: Medium): string[] {
  const values: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (element.matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if (rule instanceof CSSMediaRule) { if (reaches(rule.media, medium)) visit(rule.cssRules); }
      else if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
    }
  };
  for (const sheet of sheets) visit(sheet.cssRules);
  return values.filter(Boolean);
}

test("printed pages exclude all recovery words, and the backup and word bank cannot be selected", async () => {
  const phraseSheet = loadSheet("phrase-grid.css");
  const flowSheet = loadSheet("create-wallet.css");
  const fieldSheet = loadSheet("phrase-fields.css");
  /**
   * Fails when a rule of either sheet that can apply in `medium` declares a value other than `safe`
   * for `property` on `element`, or on any element from it up to `upTo`: a later or more specific
   * rule would undo the pinned one, and a `visibility` of a descendant overrides the hidden one it
   * inherits.
   */
  const nothingElse = (element: Element, property: string, safe: string, medium: Medium, upTo = element) => {
    for (let node: Element | null = element; node; node = node === upTo ? null : node.parentElement)
      expect(reachable([phraseSheet, flowSheet, fieldSheet], node, property, medium).filter(value => value !== safe), `${property} on ${node.tagName} "${node.className}"`).toEqual([]);
  };
  const unselectable = (element: Element) => { for (const property of ["user-select", "-webkit-user-select"]) nothingElse(element, property, "none", "screen"); };
  const unprinted = (element: Element, list: Element) => nothingElse(element, "visibility", "hidden", "print", list);
  try {
    render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
    const words = await backupWords();
    // Backup: the card's grid (phrase-grid.css) keeps every word out of a selection, and print
    // leaves the list and the whole card out.
    const backup = screen.getByRole("list", { name: "Recovery phrase" });
    const card = backup.closest(".phrase-card")!;
    const shown = [...backup.querySelectorAll(".phrase-word")];
    expect(shown).toHaveLength(24);
    for (const word of shown) {
      expect(declared(phraseSheet, word, "user-select")).toContain("none");
      unselectable(word);
      unprinted(word, card);
    }
    expect(declared(phraseSheet, backup, "visibility", "print")).toContain("hidden");
    expect(declared(phraseSheet, card, "visibility", "print")).toContain("hidden");

    // The covered fields contain no generated words. Only one entered word is on the page.
    confirmBackup();
    const bank = await screen.findByRole("group", { name: "Word bank" });
    await vi.waitFor(() => expect(document.querySelector("[aria-label='Recovery phrase']")).toBeNull(), { timeout: 1_000 });
    fireEvent.click(within(bank).getByRole("button", { name: words[openSlots()[0] - 1] }));
    const fields = document.querySelector(".phrase-fields")!;
    const filled = fields.querySelectorAll<HTMLInputElement>(".verify-filled input");
    expect(filled.length).toBe(21);
    for (const field of filled) {
      expect(field.value).toBe("");
      expect(field.placeholder).toBe("••••");
    }
    expect(fields.querySelectorAll(".verify-placed input")).toHaveLength(1);
    for (const field of fields.querySelectorAll("input")) unprinted(field, fields);
    expect(declared(fieldSheet, fields, "visibility", "print")).toContain("hidden");
    expect(declared(flowSheet, bank, "user-select")).toContain("none");
    expect(declared(flowSheet, bank, "visibility", "print")).toContain("hidden");
    unselectable(bank);
    const chips = [...bank.querySelectorAll(".word-chip")];
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      unselectable(chip);
      unprinted(chip, bank);
    }
  } finally { phraseSheet.ownerNode?.remove(); flowSheet.ownerNode?.remove(); fieldSheet.ownerNode?.remove(); }
});

test("if phrase preparation fails with KeyReleased, Backup shows a clear retry action instead of asking for a password", async () => {
  const pq = await import("./pqKeys");
  const spy = vi.spyOn(pq, "newPhrase")
    .mockRejectedValueOnce(new pq.PqError("KeyReleased", "The wallet is locked. Enter its password again."))
    .mockRejectedValueOnce(new pq.PqError("KeyReleased", "The wallet is locked. Enter its password again."));
  try {
    render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Could not prepare a new recovery phrase. Try again.");
    expect(alert.textContent).not.toContain("Enter its password again");
    spy.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    const words = await backupWords();
    expect(words).toHaveLength(24);
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

// ---- each move from Backup to Verify draws a new challenge ------------------------------------------
const activeBack = () => screen.getAllByRole("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!;
const bankWords = async () => [...(await screen.findByRole("group", { name: "Word bank" })).querySelectorAll(".word-chip")].map(chip => chip.textContent ?? "");
const placedFields = () => [...document.querySelectorAll<HTMLInputElement>(".verify-placed input")];

test("Back to Backup and forward again draws new slots and decoys, with nothing placed", async () => {
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  const words = await backupWords();
  confirmBackup();
  const first = await bankWords();
  // A wrong word placed.
  const wrong = first.find(word => !words.includes(word))!;
  fireEvent.click(within(screen.getByRole("group", { name: "Word bank" })).getByRole("button", { name: wrong }));
  expect(placedFields()).toHaveLength(1);
  expect(made.phrases).toHaveLength(2);

  fireEvent.click(activeBack());
  expect(await backupWords()).toEqual(words);
  confirmBackup();
  await vi.waitFor(() => expect(made.phrases).toHaveLength(3));
  const second = await bankWords();
  // The same phrase to verify, a new bank from another new phrase (dropped at once), and nothing placed.
  expect(second).not.toEqual(first);
  expect(second.filter(word => !words.includes(word))).toHaveLength(3);
  expect(placedFields()).toHaveLength(0);
  await vi.waitFor(() => expect(made.discarded).toContain(made.next - 1));
  expect(openSlots()).toHaveLength(3);
  for (const slot of openSlots()) expect(second).toContain(words[slot - 1]);
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });
});

test("Return to Backup from Name & save and forward again draws a new challenge and clears Checked", async () => {
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  const words = await backupWords();
  confirmBackup();
  const first = await bankWords();
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });
  expect(screen.getByText("Checked")).toBeTruthy();

  fireEvent.click(screen.getAllByRole("button", { name: "Return to step 1: Backup" })[0]);
  expect(await backupWords()).toEqual(words);
  confirmBackup();
  const second = await bankWords();
  expect(second).not.toEqual(first);
  expect(placedFields()).toHaveLength(0);
  expect(screen.queryByText("Checked")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Verify phrase/ }).disabled).toBe(true);
});

test("Back from Name & save to Verify keeps the slots, the placed words and the bank, and draws nothing", async () => {
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  const words = await backupWords();
  confirmBackup();
  const bank = await bankWords();
  const slots = openSlots();
  verifyWords(words);
  await screen.findByRole("heading", { name: "Name and save" });

  fireEvent.click(activeBack());
  await screen.findByRole("heading", { name: "Verify recovery phrase" });
  expect(await bankWords()).toEqual(bank);
  expect(placedFields().map(field => field.value)).toEqual(slots.map(slot => words[slot - 1]));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Verify phrase/ }).disabled).toBe(false);
  expect(made.phrases).toHaveLength(2);
});

test("a new challenge that cannot be made keeps Backup with the reason, and the next press tries again", async () => {
  render(<CreateWalletFlow theme="dark" profileId="profile-1" onFinish={vi.fn<Finish>()} onExit={() => {}} />);
  const words = await backupWords();
  confirmBackup();
  const first = await bankWords();
  fireEvent.click(activeBack());
  expect(await backupWords()).toEqual(words);

  prepare.failure = new Error("The SDK could not load.");
  confirmBackup();
  expect((await screen.findByRole("alert")).textContent).toBe("The SDK could not load.");
  expect(screen.getByRole("heading", { level: 2, name: "Save your recovery phrase" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Word bank" })).toBeNull();

  prepare.failure = null;
  confirmBackup();
  const second = await bankWords();
  expect(second).not.toEqual(first);
  expect(placedFields()).toHaveLength(0);
  expect(screen.queryByRole("alert")).toBeNull();
});
