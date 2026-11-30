# Spike: can a paymaster sponsor a STRK20 claim? (2026-11-29)

**Answer: not today, as far as the docs say. Deposits, withdrawals and swaps can be sponsored; a claim by a recipient with no private balance is not covered.**

## What the docs cover

- AVNU's privacy paymaster sponsors private withdraw/swap (`apply_action`) and deposit (`invoke_and_apply_action`). "The relayer pays the gas, and the user pays only the pool fee — from their private balance, in the token of their choice."
- Starknet's paymaster page describes a relayer that broadcasts and pays gas, then gets repaid by a withdraw from the pool to the paymaster's address inside the same transaction.
- Proving runs in the browser wallet (Wallet API >= 0.10.3, Ready and Xverse). Sponsored modes need an AVNU Portal API key that must stay server-side, so BrotherPay would need a small backend endpoint (we now have Vercel functions for handles).
- Mainnet and Sepolia (`sepolia.paymaster.avnu.fi`). The feature is marked Preview.

## Why claims are the gap

A claim moves parked funds from our escrow into the recipient's private balance. The fee is paid from a private note, and a first-time recipient has none until the claim lands. Whether one transaction can spend the note it just created (claim, then repay the paymaster from it) is not documented. Calls from a third-party contract such as our escrow aren't covered either.

## Next steps

1. Ask AVNU (t.me/avnu_developers): can a sponsored privacy invoke call our escrow's claim and repay the fee from the note it creates?
2. Ask StarkWare the same alongside the open note-id question in `contracts/claim_escrow/README.md`.
3. Until then, new recipients need a little STRK for gas. The claim page should say so plainly.

Sources: https://docs.starknet.io/build/starknet-privacy/paymasters, https://docs.avnu.fi/docs/privacy, https://docs.avnu.fi/docs/privacy/private-swap
