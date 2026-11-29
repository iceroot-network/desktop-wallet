// @vitest-environment jsdom
// The create and show-phrase screens with post-quantum keys switched on (VITE_PQ_SIGNING=1): the phrase
// is made and sealed by the native plugin (pqKeys.ts), which is replaced here by a recording fake, and
// the page never calls the older WebAssembly sealing or opening.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CreateWalletFlow } from "./CreateWallet";
import { ShowPhraseFlow } from "./ShowPhraseFlow";
import { lockAll } from "./keys";
import * as keys from "./keys";
import type { NetworkSetting } from "./network";
import { PqError } from "./pqKeys";
import type { WalletReference } from "./storage";

const WORDS = "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual";
const DECOY = "adapt add addict address adjust admit adult advance advice aerobic affair afford afraid again age agent agree ahead aim air airport aisle alarm album";
const PASSWORD = "correct horse battery";
const NETWORK: NetworkSetting = { kind: "custom", relay: "http://127.0.0.1:27669/api" };

const fake = vi.hoisted(() => ({
  phrases: [] as string[],
  seal: vi.fn(),
  show: vi.fn(),
  legacySeal: vi.fn(),
  legacyOpen: vi.fn()
}));
vi.mock("./pqKeys", async original => {
  const real = await original<typeof import("./pqKeys")>();
  return { ...real, newPhrase: async () => fake.phrases.shift() ?? "", sealWallet: fake.seal, showPhrase: fake.show };
});
vi.mock("./keys", async original => {
  const real = await original<typeof import("./keys")>();
  return { ...real, newPhrase: () => { throw new Error("the older phrase maker was used"); }, sealNewWallet: fake.legacySeal, keystorePhrase: fake.legacyOpen };
});
vi.mock("./afterPaint", () => ({ afterPaint: () => Promise.resolve() }));
const stores = vi.hoisted(() => ({ load: vi.fn(async (_profile: string, _wallet: string): Promise<string | null> => "irks:abcd") }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), loadKeystore: stores.load }));

