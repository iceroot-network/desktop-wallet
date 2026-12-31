// @vitest-environment jsdom
// The post-quantum transfer screen, through the real pqKeys.ts and pqSend.ts with the plugin's commands
// replaced by a recording fake that keeps what the plugin keeps (keys, links, drafts, signed transactions)
// and refuses as the plugin does. The real commands are tested natively in the plugin's own crate (amount
// parsing from one base unit to the maximum, preview against signed bytes, a refused submission); this file
// tests what the screen asks of them, in what order, what it shows, and what it never does.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { Network } from "./chainTypes";
import { clearSendForm, savedSendForm } from "./sendForm";
import { askedOnLock } from "./onLock";
import { forgetReminders } from "./transactionReminders";
import { testReminders } from "./test/operationScreen";
import { PqSendFlow } from "./PqSendFlow";
import { useRecipientNames } from "./recipientNames";
import { lockAll } from "./keys";
import type { NetworkSetting } from "./network";
import { lockAllPq } from "./pqKeys";
import { MAY_HAVE_BEEN_RECEIVED } from "./pqSentences";
import { forgetUnresolved, holdUnresolved, TransferSession, unresolvedSend } from "./shared/wallet-ops/transferSession";
import type { WalletReference } from "./storage";
import { walletPlatform } from "./walletPlatform";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: native.invoke }));
vi.mock("./afterPaint", () => ({ afterPaint: () => Promise.resolve() }));
const stores = vi.hoisted(() => ({ load: vi.fn(async (_profile: string, _wallet: string): Promise<string | null> => "irks:00000000") }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), loadKeystore: stores.load }));
const chain = vi.hoisted(() => ({ history: vi.fn(async (_address: string, _offset: number, _limit: number) => ({ entries: [] as { id: string; height: number; finalized: boolean | null }[], total: 0, nextOffset: null })) }));
vi.mock("./heartwoodNetwork", async original => ({ ...await original<typeof import("./heartwoodNetwork")>(), heartwoodOf: () => ({ config: { hrp: "tice" }, reader: { history: chain.history } }) }));

const OWN = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
const FIRST = "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de";
const SECOND = "tice1pv9suq2xgq25f8cwpp9h7x88h8kc8jrxqskrwsffmqlq8v73ndgs5h5jwh";
const PASSWORD = "correct horse battery";
const SETTING: NetworkSetting = { kind: "custom", relay: "http://127.0.0.1:27669/api", chainId: "27668", nethash: "ab".repeat(32) };
// The chain an unanswered send is kept for (the pinned chain of SETTING).
const CHAIN = { chainId: "27668", genesisHash: "ab".repeat(32) };
const FLOOR = "40375000000000000";
// A node that calls its token something else: the screen writes ROOT, as the SDK defines it.
const net = { token: { symbol: "dRT", decimals: 3 } } as unknown as Network;
const WALLET: WalletReference = { id: "wallet", name: "Main", kind: "phrase", address: OWN, index: 0, createdAt: "2026-01-01" };

// ---- the fake plugin ----------------------------------------------------------------------------
type Output = { address: string; amount: string };
type Draft = { outputs: Output[]; memo: string; key: number; id: string };
type Behavior = { tamperPreview?: (preview: Record<string, unknown>) => void; sign?: () => Promise<never> | undefined; submit: (() => Promise<unknown>)[]; legacyWallet?: boolean };
let calls: { name: string; args: Record<string, unknown> }[] = [];
let drafts = new Map<number, Draft>();
let signedFor = new Map<number, string>();
let counter = 1;
let keys = new Set<number>();
let behavior: Behavior = { submit: [] };
const refuse = (code: string, details: Record<string, unknown> = {}, message = "plugin said so") => Promise.reject({ code, message, details });
const hash = (n: number) => n.toString(16).padStart(64, "0");
const text = (value: unknown) => new TextDecoder().decode(Uint8Array.from(value as number[]));

function parse(textValue: string): { baseUnits: string; display: string } | null {
  const match = /^(\d+)(?:\.(\d{1,18}))?$/.exec(textValue);
  if (!match) return null;
  const units = BigInt(match[1]!) * 10n ** 18n + BigInt((match[2] ?? "").padEnd(18, "0"));
  if (units >= 1n << 128n) return null;
  return { baseUnits: units.toString(), display: format(units.toString()) };
}
function format(units: string): string {
  const padded = units.padStart(19, "0");
  const whole = padded.slice(0, -18), fraction = padded.slice(-18).replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

function fake(command: string, args: Record<string, unknown>): Promise<unknown> {
  const name = command.replace("plugin:iceroot|", "");
  calls.push({ name, args });
  switch (name) {
    case "vault_unlock_wallet": {
      if (args["profileId"] !== "profile" || args["address"] !== OWN) return refuse("WrongWallet");
      if (behavior.legacyWallet) return refuse("LegacyWalletPasswordRequired");
      const key = counter++; keys.add(key);
      return Promise.resolve({ key, address: OWN, publicKey: "cd".repeat(8) });
    }
    case "vault_unlock_legacy_wallet": {
      if (text(args["oldPassword"]) !== PASSWORD) return refuse("WrongPasswordOrCorrupt");
      if (args["profileId"] !== "profile" || args["address"] !== OWN) return refuse("WrongWallet");
      behavior.legacyWallet = false;
      const key = counter++; keys.add(key);
      return Promise.resolve({ key, address: OWN, publicKey: "cd".repeat(8) });
    }
    case "wallet_unlock": {
      if (text(args["password"]) !== PASSWORD) return refuse("WrongPasswordOrCorrupt");
      if (args["profile"] !== "profile" || args["address"] !== OWN) return refuse("WrongWallet");
      const key = counter++; keys.add(key);
      return Promise.resolve({ key, address: OWN, publicKey: "cd".repeat(8) });
    }
    case "wallet_lock": {
      // The plugin wipes every key, draft and signed transaction at once.
      keys.clear(); drafts.clear(); signedFor.clear();
      return Promise.resolve(1);
    }
    case "id_key_release": {
      // The plugin drops the drafts made for a key with the key.
      keys.delete(args["key"] as number);
      for (const [number, draft] of drafts) if (draft.key === args["key"]) drafts.delete(number);
      return Promise.resolve(null);
    }
    case "id_link_open": return Promise.resolve({ link: 1, network: "devnet", chainId: "27668", genesisHash: "ab".repeat(32), hrp: "tice", token: { symbol: "ROOT", decimals: 18 }, pinned: true });
    case "id_link_close": return Promise.resolve(null);
    case "id_amount_parse": { const amount = parse(args["text"] as string); return amount ? Promise.resolve(amount) : refuse("InvalidAmount", { reason: "format" }); }
    case "id_amount_format": return Promise.resolve(format(args["baseUnits"] as string));
    case "id_draft_transfer": {
      if (!keys.has(args["key"] as number)) return refuse("KeyReleased");
      const number = counter++;
      const outputs = JSON.parse(args["outputs"] as string) as Output[];
      const memo = (args["memo"] as string | null) ?? "";
      drafts.set(number, { outputs, memo, key: args["key"] as number, id: hash(number) });
      const preview: Record<string, unknown> = { id: hash(number), kind: "transfer", sender: OWN, nonce: "7", fee: FLOOR, feeFloor: FLOOR, memo, operation: { outputs: outputs.map(line => ({ ...line })) }, network: "devnet", chainId: "27668", genesisHash: "ab".repeat(32) };
      behavior.tamperPreview?.(preview);
      return Promise.resolve({ draft: number, preview: JSON.stringify(preview) });
    }
    case "id_draft_sign": {
      const draft = drafts.get(args["draft"] as number);
      if (!draft) return refuse("KeyReleased");
      if (behavior.sign) return behavior.sign() as Promise<never>;
      drafts.delete(args["draft"] as number);
      const signed = counter++; signedFor.set(signed, draft.id);
      return Promise.resolve({ signed, id: draft.id, summary: "{}" });
    }
    case "id_draft_release": drafts.delete(args["draft"] as number); return Promise.resolve(null);
    case "id_signed_submit": {
      const next = behavior.submit.shift();
      const id = signedFor.get(args["signed"] as number);
      if (next) return next();
      signedFor.delete(args["signed"] as number);
      return Promise.resolve({ id, broadcast: true });
    }
    case "id_signed_release": signedFor.delete(args["signed"] as number); return Promise.resolve(null);
    default: return refuse("InvalidArgument", {}, `no command ${name}`);
  }
}

const named = (name: string) => calls.filter(call => call.name === name);
const onChanged = vi.fn(async () => {});

beforeEach(() => {
  clearSendForm();
  // The map of unsettled sends outlives a page by design: each test starts with none.
  forgetUnresolved();
  calls = []; drafts = new Map(); signedFor = new Map(); counter = 1; keys = new Set(); behavior = { submit: [] };
  native.invoke.mockReset(); native.invoke.mockImplementation(fake);
  // A test that answered with a transaction for every read leaves no such answer behind: by default the history is empty.
  chain.history.mockClear(); chain.history.mockResolvedValue({ entries: [], total: 0, nextOffset: null }); onChanged.mockClear();
  lockAllPq();
  calls = [];
});
afterEach(() => { cleanup(); forgetReminders(); lockAll(); vi.unstubAllEnvs(); vi.useRealTimers(); });

function mount(wallet: WalletReference = WALLET, signer?: () => Promise<number | undefined>) {
  return render(<PqSendFlow profileId="profile" selected={wallet} contacts={[]} privateMode={false} net={net} setting={SETTING} operations={sendProps().operations} signer={signer} onChanged={onChanged} onExit={() => {}} />);
}
const fill = (recipient: string, amount: string) => {
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: recipient } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: amount } });
};
const typePassword = (password = PASSWORD) => { fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: password } }); };
const findReview = () => screen.findByLabelText("What you sign");
async function reachReview(recipient = FIRST, amount = "1") {
  mount();
  fill(recipient, amount);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  return findReview();
}

const SECOND_WALLET: WalletReference = { ...WALLET, name: "Other wallet", id: "wallet2", address: SECOND };
const WATCH: WalletReference = { ...WALLET, name: "Tracked", kind: "watch", id: "watch", address: FIRST };
const CONTACT = { id: "a", name: "Ari", address: FIRST, note: "" };
const readAmount = () => screen.getByLabelText<HTMLInputElement>("Amount in ROOT").value;
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const SPENDABLE = 249_872_625_000_000_000_001n;

function sendProps() {
  return {
    profileId: "profile", selected: WALLET, wallets: [WALLET, SECOND_WALLET, WATCH], onFrom: vi.fn(),
    contacts: [CONTACT], privateMode: false, net, setting: SETTING, balance: 5n, onChanged, onExit() {},
    operations: { assetBalances: async () => [], balance: vi.fn(async () => SPENDABLE) },
  };
}

test("the Send asset hint finishes a slow read and ignores an earlier sender", async () => {
  const props = sendProps();
  const asset = { id: "a".repeat(64), symbol: "GOLD", decimals: 2, balance: 1n };
  const pending: ((items: typeof asset[]) => void)[] = [];
  const read = vi.fn(() => new Promise<typeof asset[]>(resolve => pending.push(resolve)));
  const operations = { ...props.operations, assetBalances: read };
  const form = (height: bigint, selected = WALLET) =>
    <PqSendFlow {...props} height={height} selected={selected} operations={operations} onAssets={() => {}} />;
  const hint = () => screen.queryByRole("button", { name: "Send from Assets" });
  const view = render(form(1n));
  view.rerender(form(2n));
  view.rerender(form(3n));
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => pending.shift()!([asset]));
  expect(hint()).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  view.rerender(form(3n, SECOND_WALLET));
  expect(hint()).toBeNull();
  await act(async () => pending.shift()!([asset]));
  expect(hint()).toBeNull();
  await act(async () => pending.shift()!([]));
  expect(hint()).toBeNull();
  expect(named("id_draft_transfer")).toHaveLength(0);
});

