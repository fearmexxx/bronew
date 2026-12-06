import { hash, num, type RpcProvider } from "starknet";

// Reading what the pool charges. The pool takes `fee_amount` STRK (in fri,
// 1e-18 STRK) from the caller once per `apply_actions` call and sends it to
// `fee_collector` (starknet-privacy, privacy.cairo `collect_fee`).

export type PoolFee = {
  /** Fee per apply_actions call, in fri. Zero when the pool charges nothing (Sepolia). */
  feeFri: bigint;
  feeCollector: string;
};

const TRANSFER_SELECTOR = num.toBigInt(hash.getSelectorFromName("Transfer"));
export const ENC_NOTE_CREATED_SELECTOR = num.toBigInt(hash.getSelectorFromName("EncNoteCreated"));

export async function readPoolFee(provider: RpcProvider, poolAddress: string): Promise<PoolFee> {
  const [fee] = await provider.callContract({ contractAddress: poolAddress, entrypoint: "get_fee_amount" });
  const [collector] = await provider.callContract({ contractAddress: poolAddress, entrypoint: "get_fee_collector" });
  return { feeFri: num.toBigInt(fee), feeCollector: num.toHex(collector) };
}

type ReceiptEvent = { from_address: string; keys: string[]; data: string[] };

/**
 * Counts STRK transfers to the fee collector in one transaction's events.
 * Handles both ERC20 layouts: from/to as keys (newer OpenZeppelin) or as data.
 */
export function countFeeTransfers(
  events: ReceiptEvent[],
  strkAddress: string,
  feeCollector: string,
): { count: number; totalFri: bigint } {
  const strk = num.toBigInt(strkAddress);
  const collector = num.toBigInt(feeCollector);
  let count = 0;
  let totalFri = 0n;
  for (const event of events) {
    if (num.toBigInt(event.from_address) !== strk) continue;
    const keys = event.keys.map((k) => num.toBigInt(k));
    const data = event.data.map((d) => num.toBigInt(d));
    if (keys[0] !== TRANSFER_SELECTOR) continue;
    let to: bigint | undefined;
    let low: bigint | undefined;
    let high: bigint | undefined;
    if (keys.length >= 3) {
      to = keys[2];
      [low, high] = data;
    } else if (data.length >= 4) {
      to = data[1];
      [, , low, high] = data;
    }
    if (to !== collector) continue;
    count += 1;
    totalFri += (low ?? 0n) + ((high ?? 0n) << 128n);
  }
  return { count, totalFri };
}

/** Counts encrypted notes the pool created in one transaction (payouts plus change notes). */
export function countNotesCreated(events: ReceiptEvent[], poolAddress: string): number {
  const pool = num.toBigInt(poolAddress);
  return events.filter(
    (event) => num.toBigInt(event.from_address) === pool && num.toBigInt(event.keys[0]) === ENC_NOTE_CREATED_SELECTOR,
  ).length;
}

/** Pool fee shared across a batch, in fri per payout (rounded up). */
export function feePerPayout(feeFri: bigint, payouts: number): bigint {
  if (!Number.isInteger(payouts) || payouts < 1) throw new Error("Payout count must be a positive integer.");
  return (feeFri + BigInt(payouts) - 1n) / BigInt(payouts);
}

/** Formats fri as STRK with three decimals. */
export function formatStrk(fri: bigint): string {
  const whole = fri / 10n ** 18n;
  const frac = (fri % 10n ** 18n) / 10n ** 15n;
  return `${whole}.${frac.toString().padStart(3, "0")} STRK`;
}
