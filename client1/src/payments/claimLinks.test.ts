import { describe, expect, it } from "vitest";
import { constants, num } from "starknet";
import {
  SEPOLIA_CLAIM_ESCROW,
  SEPOLIA_CLAIM_ESCROW_V1,
  buildClaimLink,
  claimEscrowAddress,
  claimActions,
  claimCommitment,
  newClaimSecret,
  parkClaimLinksActions,
  parseClaimLink,
  refundActions,
  refundHash,
} from "./claimLinks";

const TOKEN = "0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343";
const ESCROW = "0xe5c";

describe("claim links", () => {
  it("uses the deployed escrows on Sepolia and none on Mainnet", () => {
    expect(claimEscrowAddress(constants.StarknetChainId.SN_SEPOLIA)).toBe(num.toHex(SEPOLIA_CLAIM_ESCROW));
    expect(claimEscrowAddress(constants.StarknetChainId.SN_SEPOLIA, 1)).toBe(num.toHex(SEPOLIA_CLAIM_ESCROW_V1));
    expect(claimEscrowAddress(constants.StarknetChainId.SN_MAIN)).toBeNull();
    expect(claimEscrowAddress(constants.StarknetChainId.SN_MAIN, 1)).toBeNull();
  });

  it("hashes secrets exactly like the Cairo escrow", () => {
    // Same vectors as contracts/claim_escrow/src/tests.cairo (v2), and the v1 contract.
    expect(claimCommitment("0x1234")).toBe("0x3404fb2346a6b866786aa419878e3fce22974461061a7ddef9c21e0e9de22b0");
    expect(refundHash("0x5678")).toBe("0x5fc25a23566ff8338c49ade3c2234267c66968edd7805775983ba7739151bdb");
    expect(claimCommitment("0x1234", 1)).toBe("0x5791f393f4ea2f6e646ed5acb82fb96fe78ec1cc4a3ce412e50701d38047bd8");
  });

  it("generates 31-byte secrets that fit in a felt", () => {
    const secret = newClaimSecret((bytes) => bytes.fill(0xff));
    expect(secret).toBe(`0x${"ff".repeat(31)}`);
    expect(newClaimSecret()).toMatch(/^0x[0-9a-f]{62}$/);
  });

  it("parks every link with one withdrawal of the total and one invoke", () => {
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
          "0x0", TOKEN, "0x2",
          claimCommitment("0x1234"), refundHash("0x5678"), "0xa", "0x3e8",
          claimCommitment("0x99"), refundHash("0x98"), "0x14", "0x3e8",
          "0x0", "0x0",
        ],
      },
    ]);
    expect(parkClaimLinksActions(TOKEN, ESCROW, [])).toEqual([]);
  });

  it("claims into an open note for the claimer", () => {
    expect(claimActions(TOKEN, ESCROW, "0x1234", "0xabc")).toEqual([
      { type: "transfer", token: TOKEN, amount: "OPEN", recipient: "0xabc" },
      { type: "invoke", contract: ESCROW, calldata: ["0x1", "0x0", "0x0", "0x1234", "${openNoteIds[0]}"] },
    ]);
  });

  it("returns an expired link to the payer through the refund operation", () => {
    expect(refundActions(TOKEN, ESCROW, "0x5678", "0xabc")).toEqual([
      { type: "transfer", token: TOKEN, amount: "OPEN", recipient: "0xabc" },
      { type: "invoke", contract: ESCROW, calldata: ["0x2", "0x0", "0x0", "0x5678", "${openNoteIds[0]}"] },
    ]);
  });

  it("round-trips link details through the URL fragment", () => {
    const link = buildClaimLink("https://bronew.vercel.app/", { secret: "0xabc", token: "USDC", amount: "25", network: "sepolia", version: 2, expiresAt: 1700000000 });
    expect(link).toBe("https://bronew.vercel.app/#claim=0xabc&t=USDC&a=25&n=sepolia&v=2&x=1700000000");
    expect(parseClaimLink(new URL(link).hash)).toEqual({ secret: "0xabc", token: "USDC", amount: "25", network: "sepolia", version: 2, expiresAt: 1700000000 });
  });

  it("reads links without a version as v1, which never expire", () => {
    expect(parseClaimLink("#claim=0xabc&t=USDC&a=25&n=sepolia&x=5")).toEqual({ secret: "0xabc", token: "USDC", amount: "25", network: "sepolia", version: 1 });
  });

  it.each(["", "#claim=nothex&t=USDC&n=sepolia", "#claim=0x1&t=DOGE&n=sepolia", "#claim=0x1&t=USDC&n=goerli"])(
    "rejects malformed link %s",
    (fragment) => expect(parseClaimLink(fragment)).toBeNull(),
  );
});
