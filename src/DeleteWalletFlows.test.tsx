// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DeleteAllWalletsFlow, DeleteWalletFlow, merge, type DeleteWallets } from "./DeleteWalletFlows";
import type { WalletReference } from "./storage";
import type { DeletionOutcome } from "./walletDeletion";

const affected = vi.hoisted(() => vi.fn<(profileId: string, ids: readonly string[]) => Promise<boolean>>());
vi.mock("./reminderStore", () => ({ affectsReminders: affected }));
afterEach(() => { cleanup(); affected.mockReset(); });

const ADDRESS = "dAddressOfTheWalletBeingDeletedInFull1234567890";
const MAIN: WalletReference = { id: "main", name: "Main", kind: "phrase", address: ADDRESS, index: 0, createdAt: "2026-01-01" };
const WATCHED: WalletReference = { id: "watched", name: "Watched", kind: "watch", address: ADDRESS, createdAt: "2026-01-01" };
const REVIEW_PHRASE = "This deletes the wallet from this profile, and its keystore from this device if it has one. All open wallet keys are locked too. Your funds stay on the network, and only the recovery phrase can open this wallet again.";
const REVIEW_TRACKED = "This tracked wallet is deleted from this profile. It holds no key, and nothing on the network changes. Every open wallet key is locked.";
const CONFIRM_NOTE = "Make sure you have its recovery phrase. Without it, this wallet cannot be opened again.";
const OFFER_NOTE = "Not sure you wrote it down? Cancel, then show its words with your profile password from the wallet's page or its line in Settings.";
const ALERT_NOTE = "Its alerts stop, and its notification settings are deleted with it.";

type Props = Parameters<typeof DeleteWalletFlow>[0];
/** Renders Delete this wallet for `wallet`, deleting through `onDelete`, with `props` over the defaults. */
function renderFlow(wallet: WalletReference, onDelete: DeleteWallets = vi.fn(async () => ({ deleted: [wallet.id], unsaved: [], kept: [] })), props: Partial<Props> = {}) {
  const callbacks = { onExit: vi.fn(), onShowPhrase: vi.fn() };
  render(<DeleteWalletFlow wallet={wallet} kindLabel={wallet.kind === "phrase" ? "Wallet" : "Tracked"} privateMode={false} sharedFirstAddress={0} phraseOffered={false} onDelete={onDelete} {...callbacks} {...props} />);
  return callbacks;
}
/** The facts of the review, label then value. */
const facts = () => [...document.querySelectorAll(".flow-facts > div")].map(row => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent]);
const danger = () => screen.getByRole<HTMLButtonElement>("button", { name: "Delete this wallet" });
const toConfirm = () => fireEvent.click(screen.getByRole("button", { name: /Continue/ }));

test("wallet removal keeps the complete list number in review, confirmation and result", async () => {
  const wallet = { ...MAIN, name: "Studio" };
  const wallets = [{ ...WATCHED, name: "Studio" }, wallet];
  const onDelete = vi.fn(async () => ({ deleted: [wallet.id], unsaved: [], kept: [] }));
  renderFlow(wallet, onDelete, { wallets, privateMode: true });
  expect(facts()[0]).toEqual(["Wallet name", "Studio · Wallet 2"]);
  expect(document.body.textContent).not.toContain(ADDRESS);
  toConfirm();
  expect(screen.getByText("Delete Studio · Wallet 2 now? This cannot be undone.")).toBeTruthy();
  fireEvent.click(danger());
  await screen.findByText("Studio · Wallet 2 was deleted from this profile and this device.");
  expect(onDelete).toHaveBeenCalledWith([MAIN.id]);
  expect(wallet.name).toBe("Studio");
});

test("wallet removal stops if the list changes during password verification", async () => {
  const wallet = { ...MAIN, name: "Studio" };
  const other = { ...WATCHED, name: "Studio" };
  let finish!: () => void;
  const verify = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const remove = vi.fn(async () => ({ deleted: [wallet.id], unsaved: [], kept: [] }));
  const view = (wallets: WalletReference[]) => <DeleteWalletFlow wallet={wallet} wallets={wallets}
    kindLabel="Wallet" privateMode sharedFirstAddress={0} phraseOffered={false}
    onVerifyPassword={verify} onShowPhrase={vi.fn()} onDelete={remove} onExit={vi.fn()} />;
  const app = render(view([other, wallet]));
  toConfirm();
  fireEvent.change(screen.getByLabelText("Profile password"), { target: { value: "sample" } });
  fireEvent.click(danger());
  await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce());
  app.rerender(view([wallet, other]));
  finish();
  expect((await screen.findByRole("alert")).textContent).toContain("The wallet list changed");
  expect(remove).not.toHaveBeenCalled();
});

