# BrotherPay roadmap

Updated November 29, 2026. Replaces `mainnet_roadmap.md`, which planned a
Mainnet launch of the `.real` naming contracts. The product is now BrotherPay:
private payouts on Starknet through the STRK20 privacy pool. `.real` names stay
an optional Sepolia extra.

## Where we are

Built on Sepolia (branch `claude/project-thread-om6v29`, PR #2):

- Private payouts in USDC or STRK, one recipient or up to 50 in one approval.
- Claim links for recipients who have not activated privacy. Escrow v2
  (`contracts/claim_escrow`) expires links after 30 days and lets the payer
  take unclaimed ones back; it accepts only STRK and USDC, with a per-link cap.
- Free `@handles` that point at an address and say whether it can receive
  privately (`client1/api/handles.ts`, needs a Redis store on Vercel).
- Payout history in the payer's browser: claim status, reminders over
  Telegram or X, CSV export, saved lists.
- Quantum-safe vault preview: checks whether an address is a Falcon-512
  account. Deploying a vault is blocked until the PQ account tooling is
  approved for the deploy machine.
- Landing page (`site/`), also served at `/home` in the app build.

Known gaps:

- **Claim front-running.** A claim reveals its secret in public calldata, so
  someone watching pending transactions could claim first. Binding a claim
  to the claimer needs the open note id before signing; that question is open
  with StarkWare. This blocks Mainnet claim links.
- New recipients need a little STRK for gas to claim. Paymasters cannot
  sponsor claims yet (`docs/spikes/sponsored-claims.md`).
- Nothing above is on `main` or in production yet.

## Phase 1: ship the beta for real (to December 15, Sepolia)

1. Review PR #2, fix what the review finds, merge to `main`.
2. Vercel setup: Redis for handles, RPC variables, preview protection.
3. Claim escrow v2: expiry, payer refunds, token caps. Done, deployed on
   Sepolia.
4. Front-running: ask StarkWare and AVNU about note ids and claim binding.
   Fallback if unsolved: short expiry and low caps on Mainnet.
5. Remove naming-era UI (auctions, governance, token chart). Done.
6. Five pilot teams run real payouts on Sepolia.

Gate to Phase 2: five pilot teams, and at least half of claim links claimed.

## Phase 2: teams (to January 31, guarded Mainnet)

1. Approvals: one person drafts a payout and shares an approval link; a
   second person or a multisig signs it.
2. Repeat payouts: payroll templates with "run again" and monthly reminders.
3. Private receipts and an earnings card: the payer gets a receipt, the
   recipient a statement they choose who sees.
4. Accounting export: monthly CSV with token prices on the payment date.
5. External review of the claim escrow, then Mainnet claim links with caps
   and an invite list.
6. Pricing on Mainnet: free up to a monthly volume, then about 0.25% per
   payout, or $99 per team per month.
7. Sponsored claims once AVNU supports them.

Gate to Phase 3: two paying teams and a clean escrow review.

## Phase 3: the network (February to March)

1. `@handles` on Mainnet, with payment pages (`/@alice`) and payment requests
   that carry an amount.
2. An embeddable "pay privately" widget for creators and projects.
3. Large private grant and airdrop runs (1,000+ recipients), split into
   batches automatically.
4. More tokens: whatever the privacy pool supports beyond USDC and STRK,
   including BTC versions.
5. A public resolver API and the `sdk/` package, so wallets integrate rather
   than copy.
6. Quantum-safe vault: Sepolia vault, then in-browser Falcon signing, Mainnet
   only after the OpenZeppelin accounts are audited.
7. Agent payments with spending-limited session keys, only on demand.

## Community

- `$BROTHER` holders reserve `@handles` before Mainnet handles open.
- Fee discounts for holders and referral rewards when an invited person gets
  paid for the first time.
- Community bounties are paid through BrotherPay.
- Revenue comes from fees, not the token. No buyback or revenue-share promises
  without legal advice.
