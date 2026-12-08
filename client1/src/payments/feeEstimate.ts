import { num, type RpcProvider } from "starknet";
import { MAX_PAYOUT_RECIPIENTS } from "./payoutList";

// What a batch payout costs in STRK. The privacy pool charges its fee once per
// apply_actions call (starknet-privacy, privacy.cairo `collect_fee`), so a
// batch of 50 pays one fee instead of 50. Gas grows slowly with batch size.
// Numbers measured on Sepolia on 2026-12-08 (see payouts/README.md).

export type FeeNetwork = "mainnet" | "sepolia";

const STRK = 10n ** 18n;
const milli = (value: number) => (BigInt(Math.round(value * 1000)) * STRK) / 1000n;

export const PRIVACY_POOL_ADDRESS: Record<FeeNetwork, string> = {
  mainnet: "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a",
  sepolia: "0x254a6b2997ef52e9f830ce1f543f6b29768295e8d17e2267d672c552cfe0d91",
};

/** Last read fee per pool transaction, used when the live read fails. */
export const KNOWN_POOL_FEE_FRI: Record<FeeNetwork, bigint> = {
  mainnet: milli(4.5),
  sepolia: milli(2),
};

/** Gas for one private transfer, and for a batch of 50, measured on Sepolia. */
export const GAS_SINGLE_FRI = milli(1.161);
export const GAS_BATCH_50_FRI = milli(1.64);

/** Linear gas estimate between the two measured points. */
export const estimateGasFri = (payouts: number): bigint => {
  if (payouts < 1) return 0n;
  return GAS_SINGLE_FRI + ((GAS_BATCH_50_FRI - GAS_SINGLE_FRI) * BigInt(payouts - 1)) / 49n;
};

export interface FeeEstimate {
  payouts: number;
  batches: number;
  poolFeeFri: bigint;
  gasFri: bigint;
  totalFri: bigint;
  perPayoutFri: bigint;
  /** The same payouts sent one transaction at a time. */
  oneByOneFri: bigint;
}

export const estimatePayoutFees = (payouts: number, poolFeePerTxFri: bigint, batchSize = MAX_PAYOUT_RECIPIENTS): FeeEstimate => {
  if (payouts < 1) {
    return { payouts: 0, batches: 0, poolFeeFri: 0n, gasFri: 0n, totalFri: 0n, perPayoutFri: 0n, oneByOneFri: 0n };
  }
  const batches = Math.ceil(payouts / batchSize);
  const lastBatch = payouts - (batches - 1) * batchSize;
  const gasFri = estimateGasFri(batchSize) * BigInt(batches - 1) + estimateGasFri(lastBatch);
  const poolFeeFri = poolFeePerTxFri * BigInt(batches);
  const totalFri = poolFeeFri + gasFri;
  return {
    payouts,
    batches,
    poolFeeFri,
    gasFri,
    totalFri,
    perPayoutFri: (totalFri + BigInt(payouts) - 1n) / BigInt(payouts),
    oneByOneFri: (poolFeePerTxFri + GAS_SINGLE_FRI) * BigInt(payouts),
  };
};

/** Reads the pool's fee per transaction, falling back to the last known value. */
export const readPoolFeeFri = async (provider: Pick<RpcProvider, "callContract">, network: FeeNetwork): Promise<{ feeFri: bigint; live: boolean }> => {
  try {
    const [fee] = await provider.callContract({ contractAddress: PRIVACY_POOL_ADDRESS[network], entrypoint: "get_fee_amount" });
    return { feeFri: num.toBigInt(fee), live: true };
  } catch {
    return { feeFri: KNOWN_POOL_FEE_FRI[network], live: false };
  }
};

/** STRK with up to three decimals, for fee lines. */
export const formatStrk = (fri: bigint, digits = 3): string => {
  const scale = 10n ** BigInt(digits);
  const rounded = (fri * scale + STRK / 2n) / STRK;
  const whole = rounded / scale;
  const fraction = (rounded % scale).toString().padStart(digits, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
};
