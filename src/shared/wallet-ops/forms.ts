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

export function useNameForm(kind: NameAction, held: string) {
  const [name, setName] = useState('');
  const [authorization, setAuthorization] = useState('');
  const [claimant, setClaimant] = useState('');
  const [expiry, setExpiry] = useState('');
  const form: OperationForm = kind === 'name-register' ? { kind, name }
    : kind === 'name-claim' ? { kind, authorization }
    : { kind, name: held, claimant, expiry: /^\d+$/.test(expiry) ? Number(expiry) : 0 };
  const ready = kind === 'name-register' ? name.trim() !== ''
    : kind === 'name-claim' ? authorization.trim() !== ''
    : claimant.trim() !== '' && expiry.trim() !== '';
  return { form, ready, name, setName, authorization, setAuthorization, claimant, setClaimant, expiry, setExpiry };
}
