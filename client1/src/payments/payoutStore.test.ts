import { describe, expect, it, vi } from "vitest";
import { claimCommitment } from "./claimLinks";
import {
  HISTORY_KEY,
  LEGACY_LINKS_KEY,
  deleteList,
  deletePayout,
  loadPayouts,
  loadSavedLists,
  markRefunded,
  payoutToListText,
  payoutsToCsv,
  readClaimStatus,
  saveList,
  savePayout,
  telegramShareUrl,
  xDmUrl,
  type PayoutRecord,
} from "./payoutStore";

const memoryStorage = () => {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
};

const LINK = "https://app.test/#claim=0x1234&t=USDC&a=25&n=sepolia";

const record: PayoutRecord = {
  id: "p1",
  createdAt: "2026-11-29T10:00:00.000Z",
  network: "sepolia",
  token: "USDC",
  total: "75 USDC",
  txHash: "0xabc",
  rows: [
    { label: "alice.stark", address: "0x1", amount: "50 USDC", via: "direct" },
    { label: "bob, the mod", address: "0x2", amount: "25 USDC", via: "link", link: LINK },
  ],
};

describe("payout history", () => {
  it("saves newest first and replaces a record with the same id", () => {
    const storage = memoryStorage();
    savePayout(record, storage);
    savePayout({ ...record, id: "p2" }, storage);
    savePayout({ ...record, total: "80 USDC" }, storage);
    expect(loadPayouts(storage).map((item) => [item.id, item.total])).toEqual([["p1", "80 USDC"], ["p2", "75 USDC"]]);
  });

  it("shows links issued before history existed as one record", () => {
    const storage = memoryStorage();
    storage.setItem(LEGACY_LINKS_KEY, JSON.stringify([{ label: "carol", amount: "5 USDC", link: LINK, createdAt: "2026-11-03" }]));
    const [legacy] = loadPayouts(storage);
    expect(legacy.id).toBe("legacy-links");
    expect(legacy.rows).toEqual([{ label: "carol", address: "", amount: "5 USDC", via: "link", link: LINK }]);
  });

  it("survives corrupt or missing storage", () => {
    const storage = memoryStorage();
    storage.setItem(HISTORY_KEY, "{not json");
    expect(loadPayouts(storage)).toEqual([]);
    expect(loadPayouts(null)).toEqual([]);
  });

  it("exports CSV without claim links and with quoted cells", () => {
    const csv = payoutsToCsv([record], { [LINK]: "claimed" });
    expect(csv).not.toContain("claim=");
    expect(csv.split("\n")).toEqual([
      "date,network,token,recipient,address,amount,method,claim_status,transaction",
      "2026-11-29T10:00:00.000Z,sepolia,USDC,alice.stark,0x1,50,direct,,0xabc",
      '2026-11-29T10:00:00.000Z,sepolia,USDC,"bob, the mod",0x2,25,claim link,claimed,0xabc',
    ]);
  });

  it("turns a payout back into a pasteable list", () => {
    expect(payoutToListText(record)).toBe("alice.stark, 50\n0x2, 25");
  });
});

describe("saved lists", () => {
  it("saves, replaces by name and deletes", () => {
    const storage = memoryStorage();
    saveList("October KOLs", "a.stark, 1", storage);
    saveList("october kols", "a.stark, 2", storage);
    expect(loadSavedLists(storage).map((list) => [list.name, list.text])).toEqual([["october kols", "a.stark, 2"]]);
    expect(deleteList("october kols", storage)).toEqual([]);
  });

  it("refuses empty names and lists", () => {
    expect(() => saveList(" ", "a, 1", memoryStorage())).toThrow("Name the list");
    expect(() => saveList("x", "  ", memoryStorage())).toThrow("empty");
  });
});

describe("sharing", () => {
  it("builds a Telegram share link and an X direct message draft", () => {
    expect(telegramShareUrl(LINK, "25 USDC")).toMatch(/^https:\/\/t\.me\/share\/url\?url=https%3A%2F%2Fapp\.test%2F%23claim%3D0x1234/);
    expect(xDmUrl(LINK, "25 USDC")).toMatch(/^https:\/\/x\.com\/messages\/compose\?text=/);
    expect(decodeURIComponent(xDmUrl(LINK, "25 USDC"))).toContain(LINK);
  });
});

