// The parts the pages of the asset group, the locks, the swaps and the account keys share: one flow for any request of
// the page's own (the form, the review, the signing and the result are the wallet's own, WalletOperationFlow), the
// reads these pages need from the confirmed node, and the form fields. Nothing here signs: a draft is built natively,
// and the review states what it signs.

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { ReadQueue } from "./validatorReads";
import { useOperationRead } from "./useOperationRead";
import { errorText } from "./network";
import { useFlowReturn } from "./HeaderNavigation";
import { ROOT_REF, rootRef, shownAsset, type AssetRef } from "./assetOps";
import { readRelease, type AssetRelease } from "./chainReads";
import { walletCopy as copy, safe } from "./shared/wallet-ops/copy";
import type { ReviewRow } from "./shared/wallet-ops/pqOperations";
import type { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import { guarded, type GuardedRequest } from "./requestGuards";
import type { TransferEntry } from "./pqSend";
import { RecipientHint, type RecipientNames } from "./recipientNames";
import type { AccountOperations } from "./walletOperations";
import { OperationMemo, WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";
import "./wallet-flows.css";
import "./wallet-operations.css";

/** What a page of this kind needs: the wallet's operations, the chain's height and a counter that asks for a fresh read. */
export type DataProps = Omit<OperationScreenProps, "operations"> & { operations: AccountOperations; height?: bigint; revision?: number };

// The relay grants a client one heavy read at a time. Share that slot across the wallet's
// lock and issuance lists. Keep list failures visible without adding any automatic retries.
const listQueues = new WeakMap<AccountOperations, ReadQueue>();

export function useListReader(operations: AccountOperations) {
  const generation = useRef(0);
  const { id, address } = operations.wallet();
  useLayoutEffect(() => () => { generation.current += 1; }, [operations, id, address]);
  return useMemo(() => ({
    read<T>(load: (reader: HeartwoodReader) => Promise<T>) {
      const when = generation.current;
      let queue = listQueues.get(operations);
      if (!queue) {
        queue = new ReadQueue(undefined, []);
        listQueues.set(operations, queue);
      }
      // Check the connection inside operations.read when the request actually starts.
      return queue.run(() => operations.read(load), () => generation.current !== when);
    },
  }), [operations, id, address]);
}

type ListPage<T> = { rows: T[]; next: number | null; total: number };

/** Each step is one user-requested batch of up to three pages. A refresh reads the visible
 * depth from the start, never appending a reply to a different list or a replacement head. */
export function usePagedList<T extends { id: string }>(
  props: Pick<DataProps, "operations" | "height" | "revision">,
  load: (reader: HeartwoodReader, from: number) => Promise<ListPage<T> | null>, failure: string,
) {
  const lists = useListReader(props.operations);
  const read = useCallback((from: number) => lists.read(reader => load(reader, from)), [lists, load]);
  const initial = { page: null, unsupported: false, busy: false, error: "", problem: "" };
  const [state, setState] = useState<{
    read: typeof read; page: ListPage<T> | null; unsupported: boolean; busy: boolean; error: string; problem: string;
  }>({ read, ...initial });
  const request = useRef<(more: boolean) => Promise<void>>(async () => {});

  useLayoutEffect(() => {
    let current = true;
    let active = false;
    let refresh = false;
    let expand = false;
    let depth = 1;
    let page: ListPage<T> | null = null;
    request.current = async more => {
      if (more) {
        if (expand || !page || page.next === null) return;
        expand = true;
        setState(before => ({ ...before, busy: true, problem: "" }));
      } else refresh = true;
      if (active) return;
      active = true;
      while (current && (refresh || expand)) {
        const append = !refresh;
        const growing = expand;
        refresh = false;
        try {
          let batch = append ? depth : 1;
          let next: ListPage<T> | null = append ? page : await read(0);
          while (current && next && next.next !== null && batch < depth + Number(growing)) {
            const part = await read(next.next);
            if (!part) { next = null; break; }
            if (part.total !== next.total) throw new Error(failure);
            next = { ...part, rows: [...next.rows, ...part.rows] };
            batch += 1;
          }
          if (!current) return;
          // An append started before a refresh. Reread the requested depth from the new head.
          if (append && refresh) continue;
          if (next && new Set(next.rows.map(row => row.id)).size !== next.rows.length) throw new Error(failure);
          page = next;
          depth = batch;
          if (growing || !page || page.next === null) expand = false;
          setState({ read, page, unsupported: !page, busy: expand, error: "", problem: "" });
        } catch (reason) {
          if (!current) return;
          if (append && refresh) continue;
          expand = false;
          const message = errorText(reason, failure);
          setState({ read, page, unsupported: false, busy: false, error: append ? "" : message, problem: append ? message : "" });
        }
      }
      active = false;
    };
    return () => { current = false; };
  }, [read, failure]);
  useEffect(() => { void request.current(false); }, [read, failure, props.height, props.revision]);
  const shown = state.read === read ? state : initial;
  return {
    data: shown.page?.rows ?? null, next: shown.page?.next ?? null, total: shown.page?.total ?? 0,
    unsupported: shown.unsupported, error: shown.error, busy: shown.busy, problem: shown.problem,
    showMore: () => request.current(true),
  };
}

/** Runs a read on the confirmed node when the page shows and when the chain moves; answers its data or the sentence of its failure. */
export function useChain<T>(operations: Pick<AccountOperations, "read">, deps: readonly unknown[], load: (reader: HeartwoodReader) => Promise<T>, failure: string) {
  const [state, setState] = useState<{ data: T | null; error: string }>({ data: null, error: "" });
  useEffect(() => {
    let active = true;
    operations.read(load).then(
      data => { if (active) setState({ data, error: "" }); },
      reason => { if (active) setState(before => ({ ...before, error: errorText(reason, failure) })); },
    );
    return () => { active = false; };
    // The load is a closure over what `deps` names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [operations, ...deps]);
  return state;
}

export const settingsRead = { discardOnError: true, resetOnChange: true, retryOnceAfterMs: 5_000 } as const;

/** The asset release's facts of the network (the clock the time locks count by, the minimums, what is switched on). */
export function useRelease(operations: Pick<AccountOperations, "read">): { release: AssetRelease | null; error: string } {
  const read = useCallback(() => operations.read(readRelease), [operations]);
  const { value, error } = useOperationRead(read, "The network settings could not be read.", undefined, settingsRead);
  return { release: value, error };
}

export type HeldAsset = AssetRef & { readonly balance: bigint | null };

/** A refresh can remove an option. Keep only the selection's identity, never its old balance. */
export function useAssetChoice(assets: readonly AssetRef[]) {
  const [picked, setPicked] = useState<AssetRef | null>(null);
  const options = assets.map(item => picked && item.id === picked.id ? picked : item);
  if (picked && !options.includes(picked)) options.push(picked);
  function select(id: string | null) {
    if (id === null) setPicked(null);
    else {
      const item = options.find(asset => asset.id === id);
      if (item) setPicked(item);
    }
  }
  return { picked, options, select };
}

/** The network coin is the initial choice until the holder selects an asset. */
export function useHeldAssets(props: Pick<DataProps, "operations" | "height" | "revision">) {
  const { data, error } = useChain(props.operations, [props.height, props.revision], reader => reader.assetBalances(props.operations.wallet().address), copy.assetsError);
  const { ticker } = props.operations;
  const native = rootRef(ticker);
  const held = (data ?? []).map(({ id, symbol, decimals }) => shownAsset({ id, symbol, decimals }, ticker));
  const { picked, options, select } = useAssetChoice([native, ...held]);
  return { assets: options, asset: picked ?? native, selectAsset: select, error };
}

/**
 * One flow for any transaction of the page's own. `form` is everything typed (it names the preview: a preview is signed
 * only for the form it was made from), and `make` builds the request from it, or throws the sentence that names the wrong field.
 */
export function RequestFlow({ title, form, ready, make, recipients, sentSummary, sentAction, children, ...props }: DataProps & {
  title: string; form: unknown; ready: boolean; make: (entries: readonly TransferEntry[]) => GuardedRequest; sentSummary?: (total: string) => string;
  recipients?: RecipientNames;
  sentAction?: (sent: { readonly id: string; readonly after?: readonly ReviewRow[] }) => ReactNode; children: ReactNode;
}) {
  const address = props.operations.wallet().address;
  const { data: balance } = useChain(props.operations, [props.height, props.revision], reader => reader.account(address).then(state => state.balance), "");
  const names = recipients?.named ? recipients : undefined;
  return <WalletOperationFlow {...props} title={title} recipientNames={names}
    form={{ kind: "request", key: JSON.stringify(form), make: entries => guarded(make(names ? entries : recipients?.payments ?? []), props.operations.read, address) }}
    ready={ready && (!names || names.ready)} balance={balance} sentSummary={sentSummary} sentAction={sentAction}>
    {children}
  </WalletOperationFlow>;
}

export function Unavailable({ title, what, onExit }: { title: string; what: string; onExit: () => void }) {
  return <section className="panel">
    <div className="panel-head"><h2>{title}</h2></div>
    <div className="panel-body operation-panel" role="status">
      <p>This network does not have {what} yet, so nothing here can be sent. It will work as soon as the network turns it on.</p>
      <button className="button button-secondary" onClick={onExit}>{copy.back}</button>
    </div>
  </section>;
}

/** A page's frame: a title with a way back, and what the page holds. */
export function Section({ title, onExit, children, aside, focusTitle = false }: {
  title: string; onExit?: () => void; children: ReactNode; aside?: ReactNode; focusTitle?: boolean;
}) {
  useFlowReturn(onExit, !!onExit && !aside);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (focusTitle) heading.current?.focus({ preventScroll: true });
  }, [focusTitle]);
  return <section className="panel">
    <div className="panel-head"><h2 ref={heading} tabIndex={focusTitle ? -1 : undefined}>{title}</h2>{aside ?? (onExit && <button className="button button-secondary" onClick={onExit}>{copy.back}</button>)}</div>
    <div className="panel-body operation-panel">{children}</div>
  </section>;
}

export function Loading({ error }: { error: string }) {
  return error ? <p role="alert">{error}</p> : <p role="status">{copy.reading}</p>;
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="flow-note">{children}</p>;
}

export function RecipientField({ label, value, onChange, names, index = 0 }: {
  label: string; value: string; onChange: (text: string) => void; names: RecipientNames; index?: number;
}) {
  const id = useId();
  const row = names.rows[index];
  const showHint = row.name || (row.address && row.problem);
  return <>
    <Field label={label} value={value} onChange={onChange} mono placeholder="Enter an address or registered name" describedBy={showHint ? id : undefined} />
    {showHint && <RecipientHint id={id} row={row} number={names.rows.length > 1 ? index + 1 : undefined} retry={names.retry} />}
  </>;
}

/** Check the entire replacement before the browser can clip it to maxLength. */
export function useWholePaste(value: string, change: (text: string) => void, maxLength: number) {
  const [problem, setProblem] = useState<string | null>(null);
  function onChange(text: string) {
    setProblem(null);
    change(text);
  }
  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    event.preventDefault();
    const input = event.currentTarget;
    const start = input.selectionStart ?? value.length;
    const end = input.selectionEnd ?? start;
    const text = event.clipboardData.getData("text/plain").trim();
    if (!text) return;
    if (value.length - (end - start) + text.length > maxLength) {
      change("");
      setProblem("The pasted value is too long. Check the full value.");
      return;
    }
    // A single-line input would silently join separate lines into a different value.
    input.setRangeText(text.replace(/[\r\n]/g, " "), start, end, "end");
    onChange(input.value);
  }
  return { value, maxLength, onChange, onPaste, problem };
}

export function Field({ label, value, onChange, onPaste, mono = false, maxLength = 200, inputMode, placeholder, problem, describedBy }: {
  label: string; value: string; onChange: (text: string) => void; mono?: boolean; maxLength?: number | null; inputMode?: "numeric" | "decimal" | "text"; placeholder?: string;
  problem?: string | null;
  describedBy?: string;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
}) {
  const problemId = useId();
  return <>
    <label className="field"><span>{label}</span>
      <input className={mono ? "mono" : undefined} value={value} maxLength={maxLength ?? undefined} inputMode={inputMode} placeholder={placeholder}
        aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : describedBy}
        onChange={event => onChange(event.target.value)} onPaste={onPaste} autoComplete="off" autoCapitalize="none" spellCheck={false} />
    </label>
    {problem && <p id={problemId} className="flow-error" role="alert">{problem}</p>}
  </>;
}

