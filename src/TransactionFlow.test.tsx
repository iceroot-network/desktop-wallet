// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Mnemonic, type Network } from "@iceroot-network/sdk";
import { TransactionFlow } from "./TransactionFlow";
import { accountFor, lockAll, openNewWallet } from "./keys";
import { prepareVote, reviewDraft, type Sender } from "./session";
import type { WalletReference } from "./storage";
import { recordedNetwork, type SubmitAnswer } from "./test/replay";

afterEach(() => { cleanup(); lockAll(); vi.restoreAllMocks(); });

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
  const view = (network: Network = net) => <TransactionFlow title="Vote" net={network} wallet={wallet} build={build} onConfirmed={confirmed} onExit={() => {}}>Withdraw the vote</TransactionFlow>;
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

  const field = screen.getByLabelText(/^Recovery phrase of Wallet/);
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
  render(<TransactionFlow title="Vote" net={net} wallet={wallet} build={build} onConfirmed={() => {}} onExit={() => {}}>Withdraw the vote</TransactionFlow>);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and submit" });
  expect(screen.getByText("Not checked against the network's rules here: this is the amount the transaction pays.")).toBeTruthy();
  expect(screen.queryByText(/minimum/i)).toBeNull();
});