describe("savePayout", () => {
  const plain = (id: string): PayoutRecord => ({ ...record, id, rows: [{ label: "a", address: "0x1", amount: "1 USDC", via: "direct" }] });
  const withLink = (id: string): PayoutRecord => ({ ...record, id, rows: [{ label: "b", address: "0x2", amount: "1 USDC", via: "link", link: `L-${id}`, refundSecret: "0x5" }] });

  it("never evicts payouts that still hold claim links", () => {
    const storage = memoryStorage();
    savePayout(withLink("old"), storage);
    for (let i = 0; i < 120; i++) savePayout(plain(`p${i}`), storage);
    const ids = loadPayouts(storage).map((item) => item.id);
    expect(ids).toContain("old");
    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe("p119");
  });

  it("reports a refused write so the caller can stop before sending", () => {
    const full = { getItem: () => "[]", setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(savePayout(withLink("x"), full)).toBe(false);
    expect(savePayout(withLink("x"), memoryStorage())).toBe(true);
  });

  it("deletes a payout the wallet never sent", () => {
    const storage = memoryStorage();
    savePayout(withLink("x"), storage);
    deletePayout("x", storage);
    expect(loadPayouts(storage)).toEqual([]);
  });
});

describe("markRefunded", () => {
  it("flags the taken-back link and leaves the rest of the payout alone", () => {
    const storage = memoryStorage();
    savePayout({ id: "p1", createdAt: "", network: "sepolia", token: "USDC", total: "2 USDC", rows: [
      { label: "a", address: "0x1", amount: "1 USDC", via: "link", link: "L1", refundSecret: "0x5" },
      { label: "b", address: "0x2", amount: "1 USDC", via: "link", link: "L2", refundSecret: "0x6" },
    ] }, storage);
    markRefunded("L1", storage);
    expect(loadPayouts(storage)[0].rows.map((row) => Boolean(row.refunded))).toEqual([true, false]);
  });
});

describe("readClaimStatus", () => {
  const escrowFor = (version: 1 | 2 | 3) => `0xe5${version}`;
  const V2_LINK = "https://app.test/#claim=0x1234&t=USDC&a=25&n=sepolia&v=2&x=2000";
  const V3_LINK = "https://app.test/#claim=0x1234&t=USDC&a=25&n=sepolia&v=3&x=2000";

  it("reads the claimed flag for the link's commitment in the link's own escrow", async () => {
    const callContract = vi.fn().mockResolvedValue(["0x512", "0x17d7840", "0x1"]);
    await expect(readClaimStatus({ callContract } as any, escrowFor, LINK)).resolves.toBe("claimed");
    expect(callContract).toHaveBeenCalledWith({ contractAddress: "0xe51", entrypoint: "get_commitment", calldata: [claimCommitment("0x1234", 1)] });
  });

  it("reports v2 links as expired once their expiry passes", async () => {
    const callContract = vi.fn().mockResolvedValue(["0x512", "0x1", "0x7d0", "0xabc", "0x0"]);
    await expect(readClaimStatus({ callContract } as any, escrowFor, V2_LINK, 1999)).resolves.toBe("unclaimed");
    await expect(readClaimStatus({ callContract } as any, escrowFor, V2_LINK, 2000)).resolves.toBe("expired");
    expect(callContract).toHaveBeenCalledWith({ contractAddress: "0xe52", entrypoint: "get_commitment", calldata: [claimCommitment("0x1234", 2)] });
  });

  it("reads v3 links from the v3 escrow under the link key's commitment", async () => {
    const callContract = vi.fn().mockResolvedValue(["0x512", "0x1", "0x7d0", "0xabc", "0x0"]);
    await expect(readClaimStatus({ callContract } as any, escrowFor, V3_LINK, 2000)).resolves.toBe("expired");
    expect(callContract).toHaveBeenCalledWith({ contractAddress: "0xe53", entrypoint: "get_commitment", calldata: [claimCommitment("0x1234", 3)] });
  });

  it("reports unclaimed, unknown commitments and failures", async () => {
    await expect(readClaimStatus({ callContract: async () => ["0x512", "0x1", "0x0"] } as any, escrowFor, LINK)).resolves.toBe("unclaimed");
    await expect(readClaimStatus({ callContract: async () => ["0x0", "0x0", "0x0"] } as any, escrowFor, LINK)).resolves.toBe("unknown");
    await expect(readClaimStatus({ callContract: async () => { throw new Error("rpc"); } } as any, escrowFor, LINK)).resolves.toBe("unknown");
    await expect(readClaimStatus({ callContract: vi.fn() } as any, escrowFor, "https://app.test/")).resolves.toBe("unknown");
    await expect(readClaimStatus({ callContract: vi.fn() } as any, () => null, LINK)).resolves.toBe("unknown");
  });
});
