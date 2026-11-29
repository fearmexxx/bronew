import { RpcProvider } from "starknet";
import { HandleError, claimHandle, isNetwork, lookupAddress, lookupHandle, type SignatureVerifier } from "../src/handles/handleService.js";
import { redisStoreFromEnv } from "../src/handles/redisStore.js";
import type { HandleNetwork } from "../src/handles/handle.js";

// GET  /api/handles?network=mainnet&handle=alice    -> handle record
// GET  /api/handles?network=mainnet&address=0x...   -> handle record for an address
// POST /api/handles  { handle, address, ready, network, issuedAt, signature }

const RPC_URLS: Record<HandleNetwork, string> = {
  mainnet: process.env.STARKNET_MAINNET_RPC || "https://api.cartridge.gg/x/starknet/mainnet",
  sepolia: process.env.STARKNET_SEPOLIA_RPC || "https://api.cartridge.gg/x/starknet/sepolia",
};

// Calls the account contract's own is_valid_signature, so any wallet type works.
const verifyWithAccount: SignatureVerifier = (typedData, signature, address, network) =>
  new RpcProvider({ nodeUrl: RPC_URLS[network] }).verifyMessageInStarknet(typedData, signature, address);

type Request = { method?: string; query: Record<string, string | string[] | undefined>; body?: unknown };
type Response = {
  status(code: number): Response;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
  end(): void;
};

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function handler(req: Request, res: Response) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();

  const store = redisStoreFromEnv();
  if (!store) return res.status(503).json({ error: "Handles aren't set up on this deployment yet." });

  try {
    if (req.method === "GET") {
      const network = first(req.query.network);
      if (!isNetwork(network)) return res.status(400).json({ error: "Pass network=mainnet or network=sepolia." });
      const handle = first(req.query.handle);
      const address = first(req.query.address);
      const record = handle
        ? await lookupHandle(store, network, handle)
        : address
          ? await lookupAddress(store, network, address)
          : undefined;
      if (record === undefined) return res.status(400).json({ error: "Pass handle or address." });
      res.setHeader("Cache-Control", "public, max-age=30");
      return record ? res.status(200).json(record) : res.status(404).json({ error: "Not found." });
    }
    if (req.method === "POST") {
      const body = (typeof req.body === "string" ? JSON.parse(req.body) : req.body) as any;
      const record = await claimHandle(store, verifyWithAccount, body);
      return res.status(200).json(record);
    }
    return res.status(405).json({ error: "Use GET or POST." });
  } catch (error: any) {
    if (error instanceof HandleError) return res.status(error.status).json({ error: error.message });
    if (error instanceof SyntaxError) return res.status(400).json({ error: "Invalid JSON." });
    return res.status(500).json({ error: "Something went wrong. Try again." });
  }
}
