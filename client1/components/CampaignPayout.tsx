import React, { useEffect, useState } from "react";
import { AlertTriangle, Check, Link2, Users } from "lucide-react";
import { resolveRecipient, recipientSourceLabel } from "../src/payments/resolveRecipient";
import { readReadiness } from "../src/payments/readiness";
import {
  MAX_PAYOUT_RECIPIENTS,
  parsePayoutList,
  planPayout,
  preparePayout,
  type PayoutPlan,
  type PreparedPayout,
} from "../src/payments/payoutList";
import { formatTokenAmount, type PaymentToken } from "../src/payments/tokens";
import { loadSavedLists, saveList, type SavedList } from "../src/payments/payoutStore";

interface CampaignPayoutProps {
  token: PaymentToken;
  chainId?: string;
  privateBalance: bigint;
  canTransact: boolean;
  isProcessing: boolean;
  claimLinksAvailable: boolean;
  onPay: (plan: PayoutPlan) => Promise<void>;
  /** A list to load into the editor, e.g. from "Pay this list again". */
  prefill?: { text: string; nonce: number } | null;
}

const PLACEHOLDER = "alice.real, 250\nbob.stark, 120\n0x04a1…c9f2, 75";

export const CampaignPayout: React.FC<CampaignPayoutProps> = ({ token, chainId, privateBalance, canTransact, isProcessing, claimLinksAvailable, onPay, prefill }) => {
  const [listText, setListText] = useState(prefill?.text ?? "");
  const [savedLists, setSavedLists] = useState<SavedList[]>(() => loadSavedLists());
  const [listName, setListName] = useState("");
  const [listMessage, setListMessage] = useState<string | null>(null);

  useEffect(() => {
    if (prefill) {
      setListText(prefill.text);
      setPrepared(null);
    }
  }, [prefill]);

  const handleSaveList = () => {
    try {
      setSavedLists(saveList(listName, listText));
      setListMessage(`Saved "${listName.trim()}". Load it next time from Saved lists.`);
    } catch (error: any) {
      setListMessage(error?.message || String(error));
    }
  };

  const handleLoadList = (name: string) => {
    const list = savedLists.find((item) => item.name === name);
    if (!list) return;
    setListText(list.text);
    setListName(list.name);
    setPrepared(null);
    setListMessage(null);
  };
  const [prepared, setPrepared] = useState<PreparedPayout | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [useClaimLinks, setUseClaimLinks] = useState(true);

  // Amounts were parsed with the old token's decimals and names resolved on
  // the old network, so a token or network switch invalidates the check.
  useEffect(() => {
    setPrepared(null);
  }, [token.symbol, token.decimals, chainId]);

  const checkRecipients = async () => {
    setIsChecking(true);
    try {
      setPrepared(await preparePayout(
        parsePayoutList(listText),
        token.decimals,
        (recipient) => resolveRecipient(recipient, chainId),
        readReadiness,
      ));
    } finally {
      setIsChecking(false);
    }
  };

  const amount = (value: bigint) => `${formatTokenAmount(value, token.decimals)} ${token.symbol}`;
  const linksOn = claimLinksAvailable && useClaimLinks;
  const plan = prepared ? planPayout(prepared.rows, linksOn) : null;
  const overBalance = Boolean(prepared && prepared.total > privateBalance);
  const canPay = Boolean(prepared && prepared.rows.length > 0 && prepared.errors.length === 0 && !overBalance && canTransact);
  const count = prepared?.rows.length ?? 0;

  return (
    <div className="space-y-5">
      <div className="flex gap-3 text-sm text-gray-400">
        <Users className="w-5 h-5 text-orange-400 flex-none mt-0.5" />
        <p>Paste one recipient and one {token.symbol} amount per line, straight from a spreadsheet. Every recipient is checked before anything is signed, then the whole list is paid privately in one wallet approval. Up to {MAX_PAYOUT_RECIPIENTS} recipients.</p>
      </div>
      <label className="block text-sm text-gray-300">Recipients and amounts
        <textarea
          value={listText}
          onChange={(e) => { setListText(e.target.value); setPrepared(null); }}
          placeholder={PLACEHOLDER}
          rows={7}
          className="mt-2 w-full rounded-xl bg-black border border-white/10 p-4 text-white font-mono text-sm"
        />
      </label>
      <div className="flex flex-col sm:flex-row gap-2 text-sm">
        {savedLists.length > 0 && (
          <select
            aria-label="Saved lists"
            value=""
            onChange={(e) => handleLoadList(e.target.value)}
            className="rounded-xl bg-black border border-white/10 px-3 py-2 text-gray-200"
          >
            <option value="" disabled>Saved lists…</option>
            {savedLists.map((list) => <option key={list.name} value={list.name}>{list.name}</option>)}
          </select>
        )}
        <input
          aria-label="List name"
          value={listName}
          onChange={(e) => setListName(e.target.value)}
          placeholder="Name this list, e.g. Monthly KOLs"
          className="flex-1 rounded-xl bg-black border border-white/10 px-3 py-2 text-white"
        />
        <button onClick={handleSaveList} disabled={!listText.trim() || !listName.trim()} className="rounded-xl border border-white/15 px-4 py-2 text-white disabled:opacity-40">Save list</button>
      </div>
      {listMessage && <p className="text-xs text-gray-400">{listMessage}</p>}
      {claimLinksAvailable ? (
        <label className="flex items-start gap-3 text-sm text-gray-300">
          <input type="checkbox" checked={useClaimLinks} onChange={(e) => setUseClaimLinks(e.target.checked)} className="mt-1" />
          <span>Send a claim link to anyone not marked ready. They claim privately after a one-time setup, so nobody blocks the payout.</span>
        </label>
      ) : (
        <p className="text-xs text-gray-500">Claim links are not available on this network yet, so every recipient must already have privacy activated.</p>
      )}
      <button onClick={() => void checkRecipients()} disabled={!listText.trim() || isChecking} className="w-full py-3 rounded-xl border border-white/15 text-white font-semibold disabled:opacity-40">
        {isChecking ? "Checking recipients…" : "Check recipients"}
      </button>

      {prepared && plan && (
        <div className="space-y-3">
          {prepared.rows.length > 0 && (
            <div className="rounded-xl border border-white/10 divide-y divide-white/5 text-sm">
              {prepared.rows.map((row) => {
                const viaLink = plan.links.includes(row);
                return (
                  <div key={row.line} className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="min-w-0 truncate text-white">
                      {viaLink ? <Link2 className="inline w-4 h-4 mr-2 text-purple-300" /> : <Check className="inline w-4 h-4 mr-2 text-emerald-400" />}
                      {row.recipient.label}
                      <span className="ml-2 text-xs text-gray-500">
                        {recipientSourceLabel(row.recipient.source)} · {viaLink ? "claim link" : row.readiness === "ready" ? "ready" : "direct, not checked"}
                      </span>
                    </span>
                    <span className="font-mono text-gray-200 whitespace-nowrap">{amount(row.amount)}</span>
                  </div>
                );
              })}
              <div className="flex items-center justify-between px-4 py-2.5 font-semibold text-white">
                <span>{count} recipient{count === 1 ? "" : "s"}{plan.links.length > 0 ? `, ${plan.links.length} by claim link` : ""}</span>
                <span className="font-mono">{amount(prepared.total)}</span>
              </div>
            </div>
          )}
          {prepared.errors.length > 0 && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-100 space-y-1">
              <p className="font-semibold flex items-center gap-2"><AlertTriangle className="w-4 h-4" />Fix these lines before paying</p>
              {prepared.errors.map((error) => <p key={`${error.line}-${error.message}`} className="text-red-100/80">Line {error.line}: {error.message}</p>)}
            </div>
          )}
          {overBalance && (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
              The total is more than your private balance of {amount(privateBalance)}. Shield more {token.symbol} first.
            </p>
          )}
          {plan.links.length > 0 && (
            <p className="text-xs text-gray-500">Claim-link amounts are visible on-chain when they are parked and claimed, but not who paid or who claimed. Keep the links: you can reclaim any link nobody uses.</p>
          )}
        </div>
      )}

      <button onClick={() => plan && void onPay(plan)} disabled={!canPay} className="w-full py-4 rounded-xl bg-g-glow text-ink font-bold shadow-[0_10px_30px_-12px_rgba(250,174,123,0.7)] hover:brightness-105 disabled:opacity-40 disabled:shadow-none flex items-center justify-center gap-2">
        <Users className="w-5 h-5" />
        {isProcessing ? "Generating proof…" : count ? `Pay ${count} recipient${count === 1 ? "" : "s"} privately` : "Check recipients first"}
      </button>
    </div>
  );
};

export default CampaignPayout;
