import { useEffect, useId, useRef, useState } from "react";
import { FileUp, Upload } from "lucide-react";
import { InfoDialog } from "./InfoDialog";
import { lockCount, subscribeLocks } from "./keys";
import type { TransferEntry } from "./pqSend";
import { filled, firstRowQuestion, importByteLimit, needsFirstRowChoice, parseRecipients, type FirstRow, type ImportError } from "./recipientList";
import { nameCheckNotice, useImportLookup } from "./recipientNames";
import type { AccountOperations } from "./walletOperations";
import "./recipient-import.css";

type Props = {
  rows: readonly TransferEntry[];
  limit: number;
  decimals: number;
  resolve?: AccountOperations["resolveName"];
  check: AccountOperations["addressCheck"];
  onAdd: (entries: TransferEntry[]) => void;
};

export function RecipientImport(props: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const available = props.limit - props.rows.filter(filled).length;
  useEffect(() => subscribeLocks(() => setOpen(false)), []);
  return <>
    <button type="button" className="button button-secondary recipient-import-trigger" aria-haspopup="dialog"
      disabled={available <= 0} ref={button} onClick={() => setOpen(true)}>
      <FileUp size={16} aria-hidden="true" /> Import recipients
    </button>
    {open && <ImportDialog {...props} available={available} button={button} close={() => setOpen(false)} />}
  </>;
}

function exceedsListLimit(value: string) {
  return value.length > importByteLimit || new TextEncoder().encode(value).length > importByteLimit;
}

