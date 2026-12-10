// The signer of an account whose keys are not just the key of its own address: after a key rotation, with a second key,
// or as a multisig account. The plugin makes it from the account's record (read from the node, confirmed) and the keys
// that are held (the wallets of this app that are unlocked); the signer is a handle that stands in for a key number in
// every draft of that account. Handles die with a lock (the plugin wipes them), so a signer is valid only in the lock
// epoch it was made in. Nothing secret passes through here.

import { lockCount as lockEpoch } from './keys';
import { pqCommand, pqKeyFor, PqError } from './pqKeys';
import { closeLink, openLink } from './shared/wallet-ops/pqSend';
import type { HeartwoodReader } from './shared/wallet-ops/heartwood';
import { readAccountRecord } from './chainReads';
import type { AccountRecord, AuthState } from './chainReads';
import { walletPlatform } from './walletPlatform';

/** `stamp` names what the signer was made from: the record's authentication and the key handles held. */
type Held = { readonly handle: number; readonly epoch: number; readonly state: AuthState; readonly stamp: string };
const signers = new Map<string, Held>();

/** Drops the wallet's signer (a key operation was sent: the old signer no longer names the keys). */
export async function dropSigner(walletId: string): Promise<void> {
  const held = signers.get(walletId);
  signers.delete(walletId);
  if (held && held.epoch === lockEpoch()) { try { await pqCommand('id_key_release', { key: held.handle }); } catch { /* a handle that is gone is released */ } }
}

export type SignerOutcome = { readonly state: AuthState; readonly members: readonly number[] };

const heldKeys = (holders: readonly { readonly id: string }[]): number[] =>
  [...new Set(holders.flatMap(holder => { const key = pqKeyFor(holder.id); return key ? [key.handle] : []; }))];

/** Makes the signer from a record that was just read and the key handles held, and keeps it for the wallet. */
async function makeFrom(
  profileId: string, wallet: { readonly id: string; readonly address: string }, record: AccountRecord, keys: readonly number[],
): Promise<SignerOutcome & { readonly handle: number }> {
  // `pqCommand` overwrites every number array it is given (they may be secrets): the command gets a copy of the handles.
  const stamp = JSON.stringify([record.signerJson, keys]);
  const opened = await openLink(walletPlatform, profileId);
  try {
    const made = await pqCommand<{ key: number; address: string; members: number[]; state: AuthState }>('id_account_signer', { link: opened.link, details: record.signerJson, keys: [...keys] });
    if (made.address !== wallet.address) {
      try { await pqCommand('id_key_release', { key: made.key }); } catch { /* released */ }
      throw new Error('The keys held belong to another account than this wallet.');
    }
    await dropSigner(wallet.id);
    signers.set(wallet.id, { handle: made.key, epoch: lockEpoch(), state: made.state, stamp });
    return { state: made.state, members: made.members, handle: made.key };
  } finally { await closeLink(walletPlatform, opened.link); }
}

/**
 * Makes the signer of `wallet`'s account from the keys of the wallets in `holders` that are unlocked. The record is the
 * confirmed one; the plugin refuses (`BuildRefused`, problem `missing-signers`) when the keys held are not the ones it names.
 */
export async function makeSigner(
  profileId: string, wallet: { readonly id: string; readonly address: string }, reader: HeartwoodReader, holders: readonly { readonly id: string }[],
): Promise<SignerOutcome> {
  const keys = heldKeys(holders);
  if (keys.length === 0) throw new Error('Unlock a wallet first.');
  const { state, members } = await makeFrom(profileId, wallet, await readAccountRecord(reader, wallet.address), keys);
  return { state, members };
}

/** What a send says when the keys held are not those the account's record names. */
export const MISSING_SIGNERS = 'The keys held do not sign this account. Unlock the wallets that hold them (Account keys), then try again.';

/**
 * The key handle that signs the next transaction of `wallet`'s account, from the account's CURRENT record on the node:
 * the wallet's own key while the account has none on record, otherwise the account signer the plugin makes from that
 * record and the keys held. It is read again for every draft, so a key operation (a rotation, a second key, a multisig)
 * changes who signs from the next draft on, with nothing for the holder to do. A signer made from the same record and
 * the same keys is reused. Undefined when nothing is unlocked.
 */
export async function currentKey(
  profileId: string, wallet: { readonly id: string; readonly address: string }, reader: HeartwoodReader, holders: readonly { readonly id: string }[], known?: AccountRecord,
): Promise<number | undefined> {
  const own = pqKeyFor(wallet.id)?.handle;
  const keys = heldKeys(holders);
  if (own === undefined && keys.length === 0) return undefined;
  const record = known ?? await readAccountRecord(reader, wallet.address);
  if (record.authentication.state === 'none') return own;
  const held = signers.get(wallet.id);
  if (held && held.epoch === lockEpoch() && held.stamp === JSON.stringify([record.signerJson, keys])) return held.handle;
  try {
    return (await makeFrom(profileId, wallet, record, keys)).handle;
  } catch (reason) {
    if (reason instanceof PqError && reason.details['problem'] === 'missing-signers') throw new Error(MISSING_SIGNERS);
    throw reason;
  }
}
