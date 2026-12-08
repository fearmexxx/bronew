import { num, type RpcProvider } from "starknet";
import { claimCommitment, parseClaimLink, type ClaimLinkVersion } from "./claimLinks";

// Payout history and saved recipient lists live in the payer's browser only.
// Claim links hold secrets, so they never leave this device and are left out
// of CSV exports.

export const HISTORY_KEY = "brotherpay_payouts";
export const SAVED_LISTS_KEY = "brotherpay_saved_lists";
export const LEGACY_LINKS_KEY = "brother_claim_links";
const MAX_RECORDS = 100;
const MAX_LISTS = 20;

export interface PayoutRow {
  label: string;
  address: string;
  amount: string;
  via: "direct" | "link";
  link?: string;
  /** Takes an expired, unclaimed link back. Secret: never exported. */
  refundSecret?: string;
  /** Unix seconds. */
  expiresAt?: number;
  refunded?: boolean;
}

export interface PayoutRecord {
  id: string;
  createdAt: string;
  network: "mainnet" | "sepolia";
  token: string;
  total: string;
  txHash?: string;
  /** Saved before sending so claim links survive a closed tab; cleared once confirmed. */
  pending?: boolean;
  /** Team-facing name of the run, e.g. "March contractors". */
  name?: string;
  /** Batches paid together from one sheet share a run id. */
  runId?: string;
  batch?: { index: number; count: number };
  rows: PayoutRow[];
}

export interface SavedList {
  name: string;
  text: string;
  updatedAt: string;
}

export type ClaimStatus = "claimed" | "unclaimed" | "expired" | "refunded" | "unknown";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

const browserStorage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

