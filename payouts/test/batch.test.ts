import { describe, expect, it } from "vitest";
import { chunkRows, explainBatchError, normalizeAddress, planBatch, provingBlockBehindHead } from "../src/batch.js";

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const USDC = "0x33068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb";
const ALICE = "0x123";
const BOB = "0x0456";

describe("normalizeAddress", () => {
  it("pads and lower-cases so the same recipient compares equal", () => {
    expect(normalizeAddress("0xABC")).toBe("0x" + "0".repeat(61) + "abc");
    expect(normalizeAddress(" 0x0abc ")).toBe(normalizeAddress("0xabc"));
  });

  it("rejects non-addresses, zero and values above the field", () => {
    expect(() => normalizeAddress("alice.stark")).toThrow(/Not a Starknet address/);
    expect(() => normalizeAddress("0x0")).toThrow(/out of range/);
    expect(() => normalizeAddress("0x" + "f".repeat(64))).toThrow(/out of range/);
  });
});

describe("planBatch", () => {
  it("groups by token in first-seen order and totals each token", () => {
    const plan = planBatch([
      { recipient: ALICE, token: STRK, amount: 5n },
      { recipient: BOB, token: USDC, amount: 7n },
      { recipient: BOB, token: STRK, amount: 3n },
    ]);
    expect(plan.count).toBe(3);
    expect([...plan.byToken.keys()]).toEqual([normalizeAddress(STRK), normalizeAddress(USDC)]);
    expect(plan.byToken.get(normalizeAddress(STRK))).toEqual([
      { recipient: normalizeAddress(ALICE), amount: 5n },
      { recipient: normalizeAddress(BOB), amount: 3n },
    ]);
    expect(plan.totals.get(normalizeAddress(STRK))).toBe(8n);
    expect(plan.totals.get(normalizeAddress(USDC))).toBe(7n);
  });

  it("keeps repeated payouts to one recipient as separate notes", () => {
    const plan = planBatch([
      { recipient: ALICE, token: STRK, amount: 1n },
      { recipient: ALICE, token: STRK, amount: 1n },
    ]);
    expect(plan.byToken.get(normalizeAddress(STRK))).toHaveLength(2);
  });

  it("names the bad row, using its reference when given", () => {
    expect(() => planBatch([{ recipient: ALICE, token: STRK, amount: 0n, reference: "INV-7" }])).toThrow(
      /row 1 \(INV-7\): amount must be a positive integer/,
    );
    expect(() =>
      planBatch([
        { recipient: ALICE, token: STRK, amount: 1n },
        { recipient: "bob", token: STRK, amount: 1n },
      ]),
    ).toThrow(/row 2: Not a Starknet address/);
  });

  it("refuses empty and oversized batches", () => {
    expect(() => planBatch([])).toThrow(/at least one/);
    const rows = Array.from({ length: 3 }, () => ({ recipient: ALICE, token: STRK, amount: 1n }));
    expect(() => planBatch(rows, 2)).toThrow(/at most 2 payouts; got 3/);
  });
});

describe("chunkRows", () => {
  it("splits a long list into batches no larger than the cap", () => {
    const chunks = chunkRows(Array.from({ length: 120 }, (_, i) => i), 50);
    expect(chunks.map((c) => c.length)).toEqual([50, 50, 20]);
    expect(chunks.flat()).toHaveLength(120);
  });

  it("rejects a bad size", () => {
    expect(() => chunkRows([1], 0)).toThrow(/positive integer/);
  });
});

describe("explainBatchError", () => {
  it("turns a missing channel into an actionable message", () => {
    const error = explainBatchError(new Error("Missing channel context for recipient 0xabc123"));
    expect(error.message).toMatch(/0xabc123 has not registered with the privacy pool/);
    expect(error.message).toMatch(/claim link/);
  });

  it("passes other errors through", () => {
    const original = new Error("prover timeout");
    expect(explainBatchError(original)).toBe(original);
  });
});

describe("provingBlockBehindHead", () => {
  it("proves 10 blocks behind the head by default", () => {
    expect(provingBlockBehindHead(1000)).toBe(990);
    expect(() => provingBlockBehindHead(5)).toThrow(/shorter/);
  });
});
