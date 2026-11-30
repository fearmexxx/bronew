# Claim escrow (v2)

STRK20 helper behind Brother claim links. A payout parks money for recipients
who have not activated privacy yet; each one later claims it into their own
private balance with the secret in their link. The payer can cancel an unused
link by claiming it themselves, and takes back an expired one with a separate
refund secret that never leaves their browser.

- Deposit: the pool withdraws the total to this contract, then calls
  `privacy_invoke(Deposit, token, [(poseidon(CLAIM_TAG, secret), poseidon(REFUND_TAG, refund_secret), amount, expires_at), …], 0, 0)`.
  The contract refuses to record more than it actually holds on top of what is
  already parked, tokens it was not deployed with, amounts above that token's
  per-link cap, and expiries in the past or more than 180 days away.
- Claim: `privacy_invoke(Claim, 0, [], secret, note_id)` before expiry marks
  the link claimed, approves the pool, and returns one `OpenNoteDeposit` for
  the claimer's open note.
- Refund: `privacy_invoke(Refund, 0, [], refund_secret, note_id)` at or after
  expiry does the same for the payer's open note, if nobody claimed first.
- Only the privacy pool may call `privacy_invoke`. No owner, no upgrades: the
  accepted tokens and caps are fixed in the constructor.

Client side: `client1/src/payments/claimLinks.ts` builds the matching Wallet
API actions. Both hashes are pinned by the same test vectors on both sides.
Links issued before v2 carry no `v=2` and keep working against the v1 escrow.

## Test

```sh
scarb build
scarb cairo-test
```

## Deploy to Sepolia

Toolchain: `.tool-versions` pins Scarb 2.22.0 and Starknet Foundry 0.65.0.
Sepolia only accepts Sierra 1.10.0 classes, which older Scarb releases do not
produce. Some public RPCs (PublicNode at the time of writing) cannot compile
1.10.0 yet, so declare through one that can, such as
`https://starknet-sepolia.drpc.org`.

Constructor: the Sepolia STRK20 privacy pool
`0x0254a6b2997ef52e9f830ce1f543f6b29768295e8d17e2267d672c552cfe0d91`
([contract addresses](https://strk20.starknet.io/docs/contract-addresses)),
then the accepted tokens as `len, (token, max_amount_per_link)*`.

```sh
scarb build
sncast --account <your-sepolia-account> declare --url <rpc> --contract-name ClaimEscrow
sncast --account <your-sepolia-account> deploy --url <rpc> \
  --class-hash <class hash from declare> \
  --constructor-calldata 0x0254a6b2997ef52e9f830ce1f543f6b29768295e8d17e2267d672c552cfe0d91 \
    0x2 \
    0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d 0x21e19e0c9bab2400000 \
    0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343 0x2540be400
```

### Current Sepolia deployments

v2 (used for new links):

- Address: [`0x06a8202a26fa93ee53c01c833f4cfe35b12058ba0810a5a0ba3d6b51dd45c222`](https://sepolia.voyager.online/contract/0x06a8202a26fa93ee53c01c833f4cfe35b12058ba0810a5a0ba3d6b51dd45c222)
- Class hash: `0x41db364ba7e0a57f9ae6d3f9c174d408960b0c4e25841807c1dad8001eac58e`
- Accepts STRK (cap 10,000 per link) and USDC (cap 10,000 per link).

v1 (no expiry; serves links issued before v2):
[`0x0645bdc0e3d6e4a8d4b74fbd6b66fc608b7d0c0c3fd71ab64ec530e82c3941e7`](https://sepolia.voyager.online/contract/0x0645bdc0e3d6e4a8d4b74fbd6b66fc608b7d0c0c3fd71ab64ec530e82c3941e7).

The frontend uses these addresses by default on Sepolia
(`client1/src/payments/claimLinks.ts`); `VITE_CLAIM_ESCROW_V2_SEPOLIA`
overrides v2. Mainnet has no default and stays off until
`VITE_CLAIM_ESCROW_V2_MAINNET` is set.

## Before Mainnet

Not reviewed. Known limits to resolve in an external review first:

- A claim puts the secret in public calldata. Someone who sees a pending claim
  could submit their own claim with that secret first. Binding the claim to
  the claimer (for example a signature over the note) closes this. That
  needs the open note's id before the claim is signed, but the wallet only
  fills `${openNoteIds[0]}` in while assembling the transaction. Open
  question for StarkWare: can a dapp derive the open note id in advance, or
  can a helper read the open note's recipient? StarkWare's own example
  escrow has the same limit. Refunds reveal the refund secret the same way.
- Parked and claimed amounts are public; payer and claimer are not.
- Expiry is enforced by block timestamp, which the sequencer sets within a
  small tolerance. Links default to 30 days in the app.
- The refund secret lives only in the payer's browser (payout history). If
  that storage is lost, an expired link can no longer be taken back.
- Tokens sent to the escrow outside the deposit flow (a direct transfer by
  mistake) count as unreserved balance, and any pool user can park and claim
  them. Checking the balance increase within the deposit transaction needs a
  pre-withdrawal snapshot the pool flow doesn't give us; review the options.
- The app saves each payout, with its claim and refund secrets, before the
  wallet sends it, and never evicts records that still hold links.
