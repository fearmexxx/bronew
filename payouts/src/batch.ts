import type {
  ExecuteResult,
  PrivateTransfersInterface,
  ProvingBlockId,
} from "@starkware-libs/starknet-privacy-sdk";
import type { Account } from "starknet";

// Private batch payouts: many recipients, several tokens, ONE proof and ONE
// `apply_actions` call on the pool. The pool charges its fee once per
// `apply_actions` call (starknet-privacy, packages/privacy/src/privacy.cairo,
// `collect_fee`), so the fee is shared by every payout in the batch.
//
// Ported from StarkWare's PriPay `run-multipay.ts` (Apache-2.0). Differences:
// headless (a key-holding Account signs; no PayrollContract or wallet prompt),
// validation and chunking up front, and plain data in and out so an HTTP API
// can sit on top.

export type PayoutRow = {
  /** Recipient's Starknet address. Must already be registered with the pool. */
  recipient: string;
  /** Token address. */
  token: string;
  /** Amount in the token's smallest unit. */
  amount: bigint;
  /** Optional payer reference (invoice, campaign row). Never sent on chain. */
  reference?: string;
};

export type BatchPlan = {
  /** Transfers grouped by token, in first-seen order. */
  byToken: Map<string, { recipient: string; amount: bigint }[]>;
  /** Total per token. */
  totals: Map<string, bigint>;
  /** Number of payouts in the batch. */
  count: number;
};

/** Default cap on payouts per proof, until a larger batch is measured on chain. */
export const DEFAULT_MAX_BATCH = 50;

const ADDRESS = /^0x[0-9a-fA-F]{1,64}$/;
// Felt252 modulus: addresses must be below it.
const FELT_PRIME = 2n ** 251n + 17n * 2n ** 192n + 1n;

/** Lower-case, zero-padded 0x address, so the same recipient always compares equal. */
export function normalizeAddress(address: string): string {
  const trimmed = address.trim();
  if (!ADDRESS.test(trimmed)) throw new Error(`Not a Starknet address: "${address}"`);
  const value = BigInt(trimmed);
  if (value === 0n || value >= FELT_PRIME) throw new Error(`Address out of range: "${address}"`);
  return "0x" + value.toString(16).padStart(64, "0");
}

/** Validates rows and groups them by token for one proof. */
export function planBatch(rows: PayoutRow[], maxBatch = DEFAULT_MAX_BATCH): BatchPlan {
  if (rows.length === 0) throw new Error("A batch needs at least one payout.");
  if (rows.length > maxBatch) {
    throw new Error(`A batch holds at most ${maxBatch} payouts; got ${rows.length}. Split it with chunkRows().`);
  }
  const byToken = new Map<string, { recipient: string; amount: bigint }[]>();
  const totals = new Map<string, bigint>();
  rows.forEach((row, index) => {
    const where = row.reference ? `row ${index + 1} (${row.reference})` : `row ${index + 1}`;
    if (typeof row.amount !== "bigint" || row.amount <= 0n) {
      throw new Error(`${where}: amount must be a positive integer in the token's smallest unit.`);
    }
    let recipient: string;
    let token: string;
    try {
      recipient = normalizeAddress(row.recipient);
      token = normalizeAddress(row.token);
    } catch (error) {
      throw new Error(`${where}: ${(error as Error).message}`);
    }
    const group = byToken.get(token) ?? [];
    group.push({ recipient, amount: row.amount });
    byToken.set(token, group);
    totals.set(token, (totals.get(token) ?? 0n) + row.amount);
  });
  return { byToken, totals, count: rows.length };
}

/** Splits a long payout list into batches of at most `size`. */
export function chunkRows<T>(rows: T[], size = DEFAULT_MAX_BATCH): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error("Chunk size must be a positive integer.");
  const chunks: T[][] = [];
  for (let i = 0; i < rows.length; i += size) chunks.push(rows.slice(i, i + size));
  return chunks;
}

/** Turns SDK errors into messages a payer can act on. */
export function explainBatchError(error: unknown): Error {
  const message = (error as Error)?.message ?? String(error);
  const unregistered = message.match(/Missing channel context for recipient (0x[0-9a-fA-F]+)/);
  if (unregistered) {
    return new Error(
      `Recipient ${unregistered[1]} has not registered with the privacy pool, so nothing in this batch was sent. ` +
        "Pay them with a claim link instead, or remove the row and retry.",
    );
  }
  return error instanceof Error ? error : new Error(message);
}

export type ProveOptions = {
  /** Block the proof reads state at: at least 10 blocks behind the head (see provingBlockBehindHead). */
  provingBlockId: ProvingBlockId;
};

/**
 * Builds and proves one batch. The payer's shielded balance funds every
 * transfer; change returns to the payer as a private note.
 */
export async function proveBatch(
  transfers: PrivateTransfersInterface,
  plan: BatchPlan,
  options: ProveOptions,
): Promise<ExecuteResult> {
  let builder = transfers.build({
    autoSetup: true,
    autoSelectNotes: "naive",
    autoDiscover: { notes: "refresh", channels: "refresh" },
    provingBlockId: options.provingBlockId,
  });
  for (const [token, group] of plan.byToken) {
    builder = builder.with(token, (t) => {
      t.transfer(...group);
    });
  }
  try {
    return await builder.surplusTo(transfers.user).execute();
  } catch (error) {
    throw explainBatchError(error);
  }
}

/**
 * Submits a proven pool transaction. The proof and its facts ride in the V3
 * transaction envelope, not the calldata (otherwise the pool reverts with
 * EMPTY_PROOF_FACTS). Same as PriPay's `submitExecuteResult`.
 */
export async function submitProven(account: Account, result: ExecuteResult): Promise<string> {
  const tx = await account.execute(result.callAndProof.call, {
    proofFacts: result.callAndProof.proof.proofFacts,
    proof: result.callAndProof.proof.data,
  });
  return tx.transaction_hash;
}

/** A proving block the sequencer accepts: `margin` blocks behind the latest one. */
export function provingBlockBehindHead(latestBlock: number, margin = 10): number {
  if (latestBlock < margin) throw new Error("Chain is shorter than the proving margin.");
  return latestBlock - margin;
}
