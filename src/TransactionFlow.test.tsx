// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Mnemonic, NodeUnavailable, type Network } from "@iceroot-network/sdk";
import { TransactionFlow } from "./TransactionFlow";
import { accountFor, lockAll, openNewWallet, sealNewWallet } from "./keys";
import { identityChecked, readWallets } from "./lifecycle";
import { askedOnLock } from "./onLock";
import { prepareResignation, prepareVote, reviewDraft, type Sender } from "./session";
import type { WalletReference } from "./storage";
import { recordedNetwork, type SubmitAnswer } from "./test/replay";

// The wallet's stored keystore: none unless a test gives one.
const stores = vi.hoisted(() => ({ load: vi.fn(async (_profile: string, _wallet: string): Promise<string | null> => null) }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), loadKeystore: stores.load }));

// The paint before a keystore opens; a test can hold it to lock the wallets meanwhile.
const paint = vi.hoisted(() => ({ hold: null as Promise<void> | null }));
vi.mock("./afterPaint", () => ({ afterPaint: () => paint.hold ?? Promise.resolve() }));

// Whether the inactivity lock was asked to keep the screen at the moment each signed transaction
// went to the network; `send` itself is the real one.
const sending = vi.hoisted(() => ({ keepAsked: [] as boolean[] }));
vi.mock("./session", async original => {
  const session = await original<typeof import("./session")>();
  const { askedOnLock } = await import("./onLock");
  return { ...session, send: (...args: Parameters<typeof session.send>) => { sending.keepAsked.push(askedOnLock("keep")); return session.send(...args); } };
});

afterEach(() => { cleanup(); lockAll(); vi.restoreAllMocks(); stores.load.mockReset(); stores.load.mockResolvedValue(null); paint.hold = null; sending.keepAsked = []; });

const PASSWORD = "correct horse battery";

// Nothing is mocked: the replayed node accepts or refuses the submission, and the accepted
// transaction is found in a block as the devnet answered.
async function setup(submit: SubmitAnswer = "accepted") {
  const { net, requests } = await recordedNetwork({ submit });
  const phrase = Mnemonic.generate();
  const account = openNewWallet(net, "wallet", phrase, { index: 0 });
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  // A withdrawal: the smallest vote draft there is.
  const build = vi.fn((from: Sender) => prepareVote(net, from, []));
  const confirmed = vi.fn();
  const view = (network: Network = net) => <TransactionFlow title="Vote" net={network} profileId="profile" wallet={wallet} build={build} onConfirmed={confirmed} onExit={() => {}}>Withdraw the vote</TransactionFlow>;
  return { net, requests, phrase, account, wallet, build, confirmed, view };
}

const submissions = (requests: string[]) => requests.filter(request => request === "POST /transactions").length;

