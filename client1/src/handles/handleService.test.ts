import { normalizeAddress } from "./handle";
import { describe, expect, it } from "vitest";
import { ec, typedData as snip12, type TypedData } from "starknet";
import { claimHandle, lookupAddress, lookupHandle, type KeyValueStore, type SignatureVerifier } from "./handleService";
import { handleTypedData, validateHandle, type HandleClaim } from "./handle";

const memoryStore = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
    setIfAbsent: async (key, value) => {
      if (data.has(key)) return false;
      data.set(key, value);
      return true;
    },
    del: async (key) => void data.delete(key),
  };
};

const ALICE = "0x0000000000000000000000000000000000000000000000000000000000000a11";
const BOB = "0x0000000000000000000000000000000000000000000000000000000000000b0b";
const keys: Record<string, string> = { [ALICE]: "0x1234567", [BOB]: "0x7654321" };

// Stands in for the account contract's is_valid_signature with plain Stark keys.
const verify: SignatureVerifier = async (data: TypedData, signature, address) => {
  const privateKey = keys[address];
  if (!privateKey) return false;
  const hash = snip12.getMessageHash(data, address);
  return ec.starkCurve.verify(new ec.starkCurve.Signature(BigInt(signature[0]), BigInt(signature[1])), hash, ec.starkCurve.getPublicKey(privateKey));
};

const NOW = 1_800_000_000;

const sign = (address: string, claim: Omit<HandleClaim, "signature" | "address">): HandleClaim => {
  const hash = snip12.getMessageHash(handleTypedData(claim), address);
  const { r, s } = ec.starkCurve.sign(hash, keys[address]);
  return { ...claim, address, signature: [`0x${r.toString(16)}`, `0x${s.toString(16)}`] };
};

describe("handles", () => {
  it("validates handle names", () => {
    expect(validateHandle("@Alice-1")).toBe("alice-1");
    for (const bad of ["ab", "-alice", "alice-", "al ice", "a".repeat(21), "alice.real"]) {
      expect(() => validateHandle(bad)).toThrow();
    }
  });

  it("claims a handle with a wallet signature and looks it up both ways", async () => {
    const store = memoryStore();
    const record = await claimHandle(store, verify, sign(ALICE, { handle: "alice", ready: true, network: "mainnet", issuedAt: NOW }), NOW);
    expect(record).toEqual({ handle: "alice", address: ALICE, ready: true, network: "mainnet", issuedAt: NOW });
    expect(await lookupHandle(store, "mainnet", "@Alice")).toEqual(record);
    expect(await lookupAddress(store, "mainnet", "0xa11")).toEqual(record);
    expect(await lookupHandle(store, "sepolia", "alice")).toBeNull();
  });

  it("refuses a signature from a different address", async () => {
    const forged = { ...sign(BOB, { handle: "alice", ready: true, network: "mainnet", issuedAt: NOW }), address: ALICE };
    await expect(claimHandle(memoryStore(), verify, forged, NOW)).rejects.toMatchObject({ status: 401 });
  });

  it("refuses a signature for different contents", async () => {
    const signed = sign(ALICE, { handle: "alice", ready: false, network: "mainnet", issuedAt: NOW });
    await expect(claimHandle(memoryStore(), verify, { ...signed, ready: true }, NOW)).rejects.toMatchObject({ status: 401 });
    await expect(claimHandle(memoryStore(), verify, { ...signed, network: "sepolia" }, NOW)).rejects.toMatchObject({ status: 401 });
  });

  it("keeps a handle with its first owner", async () => {
    const store = memoryStore();
    await claimHandle(store, verify, sign(ALICE, { handle: "alice", ready: false, network: "mainnet", issuedAt: NOW }), NOW);
    await expect(
      claimHandle(store, verify, sign(BOB, { handle: "alice", ready: true, network: "mainnet", issuedAt: NOW + 1 }), NOW + 1),
    ).rejects.toMatchObject({ status: 409, message: "@alice is already taken." });
  });

  it("lets the owner update readiness, but not with an older or expired signature", async () => {
    const store = memoryStore();
    const first = sign(ALICE, { handle: "alice", ready: false, network: "mainnet", issuedAt: NOW });
    await claimHandle(store, verify, first, NOW);
    expect((await claimHandle(store, verify, sign(ALICE, { handle: "alice", ready: true, network: "mainnet", issuedAt: NOW + 5 }), NOW + 5)).ready).toBe(true);
    await expect(claimHandle(store, verify, first, NOW + 6)).rejects.toMatchObject({ status: 409 });
    await expect(
      claimHandle(store, verify, sign(ALICE, { handle: "alice", ready: false, network: "mainnet", issuedAt: NOW }), NOW + 3600),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("gives a handle to only one of two simultaneous claims", async () => {
    const store = memoryStore();
    const results = await Promise.allSettled([
      claimHandle(store, verify, sign(ALICE, { handle: "alice", ready: false, network: "mainnet", issuedAt: NOW }), NOW),
      claimHandle(store, verify, sign(BOB, { handle: "alice", ready: true, network: "mainnet", issuedAt: NOW }), NOW),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const owner = (await lookupHandle(store, "mainnet", "alice"))!.address;
    const loser = owner === (await lookupAddress(store, "mainnet", ALICE))?.address ? BOB : ALICE;
    expect(await lookupAddress(store, "mainnet", loser)).toBeNull();
  });

  it("ignores an address pointer whose handle now belongs to someone else", async () => {
    const store = memoryStore();
    await claimHandle(store, verify, sign(BOB, { handle: "alice", ready: true, network: "mainnet", issuedAt: NOW }), NOW);
    store.data.set(`bp:address:mainnet:${normalizeAddress(ALICE)}`, "alice");
    expect(await lookupAddress(store, "mainnet", ALICE)).toBeNull();
    expect((await lookupAddress(store, "mainnet", BOB))?.handle).toBe("alice");
  });

  it("releases the old handle when an address claims a new one", async () => {
    const store = memoryStore();
    await claimHandle(store, verify, sign(ALICE, { handle: "alice", ready: true, network: "mainnet", issuedAt: NOW }), NOW);
    await claimHandle(store, verify, sign(ALICE, { handle: "alice-kol", ready: true, network: "mainnet", issuedAt: NOW + 1 }), NOW + 1);
    expect(await lookupHandle(store, "mainnet", "alice")).toBeNull();
    expect((await lookupAddress(store, "mainnet", ALICE))?.handle).toBe("alice-kol");
  });

  it("rejects malformed claims before checking signatures", async () => {
    const store = memoryStore();
    const good = sign(ALICE, { handle: "alice", ready: true, network: "mainnet", issuedAt: NOW });
    for (const bad of [{ ...good, handle: "a" }, { ...good, address: "nope" }, { ...good, signature: [] }, { ...good, network: "goerli" }]) {
      await expect(claimHandle(store, verify, bad as HandleClaim, NOW)).rejects.toMatchObject({ status: 400 });
    }
    expect(store.data.size).toBe(0);
  });
});
