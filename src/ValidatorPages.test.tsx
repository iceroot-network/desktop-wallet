// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic, type Draft, type Network, type Resignation, type ValidatorInfo, type ValidatorStatus } from "@iceroot-network/sdk";
import { VoteRules } from "@iceroot-network/sdk/vote";
import { ValidatorRegister, ValidatorResign } from "./ValidatorPages";
import { lockAll, openNewWallet } from "./keys";
import { loadWalletData, type WalletData, type WalletView } from "./walletData";
import type { ValidatorRules } from "./validator";
import type { WalletReference } from "./storage";
import { recordedNetwork } from "./test/replay";

// Each registration and resignation the pages build: the name or kind is recorded before the real
// builder runs, and each draft it returns is kept unchanged, so a test can compare the review with it.
const built = vi.hoisted(() => ({ names: [] as string[], kinds: [] as string[], drafts: [] as Draft[] }));
vi.mock("./session", async original => {
  const session = await original<typeof import("./session")>();
  return {
    ...session,
    prepareRegistration: async (...args: Parameters<typeof session.prepareRegistration>) => {
      built.names.push(args[2]);
      const draft = await session.prepareRegistration(...args);
      built.drafts.push(draft);
      return draft;
    },
    prepareResignation: async (...args: Parameters<typeof session.prepareResignation>) => {
      built.kinds.push(args[2]);
      const draft = await session.prepareResignation(...args);
      built.drafts.push(draft);
      return draft;
    },
  };
});
// The network's validator rules, unless a test gives other ones: the SDK's IceRoot preset, or a
// network without one of the validator capabilities.
const rules = vi.hoisted(() => ({ given: null as ((net: Network) => ValidatorRules) | null }));
vi.mock("./validator", async original => {
  const validator = await original<typeof import("./validator")>();
  return { ...validator, validatorRules: (net: Network) => rules.given?.(net) ?? validator.validatorRules(net) };
});

let net: Network;
// The first validator of the recorded list, and an address of another validator.
let recorded: ValidatorInfo;
let otherAddress: string;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  const validators = (await loadWalletData(net, [])).validators;
  [recorded] = validators;
  otherAddress = validators[1].address;
});
afterEach(() => {
  cleanup(); lockAll(); vi.restoreAllMocks();
  rules.given = null;
  built.names.length = 0; built.kinds.length = 0; built.drafts.length = 0;
});

