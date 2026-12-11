import { useState } from 'react';
import { TRANSFER_LIMITS, type TransferEntry } from './pqSend.ts';
import { voteProblem, voteShares, type Asset, type OperationForm, type VoteRules } from './pqOperations.ts';

const emptyRecipient: TransferEntry = { recipient: '', amount: '' };

export function useTransferForm() {
  const [rows, setRows] = useState([emptyRecipient]);
  const [memo, setMemo] = useState('');
  return {
    rows, memo, setMemo,
    ready: rows.every(row => row.recipient.trim() && row.amount.trim()),
    change: (index: number, next: Partial<TransferEntry>) => setRows(before => before.map((row, at) => at === index ? { ...row, ...next } : row)),
    add: () => setRows(before => before.length < TRANSFER_LIMITS.maxRecipients ? [...before, emptyRecipient] : before),
    remove: (index: number) => setRows(before => before.length > 1 ? before.filter((_, at) => at !== index) : before),
  };
}

export function useAssetTransferForm({ id, symbol, decimals }: Asset) {
  const recipients = useTransferForm();
  const form = { kind: 'asset-transfer', asset: { id, symbol, decimals }, entries: recipients.rows, memo: recipients.memo } satisfies OperationForm;
  return { recipients, form };
}

export function useBurnForm() {
  const [amount, setAmount] = useState('');
  const [memo, setMemo] = useState('');
  const form = { kind: 'burn', amount, memo } satisfies OperationForm;
  return { form, setAmount, setMemo, ready: amount.trim() !== '' };
}

export function useVoteForm(rules: VoteRules, validators: readonly { readonly name: string }[]) {
  const [selected, setNames] = useState<string[]>([]);
  const names = selected.filter(name => validators.some(validator => validator.name === name));
  const entries = voteShares(names);
  const problem = voteProblem(entries, rules);
  return {
    form: { kind: 'vote', entries } satisfies OperationForm,
    problem,
    names,
    toggle: (name: string, checked: boolean) => setNames(before =>
      checked ? [...new Set([...before, name])] : before.filter(value => value !== name)),
  };
}

export const withdrawVote = { kind: 'vote', entries: [] } satisfies OperationForm;

export type NameAction = 'name-register' | 'name-claim' | 'name-authorization';

/** The last block a name permission can name: the protocol holds an expiry in 32 bits. */
export const NAME_EXPIRY_MAX = 0xffff_ffff;

/**
 * Whether `expiry` cannot be the expiry of a name permission when the chain is at `height`: a claim is refused at or
 * above the expiry, and the earliest block a claim can be in is the one after the next, so an expiry up to height + 1
 * is already over. Without a height only the range is checked.
 */
export function nameExpiryProblem(expiry: number, height: bigint | number | null | undefined): boolean {
  return !Number.isInteger(expiry) || expiry <= Number(height ?? 0) + 1 || expiry > NAME_EXPIRY_MAX;
}

export function useNameForm(kind: NameAction, held: string, height?: bigint | number | null) {
  const [name, setName] = useState('');
  const [authorization, setAuthorization] = useState('');
  const [claimant, setClaimant] = useState('');
  const [expiry, setExpiry] = useState('');
  const expiryNumber = /^\d+$/.test(expiry) ? Number(expiry) : 0;
  const form: OperationForm = kind === 'name-register' ? { kind, name }
    : kind === 'name-claim' ? { kind, authorization }
    : { kind, name: held, claimant, expiry: expiryNumber };
  // A permission that is over by the next block can never be used: it is not offered for review.
  const expiryInvalid = kind === 'name-authorization' && expiry.trim() !== '' && nameExpiryProblem(expiryNumber, height);
  const ready = kind === 'name-register' ? name.trim() !== ''
    : kind === 'name-claim' ? authorization.trim() !== ''
    : claimant.trim() !== '' && expiry.trim() !== '' && !expiryInvalid;
  return { form, ready, expiryInvalid, name, setName, authorization, setAuthorization, claimant, setClaimant, expiry, setExpiry };
}
