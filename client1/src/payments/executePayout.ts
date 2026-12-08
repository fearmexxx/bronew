import type { WALLET_API } from "@starknet-io/types-js";
import type { RpcProvider } from "starknet";
import { transferAction } from "../strk20/actions";
import { LINK_TTL_SECONDS, buildClaimLink, newClaimSecret, parkClaimLinksActions } from "./claimLinks";
import type { PayoutPlan } from "./payoutList";
import { deletePayout, newPayoutId, savePayout, type PayoutRecord } from "./payoutStore";
import { formatTokenAmount, type PaymentToken } from "./tokens";

// One private payout transaction: direct transfers plus claim links, in one
// wallet approval. Shared by the Pay page's list payout and the team
// payouts dashboard.

export type SubmitActions = (
  actions: WALLET_API.STRK20_ACTION[],
  pendingMessage: string,
  onSent?: (transactionHash: string) => void,
) => Promise<string>;

export interface ExecutePayoutOptions {
  plan: PayoutPlan;
  token: PaymentToken;
  tokenAddress: string;
  network: "mainnet" | "sepolia";
  escrowAddress: string | null;
  /** Private balance available to this payout. */
  available: bigint;
  /** Page the claim links open, e.g. https://app.example/ */
  linkBase: string;
  provider: Pick<RpcProvider, "callContract">;
  submit: SubmitActions;
  /** Called whenever the saved record changes, so the page can refresh history. */
  onSaved?: () => void;
  /** Team-facing name of the payout run, e.g. "March contractors". */
  name?: string;
  /** Shared id of the batches that make up one run. */
  runId?: string;
  batch?: { index: number; count: number };
}

export class NotRegisteredError extends Error {}

const isUserRejection = (error: any) => /reject|cancel|denied|declined/i.test(error?.message || String(error));
const isNotRegistered = (error: any) => /NOT_REGISTERED/i.test(error?.message || String(error));

export const executePayout = async (options: ExecutePayoutOptions): Promise<{ record: PayoutRecord; txHash: string }> => {
  const { plan, token, tokenAddress, network, escrowAddress, provider, submit, onSaved } = options;
  const symbol = token.symbol;
  const rows = [...plan.direct, ...plan.links];
  const total = rows.reduce((sum, row) => sum + row.amount, 0n);
  if (rows.length === 0) throw new Error("Add at least one recipient.");
  if (total > options.available) throw new Error(`Insufficient private ${symbol} balance for this payout.`);
  if (plan.links.length > 0 && !escrowAddress) throw new Error("Claim links are not available on this network.");
  if (plan.links.length > 0 && escrowAddress) {
    // The escrow refuses links above its per-token cap; catch that before any proof is generated.
    const [cap] = await provider.callContract({ contractAddress: escrowAddress, entrypoint: "max_amount", calldata: [tokenAddress] });
    const tooLarge = plan.links.filter((row) => row.amount > BigInt(cap ?? 0));
    if (BigInt(cap ?? 0) === 0n) throw new Error(`Claim links don't accept ${symbol} on this network yet.`);
    if (tooLarge.length > 0) {
      throw new Error(`Claim links are capped at ${formatTokenAmount(BigInt(cap), token.decimals)} ${symbol} each. Lower the amount for ${tooLarge.map((row) => row.name || row.recipient.label).join(", ")}, or ask them to activate privacy so they can be paid directly.`);
    }
  }

  const expiresAt = Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS;
  const linkEntries = plan.links.map((row) => ({ row, secret: newClaimSecret(), refundSecret: newClaimSecret(), amount: row.amount, expiresAt }));
  const linkFor = new Map(linkEntries.map((entry) => [entry.row, {
    link: buildClaimLink(options.linkBase, { secret: entry.secret, token: symbol, amount: formatTokenAmount(entry.row.amount, token.decimals), network, version: 2, expiresAt }),
    refundSecret: entry.refundSecret,
  }]));
  const record: PayoutRecord = {
    id: newPayoutId(),
    createdAt: new Date().toISOString(),
    network,
    token: symbol,
    total: `${formatTokenAmount(total, token.decimals)} ${symbol}`,
    pending: true,
    ...(options.name ? { name: options.name } : {}),
    ...(options.runId ? { runId: options.runId } : {}),
    ...(options.batch && options.batch.count > 1 ? { batch: options.batch } : {}),
    rows: rows.map((row) => ({
      label: row.name || row.recipient.label,
      address: row.recipient.address,
      amount: `${formatTokenAmount(row.amount, token.decimals)} ${symbol}`,
      via: linkFor.has(row) ? "link" as const : "direct" as const,
      ...(linkFor.has(row) ? { ...linkFor.get(row)!, expiresAt } : {}),
    })),
  };

  // Claim and refund secrets exist only here. Save them before the wallet
  // sends anything, so a closed tab or a lost confirmation can't strand the funds.
  const saved = savePayout(record);
  if (linkEntries.length > 0 && !saved) {
    throw new Error("This browser won't save payout history (storage is full or blocked), so claim links would be lost. Free up site storage or leave private browsing, then try again.");
  }
  onSaved?.();

  let sent = false;
  try {
    const txHash = await submit(
      [
        ...plan.direct.map((row) => transferAction(tokenAddress, row.amount, row.recipient.address)),
        ...(escrowAddress ? parkClaimLinksActions(tokenAddress, escrowAddress, linkEntries) : []),
      ],
      `Confirm one private payout to ${rows.length} recipient${rows.length === 1 ? "" : "s"}. Recipients and amounts are protected by STRK20…`,
      (transactionHash) => {
        sent = true;
        savePayout({ ...record, txHash: transactionHash });
        onSaved?.();
      },
    );
    const confirmed = { ...record, txHash, pending: false };
    savePayout(confirmed);
    onSaved?.();
    return { record: confirmed, txHash };
  } catch (error: any) {
    // Keep the record unless the wallet clearly never sent it: its links may hold funds.
    if (!sent && (isUserRejection(error) || isNotRegistered(error))) deletePayout(record.id);
    onSaved?.();
    if (isNotRegistered(error)) {
      throw new NotRegisteredError("At least one directly paid recipient has not activated STRK20 privacy, so the wallet could not build the payout and nothing was submitted. Turn on claim links, or share the activation invite and retry.");
    }
    if (sent) throw new Error(`The payout was sent, but its confirmation could not be read (${error?.message || error}). Its claim links are saved in Payout history; use Check claims there in a few minutes.`);
    throw error;
  }
};
