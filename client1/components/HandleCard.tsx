import React, { useEffect, useState } from "react";
import { AtSign } from "lucide-react";
import { stark, type AccountInterface } from "starknet";
import { handleTypedData, networkForChain, validateHandle, type HandleRecord } from "../src/handles/handle";
import { fetchHandleForAddress, submitHandleClaim } from "../src/handles/client";

interface HandleCardProps {
  account: AccountInterface | null | undefined;
  walletAddress: string | null;
  chainId?: string;
  isPrivacyActivated: boolean;
}

/**
 * Lets a recipient claim a free @handle and say whether they can receive
 * privately. Signing is free: it's a message signature, not a transaction.
 */
export const HandleCard: React.FC<HandleCardProps> = ({ account, walletAddress, chainId, isPrivacyActivated }) => {
  const network = networkForChain(chainId);
  const [current, setCurrent] = useState<HandleRecord | null>(null);
  const [input, setInput] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCurrent(null);
    setMessage(null);
    setInput("");
    if (!walletAddress) return;
    fetchHandleForAddress(network, walletAddress)
      .then((record) => {
        if (cancelled) return;
        setCurrent(record);
        if (record) setInput(record.handle);
      })
      .catch(() => {
        // Lookup is optional; the card still lets the user claim.
      });
    return () => {
      cancelled = true;
    };
  }, [walletAddress, network]);

  const save = async () => {
    if (!account || !walletAddress) return;
    setIsSaving(true);
    setMessage(null);
    try {
      const handle = validateHandle(input);
      const ready = isPrivacyActivated;
      const issuedAt = Math.floor(Date.now() / 1000);
      const signature = stark.formatSignature(await account.signMessage(handleTypedData({ handle, ready, network, issuedAt })));
      const record = await submitHandleClaim({ handle, address: walletAddress, ready, network, issuedAt, signature });
      setCurrent(record);
      setMessage(
        record.ready
          ? `@${record.handle} is yours. Payers who use it send to you directly and privately.`
          : `@${record.handle} is yours. Turn on privacy and save again so payers can send to you directly.`,
      );
    } catch (error: any) {
      setMessage(error?.message || "Couldn't save the handle.");
    } finally {
      setIsSaving(false);
    }
  };

  const unchanged = current && current.handle === input.trim().toLowerCase().replace(/^@/, "") && current.ready === isPrivacyActivated;

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-3">
      <div className="flex gap-3">
        <AtSign className="w-5 h-5 text-orange-400 flex-none mt-0.5" />
        <div>
          <p className="font-semibold text-white">{current ? `Your handle: @${current.handle}` : "Get paid with a free @handle"}</p>
          <p className="text-xs text-gray-400 mt-1">
            {current
              ? current.ready
                ? "Payers who use your handle send to you directly and privately."
                : "Your handle says you can't receive privately yet, so payers send you a claim link instead."
              : "Give payers @yourname instead of an address. Your wallet signs a free message, no transaction. The handle shows your address and whether privacy is on."}
          </p>
        </div>
      </div>
      <div className="flex flex-col sm:flex-row gap-3">
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="@yourname" className="flex-1 rounded-xl bg-black border border-white/10 p-3 text-white" />
        <button onClick={() => void save()} disabled={!account || isSaving || !input.trim() || Boolean(unchanged)} className="rounded-xl border border-orange-500/30 bg-orange-500/10 px-4 py-2.5 text-sm font-bold text-orange-300 disabled:opacity-40 whitespace-nowrap">
          {isSaving ? "Waiting for signature…" : current ? (current.ready !== isPrivacyActivated && current.handle === input.trim().toLowerCase().replace(/^@/, "") ? "Update readiness" : "Save handle") : "Claim handle"}
        </button>
      </div>
      {!isPrivacyActivated && <p className="text-xs text-amber-200/80">Privacy isn't on for this wallet yet, so the handle will say you can't receive privately. Activate privacy first to be paid directly.</p>}
      {message && <p className="text-xs text-gray-300">{message}</p>}
    </div>
  );
};

export default HandleCard;
