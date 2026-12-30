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

export type FirstRow = "recipient" | "header";
export const firstRowQuestion = "Is the first row a recipient or a header?";

const headerName = (name: string) => /^(address|recipient)$/i.test(name);

export function needsFirstRowChoice(text: string) {
  const first = text.split(/\r\n?|\n/).find(line => line.trim());
  return first !== undefined && !/[,;\t]/.test(first) && headerName(column(first));
}

export function parseRecipients(text: string, shared: string | null, decimals: number, available: number, firstRow?: FirstRow) {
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
      if (headerName(recipient)) {
        if (shared === null && cells.length === 2 && /^amount$/i.test(value)) continue;
        if (shared !== null && cells.length === 1) {
          if (firstRow === "header") continue;
          if (firstRow !== "recipient") return { rows, errors: [{ line, message: firstRowQuestion }] };
        }
      }
    }
    if (rows.length + errors.length >= available) {
      if (available <= 0) {
        errors.push({ line, message: "Too many recipients. There is no room for more recipients here." });
        break;
      }
      let count = rows.length + errors.length;
      for (let i = index; i < lines.length; i++) if (lines[i].trim()) count++;
      const room = available === 1
        ? "There is room for 1 more recipient here."
        : `You can add ${available} more recipients here.`;
      errors.push({
        line,
        message: `Too many recipients. The list has ${count.toLocaleString("en-US")} rows. ${room} Split the list into smaller groups.`,
      });
      break;
    }
    const amount = shared === null ? value : shared.trim();
    if (!recipient || cells.length !== (shared === null ? 2 : 1) || recipient.includes('"') || recipient.length > 200) {
      errors.push({ line, message: shared === null ? "Enter an address and an amount." : "Enter one address per line." });
      continue;
    }
    try {
      if (amount.length > 60) throw new Error("The amount is too large.");
      if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)[eE][+-]?\d+$/.test(amount)) {
        const places = Number.isInteger(decimals) && decimals > 0 ? Math.min(decimals, 6) : 0;
        const example = places ? `0.${"0".repeat(places - 1)}1 instead of 1E-0${places}` : "10 instead of 1E+01";
        throw new Error(`Enter the amount as a decimal number, for example ${example}.`);
      }
      if (assetUnits(amount, decimals) === "0") throw new Error("The amount must be more than zero.");
    } catch (reason) {
      errors.push({ line, message: reason instanceof Error ? reason.message : "Enter a valid amount." });
      continue;
    }
    rows.push({ recipient, amount, line });
  }
  return { rows, errors };
}
