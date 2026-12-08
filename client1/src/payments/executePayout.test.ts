import { describe, expect, it, vi } from "vitest";
import { NotRegisteredError, executePayout } from "./executePayout";
import { PAYMENT_TOKENS } from "./tokens";
import type { PreparedPayoutRow } from "./payoutList";

const row = (line: number, address: string, amount: bigint, name?: string): PreparedPayoutRow => ({
  line,
  recipient: { address, label: `${address.slice(0, 6)}…`, source: "address", network: "Sepolia" },
  amount,
  readiness: "ready",
  ...(name ? { name } : {}),
});

const base = {
  token: PAYMENT_TOKENS.USDC,
  tokenAddress: "0x123",
  network: "sepolia" as const,
  escrowAddress: null,
  linkBase: "https://app.test/",
  provider: { callContract: vi.fn() },
};

describe("executePayout", () => {
  it("sends every direct payout in one submission and names the record", async () => {
    const submit = vi.fn(async (_actions, _message, onSent) => { onSent?.("0xtx"); return "0xtx"; });
    const plan = { direct: [row(1, "0x0a", 5_000_000n, "Ann"), row(2, "0x0b", 2_500_000n)], links: [] };
    const { record, txHash } = await executePayout({ ...base, plan, available: 10_000_000n, submit, name: "December", runId: "run1", batch: { index: 2, count: 3 } });
    expect(txHash).toBe("0xtx");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0]).toHaveLength(2);
    expect(record).toMatchObject({ total: "7.5 USDC", pending: false, name: "December", runId: "run1", batch: { index: 2, count: 3 } });
    expect(record.rows.map((r) => r.label)).toEqual(["Ann", "0x0b…"]);
  });

  it("refuses a payout above the balance before signing", async () => {
    const submit = vi.fn();
    await expect(executePayout({ ...base, plan: { direct: [row(1, "0x0a", 5n)], links: [] }, available: 4n, submit })).rejects.toThrow(/Insufficient/);
    expect(submit).not.toHaveBeenCalled();
  });

  it("explains an unregistered recipient", async () => {
    const submit = vi.fn(async () => { throw new Error("NOT_REGISTERED"); });
    await expect(executePayout({ ...base, plan: { direct: [row(1, "0x0a", 5n)], links: [] }, available: 5n, submit })).rejects.toBeInstanceOf(NotRegisteredError);
  });
});
