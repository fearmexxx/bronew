// Live test: pay a batch of N private transfers in ONE pool transaction, then
// one single transfer, and compare what each paid.
//
//   PAYER_ADDRESS=0x... PAYER_PRIVATE_KEY=0x... \
//     npx tsx scripts/batch-fee-test.ts --network sepolia --count 50
//
// Options:
//   --count N          transfers in the batch (default 50)
//   --amount WEI       amount per transfer in the token's smallest unit (default 1e14 = 0.0001 STRK)
//   --token STRK|USDC  token (default STRK)
//   --recipients a,b   registered recipient addresses, used round-robin (default: the payer itself)
//   --no-single        skip the single-transfer comparison
//   --allow-mainnet    required to run against mainnet (spends real funds)
//
// The payer's viewing key is read from VIEWING_KEY, or created once and kept in
// .payouts-state/ (gitignored). Once registered it cannot change: keep that file.
// The report goes to reports/ and never contains keys.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPrivateTransfers,
  IndexerDiscoveryProvider,
  ProvingServiceProofProvider,
  type PrivateTransfersInterface,
} from "@starkware-libs/starknet-privacy-sdk";
import { Account, RpcProvider, cairo, num } from "starknet";
import { planBatch, proveBatch, provingBlockBehindHead, submitProven, type PayoutRow } from "../src/batch.js";
import { countFeeTransfers, countNotesCreated, feePerPayout, formatStrk, readPoolFee } from "../src/fees.js";
import { resolveNetwork, tokenAddress, type NetworkConfig } from "../src/networks.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith("--")
    ? process.argv[index + 1]
    : fallback;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message: string) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${message}`);

function loadViewingKey(network: NetworkConfig, payer: string): bigint {
  if (process.env.VIEWING_KEY) return BigInt(process.env.VIEWING_KEY);
  const dir = join(ROOT, ".payouts-state");
  const file = join(dir, `${network.name}-${num.toHex(payer)}.json`);
  if (existsSync(file)) return BigInt(JSON.parse(readFileSync(file, "utf8")).viewingKey);
  // 200-bit secret, below the pool's MAX_VIEWING_KEY (PriPay viewing-key.ts).
  const key = BigInt("0x" + randomBytes(25).toString("hex"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ viewingKey: num.toHex(key), createdAt: new Date().toISOString() }, null, 2));
  chmodSync(file, 0o600);
  log(`Created a viewing key for ${payer} in ${file}. Keep it: notes sent to this account need it.`);
  return key;
}

/** Waits until `block` is at least 10 blocks behind the head, so the prover can read its state. */
async function waitForDepth(provider: RpcProvider, block: number, depth = 10) {
  let latest = await provider.getBlockNumber();
  while (latest - block < depth) {
    await sleep(6000);
    latest = await provider.getBlockNumber();
  }
}

type TxMeasure = {
  txHash: string;
  block: number;
  status?: string;
  transfers: number;
  notesCreated: number;
  poolFeeTransfers: number;
  poolFeePaid: string;
  gasFeePaid: string;
  l2Gas?: string;
  proveSeconds: number;
};

async function measure(
  provider: RpcProvider,
  network: NetworkConfig,
  feeCollector: string,
  txHash: string,
  transfers: number,
  proveSeconds: number,
): Promise<TxMeasure> {
  const receipt = (await provider.waitForTransaction(txHash)) as unknown as {
    block_number: number;
    execution_status?: string;
    actual_fee?: { amount: string; unit: string };
    execution_resources?: { l2_gas?: number | string };
    events: { from_address: string; keys: string[]; data: string[] }[];
  };
  const fees = countFeeTransfers(receipt.events, network.strkAddress, feeCollector);
  return {
    txHash,
    block: receipt.block_number,
    status: receipt.execution_status,
    transfers,
    notesCreated: countNotesCreated(receipt.events, network.poolAddress),
    poolFeeTransfers: fees.count,
    poolFeePaid: formatStrk(fees.totalFri),
    gasFeePaid: receipt.actual_fee ? `${formatStrk(num.toBigInt(receipt.actual_fee.amount))} (${receipt.actual_fee.unit})` : "unknown",
    l2Gas: receipt.execution_resources?.l2_gas?.toString(),
    proveSeconds,
  };
}

async function shieldedBalance(transfers: PrivateTransfersInterface, token: string): Promise<bigint> {
  const { notes } = await transfers.discoverNotes({ tokens: [num.toBigInt(token)] });
  return (notes.get(token) ?? []).reduce((sum, note) => sum + note.amount, 0n);
}

async function main() {
  const network = resolveNetwork(arg("network", "sepolia")!);
  if (network.name === "mainnet" && !flag("allow-mainnet")) {
    throw new Error("Refusing to spend real funds. Pass --allow-mainnet to run on mainnet.");
  }
  if (!network.proverUrl || !network.discoveryUrl) {
    throw new Error(`Set PROVER_URL and DISCOVERY_URL for ${network.name}.`);
  }
  const payer = process.env.PAYER_ADDRESS;
  const privateKey = process.env.PAYER_PRIVATE_KEY;
  if (!payer || !privateKey) throw new Error("Set PAYER_ADDRESS and PAYER_PRIVATE_KEY.");

  const count = Number(arg("count", "50"));
  const amount = BigInt(arg("amount", "100000000000000")!);
  const token = tokenAddress(network, arg("token", "STRK")!);
  const recipients = (arg("recipients") ?? payer).split(",").map((r) => r.trim()).filter(Boolean);
  const runSingle = !flag("no-single");

  const provider = new RpcProvider({ nodeUrl: network.rpcUrl });
  const account = new Account({ provider, address: payer, signer: privateKey });
  const transfers = createPrivateTransfers({
    account,
    viewingKeyProvider: { getViewingKey: async () => loadViewingKey(network, payer) },
    provingProvider: new ProvingServiceProofProvider(network.proverUrl, network.chainId),
    discoveryProvider: new IndexerDiscoveryProvider(network.discoveryUrl, network.poolAddress),
    poolContractAddress: network.poolAddress,
  });

  const fee = await readPoolFee(provider, network.poolAddress);
  log(`Pool fee per apply_actions call: ${formatStrk(fee.feeFri)} (collector ${fee.feeCollector})`);

  // 1. Fund the shielded balance: one deposit covering the batch and the single transfer.
  const needed = amount * BigInt(count + (runSingle ? 1 : 0));
  const have = await shieldedBalance(transfers, token);
  log(`Shielded balance ${have}, needed ${needed}`);
  if (have < needed) {
    const deficit = needed - have;
    // The pool pulls the deposit (and, where charged, its STRK fee) with transferFrom.
    const poolTxs = 3n;
    const approvals = [{ token, amount: deficit + (token === network.strkAddress ? fee.feeFri * poolTxs : 0n) }];
    if (fee.feeFri > 0n && token !== network.strkAddress) approvals.push({ token: network.strkAddress, amount: fee.feeFri * poolTxs });
    const approve = await account.execute(
      approvals.map((a) => ({
        contractAddress: a.token,
        entrypoint: "approve",
        calldata: [network.poolAddress, cairo.uint256(a.amount)],
      })),
    );
    const approveReceipt = await provider.waitForTransaction(approve.transaction_hash);
    log(`Approved the pool (${approve.transaction_hash}); waiting 10 blocks`);
    await waitForDepth(provider, (approveReceipt as unknown as { block_number: number }).block_number);

    const provingBlockId = provingBlockBehindHead(await provider.getBlockNumber());
    const deposit = await transfers
      // autoSetup opens the payer's self-channel and token subchannel, which the
      // change note back to the payer needs (without it: SUBCHANNEL_NOT_FOUND).
      .build({
        autoRegister: true,
        autoSetup: true,
        autoDiscover: { notes: "refresh", channels: "refresh" },
        provingBlockId,
      })
      .with(token, (t) => {
        t.deposit({ amount: deficit });
      })
      .surplusTo(transfers.user)
      .execute();
    const depositHash = await submitProven(account, deposit);
    const depositReceipt = await provider.waitForTransaction(depositHash);
    log(`Deposited ${deficit} (${depositHash}); waiting 10 blocks`);
    await waitForDepth(provider, (depositReceipt as unknown as { block_number: number }).block_number);
  }

  // 2. The batch: `count` transfers, one proof, one transaction.
  const rows: PayoutRow[] = Array.from({ length: count }, (_, i) => ({
    recipient: recipients[i % recipients.length],
    token,
    amount,
    reference: `test-${i + 1}`,
  }));
  const plan = planBatch(rows, Math.max(count, 1));
  log(`Proving a batch of ${count} transfers`);
  let started = Date.now();
  const batch = await proveBatch(transfers, plan, { provingBlockId: provingBlockBehindHead(await provider.getBlockNumber()) });
  const batchProve = (Date.now() - started) / 1000;
  const batchHash = await submitProven(account, batch);
  const batchResult = await measure(provider, network, fee.feeCollector, batchHash, count, batchProve);
  log(`Batch ${batchHash}: ${batchResult.status}, ${batchResult.poolFeeTransfers} pool fee transfer(s)`);

  // 3. One transfer on its own, for comparison.
  let singleResult: TxMeasure | undefined;
  if (runSingle) {
    await waitForDepth(provider, batchResult.block);
    started = Date.now();
    const single = await proveBatch(transfers, planBatch([{ ...rows[0], reference: "single" }]), {
      provingBlockId: provingBlockBehindHead(await provider.getBlockNumber()),
    });
    const singleProve = (Date.now() - started) / 1000;
    const singleHash = await submitProven(account, single);
    singleResult = await measure(provider, network, fee.feeCollector, singleHash, 1, singleProve);
    log(`Single ${singleHash}: ${singleResult.status}`);
  }

  const report = {
    network: network.name,
    pool: network.poolAddress,
    token,
    ranAt: new Date().toISOString(),
    poolFeePerApplyActions: formatStrk(fee.feeFri),
    poolFeePerPayoutInBatch: formatStrk(feePerPayout(fee.feeFri, count)),
    recipientsMode: recipients.length === 1 && recipients[0] === payer ? "self" : `${recipients.length} recipients`,
    batch: batchResult,
    single: singleResult,
    explorer: `${network.explorerUrl}/tx/${batchHash}`,
  };
  mkdirSync(join(ROOT, "reports"), { recursive: true });
  const out = join(ROOT, "reports", `fee-test-${network.name}-${Date.now()}.json`);
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  log(`Report written to ${out}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