test.each([false, true])("repeated wallet labels use full profile positions for Send (%s)", privateMode => {
  const props = sendProps();
  const wallets = [WALLET, WATCH, SECOND_WALLET].map(wallet => ({ ...wallet, name: "Studio" }));
  render(<PqSendFlow {...props} wallets={wallets} selected={wallets[0]!} privateMode={privateMode} contacts={[]} />);
  const sender = screen.getByRole<HTMLSelectElement>("combobox", { name: "From wallet" });
  expect(Array.from(sender.options, option => option.value)).toEqual([WALLET.id, SECOND_WALLET.id]);
  expect(sender.options[0]?.textContent).toContain("Studio · Wallet 1");
  expect(sender.options[1]?.textContent).toContain("Studio · Wallet 3");
  fireEvent.click(button("Choose from contacts and wallets"));
  const owned = within(screen.getByRole("group", { name: "My wallets" })).getByRole("button", { name: /Studio · Wallet 3/ });
  const tracked = within(screen.getByRole("group", { name: "Tracked wallets" })).getByRole("button", { name: /Studio · Wallet 2/ });
  if (privateMode) {
    expect(sender.outerHTML).not.toContain(SECOND);
    expect(owned.outerHTML).not.toContain(SECOND);
    expect(tracked.outerHTML).not.toContain(FIRST);
  }
  fireEvent.click(owned);
  expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(SECOND);
  expect(wallets.map(wallet => wallet.name)).toEqual(["Studio", "Studio", "Studio"]);
});

test("the sender picker offers signing wallets only and preserves entered details on an explicit switch", () => {
  const props = sendProps();
  const view = render(<PqSendFlow {...props} key={WALLET.id} />);
  fill(FIRST, "1.5");
  const sender = screen.getByRole<HTMLSelectElement>("combobox", { name: "From wallet" });
  expect(Array.from(sender.options, option => option.value)).toEqual([WALLET.id, SECOND_WALLET.id]);
  fireEvent.change(sender, { target: { value: SECOND_WALLET.id } });
  expect(props.onFrom).toHaveBeenCalledWith(SECOND_WALLET.id);
  view.rerender(<PqSendFlow {...props} key={SECOND_WALLET.id} selected={SECOND_WALLET} />);
  expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(FIRST);
  expect(readAmount()).toBe("1.5");
  expect(savedSendForm("profile", WALLET.id, SETTING)).toBeNull();
  expect(named("vault_unlock_wallet")).toHaveLength(0);
});

test.each(["single", "multiple", "private", "saved name", "same network"] as const)(
  "recipient choices respect the active network (%s)", mode => {
    const props = sendProps();
    const saved = { ...CONTACT, id: "second", name: "Other network", address: mode === "saved name" ? "orchard" : "sample" + FIRST.slice(4) };
    const hidden = mode === "private";
    render(<PqSendFlow {...props} privateMode={hidden} contacts={[CONTACT, saved]} />);
    if (mode === "multiple") fireEvent.click(button("Multiple recipients"));
    const input = screen.getByLabelText<HTMLInputElement>(mode === "multiple" ? "Recipient 1" : "Recipient address");
    fireEvent.change(input, { target: { value: SECOND } });
    fireEvent.click(button("Choose from contacts and wallets" + (mode === "multiple" ? " for recipient 1" : "")));
    const group = within(screen.getByRole("group", { name: "Contacts" }));
    const current = group.getByRole<HTMLButtonElement>("button", { name: /Ari/ });
    expect(current.disabled).toBe(false);
    if (mode === "same network") {
      fireEvent.click(current);
      expect(input.value).toBe(FIRST);
      return;
    }
    const choice = group.getByRole<HTMLButtonElement>("button", { name: /Other network/ });
    fireEvent.click(choice);
    expect(input.value).toBe(SECOND);
    expect(choice.disabled).toBe(true);
    expect(choice.textContent).toContain("Unavailable on this network.");
    if (hidden) expect(choice.outerHTML).not.toContain(saved.address);
    expect(named("id_draft_sign")).toHaveLength(0);
  },
);

test.each([true, false])("repeated contact labels select the intended address in Send (privacy %s)", privateMode => {
  const props = sendProps();
  const second = { ...CONTACT, id: "b", address: SECOND };
  render(<PqSendFlow {...props} wallets={[WALLET]} privateMode={privateMode} contacts={[CONTACT, second]} />);
  fireEvent.click(button("Choose from contacts and wallets"));
  const list = screen.getByRole("group", { name: "Contacts" });
  const choices = within(list);
  if (privateMode) {
    expect(list.outerHTML).not.toContain(FIRST);
    expect(list.outerHTML).not.toContain(SECOND);
  }
  expect(choices.getByRole("button", { name: /Ari · Contact 1/ })).toBeTruthy();
  fireEvent.click(choices.getByRole("button", { name: /Ari · Contact 2/ }));
  expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(SECOND);
  if (!privateMode) expect(screen.getByText("Ari · Contact 2")).toBeTruthy();
  expect(second.name).toBe("Ari");
});

test("wallets and contacts are distinct choices on every recipient, without creating contacts", async () => {
  const props = sendProps();
  render(<PqSendFlow {...props} />);
  const choose = (group: string, name: RegExp) => fireEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button", { name }));
  fireEvent.click(button("Choose from contacts and wallets"));
  expect(within(screen.getByRole("group", { name: "My wallets" })).getAllByRole("button")).toHaveLength(1);
  expect(screen.getByRole("group", { name: "Tracked wallets" }).textContent).toContain("Tracked");
  choose("My wallets", /Other wallet/);
  expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(SECOND);
  fireEvent.click(button("Multiple recipients"));
  expect(button("Max").disabled).toBe(true);
  fireEvent.click(button("Choose from contacts and wallets for recipient 1"));
  choose("Contacts", /Ari/);
  fireEvent.click(button("Choose from contacts and wallets for recipient 2"));
  choose("My wallets", /Other wallet/);
  for (const index of [1, 2]) fireEvent.change(screen.getByLabelText(`Amount in ROOT for recipient ${index}`), { target: { value: String(index) } });
  fireEvent.click(button("Review transaction"));
  const review = within(await findReview());
  expect(review.getByText(FIRST)).toBeTruthy();
  expect(review.getByText(SECOND)).toBeTruthy();
  expect([...drafts.values()][0].outputs.map(line => line.address)).toEqual([FIRST, SECOND]);
  expect(props.contacts).toEqual([CONTACT]);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("a private picker hides wallet and contact addresses and still works with no contacts", () => {
  const props = sendProps();
  const view = render(<PqSendFlow {...props} privateMode />);
  fireEvent.click(button("Choose from contacts and wallets"));
  expect(document.body.textContent).not.toContain(FIRST);
  expect(document.body.textContent).not.toContain(SECOND);
  expect(document.body.textContent).not.toContain(OWN.slice(0, 10));
  expect(button("Max").getAttribute("aria-describedby")).toBe(screen.getByText(/Max will show the amount/).id);
  expect(props.operations.balance).not.toHaveBeenCalled();
  view.rerender(<PqSendFlow {...props} contacts={[]} privateMode />);
  expect(screen.getByText("No contacts saved yet.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Other wallet/ }));
  expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(SECOND);
  expect(document.querySelector(".send-contact")).toBeNull();
});

test("invalid addresses block review and Max, with the reason next to the input", () => {
  render(<PqSendFlow {...sendProps()} />);
  expect(button("Review transaction").disabled).toBe(true);
  fill(FIRST.slice(0, -1) + "q", "1");
  const address = screen.getByLabelText("Recipient address");
  const reason = screen.getByRole("alert");
  expect(reason.textContent).toContain("bad checksum");
  expect(address.getAttribute("aria-invalid")).toBe("true");
  expect(address.getAttribute("aria-describedby")).toBe(reason.id);
  expect(address.closest(".field")?.contains(reason)).toBe(true);
  expect(button("Review transaction").disabled).toBe(true);
  expect(button("Max").disabled).toBe(true);
  fill(FIRST, "1");
  expect(address.getAttribute("aria-invalid")).toBe("false");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(button("Review transaction").disabled).toBe(false);
  expect(named("id_link_open")).toHaveLength(0);
});

test("Max uses the current signer, memo, fresh balance and an unsigned fixed-size payment to quote the exact fee", async () => {
  const props = sendProps();
  const signer = vi.fn(async () => { keys.add(77); return 77; });
  render(<PqSendFlow {...props} signer={signer} />);
  fill(SECOND, "");
  fireEvent.change(screen.getByLabelText(/Memo/), { target: { value: " memo 🧊 " } });
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe("249.832250000000000001"));
  expect(props.operations.balance).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/minus the 0\.040375 ROOT network fee/)).toBeTruthy();
  expect(named("id_draft_transfer")[0].args).toMatchObject({ key: 77, memo: "memo 🧊", outputs: JSON.stringify([{ address: SECOND, amount: "1" }]) });
  expect(drafts.size).toBe(0);
  expect(named("id_draft_release")).toHaveLength(1);
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  fireEvent.click(button("Review transaction"));
  const facts = within(await findReview());
  expect(props.operations.balance).toHaveBeenCalledTimes(2);
  expect(signer).toHaveBeenCalledTimes(2);
  expect(facts.getByText("Required balance").nextElementSibling?.textContent).toBe("249.872625000000000001 ROOT");
  expect(facts.getByText("Net debit").nextElementSibling?.textContent).toBe("249.872625000000000001 ROOT");
  expect(facts.getByText(/249\.832250000000000001 ROOT · 249832250000000000001 base units/)).toBeTruthy();
  expect(named("id_draft_sign")).toHaveLength(0);
  const reviewed = [...drafts.keys()][0];
  fireEvent.click(button("Sign and send"));
  await screen.findByRole("button", { name: "Done" });
  expect(named("id_draft_sign").map(call => call.args["draft"])).toEqual([reviewed]);
  expect(named("id_signed_submit")).toHaveLength(1);
});

test("a fee or balance change on review updates the amount, drops that draft and asks for another review", async () => {
  const props = sendProps();
  const first = render(<PqSendFlow {...props} />);
  fill(FIRST, "");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe(format(String(SPENDABLE - BigInt(FLOOR)))));
  // A connection check remounts the form. The Max intent must survive it too.
  first.unmount();
  render(<PqSendFlow {...props} />);
  const fee = BigInt(FLOOR) + 1n;
  behavior.tamperPreview = preview => { preview.fee = preview.feeFloor = fee.toString(); };
  fireEvent.click(button("Review transaction"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/balance or fee changed/);
  expect(readAmount()).toBe(format(String(SPENDABLE - fee)));
  expect(drafts.size).toBe(0);
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  props.operations.balance.mockResolvedValue(fee + 1n);
  fireEvent.click(button("Review transaction"));
  await waitFor(() => expect(readAmount()).toBe("0.000000000000000001"));
  expect(drafts.size).toBe(0);
  expect(named("id_draft_sign")).toHaveLength(0);
  fireEvent.click(button("Review transaction"));
  const review = within(await findReview());
  expect(review.getByText(/1 base units/)).toBeTruthy();

  expect(drafts.size).toBe(1);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("Max invalidates old amounts immediately and refreshes the fee for the latest memo and recipient", async () => {
  const props = sendProps();
  render(<PqSendFlow {...props} />);
  fill(FIRST, "");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe(format(String(SPENDABLE - BigInt(FLOOR)))));
  behavior.tamperPreview = preview => { preview.fee = preview.feeFloor = "100"; };
  fireEvent.change(screen.getByLabelText(/Memo/), { target: { value: "a longer memo" } });
  expect(readAmount()).toBe("");
  expect(button("Review transaction").disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: SECOND } });
  await waitFor(() => expect(readAmount()).toBe(format(String(SPENDABLE - 100n))));
  expect(named("id_draft_transfer").at(-1)?.args).toMatchObject({ memo: "a longer memo", outputs: JSON.stringify([{ address: SECOND, amount: "1" }]) });
  expect(drafts.size).toBe(0);
  fireEvent.click(button("Multiple recipients"));
  expect(button("Max").disabled).toBe(true);
  props.operations.balance.mockResolvedValue(101n);
  fireEvent.click(button("One recipient"));
  expect(readAmount()).toBe("");
  await waitFor(() => expect(readAmount()).toBe("0.000000000000000001"));
  expect(named("id_draft_sign")).toHaveLength(0);
  fireEvent.click(button("Review transaction"));
  expect(within(await findReview()).getByText("a longer memo")).toBeTruthy();
});

