import { beforeAll, expect, test } from "vitest";
import type { Capability, Network, ValidatorInfo } from "@iceroot-network/sdk";
import { VoteRules } from "@iceroot-network/sdk/vote";
import { ownValidator, registrationBlock, resignationState, revokeWait, validatorItems, validatorRules, type ValidatorRules } from "./validator";
import { loadWalletData, type WalletData, type WalletView } from "./walletData";
import type { WalletReference } from "./storage";
import { recordedAddresses, recordedNetwork } from "./test/replay";

let net: Network;
// One wallet from a recovery phrase, read through the recorded network: an account that is no
// validator and does not vote.
let data: WalletData;
let phrase: WalletReference;
// The first validator of the recorded list.
let recorded: ValidatorInfo;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  const [, address] = recordedAddresses();
  phrase = { id: "w", name: "Main", kind: "phrase", address, index: 0, createdAt: "2026-01-01" };
  data = await loadWalletData(net, [phrase]);
  [recorded] = data.validators;
});

// Capabilities by name: a swapped or misspelled capability name turns a test red.
const rulesWith = (granted: readonly Capability[], validatorsMayVote: boolean): ValidatorRules =>
  ({ capabilities: { has: (name: Capability) => granted.includes(name) }, validatorsMayVote });
const both: Capability[] = ["validator-registration", "validator-resignation"];
const devnet = (granted = both) => rulesWith(granted, VoteRules.SOLAR_COMPATIBLE.validatorsMayVote);
const iceroot = (granted = both) => rulesWith(granted, VoteRules.ICEROOT.validatorsMayVote);
const own = (): WalletView => data.wallets[0];
const withInfo = (info: Partial<WalletView["info"]>): WalletView => ({ ...own(), info: { ...own().info, ...info } });
// The account is the recorded validator: its name, and the list entry under this account's address.
const listed = (status: ValidatorInfo["status"], address = own().info.address): ValidatorInfo[] => [{ ...recorded, address, status }];
const validator = () => withInfo({ validatorName: recorded.name });

test("the network's own rules: whether validators may vote, and both validator capabilities", () => {
  expect(own().info.validatorName).toBeUndefined();
  expect(own().info.vote).toEqual([]);
  expect(validatorRules(net).validatorsMayVote).toBe(VoteRules.of(net).validatorsMayVote);
  expect(validatorRules(net).validatorsMayVote).toBe(true);
  expect(validatorRules(net).capabilities.has("validator-registration")).toBe(true);
  expect(validatorRules(net).capabilities.has("validator-resignation")).toBe(true);
});

test("a wallet from a recovery phrase that is no validator may register, on either rule set", () => {
  expect(registrationBlock(devnet(), phrase, own())).toBeNull();
  expect(registrationBlock(iceroot(), phrase, own())).toBeNull();
});

test("an account that votes may register only where validators may vote", () => {
  const voting = withInfo({ vote: [{ validator: recorded.name, basisPoints: 10_000 }] });
  expect(registrationBlock(devnet(), phrase, voting)).toBeNull();
  expect(registrationBlock(iceroot(), phrase, voting)).toBe("votes");
});

test("each wallet that cannot sign, and each missing capability, by name", () => {
  expect(registrationBlock(devnet(), { ...phrase, kind: "watch" }, own())).toBe("no-key");
  expect(registrationBlock(devnet(), null, undefined)).toBe("no-key");
  expect(registrationBlock(devnet(), phrase, undefined)).toBe("unread");
  expect(resignationState(devnet(), { ...phrase, kind: "watch" }, validator(), listed("active"))).toMatchObject({ kinds: [], block: "no-key" });
  expect(resignationState(devnet(), phrase, undefined, listed("active"))).toMatchObject({ kinds: [], block: "unread" });
  expect(registrationBlock(devnet(["validator-resignation"]), phrase, own())).toBe("unsupported");
  expect(registrationBlock(devnet(["validator-registration"]), phrase, own())).toBeNull();
  expect(resignationState(devnet(["validator-registration"]), phrase, validator(), listed("active"))).toMatchObject({ kinds: [], block: "unsupported" });
  expect(resignationState(devnet(["validator-resignation"]), phrase, validator(), listed("active")).kinds).toEqual(["temporary", "permanent"]);
});

