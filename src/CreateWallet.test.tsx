// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CreateWalletFlow } from "./CreateWallet";
import { deriveAccount } from "./keys";
import { defaultNetwork, offlineProfile } from "./network";
import type { WalletReference } from "./storage";

beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Fills in the name and the acknowledgement, and returns the phrase the backup step shows. */
async function reachBackup(): Promise<string[]> {
  const next = await screen.findByRole("button", { name: /^Continue/ });
  fireEvent.change(screen.getByLabelText("Wallet name"), { target: { value: "Savings" } });
  fireEvent.click(screen.getByLabelText(/cannot recover this wallet/));
  fireEvent.click(next);
  return within(screen.getByRole("list", { name: "Recovery phrase" })).getAllByRole("listitem").map(item => item.querySelector(".phrase-word")?.textContent ?? "");
}

/** The positions (1-based) the verify step leaves empty, in order. */
function openSlots(): number[] {
  return [...document.querySelectorAll(".verify-open .phrase-index")].map(slot => Number(slot.textContent));
}

test("creates the first wallet from a new SDK phrase and saves only its public fields", async () => {
  const onFinish = vi.fn(async (_wallet: WalletReference) => {});
  render(<CreateWalletFlow theme="dark" network={defaultNetwork} onFinish={onFinish} onExit={() => {}} />);
  const words = await reachBackup();
  expect(words).toHaveLength(24);
  expect(screen.queryByText("Sample")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /written it down/ }));

  const bank = screen.getByRole("group", { name: "Word bank" });
  const slots = openSlots();
  expect(slots).toHaveLength(3);
  // The bank is in alphabetical order, so its order gives nothing away.
  const offered = within(bank).getAllByRole("button").map(button => button.textContent ?? "");
  expect(offered).toEqual([...offered].sort());
  for (const slot of slots) fireEvent.click(within(bank).getByRole("button", { name: words[slot - 1] }));
  fireEvent.click(screen.getByRole("button", { name: /Verify phrase/ }));
  await vi.waitFor(() => expect(onFinish).toHaveBeenCalledOnce());

  const wallet = onFinish.mock.calls[0][0];
  const expected = deriveAccount(await offlineProfile(defaultNetwork), words.join(" "), { index: 0 });
  expect(wallet).toMatchObject({ kind: "phrase", name: "Savings", index: 0, address: expected.address, publicKey: expected.publicKey });
  expected.release();
  expect(Object.keys(wallet).sort()).toEqual(["address", "createdAt", "id", "index", "kind", "name", "publicKey"]);
  expect(JSON.stringify(wallet)).not.toContain(words.slice(0, 2).join(" "));
});

test("refuses words in the wrong places and saves nothing", async () => {
  const onFinish = vi.fn(async (_wallet: WalletReference) => {});
  render(<CreateWalletFlow theme="dark" network={defaultNetwork} onFinish={onFinish} onExit={() => {}} />);
  const words = await reachBackup();
  fireEvent.click(screen.getByRole("button", { name: /written it down/ }));

  const bank = screen.getByRole("group", { name: "Word bank" });
  const right = new Set(openSlots().map(slot => words[slot - 1]));
  const decoys = within(bank).getAllByRole("button").map(button => button.textContent ?? "").filter(word => !right.has(word));
  for (const word of decoys) fireEvent.click(within(bank).getByRole("button", { name: word }));
  fireEvent.click(screen.getByRole("button", { name: /Verify phrase/ }));
  await screen.findByText(/aren’t in the right place/);
  expect(onFinish).not.toHaveBeenCalled();
});