const readArray = <T>(key: string, storage: Storage | null): T[] => {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeArray = (key: string, value: unknown[], storage: Storage | null): boolean => {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

export const loadPayouts = (storage: Storage | null = browserStorage()): PayoutRecord[] => {
  const records = readArray<PayoutRecord>(HISTORY_KEY, storage);
  // Links issued before payout history existed, shown as one record.
  const legacy = readArray<{ label: string; amount: string; link: string; createdAt?: string }>(LEGACY_LINKS_KEY, storage);
  if (legacy.length === 0) return records;
  const network = parseClaimLink(new URL(legacy[0].link, "https://x").hash)?.network ?? "sepolia";
  return [
    ...records,
    {
      id: "legacy-links",
      createdAt: legacy[legacy.length - 1].createdAt ?? "",
      network,
      token: "",
      total: "",
      rows: legacy.map((item) => ({ label: item.label, address: "", amount: item.amount, via: "link" as const, link: item.link })),
    },
  ];
};

/** Marks one link of a saved payout as taken back by the payer. */
export const markRefunded = (link: string, storage: Storage | null = browserStorage()) => {
  const records = readArray<PayoutRecord>(HISTORY_KEY, storage).map((record) => ({
    ...record,
    rows: record.rows.map((row) => (row.link === link ? { ...row, refunded: true } : row)),
  }));
  writeArray(HISTORY_KEY, records, storage);
};

const holdsLinks = (record: PayoutRecord) => record.rows.some((row) => row.link && !row.refunded);

/**
 * Saves a payout, newest first. Records holding claim links are never
 * evicted, because the link and refund secrets exist nowhere else. Returns
 * false when the browser refused the write, so the caller can show the
 * links instead.
 */
export const savePayout = (record: PayoutRecord, storage: Storage | null = browserStorage()): boolean => {
  const all = [record, ...readArray<PayoutRecord>(HISTORY_KEY, storage).filter((item) => item.id !== record.id)];
  let spare = MAX_RECORDS - all.filter(holdsLinks).length;
  const kept = all.filter((item) => holdsLinks(item) || spare-- > 0);
  return writeArray(HISTORY_KEY, kept, storage);
};

export const deletePayout = (id: string, storage: Storage | null = browserStorage()) => {
  writeArray(HISTORY_KEY, readArray<PayoutRecord>(HISTORY_KEY, storage).filter((item) => item.id !== id), storage);
};

export const loadSavedLists = (storage: Storage | null = browserStorage()): SavedList[] =>
  readArray<SavedList>(SAVED_LISTS_KEY, storage);

export const saveList = (name: string, text: string, storage: Storage | null = browserStorage()): SavedList[] => {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Name the list first.");
  if (!text.trim()) throw new Error("The list is empty.");
  const lists = loadSavedLists(storage).filter((list) => list.name.toLowerCase() !== trimmed.toLowerCase());
  const next = [{ name: trimmed, text, updatedAt: new Date().toISOString() }, ...lists].slice(0, MAX_LISTS);
  writeArray(SAVED_LISTS_KEY, next, storage);
  return next;
};

export const deleteList = (name: string, storage: Storage | null = browserStorage()): SavedList[] => {
  const next = loadSavedLists(storage).filter((list) => list.name !== name);
  writeArray(SAVED_LISTS_KEY, next, storage);
  return next;
};

/** Turns a past payout back into pasteable "recipient, amount" lines. */
export const payoutToListText = (record: PayoutRecord): string =>
  record.rows
    .filter((row) => row.address || row.label)
    .map((row) => `${/^[^\s,;]+$/.test(row.label) ? row.label : row.address}, ${row.amount.split(" ")[0]}`)
    .join("\n");

const csvCell = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** One line per recipient, for accountants. Claim links are never exported. */
export const payoutsToCsv = (records: PayoutRecord[], statuses: Record<string, ClaimStatus> = {}): string => {
  const header = ["date", "network", "token", "recipient", "address", "amount", "method", "claim_status", "transaction", "payout"];
  const lines = records.flatMap((record) =>
    record.rows.map((row) => [
      record.createdAt,
      record.network,
      record.token,
      row.label,
      row.address,
      row.amount.split(" ")[0],
      row.via === "link" ? "claim link" : "direct",
      row.via === "link" ? (row.link ? statuses[row.link] ?? "unknown" : "unknown") : "",
      record.txHash ?? "",
      record.name ?? "",
    ].map(csvCell).join(",")),
  );
  return [header.join(","), ...lines].join("\n");
};

const shareText = (amount: string) => `You've been paid ${amount} privately with BrotherPay. Open this link to claim it:`;

/** Telegram's share sheet lets the payer pick the private chat to send to. */
export const telegramShareUrl = (link: string, amount: string) =>
  `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(shareText(amount))}`;

/** Opens an X direct message draft, never a public post, since the link is the payment. */
export const xDmUrl = (link: string, amount: string) =>
  `https://x.com/messages/compose?text=${encodeURIComponent(`${shareText(amount)} ${link}`)}`;

/**
 * Reads whether a link's parked amount was claimed. The escrow's
 * get_commitment returns (token, amount, claimed) in v1 and
 * (token, amount, expires_at, refund_hash, claimed) in v2.
 */
export const readClaimStatus = async (
  provider: Pick<RpcProvider, "callContract">,
  escrowFor: (version: ClaimLinkVersion) => string | null,
  link: string,
  now: number = Math.floor(Date.now() / 1000),
): Promise<ClaimStatus> => {
  const details = parseClaimLink(new URL(link, "https://x").hash);
  const escrow = details ? escrowFor(details.version) : null;
  if (!details || !escrow) return "unknown";
  try {
    const result = await provider.callContract({
      contractAddress: escrow,
      entrypoint: "get_commitment",
      calldata: [claimCommitment(details.secret, details.version)],
    });
    if (result.length < 3 || BigInt(result[0]) === 0n) return "unknown";
    if (BigInt(result[result.length - 1]) === 1n) return "claimed";
    const expiresAt = details.version === 2 && result.length >= 5 ? Number(BigInt(result[2])) : 0;
    return expiresAt && now >= expiresAt ? "expired" : "unclaimed";
  } catch {
    return "unknown";
  }
};

export const newPayoutId = () => `${Date.now().toString(36)}-${num.toHex(Math.floor(Math.random() * 2 ** 32)).slice(2)}`;
