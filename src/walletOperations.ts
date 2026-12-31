import { currentKey, dropSigner, makeSigner, type SignerOutcome } from "./accountSigner";
import type { Network } from "./chainTypes";
import { ask, readAccountRecord, type AccountRecord } from "./chainReads";
import { heartwoodOf } from "./heartwoodNetwork";
import { lockCount } from "./keys";
import { identityChecked } from "./lifecycle";
import type { NetworkSetting } from "./network";
import { openLegacyVaultKey, openVaultKey, pqKeyFor } from "./pqKeys";
import { ReminderHistory } from "./reminderHistory";
import { reminderStore } from "./reminderStore";
import { TransactionReminders } from "./transactionReminders";
import { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import { trustedChain } from "./shared/wallet-ops/pqSend";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import { TransferSession } from "./shared/wallet-ops/transferSession";
import type { WalletReference } from "./storage";
import { readVotingAccount, readVotingIdentity, readVotingValidators } from "./validatorReads";
import { ValidatorSession } from "./validatorSession";
import { votePlatform, type VoteRefusal } from "./voteAttestation";
import { addressProblem } from "./walletData";
import { walletPlatform } from "./walletPlatform";

// Keep direct identity reads and payout warnings on the same allocation checks as Vote.
class WalletReader extends HeartwoodReader {
  override async accountIdentity(address: string) {
    return (await readVotingAccount(this, address)).identity;
  }
}

/**
 * The operations of one wallet on the connected network. `peers` names the wallets of the same profile and network
 * (read when asked, so a new wallet shows): their keys can be the second key, the new key or a member of this account.
 */
export function walletOperations(net: Network, setting: NetworkSetting, profileId: string, wallet: WalletReference,
  peers: () => readonly WalletReference[] = () => [wallet], lateRefusal?: (detail: string) => void) {
  const connected = heartwoodOf(net);
  const pin = trustedChain(setting);
  const reader = connected ? new WalletReader(connected.reader.target, connected.reader.post) : null;
  let verified: Promise<void> | undefined;

  function requireIdentity() {
    if (!connected || !reader || !identityChecked(net) || !pin) {
      throw new Error("Confirm the network before using wallet operations.");
    }
    return { reader, pin, hrp: connected.config.hrp };
  }

  async function read<T>(query: (reader: HeartwoodReader) => Promise<T>): Promise<T> {
    const { reader: current, pin, hrp } = requireIdentity();
    verified ??= current.configuration().then(config => {
      if (String(config.chainId) !== pin.chainId || config.genesisHash !== pin.genesisHash || config.hrp !== hrp) {
        throw new Error("The network no longer matches this profile's confirmed chain.");
      }
    }).catch((error: unknown) => {
      verified = undefined;
      throw error;
    });
    await verified;
    requireIdentity();
    return query(current);
  }

  function reminders() {
    if (wallet.kind !== "phrase" || !pin) return;
    const scope = { ...pin, sender: wallet.address, walletId: wallet.id };
    const store = reminderStore(profileId, scope);
    const history = new ReminderHistory();
    return new TransactionReminders({ profileId, ...scope }, {
      ...store, open: store.current, current: () => store.current() && identityChecked(net),
    }, (ids, older, current) => read(reader => history.check(
      (side, route, body) => ask(reader, side, route, body), wallet.address, scope, ids, older, current,
    )), () => history.reset(), detail => lateRefusal?.(detail.replace(/\bROOT\b/g, nativeTicker(net, setting))));
  }

  const isUnlocked = () => wallet.kind === "phrase" && pqKeyFor(wallet.id) !== undefined;
  async function unlock(stillOpen: () => boolean, legacyPassword?: string) {
    requireIdentity();
    if (wallet.kind !== "phrase") throw new Error("A tracked wallet cannot sign.");
    if (isUnlocked()) return;
    const before = lockCount();
    const place = { index: wallet.index ?? 0, address: wallet.address };
    if (legacyPassword !== undefined) {
      await openLegacyVaultKey(wallet.id, profileId, legacyPassword, place);
    } else {
      await openVaultKey(wallet.id, profileId, place);
    }
    if (!stillOpen() || lockCount() !== before) throw new Error("The wallet closed before the key opened.");
    requireIdentity();
  }

  /** Opens another wallet of the profile (its key opens from the unlocked profile vault, like this wallet's own). */
  async function unlockPeer(other: WalletReference) {
    requireIdentity();
    if (other.kind !== "phrase") throw new Error("A tracked wallet cannot sign.");
    if (pqKeyFor(other.id) !== undefined) return;
    const before = lockCount();
    await openVaultKey(other.id, profileId, { index: other.index ?? 0, address: other.address });
    if (lockCount() !== before) throw new Error("The wallet closed before the key opened.");
  }
  const holders = () => peers().filter(item => item.kind === "phrase");
  /** The key that signs this account's next transaction: its own key, or the signer the plugin makes from the account's record and the keys held. */
  const signingKey = async (known?: AccountRecord) => {
    if (!identityChecked(net) || wallet.kind !== "phrase") return undefined;
    return read(current => currentKey(profileId, wallet, current, holders(), known));
  };

  return {
    /** What the network's coin is shown as: "tROOT" on the test network, "ROOT" elsewhere. Decided by the chain, never by the symbol the node reports. */
    ticker: nativeTicker(net, setting),
    isUnlocked,
    reminders,
    unlock,
    unlockPeer,
    /** Every wallet of this profile that can sign, with whether its key is open. */
    peers: () => peers().filter(item => item.kind === "phrase").map(item => ({ wallet: item, open: pqKeyFor(item.id) !== undefined })),
    profileId,
    wallet: () => wallet,
    /** The chain the holder confirmed for this network (the saved pin), or null. */
    pin: () => pin,
    signingKey,
    platform: walletPlatform,
    /** A read on the confirmed network: the chain is checked against the pin first. */
    read,
    /** Why `text` is not an address of this network, or null. */
    addressCheck: (text: string) => addressProblem(net, text),
    /** The address prefix of the network the wallet is connected to. */
    hrp: () => connected?.config.hrp ?? null,
    /** Makes the signer of this account from the keys held (after the other wallets were opened). */
    makeSigner: (): Promise<SignerOutcome> => read(current => makeSigner(profileId, wallet, current, holders())),
    /** Forgets the signer: a key operation was sent and the old signer no longer names the keys. */
    dropSigner: () => dropSigner(wallet.id),
    requireIdentity: () => { requireIdentity(); },
    /** The smallest ROOT burn the connected network accepts, in base units, from its configuration; null when it does not state one. */
    burnMinimum: (): bigint | null => connected?.config.burnMinimum ?? null,
    identity: () => read(current => current.accountIdentity(wallet.address)),
    // Only a complete claimant address, explicitly reviewed by the holder, may be sent to the node.
    accountNonces: (claimant?: string) => read(async current => {
      if (claimant !== undefined) {
        const problem = addressProblem(net, claimant);
        if (problem) throw new Error(problem);
        if (claimant.toLowerCase() === wallet.address) throw new Error("Enter the address of the new holder.");
      }
      const { nonce, mempoolNonce, height } = await readAccountRecord(current, claimant?.toLowerCase() ?? wallet.address);
      return { nonce, mempoolNonce, height };
    }),
    resolveName: (name: string) => read(async () => {
      if (!connected) throw new Error("Confirm the network before looking up names.");
      const holder = await connected.reader.resolveName(name, connected.config.hrp);
      requireIdentity();
      return holder;
    }),
    votingOptions: () => read(async current => {
      const [identity, rules, validators] = await Promise.all([
        readVotingIdentity(current, wallet.address), current.votingRules(), readVotingValidators(current),
      ]);
      return { identity, rules, validators };
    }),
    votingValidators: () => read(readVotingValidators),
    assetBalances: () => read(current => current.assetBalances(wallet.address)),
    /** The account's ROOT balance, read fresh. */
    balance: () => read(current => current.account(wallet.address)).then(state => state.balance),
    validatorSession: (onSent: () => void) => new ValidatorSession({
      reminders: reminders(),
      platform: walletPlatform,
      profileId,
      wallet,
      keyHandle: signingKey,
      pin,
      balance: () => read(current => current.account(wallet.address)).then(state => state.balance),
      // `lookup` asks the indexer for the sent transaction by its id: one request, whatever else the account has (block rewards,
      // many newer transactions). The history is the fallback of the state read when the lookup fails or does not hold the id.
      reader: {
        history: (address, offset, limit) => read(current => current.history(address, offset, limit)),
        lookup: (address, id) => read(current => current.lookup(address, id)),
      },
      onSent,
    }),
    session: (onSent: () => void, onVoteRefusal?: VoteRefusal) => new TransferSession({
      reminders: reminders(),
      platform: onVoteRefusal ? votePlatform(walletPlatform, onVoteRefusal) : walletPlatform,
      profileId,
      wallet,
      keyHandle: signingKey,
      addressCheck: text => addressProblem(net, text),
      pin,
      // `lookup` asks the indexer for the sent transaction by its id: one request, whatever else the account has (block rewards,
      // many newer transactions). The history is the fallback of the state read when the lookup fails or does not hold the id.
      reader: {
        history: (address, offset, limit) => read(current => current.history(address, offset, limit)),
        lookup: (address, id) => read(current => current.lookup(address, id)),
      },
      onSent,
    }),
  };
}

type Operations = ReturnType<typeof walletOperations>;
type Basic = "ticker" | "isUnlocked" | "unlock" | "requireIdentity" | "burnMinimum" | "identity" | "votingOptions" | "votingValidators" | "assetBalances" | "session";

/** What the operation screens of a transfer, a burn, a name and a vote use. */
export type WalletOperations = Pick<Operations, Basic | "accountNonces" | "balance">;
/** What the validator page needs besides: `ValidatorWalletOperations`. */
export type ValidatorWalletOperations = Pick<Operations, Basic | "balance" | "validatorSession" | "pin">;
/** Everything of a wallet on the connected network, for the screens of the asset group, the locks, the swaps and the keys. */
export type AccountOperations = Operations;
