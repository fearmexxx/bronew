import React, { useCallback, useEffect, useRef, useState } from "react";
import { Shield, Lock, Unlock, Send, RefreshCw, ExternalLink, AlertTriangle, Copy, Check, Link2, UserPlus, Gift, BadgeCheck } from "lucide-react";
import { CampaignPayout } from "./CampaignPayout";
import { PayoutActivity } from "./PayoutActivity";
import { HandleCard } from "./HandleCard";
import { deletePayout, loadPayouts, markRefunded, newPayoutId, savePayout, type PayoutRecord, type PayoutRow } from "../src/payments/payoutStore";
import { constants, num } from "starknet";
import type { WALLET_API } from "@starknet-io/types-js";
import { useAccount } from "../src/starknet/StarknetProvider";
import { providerForChain, voyagerTxUrl } from "../src/constants";
import { depositAction, parseTokenAmount, transferAction, withdrawAction } from "../src/strk20/actions";
import { recipientSourceLabel, resolveRecipient, type ResolvedRecipient } from "../src/payments/resolveRecipient";
import { trackFunnel } from "../src/analytics/funnel";
import type { PayoutPlan } from "../src/payments/payoutList";
import {
  LINK_TTL_SECONDS,
  buildClaimLink,
  claimActions,
  claimEscrowAddress,
  legacyClaimActions,
  legacyRefundActions,
  newClaimSecret,
  newLinkVersion,
  newShadowNonce,
  parkClaimLinksActions,
  parseClaimLink,
  refundActions,
  resolveShadowAccount,
  supportsShadowAccounts,
  type ClaimLinkDetails,
  type ShadowAccount,
} from "../src/payments/claimLinks";
import { publishReadinessCall } from "../src/payments/readiness";
import { PAYMENT_TOKENS, PAYMENT_TOKEN_SYMBOLS, formatTokenAmount, tokenAddressForChain, type PaymentTokenSymbol } from "../src/payments/tokens";

interface PrivateWalletProps {
  walletAddress: string | null;
  domain?: string;
  initialRecipient?: string;
  initialActivationInvite?: boolean;
  initialClaim?: ClaimLinkDetails;
}

const recipientType = (source: ResolvedRecipient["source"]) =>
  source === "starknet-id" ? "starknet_id" as const
    : source === "brother-id" ? "brother_id" as const
      : source === "brotherpay" ? "brotherpay_handle" as const
        : "address" as const;

const isUserRejection = (error: any) => /reject|cancel|denied|declined/i.test(error?.message || String(error));

const privacyError = (error: any): string => {
  const message = error?.message || error?.toString?.() || String(error);
  if (/NOT_REGISTERED/i.test(message)) {
    return "Privacy is not activated for this wallet yet. In Xverse, open Starknet and turn on the shield toggle, approve the one-time activation, then return here and retry.";
  }
  if (/not supported|method not found|unsupported/i.test(message)) {
    return "This wallet does not expose STRK20 Wallet API v0.10.3. Connect a privacy-enabled Xverse or Ready wallet.";
  }
  return message;
};