/** A new wallet from a recovery phrase, its key open, read through `on` as the node answers for it: an account that is no validator and does not vote. */
async function phraseWallet(on: Network = net): Promise<{ ref: WalletReference; data: WalletData }> {
  const account = openNewWallet(on, "wallet", Mnemonic.generate(), { index: 0 });
  const ref: WalletReference = { id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  return { ref, data: await loadWalletData(on, [ref]) };
}
/** `data` with its wallet's account read with `info` spread in. */
const withInfo = (data: WalletData, info: Partial<WalletView["info"]>): WalletData =>
  ({ ...data, wallets: data.wallets.map(view => ({ ...view, info: { ...view.info, ...info } })) });
/** `data` with the account as the recorded validator: its name, and the list entry of that name under `address` (the account's own unless given) with `status`. */
function asValidator(data: WalletData, status: ValidatorStatus, address = data.wallets[0].info.address): WalletData {
  const named = withInfo(data, { validatorName: recorded.name });
  return { ...named, validators: data.validators.map(each => each.name === recorded.name ? { ...each, address, status } : each) };
}
/** The network's own rules with `capability` missing. */
const without = (capability: "validator-registration" | "validator-resignation") => (on: Network): ValidatorRules =>
  ({ capabilities: { has: name => name !== capability && on.capabilities.has(name) }, validatorsMayVote: VoteRules.of(on).validatorsMayVote });

type Page = typeof ValidatorRegister;
function show(Page: Page, data: WalletData, selected: WalletReference | null, on: Network = net) {
  const props = { net: on, data, profileId: "profile", selectedWalletId: selected?.id ?? "", onSelectWallet: () => {}, selected, onChanged: async () => {} };
  const view = render(<Page {...props} />);
  return { ...view, again: (next: WalletData) => view.rerender(<Page {...props} data={next} />),
    choose: (wallet: WalletReference) => view.rerender(<Page {...props} selectedWalletId={wallet.id} selected={wallet} />) };
}

/** Two new wallets from recovery phrases, their keys open, read through `net`: accounts that are no validators and do not vote. */
async function twoPhraseWallets(): Promise<{ refs: WalletReference[]; data: WalletData }> {
  const refs = ["first", "second"].map((id): WalletReference => {
    const account = openNewWallet(net, id, Mnemonic.generate(), { index: 0 });
    return { id, name: id, kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  });
  return { refs, data: await loadWalletData(net, refs) };
}

/** The lines of what the review signs. */
const signedLines = () => within(screen.getByRole("list", { name: "What you sign" })).getAllByRole("listitem").map(item => item.textContent);
/** The From fact of the review. */
const fromShown = () => screen.getByText("From", { selector: "dt" }).closest("div")?.querySelector("dd code")?.textContent;
/** The names of the page's buttons, in order. */
const buttons = () => screen.queryAllByRole("button").map(button => button.textContent);

// ---- Registration ----

test("a wallet that does not vote is offered registration, and its review shows exactly the draft it signs, from the wallet's full address", async () => {
  const { ref, data } = await phraseWallet();
  show(ValidatorRegister, data, ref);
  expect(screen.getByRole("heading", { name: "This wallet's validator", level: 2 })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  expect(screen.getByRole("heading", { name: "Register as a validator" })).toBeTruthy();
  expect(screen.getByText("Registering records a validator name for this account. The validator produces blocks only while its node runs and it holds a seat, and seats go to the validators with the most vote weight. Votes for it and a revoke of its resignation are accepted only while the network sees the validator's node running.")).toBeTruthy();
  expect(screen.getByText("The network decides which names it accepts; the review shows the fee.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/^Validator name/), { target: { value: "newcomer" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("list", { name: "What you sign" });

  expect(built.names).toEqual(["newcomer"]);
  const [draft] = built.drafts;
  expect(signedLines()).toEqual([...draft.summary.lines]);
  expect(draft.summary.from).toBe(ref.address);
  expect(fromShown()).toBe(ref.address);
  expect(screen.getByText("The fee includes the network's registration surcharge.")).toBeTruthy();
});

test("where validators may not vote, the Registration Details step says the account cannot vote until its validator resigns for good", async () => {
  const note = "Once registered, this account cannot vote on this network until its validator resigns for good.";
  const { ref, data } = await phraseWallet();
  show(ValidatorRegister, data, ref);
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  expect(screen.queryByText(note)).toBeNull();
  cleanup();

  rules.given = on => ({ capabilities: on.capabilities, validatorsMayVote: VoteRules.ICEROOT.validatorsMayVote });
  show(ValidatorRegister, data, ref);
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  expect(screen.getByText(note, { selector: ".flow-note" })).toBeTruthy();
});

test("each wallet that cannot register is told why, and is offered no registration", async () => {
  const { ref, data } = await phraseWallet();
  const cases: [string, WalletData, WalletReference, ((on: Network) => ValidatorRules) | null, string][] = [
    ["tracked", data, { ...ref, kind: "watch" }, null, "This wallet holds no key. Select a wallet from a recovery phrase to register."],
    ["unread", { ...data, wallets: [] }, ref, null, "Select a wallet that can be read on this network."],
    ["second key", withInfo(data, { secondPublicKey: recorded.publicKey }), ref, null, "This account has a second key. This wallet cannot sign with a second key yet."],
    ["no capability", data, ref, without("validator-registration"), "This network does not offer validator registration."],
    ["registered", asValidator(data, "active"), ref, null, `This account is registered as the validator ${recorded.name}.`],
    ["registered, on standby", asValidator(data, "standby"), ref, null, `This account is registered as the validator ${recorded.name}.`],
    ["resigned for good", asValidator(data, "resigned-permanent"), ref, null, `This account's validator ${recorded.name} resigned for good. The wallet offers no new registration for it.`],
    ["name under another address", asValidator(data, "active", otherAddress), ref, null, `This account has the validator name ${recorded.name}, but the network's validator list does not show it under this account's address.`],
    ["votes where validators may not vote", withInfo(data, { vote: [{ validator: recorded.name, basisPoints: 10_000 }] }), ref, on => ({ capabilities: on.capabilities, validatorsMayVote: VoteRules.ICEROOT.validatorsMayVote }),
      "Withdraw this account's vote before registering: on Voting, press 'Choose a vote', pick Manual and leave every validator unchecked. The network refuses a registration from an account that votes."],
  ];
  for (const [name, given, selected, givenRules, sentence] of cases) {
    rules.given = givenRules;
    show(ValidatorRegister, given, selected);
    expect([name, screen.getByText(sentence, { selector: ".flow-note" }).textContent]).toEqual([name, sentence]);
    expect([name, screen.queryByRole("button", { name: "Register as a validator" })]).toEqual([name, null]);
    cleanup();
  }
});

test("a confirmed registration keeps its result although the next read makes the account a validator", async () => {
  const { ref, data } = await phraseWallet();
  const page = show(ValidatorRegister, data, ref);
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  fireEvent.change(screen.getByLabelText(/^Validator name/), { target: { value: "newcomer" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await screen.findByText(/^Confirmed in block/);
  page.again(asValidator(data, "active"));
  expect(screen.getByText(/^Confirmed in block/)).toBeTruthy();
  expect(screen.queryByText(`This account is registered as the validator ${recorded.name}.`)).toBeNull();
});

test("a registration is built only while the latest read allows it", async () => {
  const { ref, data } = await phraseWallet();
  const page = show(ValidatorRegister, data, ref);
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  fireEvent.change(screen.getByLabelText(/^Validator name/), { target: { value: "newcomer" } });
  page.again(asValidator(data, "active"));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toBe(`This account is registered as the validator ${recorded.name}.`);
  expect(built.names).toEqual([]);
  expect(screen.queryByRole("list", { name: "What you sign" })).toBeNull();
});

test("a registration open for one wallet closes once another wallet is selected, and its typed name starts over for each wallet", async () => {
  const { refs: [first, second], data } = await twoPhraseWallets();
  const page = show(ValidatorRegister, data, first);
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  fireEvent.change(screen.getByLabelText(/^Validator name/), { target: { value: "carried" } });
  page.choose(second);
  expect(screen.queryByLabelText(/^Validator name/)).toBeNull();
  expect(screen.getByRole("heading", { name: "This wallet's validator", level: 2 })).toBeTruthy();
  // Selected again, the first wallet opens no registration by itself, and a new one has no name.
  page.choose(first);
  expect(screen.queryByLabelText(/^Validator name/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  expect(screen.getByLabelText<HTMLInputElement>(/^Validator name/).value).toBe("");
});

/**
 * A network whose node refuses the submission for its nonce, and holds it until the test calls
 * `reach`: the build after the refusal then runs with what the page shows at that moment.
 */
async function heldNonceNetwork() {
  const { net: nonce } = await recordedNetwork({ submit: "nonce" });
  const submit = nonce.submit.bind(nonce);
  let reach!: () => void;
  const reached = new Promise<void>(resolve => { reach = resolve; });
  const submitting = vi.spyOn(nonce, "submit").mockImplementation(async signed => { await reached; return submit(signed); });
  return { nonce, submitting, reach };
}

test("a registration refused for its nonce is built again only while the latest read allows it", async () => {
  const { nonce, submitting, reach } = await heldNonceNetwork();
  const { ref, data } = await phraseWallet(nonce);
  const page = show(ValidatorRegister, data, ref, nonce);
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  fireEvent.change(screen.getByLabelText(/^Validator name/), { target: { value: "newcomer" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await vi.waitFor(() => expect(submitting).toHaveBeenCalled());
  expect(built.names).toEqual(["newcomer"]);

  page.again(asValidator(data, "active"));
  reach();
  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe(`This account is registered as the validator ${recorded.name}. Check the history before sending it again.`));
  expect(screen.queryByRole("list", { name: "What you sign" })).toBeNull();
  expect(built.names).toEqual(["newcomer"]);
});

// ---- Resignation ----

test("Resignation offers what the validator's status allows, with the status in words", async () => {
  const { ref, data } = await phraseWallet();
  const cases: [ValidatorStatus, string, string[]][] = [
    ["active", "active", ["Resign for now", "Resign for good"]],
    ["standby", "on standby", ["Resign for now", "Resign for good"]],
    ["resigned-temporary", "resigned for now", ["Revoke the resignation", "Resign for good"]],
    ["resigned-permanent", "resigned for good", []],
  ];
  for (const [status, word, offered] of cases) {
    show(ValidatorResign, asValidator(data, status), ref);
    expect(screen.getByRole("heading", { name: "This wallet's validator", level: 2 })).toBeTruthy();
    expect([status, screen.getByText(/^This wallet's validator: /).textContent]).toEqual([status, `This wallet's validator: ${recorded.name}, ${word}.`]);
    expect([status, buttons()]).toEqual([status, offered]);
    expect([status, screen.queryByText("Nothing more can be resigned or revoked.") !== null]).toEqual([status, status === "resigned-permanent"]);
    cleanup();
  }
});

test("each wallet that cannot resign is told why, and is offered no resignation", async () => {
  const { ref, data } = await phraseWallet();
  const validator = asValidator(data, "active");
  const cases: [string, WalletData, WalletReference, ((on: Network) => ValidatorRules) | null, string][] = [
    ["tracked", validator, { ...ref, kind: "watch" }, null, "This wallet holds no key. Select a wallet from a recovery phrase to resign."],
    ["unread", { ...validator, wallets: [] }, ref, null, "Select a wallet that can be read on this network."],
    ["second key", withInfo(validator, { secondPublicKey: recorded.publicKey }), ref, null, "This account has a second key. This wallet cannot sign with a second key yet."],
    ["no capability", validator, ref, without("validator-resignation"), "This network does not offer validator resignation."],
    ["no validator", data, ref, null, "This wallet's account is not a validator. Select a validator's wallet to resign."],
    ["name under another address", asValidator(data, "active", otherAddress), ref, null, `This account has the validator name ${recorded.name}, but the network's validator list does not show it under this account's address, so no resignation is offered.`],
  ];
  for (const [name, given, selected, givenRules, sentence] of cases) {
    rules.given = givenRules;
    show(ValidatorResign, given, selected);
    expect([name, screen.getByText(sentence, { selector: ".flow-note" }).textContent]).toEqual([name, sentence]);
    expect([name, buttons()]).toEqual([name, []]);
    expect([name, screen.queryByText(/^This wallet's validator: /)]).toEqual([name, null]);
    cleanup();
  }
});

test("each resignation shows what it does, and its review shows exactly the draft of its own kind", async () => {
  const { ref, data } = await phraseWallet();
  const cases: [ValidatorStatus, string, Resignation, string][] = [
    ["active", "Resign for now", "temporary", "The validator can no longer win a seat. It can revoke the resignation later."],
    ["active", "Resign for good", "permanent", "The validator can no longer win a seat. This cannot be undone."],
    ["resigned-temporary", "Revoke the resignation", "revoke", "The validator can win a seat again from the next election check. A seat is not guaranteed."],
  ];
  for (const [status, button, kind, text] of cases) {
    built.kinds.length = 0; built.drafts.length = 0;
    show(ValidatorResign, asValidator(data, status), ref);
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect([kind, screen.getByRole("heading", { name: button }).textContent]).toEqual([kind, button]);
    expect([kind, screen.getByText(text, { selector: ".flow-intro" }).textContent]).toEqual([kind, text]);
    if (kind === "permanent") fireEvent.click(screen.getByRole("checkbox", { name: CONFIRM }));
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await screen.findByRole("list", { name: "What you sign" });
    expect(built.kinds).toEqual([kind]);
    expect([kind, signedLines()]).toEqual([kind, [...built.drafts[0].summary.lines]]);
    expect(fromShown()).toBe(ref.address);
    cleanup();
  }
});

const CONFIRM = "I understand that a permanent resignation cannot be revoked.";
const UNCONFIRMED = "Confirm that the resignation is permanent before reviewing it.";
const FOR_GOOD = "The validator can no longer win a seat. This cannot be undone.";

test("a resignation for good is built only once confirmed, and its review repeats that it cannot be undone", async () => {
  const { ref, data } = await phraseWallet();
  show(ValidatorResign, asValidator(data, "active"), ref);
  fireEvent.click(screen.getByRole("button", { name: "Resign for good" }));
  const box = () => screen.getByRole("checkbox", { name: CONFIRM });
  expect(box()).toHaveProperty("checked", false);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toBe(UNCONFIRMED);
  expect(built.kinds).toEqual([]);
  expect(screen.queryByRole("list", { name: "What you sign" })).toBeNull();

  fireEvent.click(box());
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const signed = await screen.findByRole("list", { name: "What you sign" });
  expect(built.kinds).toEqual(["permanent"]);
  const notice = screen.getByRole("note");
  expect(notice.textContent).toBe(FOR_GOOD);
  expect(notice.compareDocumentPosition(signed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // Edit details keeps the confirmation; leaving and choosing again asks for it anew.
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  expect(box()).toHaveProperty("checked", true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Resign for good" }));
  expect(box()).toHaveProperty("checked", false);
});

test("a resignation open for one wallet closes once another wallet is selected, and its confirmation starts over for each wallet", async () => {
  const { refs: [first, second], data } = await twoPhraseWallets();
  const page = show(ValidatorResign, asValidator(data, "active"), first);
  fireEvent.click(screen.getByRole("button", { name: "Resign for good" }));
  fireEvent.click(screen.getByRole("checkbox", { name: CONFIRM }));
  page.choose(second);
  expect(screen.queryByRole("checkbox", { name: CONFIRM })).toBeNull();
  expect(screen.getByRole("heading", { name: "This wallet's validator", level: 2 })).toBeTruthy();
  // Selected again, the first wallet opens no resignation by itself, and a new one is not confirmed.
  page.choose(first);
  expect(screen.queryByRole("checkbox", { name: CONFIRM })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Resign for good" }));
  expect(screen.getByRole("checkbox", { name: CONFIRM })).toHaveProperty("checked", false);
});

test("a resignation for now asks no confirmation, and its review has no notice", async () => {
  const { ref, data } = await phraseWallet();
  show(ValidatorResign, asValidator(data, "active"), ref);
  fireEvent.click(screen.getByRole("button", { name: "Resign for now" }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("list", { name: "What you sign" });
  expect(screen.queryByRole("note")).toBeNull();
});

test("a resignation for good refused for its nonce is built again with its confirmation, and reviewed again", async () => {
  const { nonce, reach } = await heldNonceNetwork();
  reach();
  const { ref, data } = await phraseWallet(nonce);
  show(ValidatorResign, asValidator(data, "active"), ref, nonce);
  fireEvent.click(screen.getByRole("button", { name: "Resign for good" }));
  fireEvent.click(screen.getByRole("checkbox", { name: CONFIRM }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await screen.findByText("The account sent another transaction since this was prepared. This is a new draft: review it again.");
  expect(built.kinds).toEqual(["permanent", "permanent"]);
  expect(screen.getByRole("note").textContent).toBe(FOR_GOOD);
  expect(signedLines()).toEqual([...built.drafts[1].summary.lines]);
});

test("the revoke's Details step says how long the network makes it wait, from the network's rules", async () => {
  const { ref, data } = await phraseWallet();
  const rules = net.rules;
  const notes: [number | null, string | null][] = [
    [106, "The network accepts a revoke 106 blocks or more after the resignation, and only while it sees the validator's node running."],
    [1, "The network accepts a revoke 1 block or more after the resignation, and only while it sees the validator's node running."],
    [0, "The network accepts a revoke only while it sees the validator's node running."],
    [null, null],
  ];
  expect(rules.resignation.blocksBeforeRevoke).toBe(106);
  for (const [wait, note] of notes) {
    const read = vi.spyOn(net, "rules", "get").mockReturnValue({ ...rules, resignation: { blocksBeforeRevoke: wait } });
    show(ValidatorResign, asValidator(data, "resigned-temporary"), ref);
    fireEvent.click(screen.getByRole("button", { name: "Revoke the resignation" }));
    const shown = screen.queryAllByText(/^The network accepts a revoke /).map(each => each.textContent);
    expect([wait, shown]).toEqual([wait, note === null ? [] : [note]]);
    cleanup();
    read.mockRestore();
  }
  // Only the revoke says so.
  show(ValidatorResign, asValidator(data, "active"), ref);
  fireEvent.click(screen.getByRole("button", { name: "Resign for now" }));
  expect(screen.queryByText(/^The network accepts a revoke /)).toBeNull();
});

test("a resignation is built only while the latest read still allows its kind", async () => {
  const { ref, data } = await phraseWallet();
  const page = show(ValidatorResign, asValidator(data, "active"), ref);
  fireEvent.click(screen.getByRole("button", { name: "Resign for now" }));
  page.again(asValidator(data, "resigned-temporary"));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toBe("This validator's status changed since you chose. Cancel and choose again.");
  expect(built.kinds).toEqual([]);
  expect(screen.queryByRole("list", { name: "What you sign" })).toBeNull();
});

test("a resignation refused for its nonce is built again only while the latest read still allows its kind", async () => {
  const { nonce, submitting, reach } = await heldNonceNetwork();
  const { ref, data } = await phraseWallet(nonce);
  const page = show(ValidatorResign, asValidator(data, "active"), ref, nonce);
  fireEvent.click(screen.getByRole("button", { name: "Resign for now" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await vi.waitFor(() => expect(submitting).toHaveBeenCalled());
  expect(built.kinds).toEqual(["temporary"]);

  page.again(asValidator(data, "resigned-temporary"));
  reach();
  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("This validator's status changed since you chose. Cancel and choose again. Check the history before sending it again."));
  expect(screen.queryByRole("list", { name: "What you sign" })).toBeNull();
  expect(built.kinds).toEqual(["temporary"]);
});
