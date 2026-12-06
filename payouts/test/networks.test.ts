import { describe, expect, it } from "vitest";
import { NETWORKS, resolveNetwork, tokenAddress } from "../src/networks.js";

describe("networks", () => {
  it("lets the environment override endpoints", () => {
    const net = resolveNetwork("mainnet", { PROVER_URL: "https://prover.example", DISCOVERY_URL: "https://disc.example" });
    expect(net.proverUrl).toBe("https://prover.example");
    expect(net.discoveryUrl).toBe("https://disc.example");
    expect(net.poolAddress).toBe(NETWORKS.mainnet.poolAddress);
  });

  it("has public Sepolia services and none for mainnet", () => {
    expect(resolveNetwork("sepolia", {}).proverUrl).toMatch(/^https:/);
    expect(resolveNetwork("mainnet", {}).proverUrl).toBeUndefined();
    expect(() => resolveNetwork("goerli", {})).toThrow(/Unknown network/);
  });

  it("maps symbols to addresses", () => {
    expect(tokenAddress(NETWORKS.sepolia, "usdc")).toBe(NETWORKS.sepolia.usdcAddress);
    expect(tokenAddress(NETWORKS.sepolia, "0xabc")).toBe("0xabc");
    expect(() => tokenAddress(NETWORKS.sepolia, "DOGE")).toThrow(/Unknown token/);
  });
});