export const PrivateWallet: React.FC<PrivateWalletProps> = ({ walletAddress, initialRecipient, initialActivationInvite = false, initialClaim }) => {
  const [activeTab, setActiveTab] = useState<"shield" | "send" | "payout" | "unshield">(initialRecipient ? "send" : "shield");
  const [tokenSymbol, setTokenSymbol] = useState<PaymentTokenSymbol>(initialClaim?.token ?? "USDC");
  const [payouts, setPayouts] = useState<PayoutRecord[]>(() => loadPayouts());
  const [prefillList, setPrefillList] = useState<{ text: string; nonce: number } | null>(null);
  const [claimDone, setClaimDone] = useState(false);
  const [readinessName, setReadinessName] = useState("");
  const [shieldAmount, setShieldAmount] = useState("1");
  const [unshieldAmount, setUnshieldAmount] = useState("1");
  const [sendToDomain, setSendToDomain] = useState(initialRecipient || "");
  const [sendAmount, setSendAmount] = useState("1");
  const [isProcessing, setIsProcessing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSwitchingNetwork, setIsSwitchingNetwork] = useState(false);
  const [needsPrivacyActivation, setNeedsPrivacyActivation] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [privateBalance, setPrivateBalance] = useState<bigint>(0n);
  const [isPrivacyActivated, setIsPrivacyActivated] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [resolvedRecipient, setResolvedRecipient] = useState<ResolvedRecipient | null>(null);
  const [isResolvingRecipient, setIsResolvingRecipient] = useState(false);
  const [activationInviteLink, setActivationInviteLink] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState(false);
  const recipientResolutionRef = useRef<{ key: string; promise: Promise<ResolvedRecipient> } | null>(null);
  const resolvedRecipientKeyRef = useRef<string | null>(null);
  const privacyActivationTrackedRef = useRef(false);
  const { account, chainId, isConnected, isPrivacyCapable, supportedSpecs, switchNetwork, walletName } = useAccount();
  const isMainnet = chainId === constants.StarknetChainId.SN_MAIN;
  const token = PAYMENT_TOKENS[tokenSymbol];
  const tokenAddress = tokenAddressForChain(token, chainId);
  const symbol = token.symbol;
  // Where new claim links are parked: v3 once deployed, else v2 on Sepolia only.
  const linkVersion = newLinkVersion(chainId);
  const escrowAddress = linkVersion ? claimEscrowAddress(chainId, linkVersion) : null;

  useEffect(() => {
    if (initialRecipient) {
      setSendToDomain(initialRecipient);
      setActiveTab("send");
    }
  }, [initialRecipient]);

  const balanceRequestRef = useRef(0);
  const loadPrivateBalance = useCallback(async () => {
    const request = ++balanceRequestRef.current;
    if (!account || !isPrivacyCapable) {
      setPrivateBalance(0n);
      return;
    }
    setIsRefreshing(true);
    try {
      const balances = await account.strk20Balances([tokenAddress]);
      // A token switch started a newer request; this answer is for the old token.
      if (request !== balanceRequestRef.current) return;
      const entry: any = balances?.[0];
      setPrivateBalance(entry ? num.toBigInt(entry.balance ?? entry.amount ?? entry[1] ?? 0) : 0n);
      setNeedsPrivacyActivation(false);
      setIsPrivacyActivated(true);
      if (!privacyActivationTrackedRef.current) {
        privacyActivationTrackedRef.current = true;
        trackFunnel("privacy_activated", { network: isMainnet ? "mainnet" : "sepolia" });
      }
    } catch (error: any) {
      if (request !== balanceRequestRef.current) return;
      setNeedsPrivacyActivation(/NOT_REGISTERED/i.test(error?.message || String(error)));
      setIsPrivacyActivated(false);
      setStatusMsg(privacyError(error));
      setPrivateBalance(0n);
    } finally {
      if (request === balanceRequestRef.current) setIsRefreshing(false);
    }
  }, [account, isMainnet, isPrivacyCapable, tokenAddress]);

  useEffect(() => {
    privacyActivationTrackedRef.current = false;
  }, [walletAddress]);

  useEffect(() => {
    void loadPrivateBalance();
  }, [loadPrivateBalance, walletAddress]);

  const submit = async (actions: WALLET_API.STRK20_ACTION[], pendingMessage: string, onSent?: (transactionHash: string) => void) => {
    if (!isConnected || !account) throw new Error("Connect a Starknet wallet first.");
    if (!isPrivacyCapable) throw new Error("Connect a wallet supporting STRK20 Wallet API v0.10.3.");
    setStatusMsg(pendingMessage);
    const response = await account.strk20InvokeTransaction(actions);
    setTxHash(response.transaction_hash);
    onSent?.(response.transaction_hash);
    setStatusMsg("Privacy proof submitted. Waiting for Starknet confirmation…");
    await providerForChain(chainId).waitForTransaction(response.transaction_hash, { retries: 400, retryInterval: 3000 });
    // The transfer is already confirmed here; a corrupted or blocked local
    // history must not surface as a failed payment.
    try {
      const parsed = JSON.parse(localStorage.getItem("brother_strk20_transactions") || "[]");
      const stored = Array.isArray(parsed) ? parsed : [];
      localStorage.setItem("brother_strk20_transactions", JSON.stringify([
        { hash: response.transaction_hash, chainId, createdAt: new Date().toISOString() },
        ...stored.filter((entry: any) => entry?.hash !== response.transaction_hash),
      ].slice(0, 20)));
    } catch {
      // History is a convenience only.
    }
    await loadPrivateBalance();
    return response.transaction_hash;
  };

  const runAction = async (operation: () => Promise<void>) => {
    setIsProcessing(true);
    setStatusMsg(null);
    setTxHash(null);
    try {
      await operation();
    } catch (error: any) {
      setNeedsPrivacyActivation(/NOT_REGISTERED/i.test(error?.message || String(error)));
      setStatusMsg(privacyError(error));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleShield = () => runAction(async () => {
    const amount = parseTokenAmount(shieldAmount, token.decimals);
    await submit(
      [depositAction(tokenAddress, amount)],
      "Confirm shielding in your privacy-enabled wallet. Proof generation can take several minutes…",
    );
    setStatusMsg(`Shielded ${shieldAmount} ${symbol} into the STRK20 privacy pool.`);
    trackFunnel("shield_confirmed", { network: isMainnet ? "mainnet" : "sepolia" });
  });

  const handleUnshield = () => runAction(async () => {
    if (!walletAddress) throw new Error("Connect a wallet first.");
    const amount = parseTokenAmount(unshieldAmount, token.decimals);
    if (amount > privateBalance) throw new Error(`Cannot unshield more than your private ${symbol} balance.`);
    await submit(
      [withdrawAction(tokenAddress, amount, walletAddress)],
      "Confirm the STRK20 withdrawal in your wallet. The public recipient will be visible…",
    );
    setStatusMsg(`Unshielded ${unshieldAmount} ${symbol} to your public wallet.`);
    trackFunnel("unshield_confirmed", { network: isMainnet ? "mainnet" : "sepolia" });
  });

  const handlePrivateSend = () => runAction(async () => {
    const amount = parseTokenAmount(sendAmount, token.decimals);
    if (amount > privateBalance) throw new Error(`Insufficient private ${symbol} balance.`);
    const resolved = await resolveAndPreviewRecipient();
    setActivationInviteLink(null);
    try {
      await submit(
        [transferAction(tokenAddress, amount, resolved.address)],
        `Confirm the private transfer to ${resolved.label}. Sender, recipient, and amount are protected by STRK20…`,
      );
      setStatusMsg(`Privately transferred ${sendAmount} ${symbol} to ${resolved.label}.`);
      trackFunnel("private_send_confirmed", {
        network: isMainnet ? "mainnet" : "sepolia",
        recipient_type: recipientType(resolved.source),
      });
    } catch (error: any) {
      if (/NOT_REGISTERED/i.test(error?.message || String(error))) {
        setActivationInviteLink(`${window.location.origin}${window.location.pathname}?invite=1`);
        throw new Error("The recipient has not activated STRK20 privacy yet. Copy the activation invite below and ask them to activate before retrying.");
      }
      throw error;
    }
  });

  const handleCampaignPayout = (plan: PayoutPlan) => runAction(async () => {
    const rows = [...plan.direct, ...plan.links];
    const total = rows.reduce((sum, row) => sum + row.amount, 0n);
    if (rows.length === 0) throw new Error("Add at least one recipient.");
    if (total > privateBalance) throw new Error(`Insufficient private ${symbol} balance for this payout.`);
    if (plan.links.length > 0 && !escrowAddress) throw new Error("Claim links are not available on this network.");
    setActivationInviteLink(null);
    if (plan.links.length > 0 && escrowAddress) {
      // The escrow refuses links above its per-token cap; catch that before any proof is generated.
      const [cap] = await providerForChain(chainId).callContract({ contractAddress: escrowAddress, entrypoint: "max_amount", calldata: [tokenAddress] });
      const tooLarge = plan.links.filter((row) => row.amount > BigInt(cap ?? 0));
      if (BigInt(cap ?? 0) === 0n) throw new Error(`Claim links don't accept ${symbol} on this network yet.`);
      if (tooLarge.length > 0) {
        throw new Error(`Claim links are capped at ${formatTokenAmount(BigInt(cap), token.decimals)} ${symbol} each. Lower the amount for ${tooLarge.map((row) => row.recipient.label).join(", ")}, or ask them to activate privacy so they can be paid directly.`);
      }
    }
    const expiresAt = Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS;
    const linkEntries = plan.links.map((row) => ({ row, secret: newClaimSecret(), refundSecret: newClaimSecret(), amount: row.amount, expiresAt }));
    const base = `${window.location.origin}${window.location.pathname}`;
    const network = isMainnet ? "mainnet" : "sepolia";
    const linkFor = new Map(linkEntries.map((entry) => [entry.row, { link: buildClaimLink(base, { secret: entry.secret, token: symbol, amount: formatTokenAmount(entry.row.amount, token.decimals), network, version: linkVersion ?? 3, expiresAt }), refundSecret: entry.refundSecret }]));
    const record: PayoutRecord = {
      id: newPayoutId(),
      createdAt: new Date().toISOString(),
      network,
      token: symbol,
      total: `${formatTokenAmount(total, token.decimals)} ${symbol}`,
      pending: true,
      rows: rows.map((row) => ({
        label: row.recipient.label,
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
    setPayouts(loadPayouts());
    let sent = false;
    try {
      const payoutTx = await submit(
        [
          ...plan.direct.map((row) => transferAction(tokenAddress, row.amount, row.recipient.address)),
          ...(escrowAddress && linkVersion && linkVersion > 1 ? parkClaimLinksActions(tokenAddress, escrowAddress, linkEntries, linkVersion as 2 | 3) : []),
        ],
        `Confirm one private payout to ${rows.length} recipient${rows.length === 1 ? "" : "s"}. Recipients and amounts are protected by STRK20…`,
        (transactionHash) => {
          sent = true;
          savePayout({ ...record, txHash: transactionHash });
        },
      );
      savePayout({ ...record, txHash: payoutTx, pending: false });
      setPayouts(loadPayouts());
      const issuedCount = linkEntries.length;
      setStatusMsg(`Privately paid ${formatTokenAmount(total, token.decimals)} ${symbol} to ${rows.length} recipient${rows.length === 1 ? "" : "s"} in one transaction.${issuedCount ? ` Send each claim link from Payout history below to its recipient, in a private message.` : ""}`);
      trackFunnel("campaign_payout_confirmed", { network: isMainnet ? "mainnet" : "sepolia" });
    } catch (error: any) {
      // Keep the record unless the wallet clearly never sent it: its links may hold funds.
      if (!sent && (isUserRejection(error) || /NOT_REGISTERED/i.test(error?.message || String(error)))) deletePayout(record.id);
      setPayouts(loadPayouts());
      if (/NOT_REGISTERED/i.test(error?.message || String(error))) {
        setActivationInviteLink(`${window.location.origin}${window.location.pathname}?invite=1`);
        throw new Error("At least one directly paid recipient has not activated STRK20 privacy, so the wallet could not build the payout and nothing was submitted. Turn on claim links, or share the activation invite below and retry.");
      }
      if (sent) throw new Error(`The payout was sent, but its confirmation could not be read (${error?.message || error}). Its claim links are saved in Payout history; use Check claims there in a few minutes.`);
      throw error;
    }
  });

  // v3 claims and refunds pay a fresh shadow account of the connected wallet,
  // which the wallet settles into the user's private balance in the same transaction.
  const shadowAccountForClaim = async (): Promise<ShadowAccount> => {
    if (!account) throw new Error("Connect a Starknet wallet first.");
    if (!supportsShadowAccounts(supportedSpecs)) {
      throw new Error("Claiming privately needs a wallet that supports STRK20 Wallet API v0.10.4 (shadow accounts). Update Xverse or Ready and try again.");
    }
    const walletApi = (account as any).walletProvider?.features?.["starknet:walletApi"];
    if (!walletApi?.request) throw new Error("This wallet can't make private claims yet.");
    return resolveShadowAccount((call) => walletApi.request(call), providerForChain(chainId), chainId, newShadowNonce());
  };

  const handleClaim = () => runAction(async () => {
    if (!initialClaim) return;
    if (!walletAddress) throw new Error("Connect a wallet first.");
    const expectedNetwork = initialClaim.network === "mainnet";
    if (expectedNetwork !== isMainnet) throw new Error(`This link is for Starknet ${expectedNetwork ? "Mainnet" : "Sepolia"}. Switch networks in your wallet first.`);
    const linkEscrow = claimEscrowAddress(chainId, initialClaim.version);
    if (!linkEscrow) throw new Error("Claim links are not available on this network.");
    if (initialClaim.expiresAt && Date.now() / 1000 >= initialClaim.expiresAt) {
      throw new Error("This link has expired and its amount went back to the payer. Ask them to send a new one.");
    }
    const claimToken = tokenAddressForChain(PAYMENT_TOKENS[initialClaim.token], chainId);
    await submit(
      initialClaim.version === 3
        ? claimActions(claimToken, linkEscrow, initialClaim.secret, walletAddress, await shadowAccountForClaim(), chainId!)
        : legacyClaimActions(claimToken, linkEscrow, initialClaim.secret, walletAddress),
      "Confirm the private claim in your wallet. Proof generation can take several minutes…",
    );
    setClaimDone(true);
    window.history.replaceState({}, "", window.location.pathname);
    setStatusMsg(`Claimed ${initialClaim.amount} ${initialClaim.token} into your private balance.`);
    trackFunnel("claim_link_claimed", { network: isMainnet ? "mainnet" : "sepolia" });
  });

  const handleReclaim = (row: PayoutRow, record: PayoutRecord) => runAction(async () => {
    if (!walletAddress) throw new Error("Connect a wallet first.");
    if (!row.link || !row.refundSecret) throw new Error("This link has no refund key in this browser. Open the link yourself and claim it instead.");
    const details = parseClaimLink(new URL(row.link, "https://x").hash);
    const linkEscrow = details ? claimEscrowAddress(chainId, details.version) : null;
    if (!details || !linkEscrow) throw new Error("Claim links are not available on this network.");
    const reclaimToken = PAYMENT_TOKENS[record.token as PaymentTokenSymbol];
    if (!reclaimToken) throw new Error("Unknown token for this payout.");
    const reclaimTokenAddress = tokenAddressForChain(reclaimToken, chainId);
    await submit(
      details.version === 3
        ? refundActions(reclaimTokenAddress, linkEscrow, details.secret, row.refundSecret, walletAddress, await shadowAccountForClaim(), chainId!)
        : legacyRefundActions(reclaimTokenAddress, linkEscrow, row.refundSecret, walletAddress),
      "Confirm taking back the expired link in your wallet. Proof generation can take several minutes…",
    );
    markRefunded(row.link);
    setPayouts(loadPayouts());
    setStatusMsg(`${row.amount} from the expired link to ${row.label || "this recipient"} is back in your private balance.`);
  });

  const handlePublishReadiness = () => runAction(async () => {
    if (!account) throw new Error("Connect a wallet first.");
    if (isMainnet) throw new Error(".real names are a Sepolia beta. Switch to Sepolia to publish readiness.");
    const response = await account.execute([publishReadinessCall(readinessName)]);
    setTxHash(response.transaction_hash);
    setStatusMsg("Publishing readiness on your Brother name…");
    await providerForChain(chainId).waitForTransaction(response.transaction_hash);
    setStatusMsg(`${readinessName.trim().toLowerCase()} now tells payers you can receive privately.`);
  });

  const resolveAndPreviewRecipient = async (): Promise<ResolvedRecipient> => {
    const key = `${chainId || "unknown"}:${sendToDomain.trim().toLowerCase()}`;
    if (resolvedRecipient && resolvedRecipientKeyRef.current === key) return resolvedRecipient;
    if (recipientResolutionRef.current?.key === key) return recipientResolutionRef.current.promise;
    setIsResolvingRecipient(true);
    const promise = resolveRecipient(sendToDomain, chainId);
    recipientResolutionRef.current = { key, promise };
    try {
      const resolved = await promise;
      setResolvedRecipient(resolved);
      resolvedRecipientKeyRef.current = key;
      trackFunnel("recipient_resolved", {
        network: resolved.network === "Mainnet" ? "mainnet" : "sepolia",
        recipient_type: recipientType(resolved.source),
      });
      return resolved;
    } finally {
      if (recipientResolutionRef.current?.promise === promise) recipientResolutionRef.current = null;
      setIsResolvingRecipient(false);
    }
  };

  const previewRecipient = async () => {
    setStatusMsg(null);
    try {
      await resolveAndPreviewRecipient();
    } catch (error: any) {
      setResolvedRecipient(null);
      setStatusMsg(privacyError(error));
    }
  };

  const copyActivationInvite = async () => {
    if (!activationInviteLink) return;
    try {
      await navigator.clipboard.writeText(activationInviteLink);
      setInviteCopied(true);
      trackFunnel("activation_invite_copied", { entry: "activation_invite" });
      window.setTimeout(() => setInviteCopied(false), 2000);
    } catch {
      setStatusMsg("Could not copy the invite. Allow clipboard access and try again.");
    }
  };

  const canTransact = Boolean(isConnected && account && isPrivacyCapable && !isProcessing);

  const handleSwitchToMainnet = async () => {
    setIsSwitchingNetwork(true);
    setStatusMsg("Confirm the Mainnet switch in your wallet…");
    try {
      await switchNetwork(constants.StarknetChainId.SN_MAIN);
      setStatusMsg("Wallet connected to Starknet Mainnet.");
    } catch (error: any) {
      setStatusMsg(privacyError(error));
    } finally {
      setIsSwitchingNetwork(false);
    }
  };

  const copyPaymentLink = async () => {
    if (!walletAddress || !isPrivacyActivated || !isMainnet) return;
    try {
      const link = `${window.location.origin}${window.location.pathname}?pay=${encodeURIComponent(walletAddress)}`;
      await navigator.clipboard.writeText(link);
      setLinkCopied(true);
      trackFunnel("payment_link_copied", { network: "mainnet", entry: "payment_link" });
      window.setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      setStatusMsg("Could not copy the link. Allow clipboard access and try again.");
    }
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-8 animate-fade-in pb-12">
      <div className="text-center space-y-3">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-semibold">
          <Lock className="w-3.5 h-3.5" /> STRK20 · {isMainnet ? "Mainnet" : "Sepolia"}
        </div>
        <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight font-display text-white">Private <span className="text-gradient-warm">payments</span></h2>
        <p className="text-gray-400 max-w-2xl mx-auto">
          Encrypted-note balances and STARK-proven transfers managed by your privacy-enabled wallet. BrotherPay never receives your viewing key.
        </p>
      </div>

      {!isPrivacyCapable && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 flex gap-3 text-sm text-amber-100">
          <AlertTriangle className="w-5 h-5 flex-none mt-0.5" />
          <div>
            <p className="font-semibold">STRK20-compatible wallet required</p>
            <p className="text-amber-200/80 mt-1">
              {isConnected
                ? `${walletName || "The connected wallet"} does not expose the STRK20 balance and transaction methods to this page. Update the wallet, reconnect it, and make sure Starknet support is enabled.`
                : "Connect Xverse, Ready, or another wallet exposing STRK20 Wallet API v0.10.3+."}
            </p>
          </div>
        </div>
      )}

      {isPrivacyCapable && supportedSpecs.length === 0 && (
        <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-3 text-center text-xs text-emerald-200/80">
          STRK20 methods detected from {walletName || "your wallet"}; optional version metadata was not reported.
        </div>
      )}

      {needsPrivacyActivation && (
        <div className="rounded-2xl border border-orange-500/30 bg-orange-500/10 p-5 text-sm text-orange-100 space-y-3">
          <p className="font-bold text-base">Activate privacy once in {walletName || "your wallet"}</p>
          <ol className="list-decimal pl-5 space-y-1 text-orange-100/80">
            <li>Open Xverse and select your Starknet account.</li>
            <li>Make sure Mainnet is selected and keep a small public STRK balance for gas.</li>
            <li>Turn on the shield icon/toggle and approve the one-time privacy activation.</li>
            <li>Return here and press “Check activation”.</li>
          </ol>
          <div className="flex flex-wrap gap-3">
            <button onClick={() => void loadPrivateBalance()} disabled={isRefreshing} className="rounded-xl bg-orange-400 px-4 py-2 font-bold text-black disabled:opacity-50">
              {isRefreshing ? "Checking…" : "Check activation"}
            </button>
            <a href="https://www.starknet.io/blog/strkbtc-user-guide/" target="_blank" rel="noreferrer" className="rounded-xl border border-orange-400/30 px-4 py-2 font-semibold text-orange-200">
              Xverse shield guide
            </a>
          </div>
        </div>
      )}

      {initialActivationInvite && (
        <div className="rounded-2xl border border-purple-500/30 bg-purple-500/10 p-5 text-sm text-purple-100">
          <p className="font-bold text-base">You were invited to receive private payments</p>
          <p className="mt-1 text-purple-100/75">Connect Xverse or Ready on Mainnet, activate privacy once in the wallet, then return here and check activation. Afterward you can create your own payment link.</p>
        </div>
      )}

      {initialClaim && !claimDone && (
        <div className="rounded-2xl border border-purple-500/30 bg-purple-500/10 p-5 text-sm text-purple-100 space-y-3">
          <p className="font-bold text-base flex items-center gap-2"><Gift className="w-5 h-5" />You have {initialClaim.amount} {initialClaim.token} to claim privately</p>
          <ol className="list-decimal pl-5 space-y-1 text-purple-100/80">
            <li>Connect Xverse or Ready on Starknet {initialClaim.network === "mainnet" ? "Mainnet" : "Sepolia"}.</li>
            <li>Activate privacy once in the wallet if you haven't yet.</li>
            <li>Claim. The payment lands in your private balance, and nobody can see who paid you.</li>
          </ol>
          {initialClaim.expiresAt && (
            <p className="text-purple-100/70">Claim before {new Date(initialClaim.expiresAt * 1000).toLocaleDateString(undefined, { dateStyle: "medium" })}. After that the payment goes back to the payer.</p>
          )}
          <button onClick={handleClaim} disabled={!canTransact || !isPrivacyActivated} className="rounded-xl bg-purple-300 px-4 py-2 font-bold text-black disabled:opacity-50">
            {isProcessing ? "Generating proof…" : isPrivacyActivated ? "Claim privately" : "Activate privacy to claim"}
          </button>
        </div>
      )}

      {isConnected && !isMainnet && (
        <div className="rounded-2xl border border-blue-500/30 bg-blue-500/10 p-4 flex items-center justify-between gap-4 text-sm text-blue-100">
          <span>You are using Sepolia test funds. Switch to Mainnet for live STRK20 private payments.</span>
          <button onClick={handleSwitchToMainnet} disabled={isSwitchingNetwork} className="rounded-xl bg-blue-400 px-4 py-2 font-bold text-black whitespace-nowrap disabled:opacity-50">{isSwitchingNetwork ? "Waiting for wallet…" : "Switch to Mainnet"}</button>
        </div>
      )}

      <div className="rounded-3xl border border-white/10 bg-white/[0.03] p-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-widest text-gray-500">Private {symbol} balance</p>
            <p className="text-3xl font-mono font-bold text-white mt-1">{formatTokenAmount(privateBalance, token.decimals)} {symbol}</p>
          </div>
          <div className="ml-auto flex rounded-xl border border-white/10 p-1" role="group" aria-label="Token">
            {PAYMENT_TOKEN_SYMBOLS.map((option) => (
              <button key={option} onClick={() => { setTokenSymbol(option); setPrivateBalance(0n); }} disabled={isProcessing} className={`px-3 py-1.5 rounded-lg text-sm font-semibold ${tokenSymbol === option ? "bg-g-glow text-ink" : "text-gray-400 hover:text-white"}`}>
                {option}
              </button>
            ))}
          </div>
          <button onClick={() => void loadPrivateBalance()} disabled={!isPrivacyCapable || isRefreshing} className="p-3 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-40">
            <RefreshCw className={`w-5 h-5 ${isRefreshing ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {isConnected && (
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex gap-3">
            <Link2 className="w-5 h-5 text-orange-400 flex-none mt-0.5" />
            <div>
              <p className="font-semibold text-white">Receive through a private-payment link</p>
              <p className="text-xs text-gray-400 mt-1">The link shares your public Starknet address, never your viewing key or private balance. Payers choose the amount.</p>
            </div>
          </div>
          <button onClick={copyPaymentLink} disabled={!isPrivacyActivated || !isMainnet} className="rounded-xl border border-orange-500/30 bg-orange-500/10 px-4 py-2.5 text-sm font-bold text-orange-300 disabled:opacity-40 whitespace-nowrap flex items-center justify-center gap-2">
            {linkCopied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            {linkCopied ? "Copied" : !isMainnet ? "Switch to Mainnet first" : isPrivacyActivated ? "Copy payment link" : "Activate privacy first"}
          </button>
        </div>
      )}

      {isConnected && <HandleCard account={account} walletAddress={walletAddress} chainId={chainId} isPrivacyActivated={isPrivacyActivated} />}

      {isConnected && !isMainnet && isPrivacyActivated && (
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-3">
          <div className="flex gap-3">
            <BadgeCheck className="w-5 h-5 text-emerald-400 flex-none mt-0.5" />
            <div>
              <p className="font-semibold text-white">Already have a .real name? Mark it ready too</p>
              <p className="text-xs text-gray-400 mt-1">Marks your .real name as ready, so payouts send to you directly instead of by claim link. It reveals only that this name has privacy turned on.</p>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <input value={readinessName} onChange={(e) => setReadinessName(e.target.value)} placeholder="yourname.real" className="flex-1 rounded-xl bg-black border border-white/10 p-3 text-white" />
            <button onClick={handlePublishReadiness} disabled={!canTransact || !readinessName.trim()} className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm font-bold text-emerald-300 disabled:opacity-40 whitespace-nowrap">
              Mark as ready
            </button>
          </div>
        </div>
      )}

      <div className="flex rounded-2xl bg-white/[0.03] border border-white/10 p-1">
        {(["shield", "send", "payout", "unshield"] as const).map((tab) => (
          <button key={tab} onClick={() => setActiveTab(tab)} className={`flex-1 py-3 rounded-xl capitalize font-semibold transition ${activeTab === tab ? "bg-g-glow text-ink shadow-[0_8px_20px_-10px_rgba(250,174,123,0.8)]" : "text-gray-400 hover:text-white"}`}>
            {tab}
          </button>
        ))}
      </div>

      <div className="rounded-3xl border border-white/10 bg-[#1A0B2E] p-6 sm:p-8 space-y-6">
        {activeTab === "shield" && <>
          <label className="block text-sm text-gray-300">{symbol} to shield<input value={shieldAmount} onChange={(e) => setShieldAmount(e.target.value)} className="mt-2 w-full rounded-xl bg-black border border-white/10 p-4 text-white font-mono" /></label>
          <button onClick={handleShield} disabled={!canTransact} className="w-full py-4 rounded-xl bg-g-glow text-ink font-bold shadow-[0_10px_30px_-12px_rgba(250,174,123,0.7)] hover:brightness-105 disabled:opacity-40 disabled:shadow-none flex items-center justify-center gap-2"><Shield className="w-5 h-5" />{isProcessing ? "Generating proof…" : "Shield with STRK20"}</button>
        </>}
        {activeTab === "send" && <>
          <label className="block text-sm text-gray-300">Recipient @handle, .stark name, .real name, or Starknet address<input value={sendToDomain} onChange={(e) => { setSendToDomain(e.target.value); setResolvedRecipient(null); resolvedRecipientKeyRef.current = null; setActivationInviteLink(null); }} onBlur={() => void previewRecipient()} placeholder="@alice, alice.stark or 0x…" className="mt-2 w-full rounded-xl bg-black border border-white/10 p-4 text-white" /></label>
          {isResolvingRecipient && <p className="text-xs text-gray-400">Resolving recipient…</p>}
          {resolvedRecipient && (
            <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-3 text-xs text-emerald-100 flex items-center justify-between gap-3">
              <span><strong>{resolvedRecipient.label}</strong> resolved by {recipientSourceLabel(resolvedRecipient.source)} on {resolvedRecipient.network}</span>
              <Check className="w-4 h-4 flex-none" />
            </div>
          )}
          <label className="block text-sm text-gray-300">Private {symbol} amount<input value={sendAmount} onChange={(e) => setSendAmount(e.target.value)} className="mt-2 w-full rounded-xl bg-black border border-white/10 p-4 text-white font-mono" /></label>
          <button onClick={handlePrivateSend} disabled={!canTransact} className="w-full py-4 rounded-xl bg-g-glow text-ink font-bold shadow-[0_10px_30px_-12px_rgba(250,174,123,0.7)] hover:brightness-105 disabled:opacity-40 disabled:shadow-none flex items-center justify-center gap-2"><Send className="w-5 h-5" />{isProcessing ? "Generating proof…" : "Private transfer"}</button>
        </>}
        {activeTab === "payout" && (
          <CampaignPayout
            token={token}
            chainId={chainId}
            privateBalance={privateBalance}
            canTransact={canTransact}
            isProcessing={isProcessing}
            claimLinksAvailable={Boolean(escrowAddress)}
            onPay={handleCampaignPayout}
            prefill={prefillList}
          />
        )}
        {activeTab === "unshield" && <>
          <label className="block text-sm text-gray-300">{symbol} to unshield<input value={unshieldAmount} onChange={(e) => setUnshieldAmount(e.target.value)} className="mt-2 w-full rounded-xl bg-black border border-white/10 p-4 text-white font-mono" /></label>
          <button onClick={handleUnshield} disabled={!canTransact} className="w-full py-4 rounded-xl border border-orange-300/40 bg-white/5 text-orange-100 font-bold hover:bg-white/10 disabled:opacity-40 flex items-center justify-center gap-2"><Unlock className="w-5 h-5" />{isProcessing ? "Generating proof…" : "Unshield to public wallet"}</button>
        </>}
      </div>

      {statusMsg && <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-sm text-gray-200">{statusMsg}</div>}
      <PayoutActivity
        records={payouts}
        network={isMainnet ? "mainnet" : "sepolia"}
        chainId={chainId}
        escrowFor={(version) => claimEscrowAddress(chainId, version)}
        onReclaim={handleReclaim}
        canReclaim={canTransact && isPrivacyActivated}
        onReuse={(text, reuseToken) => {
          if (reuseToken in PAYMENT_TOKENS) setTokenSymbol(reuseToken as PaymentTokenSymbol);
          setPrefillList({ text, nonce: Date.now() });
          setActiveTab("payout");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      />
      {activationInviteLink && (
        <button onClick={copyActivationInvite} className="w-full rounded-xl border border-purple-500/30 bg-purple-500/10 px-4 py-3 text-sm font-bold text-purple-200 flex items-center justify-center gap-2">
          {inviteCopied ? <Check className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}
          {inviteCopied ? "Activation invite copied" : "Copy recipient activation invite"}
        </button>
      )}
      {txHash && <a href={voyagerTxUrl(chainId, txHash)} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-2 text-sm text-orange-400 hover:text-orange-300">View privacy transaction <ExternalLink className="w-4 h-4" /></a>}
      <p className="text-xs text-center text-gray-500">Direct addresses and `.stark` names resolve on the connected network. `.real` is a Sepolia-only beta and is blocked for Mainnet payments.</p>
      <p className="text-xs text-center text-gray-600">The former Brother ID escrow remains deployed for historical withdrawals but is not used by this STRK20 interface.</p>
    </div>
  );
};

export default PrivateWallet;
