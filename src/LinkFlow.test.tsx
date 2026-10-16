// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Link, Mnemonic } from "@iceroot-network/sdk";
import { LinkFlow } from "./LinkFlow";
import { lockAll, openNewWallet, sealNewWallet } from "./keys";
import { askedOnLock } from "./onLock";
import type { WalletReference } from "./storage";
import type { WalletData } from "./walletData";
import { recordedNetwork } from "./test/replay";

// The wallet's stored keystore: none, so a locked wallet asks for its recovery phrase.
const stores = vi.hoisted(() => ({ load: vi.fn(async (_profile: string, _wallet: string): Promise<string | null> => null) }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), loadKeystore: stores.load }));
vi.mock("./afterPaint", () => ({ afterPaint: () => Promise.resolve() }));

// Whether the inactivity lock was asked to keep the record once each signing step ran to its end,
// read before React renders what the step set; `signLink` itself is the real one.
const signing = vi.hoisted(() => ({ keepAsked: [] as boolean[] }));
vi.mock("./link", async original => {
  const link = await original<typeof import("./link")>();
  const { askedOnLock } = await import("./onLock");
  return { ...link, signLink: (...args: Parameters<typeof link.signLink>) => {
    const record = link.signLink(...args);
    queueMicrotask(() => signing.keepAsked.push(askedOnLock("keep")));
    return record;
  } };
});

afterEach(() => { cleanup(); lockAll(); vi.restoreAllMocks(); stores.load.mockReset(); stores.load.mockResolvedValue(null); signing.keepAsked = []; });

const GITHUB_ID = 9999999001;

async function setup() {
  const { net, requests } = await recordedNetwork();
  const phrase = Mnemonic.generate();
  const account = openNewWallet(net, "wallet", phrase, { index: 0 });
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  const data: WalletData = { wallets: [], unreadable: [], validators: [], height: 1n };
  const exit = vi.fn();
  const view = (selected: WalletReference | null = wallet) => <LinkFlow net={net} data={data} selectedWalletId={selected?.id ?? ""} onSelectWallet={() => {}} profileId="profile" selected={selected} onExit={exit} />;
  const issuedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  const message = Link.build({ githubId: GITHUB_ID, publicKey: account.publicKey, issuedAt }, net);
  // Any request leaves the screen through one of these: the node's transport or the page's fetch.
  const fetched = vi.spyOn(globalThis, "fetch");
  return { net, requests, phrase, account, wallet, view, message, exit, fetched };
}

const paste = (text: string) => fireEvent.change(screen.getByLabelText("Link message"), { target: { value: text } });

test("shows every line of a checked message, signs only after the holder confirms, and shows the record", async () => {
  const { net, account, view, message, requests, fetched } = await setup();
  const before = requests.length;
  const sign = vi.spyOn(Link, "sign");
  render(view());
  expect(screen.getByText("Paste the link or revocation message from the validator portal's link wizard, or open the file it saved. The message is checked against Wallet and this network before anything is signed.").className).toBe("flow-intro");

  paste(message);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  const lines = screen.getByRole("list", { name: "What you sign" });
  expect([...lines.children].map(item => item.textContent)).toEqual(message.split("\n"));

  const button = screen.getByRole("button", { name: "Sign the link" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(sign).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("checkbox", { name: /I read every line, and I want to sign this link\./ }));
  expect(button.disabled).toBe(false);
  fireEvent.click(button);

  const shown = await screen.findByLabelText("Signed record");
  expect(screen.getByText("The signed link record. Give it to the validator portal's link wizard exactly as it is: copy it, or save it as a file.").className).toBe("flow-intro");
  expect(sign).toHaveBeenCalledTimes(1);
  const json = shown.textContent ?? "";
  expect(json).toBe(Link.toJson(Link.fromJson(json)));
  expect(Link.verify(json, net, { address: account.address, publicKey: account.publicKey }, new Date())).toMatchObject({ githubId: GITHUB_ID });
  // No request of any kind: the screen has no website request path and reads nothing from the node.
  expect(requests.length).toBe(before);
  expect(fetched).not.toHaveBeenCalled();
});

test("refuses a message for another wallet with the reason, and never reaches the review", async () => {
  const { net, view } = await setup();
  const other = net.keys.fromPhrase(Mnemonic.generate());
  const forOther = Link.build({ githubId: GITHUB_ID, publicKey: other.publicKey, issuedAt: new Date(Date.now() - 60_000) }, net);
  other.release();
  const sign = vi.spyOn(Link, "sign");
  render(view());

  paste(forOther);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  expect(screen.getByRole("alert").textContent).toMatch(/^Do not sign: this message is for another account, not the selected wallet\./);
  expect(screen.queryByRole("list", { name: "What you sign" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Sign the/ })).toBeNull();
  expect(sign).not.toHaveBeenCalled();
});

test("a watch-only wallet cannot sign", async () => {
  const { view, message, wallet } = await setup();
  render(view({ ...wallet, kind: "watch", publicKey: undefined }));
  paste(message);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  expect(screen.getByRole("alert").textContent).toBe("This wallet has no key to sign with. Select a wallet made from a recovery phrase.");
});

test("opens the message from a file exactly as it is, and a locked key with the wallet's recovery phrase", async () => {
  const { view, message, phrase } = await setup();
  lockAll();
  render(view());

  // A file with a trailing line break is refused with why: nothing is trimmed.
  const input = screen.getByLabelText("Or open the message file");
  fireEvent.change(input, { target: { files: [new File([`${message}\n`], "link.txt", { type: "text/plain" })] } });
  await waitFor(() => expect((screen.getByLabelText("Link message") as HTMLTextAreaElement).value).toBe(`${message}\n`));
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  expect(screen.getByRole("alert").textContent).toMatch(/ends with an extra line break/);

  fireEvent.change(input, { target: { files: [new File([message], "link.txt", { type: "text/plain" })] } });
  await waitFor(() => expect((screen.getByLabelText("Link message") as HTMLTextAreaElement).value).toBe(message));
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));

  // Another wallet's phrase is refused; the wallet's own opens the key and signs.
  const field = await screen.findByLabelText(/^Recovery phrase of Wallet/);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.change(field, { target: { value: Mnemonic.generate() } });
  fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
  await screen.findByText("This recovery phrase belongs to another wallet.");
  fireEvent.change(screen.getByLabelText(/^Recovery phrase of Wallet/), { target: { value: phrase } });
  fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
  await screen.findByLabelText("Signed record");
});