test("builds from the public key, shows the draft for review before anything is signed, then the block", async () => {
  const { account, requests, build, confirmed, view } = await setup();
  render(view());
  expect(screen.queryByRole("button", { name: "Sign and submit" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));

  const sign = await screen.findByRole("button", { name: "Sign and submit" });
  expect(build).toHaveBeenCalledExactlyOnceWith(account.publicKey);
  expect(submissions(requests)).toBe(0);
  expect(screen.getByText("Fee")).toBeTruthy();
  // Built on the connection: the fee is the floor of the connected network's rules.
  expect(screen.getByText("The minimum fee under the connected network's rules.")).toBeTruthy();
  expect(screen.getByRole("list", { name: "What you sign" }).children.length).toBeGreaterThan(0);

  fireEvent.click(sign);
  await screen.findByText(/^Confirmed in block \d+\. Not final: this network has no finality\.$/);
  expect(submissions(requests)).toBe(1);
  expect(confirmed).toHaveBeenCalledTimes(1);
});

test("asks the inactivity lock to keep its screen from the submission until the outcome is left", async () => {
  const { view } = await setup();
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const sign = await screen.findByRole("button", { name: "Sign and submit" });
  expect(askedOnLock("keep")).toBe(false);
  fireEvent.click(sign);
  await screen.findByText(/^Confirmed in block/);
  expect(askedOnLock("keep")).toBe(true);
  cleanup();
  expect(askedOnLock("keep")).toBe(false);

  // A taken nonce sent nothing: the new review is not kept.
  const nonce = await setup("nonce");
  render(nonce.view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/This is a new draft: review it again/);
  expect(askedOnLock("keep")).toBe(false);
});

test("asks the inactivity lock to close it again once the holder leaves a refused or failed submission", async () => {
  const { net, view } = await setup();
  const submitting = vi.spyOn(net, "submit").mockImplementationOnce(async signed => ({ id: signed.id, status: "rejected", reason: "other", nodeCode: "ERR_REFUSED", message: "refused" }));
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  const back = await screen.findByRole("button", { name: "Back to details" });
  expect(askedOnLock("keep")).toBe(true);
  fireEvent.click(back);
  expect(askedOnLock("close")).toBe(true);
  expect(askedOnLock("keep")).toBe(false);

  // A submission that failed may have reached the network: its screen is kept until the holder
  // prepares the transaction again.
  submitting.mockRejectedValueOnce(new NodeUnavailable("no relay answered"));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/Check the history before sending it again\.$/);
  expect(askedOnLock("keep")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect(askedOnLock("close")).toBe(true);
  expect(askedOnLock("keep")).toBe(false);
  await screen.findByRole("button", { name: "Sign and submit" });
});

test("a flow closed while its submission waits asks the inactivity lock nothing once the node answers", async () => {
  const { net, build, view } = await setup("nonce");
  const submit = net.submit.bind(net);
  let answer!: () => void;
  const held = new Promise<void>(resolve => { answer = resolve; });
  const submitting = vi.spyOn(net, "submit").mockImplementation(async signed => { await held; return submit(signed); });
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await vi.waitFor(() => expect(submitting).toHaveBeenCalled());

  // The holder leaves the flow while the node has not answered yet; its answer is a taken nonce.
  cleanup();
  answer();
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(2));
  expect(askedOnLock("close")).toBe(false);
  expect(askedOnLock("keep")).toBe(false);
});

test("a taken nonce builds the draft again and asks for a new review", async () => {
  const { requests, build, confirmed, view } = await setup("nonce");
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));

  await screen.findByText(/This is a new draft: review it again/);
  expect(build).toHaveBeenCalledTimes(2);
  expect(submissions(requests)).toBe(1);
  expect(confirmed).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Sign and submit" })).toBeTruthy();
});