export function Memo({ memo, onChange }: { memo: string; onChange: (text: string) => void }) {
  return <OperationMemo memo={memo} onChange={onChange} />;
}

export function AssetSelect({ assets, value, onChange, label = "Asset" }: { assets: readonly AssetRef[]; value: string; onChange: (id: string) => void; label?: string }) {
  return <label className="field"><span>{label}</span>
    <select value={value} onChange={event => onChange(event.target.value)}>
      {assets.map(asset => <option key={asset.id} value={asset.id}>{safe(asset.symbol)}{asset.id === ROOT_REF.id ? "" : ` · ${asset.id.slice(0, 8)}…`}</option>)}
    </select>
  </label>;
}

export function Confirm({ checked, onChange, children }: { checked: boolean; onChange: (value: boolean) => void; children: string }) {
  return <label className="operation-choice"><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} /><span>{children}</span></label>;
}

/** Facts as a list: a label, a value (code when `mono`), a note beneath. */
export function Facts({ label, rows }: { label: string; rows: readonly { readonly id?: string; readonly label: string; readonly value: string; readonly mono?: boolean; readonly note?: string }[] }) {
  return <dl className="flow-facts" aria-label={label}>
    {rows.map(row => <div key={row.id ?? row.label}><dt>{safe(row.label)}</dt><dd>{row.mono ? <code>{safe(row.value)}</code> : safe(row.value)}{row.note && <small>{safe(row.note)}</small>}</dd></div>)}
  </dl>;
}