function ImportDialog({ rows, available, decimals, resolve, check, onAdd, button, close }: Props & {
  available: number; button: React.RefObject<HTMLButtonElement | null>; close: () => void;
}) {
  const [text, setText] = useState("");
  const [overLimit, setOverLimit] = useState(false);
  const [shared, setShared] = useState(false);
  const [firstRow, setFirstRow] = useState<FirstRow>();
  const choiceName = useId();
  const askFirst = shared && needsFirstRowChoice(text);
  const awaitingChoice = askFirst && !firstRow;
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<ImportError[]>([]);
  const [busy, setBusy] = useState(false);
  const [nameNotice, setNameNotice] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const help = useId();
  const sizeError = useId();
  const lookup = useImportLookup(resolve, check);
  const task = useRef(0);
  useEffect(() => () => { task.current++; }, []);

  const clearErrors = () => { setMessage(""); setErrors([]); };
  function rejectList() {
    clearErrors();
    setOverLimit(true);
    setFirstRow(undefined);
  }

  function checkPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const paste = event.clipboardData.getData("text/plain");
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    // A textarea replaces the selection and normalizes CRLF to one line break.
    const next = paste.length > 2 * importByteLimit ? null
      : value.slice(0, selectionStart) + paste.replace(/\r\n?/g, "\n") + value.slice(selectionEnd);
    if (next === null || exceedsListLimit(next)) {
      event.preventDefault();
      rejectList();
    } else if (paste && next === value) {
      // Replacing a selection with the same valid text need not fire a change event.
      setOverLimit(false);
    }
  }

  function editList(value: string) {
    if (exceedsListLimit(value)) return rejectList();
    clearErrors();
    setOverLimit(false);
    setFirstRow(undefined);
    setText(value);
  }

  async function readFile(input: File) {
    const current = ++task.current;
    clearErrors();
    setOverLimit(false);
    setFirstRow(undefined);
    setText("");
    if (!/\.(csv|txt)$/i.test(input.name)) return setMessage("Choose a CSV or TXT file.");
    if (input.size > importByteLimit) return setMessage("Use a file of 128 KB or less.");
    setBusy(true);
    try {
      const content = new TextDecoder("utf-8", { fatal: true }).decode(await input.arrayBuffer());
      if (current !== task.current) return;
      if (!content.trim() || content.includes("\0")) setMessage("Choose a non-empty UTF-8 CSV or TXT file.");
      else editList(content);
    } catch {
      if (current === task.current) setMessage("Could not read the file. Choose a UTF-8 CSV or TXT file.");
    } finally {
      if (current === task.current) setBusy(false);
    }
  }

  async function add() {
    if (busy || overLimit || awaitingChoice) return;
    clearErrors();
    if (exceedsListLimit(text)) return rejectList();
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return setMessage("Decimals is a whole number from 0 to 18.");
    const parsed = parseRecipients(text, shared ? amount : null, decimals, available, firstRow);
    if (parsed.errors.length) return setErrors(parsed.errors);
    if (!parsed.rows.length) return setMessage("Enter at least one recipient.");
    const current = ++task.current;
    const generation = lockCount();
    const active = () => task.current === current && generation === lockCount();
    setBusy(true);
    try {
      const existing = rows.map(row => row.recipient.trim()).filter(Boolean);
      const values = [...existing, ...parsed.rows.map(row => row.recipient)];
      setNameNotice(nameCheckNotice(values));
      const checked = await lookup(values, active);
      if (!checked || !active()) return;
      const before = checked.slice(0, existing.length);
      const refused = before.filter(row => row.problem);
      if (refused.length) return setMessage(refused.every(row => row.unavailable)
        ? "Could not check the existing recipients. Please try again." : "Check the existing recipients before importing.");
      const seen = new Set(before.map(row => row.address.toLowerCase()));
      const problems: ImportError[] = [];
      parsed.rows.forEach(({ line }, index) => {
        const { address, problem } = checked[existing.length + index];
        const key = address.toLowerCase();
        if (problem) problems.push({ line, message: problem });
        else if (seen.has(key)) problems.push({ line, message: "Duplicate recipient." });
        else seen.add(key);
      });
      if (problems.length) return setErrors(problems);
      onAdd(parsed.rows.map(({ recipient, amount }) => ({ recipient, amount })));
      close();
    } finally {
      if (active()) { setBusy(false); setNameNotice(""); }
    }
  }

  return <InfoDialog title="Import recipients" closeLabel="Cancel" className="recipient-import"
    theme={button.current?.closest("[data-theme]")?.getAttribute("data-theme") ?? undefined}
    returnFocus={button} onClose={close}
    primaryAction={<button type="button" className="button button-primary" onClick={() => void add()}
      disabled={busy || overLimit || awaitingChoice || !text.trim() || (shared && !amount.trim())}>Add recipients</button>}>
    <div className="recipient-import-fields">
      <div id={help} className="recipient-import-guide">
        <p className="flow-note">Add up to {available} {rows.some(filled) ? "more" : "recipients"}. Use one address or registered name per line. Separate columns with a comma, semicolon or tab.</p>
        <section className="recipient-import-examples">
          <h3>Example formats</h3>
          <div className="recipient-import-columns">
            <div>
              <h4>With amounts</h4>
              <code>wallet address 1, amount 1<br />wallet address 2, amount 2</code>
            </div>
            <div>
              <h4>Addresses only</h4>
              <code>wallet address 1<br />wallet address 2</code>
            </div>
          </div>
          <p>For addresses only, select <strong>Same amount for everyone</strong> and enter one amount.</p>
        </section>
      </div>
      <div className="recipient-import-file">
        <input type="file" hidden ref={file} accept=".csv,.txt" onChange={event => {
          const selected = event.target.files?.[0];
          event.target.value = "";
          if (selected) void readFile(selected);
        }} />
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => file.current?.click()}>
          <Upload size={16} aria-hidden="true" /> Choose a file
        </button>
        <small>CSV or TXT · UTF-8 · 128 KB max</small>
      </div>
      <label className="field"><span>Paste recipients</span>
        <textarea rows={4} aria-describedby={help} value={text} disabled={busy} autoCapitalize="none" autoComplete="off" spellCheck={false}
          aria-invalid={overLimit} aria-errormessage={overLimit ? sizeError : undefined}
          placeholder={shared ? "address" : "address,amount"} onPaste={checkPaste} onChange={event => editList(event.target.value)} />
      </label>
      {overLimit && <p id={sizeError} className="flow-error" role="alert">Use a list of 128 KB or less.</p>}
      <label className="recipient-import-shared"><input type="checkbox" checked={shared} disabled={busy}
        onChange={event => { clearErrors(); setFirstRow(undefined); setShared(event.target.checked); }} /> Same amount for everyone</label>
      {shared && <label className="field"><span>Amount per recipient</span>
        <input inputMode="decimal" value={amount} disabled={busy} onChange={event => { clearErrors(); setAmount(event.target.value); }} />
      </label>}
      {askFirst && <fieldset className="recipient-import-first" disabled={busy || overLimit}>
        <legend>{firstRowQuestion}</legend>
        <label className="recipient-import-shared"><input type="radio" name={choiceName} checked={firstRow === "recipient"}
          onChange={() => { clearErrors(); setFirstRow("recipient"); }} /> Use as recipient</label>
        <label className="recipient-import-shared"><input type="radio" name={choiceName} checked={firstRow === "header"}
          onChange={() => { clearErrors(); setFirstRow("header"); }} /> Skip as header</label>
      </fieldset>}
      {busy && <p role="status">{nameNotice || "Checking recipients…"}</p>}
      {message && <p className="flow-error" role="alert">{message}</p>}
      {!!errors.length && <div role="alert" className="flow-error recipient-import-errors" tabIndex={0}>
        {errors.map(error => <div key={error.line}>Line {error.line}: {error.message}</div>)}
      </div>}
    </div>
  </InfoDialog>;
}
