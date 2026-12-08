import { describe, expect, it } from "vitest";
import { GAS_BATCH_50_FRI, GAS_SINGLE_FRI, KNOWN_POOL_FEE_FRI, estimateGasFri, estimatePayoutFees, formatStrk, readPoolFeeFri } from "./feeEstimate";

describe("fee estimate", () => {
  it("matches the measured Sepolia points", () => {
    expect(estimateGasFri(1)).toBe(GAS_SINGLE_FRI);
    expect(estimateGasFri(50)).toBe(GAS_BATCH_50_FRI);
  });

  it("charges the pool fee once per batch", () => {
    const fees = estimatePayoutFees(50, KNOWN_POOL_FEE_FRI.sepolia);
    expect(fees.batches).toBe(1);
    expect(formatStrk(fees.totalFri)).toBe("3.64");
    expect(formatStrk(fees.perPayoutFri)).toBe("0.073");
    expect(formatStrk(fees.oneByOneFri, 1)).toBe("158.1");
  });

  it("splits large sheets into several batches", () => {
    const fees = estimatePayoutFees(120, KNOWN_POOL_FEE_FRI.mainnet);
    expect(fees.batches).toBe(3);
    expect(fees.poolFeeFri).toBe(KNOWN_POOL_FEE_FRI.mainnet * 3n);
    expect(fees.gasFri).toBe(GAS_BATCH_50_FRI * 2n + estimateGasFri(20));
  });

  it("is zero for no payouts", () => {
    expect(estimatePayoutFees(0, KNOWN_POOL_FEE_FRI.mainnet).totalFri).toBe(0n);
  });

  it("falls back to the known fee when the pool can't be read", async () => {
    const failing = { callContract: async () => { throw new Error("offline"); } };
    expect(await readPoolFeeFri(failing as any, "mainnet")).toEqual({ feeFri: KNOWN_POOL_FEE_FRI.mainnet, live: false });
    const live = { callContract: async () => ["0x1bc16d674ec80000"] };
    expect(await readPoolFeeFri(live as any, "sepolia")).toEqual({ feeFri: 2n * 10n ** 18n, live: true });
  });
});
