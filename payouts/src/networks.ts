import { constants } from "starknet";

// Addresses and service endpoints for the STRK20 privacy pool.
// Pool, token and Sepolia service URLs come from StarkWare's PriPay reference app
// (github.com/starkware-industries/pripay, Apache-2.0): network-config.ts and server.js.

export type NetworkName = "sepolia" | "mainnet";

export type NetworkConfig = {
  name: NetworkName;
  chainId: constants.StarknetChainId;
  rpcUrl: string;
  poolAddress: string;
  strkAddress: string;
  usdcAddress: string;
  explorerUrl: string;
  /** Proving service. Mainnet has no public default: set PROVER_URL. */
  proverUrl?: string;
  /** Note/channel discovery service. Mainnet has no public default: set DISCOVERY_URL. */
  discoveryUrl?: string;
};

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";

export const NETWORKS: Record<NetworkName, NetworkConfig> = {
  sepolia: {
    name: "sepolia",
    chainId: constants.StarknetChainId.SN_SEPOLIA,
    rpcUrl: "https://starknet-sepolia-rpc.publicnode.com",
    poolAddress: "0x254a6b2997ef52e9f830ce1f543f6b29768295e8d17e2267d672c552cfe0d91",
    strkAddress: STRK,
    usdcAddress: "0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343",
    explorerUrl: "https://sepolia.voyager.online",
    proverUrl: "https://transaction-prover.alpha-sepolia.sw-dev.io",
    discoveryUrl: "https://discovery-service.alpha-sepolia.sw-dev.io",
  },
  mainnet: {
    name: "mainnet",
    chainId: constants.StarknetChainId.SN_MAIN,
    rpcUrl: "https://starknet-rpc.publicnode.com",
    poolAddress: "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a",
    strkAddress: STRK,
    usdcAddress: "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb",
    explorerUrl: "https://voyager.online",
  },
};

/** Resolves a network, letting environment variables override each endpoint. */
export function resolveNetwork(name: string, env: NodeJS.ProcessEnv = process.env): NetworkConfig {
  if (name !== "sepolia" && name !== "mainnet") {
    throw new Error(`Unknown network "${name}". Use sepolia or mainnet.`);
  }
  const base = NETWORKS[name];
  return {
    ...base,
    rpcUrl: env.RPC_URL || base.rpcUrl,
    proverUrl: env.PROVER_URL || base.proverUrl,
    discoveryUrl: env.DISCOVERY_URL || base.discoveryUrl,
  };
}

/** Maps a token symbol or address to an address on the network. */
export function tokenAddress(network: NetworkConfig, token: string): string {
  const upper = token.toUpperCase();
  if (upper === "STRK") return network.strkAddress;
  if (upper === "USDC") return network.usdcAddress;
  if (/^0x[0-9a-fA-F]{1,64}$/.test(token)) return token;
  throw new Error(`Unknown token "${token}". Use STRK, USDC or a token address.`);
}