test("reviews with the key locked, asks for the phrase only to sign, and refuses another wallet's phrase", async () => {
  const { phrase, requests, build, view } = await setup();
  lockAll();
  render(view());
  // Building needs no key, so no phrase is asked before the review.
  expect(screen.queryByLabelText(/^Recovery phrase of Wallet/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("list", { name: "What you sign" });
  expect(build).toHaveBeenCalledTimes(1);
  expect(accountFor("wallet")).toBeUndefined();

  const field = await screen.findByLabelText(/^Recovery phrase of Wallet/);
  expect(screen.queryByLabelText(/^Password of Wallet/)).toBeNull();
  fireEvent.change(field, { target: { value: Mnemonic.generate() } });
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText("This recovery phrase belongs to another wallet.");
  expect(submissions(requests)).toBe(0);

  fireEvent.change(field, { target: { value: phrase } });
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^Confirmed in block/);
  // The key is open for the session now.
  expect(accountFor("wallet")).toBeDefined();
  expect(submissions(requests)).toBe(1);
});

test("two quick clicks on 'Sign and submit' submit the transaction once", async () => {
  const { requests, view } = await setup();
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const sign = await screen.findByRole("button", { name: "Sign and submit" });
  fireEvent.click(sign);
  fireEvent.click(sign);
  await screen.findByText(/^Confirmed in block/);
  expect(submissions(requests)).toBe(1);
});

test("shows a fee read without the network as an amount, never as the network's minimum", async () => {
  const { net, wallet } = await setup();
  // A draft that travelled as bytes and was read with the profile alone, as a sandbox page reads it.
  const build = vi.fn(async (from: Sender) => reviewDraft(net.profile, (await prepareVote(net, from, [])).serialize()));
  render(<TransactionFlow title="Vote" net={net} profileId="profile" wallet={wallet} build={build} onConfirmed={() => {}} onExit={() => {}}>Withdraw the vote</TransactionFlow>);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and submit" });
  expect(screen.getByText("Not checked against the network's rules here: this is the amount the transaction pays.")).toBeTruthy();
  expect(screen.queryByText(/minimum/i)).toBeNull();
});

test("a locked wallet with a keystore asks for its password after the review, refuses a wrong one, and signs with the right one", async () => {
  const { net, phrase, requests, view } = await setup();
  const { keystore } = sealNewWallet(net, phrase, PASSWORD);
  lockAll();
  stores.load.mockResolvedValue(keystore);
  render(view());
  expect(screen.queryByLabelText(/^Password of Wallet/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("list", { name: "What you sign" });

  const field = await screen.findByLabelText<HTMLInputElement>(/^Password of Wallet/);
  expect(screen.queryByLabelText(/^Recovery phrase of Wallet/)).toBeNull();
  fireEvent.change(field, { target: { value: "not the password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText("Wrong password.");
  expect(submissions(requests)).toBe(0);
  expect(field.value).toBe("");
  expect(accountFor("wallet")).toBeUndefined();

  fireEvent.change(field, { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^Confirmed in block/);
  expect(accountFor("wallet")).toBeDefined();
  expect(submissions(requests)).toBe(1);
  expect(stores.load).toHaveBeenCalledWith("profile", "wallet");
});

test("another wallet's keystore is refused by the saved address, and nothing is submitted", async () => {
  const { net, requests, view } = await setup();
  const { keystore } = sealNewWallet(net, Mnemonic.generate(), PASSWORD);
  lockAll();
  stores.load.mockResolvedValue(keystore);
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.change(await screen.findByLabelText(/^Password of Wallet/), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText("This keystore belongs to another wallet.");
  expect(submissions(requests)).toBe(0);
  expect(accountFor("wallet")).toBeUndefined();
});

test("a keystore wallet still opens with its recovery phrase when the holder asks", async () => {
  const { net, phrase, requests, view } = await setup();
  const { keystore } = sealNewWallet(net, phrase, PASSWORD);
  lockAll();
  stores.load.mockResolvedValue(keystore);
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Use the recovery phrase instead" }));
  fireEvent.change(screen.getByLabelText(/^Recovery phrase of Wallet/), { target: { value: phrase } });
  expect(screen.queryByLabelText(/^Password of Wallet/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^Confirmed in block/);
  expect(submissions(requests)).toBe(1);
});

test("a lock while the password waits for the paint opens no key and submits nothing", async () => {
  const { net, phrase, requests, view } = await setup();
  const { keystore } = sealNewWallet(net, phrase, PASSWORD);
  lockAll();
  stores.load.mockResolvedValue(keystore);
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.change(await screen.findByLabelText(/^Password of Wallet/), { target: { value: PASSWORD } });
  let painted!: () => void;
  paint.hold = new Promise(resolve => { painted = resolve; });
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText("Opening the wallet…");

  lockAll();
  painted();
  await screen.findByText("The wallets locked before the key opened. Nothing was signed.");
  expect(accountFor("wallet")).toBeUndefined();
  expect(submissions(requests)).toBe(0);
});

/**
 * Reviews with the key locked behind a keystore, types its password and clicks "Sign and submit"
 * while the paint before the key opens is held; `painted` lets it go on.
 */
async function signAtHeldPaint() {
  const context = await setup();
  const { keystore } = sealNewWallet(context.net, context.phrase, PASSWORD);
  lockAll();
  stores.load.mockResolvedValue(keystore);
  const submitting = vi.spyOn(context.net, "submit");
  render(context.view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.change(await screen.findByLabelText(/^Password of Wallet/), { target: { value: PASSWORD } });
  let painted!: () => void;
  paint.hold = new Promise(resolve => { painted = resolve; });
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText("Opening the wallet…");
  return { ...context, submitting, painted };
}

/** Lets a step that went on finish what it runs without waiting for the network. */
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

test("a key opened from a keystore after the paint asks the lock to keep the screen before the transaction goes to the network", async () => {
  const { painted } = await signAtHeldPaint();
  expect(askedOnLock("keep")).toBe(false);
  painted();
  await screen.findByText(/^Confirmed in block/);
  // Asked as `send` was called, before any render: a lock between the two finds it submitted.
  expect(sending.keepAsked).toEqual([true]);
});

test("a flow closed while the password waits for the paint opens no key and signs nothing", async () => {
  const { requests, submitting, painted } = await signAtHeldPaint();
  cleanup();
  painted();
  await settle();
  expect(accountFor("wallet")).toBeUndefined();
  expect(submitting).not.toHaveBeenCalled();
  expect(submissions(requests)).toBe(0);
});

test("a failed read while the password waits for the paint leaves nothing signed through the unchecked connection", async () => {
  const { net, requests, submitting, painted } = await signAtHeldPaint();
  vi.spyOn(net, "refresh").mockRejectedValueOnce(new NodeUnavailable("no relay answered"));
  await expect(readWallets(net, [])).rejects.toThrow(NodeUnavailable);
  expect(identityChecked(net)).toBe(false);
  painted();
  await settle();
  expect(submitting).not.toHaveBeenCalled();
  expect(submissions(requests)).toBe(0);
});

test("an unreadable keystore falls back to the recovery phrase and says why", async () => {
  const { view } = await setup();
  lockAll();
  stores.load.mockRejectedValue(new Error("The stored keystore could not be read."));
  render(view());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("The stored keystore could not be read. Its recovery phrase still opens it.");
  expect(screen.getByLabelText(/^Recovery phrase of Wallet/)).toBeTruthy();
  expect(screen.queryByLabelText(/^Password of Wallet/)).toBeNull();
});

test("a refusal for a validator not seen running is worded for the operation that was sent", async () => {
  const cases = [
    { operation: "vote", sentence: /^A validator named in this vote stopped running/ },
    { operation: "revoke", sentence: /^The network has not seen this validator running/ },
  ] as const;
  for (const { operation, sentence } of cases) {
    cleanup();
    const { net, wallet } = await setup();
    // The node's refusal of a vote or a revoke for a validator it has not attested online.
    vi.spyOn(net, "submit").mockImplementation(async signed => ({ id: signed.id, status: "rejected", reason: "other", nodeCode: "ERR_OFFLINE", message: "validator is offline" }));
    const build = (from: Sender) => operation === "vote" ? prepareVote(net, from, []) : prepareResignation(net, from, "revoke");
    render(<TransactionFlow title="Operation" net={net} profileId="profile" wallet={wallet} build={build} onConfirmed={() => {}} onExit={() => {}}>Operation</TransactionFlow>);
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
    await screen.findByText(sentence);
    expect(screen.getAllByText(/stopped running|not seen this validator running/)).toHaveLength(1);
  }
});

test("the chain's own refusal of a vote for a validator it has not seen running gets the vote's sentence too", async () => {
  // The replayed node refuses the vote as the chain's pool does: ERR_APPLY with "<transaction> cannot
  // be applied: genesis_1 is not operating a node on the network", not ERR_OFFLINE.
  const { net, wallet, requests } = await setup("offline");
  const build = (from: Sender) => prepareVote(net, from, [{ validator: "genesis_1", basisPoints: 10_000 }]);
  render(<TransactionFlow title="Vote" net={net} profileId="profile" wallet={wallet} build={build} onConfirmed={() => {}} onExit={() => {}}>Vote</TransactionFlow>);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^A validator named in this vote stopped running/);
  // The node's own words show above it.
  expect(screen.getByText(/^The network refused the transaction \(invalid\)\. The node said: ERR_APPLY, ".* is not operating a node on the network"$/)).toBeTruthy();
  expect(submissions(requests)).toBe(1);
});
