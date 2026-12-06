# Private batch payouts

Headless engine for paying many people privately on Starknet's STRK20 privacy pool: one proof and one pool transaction per batch. It is the base for the BrotherPay payouts API and dashboard.

Ported from StarkWare's [PriPay](https://github.com/starkware-industries/pripay) (Apache-2.0) `run-multipay.ts`, without the browser wallet and `PayrollContract` parts: here a key-holding account signs, which is what a server-side API needs.

## Why batches

The pool charges its fee once per `apply_actions` call, whatever the call contains ([`collect_fee` in privacy.cairo](https://github.com/starkware-libs/starknet-privacy/blob/main/packages/privacy/src/privacy.cairo)). A batch of 50 payouts in one call pays one fee, so the fee per payout is a fiftieth of a single transfer's.

## Layout

| Path | What it is |
| --- | --- |
| `src/batch.ts` | Validate and group payout rows, prove one batch, submit it |
| `src/fees.ts` | Read the pool fee; count fee transfers and notes in a receipt |
| `src/networks.ts` | Pool, token and service addresses for Sepolia and mainnet |
| `scripts/inspect-pool-fees.ts` | Read-only: the fee, and how many fees recent pool transactions paid |
| `scripts/batch-fee-test.ts` | Live: pay N transfers in one transaction and one on its own, then compare |
| `vendor/` | `@starkware-libs/starknet-privacy-sdk` 0.14.3-rc.2 (ISC), packed from PriPay's tree because the SDK is only published on GitHub Packages |

## Commands

```bash
npm ci
npm run typecheck && npm test

# Read-only, no keys
npm run inspect-fees -- --network mainnet --blocks 2000 --txs 25

# Live on Sepolia: needs a funded Sepolia account
PAYER_ADDRESS=0x... PAYER_PRIVATE_KEY=0x... npm run fee-test -- --network sepolia --count 50
```

The fee test creates a viewing key for the payer on first run and keeps it in `.payouts-state/` (gitignored). Once registered with the pool it cannot change, so keep that file. Reports go to `reports/` and never contain keys.

Every recipient must already be registered with the pool; one unregistered recipient fails the whole batch. Unregistered recipients get claim links instead (see `contracts/claim_escrow`).

Mainnet needs `PROVER_URL` and `DISCOVERY_URL` (no public defaults) and `--allow-mainnet`.