beforeEach(() => {
  vi.stubEnv("VITE_PQ_SIGNING", "1");
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  fake.phrases = [WORDS, DECOY];
  fake.seal.mockReset(); fake.show.mockReset(); fake.legacySeal.mockReset(); fake.legacyOpen.mockReset();
});
afterEach(() => { cleanup(); lockAll(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("creating a wallet seals the native phrase natively, with the profile of the network, and never the older way", async () => {
  fake.seal.mockResolvedValue({ address: "tice1qexample", publicKey: "ab".repeat(8), keystore: "irks:abcd" });
  const onFinish = vi.fn(async (_wallet: WalletReference, _keystore: string) => {});
  render(<CreateWalletFlow theme="dark" network={NETWORK} onFinish={onFinish} onExit={() => {}} />);
  const cover = await screen.findByRole("button", { name: "Reveal recovery phrase" });
  fireEvent.click(cover);
  const grid = screen.getByRole("list", { name: "Recovery phrase" });
  const words = within(grid).getAllByRole("listitem").map(item => item.querySelector(".phrase-word")?.textContent ?? "");
  expect(words.join(" ")).toBe(WORDS);
  fireEvent.click(screen.getByRole("button", { name: /written it down/ }));
  const bank = screen.getByRole("group", { name: "Word bank" });
  for (const slot of [...document.querySelectorAll(".verify-open .phrase-index")].map(item => Number(item.textContent))) fireEvent.click(within(bank).getByRole("button", { name: words[slot - 1] }));
  fireEvent.click(screen.getByRole("button", { name: /Verify phrase/ }));
  await screen.findByRole("heading", { name: "Set a password" });
  fireEvent.click(screen.getByLabelText(/If I forget this password/));
  fireEvent.change(screen.getByLabelText(/^Password/, { selector: "input" }), { target: { value: PASSWORD } });
  fireEvent.change(screen.getByLabelText(/^Confirm password/), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: /^Create wallet/ }));
  await waitFor(() => expect(onFinish).toHaveBeenCalledOnce());

  expect(fake.seal).toHaveBeenCalledOnce();
  const [profile, phrase, password] = fake.seal.mock.calls[0];
  expect(JSON.parse(profile)).toMatchObject({ backend: "iceroot", keyScheme: "slip10-mldsa65", api: { relays: [NETWORK.relay] } });
  expect(phrase).toBe(WORDS);
  expect(password).toBe(PASSWORD);
  expect(fake.legacySeal).not.toHaveBeenCalled();
  const [wallet, keystore] = onFinish.mock.calls[0];
  expect(wallet).toMatchObject({ kind: "phrase", index: 0, address: "tice1qexample", publicKey: "ab".repeat(8) });
  expect(keystore).toBe("irks:abcd");
  expect(JSON.stringify(wallet)).not.toContain("abandon");
});

test("a sealing that the plugin refuses shows its sentence and saves nothing", async () => {
  fake.seal.mockRejectedValue(new PqError("InvalidPassword", "This password cannot be used."));
  const onFinish = vi.fn(async () => {});
  render(<CreateWalletFlow theme="dark" network={NETWORK} onFinish={onFinish} onExit={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Reveal recovery phrase" }));
  const words = within(screen.getByRole("list", { name: "Recovery phrase" })).getAllByRole("listitem").map(item => item.querySelector(".phrase-word")?.textContent ?? "");
  fireEvent.click(screen.getByRole("button", { name: /written it down/ }));
  const bank = screen.getByRole("group", { name: "Word bank" });
  for (const slot of [...document.querySelectorAll(".verify-open .phrase-index")].map(item => Number(item.textContent))) fireEvent.click(within(bank).getByRole("button", { name: words[slot - 1] }));
  fireEvent.click(screen.getByRole("button", { name: /Verify phrase/ }));
  await screen.findByRole("heading", { name: "Set a password" });
  fireEvent.click(screen.getByLabelText(/If I forget this password/));
  fireEvent.change(screen.getByLabelText(/^Password/, { selector: "input" }), { target: { value: PASSWORD } });
  fireEvent.change(screen.getByLabelText(/^Confirm password/), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: /^Create wallet/ }));
  expect((await screen.findByRole("alert")).textContent).toBe("This password cannot be used.");
  expect(onFinish).not.toHaveBeenCalled();
});

const wallet: Pick<WalletReference, "id" | "name" | "index" | "address"> = { id: "wallet", name: "Savings", index: 0, address: "tice1qexample" };
const view = () => <ShowPhraseFlow profileId="profile" wallet={wallet} network={NETWORK} onExit={() => {}} />;
const shownWords = () => [...document.querySelectorAll(".phrase-word")].map(word => word.textContent ?? "");

test("the backup shows the words the plugin gives back, behind the password, for the saved address", async () => {
  fake.show.mockResolvedValue(WORDS.split(" "));
  render(view());
  fireEvent.change(await screen.findByLabelText<HTMLInputElement>(/^Password of Savings/), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Show recovery phrase" }));
  fireEvent.click(await screen.findByRole("button", { name: "Reveal recovery phrase" }));
  await waitFor(() => expect(shownWords()).toHaveLength(24));
  expect(shownWords().join(" ")).toBe(WORDS);
  const [profile, keystore, password, place] = fake.show.mock.calls[0];
  expect(JSON.parse(profile).backend).toBe("iceroot");
  expect(keystore).toBe("irks:abcd");
  expect(password).toBe(PASSWORD);
  expect(place).toEqual({ index: 0, address: "tice1qexample" });
  expect(fake.legacyOpen).not.toHaveBeenCalled();
});

test("the backup shows the plugin's sentence for a wrong password and no word", async () => {
  fake.show.mockRejectedValue(new PqError("WrongPasswordOrCorrupt", "The password is wrong, or this keystore is damaged."));
  render(view());
  fireEvent.change(await screen.findByLabelText<HTMLInputElement>(/^Password of Savings/), { target: { value: "not the password!" } });
  fireEvent.click(screen.getByRole("button", { name: "Show recovery phrase" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The password is wrong, or this keystore is damaged.");
  expect(shownWords()).toEqual([]);
});

test("a lock while the plugin answers shows no word", async () => {
  let answer!: (words: readonly string[]) => void;
  fake.show.mockImplementation(() => new Promise<readonly string[]>(resolve => { answer = resolve; }));
  render(view());
  fireEvent.change(await screen.findByLabelText<HTMLInputElement>(/^Password of Savings/), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Show recovery phrase" }));
  await waitFor(() => expect(fake.show).toHaveBeenCalledOnce());
  keys.lockAll();
  answer(WORDS.split(" "));
  await waitFor(() => expect(screen.queryByText("Opening the keystore…")).toBeNull());
  expect(shownWords()).toEqual([]);
});
