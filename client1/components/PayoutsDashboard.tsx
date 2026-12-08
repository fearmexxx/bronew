import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronRight, Download, ExternalLink, FileSpreadsheet,
  Link2, Loader2, Lock, RefreshCw, Upload, Users, Wallet,
} from "lucide-react";
import { constants, num } from "starknet";
import type { WALLET_API } from "@starknet-io/types-js";
import { useAccount } from "../src/starknet/StarknetProvider";
import { providerForChain, voyagerTxUrl } from "../src/constants";
import { parseTokenAmount } from "../src/strk20/actions";
import { resolveRecipient, recipientSourceLabel } from "../src/payments/resolveRecipient";
import { readReadiness } from "../src/payments/readiness";
import { MAX_PAYOUT_RECIPIENTS, planPayout, preparePayout, type PreparedPayout, type PreparedPayoutRow } from "../src/payments/payoutList";
import { CSV_TEMPLATE, MAX_SHEET_RECIPIENTS, parseRecipientCsv, splitIntoBatches } from "../src/payments/recipientCsv";
import { estimatePayoutFees, formatStrk, readPoolFeeFri, KNOWN_POOL_FEE_FRI } from "../src/payments/feeEstimate";
import { NotRegisteredError, executePayout } from "../src/payments/executePayout";
import { claimEscrowAddress } from "../src/payments/claimLinks";
import { loadPayouts, newPayoutId, payoutsToCsv, type PayoutRecord } from "../src/payments/payoutStore";
import { PAYMENT_TOKENS, PAYMENT_TOKEN_SYMBOLS, formatTokenAmount, tokenAddressForChain, type PaymentTokenSymbol } from "../src/payments/tokens";
import { trackFunnel } from "../src/analytics/funnel";
import { PayoutActivity } from "./PayoutActivity";

interface PayoutsDashboardProps {
  onConnect: () => void;
}

type BatchState = "waiting" | "proving" | "confirmed" | "failed";

const DAY_MS = 24 * 60 * 60 * 1000;

const privacyError = (error: any): string => {
  const message = error?.message || String(error);
  if (/NOT_REGISTERED/i.test(message)) return "Privacy is not activated for this wallet yet. Turn on the shield in your wallet, approve the one-time activation, then refresh.";
  if (/not supported|method not found|unsupported/i.test(message)) return "This wallet does not expose STRK20 Wallet API v0.10.3. Connect a privacy-enabled Xverse or Ready wallet.";
  return message;
};

const amountOf = (total: string, decimals: number) => {
  try {
    return parseTokenAmount(total.split(" ")[0] || "0", decimals);
  } catch {
    return 0n;
  }
};

