import { assetUnits } from "./shared/wallet-ops/pqOperations";
import type { TransferEntry } from "./pqSend";

export const importByteLimit = 128 * 1024;
export type ImportRow = TransferEntry & { line: number };
export type ImportError = { line: number; message: string };

export function filled(row: TransferEntry) {
  return !!(row.recipient.trim() || row.amount.trim());
}

// Addresses, registered names and decimal amounts cannot contain a separator or a line break.
// Accept spreadsheet quoting around each individual value without guessing at malformed records.
function column(value: string) {
  const trimmed = value.trim();
  return /^"[^"]*"$/.test(trimmed) ? trimmed.slice(1, -1).trim() : trimmed;
}

export function parseRecipients(text: string, shared: string | null, decimals: number, available: number) {
  const rows: ImportRow[] = [];
  const errors: ImportError[] = [];
  let first = true;
  const lines = text.split(/\r\n?|\n/);
  for (const [index, raw] of lines.entries()) {
    if (!raw.trim()) continue;
    const line = index + 1;
    const cells = raw.split(/[,;\t]/).map(column);
    const [recipient, value] = cells;
    if (first) {
      first = false;
      if (/^(address|recipient)$/i.test(recipient) &&
        (shared === null ? cells.length === 2 && /^amount$/i.test(value) : cells.length === 1)) continue;
    }
    if (rows.length + errors.length >= available) {
      errors.push({ line, message: "Too many recipients." });
      break;
    }
    const amount = shared === null ? value : shared.trim();
    if (!recipient || cells.length !== (shared === null ? 2 : 1) || recipient.includes('"') || recipient.length > 200) {
      errors.push({ line, message: shared === null ? "Enter an address and an amount." : "Enter one address per line." });
      continue;
    }
    try {
      if (amount.length > 60) throw new Error("The amount is too large.");
      if (assetUnits(amount, decimals) === "0") throw new Error("The amount must be more than zero.");
    } catch (reason) {
      errors.push({ line, message: reason instanceof Error ? reason.message : "Enter a valid amount." });
      continue;
    }
    rows.push({ recipient, amount, line });
  }
  return { rows, errors };
}
