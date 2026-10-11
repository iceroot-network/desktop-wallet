// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DeleteWalletFlow, type DeleteWallets } from "./DeleteWalletFlows";
import type { WalletReference } from "./storage";
import type { DeletionOutcome } from "./walletDeletion";

afterEach(cleanup);

const ADDRESS = "dAddressOfTheWalletBeingDeletedInFull1234567890";
const MAIN: WalletReference = { id: "main", name: "Main", kind: "phrase", address: ADDRESS, index: 0, createdAt: "2026-01-01" };
const WATCHED: WalletReference = { id: "watched", name: "Watched", kind: "watch", address: ADDRESS, createdAt: "2026-01-01" };
const REVIEW_PHRASE = "This deletes the wallet from this profile, and its keystore from this device if it has one. All open wallet keys are locked too. Your funds stay on the network, and only the recovery phrase can open this wallet again.";
const REVIEW_TRACKED = "This tracked wallet is deleted from this profile. It holds no key, and nothing on the network changes. Every open wallet key is locked, so the next signing with any wallet asks for its password or recovery phrase.";
const CONFIRM_NOTE = "Make sure you have its recovery phrase. Without it, this wallet cannot be opened again.";
const OFFER_NOTE = "Not sure you wrote it down? Cancel, then show its words with its password from the wallet's page or its line in Settings.";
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

test("a save that failed after the keystore went says the wallet opens only with its phrase; a tracked one says only that nothing was saved", async () => {
  // The desktop's save rejects with a plain string.
  const unsaved = (id: string) => vi.fn(async () => ({ deleted: [], unsaved: [id], kept: [], metadataError: { reason: "Could not save wallet metadata: Access is denied. (os error 5)" } }));
  renderFlow(MAIN, unsaved("main"));
  toConfirm();
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toBe("Your changes could not be saved. Any keystore it had is deleted, but the wallet list could not be saved. Delete it again to finish; until then, only its recovery phrase opens it.");
  cleanup();
  renderFlow(WATCHED, unsaved("watched"));
  toConfirm();
  fireEvent.click(danger());
  expect((await screen.findByRole("alert")).textContent).toBe("Your changes could not be saved.");
});
