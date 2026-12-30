// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { heartwoodOf } from "./heartwoodNetwork";
import { RecipientSession } from "./recipientNames";
import { WalletActionFlow, type WalletAction, type WalletChange } from "./WalletFlows";
import { lockAll } from "./keys";
import { askedOnLock } from "./onLock";
import { recordedAddresses, recordedNetwork } from "./test/replay";

afterEach(() => { cleanup(); lockAll(); });

/** The wallet-opening props every render needs: a wallet with a key is made by CreateWallet.tsx, not here. */
const noWallet = () => {};

test.each(["edit", "replace", "add", "restore", "legacy"] as const)(
  "contact metadata preserves an untouched destination (%s)", async mode => {
    const [first, second] = recordedAddresses();
    const { net, requests } = await recordedNetwork();
    const config = heartwoodOf(net)!.config;
    const saved = mode === "legacy" ? "orchard" : first;
    const original = config.hrp;
    const contact = { id: "existing", name: "Desk", address: saved, note: "Old" };
    const action: WalletAction = mode === "add" ? { kind: "contact" } : { kind: "contact", contact };
    const onSave = vi.fn(async (_change: WalletChange) => {});
    try {
      Object.assign(config, { hrp: "sample" });
      render(<WalletActionFlow action={action} net={net} onSave={onSave} onExit={noWallet} onWallet={noWallet} />);
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Desk label" } });
      fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "Revised" } });
      const field = screen.getByLabelText(/^Address/);
      if (mode === "replace" || mode === "restore") fireEvent.change(field, { target: { value: second } });
      if (mode === "restore" || mode === "add") fireEvent.change(field, { target: { value: first } });
      const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save contact" });
      expect(save.disabled).toBe(false);
      fireEvent.click(save);
      if (mode === "replace" || mode === "add") {
        expect((await screen.findByRole("alert")).textContent).toBeTruthy();
        expect(onSave).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave.mock.calls[0]![0]).toEqual({ kind: "saveContact", contact: { ...contact, name: "Desk label", note: "Revised" } });
      }
      expect(requests).not.toContain("POST /name");
    } finally {
      Object.assign(config, { hrp: original });
    }
  },
);

test.each(["add", "edit", "watch"])("%s saves the displayed holder address, never a name binding", async mode => {
  const [first, holder] = recordedAddresses();
  const { net, requests } = await recordedNetwork({ overrides: { "/name": { name: { name: "orchard", holder } } } });
  const action: WalletAction = mode === "watch" ? { kind: "setup", initial: "watch" }
    : { kind: "contact", contact: mode === "edit" ? { id: "saved", address: first, name: "Store", note: "Existing" } : undefined };
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={action} net={net} onSave={onSave} onExit={noWallet} onWallet={noWallet} />);
  fireEvent.change(screen.getByLabelText(mode === "watch" ? "Wallet name" : "Name"), { target: { value: "Store" } });
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: " Orchard " } });
  const save = screen.getByRole("button", { name: mode === "watch" ? "Save address" : "Save contact" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(await screen.findByText(holder)).toBeTruthy();
  fireEvent.click(save);
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  const change = onSave.mock.calls[0][0];
  expect(change).toMatchObject(mode === "watch" ? { kind: "addWallet", wallet: { name: "Store", address: holder, kind: "watch" } }
    : { kind: "saveContact", contact: { name: "Store", address: holder, ...(mode === "edit" ? { id: "saved", note: "Existing" } : {}) } });
  expect(JSON.stringify(change)).not.toMatch(/orchard/i);
  expect(requests.filter(route => route === "POST /name")).toHaveLength(1);
});

