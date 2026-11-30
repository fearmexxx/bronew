import {
  MAX_CLAIM_AGE_SECONDS,
  handleTypedData,
  normalizeAddress,
  normalizeHandle,
  validateHandle,
  type HandleClaim,
  type HandleNetwork,
  type HandleRecord,
} from "./handle.js";
import type { TypedData } from "starknet";

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  /** Writes only if the key is free; false when someone else got there first. */
  setIfAbsent(key: string, value: string): Promise<boolean>;
  del(key: string): Promise<void>;
}

export type SignatureVerifier = (
  typedData: TypedData,
  signature: string[],
  address: string,
  network: HandleNetwork,
) => Promise<boolean>;

export class HandleError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const handleKey = (network: HandleNetwork, handle: string) => `bp:handle:${network}:${handle}`;
const addressKey = (network: HandleNetwork, address: string) => `bp:address:${network}:${address}`;

const parseRecord = (raw: string | null): HandleRecord | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as HandleRecord;
  } catch {
    return null;
  }
};

export const isNetwork = (value: unknown): value is HandleNetwork => value === "mainnet" || value === "sepolia";

export const lookupHandle = async (store: KeyValueStore, network: HandleNetwork, handle: string) =>
  parseRecord(await store.get(handleKey(network, normalizeHandle(handle))));

export const lookupAddress = async (store: KeyValueStore, network: HandleNetwork, address: string) => {
  const normalized = normalizeAddress(address);
  const handle = await store.get(addressKey(network, normalized));
  const record = handle ? await lookupHandle(store, network, handle) : null;
  // A stale pointer (the handle moved to another address) must not vouch for this one.
  return record && record.address === normalized ? record : null;
};

/**
 * Claims a handle or updates its readiness. First come, first served: only
 * the address that holds a handle can change it. Each address has at most
 * one handle per network, so claiming a new one releases the old one.
 */
export const claimHandle = async (
  store: KeyValueStore,
  verify: SignatureVerifier,
  claim: HandleClaim,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<HandleRecord> => {
  if (!isNetwork(claim.network)) throw new HandleError("Unknown network.", 400);
  let handle: string;
  let address: string;
  try {
    handle = validateHandle(claim.handle);
    address = normalizeAddress(claim.address);
  } catch (error: any) {
    throw new HandleError(error?.message || "Invalid handle or address.", 400);
  }
  if (typeof claim.ready !== "boolean" || !Number.isInteger(claim.issuedAt)) throw new HandleError("Invalid claim.", 400);
  if (!Array.isArray(claim.signature) || claim.signature.length === 0) throw new HandleError("Missing signature.", 400);
  if (Math.abs(nowSeconds - claim.issuedAt) > MAX_CLAIM_AGE_SECONDS) {
    throw new HandleError("This signature has expired. Sign again.", 400);
  }

  const existing = await lookupHandle(store, claim.network, handle);
  if (existing && existing.address !== address) throw new HandleError(`@${handle} is already taken.`, 409);
  if (existing && claim.issuedAt <= existing.issuedAt) throw new HandleError("A newer update for this handle already exists.", 409);

  const typedData = handleTypedData({ handle, ready: claim.ready, network: claim.network, issuedAt: claim.issuedAt });
  let valid = false;
  try {
    valid = await verify(typedData, claim.signature, address, claim.network);
  } catch {
    valid = false;
  }
  if (!valid) throw new HandleError("The wallet signature doesn't match this address.", 401);

  const record: HandleRecord = { handle, address, ready: claim.ready, network: claim.network, issuedAt: claim.issuedAt };
  if (existing) {
    await store.set(handleKey(claim.network, handle), JSON.stringify(record));
  } else if (!(await store.setIfAbsent(handleKey(claim.network, handle), JSON.stringify(record)))) {
    throw new HandleError(`@${handle} is already taken.`, 409);
  }

  const previous = await store.get(addressKey(claim.network, address));
  if (previous && previous !== handle) {
    const old = await lookupHandle(store, claim.network, previous);
    if (old?.address === address) await store.del(handleKey(claim.network, previous));
  }
  await store.set(addressKey(claim.network, address), handle);
  return record;
};
