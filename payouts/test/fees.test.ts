import { describe, expect, it } from "vitest";
import { hash, num } from "starknet";
import { countFeeTransfers, countNotesCreated, feePerPayout, formatStrk } from "../src/fees.js";

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const POOL = "0x40337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a";
const COLLECTOR = "0xc011ec7";
const PAYMASTER = "0xfeed";
const TRANSFER = hash.getSelectorFromName("Transfer");
const NOTE = hash.getSelectorFromName("EncNoteCreated");
const FEE = 4n * 10n ** 18n;

const keyedTransfer = (to: string, amount: bigint) => ({
  from_address: STRK,
  keys: [TRANSFER, PAYMASTER, to],
  data: [num.toHex(amount), "0x0"],
});
const dataTransfer = (to: string, amount: bigint) => ({
  from_address: STRK,
  keys: [TRANSFER],
  data: [PAYMASTER, to, num.toHex(amount), "0x0"],
});
const note = () => ({ from_address: POOL, keys: [NOTE, "0x1"], data: ["0x2"] });

describe("countFeeTransfers", () => {
  it("finds one fee in a batch transaction with many notes", () => {
    const events = [keyedTransfer(COLLECTOR, FEE), ...Array.from({ length: 51 }, note), keyedTransfer(POOL, 10n)];
    expect(countFeeTransfers(events, STRK, COLLECTOR)).toEqual({ count: 1, totalFri: FEE });
    expect(countNotesCreated(events, POOL)).toBe(51);
  });

  it("reads the older layout with from and to in data", () => {
    expect(countFeeTransfers([dataTransfer(COLLECTOR, FEE)], STRK, COLLECTOR)).toEqual({ count: 1, totalFri: FEE });
  });

  it("ignores transfers of other tokens and to other addresses", () => {
    const otherToken = { ...keyedTransfer(COLLECTOR, FEE), from_address: "0xabc" };
    expect(countFeeTransfers([otherToken, keyedTransfer(PAYMASTER, FEE)], STRK, COLLECTOR)).toEqual({
      count: 0,
      totalFri: 0n,
    });
  });
});

describe("feePerPayout", () => {
  it("shares one fee across the batch, rounding up", () => {
    expect(feePerPayout(FEE, 50)).toBe(8n * 10n ** 16n);
    expect(feePerPayout(10n, 3)).toBe(4n);
    expect(() => feePerPayout(FEE, 0)).toThrow(/positive integer/);
  });
});

describe("formatStrk", () => {
  it("shows three decimals", () => {
    expect(formatStrk(FEE)).toBe("4.000 STRK");
    expect(formatStrk(8n * 10n ** 16n)).toBe("0.080 STRK");
  });
});
