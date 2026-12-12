// @vitest-environment jsdom
// The post-quantum transfer screen, through the real pqKeys.ts and pqSend.ts with the plugin's commands
// replaced by a recording fake that keeps what the plugin keeps (keys, links, drafts, signed transactions)
// and refuses as the plugin does. The real commands are tested natively in the plugin's own crate (amount
// parsing from one base unit to the maximum, preview against signed bytes, a refused submission); this file
// tests what the screen asks of them, in what order, what it shows, and what it never does.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Network } from "./chainTypes";
import { clearSendForm, savedSendForm } from "./sendForm";
import { askedOnLock } from "./onLock";
import { PqSendFlow } from "./PqSendFlow";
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
afterEach(() => { cleanup(); lockAll(); vi.unstubAllEnvs(); vi.useRealTimers(); });

function mount(wallet: WalletReference = WALLET, signer?: () => Promise<number | undefined>) {
  return render(<PqSendFlow profileId="profile" selected={wallet} contacts={[]} privateMode={false} net={net} setting={SETTING} signer={signer} onChanged={onChanged} onExit={() => {}} />);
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
  expect(facts.getByText("1.540375 ROOT")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/signature|witness|signingPayload/i);
  // Nothing was signed or sent to reach the review.
  expect(named("id_draft_sign")).toHaveLength(0);
  expect(named("id_signed_submit")).toHaveLength(0);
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

test("the draft is made from base units the SDK parsed, in the order of the form, at the floor the plugin read", async () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Multiple recipients" }));
  fireEvent.change(screen.getByLabelText("Recipient 1"), { target: { value: FIRST } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT for recipient 1"), { target: { value: "0.000000000000000001" } });
  fireEvent.change(screen.getByLabelText("Recipient 2"), { target: { value: SECOND } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT for recipient 2"), { target: { value: "340282366920938463463.374607431768211455" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const facts = within(await findReview());
  // One base unit and the largest amount the chain holds, each through the SDK's parser.
  expect(named("id_amount_parse").map(call => call.args["text"])).toEqual(["0.000000000000000001", "340282366920938463463.374607431768211455"]);
  const sent = named("id_draft_transfer");
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]!.args["outputs"] as string)).toEqual([{ address: FIRST, amount: "1" }, { address: SECOND, amount: "340282366920938463463374607431768211455" }]);
  expect(sent[0]!.args["memo"]).toBeNull();
  expect(facts.getByText("0.000000000000000001 ROOT · 1 base units")).toBeTruthy();
  expect(facts.getByText("340282366920938463463.374607431768211455 ROOT · 340282366920938463463374607431768211455 base units")).toBeTruthy();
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
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Recipient 2: This is not an address of the connected network"));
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
  // The sender's history is asked for the id; first nothing, then in a block, then final.
  chain.history.mockResolvedValueOnce({ entries: [{ id, height: 12, finalized: false }], total: 1, nextOffset: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
  expect(await screen.findByText("In block 12. Not final yet.")).toBeTruthy();
  chain.history.mockResolvedValue({ entries: [{ id, height: 12, finalized: true }], total: 1, nextOffset: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
  expect(await screen.findByText("In block 12, and final.")).toBeTruthy();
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
  expect(savedSendForm("profile", "other-wallet")).toBeNull();
  expect(savedSendForm("other-profile", WALLET.id)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
  expect(savedSendForm("profile", WALLET.id)).toBeNull();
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

test("an admitted send settles the earlier one, also when the node already holds it, and a new Send shows no warning", async () => {
  for (const submit of [undefined, () => refuse("NotSent", { reason: "already_in_pool", refusal: "already_in_pool" })]) {
    cleanup(); clearSendForm();
    holdUnresolved(OWN, EARLIER, CHAIN);
    behavior.submit = submit ? [submit] : [];
    mount();
    fill(FIRST, "1");
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await findReview();
    fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
    await screen.findByText(/Sent to the network/);
    expect(unresolvedSend(OWN, CHAIN)).toBeUndefined();
    cleanup();
    mount();
    expect(screen.queryByRole("alert")).toBeNull();
  }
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
  expect(unresolvedSend(OWN, CHAIN)).toBeDefined();
  expect(document.body.textContent).not.toMatch(/Nothing was sent/);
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
