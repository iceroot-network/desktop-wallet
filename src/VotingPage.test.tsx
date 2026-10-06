// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic, NodeUnavailable, type Draft, type Network, type ValidatorInfo } from "@iceroot-network/sdk";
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
// Each registration draft the page builds, unchanged, so a test can compare the review with it.
const registrations = vi.hoisted(() => ({ built: [] as Draft[] }));
vi.mock("./session", async original => {
  const session = await original<typeof import("./session")>();
  return { ...session, prepareRegistration: async (...args: Parameters<typeof session.prepareRegistration>) => {
    const draft = await session.prepareRegistration(...args);
    registrations.built.push(draft);
    return draft;
  } };
});

let net: Network;
let validators: ValidatorInfo[];
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  validators = [...(await loadWalletData(net, [])).validators];
});
afterEach(() => { cleanup(); lockAll(); vi.clearAllMocks(); });

async function setup() {
  snapshot.read.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, validators));
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const wallet: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  const data: WalletData = await loadWalletData(net, [wallet]);
  const onSelection = vi.fn(async () => {});
  registrations.built.length = 0;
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

test("a wallet that does not vote is offered registration, and its review shows exactly the draft it signs, from the wallet's full address", async () => {
  const { address } = await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Register as a validator" }));
  fireEvent.change(screen.getByLabelText(/^Validator name/), { target: { value: "newcomer" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const signed = await screen.findByRole("list", { name: "What you sign" });

  expect(registrations.built).toHaveLength(1);
  const [draft] = registrations.built;
  expect(within(signed).getAllByRole("listitem").map(item => item.textContent)).toEqual([...draft.summary.lines]);
  expect(draft.summary.from).toBe(address);
  expect(screen.getByText("From", { selector: "dt" }).closest("div")?.querySelector("dd code")?.textContent).toBe(address);
});
