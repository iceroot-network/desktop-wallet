// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Mnemonic, type Account, type Network, type TxWaitResult } from "@iceroot-network/sdk";
import { TransactionFlow } from "./TransactionFlow";
import { accountFor, lockAll, openNewWallet } from "./keys";
import { prepareVote } from "./session";
import type { WalletReference } from "./storage";
import { recordedNetwork, type SubmitAnswer } from "./test/replay";

afterEach(() => { cleanup(); lockAll(); vi.restoreAllMocks(); });

async function setup(submit: SubmitAnswer = "accepted") {
  const { net, requests } = await recordedNetwork({ submit });
  vi.spyOn(net.transactions, "wait").mockImplementation(async id => ({ state: "confirmed", id, confirmations: 1n, record: { block: { height: 42n } } }) as unknown as TxWaitResult);
  const phrase = Mnemonic.generate();
  const account = openNewWallet(net, "wallet", phrase, { index: 0 });
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, index: 0, createdAt: "2026-01-01" };
  // A withdrawal: the smallest vote draft there is.
  const build = vi.fn((sender: Account) => prepareVote(net, sender, []));
  const confirmed = vi.fn();
  const view = (network: Network = net) => <TransactionFlow title="Vote" net={network} wallet={wallet} build={build} onConfirmed={confirmed} onExit={() => {}}>Withdraw the vote</TransactionFlow>;
  return { net, requests, phrase, account, wallet, build, confirmed, view };
}

const submissions = (requests: string[]) => requests.filter(request => request === "POST /transactions").length;

test("shows the draft for review before anything is signed, then the block", async () => {
  const { requests, build, confirmed, view } = await setup();
  render(view());
  expect(screen.queryByRole("button", { name: "Sign and submit" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));

  const sign = await screen.findByRole("button", { name: "Sign and submit" });
  expect(build).toHaveBeenCalledTimes(1);
  expect(submissions(requests)).toBe(0);
  expect(screen.getByText("Fee")).toBeTruthy();
  expect(screen.getByRole("list", { name: "What you sign" }).children.length).toBeGreaterThan(0);

  fireEvent.click(sign);
  await screen.findByText("Confirmed in block 42. Not final: this network has no finality.");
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

test("asks for the phrase when the key is locked, and refuses another wallet's phrase", async () => {
  const { phrase, build, view } = await setup();
  lockAll();
  render(view());
  const field = screen.getByLabelText(/^Recovery phrase of Wallet/);
  fireEvent.change(field, { target: { value: Mnemonic.generate() } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("This recovery phrase belongs to another wallet.");
  expect(build).not.toHaveBeenCalled();

  fireEvent.change(field, { target: { value: phrase } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and submit" });
  // The key is open for the session now: going back to the details asks for no phrase.
  expect(accountFor("wallet")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  expect(screen.queryByLabelText(/^Recovery phrase of Wallet/)).toBeNull();
});
