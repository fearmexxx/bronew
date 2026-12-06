// Read-only: what the pool charges, and how many fee transfers recent pool
// transactions paid compared with how many notes they created.
//
//   npx tsx scripts/inspect-pool-fees.ts --network mainnet --blocks 2000 --txs 25
//
// No keys needed. Prints JSON.
import { RpcProvider, num } from "starknet";
import { resolveNetwork } from "../src/networks.js";
import { countFeeTransfers, countNotesCreated, ENC_NOTE_CREATED_SELECTOR, formatStrk, readPoolFee } from "../src/fees.js";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

async function main() {
  const network = resolveNetwork(arg("network", "mainnet"));
  const blocks = Number(arg("blocks", "2000"));
  const maxTxs = Number(arg("txs", "25"));
  const provider = new RpcProvider({ nodeUrl: network.rpcUrl });

  const fee = await readPoolFee(provider, network.poolAddress);
  const latest = await provider.getBlockNumber();

  // Pool transactions that created notes, newest first.
  const txs = new Map<string, number>();
  let continuation: string | undefined;
  do {
    const page = await provider.getEvents({
      address: network.poolAddress,
      from_block: { block_number: Math.max(0, latest - blocks) },
      to_block: { block_number: latest },
      keys: [[num.toHex(ENC_NOTE_CREATED_SELECTOR)]],
      chunk_size: 1000,
      continuation_token: continuation,
    });
    for (const event of page.events) txs.set(event.transaction_hash, event.block_number ?? 0);
    continuation = page.continuation_token;
  } while (continuation);

  const recent = [...txs.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxTxs);
  const rows = [];
  for (const [txHash, block] of recent) {
    const receipt = (await provider.getTransactionReceipt(txHash)) as unknown as {
      events: { from_address: string; keys: string[]; data: string[] }[];
      execution_status?: string;
    };
    const fees = countFeeTransfers(receipt.events, network.strkAddress, fee.feeCollector);
    rows.push({
      txHash,
      block,
      status: receipt.execution_status,
      notesCreated: countNotesCreated(receipt.events, network.poolAddress),
      feeTransfers: fees.count,
      feePaid: formatStrk(fees.totalFri),
    });
  }

  const multiNote = rows.filter((r) => r.notesCreated >= 3);
  console.log(
    JSON.stringify(
      {
        network: network.name,
        pool: network.poolAddress,
        feePerApplyActions: formatStrk(fee.feeFri),
        feeFri: fee.feeFri.toString(),
        feeCollector: fee.feeCollector,
        scannedBlocks: `${Math.max(0, latest - blocks)}..${latest}`,
        poolTxsFound: txs.size,
        sample: rows,
        summary: {
          txsWithThreeOrMoreNotes: multiNote.length,
          ofThoseChargedExactlyOneFee: multiNote.filter((r) => r.feeTransfers === 1).length,
        },
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
