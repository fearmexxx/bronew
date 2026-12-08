import { CallData, cairo, num, type Call, type RpcProvider } from "starknet";
import { STRK_TOKEN_ADDRESS } from "../constants";

/**
 * Quantum-safe vault checks. A vault is a Starknet account whose transactions
 * are authorized by a Falcon-512 signature instead of ECDSA. We recognise the
 * OpenZeppelin pq-accounts layout (github.com/OpenZeppelin/cairo-pq-verifiers):
 * `get_public_key` returns the 29-felt packed Falcon-512 key, while classical
 * accounts return a single felt. Other PQ account layouts read as "unknown".
 */
export const FALCON_512_KEY_FELTS = 29;

export type AccountKind = "falcon-512" | "classical" | "unknown" | "not-deployed";

export interface VaultStatus {
  address: string;
  kind: AccountKind;
  classHash?: string;
  strkBalance?: bigint;
}

type VaultProvider = Pick<RpcProvider, "getClassHashAt" | "callContract">;

export const isStarknetAddress = (value: string): boolean => /^0x[0-9a-fA-F]{1,64}$/.test(value.trim());

export const normalizeAddress = (value: string): string => num.toHex64(value.trim());

/** Reads the result of `get_public_key`: a Span/Array comes back length-prefixed. */
export const kindFromPublicKey = (result: string[]): AccountKind => {
  if (result.length === 1) return "classical";
  const length = Number(BigInt(result[0] ?? "0x0"));
  if (length === FALCON_512_KEY_FELTS && result.length === FALCON_512_KEY_FELTS + 1) return "falcon-512";
  return "unknown";
};

const readStrkBalance = async (provider: VaultProvider, address: string): Promise<bigint | undefined> => {
  try {
    const [low, high] = await provider.callContract(
      { contractAddress: STRK_TOKEN_ADDRESS, entrypoint: "balance_of", calldata: [address] },
      "latest",
    );
    return BigInt(low) + (BigInt(high ?? "0x0") << 128n);
  } catch {
    return undefined;
  }
};

export const checkVault = async (provider: VaultProvider, rawAddress: string): Promise<VaultStatus> => {
  const address = normalizeAddress(rawAddress);
  const strkBalance = await readStrkBalance(provider, address);

  let classHash: string;
  try {
    classHash = num.toHex(await provider.getClassHashAt(address, "latest"));
  } catch {
    // Counterfactual: funds can arrive before the account is deployed.
    return { address, kind: "not-deployed", strkBalance };
  }

  let kind: AccountKind = "unknown";
  try {
    kind = kindFromPublicKey(
      await provider.callContract({ contractAddress: address, entrypoint: "get_public_key", calldata: [] }, "latest"),
    );
  } catch {
    // Accounts without a public-key getter stay "unknown".
  }
  return { address, kind, classHash, strkBalance };
};

/** A plain (public) STRK transfer into the vault, sent from the connected wallet. */
export const strkTransferCall = (to: string, amount: bigint): Call => ({
  contractAddress: STRK_TOKEN_ADDRESS,
  entrypoint: "transfer",
  calldata: CallData.compile({ recipient: to, amount: cairo.uint256(amount) }),
});