test("resignations follow the validator's status in the list; an account with a name never registers again", () => {
  expect(registrationBlock(devnet(), phrase, validator())).toBe("validator");
  expect(resignationState(devnet(), phrase, validator(), listed("active"))).toMatchObject({ kinds: ["temporary", "permanent"], block: null, own: { name: recorded.name, status: "active" } });
  expect(resignationState(devnet(), phrase, validator(), listed("standby")).kinds).toEqual(["temporary", "permanent"]);
  expect(resignationState(devnet(), phrase, validator(), listed("resigned-temporary")).kinds).toEqual(["revoke", "permanent"]);
  expect(resignationState(devnet(), phrase, validator(), listed("resigned-permanent"))).toMatchObject({ kinds: [], block: "resigned-permanent", own: { status: "resigned-permanent" } });
  expect(resignationState(devnet(), phrase, validator(), [])).toMatchObject({ kinds: [], block: "unlisted", own: undefined });
  expect(resignationState(devnet(), phrase, own(), listed("active"))).toMatchObject({ kinds: [], block: "not-validator", own: undefined });
});

test("a listed validator of the account's name under another address is not the account's", () => {
  const other = data.validators.find(each => each.address !== own().info.address)!.address;
  expect(resignationState(devnet(), phrase, validator(), listed("active", other))).toMatchObject({ kinds: [], block: "unlisted", own: undefined });
  expect(ownValidator(validator().info, listed("active", other))).toBeUndefined();
  expect(ownValidator(validator().info, listed("active"))).toMatchObject({ name: recorded.name, address: own().info.address });
});

test("an account with a second key is offered nothing", () => {
  const second = withInfo({ validatorName: recorded.name, secondPublicKey: recorded.publicKey });
  expect(registrationBlock(devnet(), phrase, withInfo({ secondPublicKey: recorded.publicKey }))).toBe("second-key");
  expect(resignationState(devnet(), phrase, second, listed("active"))).toMatchObject({ kinds: [], block: "second-key", own: undefined });
});

test("the sidebar's items apply when one wallet of the profile qualifies, and none when the rules cannot be read", () => {
  const tracked: WalletReference = { ...phrase, id: "t", kind: "watch" };
  const read = (view: WalletView, validators: readonly ValidatorInfo[]): WalletData => ({ ...data, wallets: [view], validators });
  expect([...validatorItems(() => devnet(), [phrase], read(own(), listed("active")))]).toEqual(["register"]);
  expect([...validatorItems(() => devnet(), [phrase], read(validator(), listed("active")))]).toEqual(["resign"]);
  expect([...validatorItems(() => devnet(), [phrase], read(validator(), listed("resigned-permanent")))]).toEqual([]);
  expect([...validatorItems(() => devnet(), [tracked, phrase], read(own(), listed("active")))]).toEqual(["register"]);
  expect([...validatorItems(() => devnet(), [tracked], read(own(), listed("active")))]).toEqual([]);
  expect([...validatorItems(() => devnet(["validator-resignation"]), [phrase], read(own(), listed("active")))]).toEqual([]);
  expect([...validatorItems(() => { throw new Error("rules unreadable"); }, [phrase], read(own(), listed("active")))]).toEqual([]);
});

test("the revoke's wait is the network's", () => {
  expect(revokeWait(net)).toBe(106);
  expect(revokeWait({ rules: { ...net.rules, resignation: { blocksBeforeRevoke: 7 } } })).toBe(7);
  expect(revokeWait({ rules: { ...net.rules, resignation: { blocksBeforeRevoke: null } } })).toBeNull();
});
