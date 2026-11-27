// What a wallet may do as a validator: register, or resign and revoke. Every screen that offers a
// validator action asks here, so the offers never disagree.
//
// Every condition comes from the network: the capabilities `validator-registration` and
// `validator-resignation`, whether a validator's account may vote (`VoteRules.of(net)`), and the
// blocks a temporary resignation lasts before its revoke (`net.rules.resignation`). Nothing here is
// a constant. What the account is comes from the node (`AccountInfo`: its
// validator name, vote and second key) and from the network's validator list (`ValidatorInfo`:
// name, address and status). A validator the list does not show under the account's own address
// is offered nothing.

import type { AccountInfo, Capabilities, Network, Resignation, ValidatorInfo } from "@iceroot-network/sdk";
import { VoteRules } from "@iceroot-network/sdk/vote";
import { hasSecondKey } from "./vote";
import type { WalletData, WalletView } from "./walletData";
import type { WalletReference } from "./storage";

/** What the checks read of the network: its capabilities and whether validators may vote. */
export type ValidatorRules = { readonly capabilities: Pick<Capabilities, "has">; readonly validatorsMayVote: boolean };

/** The network's validator rules at its next block. */
export function validatorRules(net: Network): ValidatorRules {
  return { capabilities: net.capabilities, validatorsMayVote: VoteRules.of(net).validatorsMayVote };
}

/**
 * Why a wallet cannot sign a validator transaction here: it holds no key (a tracked address), the
 * network cannot read it, or its account has a second key, which this wallet cannot sign with
 * (TransactionFlow.tsx refuses such a draft at its review).
 */
export type SignerBlock = "no-key" | "unread" | "second-key";

/** The account a wallet signs for, or why it cannot sign. */
function signer(wallet: WalletReference | null, view: WalletView | undefined): { readonly block: SignerBlock } | { readonly info: AccountInfo } {
  if (wallet?.kind !== "phrase") return { block: "no-key" };
  if (view === undefined) return { block: "unread" };
  if (hasSecondKey(view.info)) return { block: "second-key" };
  return { info: view.info };
}

/** Why a wallet cannot register now. */
export type RegistrationBlock = SignerBlock | "unsupported" | "validator" | "votes";

/**
 * Null when the wallet can register now, else why not. An account with a validator name is offered
 * no registration, also after it resigned for good: no local rule says such an account may
 * register again. Where the network's rules forbid validators to vote, an account that votes
 * cannot register.
 */
export function registrationBlock(rules: ValidatorRules, wallet: WalletReference | null, view: WalletView | undefined): RegistrationBlock | null {
  const account = signer(wallet, view);
  if ("block" in account) return account.block;
  if (!rules.capabilities.has("validator-registration")) return "unsupported";
  if (account.info.validatorName !== undefined) return "validator";
  if (!rules.validatorsMayVote && account.info.vote.length > 0) return "votes";
  return null;
}

/**
 * The account's validator in the network's list: the entry with the account's validator name and
 * the account's own address, or undefined. An entry of that name under another address is not the
 * account's.
 */
export function ownValidator(info: AccountInfo, validators: readonly ValidatorInfo[]): ValidatorInfo | undefined {
  const name = info.validatorName;
  return name === undefined ? undefined : validators.find(validator => validator.name === name && validator.address === info.address);
}

/** Why a wallet has no resignation to send. */
export type ResignationBlock = SignerBlock | "unsupported" | "not-validator" | "unlisted" | "resigned-permanent";

/** The resignations a wallet may send now, in the order the page offers them, or why none, with the account's own validator. */
export type ResignationState = { readonly kinds: readonly Resignation[]; readonly block: ResignationBlock | null; readonly own: ValidatorInfo | undefined };

/**
 * For now or for good while the validator is active or on standby; the revoke or for good while it
 * is resigned for now; nothing once it resigned for good. Nothing for a wallet that cannot sign, a
 * network without resignations, an account that is no validator, or a validator the list does not
 * show under the account's address.
 */
export function resignationState(rules: ValidatorRules, wallet: WalletReference | null, view: WalletView | undefined, validators: readonly ValidatorInfo[]): ResignationState {
  const account = signer(wallet, view);
  if ("block" in account) return { kinds: [], block: account.block, own: undefined };
  if (!rules.capabilities.has("validator-resignation")) return { kinds: [], block: "unsupported", own: undefined };
  if (account.info.validatorName === undefined) return { kinds: [], block: "not-validator", own: undefined };
  const own = ownValidator(account.info, validators);
  if (!own) return { kinds: [], block: "unlisted", own: undefined };
  if (own.status === "resigned-permanent") return { kinds: [], block: "resigned-permanent", own };
  return { kinds: own.status === "resigned-temporary" ? ["revoke", "permanent"] : ["temporary", "permanent"], block: null, own };
}

/** The blocks a temporary resignation lasts before the network accepts its revoke, or null where the network sets none. */
export function revokeWait(net: Pick<Network, "rules">): number | null {
  return net.rules.resignation.blocksBeforeRevoke;
}

/** An item of the sidebar's My validator group that has a page and applies only to some wallets. */
export type ValidatorItem = "register" | "resign";

/**
 * The My validator items that apply to at least one wallet of the profile, from one read.
 * `readRules` is called here, inside the catch: the sidebar renders on every page and App.tsx has
 * no error boundary above it, so a rules read that throws offers no item instead of unmounting a
 * page that never asked for validator rules. `VoteRules.of`'s own height check cannot fire through
 * a Network, whose next height is kept within 1 to 4294967295; a refusal of the WebAssembly call
 * that reads the rules still can.
 */
export function validatorItems(readRules: () => ValidatorRules, wallets: readonly WalletReference[], data: WalletData): ReadonlySet<ValidatorItem> {
  try {
    const rules = readRules();
    const items = new Set<ValidatorItem>();
    for (const wallet of wallets) {
      const view = data.wallets.find(each => each.ref.id === wallet.id);
      if (registrationBlock(rules, wallet, view) === null) items.add("register");
      if (resignationState(rules, wallet, view, data.validators).kinds.length > 0) items.add("resign");
    }
    return items;
  } catch {
    return new Set();
  }
}