test("new block fees and observed balance changes refresh Max before review", async () => {
  const props = sendProps();
  const view = render(<PqSendFlow {...props} height={7n} />);
  fill(FIRST, "");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe(format(String(SPENDABLE - BigInt(FLOOR)))));
  behavior.tamperPreview = preview => { preview.fee = preview.feeFloor = "900"; };
  view.rerender(<PqSendFlow {...props} height={8n} />);
  await waitFor(() => expect(readAmount()).toBe(format(String(SPENDABLE - 900n))));
  props.operations.balance.mockResolvedValue(901n);
  view.rerender(<PqSendFlow {...props} height={8n} balance={901n} />);
  await waitFor(() => expect(readAmount()).toBe("0.000000000000000001"));
  expect(drafts.size).toBe(0);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("typing a manual amount cancels a Max refresh that is still reading the network", async () => {
  const props = sendProps();
  render(<PqSendFlow {...props} />);
  fill(FIRST, "");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe(format(String(SPENDABLE - BigInt(FLOOR)))));
  let resolve!: (balance: bigint) => void;
  props.operations.balance.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  fireEvent.change(screen.getByLabelText(/Memo/), { target: { value: "editing" } });
  await waitFor(() => expect(props.operations.balance).toHaveBeenCalledTimes(2));
  expect(screen.getByLabelText("Amount in ROOT").matches(":disabled")).toBe(false);
  fill(FIRST, "2");
  await act(async () => { resolve(SPENDABLE + 100n); });
  expect(readAmount()).toBe("2");
  expect(drafts.size).toBe(0);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("review refuses an increased Max fee even when a matching deposit keeps the amount the same", async () => {
  const props = sendProps();
  render(<PqSendFlow {...props} />);
  fill(FIRST, "");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe(format(String(SPENDABLE - BigInt(FLOOR)))));
  props.operations.balance.mockResolvedValue(SPENDABLE + 1n);
  behavior.tamperPreview = preview => { preview.fee = preview.feeFloor = (BigInt(FLOOR) + 1n).toString(); };
  fireEvent.click(button("Review transaction"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/balance or fee changed/);
  expect(screen.getByText(/0\.040375000000000001 ROOT network fee/)).toBeTruthy();
  expect(drafts.size).toBe(0);
  props.operations.balance.mockResolvedValue(1n);
  fireEvent.click(button("Review transaction"));
  await screen.findByText(/does not cover/);
  expect(readAmount()).toBe("");
  expect(button("Review transaction").disabled).toBe(true);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("Max refuses insufficient funds, unavailable balances and unverified fees without retaining a draft", async () => {
  const props = sendProps();
  props.operations.balance.mockResolvedValueOnce(BigInt(FLOOR)).mockRejectedValueOnce(new Error("Balance unavailable."));
  render(<PqSendFlow {...props} />);
  fill(SECOND, "1");
  fireEvent.click(button("Max"));
  expect((await screen.findByRole("alert")).textContent).toContain("does not cover");
  expect(readAmount()).toBe("");
  expect(button("Review transaction").disabled).toBe(true);
  fireEvent.click(button("Max"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Balance unavailable."));
  behavior.tamperPreview = preview => { preview.fee = "1"; };
  fireEvent.click(button("Max"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/fee could not be verified/));
  expect(drafts.size).toBe(0);
  expect(readAmount()).toBe("");
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(named("id_signed_submit")).toHaveLength(0);
});

test("a lock during the balance read discards a late Max result", async () => {
  const props = sendProps();
  let resolve!: (value: bigint) => void;
  props.operations.balance.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  render(<PqSendFlow {...props} />);
  fill(SECOND, "");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(props.operations.balance).toHaveBeenCalled());
  await act(async () => { lockAll(); resolve(SPENDABLE); });
  expect(readAmount()).toBe("");
  expect(drafts.size).toBe(0);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("a computed amount belongs to its sender and a manual amount cancels Max", async () => {
  const props = sendProps();
  const view = render(<PqSendFlow {...props} key={WALLET.id} />);
  fill(FIRST, "");
  fireEvent.click(button("Max"));
  await screen.findByText(/Both are checked again on review/);
  fireEvent.change(screen.getByLabelText("From wallet"), { target: { value: SECOND_WALLET.id } });
  view.rerender(<PqSendFlow {...props} selected={SECOND_WALLET} key={SECOND_WALLET.id} />);
  expect(readAmount()).toBe("");
  expect(screen.queryByText(/Both are checked again on review/)).toBeNull();
  fireEvent.change(screen.getByLabelText("From wallet"), { target: { value: WALLET.id } });
  view.rerender(<PqSendFlow {...props} key={WALLET.id} />);
  fireEvent.click(button("Max"));
  await screen.findByText(/Both are checked again on review/);
  fill(FIRST, "2");
  fireEvent.click(button("Review transaction"));
  expect(within(await findReview()).getByText(/2 ROOT · 2000000000000000000 base units/)).toBeTruthy();
  // Two Max quotes and a fresh check for the typed amount.
  expect(props.operations.balance).toHaveBeenCalledTimes(3);
});

test.each([true, false])("the current sender as a recipient keeps its wallet identity (contact %s)", saved => {
  const alias = { ...CONTACT, address: WALLET.address };
  const props = { ...sendProps(), wallets: [WALLET, SECOND_WALLET], contacts: saved ? [alias] : [], privateMode: false };
  const view = render(<PqSendFlow {...props} />);
  fill(WALLET.address, "1");
  const hint = () => document.querySelector(".send-contact");
  expect(hint()?.textContent).toContain("My wallet " + WALLET.name);
  expect(hint()?.textContent).not.toContain("Saved as");
  expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(WALLET.address);
  fireEvent.click(screen.getByRole("button", { name: "Choose from contacts and wallets" }));
  const choices = within(screen.getByRole("group", { name: "My wallets" })).getAllByRole("button");
  expect(choices).toHaveLength(1);
  expect(choices[0]?.textContent).toContain(SECOND_WALLET.name);
  fireEvent.keyDown(screen.getByLabelText("Recipient address"), { key: "Escape" });
  expect(hint()?.textContent).toContain("My wallet");
  view.rerender(<PqSendFlow {...props} privateMode />);
  expect(hint()).toBeNull();
  expect(named("id_draft_transfer")).toHaveLength(0);
});

test.each([["My wallet", SECOND_WALLET], ["Tracked wallet", WATCH]] as const)(
  "wallet identity takes priority over an exact contact alias (%s)", (label, wallet) => {
    const alias = { ...CONTACT, address: wallet.address };
    const props = { ...sendProps(), wallets: [WALLET, wallet], contacts: [alias], privateMode: false };
    const view = render(<PqSendFlow {...props} />);
    fill(wallet.address, "1");
    const hint = () => document.querySelector(".send-contact");
    expect(hint()?.textContent).toContain(label + " " + wallet.name);
    expect(hint()?.textContent).not.toContain(alias.name);
    expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(wallet.address);
    view.rerender(<PqSendFlow {...props} privateMode />);
    expect(hint()).toBeNull();
    view.rerender(<PqSendFlow {...props} wallets={[...props.wallets, { ...wallet, id: "extra", name: "Spare" }]} />);
    expect(hint()).toBeNull();
    expect(named("id_draft_transfer")).toHaveLength(0);
  },
);

test("Send identifies a single saved contact only for an exact address when balances are visible", () => {
  const contact = { id: "a", name: "Ari", address: FIRST, note: "" };
  const props = { profileId: "profile", selected: WALLET, contacts: [contact], privateMode: false, net, setting: SETTING, onChanged, onExit() {} };
  const view = render(<PqSendFlow {...props} />);
  fill(FIRST.slice(0, -1), "1");
  expect(screen.queryByText("Ari")).toBeNull();
  fill(FIRST, "1");
  expect(screen.getByText("Ari")).toBeTruthy();
  expect((screen.getByLabelText("Recipient address") as HTMLInputElement).value).toBe(FIRST);
  view.rerender(<PqSendFlow {...props} privateMode />);
  expect(screen.queryByText("Ari")).toBeNull();
  view.rerender(<PqSendFlow {...props} contacts={[contact, { ...contact, id: "b", name: "Bo" }]} />);
  expect(screen.queryByText("Ari")).toBeNull();
  expect(screen.queryByText("Bo")).toBeNull();
  expect(named("id_draft_transfer")).toHaveLength(0);
});

test("the review shows the id, the operation, the sender, every recipient and amount, the fee and floor, the nonce, the memo and the network, never a signature", async () => {
  mount();
  expect(document.querySelector('input[type="password"]')).toBeNull();
  fill(FIRST, "1.5");
  fireEvent.change(screen.getByPlaceholderText("A note for this transfer"), { target: { value: "rent" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const facts = within(await findReview());
  const id = hash(2);
  expect(facts.getByText("Transfer of ROOT")).toBeTruthy();
  expect(facts.getByText(id)).toBeTruthy();
  expect(facts.getByText(OWN)).toBeTruthy();
  expect(facts.getByText(FIRST)).toBeTruthy();
  expect(facts.getByText("1.5 ROOT · 1500000000000000000 base units")).toBeTruthy();
  expect(facts.getByText("rent")).toBeTruthy();
  expect(facts.getByText(/^0\.040375 ROOT/)).toBeTruthy();
  expect(facts.getByText(/network's fee floor \(0\.040375 ROOT\)/)).toBeTruthy();
  expect(facts.getByText("7")).toBeTruthy();
  expect(facts.getByText("devnet · chain 27668")).toBeTruthy();
  expect(facts.getByText("Required balance").nextElementSibling?.textContent).toBe("1.540375 ROOT");
  expect(facts.getByText("Net debit").nextElementSibling?.textContent).toBe("1.540375 ROOT");
  expect(document.body.textContent).not.toMatch(/signature|witness|signingPayload/i);
  // Nothing was signed or sent to reach the review.
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(named("id_signed_submit")).toHaveLength(0);
});

test.each(["short", "error", "negative", "overflow", "missing"] as const)("manual payment stops at review on a %s balance", async failure => {
  const props = sendProps();
  const required = 10n ** 18n + BigInt(FLOOR);
  const read = props.operations.balance;
  if (failure === "error") read.mockRejectedValue(new Error("Private account data"));
  else read.mockResolvedValue(failure === "short" ? required - 1n : failure === "negative" ? -1n : 1n << 128n);
  render(<PqSendFlow {...props} privateMode balance={required} operations={failure === "missing" ? undefined : props.operations} />);
  fill(FIRST, "1");
  fireEvent.click(button("Review transaction"));
  expect((await screen.findByRole("alert")).textContent).toBe(failure === "short"
    ? "The account does not hold enough ROOT for this amount and the fee."
    : "The available balance could not be checked.");
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(drafts.size).toBe(0);
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(readAmount()).toBe("1");
});

test("manual payment funds all recipients before any credits to the sender", async () => {
  const props = sendProps();
  props.operations.balance.mockResolvedValue(10n ** 18n + BigInt(FLOOR));
  render(<PqSendFlow {...props} />);
  fireEvent.click(button("Multiple recipients"));
  [[OWN, "1"], [FIRST, "0.000000000000000001"]].forEach(([address, amount], index) => {
    fireEvent.change(screen.getByLabelText(`Recipient ${index + 1}`), { target: { value: address } });
    fireEvent.change(screen.getByLabelText(`Amount in ROOT for recipient ${index + 1}`), { target: { value: amount } });
  });
  fireEvent.click(button("Review transaction"));
  expect((await screen.findByRole("alert")).textContent).toBe("The account does not hold enough ROOT for this amount and the fee.");
  expect(drafts.size).toBe(0);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test.each(["exact", "short", "error", "lock"] as const)("manual payment rechecks the balance before signing with %s funds", async mode => {
  const props = sendProps();
  const required = 10n ** 18n + BigInt(FLOOR);
  const read = props.operations.balance.mockResolvedValueOnce(required);
  if (mode === "error") read.mockRejectedValueOnce(new Error("Private account data"));
  else if (mode === "lock") read.mockImplementationOnce(async () => { lockAll(); return required; });
  else read.mockResolvedValueOnce(mode === "exact" ? required : required - 1n);
  render(<PqSendFlow {...props} privateMode />);
  fill(FIRST, "1");
  fireEvent.click(button("Review transaction"));
  await findReview();
  fireEvent.click(button("Sign and send"));
  if (mode === "exact") {
    await screen.findByText(/Sent to the network/);
    expect(named("id_draft_sign")).toHaveLength(1);
    expect(named("id_signed_submit")).toHaveLength(1);
  } else {
    expect((await screen.findByRole("alert")).textContent).toBe(mode === "error"
      ? "The available balance could not be checked."
      : mode === "lock" ? "The wallet or connection changed. Review the transfer again."
      : "The account does not hold enough ROOT for this amount and the fee.");
    expect(named("id_draft_sign")).toHaveLength(0);
    expect(named("id_signed_submit")).toHaveLength(0);
    expect(readAmount()).toBe("1");
  }
  expect(read).toHaveBeenCalledTimes(2);
  expect(drafts.size).toBe(0);
});

test("a self-payment requires the full amount and fee but only debits the fee", async () => {
  const facts = within(await reachReview(OWN, "100"));
  expect(facts.getByText("Network fee").nextElementSibling?.textContent).toMatch(/^0\.040375 ROOT/);
  expect(facts.getByText("Required balance").nextElementSibling?.textContent).toBe("100.040375 ROOT");
  expect(facts.getByText("Net debit").nextElementSibling?.textContent).toBe("0.040375 ROOT");
  expect([...drafts.values()][0].outputs).toEqual([{ address: OWN, amount: "100000000000000000000" }]);
  fireEvent.click(button("Sign and send"));
  const receipt = (await screen.findByText(/Waiting for a block/)).parentElement!;
  expect(receipt.textContent).toContain("If included, 0.040375 ROOT will leave the account, fee included.");
  expect(receipt.textContent).not.toContain("100.040375 ROOT");
});

test("repeated self-payments leave a single external base unit and the fee in the net debit", async () => {
  mount();
  fireEvent.click(button("Multiple recipients"));
  fireEvent.click(button("Add recipient"));
  const rows = [[OWN, "60"], [FIRST, "0.000000000000000001"], [OWN, "40"]];
  rows.forEach(([address, amount], index) => {
    fireEvent.change(screen.getByLabelText(`Recipient ${index + 1}`), { target: { value: address } });
    fireEvent.change(screen.getByLabelText(`Amount in ROOT for recipient ${index + 1}`), { target: { value: amount } });
  });
  fireEvent.click(button("Review transaction"));
  const facts = within(await findReview());
  expect(facts.getByText("Required balance").nextElementSibling?.textContent).toBe("100.040375000000000001 ROOT");
  expect(facts.getByText("Net debit").nextElementSibling?.textContent).toBe("0.040375000000000001 ROOT");
  expect(facts.getAllByText(OWN)).toHaveLength(3);
  expect(facts.getByText(FIRST)).toBeTruthy();
  expect([...drafts.values()][0].outputs).toEqual(rows.map(([address, amount]) => ({ address, amount: parse(amount)!.baseUnits })));
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("Max to the sender still reserves the full balance before crediting the payment back", async () => {
  render(<PqSendFlow {...sendProps()} />);
  fill(OWN, "");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe("249.832250000000000001"));
  fireEvent.click(button("Review transaction"));
  const facts = within(await findReview());
  expect(facts.getByText("Required balance").nextElementSibling?.textContent).toBe("249.872625000000000001 ROOT");
  expect(facts.getByText("Net debit").nextElementSibling?.textContent).toBe("0.040375 ROOT");
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("a registered name resolving to the sender credits the same account", async () => {
  namedSend(vi.fn(async () => OWN));
  fill("alder", "1");
  await screen.findByText("alder");
  fireEvent.click(button("Review transaction"));
  const facts = within(await findReview());
  expect(facts.getByText("Required balance").nextElementSibling?.textContent).toBe("1.040375 ROOT");
  expect(facts.getByText("Net debit").nextElementSibling?.textContent).toBe("0.040375 ROOT");
});

test("the review writes a hidden character of the memo as its code point and says how many bytes the memo is", async () => {
  mount();
  fill(FIRST, "1.5");
  // "42" followed by the Hangul filler, drawn as a blank: five bytes, not two.
  fireEvent.change(screen.getByPlaceholderText("A note for this transfer"), { target: { value: "42\u3164" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const facts = within(await findReview());
  expect(facts.getByText("42\\u{3164}")).toBeTruthy();
  expect(facts.queryByText("42")).toBeNull();
  expect(facts.getByText("5 bytes, shown exactly as signed")).toBeTruthy();
});

test("an account signed by other keys than its own (a rotation, a second key, a multisig) drafts the send with the account signer", async () => {
  const signer = vi.fn(async () => { keys.add(77); return 77; });
  mount(WALLET, signer);
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  expect(signer).toHaveBeenCalledTimes(1);
  expect(named("id_draft_transfer")[0]!.args["key"]).toBe(77);
});

test.each(["funded", "over limit"] as const)("the draft preserves parsed base units and output order (%s)", async mode => {
  const props = sendProps();
  const maximum = (1n << 128n) - 1n;
  props.operations.balance.mockResolvedValue(maximum);
  render(<PqSendFlow {...props} />);
  // The largest single amount can be parsed, but cannot also fund another output and a fee.
  const amount = mode === "funded" ? maximum - BigInt(FLOOR) - 1n : maximum;
  const decimal = format(String(amount));
  fireEvent.click(screen.getByRole("button", { name: "Multiple recipients" }));
  fireEvent.change(screen.getByLabelText("Recipient 1"), { target: { value: FIRST } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT for recipient 1"), { target: { value: "0.000000000000000001" } });
  fireEvent.change(screen.getByLabelText("Recipient 2"), { target: { value: SECOND } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT for recipient 2"), { target: { value: decimal } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  if (mode === "over limit") {
    expect((await screen.findByRole("alert")).textContent).toBe("The account does not hold enough ROOT for this amount and the fee.");
    expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
    expect(drafts.size).toBe(0);
  } else {
    const facts = within(await findReview());
    expect(facts.getByText("0.000000000000000001 ROOT · 1 base units")).toBeTruthy();
    expect(facts.getByText(`${decimal} ROOT · ${amount} base units`)).toBeTruthy();
  }
  expect(named("id_amount_parse").map(call => call.args["text"])).toEqual(["0.000000000000000001", decimal]);
  const sent = named("id_draft_transfer");
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]!.args["outputs"] as string)).toEqual([{ address: FIRST, amount: "1" }, { address: SECOND, amount: amount.toString() }]);
  expect(sent[0]!.args["memo"]).toBeNull();
});

test("while the profile vault is unlocked, the key opens natively via vault_unlock_wallet with no password prompt", async () => {
  await reachReview();
  expect(named("vault_unlock_wallet")).toHaveLength(1);
  expect(named("wallet_unlock")).toHaveLength(0);
  expect(document.querySelector('input[type="password"]')).toBeNull();
});

test("a legacy wallet prompts once for its previous password, rejects wrong passwords, and upgrades cleanly on the right one", async () => {
  behavior.legacyWallet = true;
  mount();
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toContain("previous wallet password");
  expect(await screen.findByText("Previous password of Main")).toBeTruthy();
  expect(named("id_link_open")).toHaveLength(0);
  expect(named("id_draft_transfer")).toHaveLength(0);

  // Wrong legacy password fails cleanly and clears the field.
  typePassword("not the password");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The password is wrong, or this keystore is damaged.");
  expect((document.querySelector('input[type="password"]') as HTMLInputElement).value).toBe("");
  expect(named("id_draft_transfer")).toHaveLength(0);

  // Right legacy password upgrades and proceeds to review.
  typePassword(PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  expect(named("vault_unlock_legacy_wallet")).toHaveLength(2);
  expect(text(named("vault_unlock_legacy_wallet")[1]!.args["oldPassword"])).toBe(PASSWORD);
  expect(JSON.stringify(calls.filter(call => call.name !== "vault_unlock_legacy_wallet"))).not.toContain(PASSWORD);
});

test("a bad address or amount names its row and nothing is asked of the node", async () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Multiple recipients" }));
  fireEvent.change(screen.getByLabelText("Recipient 1"), { target: { value: FIRST } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT for recipient 1"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Recipient 2"), { target: { value: SECOND } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT for recipient 2"), { target: { value: "1e3" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toContain("amount of recipient 2");
  fireEvent.change(screen.getByLabelText("Amount in ROOT for recipient 2"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("recipient 2 must be more than zero"));
  fireEvent.change(screen.getByLabelText("Amount in ROOT for recipient 2"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Recipient 2"), { target: { value: `${SECOND.slice(0, -1)}q` } });
  expect(button("Review transaction").disabled).toBe(true);
  const error = screen.getByRole("alert");
  expect(error.textContent).toContain("Recipient 2: This is not an address of the connected network");
  expect(screen.getByLabelText("Recipient 2").getAttribute("aria-describedby")).toBe(error.id);
  expect(named("id_draft_transfer")).toHaveLength(0);
  expect(named("id_link_open")).toHaveLength(0);
});

test("changing any field after the preview needs a new preview: the draft is dropped and the new one is signed", async () => {
  await reachReview(FIRST, "1");
  const first = [...drafts.keys()][0]!;
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  await waitFor(() => expect(drafts.size).toBe(0));
  expect(named("id_draft_release")[0]!.args["draft"]).toBe(first);
  // The screen is the details again: no confirm button until a new review.
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const facts = within(await findReview());
  expect(facts.getByText("2 ROOT · 2000000000000000000 base units")).toBeTruthy();
  // The key stayed open: the second review reused it without unlocking again.
  expect(named("vault_unlock_wallet")).toHaveLength(1);
  const second = [...drafts.keys()][0]!;
  expect(second).not.toBe(first);
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByText(/Sent to the network/);
  expect(named("id_draft_sign").map(call => call.args["draft"])).toEqual([second]);
});

test("a preview that pays something else than the form is refused before anything is signed", async () => {
  behavior.tamperPreview = preview => { (preview["operation"] as { outputs: Output[] }).outputs[0]!.amount = "2000000000000000000"; };
  await act(async () => { mount(); });
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The preview pays other recipients or amounts than the form. Nothing was signed.");
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(drafts.size).toBe(0);
});

test("a signed transaction that does not match the preview aborts: nothing is sent and the draft is gone", async () => {
  behavior.sign = () => refuse("PreviewMismatch", {}, "the signed transaction is not the one that was shown: it was not sent");
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The signed transaction was not the one that was shown, so it was not sent.");
  expect(named("id_signed_submit")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  await waitFor(() => expect(drafts.size).toBe(0));
});

test("sending: the plugin signs the confirmed draft, sends it, and the result follows the transaction to finality", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await reachReview();
  const draft = [...drafts.keys()][0]!;
  const id = [...drafts.values()][0]!.id;
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect((await screen.findByText(/Sent to the network. Waiting for a block/)).textContent).toBeTruthy();
  expect(named("id_draft_sign").map(call => call.args["draft"])).toEqual([draft]);
  expect(named("id_signed_submit")).toHaveLength(1);
  expect(screen.getAllByText(id).length).toBeGreaterThan(0);
  expect(onChanged).toHaveBeenCalled();
  expect(screen.getByText("If included, 1.040375 ROOT will leave the account, fee included.")).toBeTruthy();
  expect(screen.queryByText(/left the account/)).toBeNull();
  // The sender's history is asked for the id; first nothing, then in a block, then final.
  chain.history.mockResolvedValueOnce({ entries: [{ id, height: 12, finalized: false }], total: 1, nextOffset: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
  expect(await screen.findByText("In block 12. Not final yet.")).toBeTruthy();
  expect(screen.getByText("1.040375 ROOT left the account, fee included.")).toBeTruthy();
  expect(screen.queryByText(/If included/)).toBeNull();
  chain.history.mockResolvedValue({ entries: [{ id, height: 12, finalized: true }], total: 1, nextOffset: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
  expect(await screen.findByText("In block 12, and final.")).toBeTruthy();
  expect(screen.getByText("1.040375 ROOT left the account, fee included.")).toBeTruthy();
  expect(chain.history.mock.calls[0]![0]).toBe(OWN);
  // Settled: no more reads.
  const reads = chain.history.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(chain.history.mock.calls.length).toBe(reads);
  // Nothing of a signature was on the screen at any step.
  expect(document.body.textContent).not.toMatch(/signature|witness|signingPayload/i);
});

test("a network without finality is never called final", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await reachReview();
  const id = [...drafts.values()][0]!.id;
  chain.history.mockResolvedValue({ entries: [{ id, height: 9, finalized: null }], total: 1, nextOffset: null });
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect(await screen.findByText("In block 9. Not final: this network has no finality.")).toBeTruthy();
  expect(screen.getByText("1.040375 ROOT left the account, fee included.")).toBeTruthy();
});

test("finality that comes 14.4 minutes after inclusion is still shown; a watch that ends unsettled says so and checks again on request", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await reachReview();
  const id = [...drafts.values()][0]!.id;
  chain.history.mockResolvedValue({ entries: [{ id, height: 12, finalized: false }], total: 1, nextOffset: null });
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect(await screen.findByText("In block 12. Not final yet.")).toBeTruthy();
  // Past the old 10 minute limit and the worst case of 14.4 minutes: still reading, nothing said about stopping.
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60_000); });
  expect(screen.queryByText(/Stopped checking/)).toBeNull();
  chain.history.mockResolvedValue({ entries: [{ id, height: 12, finalized: true }], total: 1, nextOffset: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_100); });
  expect(await screen.findByText("In block 12, and final.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
});

test("a watch that ends with the transaction not final says it stopped, points to Activity, and starts again on Check again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await reachReview();
  const id = [...drafts.values()][0]!.id;
  chain.history.mockResolvedValue({ entries: [{ id, height: 12, finalized: false }], total: 1, nextOffset: null });
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect(await screen.findByText("In block 12. Not final yet.")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(31 * 60_000); });
  expect((await screen.findByText(/Stopped checking\./)).textContent).toBe("Stopped checking. Open Activity to see where this stands.");
  const reads = chain.history.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
  expect(chain.history.mock.calls.length).toBe(reads);
  chain.history.mockResolvedValue({ entries: [{ id, height: 12, finalized: true }], total: 1, nextOffset: null });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText("In block 12, and final.")).toBeTruthy();
  expect(screen.queryByText(/Stopped checking/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
});

test("a node that gave no answer keeps the signed transaction: sending again sends the same one", async () => {
  behavior.submit = [() => refuse("NodeUnavailable", {}, "unreachable")];
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The node did not answer. The transaction may not have been received: send it again, it cannot be applied twice.");
  expect(named("id_draft_sign")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
  await screen.findByText(/Sent to the network/);
  // One signature, two sends of the same signed handle.
  expect(named("id_draft_sign")).toHaveLength(1);
  const sends = named("id_signed_submit").map(call => call.args["signed"]);
  expect(sends).toHaveLength(2);
  expect(sends[0]).toBe(sends[1]);
});

test("a refusal because the nonce is taken drops the signed transaction and asks for a new review", async () => {
  behavior.submit = [() => refuse("NotSent", { reason: "bad_nonce", refusal: "bad_nonce" })];
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Another transaction from this account was sent meanwhile, so this one's number is taken. Review the transfer again.");
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  expect(screen.getByRole("button", { name: "Review transaction" })).toBeTruthy();
  expect(signedFor.size).toBe(0);
});

test("after a taken nonce the form keeps its recipient, amount and memo", async () => {
  behavior.submit = [() => refuse("NotSent", { reason: "bad_nonce", refusal: "bad_nonce" })];
  mount();
  fill(FIRST, "1.5");
  fireEvent.change(screen.getByLabelText("Memo", { exact: false }), { target: { value: "rent" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByRole("alert");
  expect((screen.getByLabelText("Recipient address") as HTMLInputElement).value).toBe(FIRST);
  expect((screen.getByLabelText("Amount in ROOT") as HTMLInputElement).value).toBe("1.5");
  expect((screen.getByLabelText("Memo", { exact: false }) as HTMLTextAreaElement).value).toBe("rent");
  expect(document.querySelector('input[type="password"]')).toBeNull();
});

test("a full pool says nothing was sent and offers to send the same transaction again", async () => {
  behavior.submit = [() => refuse("NotSent", { reason: "pool_full" })];
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The network's waiting list is full right now. Nothing was sent. Try again in a moment.");
  expect(screen.getByRole("button", { name: "Send again" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Do not send" }));
  await waitFor(() => expect(signedFor.size).toBe(0));
  expect(screen.getByRole("button", { name: "Review transaction" })).toBeTruthy();
});

test("a lock between the review and the signing refuses with the wallet's own sentence and signs nothing", async () => {
  await reachReview();
  await act(async () => { lockAllPq(); });
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The wallet is locked. Unlock the profile or try again.");
  expect(named("id_signed_submit")).toHaveLength(0);
});

test("an answer that never came never says that nothing was sent: the transaction may be admitted", async () => {
  behavior.submit = [() => refuse("Timeout", {}, "no answer")];
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The node did not answer. The transaction may not have been received: send it again, it cannot be applied twice.");
  fireEvent.click(screen.getByRole("button", { name: "Do not send" }));
  await waitFor(() => expect(signedFor.size).toBe(0));
  const said = (await screen.findByRole("alert")).textContent ?? "";
  expect(said).toBe("The network may already have received this transaction. Look at the activity before sending anything again.");
  expect(said).not.toMatch(/Nothing was sent/);
  expect(document.body.textContent).not.toMatch(/Nothing was sent/);
});

test("a failed retry after an answer that never came keeps the uncertainty, and Cancel still does not say that nothing was sent", async () => {
  behavior.submit = [() => refuse("Timeout", {}, "no answer"), () => refuse("NotSent", { reason: "pool_full", refusal: "pool_full" })];
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByText(/The node did not answer/);
  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(named("id_signed_submit")).toHaveLength(2));
  const retried = (await screen.findByRole("alert")).textContent ?? "";
  expect(retried).toContain("The network may already have received this transaction.");
  expect(retried).not.toMatch(/Nothing was sent/);
  fireEvent.click(screen.getByRole("button", { name: "Do not send" }));
  await waitFor(() => expect(signedFor.size).toBe(0));
  const said = (await screen.findByRole("alert")).textContent ?? "";
  expect(said).toBe("The network may already have received this transaction. Look at the activity before sending anything again.");
  expect(document.body.textContent).not.toMatch(/Nothing was sent/);
});

test("a self-payment already in the pool keeps its conditional net debit until inclusion", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  behavior.submit = [() => refuse("NotSent", { refusal: "already_in_pool" })];
  await reachReview(OWN, "100");
  const id = [...drafts.values()][0].id;
  fireEvent.click(button("Sign and send"));
  expect(await screen.findByText("If included, 0.040375 ROOT will leave the account, fee included.")).toBeTruthy();
  chain.history.mockResolvedValue({ entries: [{ id, height: 12, finalized: false }], total: 1, nextOffset: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
  expect(await screen.findByText("In block 12. Not final yet.")).toBeTruthy();
  expect(screen.getByText("0.040375 ROOT left the account, fee included.")).toBeTruthy();
  expect(named("id_signed_submit")).toHaveLength(1);
});

test("a node that says it already holds the transaction admitted it: the screen follows it instead of failing", async () => {
  for (const refusal of ["already_in_pool", "already_confirmed"]) {
    cleanup(); lockAll(); calls = []; drafts = new Map(); signedFor = new Map();
    behavior.submit = [() => refuse("NotSent", { reason: refusal, refusal })];
    await reachReview();
    fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
    expect((await screen.findByText(/Sent to the network. Waiting for a block/)).textContent).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    expect(named("id_signed_submit")).toHaveLength(1);
    expect(onChanged).toHaveBeenCalled();
  }
});

test("a fee below the floor, as the node's stable code says it, drops the signed transaction and asks for a new review", async () => {
  behavior.submit = [() => refuse("NotSent", { reason: "fee_below_floor", refusal: "fee_below_floor" })];
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The fee is below what the network asks now. Review the transfer again to see the new fee.");
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  expect(signedFor.size).toBe(0);
});

test("a lock after signing wipes the signed transaction natively: the screen stays and says the transaction may have arrived", async () => {
  behavior.submit = [() => refuse("NodeUnavailable", {}, "unreachable")];
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByRole("button", { name: "Send again" });
  expect(signedFor.size).toBe(1);
  // The lock: the plugin drops every key, draft and signed transaction.
  await act(async () => { lockAll(); });
  await waitFor(() => expect(named("wallet_lock").length).toBeGreaterThan(0));
  expect(signedFor.size).toBe(0);
  // The first try got no answer, so the screen keeps that the node may hold the transaction.
  expect((await screen.findByRole("alert")).textContent).toBe("The network may already have received this transaction. Look at the activity before sending anything again.");
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  expect(screen.getByRole("button", { name: "Review transaction" })).toBeTruthy();
});

test("a lock the plugin did not confirm blocks the next review until one is confirmed", async () => {
  await reachReview();
  native.invoke.mockImplementation((command: string, args: Record<string, unknown>) => command.endsWith("wallet_lock") ? Promise.reject({ code: "Unavailable", message: "x", details: {} }) : fake(command, args));
  await act(async () => { lockAll(); });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/could not confirm that its keys were wiped/);
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(named("id_signed_submit")).toHaveLength(0);
});

test("a lock while the form is open keeps the screen and what was typed, drops the review and lets the holder review again", async () => {
  mount();
  fill(FIRST, "2.5");
  fireEvent.change(screen.getByLabelText("Memo", { exact: false }), { target: { value: "rent" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  expect(askedOnLock("stay")).toBe(true);
  expect(askedOnLock("close")).toBe(false);
  await act(async () => { lockAll(); });
  await waitFor(() => expect(screen.queryByLabelText("What you sign")).toBeNull());
  expect(drafts.size).toBe(0);
  expect((screen.getByLabelText("Recipient address") as HTMLInputElement).value).toBe(FIRST);
  expect((screen.getByLabelText("Amount in ROOT") as HTMLInputElement).value).toBe("2.5");
  expect((screen.getByLabelText("Memo", { exact: false }) as HTMLTextAreaElement).value).toBe("rent");
  expect((await screen.findByText("Your details are kept. Click Review transaction to continue.")).getAttribute("role")).toBe("status");
  // Reviewing again opens the key via the unlocked profile vault and builds a new review.
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  await waitFor(() => expect(screen.queryByText("Your details are kept. Click Review transaction to continue.")).toBeNull());
});

test("a lock after the transfer was sent leaves its outcome on screen", async () => {
  await reachReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByRole("button", { name: "Done" });
  expect(askedOnLock("keep")).toBe(true);
  await act(async () => { lockAll(); });
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
});

test.each(["same", "profile", "wallet", "genesis", "chain", "node", "indexer", "kind"] as const)(
  "the unsent payment stays with the same wallet and network after reconnecting (%s)", change => {
    const props = sendProps();
    const first = render(<PqSendFlow {...props} />);
    fill(FIRST, "7");
    fireEvent.change(screen.getByLabelText(/^Memo/), { target: { value: "lunch" } });
    first.unmount();

    const changes: Partial<Record<typeof change, Partial<NetworkSetting>>> = {
      genesis: { nethash: "cd".repeat(32) }, chain: { chainId: "17668" },
      node: { relay: SETTING.relay + "/another" }, indexer: { indexer: SETTING.relay + "/history" },
      kind: { kind: "testnet" },
    };
    render(<PqSendFlow {...props} profileId={change === "profile" ? "second" : props.profileId}
      selected={change === "wallet" ? SECOND_WALLET : WALLET} setting={{ ...SETTING, ...changes[change] }} />);

    const label = change === "chain" ? "Amount in tROOT" : "Amount in ROOT";
    expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe(change === "same" ? "7" : "");
    expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(change === "same" ? FIRST : "");
    expect(screen.getByLabelText<HTMLTextAreaElement>(/^Memo/).value).toBe(change === "same" ? "lunch" : "");
  },
);

test("the details survive the page going away and coming back, and end with the flow", async () => {
  const first = mount();
  fill(FIRST, "3");
  fireEvent.change(screen.getByLabelText("Memo", { exact: false }), { target: { value: "lunch" } });
  first.unmount();
  mount();
  expect((screen.getByLabelText("Recipient address") as HTMLInputElement).value).toBe(FIRST);
  expect((screen.getByLabelText("Amount in ROOT") as HTMLInputElement).value).toBe("3");
  expect((screen.getByLabelText("Memo", { exact: false }) as HTMLTextAreaElement).value).toBe("lunch");
  // Another wallet or profile does not see it, and Cancel drops it.
  expect(savedSendForm("profile", "other-wallet", SETTING)).toBeNull();
  expect(savedSendForm("other-profile", WALLET.id, SETTING)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
  expect(savedSendForm("profile", WALLET.id, SETTING)).toBeNull();
});

test("a payment refresh withholds the balance and block on another send form", () => {
  const page = (privateMode: boolean) => <PqSendFlow profileId="profile" selected={WALLET} contacts={[]} privateMode={privateMode}
    net={net} setting={SETTING} balance={null} height={83n} onChanged={onChanged} onExit={() => {}} />;
  const view = render(page(false));
  expect(screen.getByText("Updating…")).toBeTruthy();
  expect(screen.queryByText(/Read at block/)).toBeNull();
  view.rerender(page(true));
  expect(screen.queryByText("Updating…")).toBeNull();
  expect(screen.getByText("••••")).toBeTruthy();
});

test("the balance says at which block it was read and that the fee is on top", async () => {
  render(<PqSendFlow profileId="profile" selected={WALLET} contacts={[]} privateMode={false} net={net} setting={SETTING} balance={1_500_000_000n} height={1234n} onChanged={onChanged} onExit={() => {}} />);
  expect(screen.getByText(/available$/)).toBeTruthy();
  expect(screen.getByText(/Read at block 1,234\. The network fee is paid on top of what you send/)).toBeTruthy();
});

test("the screen names no relay and no chain: the link is opened by the profile's id, and a pin that is not saved refuses before any key opens", async () => {
  await reachReview();
  expect(named("id_link_open")[0]?.args).toEqual({ profile: "profile" });
  cleanup(); calls = []; drafts = new Map(); signedFor = new Map();
  lockAll();
  render(<PqSendFlow profileId="profile" selected={WALLET} contacts={[]} privateMode={false} net={net} setting={{ kind: "custom", relay: "http://127.0.0.1:27669/api" }} onChanged={onChanged} onExit={() => {}} />);
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/chain is not confirmed yet/);
  expect(named("vault_unlock_wallet")).toHaveLength(0);
});

test("leaving the screen closes the link, which drops every draft and signed transaction", async () => {
  const view = await act(async () => mount());
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  view.unmount();
  await waitFor(() => expect(named("id_link_close")).toHaveLength(1));
});

test("a tracked address cannot send", async () => {
  mount({ ...WALLET, kind: "watch" });
  expect(await screen.findByText("Main cannot send")).toBeTruthy();
});

// ---- an answer that never came outlives the page (shared map of unsettled sends, transferSession.ts) ----
const EARLIER = "ee".repeat(32);
const ALREADY_IN_BLOCK = "This transaction is already in a block. It does not need to be sent again.";
const drafted = () => named("id_draft_transfer").length;
/** The order in which the fake plugin's `name` was first invoked, for comparing it with the indexer's reads. */
const invokedAt = (name: string) => native.invoke.mock.invocationCallOrder[native.invoke.mock.calls.findIndex(call => (call[0] as string).endsWith(`|${name}`))]!;

async function timeoutThenDoNotSend() {
  behavior.submit = [() => refuse("Timeout", {}, "no answer")];
  const view = mount();
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  const id = [...drafts.values()][0]!.id;
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  fireEvent.click(await screen.findByRole("button", { name: "Do not send" }));
  await waitFor(() => expect(signedFor.size).toBe(0));
  return { view, id };
}

test.each(["accepted", "refused", "timeout", "prior", "newer"] as const)("a pending payment blocks a second send on the same account until %s", async outcome => {
  if (outcome === "prior") holdUnresolved(OWN, EARLIER, CHAIN);
  let finish!: () => void;
  const reply = new Promise<void>(resolve => { finish = resolve; });
  behavior.submit = [async () => {
    await reply;
    if (outcome === "timeout") return refuse("Timeout");
    if (outcome === "refused" || outcome === "prior") return refuse("NotSent", { refusal: "pool_full" });
    return { id, broadcast: true };
  }];
  const view = mount();
  fill(FIRST, "1");
  fireEvent.click(button("Review transaction"));
  await findReview();
  const id = [...drafts.values()][0]!.id;
  fireEvent.click(button("Sign and send"));
  await waitFor(() => expect(named("id_signed_submit")).toHaveLength(1));
  view.unmount();
  const tracked = unresolvedSend(OWN, CHAIN);
  const another = mount(SECOND_WALLET);
  expect(screen.queryByRole("alert")).toBeNull();
  another.unmount();
  const elsewhere = render(<PqSendFlow {...sendProps()} setting={{ ...SETTING, nethash: "cd".repeat(32) }} />);
  expect(screen.queryByRole("alert")).toBeNull();
  elsewhere.unmount();
  mount();
  fill(FIRST, "1");
  const note = screen.queryByRole("alert")?.textContent;
  const blocked = button("Review transaction").disabled;
  fireEvent.click(button("Review transaction"));
  if (outcome === "newer") holdUnresolved(OWN, EARLIER, CHAIN);
  await act(async () => { finish(); await reply; });
  expect(tracked).toBe(id);
  expect(note).toBe("A payment is still being submitted. Wait for the result before sending again.");
  expect(blocked).toBe(true);
  expect(named("id_draft_transfer")).toHaveLength(1);
  expect(named("id_draft_sign")).toHaveLength(1);
  expect(named("id_signed_submit")).toHaveLength(1);
  const pending = outcome === "prior" || outcome === "newer" ? EARLIER : outcome === "timeout" ? id : undefined;
  expect(unresolvedSend(OWN, CHAIN)).toBe(pending);
  expect(screen.queryByRole("alert")?.textContent).toBe(pending ? MAY_HAVE_BEEN_RECEIVED : undefined);
  expect(button("Review transaction").disabled).toBe(false);
});

test("a pending payment guard ends when signing fails before submission", async () => {
  await reachReview();
  behavior.sign = () => refuse("KeyReleased");
  fireEvent.click(button("Sign and send"));
  await screen.findByRole("alert");
  expect(named("id_signed_submit")).toHaveLength(0);
  expect(unresolvedSend(OWN, CHAIN)).toBeUndefined();
  expect(button("Review transaction").disabled).toBe(false);
});

test("an answer that never came outlives the page: a new Send says so and looks the transaction up before anything new is drafted", async () => {
  const { view, id } = await timeoutThenDoNotSend();
  expect(unresolvedSend(OWN, CHAIN)).toBe(id);
  view.unmount();
  mount();
  // The restored form, with the warning, on the details.
  expect((await screen.findByRole("alert")).textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  expect((screen.getByLabelText("Recipient address") as HTMLInputElement).value).toBe(FIRST);
  expect((screen.getByLabelText("Amount in ROOT") as HTMLInputElement).value).toBe("1");
  native.invoke.mockClear(); chain.history.mockClear(); calls = [];
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  expect(chain.history).toHaveBeenCalled();
  expect(chain.history.mock.calls[0]![0]).toBe(OWN);
  expect(chain.history.mock.invocationCallOrder[0]!).toBeLessThan(invokedAt("id_draft_transfer"));
  // Not found: the review is made, and it keeps the warning.
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  expect(document.body.textContent).not.toMatch(/Nothing was sent/);
  expect(unresolvedSend(OWN, CHAIN)).toBe(id);
});

test("when the chain shows the earlier transaction it is settled: that press drafts nothing, the next one drafts as usual", async () => {
  const { view, id } = await timeoutThenDoNotSend();
  view.unmount();
  mount();
  calls = [];
  chain.history.mockResolvedValueOnce({ entries: [{ id, height: 5, finalized: true }], total: 1, nextOffset: null });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(ALREADY_IN_BLOCK));
  expect(drafted()).toBe(0);
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(unresolvedSend(OWN, CHAIN)).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  expect(drafted()).toBe(1);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed lookup drafts nothing and keeps the earlier send unsettled", async () => {
  holdUnresolved(OWN, EARLIER, CHAIN);
  mount();
  fill(FIRST, "1");
  chain.history.mockRejectedValueOnce(new Error("The indexer is offline."));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await waitFor(() => expect(chain.history).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByRole("button", { name: "Review transaction" }).closest("fieldset")!.disabled).toBe(false));
  expect(screen.getByRole("alert").textContent).toContain(MAY_HAVE_BEEN_RECEIVED);
  expect(drafted()).toBe(0);
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(unresolvedSend(OWN, CHAIN)).toBe(EARLIER);
});

test("Do not send and Edit details settle nothing: the earlier send stays unsettled and the next review keeps the warning", async () => {
  const { id } = await timeoutThenDoNotSend();
  expect(unresolvedSend(OWN, CHAIN)).toBe(id);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  await waitFor(() => expect(screen.queryByLabelText("What you sign")).toBeNull());
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  expect(unresolvedSend(OWN, CHAIN)).toBe(id);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  expect(unresolvedSend(OWN, CHAIN)).toBe(id);
});

test("a review dropped before signing settles nothing", async () => {
  holdUnresolved(OWN, EARLIER, CHAIN);
  const view = mount();
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  // The pin changed under the review: it is dropped and nothing is signed.
  view.rerender(<PqSendFlow profileId="profile" selected={WALLET} contacts={[]} privateMode={false} net={net} setting={{ ...SETTING, nethash: "cd".repeat(32) }} onChanged={onChanged} onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await waitFor(() => expect(screen.queryByLabelText("What you sign")).toBeNull());
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(unresolvedSend(OWN, CHAIN)).toBe(EARLIER);
});

test.each(["returned", "already in pool"])("admission (%s) leaves both reminders for the next Send", async response => {
  const profile = testReminders([EARLIER], OWN, CHAIN);
  const props = sendProps();
  const page = () => render(<PqSendFlow {...props} operations={{ ...props.operations, reminders: profile.open }} />);
  if (response === "already in pool") behavior.submit = [() => refuse("NotSent", { reason: "already_in_pool", refusal: "already_in_pool" })];
  page();
  await screen.findByText(/An earlier transaction may still go through/);
  fill(FIRST, "1");
  expect(button("Review transaction").disabled).toBe(true);
  fireEvent.click(button("Check again"));
  fireEvent.click(await screen.findByRole("checkbox", { name: /I checked Activity/ }));
  expect(named("id_draft_transfer")).toHaveLength(0);
  fireEvent.click(button("Review new transaction"));
  await findReview();
  const id = [...drafts.values()][0]!.id;
  expect(screen.getByText(/Older wallet versions/)).toBeTruthy();
  fireEvent.click(button("Sign and send"));
  await screen.findByText(/Sent to the network/);
  expect(profile.ids()).toEqual([EARLIER, id]);
  cleanup();
  forgetReminders();
  page();
  await screen.findByText(/An earlier transaction may still go through/);
  fireEvent.click(button("Check again"));
  await screen.findByRole("checkbox", { name: /I checked each earlier/ });
  expect(screen.getByText(EARLIER)).toBeTruthy();
  expect(screen.getByText(id)).toBeTruthy();
  expect(named("id_signed_submit")).toHaveLength(1);
});

test("a failed profile write releases the signed transfer without contacting the network", async () => {
  const profile = testReminders([], OWN, CHAIN);
  profile.store.record.mockRejectedValueOnce(new Error("Disk"));
  const props = sendProps();
  render(<PqSendFlow {...props} operations={{ ...props.operations, reminders: profile.open }} />);
  fill(FIRST, "1");
  await waitFor(() => expect(button("Review transaction").disabled).toBe(false));
  fireEvent.click(button("Review transaction"));
  await findReview();
  fireEvent.click(button("Sign and send"));
  await screen.findByText(/This attempt was not sent/);
  expect(named("id_signed_submit")).toHaveLength(0);
  expect(named("id_signed_release")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("Recipient address").value).toBe(FIRST);
});

test("Send again repeats the kept transaction after a failed connection check", async () => {
  let connected = true;
  const profile = testReminders([], OWN, CHAIN);
  Object.assign(profile.store, { open: () => true, current: () => connected });
  // The node does not answer, and the wallet's own check of the network fails in the same outage.
  behavior.submit = [() => { connected = false; return refuse("Timeout", {}, "no answer"); }];
  const props = sendProps();
  render(<PqSendFlow {...props} operations={{ ...props.operations, reminders: profile.open }} />);
  fill(FIRST, "1");
  await waitFor(() => expect(button("Review transaction").disabled).toBe(false));
  fireEvent.click(button("Review transaction"));
  await findReview();
  const id = [...drafts.values()][0]!.id;
  fireEvent.click(button("Sign and send"));
  await screen.findByRole("button", { name: "Send again" });

  // Still offline: nothing goes out, and the signed transaction stays.
  fireEvent.click(button("Send again"));
  await screen.findByText(/Could not send the transaction again/);
  expect(named("id_signed_submit")).toHaveLength(1);
  expect(named("id_signed_release")).toHaveLength(0);

  connected = true;
  await waitFor(() => expect(button("Send again").disabled).toBe(false));
  fireEvent.click(button("Send again"));
  await screen.findByText(/Sent to the network/);
  expect(named("id_signed_submit")).toHaveLength(2);
  expect(named("id_draft_sign")).toHaveLength(1);
  expect(profile.ids()).toEqual([id]);
});

test("a refused nonce after an answer that never came keeps the send unsettled", async () => {
  holdUnresolved(OWN, EARLIER, CHAIN);
  behavior.submit = [() => refuse("NotSent", { reason: "bad_nonce", refusal: "bad_nonce" })];
  mount();
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(MAY_HAVE_BEEN_RECEIVED));
  expect(unresolvedSend(OWN, CHAIN)).toBe(EARLIER);
  expect(document.body.textContent).not.toMatch(/Nothing was sent/);
});

test("a definite refusal of a new transfer leaves the earlier unanswered send tracked, and the next review finds it in a block", async () => {
  holdUnresolved(OWN, EARLIER, CHAIN);
  behavior.submit = [() => refuse("NotSent", { reason: "bad_nonce", refusal: "bad_nonce" })];
  mount();
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(MAY_HAVE_BEEN_RECEIVED));
  expect(unresolvedSend(OWN, CHAIN)).toBe(EARLIER);
  // The earlier send is final on the chain: the next review says so and drafts nothing.
  calls = [];
  chain.history.mockResolvedValueOnce({ entries: [{ id: EARLIER, height: 5, finalized: true }], total: 1, nextOffset: null });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(ALREADY_IN_BLOCK));
  expect(drafted()).toBe(0);
  expect(unresolvedSend(OWN, CHAIN)).toBeUndefined();
});

test("a refusal that keeps the signed transaction also leaves the earlier unanswered send tracked", async () => {
  holdUnresolved(OWN, EARLIER, CHAIN);
  behavior.submit = [() => refuse("NotSent", { reason: "pool_full" })];
  mount();
  fill(FIRST, "1");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await findReview();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByRole("button", { name: "Send again" });
  expect(unresolvedSend(OWN, CHAIN)).toBe(EARLIER);
  expect(screen.getByRole("alert").textContent).toContain(MAY_HAVE_BEEN_RECEIVED);
});

test("the unsettled send belongs to the address: another wallet entry or profile with that address starts unknown, another address does not", async () => {
  holdUnresolved(OWN, EARLIER, CHAIN);
  render(<PqSendFlow profileId="other-profile" selected={{ ...WALLET, id: "other-wallet" }} contacts={[]} privateMode={false} net={net} setting={SETTING} onChanged={onChanged} onExit={() => {}} />);
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  cleanup();
  render(<PqSendFlow profileId="profile" selected={{ ...WALLET, id: "second-wallet", address: SECOND }} contacts={[]} privateMode={false} net={net} setting={SETTING} onChanged={onChanged} onExit={() => {}} />);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a lock settles nothing: the send stays unsettled for the next session", async () => {
  const { id } = await timeoutThenDoNotSend();
  await act(async () => { lockAll(); });
  expect(unresolvedSend(OWN, CHAIN)).toBe(id);
  cleanup();
  mount();
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
});

test("a send of another operation flow that got no answer shows on Send too", async () => {
  const key = counter++; keys.add(key);
  const session = new TransferSession({
    platform: walletPlatform, profileId: "profile", wallet: { address: OWN }, keyHandle: () => key,
    pin: { chainId: "27668", genesisHash: "ab".repeat(32) }, addressCheck: () => null, reader: null,
  });
  behavior.submit = [() => refuse("Timeout", {}, "no answer")];
  await session.prepare([{ recipient: FIRST, amount: "1" }], "");
  expect(session.view.stage).toBe("review");
  await session.confirm([{ recipient: FIRST, amount: "1" }], "");
  expect(session.view.unknown).toBe(true);
  const review = session.view.review;
  const id = review?.kind === "transaction" ? review.preview.id : undefined;
  expect(id).toMatch(/^[0-9a-f]{64}$/);
  await session.close();
  expect(unresolvedSend(OWN, CHAIN)).toBe(id);
  mount();
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
});

function namedSend(resolveName = vi.fn(async (_name: string): Promise<string | null> => FIRST)) {
  const props = sendProps();
  const view = render(<PqSendFlow {...props} operations={{ ...props.operations, resolveName }} />);
  return { resolveName, view };
}

test("a registered name maps to the full address in Details, Max and Review, and a retry only resubmits the same signed bytes", async () => {
  const { resolveName } = namedSend();
  fill("  GeNeSisBR ", "");
  expect(button("Max").disabled).toBe(true);
  const hint = await screen.findByText("genesisbr");
  expect(hint.parentElement?.textContent).toBe(`genesisbr → ${FIRST}`);
  expect(resolveName).toHaveBeenCalledWith("genesisbr");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe("249.832250000000000001"));
  expect(named("id_draft_transfer")[0].args.outputs).toBe(JSON.stringify([{ address: FIRST, amount: "1" }]));
  fireEvent.click(button("Review transaction"));
  const facts = await findReview();
  expect(facts.textContent).toContain(`genesisbr → ${FIRST}`);
  const [draft] = [...drafts.keys()];
  expect(drafts.get(draft)?.outputs).toEqual([{ address: FIRST, amount: "249832250000000000001" }]);
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(resolveName).toHaveBeenCalledTimes(2);
  behavior.submit = [() => refuse("NodeUnavailable")];
  fireEvent.click(button("Sign and send"));
  await screen.findByRole("button", { name: "Send again" });
  expect(resolveName).toHaveBeenCalledTimes(3);
  resolveName.mockResolvedValue(SECOND);
  fireEvent.click(button("Send again"));
  await screen.findByText(/Sent to the network/);
  expect(resolveName).toHaveBeenCalledTimes(3);
  expect(named("id_draft_sign").map(call => call.args.draft)).toEqual([draft]);
  expect(named("id_signed_submit")[0].args).toEqual(named("id_signed_submit")[1].args);
  expect(JSON.stringify(calls)).not.toMatch(/genesisbr/i);
});

test("unknown names and unavailable lookups block signing, with an inline retry and no wallet opened", async () => {
  const { resolveName } = namedSend();
  resolveName.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("private details"));
  fill("unclaimed", "5");
  expect(button("Review transaction").disabled).toBe(true);
  expect((await screen.findByRole("alert")).textContent).toContain("No registered name found for unclaimed.");
  expect(button("Max").disabled).toBe(true);
  fireEvent.click(button("Try again"));
  await screen.findByText(/Could not check unclaimed/);
  expect(document.body.textContent).not.toContain("private details");
  expect(button("Review transaction").disabled).toBe(true);
  fireEvent.click(button("Try again"));
  await screen.findByText(FIRST);
  expect(button("Review transaction").disabled).toBe(false);
  expect(named("vault_unlock_wallet")).toHaveLength(0);
  expect(named("id_draft_transfer")).toHaveLength(0);
});

test("a late lookup cannot overwrite a different recipient and only ASCII names are sent to the relay", async () => {
  let finish!: (value: string) => void;
  const { resolveName } = namedSend();
  resolveName.mockReturnValueOnce(new Promise(done => { finish = done; }));
  fill("oldname", "1");
  await waitFor(() => expect(resolveName).toHaveBeenCalledWith("oldname"));
  fill("Kelvin", "1");
  expect(button("Review transaction").disabled).toBe(true);
  await act(async () => finish(FIRST));
  expect(screen.queryByText(FIRST)).toBeNull();
  fill(SECOND, "1");
  expect(button("Review transaction").disabled).toBe(false);
  fireEvent.click(button("Review transaction"));
  const facts = await findReview();
  expect(facts.textContent).toContain(SECOND);
  expect(facts.textContent).not.toContain(FIRST);
  expect(resolveName).toHaveBeenCalledTimes(1);
});

test("mixed payments preserve order and resolve each distinct registered name once per check", async () => {
  const { resolveName } = namedSend();
  fireEvent.click(button("Multiple recipients"));
  fireEvent.click(button("Add recipient"));
  for (const [index, recipient] of ["genesisbr", SECOND, "GENESISBR"].entries()) {
    fireEvent.change(screen.getByLabelText(`Recipient ${index + 1}`), { target: { value: recipient } });
    fireEvent.change(screen.getByLabelText(`Amount in ROOT for recipient ${index + 1}`), { target: { value: String(index + 1) } });
  }
  await waitFor(() => expect(screen.getAllByText("genesisbr")).toHaveLength(2));
  expect(button("Max").disabled).toBe(true);
  fireEvent.click(button("Review transaction"));
  const facts = within(await findReview());
  expect(facts.getAllByText("genesisbr")).toHaveLength(2);
  expect([...drafts.values()][0].outputs).toEqual([FIRST, SECOND, FIRST].map((address, index) =>
    ({ address, amount: String(BigInt(index + 1) * 10n ** 18n) })));
  fireEvent.click(button("Sign and send"));
  await screen.findByText(/Sent to the network/);
  expect(resolveName.mock.calls).toEqual([["genesisbr"], ["genesisbr"], ["genesisbr"]]);
});

test("a transfer before review shows both addresses and requires explicit confirmation of the new one", async () => {
  const { resolveName } = namedSend();
  fill("Genesisbr", "1");
  await screen.findByText(FIRST);
  resolveName.mockResolvedValue(SECOND);
  fireEvent.click(button("Review transaction"));
  expect((await findReview()).textContent).toContain(`genesisbr → ${SECOND}`);
  const warning = screen.getByRole("alert");
  expect(warning.textContent).toContain(FIRST);
  expect(warning.textContent).toContain(SECOND);
  expect(button("Sign and send").disabled).toBe(true);
  expect([...drafts.values()][0].outputs[0].address).toBe(SECOND);
  fireEvent.click(screen.getByRole("checkbox", { name: /I checked the new address/ }));
  fireEvent.click(button("Sign and send"));
  await screen.findByText(/Sent to the network/);
  expect(named("id_draft_sign")).toHaveLength(1);
});

test("a name changing during review vetoes signing, shows the new holder and requires a new review", async () => {
  const { resolveName } = namedSend();
  fill("genesisbr", "2");
  await screen.findByText(FIRST);
  fireEvent.click(button("Review transaction"));
  const original = await findReview();
  const [stale] = drafts.keys();
  resolveName.mockResolvedValue(SECOND);
  fireEvent.click(button("Sign and send"));
  expect((await screen.findByRole("alert")).textContent).toContain(SECOND);
  expect(original.textContent).toContain(`genesisbr → ${FIRST}`);
  expect(button("Sign and send").disabled).toBe(true);
  expect(named("id_draft_sign")).toHaveLength(0);
  fireEvent.click(button("Edit details"));
  await waitFor(() => expect(drafts.has(stale)).toBe(false));
  expect(screen.getByLabelText("Recipient address").closest(".field")?.textContent).toContain(SECOND);
  fireEvent.click(button("Review transaction"));
  const current = await findReview();
  expect(current.textContent).toContain(`genesisbr → ${SECOND}`);
  const [newDraft] = drafts.keys();
  fireEvent.click(button("Sign and send"));
  await screen.findByText(/Sent to the network/);
  expect(named("id_draft_sign").map(call => call.args.draft)).toEqual([newDraft]);
});

test("a lock while checking the final holder prevents signing even if the same address comes back", async () => {
  const { resolveName } = namedSend();
  fill("genesisbr", "1");
  await screen.findByText(FIRST);
  fireEvent.click(button("Review transaction"));
  await findReview();
  let finish!: (value: string) => void;
  resolveName.mockReturnValueOnce(new Promise(done => { finish = done; }));
  fireEvent.click(button("Sign and send"));
  await waitFor(() => expect(resolveName).toHaveBeenCalledTimes(3));
  await act(async () => { lockAll(); finish(FIRST); });
  await screen.findByRole("button", { name: "Review transaction" });
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(named("id_signed_submit")).toHaveLength(0);
});

test("a simultaneous Max balance change cannot hide an unconfirmed change of holder on the next review", async () => {
  const props = sendProps();
  const resolveName = vi.fn(async () => FIRST);
  render(<PqSendFlow {...props} operations={{ ...props.operations, resolveName }} />);
  fill("genesisbr", "");
  await screen.findByText(FIRST);
  fireEvent.click(button("Max"));
  await waitFor(() => expect(readAmount()).toBe("249.832250000000000001"));
  props.operations.balance.mockResolvedValue(SPENDABLE - 1n);
  resolveName.mockResolvedValue(SECOND);
  fireEvent.click(button("Review transaction"));
  await screen.findByText(/balance or fee changed/);
  expect(readAmount()).toBe("249.83225");
  fireEvent.click(button("Review transaction"));
  expect((await findReview()).textContent).toContain(`genesisbr → ${SECOND}`);
  expect(screen.getByRole("alert").textContent).toContain(FIRST);
  expect(button("Sign and send").disabled).toBe(true);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test("a partial lookup failure keeps comparisons for both the changed recipient and the one that required a retry", async () => {
  const { resolveName } = namedSend();
  resolveName.mockImplementation(async name => name === "everpine" ? FIRST : SECOND);
  fireEvent.click(button("Multiple recipients"));
  for (const [index, value] of ["everpine", "genesisbr"].entries()) {
    fireEvent.change(screen.getByLabelText(`Recipient ${index + 1}`), { target: { value } });
    fireEvent.change(screen.getByLabelText(`Amount in ROOT for recipient ${index + 1}`), { target: { value: "1" } });
  }
  await screen.findByText(SECOND);
  resolveName.mockResolvedValueOnce(SECOND).mockRejectedValueOnce(new Error("no connection"));
  fireEvent.click(button("Review transaction"));
  await screen.findByText(/Could not check genesisbr/);
  expect(button("Review transaction").disabled).toBe(true);
  expect(named("id_draft_transfer")).toHaveLength(0);
  resolveName.mockImplementation(async name => name === "everpine" ? SECOND : FIRST);
  fireEvent.click(button("Try again"));
  await waitFor(() => expect(button("Review transaction").disabled).toBe(false));
  fireEvent.click(button("Review transaction"));
  await findReview();
  expect(screen.getByRole("alert").textContent).toContain("The registered owner of everpine has changed.");
  expect(screen.getByRole("alert").textContent).toContain("The registered owner of genesisbr has changed.");
  expect(button("Sign and send").disabled).toBe(true);
  expect([...drafts.values()][0].outputs.map(row => row.address)).toEqual([SECOND, FIRST]);
  expect(named("id_draft_sign")).toHaveLength(0);
});

test.each(["mode", "sender"])("a %s switch retains the original holder for comparison only while its recipient remains", async change => {
  const props = sendProps();
  const resolveName = vi.fn(async () => FIRST);
  const form = (wallet: WalletReference) => <PqSendFlow {...props} key={wallet.id} selected={wallet} operations={{ ...props.operations, resolveName }} />;
  const view = render(form(WALLET));
  fill("genesisbr", "1");
  await screen.findByText(FIRST);
  resolveName.mockResolvedValue(SECOND);
  if (change === "mode") {
    fireEvent.click(button("Multiple recipients"));
    fireEvent.click(button("One recipient"));
  } else {
    for (const wallet of [SECOND_WALLET, WALLET]) {
      fireEvent.change(screen.getByLabelText("From wallet"), { target: { value: wallet.id } });
      view.rerender(form(wallet));
    }
  }
  expect(button("Review transaction").disabled).toBe(true);
  await screen.findByText(SECOND);
  fireEvent.click(button("Review transaction"));
  expect((await findReview()).textContent).toContain(`genesisbr → ${SECOND}`);
  expect(screen.getByRole("alert").textContent).toContain(FIRST);
  expect(button("Sign and send").disabled).toBe(true);
  expect([...drafts.values()][0].outputs[0].address).toBe(SECOND);
  fireEvent.click(button("Edit details"));
  fill("", "1");
  expect(savedSendForm("profile", WALLET.id, SETTING)?.nameHistory.size).toBe(0);
});

test("a relay outage stops a large batch after the in-flight group and retry checks all unresolved names", async () => {
  vi.useFakeTimers();
  const entries = Array.from({ length: 256 }, (_, i) => ({
    recipient: String.fromCharCode(97 + Math.floor(i / 26), 97 + i % 26), amount: "1",
  }));
  const resolveName = vi.fn(async (_name: string) => FIRST).mockRejectedValue(new Error("unavailable"));
  const { result } = renderHook(() => useRecipientNames(entries, resolveName));
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(result.current.rows.every(row => !!row.problem)).toBe(true);
  expect(resolveName).toHaveBeenCalledTimes(4);
  expect(result.current.ready).toBe(false);
  resolveName.mockResolvedValue(FIRST);
  act(() => result.current.retry("aa"));
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(result.current.ready).toBe(false);
  expect(resolveName.mock.calls.length).toBeGreaterThan(4);
  expect(resolveName.mock.calls.length).toBeLessThan(260);
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(result.current.ready).toBe(true);
  expect(resolveName).toHaveBeenCalledTimes(260);
});