test("saves the record's exact bytes as a file", async () => {
  const { view, message } = await setup();
  const blobs: Blob[] = [];
  const createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return "blob:record"; });
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toMatch(/^iceroot-account-link-9999999001-\d{8}T\d{6}Z\.json$/);
  });
  render(view());
  paste(message);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
  const shown = await screen.findByLabelText("Signed record");

  fireEvent.click(screen.getByRole("button", { name: "Save the record" }));
  expect(click).toHaveBeenCalledTimes(1);
  expect(await blobs[0].text()).toBe(shown.textContent);
});

test("signs a revocation, and checks the message again when the holder signs", async () => {
  const { net, account, view } = await setup();
  const now = Math.floor(Date.now() / 1000) * 1000;
  const revocation = Link.buildRevocation({ githubId: GITHUB_ID, publicKey: account.publicKey, issuedAt: new Date(now - 60_000), endsLinkIssuedAt: new Date(now - 3_600_000) }, net);
  render(view());
  paste(revocation);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  expect(screen.getByRole("list", { name: "What you sign" }).children).toHaveLength(10);
  expect(screen.getByText("Ends the link issued at")).toBeTruthy();

  // The clock has moved back past the issue time by the time the holder signs: checked again, refused.
  const sign = vi.spyOn(Link, "sign");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now - 3_000_000);
  fireEvent.click(screen.getByRole("checkbox", { name: /sign this revocation/ }));
  fireEvent.click(screen.getByRole("button", { name: "Sign the revocation" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/^Do not sign: the issue time is ahead of this computer's clock/);
  // Refused before the key is asked to sign, and back at the message.
  expect(sign).not.toHaveBeenCalled();
  expect(screen.queryByRole("list", { name: "What you sign" })).toBeNull();
  vi.useRealTimers();
});

test("a refusal at signing time clears the confirmation: the next review asks again", async () => {
  const { view, message } = await setup();
  const now = Date.now();
  render(view());
  paste(message);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /sign this link/ }));

  // The clock moves back past the issue time: refused at signing, back at the message.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now - 3_600_000);
  fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
  await screen.findByText(/^Do not sign: the issue time is ahead of this computer's clock/);
  vi.useRealTimers();

  // Checked again once the clock is right: the holder confirms this review anew.
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  expect((screen.getByRole("checkbox", { name: /sign this link/ }) as HTMLInputElement).checked).toBe(false);
  expect((screen.getByRole("button", { name: "Sign the link" }) as HTMLButtonElement).disabled).toBe(true);
});

test("keeps the saved file's address until the download has started", async () => {
  const { view, message } = await setup();
  const revokeObjectURL = vi.fn();
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:record"), revokeObjectURL });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(view());
  paste(message);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
  await screen.findByLabelText("Signed record");

  // Revoked at once, the address can be gone before the webview reads it (WebKit), and no file is saved.
  fireEvent.click(screen.getByRole("button", { name: "Save the record" }));
  expect(revokeObjectURL).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:record"), { timeout: 3000 });
});

test("copies the record's exact bytes", async () => {
  const { view, message } = await setup();
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  render(view());
  paste(message);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
  const shown = await screen.findByLabelText("Signed record");

  fireEvent.click(screen.getByRole("button", { name: "Copy the record" }));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(shown.textContent);
  expect(Link.toJson(Link.fromJson(writeText.mock.calls[0][0]))).toBe(writeText.mock.calls[0][0]);
  await screen.findByText("Record copied");
});

test("asks the inactivity lock to close it until the link is signed, and then to keep the record", async () => {
  const { view, message } = await setup();
  render(view());
  expect(askedOnLock("close")).toBe(true);
  paste(message);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  expect(askedOnLock("close")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /I read every line, and I want to sign this link\./ }));
  fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
  await screen.findByLabelText("Signed record");
  expect(askedOnLock("close")).toBe(false);
  expect(askedOnLock("keep")).toBe(true);
  cleanup();
  expect(askedOnLock("keep")).toBe(false);
});

test("a link signed with a key opened from a keystore asks the lock to keep the record before it renders", async () => {
  const { net, phrase, view, message } = await setup();
  const { keystore } = sealNewWallet(net, phrase, "correct horse battery");
  lockAll();
  stores.load.mockResolvedValue(keystore);
  render(view());
  paste(message);
  fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
  fireEvent.change(await screen.findByLabelText(/^Password of Wallet/), { target: { value: "correct horse battery" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I read every line, and I want to sign this link\./ }));
  fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
  await screen.findByLabelText("Signed record");
  // The key opened after the paint, so React rendered the record only after the step ended: the
  // lock was asked before that render.
  expect(signing.keepAsked).toEqual([true]);
});
