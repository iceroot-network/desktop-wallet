import { PqError } from './errors.ts';
import { NATIVE_SYMBOL } from './ticker.ts';
import type { WalletPlatform } from './platform.ts';
import {
  parseAmount, paymentOutputs, previewChainProblem, readDraft, sameOutputs,
} from './pqSend.ts';
import type { Output, PqLink, TransactionPreview, TransferEntry, TransferPreview, TrustedChain } from './pqSend.ts';

export type Asset = { readonly id: string; readonly symbol: string; readonly decimals: number };
export type VoteEntry = { readonly validator: string; readonly basisPoints: number };
export type VoteRules = { readonly minEntries: number; readonly maxEntries: number; readonly maxBasisPointsPerValidator: number };
export type OperationForm =
  | { readonly kind: 'burn'; readonly amount: string; readonly memo: string }
  | { readonly kind: 'vote'; readonly entries: readonly VoteEntry[] }
  | { readonly kind: 'name-register'; readonly name: string }
  | { readonly kind: 'name-claim'; readonly authorization: string }
  | { readonly kind: 'name-authorization'; readonly name: string; readonly claimant: string; readonly expiry: number }
  | { readonly kind: 'asset-transfer'; readonly asset: Asset; readonly entries: readonly TransferEntry[]; readonly memo: string };

type NamePermission = { readonly name: string; readonly holder: string; readonly claimant: string; readonly holderNonce: string; readonly expiry: number };
export type PermissionPreview = NamePermission & TrustedChain & { readonly kind: 'name-authorization'; readonly network: string };
export type ReviewRow = { readonly label: string; readonly value: string; readonly note?: string; readonly mono?: boolean };
export type OperationReview = {
  readonly title: string;
  readonly rows: readonly ReviewRow[];
  /** `native`: the amount is of the network's own coin (its `symbol` is then the ticker), not of an asset made on it. */
  readonly amount?: { readonly label: string; readonly value: string; readonly symbol: string; readonly native?: true };
  readonly rootDebit: bigint;
  /** Rows to show once the transaction is sent (the id a new asset got, the ids of the locks it opened). */
  readonly after?: readonly ReviewRow[];
  /** Set when an asset on this review reads like the network's own coin: the sentence the holder confirms before signing. */
  readonly lookAlike?: string;
};

const unsigned = /^(0|[1-9][0-9]{0,38})$/;
const maxUnits = (1n << 128n) - 1n;
const nameText = /^[a-z]{1,20}$/;
const maxHeight = 0xffff_ffff;

export function nameProblem(name: string): string | null {
  return nameText.test(name) ? null : 'Enter a name of 1 to 20 lowercase letters.';
}

export function voteShares(names: readonly string[]): VoteEntry[] {
  const each = Math.floor(10_000 / names.length);
  const extra = 10_000 % names.length;
  return names.map((validator, index) => ({ validator, basisPoints: each + Number(index < extra) }));
}

export function voteProblem(entries: readonly VoteEntry[], rules: VoteRules): string | null {
  if (entries.length < rules.minEntries || entries.length > rules.maxEntries) return `Choose ${rules.minEntries} to ${rules.maxEntries} validators.`;
  if (entries.some(entry => entry.basisPoints > rules.maxBasisPointsPerValidator)) return `Each validator can receive at most ${rules.maxBasisPointsPerValidator / 100}% of your vote. Choose more validators.`;
  return null;
}

