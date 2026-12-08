import React, { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw, Repeat } from "lucide-react";
import {
  payoutToListText,
  payoutsToCsv,
  readClaimStatus,
  telegramShareUrl,
  xDmUrl,
  type ClaimStatus,
  type PayoutRecord,
  type PayoutRow,
} from "../src/payments/payoutStore";
import type { ClaimLinkVersion } from "../src/payments/claimLinks";
import { providerForChain } from "../src/constants";

interface PayoutActivityProps {
  records: PayoutRecord[];
  network: "mainnet" | "sepolia";
  chainId?: string;
  escrowFor: (version: ClaimLinkVersion) => string | null;
  onReclaim: (row: PayoutRow, record: PayoutRecord) => void;
  canReclaim: boolean;
  onReuse: (listText: string, token: string) => void;
  title?: string;
}

const STATUS_STYLE: Record<ClaimStatus, string> = {
  claimed: "text-emerald-300 border-emerald-400/30",
  unclaimed: "text-amber-200 border-amber-400/30",
  expired: "text-rose-200 border-rose-400/30",
  refunded: "text-gray-300 border-white/20",
  unknown: "text-gray-400 border-white/10",
};

const STATUS_LABEL: Record<ClaimStatus, string> = {
  claimed: "Claimed",
  unclaimed: "Not claimed yet",
  expired: "Expired, take it back",
  refunded: "Taken back",
  unknown: "Status unknown",
};

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "Earlier links" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

const formatExpiry = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });

export const PayoutActivity: React.FC<PayoutActivityProps> = ({ records, network, chainId, escrowFor, onReclaim, canReclaim, onReuse, title = "Payout history" }) => {
  const [statuses, setStatuses] = useState<Record<string, ClaimStatus>>({});
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const visible = records.filter((record) => record.network === network);

  const refresh = useCallback(async () => {
    const links = visible.flatMap((record) => record.rows.flatMap((row) => (row.link ? [row.link] : [])));
    if (links.length === 0) return;
    setIsRefreshing(true);
    try {
      const provider = providerForChain(chainId);
      const results = await Promise.all(links.map(async (link) => [link, await readClaimStatus(provider, escrowFor, link)] as const));
      setStatuses((current) => ({ ...current, ...Object.fromEntries(results) }));
    } catch {
      // Statuses stay "unknown"; the links themselves still work.
    } finally {
      setIsRefreshing(false);
    }
    // visible is derived from records and network, which are the real inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, network, chainId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (visible.length === 0) return null;

  const unclaimed = visible.flatMap((record) => record.rows).filter((row) => row.link && statuses[row.link] === "unclaimed").length;

  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(link);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied(null);
    }
  };

  const exportCsv = () => {
    const blob = new Blob([payoutsToCsv(visible, statuses)], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `brotherpay-payouts-${network}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold text-white">{title}</p>
          <p className="text-xs text-gray-500">
            Saved in this browser only.{unclaimed > 0 ? ` ${unclaimed} claim link${unclaimed === 1 ? " is" : "s are"} still waiting. Send a reminder.` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          {(escrowFor(1) || escrowFor(2)) && (
            <button onClick={() => void refresh()} disabled={isRefreshing} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-gray-200 flex items-center gap-1.5 disabled:opacity-40">
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`} />Check claims
            </button>
          )}
          <button onClick={exportCsv} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-gray-200 flex items-center gap-1.5">
            <Download className="w-3.5 h-3.5" />Export CSV
          </button>
        </div>
      </div>

      {visible.map((record) => (
        <div key={record.id} className="rounded-xl border border-white/10 divide-y divide-white/5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-gray-300">
            <span>
              {formatDate(record.createdAt)}{record.total ? ` · ${record.total}` : ""} · {record.rows.length} recipient{record.rows.length === 1 ? "" : "s"}
              {record.pending && <span className="ml-2 rounded-full border border-amber-400/30 px-2 py-0.5 text-xs text-amber-200" title="Saved before sending. If the wallet sent it, Check claims will show its links.">Not confirmed</span>}
            </span>
            <button onClick={() => onReuse(payoutToListText(record), record.token)} className="text-xs text-orange-300 hover:text-orange-200 flex items-center gap-1">
              <Repeat className="w-3.5 h-3.5" />Pay this list again
            </button>
          </div>
          {record.rows.map((row, index) => {
            const status: ClaimStatus | null = row.link ? (row.refunded ? "refunded" : statuses[row.link] ?? "unknown") : null;
            return (
              <div key={`${record.id}-${index}`} className="px-3 py-2 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-white">{row.label || row.address}</span>
                  <span className="font-mono text-gray-200 whitespace-nowrap">{row.amount}</span>
                </div>
                {row.link ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`rounded-full border px-2 py-0.5 ${STATUS_STYLE[status!]}`}>{STATUS_LABEL[status!]}</span>
                    {status === "expired" && row.refundSecret && (
                      <button onClick={() => onReclaim(row, record)} disabled={!canReclaim} className="rounded-lg border border-rose-400/30 px-2 py-0.5 text-rose-200 disabled:opacity-40">Take back</button>
                    )}
                    {status === "unclaimed" && row.expiresAt && <span className="text-gray-500">Expires {formatExpiry(row.expiresAt)}</span>}
                    {(status === "unclaimed" || status === "unknown") && <>
                      <a href={telegramShareUrl(row.link, row.amount)} target="_blank" rel="noreferrer" className="rounded-lg border border-sky-400/30 px-2 py-0.5 text-sky-200">Send on Telegram</a>
                      <a href={xDmUrl(row.link, row.amount)} target="_blank" rel="noreferrer" className="rounded-lg border border-white/20 px-2 py-0.5 text-gray-200">Send as X message</a>
                      <button onClick={() => void copy(row.link!)} className="rounded-lg border border-purple-400/30 px-2 py-0.5 text-purple-200">{copied === row.link ? "Copied" : "Copy link"}</button>
                    </>}
                  </div>
                ) : (
                  <span className="text-xs text-emerald-300/80">Paid directly</span>
                )}
              </div>
            );
          })}
        </div>
      ))}
      <p className="text-xs text-gray-500">Anyone with a claim link can claim it, so send each link only to its recipient, in a private message. Unclaimed links expire after 30 days; then take them back here. To cancel one sooner, open it yourself and claim it.</p>
    </div>
  );
};

export default PayoutActivity;
