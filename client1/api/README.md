# BrotherPay API (Vercel functions)

## `/api/handles`

Free `@handles` that point at a Starknet address and say whether it can receive privately. Each claim is a SNIP-12 message signed by the address's own wallet and checked against the account contract (`is_valid_signature`), so no naming contract is needed.

- `GET /api/handles?network=mainnet&handle=alice` returns the record or 404.
- `GET /api/handles?network=mainnet&address=0x…` returns the record for an address or 404.
- `POST /api/handles` with `{ handle, address, ready, network, issuedAt, signature }` claims or updates a handle. First come, first served; one handle per address per network; signatures older than 10 minutes are refused.

### Setup

Add a Redis store to the Vercel project (Storage → Upstash for Redis, or the Upstash integration). Either pair of env vars works:

- `KV_REST_API_URL` and `KV_REST_API_TOKEN`
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`

Without a store the endpoint answers 503 and the app falls back to `.stark`, `.real` and plain addresses.

Optional: `STARKNET_MAINNET_RPC` and `STARKNET_SEPOLIA_RPC` for signature checks (default: Cartridge public RPC). Keep RPC keys in Vercel env, never in the repo.

To serve the API from another origin, set `VITE_HANDLES_API` in the app build.
