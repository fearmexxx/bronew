import { MAX_PAYOUT_RECIPIENTS, type ParsedPayoutList, type PayoutLine, type PayoutLineError } from "./payoutList";

// Recipient sheets for the team payouts dashboard. A sheet can be longer than
// one batch: it is paid as several batches of MAX_PAYOUT_RECIPIENTS, one
// wallet approval and one pool fee each.

export const MAX_SHEET_RECIPIENTS = 500;

export const CSV_TEMPLATE = [
  "address,name,amount",
  "0x04a1c9f2e3b7d5a8c6e4f2a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f5a7c9f2,Alice (design),1250",
  "bob.stark,Bob (backend),980.50",
  "@carla,Carla (community),300",
].join("\n");

const ADDRESS_HEADERS = ["address", "recipient", "wallet", "handle", "to", "account"];
const NAME_HEADERS = ["name", "label", "payee", "contractor", "description", "note"];
const AMOUNT_HEADERS = ["amount", "usdc", "strk", "value", "pay"];

/** Splits one CSV line, honouring "quoted, cells" and "" escapes. Also accepts ; and tab. */
export const splitCsvLine = (line: string): string[] => {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && !cell.trim()) {
      quoted = true;
      cell = "";
    } else if (char === "," || char === ";" || char === "\t") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
};

const looksLikeAmount = (value: string) => /^\d[\d_]*(\.\d+)?$/.test(value.replace(/^\$/, ""));
const looksLikeRecipient = (value: string) => /^(0x[0-9a-f]+|@[\w-]+|[\w-]+\.(stark|real))$/i.test(value);
const cleanAmount = (value: string) => value.replace(/^\$/, "").replace(/[_,\s]/g, "");

interface Columns {
  recipient: number;
  name: number | null;
  amount: number;
}

const findHeader = (cells: string[]): Columns | null => {
  const lower = cells.map((cell) => cell.toLowerCase().replace(/[^a-z]/g, ""));
  const find = (names: string[]) => lower.findIndex((cell) => names.includes(cell));
  const recipient = find(ADDRESS_HEADERS);
  const amount = find(AMOUNT_HEADERS);
  if (recipient < 0 || amount < 0) return null;
  const name = find(NAME_HEADERS);
  return { recipient, amount, name: name >= 0 ? name : null };
};

/** Without a header row, work out which cell is which from what it looks like. */
const guessColumns = (cells: string[]): Columns | null => {
  if (cells.length === 2) return { recipient: 0, name: null, amount: 1 };
  if (cells.length !== 3) return null;
  const recipient = cells.findIndex(looksLikeRecipient);
  const amount = cells.findIndex((cell, index) => index !== recipient && looksLikeAmount(cell));
  if (recipient < 0 || amount < 0) return { recipient: 0, name: 1, amount: 2 };
  return { recipient, amount, name: [0, 1, 2].find((index) => index !== recipient && index !== amount)! };
};

/**
 * Parses a recipient sheet: CSV with or without a header, any column order
 * when there is a header (address, name, amount), or pasted
 * "recipient amount" lines. Blank lines and `#` comments are skipped.
 */
export const parseRecipientCsv = (text: string, maxRows = MAX_SHEET_RECIPIENTS): ParsedPayoutList => {
  const lines: PayoutLine[] = [];
  const errors: PayoutLineError[] = [];
  let header: Columns | null = null;
  let sawData = false;

  text.replace(/^﻿/, "").split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    let cells = splitCsvLine(trimmed);
    if (!sawData && !header) {
      const found = findHeader(cells);
      if (found) {
        header = found;
        return;
      }
    }
    sawData = true;
    // Pasted "alice.stark 25" with no comma.
    if (!header && cells.length === 1) cells = trimmed.split(/\s+/);
    const columns = header ?? guessColumns(cells);
    if (!columns) {
      errors.push({ line, message: "Use address, name, amount on each line, e.g. bob.stark, Bob, 25" });
      return;
    }
    const recipient = cells[columns.recipient] ?? "";
    const amount = cleanAmount(cells[columns.amount] ?? "");
    const name = columns.name === null ? "" : (cells[columns.name] ?? "").trim();
    if (!recipient) {
      errors.push({ line, message: "This line has no recipient address." });
      return;
    }
    if (!amount) {
      errors.push({ line, message: `${recipient}: this line has no amount.` });
      return;
    }
    lines.push({ line, recipient, amount, ...(name ? { name: name.slice(0, 60) } : {}) });
  });

  if (lines.length > maxRows) {
    errors.push({ line: lines[maxRows].line, message: `A payout can include at most ${maxRows} recipients. Split the sheet in two.` });
  }
  return { lines, errors };
};

/** Splits rows into wallet-sized batches; each batch is one approval and one pool fee. */
export const splitIntoBatches = <T>(rows: T[], size = MAX_PAYOUT_RECIPIENTS): T[][] => {
  if (!Number.isInteger(size) || size < 1) throw new Error("Batch size must be a positive integer.");
  const batches: T[][] = [];
  for (let i = 0; i < rows.length; i += size) batches.push(rows.slice(i, i + size));
  return batches;
};