test("the review names the wallet, its type and its full address, and says what goes, before any deletion", () => {
  const onDelete = vi.fn<DeleteWallets>();
  renderFlow(MAIN, onDelete);
  expect(screen.getByRole("heading", { name: "Delete this wallet", level: 1 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Review", level: 2 })).toBeTruthy();
  expect(facts()).toEqual([["Wallet name", "Main"], ["Wallet type", "Wallet"], ["Address", ADDRESS]]);
  expect(screen.getByText(REVIEW_PHRASE)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Delete this wallet" })).toBeNull();
  toConfirm();
  expect(screen.getByRole("heading", { name: "Confirm deletion", level: 2 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Delete Main now? This cannot be undone." })).toBeTruthy();
  expect(screen.getByText(CONFIRM_NOTE)).toBeTruthy();
  expect(onDelete).not.toHaveBeenCalled();
});

test("a tracked wallet's review says every open key is locked, and its confirmation asks for no recovery phrase", () => {
  renderFlow(WATCHED);
  expect(facts()).toEqual([["Wallet name", "Watched"], ["Wallet type", "Tracked"], ["Address", ADDRESS]]);
  expect(screen.getByText(REVIEW_TRACKED)).toBeTruthy();
  toConfirm();
  expect(screen.queryByText(CONFIRM_NOTE)).toBeNull();
});

test("in privacy mode the address is hidden as the wallet band hides it", () => {
  renderFlow(MAIN, undefined, { privateMode: true });
  expect(facts()[2]).toEqual(["Address", "••••••••••••"]);
  expect(document.body.textContent).not.toContain(ADDRESS);
});

test("an index-0 wallet whose address other wallets keep says the address stays, in the singular for one", () => {
  renderFlow(MAIN, undefined, { sharedFirstAddress: 2 });
  expect(screen.getByText(REVIEW_PHRASE)).toBeTruthy();
  expect(screen.getByText("Its address stays in this profile: 2 other wallets from the same recovery phrase keep it as their first address.")).toBeTruthy();
  cleanup();
  renderFlow(MAIN, undefined, { sharedFirstAddress: 1 });
  expect(screen.getByText("Its address stays in this profile: 1 other wallet from the same recovery phrase keeps it as its first address.")).toBeTruthy();
  cleanup();
  renderFlow(MAIN);
  expect(screen.getByText(REVIEW_PHRASE)).toBeTruthy();
  expect(screen.queryByText(/^Its address stays/)).toBeNull();
});

test("a wallet with an alert rule says its alerts stop with it; one without says nothing of alerts", () => {
  renderFlow({ ...WATCHED, alerts: { direction: "both", minUnits: "1" } });
  expect(screen.getByText(ALERT_NOTE)).toBeTruthy();
  cleanup();
  renderFlow(WATCHED);
  expect(screen.queryByText(ALERT_NOTE)).toBeNull();
});

test("the confirmation offers the recovery phrase only for a phrase wallet whose words this device can show, and leaves for it", () => {
  const { onShowPhrase } = renderFlow(MAIN, undefined, { phraseOffered: true });
  toConfirm();
  const step = within(screen.getByText(CONFIRM_NOTE).closest<HTMLElement>(".flow-form")!);
  expect(step.getByText(OFFER_NOTE)).toBeTruthy();
  const show = step.getByRole("button", { name: "Show recovery phrase" });
  expect(show.querySelector("svg")?.classList.contains("lucide-file-key")).toBe(true);
  // Above the step's own actions.
  expect(show.compareDocumentPosition(step.getByRole("button", { name: "Delete this wallet" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(show);
  expect(onShowPhrase).toHaveBeenCalledTimes(1);
  cleanup();
  renderFlow(MAIN);
  toConfirm();
  expect(screen.queryByText(OFFER_NOTE)).toBeNull();
  expect(screen.queryByRole("button", { name: "Show recovery phrase" })).toBeNull();
  cleanup();
  renderFlow(WATCHED, undefined, { phraseOffered: true });
  toConfirm();
  expect(screen.queryByText(OFFER_NOTE)).toBeNull();
  expect(screen.queryByRole("button", { name: "Show recovery phrase" })).toBeNull();
});

test("while the deletion runs the flow cannot be left, and the result names the wallet", async () => {
  let finish!: (outcome: DeletionOutcome) => void;
  const onDelete = vi.fn<DeleteWallets>(() => new Promise(resolve => { finish = resolve; }));
  const { onExit } = renderFlow(MAIN, onDelete);
  toConfirm();
  fireEvent.click(danger());
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["main"]);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Deleting…" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(true);
  expect(document.querySelector(".flow-exit")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Deleting…" }));
  expect(onDelete).toHaveBeenCalledTimes(1);
  finish({ deleted: ["main"], unsaved: [], kept: [] });
  expect(await screen.findByRole("heading", { name: "Wallet deleted." })).toBeTruthy();
  expect(screen.getByText("Main was deleted from this profile and this device.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  expect(onExit).toHaveBeenCalledTimes(1);
});

test("a keystore that could not be removed is said as it was given, and a reason-less failure with the fallback", async () => {
  renderFlow(MAIN, vi.fn(async () => ({ deleted: [], unsaved: [], kept: ["main"], keystoreError: { reason: new Error("The keystore file is in use.") } })));
  toConfirm();
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toBe("The keystore file is in use.");
  cleanup();
  renderFlow(MAIN, vi.fn(async () => ({ deleted: [], unsaved: [], kept: ["main"], keystoreError: { reason: undefined } })));
  toConfirm();
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toBe("The deletion did not finish.");
  cleanup();
  // A refusal comes as an Error, and is said as written.
  renderFlow(MAIN, vi.fn(async () => { throw new Error("The wallet list changed since this screen opened. Nothing was deleted."); }));
  toConfirm();
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toBe("The wallet list changed since this screen opened. Nothing was deleted.");
});

test("a failed save explains how to finish deleting a signing wallet and keeps the tracked wallet message", async () => {
  // The desktop's save rejects with a plain string.
  const unsaved = (id: string) => vi.fn(async () => ({ deleted: [], unsaved: [id], kept: [], metadataError: { reason: "Could not save wallet metadata: Access is denied. (os error 5)" } }));
  renderFlow(MAIN, unsaved("main"));
  toConfirm();
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toBe("Your changes could not be saved. The keystore is gone, but the wallet is still listed. Finish deleting this wallet before importing its recovery phrase again.");
  cleanup();
  renderFlow(WATCHED, unsaved("watched"));
  toConfirm();
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toBe("Your changes could not be saved.");
});

/** Whether the confirmation offers the recovery phrase: its note and its button, each shown or not. */
const offer = () => [screen.queryByText(OFFER_NOTE) !== null, screen.queryByRole("button", { name: "Show recovery phrase" }) !== null];
/** Back to the review, then Continue to the confirmation again. */
const backAndContinue = () => {
  fireEvent.click(screen.getAllByRole("button", { name: "Return to step 1: Review" })[0]);
  toConfirm();
};

test("once a deletion says the keystore went but the list was not saved, the confirmation no longer offers the recovery phrase, after Back too", async () => {
  renderFlow(MAIN, vi.fn(async () => ({ deleted: [], unsaved: ["main"], kept: [], metadataError: { reason: "Could not save wallet metadata: Access is denied. (os error 5)" } })), { phraseOffered: true });
  toConfirm();
  expect(offer()).toEqual([true, true]);
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toContain("The keystore is gone, but the wallet is still listed. Finish deleting this wallet before importing its recovery phrase again.");
  expect(offer()).toEqual([false, false]);
  expect(screen.getByText(CONFIRM_NOTE)).toBeTruthy();
  backAndContinue();
  expect(screen.getByRole("heading", { name: "Delete Main now? This cannot be undone." })).toBeTruthy();
  expect(offer()).toEqual([false, false]);
  expect(screen.getByText(CONFIRM_NOTE)).toBeTruthy();
});

test("a keystore that could not be removed is still there, so the confirmation keeps offering the recovery phrase, after Back too", async () => {
  renderFlow(MAIN, vi.fn(async () => ({ deleted: [], unsaved: [], kept: ["main"], keystoreError: { reason: new Error("The keystore file is in use.") } })), { phraseOffered: true });
  toConfirm();
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toBe("The keystore file is in use.");
  expect(offer()).toEqual([true, true]);
  backAndContinue();
  expect(offer()).toEqual([true, true]);
});

/** Continues to the confirmation and waits for Flow to focus its step heading, as a step change does. */
async function continueToConfirm() {
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Confirm deletion", level: 2 })));
}
/** Presses `button` as a keyboard does: it takes focus, then it is pressed. */
function press(button: HTMLButtonElement) {
  button.focus();
  fireEvent.click(button);
}

test.each([
  ["a keystore that could not be removed", async () => ({ deleted: [], unsaved: [], kept: ["main"], keystoreError: { reason: new Error("The keystore file is in use.") } })],
  ["a save that failed after the keystore went", async () => ({ deleted: [], unsaved: ["main"], kept: [], metadataError: { reason: "Could not save wallet metadata: Access is denied. (os error 5)" } })],
  ["a deletion that failed", async () => { throw new Error("The wallet list changed since this screen opened. Nothing was deleted."); }],
] satisfies [string, DeleteWallets][])("%s keeps the confirmation and moves focus to its question, each time", async (_, onDelete) => {
  renderFlow(MAIN, vi.fn(onDelete), { phraseOffered: true });
  await continueToConfirm();
  press(danger());
  await screen.findByRole("alert");
  const question = screen.getByRole("heading", { name: "Delete Main now? This cannot be undone." });
  await vi.waitFor(() => expect(document.activeElement).toBe(question));
  expect(question.getAttribute("tabindex")).toBe("-1");
  press(danger());
  await vi.waitFor(() => expect(document.activeElement).toBe(question));
  expect(screen.getByRole("heading", { name: "Confirm deletion", level: 2 })).toBeTruthy();
});

test("a confirmation that deletes the wallet moves focus to the result step's heading, as every step change does", async () => {
  renderFlow(MAIN);
  await continueToConfirm();
  press(danger());
  await screen.findByRole("heading", { name: "Wallet deleted." });
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Result", level: 2 })));
});

const FIRST: WalletReference = { id: "first", name: "First", kind: "phrase", address: "dAddressOfFirstInFull000000000000000001", index: 0, createdAt: "2026-01-01" };
const SECOND: WalletReference = { id: "second", name: "Second", kind: "phrase", address: "dAddressOfSecondInFull00000000000000002", index: 0, createdAt: "2026-01-01" };
const THIRD: WalletReference = { id: "third", name: "Third", kind: "watch", address: "dAddressOfThirdInFull000000000000000003", createdAt: "2026-01-01" };
const ALL_ALERT_NOTE = "Alerts stop.";

type AllProps = Parameters<typeof DeleteAllWalletsFlow>[0];
/** Renders Delete all wallets for `wallets` of Test profile, deleting through `onDelete`, with `props` over the defaults. */
function renderAll(wallets: readonly WalletReference[], onDelete: DeleteWallets = vi.fn(async (ids: readonly string[]) => ({ deleted: [...ids], unsaved: [], kept: [] })), props: Partial<AllProps> = {}) {
  const onExit = vi.fn();
  const element = (list: readonly WalletReference[]) => <DeleteAllWalletsFlow profileName="Test profile" wallets={list} kindLabel={kind => kind === "phrase" ? "Wallet" : "Tracked"} privateMode={false} onDelete={onDelete} onExit={onExit} {...props} />;
  const view = render(element(wallets));
  return { onExit, rerender: (list: readonly WalletReference[]) => view.rerender(element(list)) };
}
/** Each wallet row of the lists on screen: its name, then its kind and address. */
const rows = () => [...document.querySelectorAll(".flow-panel.is-current .flow-facts > div")].map(row => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent]);
/** The names of the wallets the result lists under its line `text`. */
const listUnder = (text: string) => [...within(screen.getByRole("status")).getByText(text).nextElementSibling!.querySelectorAll("dt")].map(name => name.textContent);
const deleteAll = () => screen.getByRole<HTMLButtonElement>("button", { name: "Delete all wallets" });
const typeWord = (text: string) => fireEvent.change(screen.getByLabelText("Type DELETE ALL to confirm"), { target: { value: text } });

test("removal discloses a retained reminder and declining deletes nothing", async () => {
  affected.mockResolvedValue(true);
  const remove = vi.fn();
  const { onExit } = renderFlow(MAIN, remove, { profileId: "profile", privateMode: true });
  await screen.findByText(/Deleting a wallet does not cancel/);
  expect(affected).toHaveBeenCalledWith("profile", [MAIN.id]);
  expect(document.body.textContent).not.toContain(ADDRESS);
  toConfirm();
  const confirmation = within(danger().closest("form")!);
  expect(confirmation.getByText(/Checks stop until/)).toBeTruthy();
  fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
  expect(onExit).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain(ADDRESS);
});

test.each(["single", "all"])("tracked-only removal (%s) starts immediately without checking reminders", async scope => {
  const remove = vi.fn(async () => ({ deleted: [WATCHED.id], unsaved: [], kept: [] }));
  if (scope === "single") renderFlow(WATCHED, remove, { profileId: "profile" });
  else renderAll([WATCHED], remove, { profileId: "profile" });
  toConfirm();
  if (scope === "all") typeWord("DELETE ALL");
  const confirm = scope === "single" ? danger() : deleteAll();
  expect(affected).not.toHaveBeenCalled();
  expect(screen.queryByText(/Deleting a wallet does not cancel/)).toBeNull();
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  expect(remove).toHaveBeenCalledWith([WATCHED.id]);
  expect(affected).not.toHaveBeenCalled();
  await screen.findByRole("heading", { name: scope === "single" ? "Wallet deleted." : "All wallets deleted." });
});

test("the confirmation must reflect the current reminder state", async () => {
  affected.mockResolvedValueOnce(false).mockResolvedValue(true);
  const remove = vi.fn(async () => ({ deleted: [MAIN.id], unsaved: [], kept: [] }));
  renderFlow(MAIN, remove, { profileId: "profile" });
  toConfirm();
  await waitFor(() => expect(danger().disabled).toBe(false));
  expect(screen.queryByText(/Deleting a wallet does not cancel/)).toBeNull();
  fireEvent.click(danger());
  await screen.findByText(/Deleting a wallet does not cancel/);
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(danger());
  await screen.findByText("Wallet deleted.");
  expect(remove).toHaveBeenCalledOnce();
});

test("Delete all blocks on a failed check and rechecks only the remaining signing wallets", async () => {
  affected.mockRejectedValueOnce(new Error("Disk")).mockResolvedValue(true);
  const remove = vi.fn(async () => ({ deleted: [FIRST.id], kept: [SECOND.id, THIRD.id], unsaved: [] }));
  renderAll([FIRST, SECOND, THIRD], remove, { profileId: "profile" });
  toConfirm();
  typeWord("DELETE ALL");
  await screen.findByText(/Could not read the saved transaction status/);
  expect(deleteAll().disabled).toBe(true);
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText(/Deleting a wallet does not cancel/);
  expect(affected).toHaveBeenLastCalledWith("profile", [FIRST.id, SECOND.id]);
  fireEvent.click(deleteAll());
  await screen.findByText("Some wallets were not deleted.");
  await waitFor(() => expect(affected).toHaveBeenLastCalledWith("profile", [SECOND.id]));
  expect(remove).toHaveBeenCalledOnce();
});

test("wallet removal distinguishes repeated names in the full list too", () => {
  renderAll([{ ...MAIN, name: "Studio" }, { ...WATCHED, name: "Studio" }], undefined, { privateMode: true });
  expect(screen.getByText("Studio · Wallet 1")).toBeTruthy();
  expect(screen.getByText("Studio · Wallet 2")).toBeTruthy();
  expect(document.body.textContent).not.toContain(ADDRESS);
});

test("Delete all wallets lists every wallet on a row of its own, with the counts and what stays, before any deletion", () => {
  const onDelete = vi.fn<DeleteWallets>();
  renderAll([FIRST, SECOND, THIRD], onDelete);
  expect(screen.getByRole("heading", { name: "Delete all wallets", level: 1 })).toBeTruthy();
  const guidance = screen.getByRole("list", { name: "What happens when you delete all wallets" });
  expect(within(guidance).getAllByRole("listitem").map(item => item.textContent)).toEqual([
    "This deletes all wallets and stored keystores for Test profile on this device. Each wallet’s notification settings will be removed.",
    "Test profile keeps its name, contacts and profile settings. Nothing on the network changes.",
    "Save each recovery phrase. You’ll need it to import that wallet again.",
    "Export all metadata first if you need a copy of the names and addresses. You can add tracked addresses again.",
  ]);
  expect(screen.getByText("3 wallets in total (2 with a recovery phrase, 1 tracked)")).toBeTruthy();
  expect(rows()).toEqual([["First", `Wallet${FIRST.address}`], ["Second", `Wallet${SECOND.address}`], ["Third", `Tracked${THIRD.address}`]]);
  expect(screen.queryByText(ALL_ALERT_NOTE)).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
});

test.each(["single", "tracked", "all", "tracked only"] as const)(
  "key dependency guidance on review and confirmation for %s", mode => {
    const remove = vi.fn<DeleteWallets>();
    const single = mode === "single" || mode === "tracked";
    const signing = mode === "single" || mode === "all";
    if (single) renderFlow(signing ? MAIN : WATCHED, remove, { privateMode: true });
    else renderAll(signing ? [FIRST, SECOND, THIRD] : [THIRD], remove, { privateMode: true });
    function check() {
      const current = document.querySelector<HTMLElement>(".flow-panel.is-current")!;
      const warning = within(current).queryByText(/Other accounts may also rely/);
      if (!signing) expect(warning).toBeNull();
      else expect(warning?.textContent).toBe(single
        ? "Other accounts may also rely on this wallet’s key. Keep its recovery phrase before deleting it."
        : "Other accounts may also rely on these wallets’ keys. Keep their recovery phrases before deleting them.");
      const inverse = within(current).queryByText(single
        ? "If another wallet’s key signs for this account, keep that wallet’s recovery phrase too."
        : "If another wallet’s key signs for any of these accounts, keep that wallet’s recovery phrase too.");
      if (signing) expect(inverse).toBeTruthy();
      else expect(inverse).toBeNull();
      expect(remove).not.toHaveBeenCalled();
    }
    check();
    toConfirm();
    check();
  },
);

test("the counts use the singular for one and leave out a kind with none", () => {
  renderAll([THIRD]);
  expect(screen.getByText("1 wallet in total (1 tracked)")).toBeTruthy();
  cleanup();
  renderAll([FIRST, SECOND]);
  expect(screen.getByText("2 wallets in total (2 with a recovery phrase)")).toBeTruthy();
  cleanup();
  renderAll([FIRST, THIRD]);
  expect(screen.getByText("2 wallets in total (1 with a recovery phrase, 1 tracked)")).toBeTruthy();
});

test("the review says the wallets' alerts stop when a wallet it deletes has an alert rule", () => {
  renderAll([FIRST, { ...THIRD, alerts: { direction: "incoming", minUnits: "1" } }]);
  expect(screen.getByText(ALL_ALERT_NOTE).closest("li")?.textContent).toBe("Alerts stop. Each wallet’s notification settings are deleted with it.");
});

test("two wallets with the same name show as two rows, each with its address, hidden in privacy mode", () => {
  renderAll([FIRST, { ...SECOND, name: "First" }]);
  expect(rows()).toEqual([["First · Wallet 1", `Wallet${FIRST.address}`], ["First · Wallet 2", `Wallet${SECOND.address}`]]);
  cleanup();
  renderAll([FIRST, SECOND], undefined, { privateMode: true });
  expect(rows()).toEqual([["First", "Wallet••••••••••••"], ["Second", "Wallet••••••••••••"]]);
  expect(document.body.textContent).not.toContain(FIRST.address);
});

test("the typed word gates the deletion exactly: its letter case counts, surrounding spaces do not", async () => {
  const onDelete = vi.fn<DeleteWallets>(async ids => ({ deleted: [...ids], unsaved: [], kept: [] }));
  renderAll([FIRST, THIRD], onDelete);
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  expect(screen.getByRole("heading", { name: "Delete every wallet in Test profile now? This cannot be undone." })).toBeTruthy();
  expect(deleteAll().disabled).toBe(true);
  for (const text of ["delete all", "DELETE", "DELETE  ALL", "Delete All"]) { typeWord(text); expect(deleteAll().disabled, text).toBe(true); }
  typeWord("  DELETE ALL  ");
  expect(deleteAll().disabled).toBe(false);
  fireEvent.click(deleteAll());
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["first", "third"]);
  expect(await screen.findByRole("heading", { name: "All wallets deleted." })).toBeTruthy();
  expect(screen.getByText("Test profile has no wallets now. Create or import one whenever you are ready.")).toBeTruthy();
});

test("a new list of wallets after the flow opened changes neither what it shows nor what it deletes", async () => {
  const onDelete = vi.fn<DeleteWallets>(async ids => ({ deleted: [...ids], unsaved: [], kept: [] }));
  const { rerender } = renderAll([FIRST], onDelete);
  rerender([FIRST, SECOND]);
  expect(rows()).toEqual([["First", `Wallet${FIRST.address}`]]);
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  typeWord("DELETE ALL");
  fireEvent.click(deleteAll());
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["first"]);
  await screen.findByRole("heading", { name: "All wallets deleted." });
});

test("a partial result separates deleted, still listed and unchanged wallets and retries only what is left", async () => {
  const onDelete = vi.fn<DeleteWallets>()
    .mockResolvedValueOnce({ deleted: ["first"], unsaved: ["second"], kept: ["third"], metadataError: { reason: "Could not save wallet metadata" } })
    .mockResolvedValueOnce({ deleted: ["second", "third"], unsaved: [], kept: [] });
  const { onExit } = renderAll([FIRST, SECOND, THIRD], onDelete);
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  typeWord("DELETE ALL");
  fireEvent.click(deleteAll());
  expect(await screen.findByRole("heading", { name: "Some wallets were not deleted." })).toBeTruthy();
  const result = within(screen.getByRole("status"));
  expect(result.getByText("These wallets were deleted:")).toBeTruthy();
  expect(result.getByText("These wallets are still listed without their keystores. Finish deleting them before importing their recovery phrases again.")).toBeTruthy();
  expect(result.getByText("These wallets are unchanged, with any keystore they had:")).toBeTruthy();
  expect(rows().map(([name]) => name)).toEqual(["First", "Second", "Third"]);
  expect(result.getByRole("alert").textContent).toBe("Your changes could not be saved.");
  expect(document.querySelector(".lucide-circle-alert")).not.toBeNull();
  fireEvent.click(result.getByRole("button", { name: "Try again" }));
  expect(onDelete).toHaveBeenLastCalledWith(["second", "third"]);
  expect(await screen.findByRole("heading", { name: "All wallets deleted." })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  expect(onExit).toHaveBeenCalledTimes(1);
});

/** A first run that deleted First, saved nothing without Second and left Third. */
const PARTIAL: DeletionOutcome = { deleted: ["first"], unsaved: ["second"], kept: ["third"], metadataError: { reason: "Could not save wallet metadata" } };
/**
 * Deletes First, Second and Third through `onDelete`, up to the partial result of its first run.
 * That run, from the confirmation, focuses the step's own heading, as every step change does.
 */
async function toPartialResult(onDelete: DeleteWallets) {
  renderAll([FIRST, SECOND, THIRD], onDelete);
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  typeWord("DELETE ALL");
  fireEvent.click(deleteAll());
  const heading = await screen.findByRole("heading", { name: "Some wallets were not deleted." });
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Result", level: 2 })));
  return heading;
}
/** Presses Try again as a keyboard does: it takes focus, then it is pressed. */
function tryAgain() {
  const button = within(screen.getByRole("status")).getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
}

test("Try again that deletes the rest moves focus to the result heading, as the button leaves", async () => {
  await toPartialResult(vi.fn<DeleteWallets>().mockResolvedValueOnce(PARTIAL).mockResolvedValueOnce({ deleted: ["second", "third"], unsaved: [], kept: [] }));
  tryAgain();
  const heading = await screen.findByRole("heading", { name: "All wallets deleted." });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(heading));
  expect(heading.tabIndex).toBe(-1);
});

test("Try again that leaves wallets again moves focus to the result heading", async () => {
  const heading = await toPartialResult(vi.fn<DeleteWallets>().mockResolvedValueOnce(PARTIAL)
    .mockResolvedValueOnce({ deleted: ["second"], unsaved: [], kept: ["third"], keystoreError: { reason: new Error("The keystore file is in use.") } }));
  tryAgain();
  expect(await screen.findByText("The keystore file is in use.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Some wallets were not deleted." })).toBe(heading);
  await vi.waitFor(() => expect(document.activeElement).toBe(heading));
});

test("Try again that fails moves focus to the result heading, and its reason is shown", async () => {
  const heading = await toPartialResult(vi.fn<DeleteWallets>().mockResolvedValueOnce(PARTIAL)
    .mockRejectedValueOnce(new Error("The wallet list changed since this screen opened. Nothing was deleted.")));
  tryAgain();
  expect(await screen.findByText("The wallet list changed since this screen opened. Nothing was deleted.")).toBeTruthy();
  await vi.waitFor(() => expect(document.activeElement).toBe(heading));
});

test("a first run that fails keeps the confirmation and moves focus to its question, each time", async () => {
  renderAll([FIRST, THIRD], vi.fn(async () => { throw new Error("The wallet list changed since this screen opened. Nothing was deleted."); }));
  await continueToConfirm();
  typeWord("DELETE ALL");
  press(deleteAll());
  expect((await screen.findByRole("alert")).textContent).toBe("The wallet list changed since this screen opened. Nothing was deleted.");
  const question = screen.getByRole("heading", { name: "Delete every wallet in Test profile now? This cannot be undone." });
  await vi.waitFor(() => expect(document.activeElement).toBe(question));
  expect(question.getAttribute("tabindex")).toBe("-1");
  press(deleteAll());
  await vi.waitFor(() => expect(document.activeElement).toBe(question));
  expect(screen.getByRole("heading", { name: "Confirm deletion", level: 2 })).toBeTruthy();
});

test("a tracked wallet whose save failed is listed as unchanged, and a keystore failure shows its reason", async () => {
  renderAll([FIRST, THIRD], vi.fn(async () => ({ deleted: ["first"], unsaved: ["third"], kept: [], metadataError: { reason: undefined } })));
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  typeWord("DELETE ALL");
  fireEvent.click(deleteAll());
  await screen.findByRole("heading", { name: "Some wallets were not deleted." });
  expect(screen.queryByText(/^Still listed/)).toBeNull();
  expect(listUnder("These wallets were deleted:")).toEqual(["First"]);
  expect(listUnder("These wallets are unchanged, with any keystore they had:")).toEqual(["Third"]);
  expect(rows()).toEqual([["First", `Wallet${FIRST.address}`], ["Third", `Tracked${THIRD.address}`]]);
  cleanup();
  renderAll([FIRST, THIRD], vi.fn(async () => ({ deleted: [], unsaved: [], kept: ["first", "third"], keystoreError: { reason: new Error("The keystore file is in use.") } })));
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  typeWord("DELETE ALL");
  fireEvent.click(deleteAll());
  expect((await screen.findByRole("alert")).textContent).toBe("The keystore file is in use.");
  expect(screen.queryByText("These wallets were deleted:")).toBeNull();
});

test("every wallet deleted but a leftover keystore file says so, with its reason", async () => {
  renderAll([FIRST], vi.fn(async () => ({ deleted: ["first"], unsaved: [], kept: [], leftoverError: { reason: new Error("The folder is in use.") } })));
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  typeWord("DELETE ALL");
  fireEvent.click(deleteAll());
  expect(await screen.findByRole("heading", { name: "All wallets deleted." })).toBeTruthy();
  expect(screen.getByText("Every wallet was deleted, but a leftover file in this profile's keystore folder could not be removed: The folder is in use. Clear all data or removing the profile removes it.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("while the deletion runs the flow cannot be left", async () => {
  let finish!: (outcome: DeletionOutcome) => void;
  renderAll([FIRST], vi.fn(() => new Promise<DeletionOutcome>(resolve => { finish = resolve; })));
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  typeWord("DELETE ALL");
  fireEvent.click(deleteAll());
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Deleting…" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(true);
  expect(document.querySelector(".flow-exit")).toBeNull();
  finish({ deleted: ["first"], unsaved: [], kept: [] });
  await screen.findByRole("heading", { name: "All wallets deleted." });
});

test("merge keeps what an earlier run deleted, and takes what is still unsaved or kept from the later run", () => {
  const first: DeletionOutcome = { deleted: ["a"], unsaved: ["b"], kept: ["c"], metadataError: { reason: "x" } };
  expect(merge(null, first)).toBe(first);
  expect(merge(first, { deleted: ["b"], unsaved: [], kept: ["c"], keystoreError: { reason: "y" } })).toEqual({ deleted: ["a", "b"], unsaved: [], kept: ["c"], keystoreError: { reason: "y" } });
});
