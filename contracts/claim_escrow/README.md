# Claim escrow (v3)

STRK20 helper behind BrotherPay claim links. A payout parks money for
recipients who have not activated privacy yet; each one later claims it into
their own private balance with the key in their link. The payer takes back an
expired, unclaimed link with a separate refund key that never leaves their
browser.

v3 fixes claim front-running. v1 and v2 took the claim secret as plain
calldata, so anyone who saw a pending claim could copy the secret into their
own claim and take the money first (refunds had the same problem). In v3 the
link holds a Stark private key. A claim sends only its public key and a
signature over the address being paid, and the escrow pays only that address,
which must be the caller. A copied call comes from a different caller, so its
signature does not verify.

- Deposit: the pool withdraws the total to this contract, then calls
  `privacy_invoke(token, [(poseidon(CLAIM_TAG, claim_key), poseidon(REFUND_TAG, refund_key), amount, expires_at), …])`,
  where the keys are the public keys of the link's claim and refund secrets.
  The contract refuses to record more than it actually holds on top of what
  is already parked, tokens it was not deployed with, amounts above that
  token's per-link cap, and expiries in the past or more than 180 days away.
  Only the privacy pool may call it.
- Claim: `claim(claim_key, (r, s))` before expiry, where `(r, s)` signs
  `poseidon('BROTHER_CLAIM_TO:V3', chain_id, escrow, commitment_hash, caller)`
  with the link's secret. It marks the link claimed and transfers the amount
  to the caller.
- Refund: `refund(refund_key, (r, s))` at or after expiry, signed the same way
  under `'BROTHER_REFUND_TO:V3'` with the refund secret, if nobody claimed first.
- No owner, no upgrades: the accepted tokens and caps are fixed in the
  constructor.

### How the claimer stays private

The claimer does not call `claim` from their own account. The app sends a
STRK20 `shadow_account_invoke` (Wallet API 0.10.4): the pool's
ShadowAccountAnonymizer runs the call from one of the claimer's shadow
accounts, then settles what that account received into an open note in the
claimer's private balance, all in one transaction. A shadow account's address
is deterministic (the wallet gives the commitment, the anonymizer's
`get_shadow_accounts` view gives the address), so the app signs over it before
the transaction exists. The app picks a fresh random nonce per claim, so two
claims by one person don't share a shadow account. On-chain, the escrow pays a
fresh address that isn't linked to the claimer.

Why not bind to the open note instead: the Wallet API only fills
`${openNoteIds[0]}` while assembling the transaction, the note id depends on
the user's viewing key, and the pool requires every open note to be filled in
the transaction that creates it, so a signature over the note id isn't
possible from a dapp. The pool's `ComputeAndInvoke` action would hide the
secret entirely, but the Wallet API does not expose it (only shadow accounts
use it).

Client side: `client1/src/payments/claimLinks.ts` builds the matching Wallet
API actions. Hashes, messages and a starknet.js signature are pinned by the
same test vectors on both sides. Links issued before v3 carry `v=2` or no
`v` and keep working against the v1 and v2 escrows on Sepolia with the old,
front-runnable flow.

## Test

```sh
scarb build
scarb cairo-test
```

The tests include a copied claim and a copied refund sent from another
caller, signatures from another chain, key or domain, and the usual deposit,
expiry and cap checks. They pass on Scarb 2.11.4 (CI) and 2.22.0.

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

v3 (signed claims; used for new Sepolia links, override with `VITE_CLAIM_ESCROW_V3_SEPOLIA`), deployed 2026-12-28:

- Address: [`0x005238fba4ac73dccbfd070ec2ea72dfb95e858b20f534a490495e3db7119a25`](https://sepolia.voyager.online/contract/0x005238fba4ac73dccbfd070ec2ea72dfb95e858b20f534a490495e3db7119a25)
- Class hash: `0x7a68a0768da2d98ed0dda23726e982bdbb0f703f4b9da9013db96c55882475e`
- Declare tx `0x0321225aafd79bce1d07720b233b5695cc43b3836168c4e95579d27cf74e980f`, deploy tx `0x018715c58fd0273bd3ad4dd46ecc41ae1b0bdef6c3b8fed3dc2bffe1993d59a3`
- Accepts STRK (cap 10,000 per link) and USDC (cap 10,000 per link). Built with Scarb 2.22.0; 27/27 `scarb cairo-test` passed before declaring.

v2 (front-runnable; serves links issued before v3):

- Address: [`0x06a8202a26fa93ee53c01c833f4cfe35b12058ba0810a5a0ba3d6b51dd45c222`](https://sepolia.voyager.online/contract/0x06a8202a26fa93ee53c01c833f4cfe35b12058ba0810a5a0ba3d6b51dd45c222)
- Class hash: `0x41db364ba7e0a57f9ae6d3f9c174d408960b0c4e25841807c1dad8001eac58e`
- Accepts STRK (cap 10,000 per link) and USDC (cap 10,000 per link).

v1 (no expiry; serves links issued before v2):
[`0x0645bdc0e3d6e4a8d4b74fbd6b66fc608b7d0c0c3fd71ab64ec530e82c3941e7`](https://sepolia.voyager.online/contract/0x0645bdc0e3d6e4a8d4b74fbd6b66fc608b7d0c0c3fd71ab64ec530e82c3941e7).

The frontend uses the v1 and v2 addresses by default on Sepolia
(`client1/src/payments/claimLinks.ts`); `VITE_CLAIM_ESCROW_V2_SEPOLIA`
overrides v2. v3 is read from `VITE_CLAIM_ESCROW_V3_SEPOLIA` and
`VITE_CLAIM_ESCROW_V3_MAINNET`. Mainnet only ever uses v3 and stays off until
that variable is set.

## Before Mainnet

Not reviewed. Known limits to resolve in an external review first:

- Front-running is closed in v3 by signing over the receiving address (see
  above). Review the signature scheme, and confirm on Sepolia that the
  ShadowAccountAnonymizer and the wallets behave as documented: the shadow
  account address the anonymizer's view reports is the caller of `claim`, and
  `collect_policy: diff` settles exactly the claimed amount.
- A wallet without Wallet API 0.10.4 (shadow accounts) can't claim v3 links;
  the app says so instead of falling back to a public claim.
- The escrow now transfers to the shadow account and the anonymizer collects
  it; a token that charges transfer fees or blocks contract recipients would
  break that. Only STRK and USDC are accepted.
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