/** 1250.5 -> "1,250.50" for tables and totals. */
const money = (value: bigint, decimals: number) => {
  const [whole, fraction = ""] = formatTokenAmount(value, decimals, 2).split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction.padEnd(2, "0")}`;
};

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "Earlier" : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};

interface Run {
  id: string;
  name: string;
  createdAt: string;
  token: string;
  records: PayoutRecord[];
}

/** Batches paid from one sheet show as one run. */
const groupRuns = (records: PayoutRecord[]): Run[] => {
  const runs = new Map<string, Run>();
  for (const record of records) {
    const id = record.runId ?? record.id;
    const run = runs.get(id) ?? { id, name: record.name ?? "", createdAt: record.createdAt, token: record.token, records: [] };
    run.records.push(record);
    if (record.createdAt < run.createdAt) run.createdAt = record.createdAt;
    runs.set(id, run);
  }
  return [...runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
};

const Tile: React.FC<{ label: string; value: React.ReactNode; hint?: React.ReactNode; accent?: boolean }> = ({ label, value, hint, accent }) => (
  <div className={`relative overflow-hidden rounded-2xl border p-4 ${accent ? "border-orange-400/25 bg-surface" : "border-white/10 bg-white/[0.03]"}`}>
    {accent && <div aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-g-dusk opacity-30 blur-2xl"></div>}
    <p className="relative text-xs uppercase tracking-[0.12em] text-gray-400">{label}</p>
    <p className="relative mt-2 font-mono text-2xl font-semibold text-white">{value}</p>
    {hint && <p className="relative mt-1 text-xs text-gray-500">{hint}</p>}
  </div>
);

export const PayoutsDashboard: React.FC<PayoutsDashboardProps> = ({ onConnect }) => {
  const { account, chainId, isConnected, isPrivacyCapable, walletName } = useAccount();
  const isMainnet = chainId === constants.StarknetChainId.SN_MAIN;
  const network = isMainnet ? "mainnet" as const : "sepolia" as const;
  const [tokenSymbol, setTokenSymbol] = useState<PaymentTokenSymbol>("USDC");
  const token = PAYMENT_TOKENS[tokenSymbol];
  const tokenAddress = tokenAddressForChain(token, chainId);
  const escrowAddress = claimEscrowAddress(chainId);

  const [runName, setRunName] = useState("");
  const [sheetText, setSheetText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [prepared, setPrepared] = useState<PreparedPayout | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [useClaimLinks, setUseClaimLinks] = useState(true);
  const [poolFee, setPoolFee] = useState<{ feeFri: bigint; live: boolean }>({ feeFri: KNOWN_POOL_FEE_FRI[network], live: false });
  const [privateBalance, setPrivateBalance] = useState<bigint | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [batchStates, setBatchStates] = useState<BatchState[]>([]);
  const [batchTx, setBatchTx] = useState<Record<number, string>>({});
  const [isPaying, setIsPaying] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [history, setHistory] = useState<PayoutRecord[]>(() => loadPayouts());
  const [expandedRun, setExpandedRun] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const runIdRef = useRef<string | null>(null);

  // Pool fee per transaction, read live from the pool.
  useEffect(() => {
    let cancelled = false;
    setPoolFee({ feeFri: KNOWN_POOL_FEE_FRI[network], live: false });
    void readPoolFeeFri(providerForChain(chainId), network).then((fee) => {
      if (!cancelled) setPoolFee(fee);
    });
    return () => { cancelled = true; };
  }, [chainId, network]);

  const balanceRequest = useRef(0);
  const loadBalance = useCallback(async () => {
    const request = ++balanceRequest.current;
    if (!account || !isPrivacyCapable) {
      setPrivateBalance(null);
      return;
    }
    setIsRefreshing(true);
    try {
      const balances = await account.strk20Balances([tokenAddress]);
      if (request !== balanceRequest.current) return;
      const entry: any = balances?.[0];
      setPrivateBalance(entry ? num.toBigInt(entry.balance ?? entry.amount ?? entry[1] ?? 0) : 0n);
      setBalanceError(null);
    } catch (error) {
      if (request !== balanceRequest.current) return;
      setPrivateBalance(null);
      setBalanceError(privacyError(error));
    } finally {
      if (request === balanceRequest.current) setIsRefreshing(false);
    }
  }, [account, isPrivacyCapable, tokenAddress]);

  useEffect(() => { void loadBalance(); }, [loadBalance]);

  // Amounts depend on the token's decimals and names on the network.
  const resetReview = () => {
    setPrepared(null);
    setBatchStates([]);
    setBatchTx({});
    setPayError(null);
    runIdRef.current = null;
  };
  useEffect(resetReview, [tokenSymbol, chainId]);

  const parsed = useMemo(() => parseRecipientCsv(sheetText), [sheetText]);

  const loadFile = async (file: File) => {
    if (file.size > 512 * 1024) {
      setPayError("That file is larger than 512 KB. Export only the address, name and amount columns.");
      return;
    }
    setSheetText(await file.text());
    setFileName(file.name);
    if (!runName.trim()) setRunName(file.name.replace(/\.(csv|txt)$/i, "").replace(/[-_]+/g, " "));
    resetReview();
  };

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([CSV_TEMPLATE + "\n"], { type: "text/csv" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "brotherpay-recipients-template.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const checkRecipients = async () => {
    setIsChecking(true);
    resetReview();
    try {
      setPrepared(await preparePayout(parsed, token.decimals, (recipient) => resolveRecipient(recipient, chainId), readReadiness));
    } finally {
      setIsChecking(false);
    }
  };

  const linksOn = Boolean(escrowAddress) && useClaimLinks;
  const rows = useMemo(() => prepared?.rows ?? [], [prepared]);
  const batches = useMemo(() => splitIntoBatches<PreparedPayoutRow>(rows).map((batch) => planPayout(batch, linksOn)), [rows, linksOn]);
  const plan = useMemo(() => planPayout(rows, linksOn), [rows, linksOn]);
  const fees = estimatePayoutFees(rows.length, poolFee.feeFri);
  const total = prepared?.total ?? 0n;
  const paidBatches = batchStates.filter((state) => state === "confirmed").length;
  const remaining = batches.slice(paidBatches);
  const remainingTotal = remaining.flatMap((batch) => [...batch.direct, ...batch.links]).reduce((sum, row) => sum + row.amount, 0n);
  const overBalance = privateBalance !== null && remainingTotal > privateBalance;
  const ready = Boolean(prepared && rows.length > 0 && prepared.errors.length === 0);
  const canPay = ready && isConnected && isPrivacyCapable && privateBalance !== null && !overBalance && !isPaying && remaining.length > 0;
  // Once a batch is paid, the sheet is locked so the same people can't be paid twice.
  const locked = isPaying || paidBatches > 0;
  const startNew = () => {
    setSheetText("");
    setFileName(null);
    setRunName("");
    setStatusMsg(null);
    resetReview();
  };
  const amount = (value: bigint) => `${money(value, token.decimals)} ${token.symbol}`;

  const submit = async (actions: WALLET_API.STRK20_ACTION[], pendingMessage: string, onSent?: (hash: string) => void) => {
    if (!account) throw new Error("Connect a Starknet wallet first.");
    setStatusMsg(pendingMessage);
    const response = await account.strk20InvokeTransaction(actions);
    onSent?.(response.transaction_hash);
    setStatusMsg("Proof submitted. Waiting for Starknet to confirm…");
    await providerForChain(chainId).waitForTransaction(response.transaction_hash, { retries: 400, retryInterval: 3000 });
    return response.transaction_hash;
  };

  const pay = async () => {
    if (!canPay) return;
    setIsPaying(true);
    setPayError(null);
    const runId = runIdRef.current ?? newPayoutId();
    runIdRef.current = runId;
    const states: BatchState[] = batches.map((_, index) => batchStates[index] === "confirmed" ? "confirmed" : "waiting");
    let available = privateBalance ?? 0n;
    try {
      for (let index = paidBatches; index < batches.length; index++) {
        states[index] = "proving";
        setBatchStates([...states]);
        const { record, txHash } = await executePayout({
          plan: batches[index],
          token,
          tokenAddress,
          network,
          escrowAddress,
          available,
          linkBase: `${window.location.origin}${window.location.pathname}`,
          provider: providerForChain(chainId),
          submit,
          onSaved: () => setHistory(loadPayouts()),
          name: runName.trim() || undefined,
          runId,
          batch: { index: index + 1, count: batches.length },
        });
        available -= amountOf(record.total, token.decimals);
        states[index] = "confirmed";
        setBatchStates([...states]);
        setBatchTx((current) => ({ ...current, [index]: txHash }));
        trackFunnel("campaign_payout_confirmed", { network });
      }
      const links = plan.links.length;
      setStatusMsg(`Paid ${amount(total)} to ${rows.length} recipient${rows.length === 1 ? "" : "s"} privately${batches.length > 1 ? ` in ${batches.length} batches` : " in one transaction"}.${links ? ` ${links} claim link${links === 1 ? " is" : "s are"} ready to send under Claim links.` : ""}`);
    } catch (error: any) {
      const failed = states.findIndex((state) => state === "proving");
      if (failed >= 0) states[failed] = "failed";
      setBatchStates([...states]);
      setStatusMsg(null);
      setPayError(error instanceof NotRegisteredError
        ? error.message
        : `${batches.length > 1 && failed >= 0 ? `Batch ${failed + 1} of ${batches.length} stopped: ` : ""}${privacyError(error)}${failed > 0 ? " Batches already paid stay paid; Pay again continues from this batch." : ""}`);
    } finally {
      setIsPaying(false);
      void loadBalance();
    }
  };

  // History and tiles for this network.
  const networkRecords = history.filter((record) => record.network === network);
  const runs = groupRuns(networkRecords);
  const since = Date.now() - 30 * DAY_MS;
  const paid30 = networkRecords
    .filter((record) => record.token === token.symbol && !record.pending && new Date(record.createdAt).getTime() >= since)
    .reduce((sum, record) => sum + amountOf(record.total, token.decimals), 0n);
  const recipientsPaid = networkRecords.filter((record) => !record.pending).reduce((sum, record) => sum + record.rows.length, 0);
  const openLinks = networkRecords.flatMap((record) => record.rows).filter((row) => row.link && !row.refunded).length;
  const linkRecords = networkRecords.filter((record) => record.rows.some((row) => row.link));

  const exportHistory = () => {
    const url = URL.createObjectURL(new Blob([payoutsToCsv(networkRecords)], { type: "text/csv" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `brotherpay-payouts-${network}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const payLabel = !isConnected
    ? "Connect wallet to pay"
    : isPaying
      ? `Paying batch ${Math.min(batchStates.filter((s) => s === "confirmed").length + 1, batches.length)} of ${batches.length}…`
      : !ready
        ? "Check recipients first"
        : paidBatches > 0 && remaining.length > 0
          ? `Pay remaining ${remaining.length} batch${remaining.length === 1 ? "" : "es"}`
          : paidBatches === batches.length
            ? "All batches paid"
            : `Pay ${rows.length} privately`;

  return (
    <div className="w-full max-w-6xl mx-auto space-y-6 pb-16 animate-fade-in">
      {/* Title row */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
            <Lock className="h-3.5 w-3.5" /> STRK20 privacy · {isMainnet ? "Mainnet" : "Sepolia"}
          </div>
          <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-white">Team <span className="text-gradient-warm">payouts</span></h1>
          <p className="mt-1 max-w-2xl text-gray-400">Upload who you're paying, check the total and fees, then pay everyone privately in one batch. Amounts and recipients stay hidden on-chain.</p>
        </div>
        <div className="flex rounded-xl border border-white/10 bg-white/[0.03] p-1 self-start sm:self-auto" role="group" aria-label="Token">
          {PAYMENT_TOKEN_SYMBOLS.map((option) => (
            <button key={option} onClick={() => setTokenSymbol(option)} disabled={locked} className={`rounded-lg px-4 py-1.5 text-sm font-semibold ${tokenSymbol === option ? "bg-g-glow text-ink" : "text-gray-400 hover:text-white"}`}>
              {option}
            </button>
          ))}
        </div>
      </div>

      {/* Tiles */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          accent
          label={`Private ${token.symbol} balance`}
          value={privateBalance !== null ? money(privateBalance, token.decimals) : "—"}
          hint={!isConnected
            ? <button onClick={onConnect} className="text-orange-300 hover:text-orange-200">Connect a wallet</button>
            : balanceError ? <span className="text-amber-200">{balanceError}</span>
              : <button onClick={() => void loadBalance()} className="inline-flex items-center gap-1 text-gray-400 hover:text-white"><RefreshCw className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`} />Refresh</button>}
        />
        <Tile label="Paid, last 30 days" value={money(paid30, token.decimals)} hint={`${token.symbol}, from this browser`} />
        <Tile label="Recipients paid" value={recipientsPaid.toLocaleString()} hint={`${runs.length} payout${runs.length === 1 ? "" : "s"} · ${openLinks} claim link${openLinks === 1 ? "" : "s"} out`} />
        <Tile label="Pool fee per batch" value={`${formatStrk(poolFee.feeFri)} STRK`} hint={poolFee.live ? "Read live from the pool" : "Last known value"} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.45fr_1fr] lg:items-start">
        {/* New payout */}
        <section className="rounded-3xl border border-white/10 bg-ink/80 p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-xl font-semibold text-white">New payout</h2>
            <button onClick={downloadTemplate} className="inline-flex items-center gap-1.5 text-xs text-orange-300 hover:text-orange-200"><Download className="h-3.5 w-3.5" />CSV template</button>
          </div>

          <label className="block text-sm text-gray-300">Payout name
            <input value={runName} onChange={(e) => setRunName(e.target.value)} disabled={locked} placeholder="e.g. December contractors" maxLength={60} className="mt-2 w-full rounded-xl border border-white/10 bg-black px-4 py-3 text-white placeholder:text-gray-600" />
          </label>

          <div
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => { e.preventDefault(); setIsDragging(false); if (locked) return; const file = e.dataTransfer.files?.[0]; if (file) void loadFile(file); }}
            className={`rounded-2xl border-2 border-dashed p-5 text-center transition-colors ${isDragging ? "border-orange-300 bg-orange-500/10" : "border-white/15 bg-white/[0.02]"}`}
          >
            <FileSpreadsheet className="mx-auto h-7 w-7 text-orange-300" />
            <p className="mt-2 text-sm text-white">{fileName ? <>Loaded <span className="font-semibold">{fileName}</span></> : "Drop a CSV here"}</p>
            <p className="mt-1 text-xs text-gray-500">Columns: address, name, amount. Addresses, .stark names and @handles all work.</p>
            <button onClick={() => fileInputRef.current?.click()} disabled={locked} className="mt-3 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-1.5 text-sm text-white hover:bg-white/10 disabled:opacity-40">
              <Upload className="h-4 w-4" />Choose file
            </button>
            <input ref={fileInputRef} type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) void loadFile(file); e.target.value = ""; }} />
          </div>

          <label className="block text-sm text-gray-300">Or paste from a spreadsheet
            <textarea
              value={sheetText}
              onChange={(e) => { setSheetText(e.target.value); setFileName(null); resetReview(); }}
              placeholder={"address, name, amount\nbob.stark, Bob (backend), 980\n@carla, Carla, 300"}
              rows={6}
              spellCheck={false}
              readOnly={locked}
              className="mt-2 w-full rounded-xl border border-white/10 bg-black p-4 font-mono text-sm text-white placeholder:text-gray-600"
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
            <span>{parsed.lines.length} recipient{parsed.lines.length === 1 ? "" : "s"} found{parsed.errors.length ? `, ${parsed.errors.length} line${parsed.errors.length === 1 ? "" : "s"} to fix` : ""}</span>
            <span>Up to {MAX_SHEET_RECIPIENTS}, paid in batches of {MAX_PAYOUT_RECIPIENTS}</span>
          </div>

          {escrowAddress ? (
            <label className="flex items-start gap-3 text-sm text-gray-300">
              <input type="checkbox" checked={useClaimLinks} onChange={(e) => setUseClaimLinks(e.target.checked)} disabled={locked} className="mt-1 accent-orange-400" />
              <span>Send a claim link to anyone who hasn't turned on privacy yet, so one person can't block the payout.</span>
            </label>
          ) : (
            <p className="text-xs text-gray-500">Claim links aren't available on this network yet, so every recipient must already have privacy turned on.</p>
          )}

          <button onClick={() => void checkRecipients()} disabled={!parsed.lines.length || isChecking || locked} className="w-full rounded-xl border border-white/15 bg-white/5 py-3 font-semibold text-white hover:bg-white/10 disabled:opacity-40 flex items-center justify-center gap-2">
            {isChecking ? <><Loader2 className="h-4 w-4 animate-spin" />Checking recipients…</> : <><Users className="h-4 w-4" />Check recipients</>}
          </button>
        </section>

        {/* Review and pay */}
        <aside className="relative lg:sticky lg:top-24">
          <div className="absolute -inset-px rounded-[26px] bg-g-dusk opacity-50"></div>
          <div className="relative rounded-[25px] bg-surface p-5 sm:p-6 space-y-5">
            <div>
              <p className="text-xs uppercase tracking-[0.14em] text-gray-400">Review</p>
              <p className="mt-1 font-display text-lg font-semibold text-white">{runName.trim() || "Untitled payout"}</p>
            </div>
            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between"><dt className="text-gray-400">Recipients</dt><dd className="font-mono text-white">{rows.length}{plan.links.length ? <span className="text-gray-500"> ({plan.links.length} by link)</span> : null}</dd></div>
              <div className="flex justify-between"><dt className="text-gray-400">Batches · approvals</dt><dd className="font-mono text-white">{fees.batches}</dd></div>
              <div className="flex justify-between border-t border-white/10 pt-2.5"><dt className="font-semibold text-white">Total</dt><dd className="font-mono text-xl font-semibold text-white">{amount(total)}</dd></div>
            </dl>
            <div className="rounded-2xl border border-white/10 bg-black/30 p-4 text-sm space-y-2">
              <p className="text-xs uppercase tracking-[0.12em] text-gray-400">Fee estimate, paid in STRK</p>
              <div className="flex justify-between"><span className="text-gray-400">Pool fee ({fees.batches} × {formatStrk(poolFee.feeFri)})</span><span className="font-mono text-gray-100">{formatStrk(fees.poolFeeFri)}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Network gas, est.</span><span className="font-mono text-gray-100">{formatStrk(fees.gasFri)}</span></div>
              <div className="flex justify-between border-t border-white/10 pt-2"><span className="text-white">Per recipient</span><span className="font-mono text-orange-200">{rows.length ? `${formatStrk(fees.perPayoutFri)} STRK` : "—"}</span></div>
              {rows.length > 1 && (
                <p className="text-xs text-emerald-300/90">One by one this would cost about {formatStrk(fees.oneByOneFri, 1)} STRK. Batching saves {Math.round(Number((fees.oneByOneFri - fees.totalFri) * 100n / fees.oneByOneFri))}%.</p>
              )}
            </div>

            {overBalance && (
              <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
                This needs {amount(remainingTotal)} but your private balance is {amount(privateBalance ?? 0n)}. Shield more {token.symbol} on the Pay page first.
              </p>
            )}
            {isConnected && !isPrivacyCapable && (
              <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">{walletName || "This wallet"} doesn't support STRK20 private payments. Connect Xverse or Ready.</p>
            )}

            <button
              onClick={() => (isConnected ? void pay() : onConnect())}
              disabled={isConnected && !canPay}
              className="w-full rounded-xl bg-g-glow py-4 font-bold text-ink shadow-[0_10px_30px_-12px_rgba(250,174,123,0.7)] hover:brightness-105 disabled:opacity-40 disabled:shadow-none flex items-center justify-center gap-2"
            >
              {isPaying ? <Loader2 className="h-5 w-5 animate-spin" /> : isConnected ? <Lock className="h-5 w-5" /> : <Wallet className="h-5 w-5" />}
              {payLabel}
            </button>

            {batchStates.length > 0 && (
              <ol className="space-y-1.5 text-sm">
                {batches.map((batch, index) => {
                  const state = batchStates[index] ?? "waiting";
                  const count = batch.direct.length + batch.links.length;
                  return (
                    <li key={index} className="flex items-center justify-between gap-2 rounded-lg bg-black/30 px-3 py-2">
                      <span className="flex items-center gap-2 text-gray-200">
                        {state === "confirmed" ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : state === "proving" ? <Loader2 className="h-4 w-4 animate-spin text-orange-300" /> : state === "failed" ? <AlertTriangle className="h-4 w-4 text-rose-300" /> : <span className="h-4 w-4 rounded-full border border-white/20" />}
                        Batch {index + 1} · {count} recipient{count === 1 ? "" : "s"}
                      </span>
                      {batchTx[index]
                        ? <a href={voyagerTxUrl(chainId, batchTx[index])} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-orange-300">Transaction <ExternalLink className="h-3 w-3" /></a>
                        : <span className="text-xs text-gray-500">{state === "proving" ? "Proving…" : state === "failed" ? "Stopped" : "Waiting"}</span>}
                    </li>
                  );
                })}
              </ol>
            )}
            {statusMsg && <p className="text-sm text-gray-300">{statusMsg}</p>}
            {paidBatches > 0 && !isPaying && (
              <button onClick={startNew} className="w-full rounded-xl border border-white/15 bg-white/5 py-2.5 text-sm font-semibold text-white hover:bg-white/10">
                {paidBatches === batches.length ? "Start a new payout" : "Discard the rest and start over"}
              </button>
            )}
            {payError && <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-100">{payError}</p>}
            <p className="text-xs text-gray-500">Your wallet builds each proof and signs. BrotherPay never sees your keys. Gas is an estimate from a Sepolia batch of 50.</p>
          </div>
        </aside>
      </div>

      {/* Recipient review table */}
      {prepared && (
        <section className="rounded-3xl border border-white/10 bg-white/[0.03] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-5 py-4">
            <h2 className="font-display text-lg font-semibold text-white">Recipients</h2>
            <div className="flex gap-3 text-xs">
              <span className="inline-flex items-center gap-1.5 text-emerald-300"><Check className="h-3.5 w-3.5" />{plan.direct.length} direct</span>
              {plan.links.length > 0 && <span className="inline-flex items-center gap-1.5 text-purple-300"><Link2 className="h-3.5 w-3.5" />{plan.links.length} by claim link</span>}
            </div>
          </div>
          {prepared.errors.length > 0 && (
            <div className="border-b border-rose-500/20 bg-rose-500/10 px-5 py-4 text-sm text-rose-100 space-y-1">
              <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" />Fix {prepared.errors.length === 1 ? "this line" : `these ${prepared.errors.length} lines`} before paying</p>
              {prepared.errors.slice(0, 12).map((error) => <p key={`${error.line}-${error.message}`} className="text-rose-100/80">Line {error.line}: {error.message}</p>)}
              {prepared.errors.length > 12 && <p className="text-rose-100/60">and {prepared.errors.length - 12} more</p>}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-[0.1em] text-gray-500">
                <tr>
                  <th className="px-5 py-2.5 font-medium">#</th>
                  <th className="px-3 py-2.5 font-medium">Name</th>
                  <th className="px-3 py-2.5 font-medium">Recipient</th>
                  <th className="px-3 py-2.5 font-medium">Method</th>
                  <th className="px-5 py-2.5 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {rows.map((row, index) => {
                  const viaLink = plan.links.includes(row);
                  return (
                    <tr key={row.line} className="hover:bg-white/[0.02]">
                      <td className="px-5 py-2.5 font-mono text-xs text-gray-500">{index + 1}</td>
                      <td className="px-3 py-2.5 text-white">{row.name || <span className="text-gray-500">—</span>}</td>
                      <td className="px-3 py-2.5">
                        <span className="font-mono text-gray-200">{row.recipient.label}</span>
                        <span className="ml-2 text-xs text-gray-500">{recipientSourceLabel(row.recipient.source)}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        {viaLink
                          ? <span className="inline-flex items-center gap-1 rounded-full border border-purple-400/25 bg-purple-500/10 px-2 py-0.5 text-xs text-purple-200"><Link2 className="h-3 w-3" />Claim link</span>
                          : <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-200"><Check className="h-3 w-3" />{row.readiness === "ready" ? "Ready" : "Direct"}</span>}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono text-gray-100">{money(row.amount, token.decimals)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* History */}
      <section className="rounded-3xl border border-white/10 bg-white/[0.03] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-5 py-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">History</h2>
            <p className="text-xs text-gray-500">Kept in this browser only. Export it for your accountant.</p>
          </div>
          <button onClick={exportHistory} disabled={!networkRecords.length} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-xs text-gray-200 disabled:opacity-40"><Download className="h-3.5 w-3.5" />Export CSV</button>
        </div>
        {runs.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-gray-500">No payouts on {isMainnet ? "Mainnet" : "Sepolia"} yet. Your first one shows up here.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-[0.1em] text-gray-500">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Date</th>
                  <th className="px-3 py-2.5 font-medium">Payout</th>
                  <th className="px-3 py-2.5 font-medium text-right">Recipients</th>
                  <th className="px-3 py-2.5 font-medium text-right">Total</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-5 py-2.5 font-medium text-right">Proof</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {runs.map((run) => {
                  const recipients = run.records.reduce((sum, record) => sum + record.rows.length, 0);
                  const decimals = PAYMENT_TOKENS[run.token as PaymentTokenSymbol]?.decimals ?? 18;
                  const runTotal = run.records.reduce((sum, record) => sum + amountOf(record.total, decimals), 0n);
                  const pending = run.records.some((record) => record.pending);
                  const links = run.records.flatMap((record) => record.rows).filter((row) => row.link && !row.refunded).length;
                  const expected = run.records[0]?.batch?.count ?? 1;
                  const partial = !pending && run.records.length < expected;
                  const open = expandedRun === run.id;
                  return (
                    <React.Fragment key={run.id}>
                      <tr className="cursor-pointer hover:bg-white/[0.02]" onClick={() => setExpandedRun(open ? null : run.id)}>
                        <td className="px-5 py-3 whitespace-nowrap text-gray-300">
                          <span className="inline-flex items-center gap-1.5">{open ? <ChevronDown className="h-3.5 w-3.5 text-gray-500" /> : <ChevronRight className="h-3.5 w-3.5 text-gray-500" />}{formatDate(run.createdAt)}</span>
                        </td>
                        <td className="px-3 py-3 text-white">{run.name || <span className="text-gray-500">Untitled payout</span>}</td>
                        <td className="px-3 py-3 text-right font-mono text-gray-200">{recipients}</td>
                        <td className="px-3 py-3 text-right font-mono text-white whitespace-nowrap">{run.token ? `${money(runTotal, decimals)} ${run.token}` : "—"}</td>
                        <td className="px-3 py-3">
                          {pending
                            ? <span className="rounded-full border border-amber-400/30 px-2 py-0.5 text-xs text-amber-200">Not confirmed</span>
                            : partial
                              ? <span className="rounded-full border border-rose-400/30 px-2 py-0.5 text-xs text-rose-200">{run.records.length} of {expected} batches</span>
                              : <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-200">Paid</span>}
                          {links > 0 && <span className="ml-1.5 rounded-full border border-purple-400/25 px-2 py-0.5 text-xs text-purple-200">{links} link{links === 1 ? "" : "s"}</span>}
                        </td>
                        <td className="px-5 py-3 text-right">
                          {run.records.filter((record) => record.txHash).map((record) => (
                            <a key={record.id} href={voyagerTxUrl(chainId, record.txHash!)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="ml-2 inline-flex items-center gap-1 text-xs text-orange-300 hover:text-orange-200">
                              {record.batch ? `#${record.batch.index}` : "View"}<ExternalLink className="h-3 w-3" />
                            </a>
                          ))}
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={6} className="bg-black/20 px-5 py-3">
                            <ul className="grid gap-x-8 gap-y-1.5 sm:grid-cols-2">
                              {run.records.flatMap((record) => record.rows).map((row, index) => (
                                <li key={index} className="flex items-center justify-between gap-3 text-xs">
                                  <span className="min-w-0 truncate text-gray-200">{row.label || row.address}{row.via === "link" && <Link2 className="ml-1.5 inline h-3 w-3 text-purple-300" />}</span>
                                  <span className="font-mono text-gray-300 whitespace-nowrap">{row.amount}</span>
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {linkRecords.length > 0 && (
        <section>
          <PayoutActivity
            title="Claim links"
            records={linkRecords}
            network={network}
            chainId={chainId}
            escrowFor={(version) => claimEscrowAddress(chainId, version)}
            onReclaim={() => setStatusMsg("Take back expired links from Payout history on the Pay page.")}
            canReclaim={false}
            onReuse={(text) => { setSheetText(text); setFileName(null); resetReview(); window.scrollTo({ top: 0, behavior: "smooth" }); }}
          />
        </section>
      )}
    </div>
  );
};

export default PayoutsDashboard;
