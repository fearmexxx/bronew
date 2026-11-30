import type { WALLET_API } from "@starknet-io/types-js";
import { constants, hash, num, shortString } from "starknet";
import { withdrawAction } from "../strk20/actions";
import { PAYMENT_TOKENS, type PaymentTokenSymbol } from "./tokens";

// Must match CLAIM_TAG and REFUND_TAG in contracts/claim_escrow/src/claim_escrow.cairo.
export const CLAIM_TAG = shortString.encodeShortString("BROTHER_CLAIM:V2");
export const REFUND_TAG = shortString.encodeShortString("BROTHER_REFUND:V2");
// Links issued before v2 hash their secret with the v1 tag and live in the v1 escrow.
const CLAIM_TAG_V1 = shortString.encodeShortString("BROTHER_CLAIM:V1");

const ESCROW_DEPOSIT = "0x0";
const ESCROW_CLAIM = "0x1";
const ESCROW_REFUND = "0x2";

/** How long a new link stays claimable before the payer can take it back. */
export const LINK_TTL_SECONDS = 30 * 24 * 60 * 60;

export type ClaimLinkVersion = 1 | 2;

const env = (import.meta as any).env ?? {};

// contracts/claim_escrow deployed on Sepolia against the Sepolia STRK20 pool.
export const SEPOLIA_CLAIM_ESCROW = "0x06a8202a26fa93ee53c01c833f4cfe35b12058ba0810a5a0ba3d6b51dd45c222";
// v1 (no expiry): still serves links issued before v2.
export const SEPOLIA_CLAIM_ESCROW_V1 = "0x0645bdc0e3d6e4a8d4b74fbd6b66fc608b7d0c0c3fd71ab64ec530e82c3941e7";

/**
 * The claim escrow is only configured where it has been deployed. Mainnet stays
 * unset until the contract has had an external review.
 */
export const claimEscrowAddress = (chainId?: string, version: ClaimLinkVersion = 2): string | null => {
  const address = version === 1
    ? (chainId === constants.StarknetChainId.SN_SEPOLIA ? SEPOLIA_CLAIM_ESCROW_V1 : undefined)
    : chainId === constants.StarknetChainId.SN_MAIN
      ? env.VITE_CLAIM_ESCROW_V2_MAINNET
      : chainId === constants.StarknetChainId.SN_SEPOLIA
        ? env.VITE_CLAIM_ESCROW_V2_SEPOLIA || SEPOLIA_CLAIM_ESCROW
        : undefined;
  return address ? num.toHex(address) : null;
};

/** A random 248-bit secret, always below the field prime. */
export const newClaimSecret = (random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string => {
  const bytes = random(new Uint8Array(31));
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

export const claimCommitment = (secret: string, version: ClaimLinkVersion = 2): string =>
  hash.computePoseidonHashOnElements([version === 1 ? CLAIM_TAG_V1 : CLAIM_TAG, secret]);

export const refundHash = (refundSecret: string): string =>
  hash.computePoseidonHashOnElements([REFUND_TAG, refundSecret]);

export interface ClaimLinkEntry {
  secret: string;
  /** Kept only by the payer; takes the amount back after `expiresAt`. */
  refundSecret: string;
  amount: bigint;
  /** Unix seconds. */
  expiresAt: number;
}

/**
 * Actions that move `entries` out of the payer's private balance and park each
 * one in the escrow under its own secret, in the same transaction as any
 * direct transfers. The pool allows one external invoke per transaction, so
 * every link is parked by a single invoke.
 */
export const parkClaimLinksActions = (
  token: string,
  escrow: string,
  entries: ClaimLinkEntry[],
): WALLET_API.STRK20_ACTION[] => {
  if (entries.length === 0) return [];
  const total = entries.reduce((sum, entry) => sum + entry.amount, 0n);
  return [
    withdrawAction(token, total, escrow),
    {
      type: "invoke",
      contract: escrow,
      calldata: [
        ESCROW_DEPOSIT,
        token,
        num.toHex(entries.length),
        ...entries.flatMap((entry) => [
          claimCommitment(entry.secret),
          refundHash(entry.refundSecret),
          num.toHex(entry.amount),
          num.toHex(entry.expiresAt),
        ]),
        "0x0",
        "0x0",
      ],
    },
  ];
};

const settleActions = (operation: string, token: string, escrow: string, secret: string, owner: string): WALLET_API.STRK20_ACTION[] => [
  { type: "transfer", token, amount: "OPEN", recipient: owner },
  {
    type: "invoke",
    contract: escrow,
    calldata: [operation, "0x0", "0x0", secret, "${openNoteIds[0]}"],
  },
];

/** Actions that claim a link into a new open note owned by `claimer`. */
export const claimActions = (token: string, escrow: string, secret: string, claimer: string): WALLET_API.STRK20_ACTION[] =>
  settleActions(ESCROW_CLAIM, token, escrow, secret, claimer);

/** Actions that return an expired, unclaimed link to the payer's private balance. */
export const refundActions = (token: string, escrow: string, refundSecret: string, payer: string): WALLET_API.STRK20_ACTION[] =>
  settleActions(ESCROW_REFUND, token, escrow, refundSecret, payer);

export interface ClaimLinkDetails {
  secret: string;
  token: PaymentTokenSymbol;
  amount: string;
  network: "mainnet" | "sepolia";
  version: ClaimLinkVersion;
  /** Unix seconds; only v2 links expire. */
  expiresAt?: number;
}

/**
 * The secret travels in the URL fragment, which browsers never send to the
 * server, so it stays out of hosting logs and analytics.
 */
export const buildClaimLink = (base: string, details: ClaimLinkDetails): string => {
  const params = new URLSearchParams({ claim: details.secret, t: details.token, a: details.amount, n: details.network });
  if (details.version === 2) params.set("v", "2");
  if (details.expiresAt) params.set("x", String(details.expiresAt));
  return `${base}#${params.toString()}`;
};

export const parseClaimLink = (fragment: string): ClaimLinkDetails | null => {
  const params = new URLSearchParams(fragment.replace(/^#/, ""));
  const secret = params.get("claim");
  const token = params.get("t") as PaymentTokenSymbol | null;
  const network = params.get("n");
  if (!secret || !/^0x[0-9a-f]{1,62}$/i.test(secret)) return null;
  if (!token || !(token in PAYMENT_TOKENS)) return null;
  if (network !== "mainnet" && network !== "sepolia") return null;
  const version: ClaimLinkVersion = params.get("v") === "2" ? 2 : 1;
  const expiresAt = Number(params.get("x"));
  return {
    secret,
    token,
    amount: params.get("a") || "",
    network,
    version,
    ...(version === 2 && Number.isSafeInteger(expiresAt) && expiresAt > 0 ? { expiresAt } : {}),
  };
};
