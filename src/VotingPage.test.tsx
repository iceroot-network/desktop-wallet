// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic, NodeUnavailable, type Network, type ValidatorInfo } from "@iceroot-network/sdk";
import { VoteSnapshot } from "@iceroot-network/sdk/vote";
import { WalletVoting } from "./VotingPage";
import { lockAll, openNewWallet } from "./keys";
import { readWallets } from "./lifecycle";
import { loadWalletData, type WalletData } from "./walletData";
import type { WalletReference } from "./storage";
import { recordedNetwork } from "./test/replay";

// `readSnapshot` (VoteSnapshot.fromNode) looks up each validator's first block, which the
// recording does not hold; the snapshot of the recorded validator list stands in for it.
const snapshot = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./voteModes", async original => ({ ...await original<typeof import("./voteModes")>(), readSnapshot: snapshot.read }));

let net: Network;
let validators: ValidatorInfo[];
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  validators = [...(await loadWalletData(net, [])).validators];
});
afterEach(() => { cleanup(); lockAll(); vi.clearAllMocks(); });

/** Renders Voting for a new wallet from a recovery phrase, with its read data changed by `change` when given. */
async function setup(change: (data: WalletData) => WalletData = data => data) {
  snapshot.read.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, validators));
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  const data: WalletData = change(await loadWalletData(net, [wallet]));
  const onSelection = vi.fn(async () => {});
  render(<WalletVoting net={net} data={data} profileId="profile" selectedWalletId="wallet" onSelectWallet={() => {}} selected={wallet} onChanged={async () => {}} onSelection={onSelection} />);
  return { onSelection, address: account.address };
}

/** The validators of the picks on the review screen, in order. */
const picks = () => within(screen.getByRole("list", { name: "Picks" })).getAllByRole("listitem").filter(item => item.parentElement?.getAttribute("aria-label") === "Picks").map(item => item.querySelector("strong")?.textContent);

test("a Diversity vote shows every pick with its reasons, and 'Draw again' builds a new draft", async () => {
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  // Diversity is the default mode, with the fewest picks the rules and the library allow.
  expect((screen.getByRole("radio", { name: /^Diversity/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));

  await screen.findByText("Diversity: 20 validators");
  const first = picks();
  expect(first).toHaveLength(20);
  expect(screen.getAllByRole("list", { name: /^Why / }).every(list => list.children.length > 0)).toBe(true);
  // The draft on screen names exactly the picks shown.
  const signed = within(screen.getByRole("list", { name: "What you sign" })).getAllByRole("listitem").map(item => item.textContent ?? "");
  expect(first.every(name => signed.some(line => line.includes(name!)))).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Draw again" }));
  await vi.waitFor(() => expect(picks()).not.toEqual(first));
  expect(picks()).toHaveLength(20);
  expect(snapshot.read).toHaveBeenCalledTimes(1);
});

test("keeps the selection of the confirmed vote", async () => {
  const { onSelection } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const shown = await screen.findByText("Diversity: 20 validators").then(() => picks());
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^Confirmed in block/);
  expect(onSelection).toHaveBeenCalledTimes(1);
  const [walletId, kept] = onSelection.mock.calls[0] as unknown as [string, string];
  expect(walletId).toBe("wallet");
  expect((JSON.parse(kept) as { entries: { validator: string }[] }).entries.map(entry => entry.validator)).toEqual(shown);
});

test("a vote's result left while a failed read waits for the identity check reads the validators no more", async () => {
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("Diversity: 20 validators");
  fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^Confirmed in block/);
  // A read fails: the connection's identity is unchecked until a read checks it again.
  const refresh = vi.spyOn(net, "refresh").mockRejectedValueOnce(new NodeUnavailable("no relay answered"));
  try {
    await expect(readWallets(net, [])).rejects.toBeInstanceOf(NodeUnavailable);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByRole("button", { name: "Read validators again" });
    expect(snapshot.read).toHaveBeenCalledTimes(1);
  } finally {
    refresh.mockRestore();
    // Checked again, for the tests that follow.
    await readWallets(net, []);
  }
});

test("Voting offers no validator action, also to a validator's wallet", async () => {
  const actions = [/^Register as a validator$/, /^Resign for/, /^Revoke the resignation$/];
  // A wallet that does not vote and is no validator.
  await setup();
  await screen.findByRole("button", { name: "Choose a vote" });
  for (const name of actions) expect(screen.queryByRole("button", { name })).toBeNull();
  cleanup(); lockAll();

  // The account as the first listed validator, under its own address, active.
  const [first] = validators;
  await setup(data => ({ ...data, wallets: data.wallets.map(view => ({ ...view, info: { ...view.info, validatorName: first.name } })),
    validators: data.validators.map(each => each.name === first.name ? { ...each, address: data.wallets[0].info.address, status: "active" as const } : each) }));
  await screen.findByRole("button", { name: "Choose a vote" });
  for (const name of actions) expect(screen.queryByRole("button", { name })).toBeNull();
});
