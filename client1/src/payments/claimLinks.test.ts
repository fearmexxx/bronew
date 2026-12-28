import { describe, expect, it, vi } from "vitest";
import { constants, ec, num } from "starknet";
import {
  SEPOLIA_CLAIM_ESCROW_V1,
  SEPOLIA_CLAIM_ESCROW_V2,
  SEPOLIA_CLAIM_ESCROW_V3,
  SHADOW_ANONYMIZER,
  SHADOW_DAPP_NAME,
  buildClaimLink,
  claimActions,
  claimCommitment,
  claimEscrowAddress,
  claimMessage,
  legacyClaimActions,
  legacyRefundActions,
  linkPublicKey,
  newClaimSecret,
  newLinkVersion,
  newShadowNonce,
  parkClaimLinksActions,
  parseClaimLink,
  refundActions,
  refundHash,
  refundMessage,
  resolveShadowAccount,
  supportsShadowAccounts,
} from "./claimLinks";

const TOKEN = "0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343";
const ESCROW = "0xe5c";
const SEPOLIA = constants.StarknetChainId.SN_SEPOLIA;
const SHADOW = { nonce: "0x5", address: "0xabc" };

describe("claim links", () => {
  it("issues v3 where it is deployed: Sepolia now, Mainnet not yet", () => {
    expect(claimEscrowAddress(SEPOLIA, 1)).toBe(num.toHex(SEPOLIA_CLAIM_ESCROW_V1));
    expect(claimEscrowAddress(SEPOLIA, 2)).toBe(num.toHex(SEPOLIA_CLAIM_ESCROW_V2));
    expect(claimEscrowAddress(SEPOLIA, 3)).toBe(num.toHex(SEPOLIA_CLAIM_ESCROW_V3));
    expect(claimEscrowAddress(constants.StarknetChainId.SN_MAIN, 1)).toBeNull();
    expect(claimEscrowAddress(constants.StarknetChainId.SN_MAIN, 2)).toBeNull();
    expect(claimEscrowAddress(constants.StarknetChainId.SN_MAIN, 3)).toBeNull();
    expect(newLinkVersion(SEPOLIA)).toBe(3);
    expect(newLinkVersion(constants.StarknetChainId.SN_MAIN)).toBeNull();
  });

  it("hashes keys and signs messages exactly like the Cairo escrow", () => {
    // Same vectors as contracts/claim_escrow/src/tests.cairo (v3).
    expect(linkPublicKey("0x1234")).toBe("0x26da8d11938b76025862be14fdb8b28438827f73e75e86f7bfa38b196951fa7");
    const commitment = claimCommitment("0x1234");
    expect(commitment).toBe("0x4f50c4bffc029c9894ae85eab845aa204009eb7ccbd6760de20aa2f81f9f5c1");
    expect(refundHash("0x5678")).toBe("0x13cf62ac1e58a8b747f6d86215e2c01859e7b66222c3d128d39d5b626edd698");
    expect(claimMessage(SEPOLIA, ESCROW, commitment, "0xabc")).toBe("0x17bd6bb0cd83bc4a6c4efc707b3142d089b22daa438200537d0ecbf1e7a5eee");
    expect(refundMessage(SEPOLIA, ESCROW, commitment, "0xabc")).toBe("0x7e4165825355bc476dd3a94b12707cf6523bab57cf84f6614e5f8a129bf0498");
    // Older escrows hash the secret itself.
    expect(claimCommitment("0x1234", 2)).toBe("0x3404fb2346a6b866786aa419878e3fce22974461061a7ddef9c21e0e9de22b0");
    expect(refundHash("0x5678", 2)).toBe("0x5fc25a23566ff8338c49ade3c2234267c66968edd7805775983ba7739151bdb");
    expect(claimCommitment("0x1234", 1)).toBe("0x5791f393f4ea2f6e646ed5acb82fb96fe78ec1cc4a3ce412e50701d38047bd8");
  });

  it("generates 31-byte secrets that fit in a felt and below the curve order", () => {
    const secret = newClaimSecret((bytes) => bytes.fill(0xff));
    expect(secret).toBe(`0x${"ff".repeat(31)}`);
    expect(BigInt(secret) < BigInt(constants.PRIME)).toBe(true);
    expect(newClaimSecret()).toMatch(/^0x[0-9a-f]{62}$/);
  });

  it("parks every v3 link with one withdrawal of the total and one invoke", () => {
    const actions = parkClaimLinksActions(TOKEN, ESCROW, [
      { secret: "0x1234", refundSecret: "0x5678", amount: 10n, expiresAt: 1000 },
      { secret: "0x99", refundSecret: "0x98", amount: 20n, expiresAt: 1000 },
    ]);
    expect(actions).toEqual([
      { type: "withdraw", token: TOKEN, amount: "0x1e", recipient: ESCROW },
      {
        type: "invoke",
        contract: ESCROW,
        calldata: [
          TOKEN, "0x2",
          claimCommitment("0x1234"), refundHash("0x5678"), "0xa", "0x3e8",
          claimCommitment("0x99"), refundHash("0x98"), "0x14", "0x3e8",
        ],
      },
    ]);
    expect(parkClaimLinksActions(TOKEN, ESCROW, [])).toEqual([]);
  });

  it("still parks v2 links in the v2 calldata layout", () => {
    const [, invoke] = parkClaimLinksActions(TOKEN, ESCROW, [{ secret: "0x1234", refundSecret: "0x5678", amount: 10n, expiresAt: 1000 }], 2);
    expect(invoke).toEqual({
      type: "invoke",
      contract: ESCROW,
      calldata: ["0x0", TOKEN, "0x1", claimCommitment("0x1234", 2), refundHash("0x5678", 2), "0xa", "0x3e8", "0x0", "0x0"],
    });
  });

  it("claims a v3 link through the claimer's shadow account, signed over that account", () => {
    const actions = claimActions(TOKEN, ESCROW, "0x1234", "0xc1a1", SHADOW, SEPOLIA) as any[];
    expect(actions[0]).toEqual({ type: "transfer", token: TOKEN, amount: "OPEN", recipient: "0xc1a1" });
    expect(actions[1]).toMatchObject({
      type: "shadow_account_invoke",
      dapp_name: SHADOW_DAPP_NAME,
      nonce: "0x5",
      collect_policy: { type: "diff" },
    });
    const [call] = actions[1].calls;
    expect(call.contractAddress).toBe(ESCROW);
    expect(call.entrypoint).toBe("claim");
    const [publicKey, r, s] = call.calldata;
    expect(publicKey).toBe(linkPublicKey("0x1234"));
    // Nothing in the transaction reveals the secret itself.
    expect(JSON.stringify(actions)).not.toContain("1234\"");
    const message = claimMessage(SEPOLIA, ESCROW, claimCommitment("0x1234"), SHADOW.address);
    const signature = new ec.starkCurve.Signature(BigInt(r), BigInt(s));
    expect(ec.starkCurve.verify(signature, message, ec.starkCurve.getPublicKey("0x1234"))).toBe(true);
    // A copied call from any other account is checked against that account's
    // address, which the signature does not cover.
    const otherMessage = claimMessage(SEPOLIA, ESCROW, claimCommitment("0x1234"), "0xbad");
    expect(ec.starkCurve.verify(signature, otherMessage, ec.starkCurve.getPublicKey("0x1234"))).toBe(false);
  });

  it("refunds a v3 link with the refund key, signed over the payer's shadow account", () => {
    const actions = refundActions(TOKEN, ESCROW, "0x1234", "0x5678", "0xc1a1", SHADOW, SEPOLIA) as any[];
    expect(actions[0]).toEqual({ type: "transfer", token: TOKEN, amount: "OPEN", recipient: "0xc1a1" });
    const [call] = actions[1].calls;
    expect(call.entrypoint).toBe("refund");
    const [publicKey, r, s] = call.calldata;
    expect(publicKey).toBe(linkPublicKey("0x5678"));
    const message = refundMessage(SEPOLIA, ESCROW, claimCommitment("0x1234"), SHADOW.address);
    expect(ec.starkCurve.verify(new ec.starkCurve.Signature(BigInt(r), BigInt(s)), message, ec.starkCurve.getPublicKey("0x5678"))).toBe(true);
  });

  it("keeps the old secret-in-calldata flow for v1 and v2 links", () => {
    expect(legacyClaimActions(TOKEN, ESCROW, "0x1234", "0xabc")).toEqual([
      { type: "transfer", token: TOKEN, amount: "OPEN", recipient: "0xabc" },
      { type: "invoke", contract: ESCROW, calldata: ["0x1", "0x0", "0x0", "0x1234", "${openNoteIds[0]}"] },
    ]);
    expect(legacyRefundActions(TOKEN, ESCROW, "0x5678", "0xabc")).toEqual([
      { type: "transfer", token: TOKEN, amount: "OPEN", recipient: "0xabc" },
      { type: "invoke", contract: ESCROW, calldata: ["0x2", "0x0", "0x0", "0x5678", "${openNoteIds[0]}"] },
    ]);
  });

  it("resolves the shadow account address from the wallet and the anonymizer", async () => {
    const walletRequest = vi.fn().mockResolvedValue("0x777");
    const provider = { callContract: vi.fn().mockResolvedValue(["0x1", "0x5", "0xabc", "0x0"]) };
    await expect(resolveShadowAccount(walletRequest, provider as any, SEPOLIA, "0x5")).resolves.toEqual(SHADOW);
    expect(walletRequest).toHaveBeenCalledWith({ type: "wallet_strk20ShadowAccountCommitment", params: { dapp_name: SHADOW_DAPP_NAME } });
    expect(provider.callContract).toHaveBeenCalledWith({
      contractAddress: SHADOW_ANONYMIZER[SEPOLIA],
      entrypoint: "get_shadow_accounts",
      calldata: ["0x777", "0x5", "0x6", "0x0"],
    });
    provider.callContract.mockResolvedValue(["0x1", "0x6", "0xabc", "0x0"]);
    await expect(resolveShadowAccount(walletRequest, provider as any, SEPOLIA, "0x5")).rejects.toThrow();
    await expect(resolveShadowAccount(walletRequest, provider as any, "0x1", "0x5")).rejects.toThrow();
  });

  it("picks fresh shadow nonces below 2^63", () => {
    expect(newShadowNonce((bytes) => bytes.fill(0xff))).toBe("0x7fffffffffffffff");
    expect(BigInt(newShadowNonce()) < 2n ** 63n).toBe(true);
  });

  it("needs Wallet API 0.10.4 for shadow accounts", () => {
    expect(supportsShadowAccounts(["0.10.3"])).toBe(false);
    expect(supportsShadowAccounts(["0.10.3", "0.10.4"])).toBe(true);
    expect(supportsShadowAccounts(["0.11.0"])).toBe(true);
    expect(supportsShadowAccounts([])).toBe(false);
  });

  it("round-trips link details through the URL fragment", () => {
    const link = buildClaimLink("https://bronew.vercel.app/", { secret: "0xabc", token: "USDC", amount: "25", network: "sepolia", version: 3, expiresAt: 1700000000 });
    expect(link).toBe("https://bronew.vercel.app/#claim=0xabc&t=USDC&a=25&n=sepolia&v=3&x=1700000000");
    expect(parseClaimLink(new URL(link).hash)).toEqual({ secret: "0xabc", token: "USDC", amount: "25", network: "sepolia", version: 3, expiresAt: 1700000000 });
    expect(parseClaimLink("#claim=0xabc&t=USDC&a=25&n=sepolia&v=2&x=5")?.version).toBe(2);
  });

  it("reads links without a version as v1, which never expire", () => {
    expect(parseClaimLink("#claim=0xabc&t=USDC&a=25&n=sepolia&x=5")).toEqual({ secret: "0xabc", token: "USDC", amount: "25", network: "sepolia", version: 1 });
  });

  it.each(["", "#claim=nothex&t=USDC&n=sepolia", "#claim=0x1&t=DOGE&n=sepolia", "#claim=0x1&t=USDC&n=goerli", "#claim=0x0&t=USDC&n=sepolia&v=3"])(
    "rejects malformed link %s",
    (fragment) => expect(parseClaimLink(fragment)).toBeNull(),
  );
});
