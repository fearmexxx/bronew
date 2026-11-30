import { describe, expect, it } from "vitest";
import { STRK_TOKEN_ADDRESS } from "../constants";
import { checkVault, isStarknetAddress, kindFromPublicKey, strkTransferCall } from "./pqAccount";

const falconKey = ["0x1d", ...Array.from({ length: 29 }, (_, i) => `0x${(i + 1).toString(16)}`)];

const fakeProvider = (opts: { deployed?: boolean; publicKey?: string[] | Error; balance?: [string, string] }) => ({
  getClassHashAt: async () => {
    if (!opts.deployed) throw new Error("Contract not found");
    return "0xabc";
  },
  callContract: async (call: { contractAddress: string; entrypoint: string }) => {
    if (call.entrypoint === "balance_of") {
      expect(call.contractAddress).toBe(STRK_TOKEN_ADDRESS);
      return opts.balance ?? ["0x0", "0x0"];
    }
    if (opts.publicKey instanceof Error) throw opts.publicKey;
    return opts.publicKey ?? [];
  },
});

describe("quantum-safe vault check", () => {
  it("reads a 29-felt public key as Falcon-512 and a single felt as classical", () => {
    expect(kindFromPublicKey(falconKey)).toBe("falcon-512");
    expect(kindFromPublicKey(["0x1234"])).toBe("classical");
    expect(kindFromPublicKey(["0x2", "0x1", "0x2"])).toBe("unknown");
  });

  it("reports a deployed Falcon account with its STRK balance", async () => {
    const status = await checkVault(fakeProvider({ deployed: true, publicKey: falconKey, balance: ["0x2", "0x0"] }) as any, "0x1");
    expect(status).toMatchObject({ kind: "falcon-512", classHash: "0xabc", strkBalance: 2n });
    expect(status.address).toHaveLength(66);
  });

  it("is not-deployed for a counterfactual address and unknown without a key getter", async () => {
    expect((await checkVault(fakeProvider({ deployed: false, balance: ["0x5", "0x0"] }) as any, "0x1")).kind).toBe("not-deployed");
    expect((await checkVault(fakeProvider({ deployed: true, publicKey: new Error("ENTRYPOINT_NOT_FOUND") }) as any, "0x1")).kind).toBe("unknown");
  });

  it("validates addresses and builds a STRK transfer", () => {
    expect(isStarknetAddress(" 0x04718f ")).toBe(true);
    expect(isStarknetAddress("alice.stark")).toBe(false);
    const call = strkTransferCall("0x1", 10n ** 18n);
    expect(call).toMatchObject({ contractAddress: STRK_TOKEN_ADDRESS, entrypoint: "transfer" });
    expect(call.calldata).toEqual(["1", "1000000000000000000", "0"]);
  });
});