test.each(["rename", "watch", "contact", "edit"] as const)("local names preserve ordinary spaces and leave contact notes alone (%s)", async mode => {
  const [address] = recordedAddresses();
  const { net } = await recordedNetwork();
  const action: WalletAction = mode === "rename"
    ? { kind: "renameWallet", wallet: { id: "a", name: "Old", address, kind: "watch", createdAt: "2026-01-01" } }
    : mode === "watch" ? { kind: "setup", initial: "watch" }
    : { kind: "contact", contact: mode === "edit" ? { id: "a", name: "Old", address, note: "" } : undefined };
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={action} net={net} onSave={onSave} onExit={noWallet} onWallet={noWallet} />);
  const contact = mode === "contact" || mode === "edit";
  const field = screen.getByLabelText<HTMLInputElement>(contact ? "Name" : "Wallet name");
  fireEvent.change(field, { target: { value: "  North\tFund  A  " } });
  expect(field.value).toBe("  North Fund  A  ");
  if (mode !== "rename") fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: address } });
  if (contact) fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "A\tB" } });
  fireEvent.click(screen.getByRole("button", { name: contact ? "Save contact" : mode === "rename" ? "Save name" : "Save address" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  const saved = onSave.mock.calls[0][0];
  if (saved.kind === "saveContact") expect(saved.contact).toMatchObject({ name: "North Fund  A", note: "A\tB", address });
  else if (saved.kind === "addWallet") expect(saved.wallet).toMatchObject({ name: "North Fund  A", address });
  else expect(saved).toMatchObject({ kind: "renameWallet", name: "North Fund  A" });
});

test("a second lookup warns about an owner change across forms until lock or profile change", async () => {
  const [first, second] = recordedAddresses();
  const { net } = await recordedNetwork();
  const resolve = vi.spyOn(heartwoodOf(net)!.reader, "resolveName").mockResolvedValue(first);
  const contact = (key: number, profile = "primary") => <RecipientSession network={net} profile={profile}>
    <WalletActionFlow key={key} action={{ kind: "contact" }} net={net} onSave={vi.fn()} onExit={noWallet} onWallet={noWallet} />
  </RecipientSession>;
  const enter = () => fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: "Orchard" } });
  const { rerender } = render(contact(1));
  enter();
  await screen.findByText(first);
  resolve.mockResolvedValue(second);
  rerender(contact(2));
  enter();
  const warning = await screen.findByRole("alert");
  expect(warning.textContent).toContain("The registered owner of orchard has changed.");
  expect(within(warning).getByText(first)).toBeTruthy();
  expect(within(warning).getByText(second)).toBeTruthy();
  act(() => lockAll());
  resolve.mockResolvedValue(first);
  rerender(contact(3));
  enter();
  await screen.findByText(first);
  expect(screen.queryByRole("alert")).toBeNull();
  resolve.mockResolvedValue(second);
  rerender(contact(4, "another"));
  enter();
  await screen.findByText(second);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("contact lookup failures block saving and a late answer cannot replace the edited address", async () => {
  const [first, second] = recordedAddresses();
  const { net } = await recordedNetwork();
  let finish!: (holder: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  const lookup = vi.spyOn(heartwoodOf(net)!.reader, "resolveName")
    .mockRejectedValueOnce(new Error()).mockResolvedValueOnce(null).mockReturnValueOnce(pending);
  const save = vi.fn();
  render(<WalletActionFlow action={{ kind: "contact" }} net={net} onSave={save} onExit={noWallet} onWallet={noWallet} />);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Shop" } });
  const field = screen.getByLabelText(/^Address/);
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Save contact" });
  fireEvent.change(field, { target: { value: "orchard" } });
  expect((await screen.findByRole("alert")).textContent).toContain("Could not check orchard.");
  expect(submit.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect((await screen.findByRole("alert")).textContent).toContain("No registered name found for orchard.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(3));
  expect(submit.disabled).toBe(true);
  fireEvent.change(field, { target: { value: second } });
  await act(async () => { finish(first); await pending; });
  expect(screen.queryByText(first)).toBeNull();
  fireEvent.click(submit);
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ contact: expect.objectContaining({ address: second }) })));
});

test("choosing an avatar on a new contact updates only the draft until Save contact", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedAddresses();
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "contact" }} net={net} onSave={onSave} onExit={() => {}} onWallet={noWallet} />);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Aria" } });
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: address } });
  const edit = screen.getByRole("button", { name: "Edit contact icon, Aria" });
  fireEvent.click(edit);
  const picker = within(screen.getByRole("dialog", { name: "Contact icon" }));
  expect(picker.getByRole("group", { name: "Choose an avatar" }).querySelectorAll("button")).toHaveLength(24);
  fireEvent.click(picker.getByRole("button", { name: "Kira" }));
  fireEvent.click(picker.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(edit.querySelector("img")?.getAttribute("src")).toContain("avatar-04.png");
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save contact" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({
    kind: "saveContact", contact: { id: expect.any(String), name: "Aria", address, note: "", icon: "avatar-04" },
  }));
});

