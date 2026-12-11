import { bytes, walletCopy } from './copy.ts';
import { memoText } from './memoText.ts';
import { permissionRows, type ReviewRow } from './pqOperations.ts';
import { nativeTicker } from './ticker.ts';
import type { Review } from './transferSession.ts';

export type DisplayRow = ReviewRow & { readonly style?: 'memo' | 'total' };

export function reviewRows(review: Review): DisplayRow[] {
  const { preview } = review;
  const network = { label: 'Network', value: `${preview.network} · chain ${preview.chainId}` };
  if (review.kind === 'permission') {
    return [{ label: 'Operation', value: walletCopy.authorize }, ...permissionRows(review.preview), network];
  }
  const { details, shown } = review;
  const ticker = nativeTicker(preview);
  return [
    { label: 'Operation', value: details.title },
    { label: 'Transaction id', value: review.preview.id, mono: true },
    { label: 'From', value: review.preview.sender, mono: true },
    ...details.rows,
    { label: 'Memo', style: 'memo', value: review.preview.memo === '' ? 'No memo' : memoText(review.preview.memo),
      note: review.preview.memo === '' ? undefined : `${bytes(review.preview.memo)} bytes, shown exactly as signed` },
    { label: 'Fee', value: `${shown.fee} ${ticker}`, note: `The network's fee floor (${shown.floor} ${ticker}); this wallet pays the floor.` },
    { label: 'Nonce', value: review.preview.nonce },
    network,
    { label: details.title === `Transfer of ${ticker}` ? 'Total leaving the account' : `Total ${ticker} leaving the account`,
      style: 'total', value: `${shown.total} ${ticker}` },
  ];
}
