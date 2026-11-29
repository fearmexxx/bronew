import { constants, shortString, validateAndParseAddress, type TypedData } from "starknet";

/**
 * BrotherPay handles: a free name such as @alice that points at a Starknet
 * address and says whether that address can receive privately. The record is
 * signed by the address's own wallet and stored by the BrotherPay API, so it
 * works on Mainnet without a naming contract. Readiness is the recipient's
 * own promise, like the .real text record: a payout still fails closed if
 * it's wrong.
 */

export type HandleNetwork = "mainnet" | "sepolia";

export interface HandleRecord {
  handle: string;
  address: string;
  ready: boolean;
  network: HandleNetwork;
  issuedAt: number;
}

export interface HandleClaim {
  handle: string;
  address: string;
  ready: boolean;
  network: HandleNetwork;
  issuedAt: number;
  signature: string[];
}

export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,18}[a-z0-9])$/;
// Signed claims older than this are refused, so an old signature can't be replayed later.
export const MAX_CLAIM_AGE_SECONDS = 600;

export const normalizeHandle = (input: string): string => input.trim().toLowerCase().replace(/^@/, "");

export const validateHandle = (input: string): string => {
  const handle = normalizeHandle(input);
  if (!HANDLE_PATTERN.test(handle)) {
    throw new Error("Handles are 3 to 20 letters, numbers or hyphens, and can't start or end with a hyphen.");
  }
  return handle;
};

export const networkForChain = (chainId?: string): HandleNetwork =>
  chainId === constants.StarknetChainId.SN_MAIN ? "mainnet" : "sepolia";

export const chainForNetwork = (network: HandleNetwork): string =>
  network === "mainnet" ? constants.StarknetChainId.SN_MAIN : constants.StarknetChainId.SN_SEPOLIA;

/** SNIP-12 message the recipient's wallet signs to claim or update a handle. */
export const handleTypedData = (claim: Omit<HandleClaim, "signature" | "address">): TypedData => ({
  types: {
    StarknetDomain: [
      { name: "name", type: "shortstring" },
      { name: "version", type: "shortstring" },
      { name: "chainId", type: "shortstring" },
      { name: "revision", type: "shortstring" },
    ],
    BrotherPayHandle: [
      { name: "handle", type: "shortstring" },
      { name: "ready", type: "bool" },
      { name: "issued_at", type: "u128" },
    ],
  },
  primaryType: "BrotherPayHandle",
  domain: {
    name: "BrotherPay",
    version: "1",
    chainId: shortString.decodeShortString(chainForNetwork(claim.network)),
    revision: "1",
  },
  message: {
    handle: validateHandle(claim.handle),
    ready: claim.ready,
    issued_at: claim.issuedAt,
  },
});

export const normalizeAddress = (address: string): string => validateAndParseAddress(address);
