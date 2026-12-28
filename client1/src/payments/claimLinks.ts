import type { WALLET_API } from "@starknet-io/types-js";
import { constants, ec, hash, num, shortString, type RpcProvider } from "starknet";
import { withdrawAction } from "../strk20/actions";
import { PAYMENT_TOKENS, type PaymentTokenSymbol } from "./tokens";

// Must match the tags in contracts/claim_escrow/src/claim_escrow.cairo (v3).
export const CLAIM_TAG = shortString.encodeShortString("BROTHER_CLAIM:V3");
export const REFUND_TAG = shortString.encodeShortString("BROTHER_REFUND:V3");
const CLAIM_MESSAGE_TAG = shortString.encodeShortString("BROTHER_CLAIM_TO:V3");
const REFUND_MESSAGE_TAG = shortString.encodeShortString("BROTHER_REFUND_TO:V3");
// Older links hash their secret with these tags and live in the v1 and v2 escrows.
const CLAIM_TAG_V2 = shortString.encodeShortString("BROTHER_CLAIM:V2");
const REFUND_TAG_V2 = shortString.encodeShortString("BROTHER_REFUND:V2");
const CLAIM_TAG_V1 = shortString.encodeShortString("BROTHER_CLAIM:V1");

const ESCROW_DEPOSIT = "0x0";
const ESCROW_CLAIM = "0x1";
const ESCROW_REFUND = "0x2";

/** How long a new link stays claimable before the payer can take it back. */
export const LINK_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * 1 and 2 put the claim secret in public calldata, so a pending claim can be
 * front-run; they stay readable for links already issued on Sepolia. 3 binds
 * every claim and refund to the account that receives it.
 */
export type ClaimLinkVersion = 1 | 2 | 3;

const env = (import.meta as any).env ?? {};

// contracts/claim_escrow v2, deployed on Sepolia against the Sepolia STRK20 pool.
export const SEPOLIA_CLAIM_ESCROW_V2 = "0x06a8202a26fa93ee53c01c833f4cfe35b12058ba0810a5a0ba3d6b51dd45c222";
// v3 (signed claims, no front-running), deployed on Sepolia 2026-12-28 against the same pool.
export const SEPOLIA_CLAIM_ESCROW_V3 = "0x005238fba4ac73dccbfd070ec2ea72dfb95e858b20f534a490495e3db7119a25";
// v1 (no expiry): still serves links issued before v2.
export const SEPOLIA_CLAIM_ESCROW_V1 = "0x0645bdc0e3d6e4a8d4b74fbd6b66fc608b7d0c0c3fd71ab64ec530e82c3941e7";

/**
 * The claim escrow is only configured where it has been deployed. v3 has a
 * Sepolia default; Mainnet stays unset until the contract has had an external
 * review. v1 and v2 are Sepolia only.
 */
export const claimEscrowAddress = (chainId?: string, version: ClaimLinkVersion = 3): string | null => {
  const sepolia = chainId === constants.StarknetChainId.SN_SEPOLIA;
  const mainnet = chainId === constants.StarknetChainId.SN_MAIN;
  const address = version === 1
    ? (sepolia ? SEPOLIA_CLAIM_ESCROW_V1 : undefined)
    : version === 2
      ? (sepolia ? env.VITE_CLAIM_ESCROW_V2_SEPOLIA || SEPOLIA_CLAIM_ESCROW_V2 : undefined)
      : mainnet
        ? env.VITE_CLAIM_ESCROW_V3_MAINNET
        : sepolia
          ? env.VITE_CLAIM_ESCROW_V3_SEPOLIA || SEPOLIA_CLAIM_ESCROW_V3
          : undefined;
  return address ? num.toHex(address) : null;
};

/**
 * Which escrow new links go to: v3 wherever it is configured (Sepolia by
 * default). v2 stays as the Sepolia fallback only if v3 is unset;
 * Mainnet never issues anything but v3.
 */
export const newLinkVersion = (chainId?: string): ClaimLinkVersion | null => {
  if (claimEscrowAddress(chainId, 3)) return 3;
  if (chainId === constants.StarknetChainId.SN_SEPOLIA && claimEscrowAddress(chainId, 2)) return 2;
  return null;
};

/**
 * A random 248-bit secret. Below the field prime and the Stark curve order, so
 * v3 uses it directly as the link's private key (zero aside, which the
 * curve rejects and 2^-248 odds never produce).
 */