test("renaming a contact preserves its icon and cancelling a different choice leaves it untouched", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedAddresses();
  const contact = { id: "friend", name: "Oliver", address, note: "Team", icon: "orbit" };
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "contact", contact }} net={net} onSave={onSave} onExit={() => {}} onWallet={noWallet} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit contact icon, Oliver" }));
  const picker = within(screen.getByRole("dialog"));
  expect(picker.getByRole("button", { name: "Orbit" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(picker.getByRole("button", { name: "Use initials" }));
  fireEvent.click(picker.getByRole("button", { name: "Cancel" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Oli" } });
  fireEvent.click(screen.getByRole("button", { name: "Save contact" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({
    kind: "saveContact", contact: { ...contact, name: "Oli" },
  }));
});

test("tracks only an address of the connected network", async () => {
  const { net } = await recordedNetwork();
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "setup", initial: "watch" }} net={net} onSave={onSave} onExit={() => {}} onWallet={noWallet} />);
  fireEvent.change(screen.getByLabelText(/^Wallet name/), { target: { value: "Watched" } });
  fireEvent.change(screen.getByLabelText(/^Address(?! index)/), { target: { value: "NOT-AN-ADDRESS" } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText(/not an address of the connected network/);
  expect(onSave).not.toHaveBeenCalled();

  const [address] = recordedAddresses();
  fireEvent.change(screen.getByLabelText(/^Address(?! index)/), { target: { value: ` ${address} ` } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Address saved.");
  expect(onSave.mock.calls[0][0]).toMatchObject({ kind: "addWallet", wallet: { kind: "watch", address } });
});

test("without a network, the chooser says why tracking waits, and creating or importing a wallet needs none", async () => {
  const { net } = await recordedNetwork();
  const flow = (current: typeof net | null, onWallet = noWallet) => <WalletActionFlow action={{ kind: "setup", initial: "choose" }} net={current} onSave={async () => {}} onExit={() => {}} onWallet={onWallet} />;
  const { rerender } = render(flow(null));
  expect(screen.getByRole("status").textContent).toMatch(/connect/i);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Track an address/ }).disabled).toBe(true);
  // The key of a new wallet is made natively from the profile alone, so it waits for no connection.
  for (const name of [/^Create a wallet/, /^Import a wallet/]) expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false);

  rerender(flow(net));
  expect(screen.queryByRole("status")).toBeNull();
  for (const name of [/^Create a wallet/, /^Import a wallet/, /^Track an address/]) expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false);
});

test("a wallet with a key is not made here: the chooser hands create and import to the password-protected flow", async () => {
  const { net } = await recordedNetwork();
  const onWallet = vi.fn();
  render(<WalletActionFlow action={{ kind: "setup", initial: "choose" }} net={net} onSave={async () => {}} onExit={() => {}} onWallet={onWallet} />);
  fireEvent.click(screen.getByRole("button", { name: /^Create a wallet/ }));
  fireEvent.click(screen.getByRole("button", { name: /^Import a wallet/ }));
  expect(onWallet.mock.calls).toEqual([["create"], ["import"]]);
  // Nothing of a phrase, a key or a classical derivation is on this screen.
  expect(screen.queryByLabelText(/^Recovery phrase/)).toBeNull();
  expect(screen.queryByLabelText(/^Address index/)).toBeNull();
  expect(askedOnLock("close")).toBe(false);
});

test("the setup flow holds no secret: it asks nothing of the inactivity lock", async () => {
  const { net } = await recordedNetwork();
  render(<WalletActionFlow action={{ kind: "setup", initial: "watch" }} net={net} onSave={async () => {}} onExit={() => {}} onWallet={noWallet} />);
  expect(askedOnLock("close")).toBe(false);
  cleanup();
  render(<WalletActionFlow action={{ kind: "contact" }} net={net} onSave={async () => {}} onExit={() => {}} onWallet={noWallet} />);
  expect(askedOnLock("close")).toBe(false);
});

test("Clear all data asks once, names what it removes, and saves exactly the reset", async () => {
  const onSave = vi.fn(async (_change: WalletChange) => {});
  render(<WalletActionFlow action={{ kind: "reset" }} net={null} onSave={onSave} onExit={() => {}} onWallet={noWallet} />);
  expect(screen.getByRole("heading", { name: "Clear local data", level: 1 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Clear every profile on this device?" })).toBeTruthy();
  const guidance = screen.getByRole("list", { name: "Before clearing local data" });
  expect(within(guidance).getAllByRole("listitem").map(item => item.textContent)).toEqual([
    "Save your recovery phrases. They’re the only way to open these wallets again.",
    "Export metadata in Settings if you need a copy of your wallet references and contacts. The export leaves out recovery phrases.",
    "Clearing data locks every open key and removes all profiles, encrypted vaults, wallet references, contacts, preferences and stored keystores from this device.",
  ]);
  const danger = screen.getByRole("button", { name: "Clear local data" });
  expect(danger.classList.contains("button-danger")).toBe(true);
  fireEvent.click(danger);
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave.mock.calls[0]).toEqual([{ kind: "reset" }]);
});

test("an action kind that no case of the save handles saves nothing, and never clears all data", async () => {
  const onSave = vi.fn(async (_change: WalletChange) => {});
  // A kind the union does not hold, as a later kind without its own case would arrive.
  const forged = { kind: "probe", wallet: { id: "probe", name: "Probe", kind: "watch", address: "address", createdAt: "2026-01-01" } } as unknown as WalletAction;
  render(<WalletActionFlow action={forged} net={null} onSave={onSave} onExit={() => {}} onWallet={noWallet} />);
  fireEvent.click(screen.getByRole("button", { name: "Clear local data" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Your changes could not be saved.");
  expect(onSave).not.toHaveBeenCalled();
});
