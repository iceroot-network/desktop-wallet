import type { Network } from "./chainTypes";
import { heartwoodOf } from "./heartwoodNetwork";
import { loadKeystore } from "./keystores";
import { lockCount } from "./keys";
import { identityChecked } from "./lifecycle";
import type { NetworkSetting } from "./network";
import { pqKeyFor, unlockWallet } from "./pqKeys";
import { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import { trustedChain } from "./shared/wallet-ops/pqSend";
import { TransferSession } from "./shared/wallet-ops/transferSession";
import type { WalletReference } from "./storage";
import { addressProblem } from "./walletData";
import { walletPlatform } from "./walletPlatform";

export function walletOperations(net: Network, setting: NetworkSetting, profileId: string, wallet: WalletReference) {
  const connected = heartwoodOf(net);
  const pin = trustedChain(setting);
  const reader = connected ? new HeartwoodReader(connected.reader.target, connected.reader.post) : null;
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

  const isUnlocked = () => wallet.kind === "phrase" && pqKeyFor(wallet.id) !== undefined;
  async function unlock(password: string, stillOpen: () => boolean) {
    requireIdentity();
    if (wallet.kind !== "phrase") throw new Error("A tracked wallet cannot sign.");
    if (isUnlocked()) return;
    const before = lockCount();
    const keystore = await loadKeystore(profileId, wallet.id);
    if (!stillOpen() || lockCount() !== before) throw new Error("The wallet closed before the key opened.");
    requireIdentity();
    if (keystore === null) throw new Error("The wallet's keystore could not be read.");
    await unlockWallet(wallet.id, profileId, keystore, password, { index: wallet.index ?? 0, address: wallet.address });
  }

  return {
    isUnlocked,
    unlock,
    requireIdentity: () => { requireIdentity(); },
    /** The smallest ROOT burn the connected network accepts, in base units, from its configuration; null when it does not state one. */
    burnMinimum: (): bigint | null => connected?.config.burnMinimum ?? null,
    identity: () => read(current => current.accountIdentity(wallet.address)),
    votingOptions: () => read(current => current.votingOptions(wallet.address)),
    assetBalances: () => read(current => current.assetBalances(wallet.address)),
    session: (onSent: () => void) => new TransferSession({
      platform: walletPlatform,
      profileId,
      wallet,
      keyHandle: () => identityChecked(net) && wallet.kind === "phrase" ? pqKeyFor(wallet.id)?.handle : undefined,
      addressCheck: text => addressProblem(net, text),
      pin,
      reader: { history: (address, offset, limit) => read(current => current.history(address, offset, limit)) },
      onSent,
    }),
  };
}

export type WalletOperations = ReturnType<typeof walletOperations>;