export const newClaimSecret = (random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string => {
  const bytes = random(new Uint8Array(31));
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

/** The public key (x-coordinate) of a v3 link or refund secret. */
export const linkPublicKey = (secret: string): string => ec.starkCurve.getStarkKey(secret);

export const claimCommitment = (secret: string, version: ClaimLinkVersion = 3): string =>
  version === 3
    ? hash.computePoseidonHashOnElements([CLAIM_TAG, linkPublicKey(secret)])
    : hash.computePoseidonHashOnElements([version === 1 ? CLAIM_TAG_V1 : CLAIM_TAG_V2, secret]);

export const refundHash = (refundSecret: string, version: ClaimLinkVersion = 3): string =>
  version === 3
    ? hash.computePoseidonHashOnElements([REFUND_TAG, linkPublicKey(refundSecret)])
    : hash.computePoseidonHashOnElements([REFUND_TAG_V2, refundSecret]);

/** The message a v3 claim key signs: pay this link to `recipient`, on this chain and escrow. */
export const claimMessage = (chainId: string, escrow: string, commitment: string, recipient: string): string =>
  hash.computePoseidonHashOnElements([CLAIM_MESSAGE_TAG, chainId, escrow, commitment, recipient]);

/** The message a v3 refund key signs: return this expired link to `recipient`. */
export const refundMessage = (chainId: string, escrow: string, commitment: string, recipient: string): string =>
  hash.computePoseidonHashOnElements([REFUND_MESSAGE_TAG, chainId, escrow, commitment, recipient]);

/** `[public_key, r, s]`: calldata for the escrow's `claim` and `refund`. */
const signedKeyCalldata = (secret: string, message: string): string[] => {
  const signature = ec.starkCurve.sign(message, secret);
  return [linkPublicKey(secret), num.toHex(signature.r), num.toHex(signature.s)];
};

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
 * one in the escrow under its own key, in the same transaction as any
 * direct transfers. The pool allows one external invoke per transaction, so
 * every link is parked by a single invoke.
 */
export const parkClaimLinksActions = (
  token: string,
  escrow: string,
  entries: ClaimLinkEntry[],
  version: 2 | 3 = 3,
): WALLET_API.STRK20_ACTION[] => {
  if (entries.length === 0) return [];
  const total = entries.reduce((sum, entry) => sum + entry.amount, 0n);
  const parked = entries.flatMap((entry) => [
    claimCommitment(entry.secret, version),
    refundHash(entry.refundSecret, version),
    num.toHex(entry.amount),
    num.toHex(entry.expiresAt),
  ]);
  return [
    withdrawAction(token, total, escrow),
    {
      type: "invoke",
      contract: escrow,
      // v3: privacy_invoke(token, entries). v2 also took an operation and two unused felts.
      calldata: version === 3
        ? [token, num.toHex(entries.length), ...parked]
        : [ESCROW_DEPOSIT, token, num.toHex(entries.length), ...parked, "0x0", "0x0"],
    },
  ];
};

// ---------------------------------------------------------------------------
// v3 claims and refunds go through the claimer's STRK20 shadow account.
//
// The escrow only pays its caller, and only if the link key signed that
// caller's address. Calling through a shadow account keeps the claimer
// private: the shadow account is not linked on-chain to their own account,
// and the pool's shadow account anonymizer settles what it receives into the
// claimer's open note in the same transaction. Because shadow accounts sit at
// deterministic addresses, the app can sign over the address before the
// transaction exists. Anyone copying the call from a pending transaction runs
// it from a different caller, and the signature no longer verifies.

/** Scopes this app's shadow accounts in the wallet. */
export const SHADOW_DAPP_NAME = "brotherpay-claims";

// ShadowAccountAnonymizer, from https://strk20.starknet.io/docs/contract-addresses
export const SHADOW_ANONYMIZER: Record<string, string> = {
  [constants.StarknetChainId.SN_MAIN]: "0x04f33230dc57855c6e7eabe66dfa0fde82c5458fd0e54827cdb7cb4c474888a7",
  [constants.StarknetChainId.SN_SEPOLIA]: "0x010a2285310c107c731d997afc147afb7495daff6397c2d242133d9fe8d9b147",
};

/** Wallet API version that added shadow accounts. */
export const SHADOW_ACCOUNT_SPEC = "0.10.4";

export const supportsShadowAccounts = (specs: string[]): boolean =>
  specs.some((spec) => {
    const match = spec.match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!match) return false;
    const [major, minor, patch] = match.slice(1).map(Number);
    return major > 0 || minor > 10 || (minor === 10 && patch >= 4);
  });

/**
 * A fresh shadow account per claim, so two claims by the same person don't
 * share an address. Below 2^63 because the anonymizer's views take u64 nonces.
 */
export const newShadowNonce = (random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string => {
  const bytes = random(new Uint8Array(8));
  bytes[0] &= 0x7f;
  return num.toHex(BigInt(`0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`));
};

export interface ShadowAccount {
  nonce: string;
  address: string;
}

type WalletApiRequest = (call: { type: string; params?: unknown }) => Promise<unknown>;

/**
 * Finds the address of the user's shadow account for `nonce`. The wallet
 * derives the partial commitment from the user's private keys (no
 * transaction); the anonymizer turns it into the account's deterministic
 * address, deployed or not.
 */
export const resolveShadowAccount = async (
  walletRequest: WalletApiRequest,
  provider: Pick<RpcProvider, "callContract">,
  chainId: string | undefined,
  nonce: string,
): Promise<ShadowAccount> => {
  const anonymizer = chainId ? SHADOW_ANONYMIZER[chainId] : undefined;
  if (!anonymizer) throw new Error("Private claims are not available on this network.");
  const partial = await walletRequest({
    type: "wallet_strk20ShadowAccountCommitment",
    params: { dapp_name: SHADOW_DAPP_NAME },
  });
  const nonceValue = BigInt(nonce);
  // get_shadow_accounts(partial, start, end, until_undeployed) -> Span<(nonce, address, is_deployed)>
  const result = await provider.callContract({
    contractAddress: anonymizer,
    entrypoint: "get_shadow_accounts",
    calldata: [num.toHex(partial as string), num.toHex(nonceValue), num.toHex(nonceValue + 1n), "0x0"],
  });
  if (result.length < 4 || BigInt(result[0]) !== 1n || BigInt(result[1]) !== nonceValue || BigInt(result[2]) === 0n) {
    throw new Error("Could not find your private claim account. Try again.");
  }
  return { nonce: num.toHex(nonceValue), address: num.toHex(result[2]) };
};

const shadowSettleActions = (
  entrypoint: "claim" | "refund",
  token: string,
  escrow: string,
  keyCalldata: string[],
  owner: string,
  shadow: ShadowAccount,
): WALLET_API.STRK20_ACTION[] => [
  { type: "transfer", token, amount: "OPEN", recipient: owner },
  // shadow_account_invoke is in Wallet API 0.10.4; the installed types stop at 0.10.3.
  {
    type: "shadow_account_invoke",
    dapp_name: SHADOW_DAPP_NAME,
    nonce: shadow.nonce,
    calls: [{ contractAddress: escrow, entrypoint, calldata: keyCalldata }],
    // Only what this claim brought in, whatever else the account holds.
    collect_policy: { type: "diff" },
  } as unknown as WALLET_API.STRK20_ACTION,
];

/**
 * Actions that claim a v3 link into a new open note owned by `claimer`,
 * through their shadow account `shadow`.
 */
export const claimActions = (
  token: string,
  escrow: string,
  secret: string,
  claimer: string,
  shadow: ShadowAccount,
  chainId: string,
): WALLET_API.STRK20_ACTION[] => {
  const message = claimMessage(chainId, escrow, claimCommitment(secret, 3), shadow.address);
  return shadowSettleActions("claim", token, escrow, signedKeyCalldata(secret, message), claimer, shadow);
};

/**
 * Actions that return an expired, unclaimed v3 link to the payer's private
 * balance. `linkSecret` identifies the link; the refund key signs.
 */
export const refundActions = (
  token: string,
  escrow: string,
  linkSecret: string,
  refundSecret: string,
  payer: string,
  shadow: ShadowAccount,
  chainId: string,
): WALLET_API.STRK20_ACTION[] => {
  const message = refundMessage(chainId, escrow, claimCommitment(linkSecret, 3), shadow.address);
  return shadowSettleActions("refund", token, escrow, signedKeyCalldata(refundSecret, message), payer, shadow);
};

// v1 and v2 (Sepolia only): the secret travels in calldata. Kept so links
// already issued can still be claimed or taken back.
const legacySettleActions = (operation: string, token: string, escrow: string, secret: string, owner: string): WALLET_API.STRK20_ACTION[] => [
  { type: "transfer", token, amount: "OPEN", recipient: owner },
  {
    type: "invoke",
    contract: escrow,
    calldata: [operation, "0x0", "0x0", secret, "${openNoteIds[0]}"],
  },
];

export const legacyClaimActions = (token: string, escrow: string, secret: string, claimer: string): WALLET_API.STRK20_ACTION[] =>
  legacySettleActions(ESCROW_CLAIM, token, escrow, secret, claimer);

export const legacyRefundActions = (token: string, escrow: string, refundSecret: string, payer: string): WALLET_API.STRK20_ACTION[] =>
  legacySettleActions(ESCROW_REFUND, token, escrow, refundSecret, payer);

export interface ClaimLinkDetails {
  secret: string;
  token: PaymentTokenSymbol;
  amount: string;
  network: "mainnet" | "sepolia";
  version: ClaimLinkVersion;
  /** Unix seconds; v1 links never expire. */
  expiresAt?: number;
}

/**
 * The secret travels in the URL fragment, which browsers never send to the
 * server, so it stays out of hosting logs and analytics.
 */
export const buildClaimLink = (base: string, details: ClaimLinkDetails): string => {
  const params = new URLSearchParams({ claim: details.secret, t: details.token, a: details.amount, n: details.network });
  if (details.version > 1) params.set("v", String(details.version));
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
  const v = params.get("v");
  const version: ClaimLinkVersion = v === "3" ? 3 : v === "2" ? 2 : 1;
  if (version === 3 && BigInt(secret) === 0n) return null;
  const expiresAt = Number(params.get("x"));
  return {
    secret,
    token,
    amount: params.get("a") || "",
    network,
    version,
    ...(version > 1 && Number.isSafeInteger(expiresAt) && expiresAt > 0 ? { expiresAt } : {}),
  };
};