export const exactAmount = (units: bigint, decimals: number): string => {
  const scale = 10n ** BigInt(decimals);
  const fraction = decimals === 0 ? '' : (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${units / scale}${fraction ? `.${fraction}` : ''}`;
};

export function assetUnits(text: string, decimals: number): string {
  const [whole = '', fraction = ''] = text.split('.');
  if (!/^\d+(\.\d+)?$/.test(text) || text.length > 80 || fraction.length > decimals) {
    throw new Error(decimals === 0 ? 'Enter a whole amount for this asset.' : `Enter an amount with up to ${decimals} decimal places.`);
  }
  const units = BigInt(whole + fraction.padEnd(decimals, '0'));
  if (units > maxUnits) throw new Error('The amount is too large.');
  return units.toString();
}

function writeName(name: string): string {
  const value = name.trim();
  const problem = nameProblem(value);
  if (problem) throw new Error(problem);
  return value;
}

function readPermission(raw: string): NamePermission {
  try {
    const value = JSON.parse(raw) as NamePermission;
    if (nameText.test(value.name) && typeof value.name === 'string' && typeof value.holder === 'string'
      && typeof value.claimant === 'string' && typeof value.holderNonce === 'string' && unsigned.test(value.holderNonce)
      && Number.isInteger(value.expiry) && value.expiry > 0 && value.expiry <= maxHeight) return value;
  } catch { /* Invalid JSON or a missing record. */ }
  throw new Error('Paste the whole permission the holder signed for this account.');
}

export const permissionRows = (value: NamePermission): ReviewRow[] => [
  { label: 'Name', value: value.name },
  { label: 'Current holder', value: value.holder, mono: true },
  { label: 'New holder', value: value.claimant, mono: true },
  { label: 'Holder nonce', value: value.holderNonce },
  { label: 'Expires at block', value: String(value.expiry) },
];

function prepared<T>(command: string, args: Record<string, unknown>, check: (preview: T) => OperationReview) {
  return { command, args, check: (preview: unknown) => check(preview as T) };
}

async function buildRequest(platform: WalletPlatform, form: Exclude<OperationForm, { kind: 'name-authorization' }>, sender: string, addressCheck: (text: string) => string | null, ticker: string) {
  const memo = 'memo' in form ? form.memo.trim() : '';
  const matches = (condition: boolean, message: string) => {
    if (!condition) throw new Error(`${message} Nothing was signed.`);
  };
  switch (form.kind) {
    case 'burn': {
      const { baseUnits: amount } = await parseAmount(platform, form.amount.trim());
      if (amount === '0') throw new Error('The amount to burn must be more than zero.');
      return prepared<{ amount: string }>('id_draft_burn', { amount, memo }, body => {
        matches(body?.amount === amount, 'The preview burns a different amount.');
        return { title: `Burn ${ticker}`, rootDebit: BigInt(body.amount), rows: [{ label: 'Burned', value: `${body.amount} base units` }] };
      });
    }
    case 'vote': {
      const entries = form.entries;
      return prepared<{ entries: readonly VoteEntry[] }>('id_draft_vote', { entries: JSON.stringify(entries), memo }, body => {
        const shown = body?.entries;
        const wanted = new Map(entries.map(entry => [entry.validator, entry.basisPoints]));
        matches(Array.isArray(shown) && shown.length === wanted.size && new Set(shown.map(entry => entry?.validator)).size === wanted.size
          && shown.every(entry => entry && wanted.has(entry.validator) && wanted.get(entry.validator) === entry.basisPoints), 'The preview carries other validators or vote shares.');
        const rows = shown.map(entry => ({ label: entry.validator, value: `${entry.basisPoints / 100}%`, note: `${entry.basisPoints} basis points` }));
        return { title: shown.length ? 'Vote for validators' : 'Withdraw vote', rootDebit: 0n, rows };
      });
    }
    case 'name-register': {
      const name = writeName(form.name);
      return prepared<{ name: string }>('id_draft_name_register', { name, memo }, body => {
        matches(body?.name === name, 'The preview registers a different name.');
        return { title: 'Register a name', rootDebit: 0n, rows: [{ label: 'Name', value: body.name }] };
      });
    }
    case 'name-claim': {
      const authorization = form.authorization.trim();
      const permission = readPermission(authorization);
      if (permission.claimant !== sender) throw new Error('This permission was issued to another account.');
      return prepared<Pick<NamePermission, 'name' | 'holder' | 'holderNonce' | 'expiry'>>('id_draft_name_claim', { authorization, memo }, body => {
        matches(body?.name === permission.name && body?.holder === permission.holder && body?.holderNonce === permission.holderNonce
          && body?.expiry === permission.expiry, 'The preview does not match the signed permission.');
        return { title: 'Claim a name', rootDebit: 0n, rows: permissionRows({ ...body, claimant: sender }) };
      });
    }
    case 'asset-transfer': {
      const { id, symbol, decimals } = form.asset;
      const outputs = await paymentOutputs(form.entries, addressCheck, async (text) => assetUnits(text, decimals));
      return prepared<TransferPreview['operation']>('id_draft_asset_transfer', { asset: id, outputs: JSON.stringify(outputs), memo }, body => {
        matches(body?.asset === id && sameOutputs(body.outputs, outputs), 'The preview transfers another asset, recipient or amount.');
        const sum = body.outputs.reduce((total, payment) => total + BigInt(payment.amount), 0n);
        return {
          title: 'Asset transfer', rootDebit: 0n,
          amount: { label: 'TRANSFER AMOUNT', value: exactAmount(sum, decimals), symbol },
          rows: [
            { label: 'Asset id', value: body.asset!, mono: true },
            ...transferRows(body.outputs, body.outputs.map(payment => exactAmount(BigInt(payment.amount), decimals)), symbol),
          ],
        };
      });
    }
  }
}

export function transferRows(outputs: readonly Output[], amounts: readonly string[], symbol: string): ReviewRow[] {
  return outputs.map((output, index) => ({
    label: outputs.length === 1 ? 'To' : `To (${index + 1})`, value: output.address, mono: true,
    note: `${amounts[index]} ${symbol} · ${output.amount} base units`,
  }));
}

/** `ticker` is what the network's own coin is shown as (`nativeTicker`). */
export async function requestOperation(platform: WalletPlatform, form: Exclude<OperationForm, { kind: 'name-authorization' }>, sender: string, addressCheck: (text: string) => string | null, ticker: string = NATIVE_SYMBOL) {
  const request = await buildRequest(platform, form, sender, addressCheck, ticker);
  return {
    build: (link: number, key: number) => readDraft<TransactionPreview>(platform, request.command, { ...request.args, link, key, memo: request.args.memo || null }),
    check: (preview: TransactionPreview, pin: TrustedChain, link: PqLink): OperationReview => {
      const kind = form.kind === 'asset-transfer' ? 'transfer' : form.kind;
      const problem = previewChainProblem(preview, pin, link);
      if (problem) throw new Error(`${problem} Nothing was signed.`);
      if (preview.kind !== kind || preview.sender !== sender || preview.memo !== request.args.memo) {
        throw new Error('The preview shows different transaction details. Nothing was signed.');
      }
      // Each request checks its own operation fields against the holder's input.
      return request.check(preview.operation);
    },
  };
}

export function requestPermission(platform: WalletPlatform, form: Extract<OperationForm, { kind: 'name-authorization' }>, holder: string, addressCheck: (text: string) => string | null) {
  const { expiry } = form;
  const name = writeName(form.name);
  const claimant = form.claimant.trim();
  const problem = addressCheck(claimant);
  if (problem) throw new Error(problem);
  if (claimant.toLowerCase() === holder) throw new Error('Enter the address of the new holder.');
  if (!Number.isInteger(expiry) || expiry < 1 || expiry > maxHeight) throw new Error('Enter a valid expiry block.');
  return {
    build: (link: number, key: number) => readDraft<PermissionPreview>(platform, 'id_draft_name_authorization', { link, key, name, claimant, expiry }),
    check: (preview: PermissionPreview, pin: TrustedChain, link: PqLink) => {
      const problem = previewChainProblem(preview, pin, link);
      if (problem) throw new Error(`${problem} Nothing was signed.`);
      if (preview.kind !== 'name-authorization' || preview.name !== name || preview.holder !== holder
        || preview.claimant !== claimant.toLowerCase() || preview.expiry !== expiry || !unsigned.test(preview.holderNonce)) {
        throw new Error('The preview shows a different name permission. Nothing was signed.');
      }
    },
  };
}

export async function signNamePermission(platform: WalletPlatform, draft: number, preview: PermissionPreview): Promise<string> {
  await platform.lockSettled();
  const made = await platform.command<{ authorization: string }>('id_name_authorization_sign', { draft });
  const actual = readPermission(made.authorization);
  if (actual.name !== preview.name || actual.holder !== preview.holder || actual.claimant !== preview.claimant
    || actual.holderNonce !== preview.holderNonce || actual.expiry !== preview.expiry) {
    throw new PqError('PreviewMismatch', 'The signed permission differs from its review.');
  }
  return made.authorization;
}
