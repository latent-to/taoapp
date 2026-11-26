# API Gate

A secure API gateway with key management, rate limiting, and request proxying capabilities.

## What It Does

- **API Key Management**: Create, edit, and revoke API keys with secure Argon2id hashing
- **Rate Limiting**: Configurable per-minute request limits for each API key
- **Request Proxying**: Forward authenticated requests to your target API
- **Usage Statistics**: Track API usage by key
- **Public Paths**: A small allowlist of GET endpoints served without an API key, rate limited per client IP

## How It Works

1. **Proxy Server (Port 8081)**: Validates API keys, applies rate limiting, and forwards requests
2. **Admin Server (Port 8082)**: Provides UI and API for key management and statistics
3. **Security**: Uses Argon2id for key hashing with per-key salts and server-side secret

## Usage

### Environment Variables

- `TARGET_API`: URL of target API
- `REDIS_URL`: URL of KeyDB/Redis instance
- `API_SERVER_SECRET`: Server-side secret for key security
- `CLIENT_IP_SOURCE`: `cloudflare` (default) or `peer`. With `cloudflare`, client IP is `CF-Connecting-IP`, then `X-Real-IP`, then the TCP peer. Local `go run` and tests should set `CLIENT_IP_SOURCE=peer` so spoofed forwarding headers are ignored.

### Running with Docker

```bash
# Start KeyDB (Redis-compatible server)
docker-compose up -d dragonfly

# Set environment variables and run API Gate
export TARGET_API="http://localhost:8000"
export REDIS_URL="localhost:6379"
export API_SERVER_SECRET="secure-random-value"
export CLIENT_IP_SOURCE=peer
go run .
```

### Managing Keys

- Visit http://localhost:8082 for the Admin UI
- Create a new key and save it securely (shown only once)
- Use the key in requests to the proxy with the X-API-Key header

### Configuration file

Optional JSON at `./config.json` (override with `API_GATE_CONFIG_PATH`). Fields:

| Field                     | Default                                                 | Meaning                                                                                                                                                                                                                                              |
|---------------------------|---------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `free_tier_blocked_paths` | see `config.go`                                         | Paths free-tier keys cannot call (matched after root-prefix stripping)                                                                                                                                                                               |
| `api_root_prefixes`       | `["/api/beta", "/api/v1"]`                              | Namespaces stripped before matching the blocklist                                                                                                                                                                                                    |
| `public_paths`            | `["/api/v1/portfolio/history", "/api/v1/subnets/ohlc"]` | Full paths GET requests may reach **without** an API key; exact match only. `[]` disables anonymous access                                                                                                                                           |
| `public_rate_limit`       | `60`                                                    | Requests per minute per client IP on public paths                                                                                                                                                                                                    |

Public requests get `Access-Control-Allow-Origin: *`, no tier restrictions, no `X-Key-ID`,
and `X-Real-IP` set to the client resolved via `CLIENT_IP_SOURCE`. The backend applies
its own per-IP backstop on those routes (`PUBLIC_RATE_LIMIT_REQUESTS` in the API). A keyed
request to a public path is handled exactly like any other keyed request.

Set the frontend's `API_BASE_URL` to the gateway if its requests should use gateway authentication and access logging.

### Access and admin logs

The proxy writes one JSON line per request (`event=access`) on stdout, except `/health`
and CORS `OPTIONS`. Fields include `request_id`, `method`, `path` (no query), `status`,
`auth` (`keyed` / `public` / `x402` / `none`), `key_id` (keyed only), `tier`, `client_ip`,
and `outcome` (`ok`, `missing_key`, `invalid_key`, `key_lookup_error`, `expired`,
`cors_denied`, `rate_limited`, `quota_exceeded`, `free_tier_blocked`, `upstream_error`,
`client_closed`, `payment_required`, `payment_error`, `bad_request`, `not_found`). Unsigned 402 quotes use `payment_required`;
invalid proofs and other payment failures use `payment_error`. Payment-path 429s
use `rate_limited`; 400s and 404s use `bad_request` and `not_found`. A caller that hung up
before the upstream answered is logged with status 499 and outcome `client_closed`, not as an
upstream failure.

## x402 pay-per-request access

Disabled by default. Keyless GETs on the explicit metagraph, About, owner-content,
holders, and transactions routes can pay with x402 v2 `exact` USDC. API keys and
public routes retain their existing behavior. Invalid keys do not fall back to
payments. No wallet private key is held by this gateway.

### Credentials and configuration

1. Create a **server/secret API key** in the [CDP portal](https://portal.cdp.coinbase.com/).
   Select **Ed25519** and start with **Receive** only. The facilitator uses signed
   JWTs for `/supported`, `/verify`, and `/settle`; Trade, Transfer, Export, Manage,
   and a CDP Wallet Secret are not needed for this existing-address setup. Verify
   permissions with the authenticated facilitator preflight.
2. Set `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` in the gateway secret environment.
   Do not put these in Next.js public variables, commit them, or share them in chat.
3. Set `X402_PAY_TO` to an EVM address you control, able to receive USDC on Base.
   This is a public receiving address, **not a Bittensor SS58 coldkey**.
4. Copy settings from `x402.env.example`. Start with `X402_NETWORK=eip155:84532`
   (Base Sepolia) and test USDC. Set `X402_ENABLED=true` to enable the gateway.
   If sourcing in a shell, quote dollar prices, e.g. `export X402_READ_PRICE='$0.005'`.
5. Set `X402_PUBLIC_ORIGIN` to the actual public gateway origin. Local testing may
   use `http://127.0.0.1:8081`; production requires HTTPS. This origin controls the
   advertised payment resource, independent of untrusted incoming Host headers.
6. No additional storage is needed. Payment state (per-IP rate counters and
   replay receipts of about 1 KB with a 10-minute TTL) lives in the existing
   `REDIS_URL` store shared by all replicas. Response bodies are never stored, so
   paid traffic adds memory comparable to the public rate counters already kept
   there; the shipped Dragonfly compose service works for local testing.
7. Mainnet additionally requires `X402_NETWORK=eip155:8453` and
   `X402_ALLOW_MAINNET=true`. Check your receiving address, price settings and
   successful testnet settlement before changing these values.

If configuration, credentials, or facilitator capabilities fail
initialization, the gateway logs `x402 disabled: initialization failed` and starts
with payments disabled. Keyed/public traffic remains available. Correct the
dependency and restart to retry payment initialization. The SDK and CDP signing dependency are version-pinned
in go.mod/go.sum. Read [CDP facilitator docs](https://docs.cdp.coinbase.com/x402/seller/facilitator)
for current pricing and supported networks.

| Setting | Default | Purpose |
|---|---|---|
| `X402_ENABLED` | `false` | Enable the keyless payment path |
| `X402_NETWORK` | `eip155:84532` | Base Sepolia; `eip155:8453` for Base |
| `X402_ALLOW_MAINNET` | `false` | Explicit mainnet opt-in |
| `X402_PUBLIC_ORIGIN` | `https://api.tao.app` | Canonical external API origin |
| `X402_PAY_TO` | required when enabled | USDC receiving address |
| `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET` | required when enabled | Facilitator credentials |
| `X402_READ_PRICE` | `$0.005` | Placeholder per metagraph/About/owner-content/holders request |
| `X402_TRANSACTIONS_PRICE` | `$0.01` | Placeholder per transactions page |

Prices must be positive dollar strings with at most six decimals, capped at $1
per request. Clients must use the live 402 quote.

### Payment and retry behavior

- Rate-limit all attempts per IP using Redis (the existing `public_rate_limit`).
  Quotes, signed requests, and replays share this bucket: a fresh quote plus a
  payment consumes two slots (at the default 60/min, at most 30 such pairs/min).
  Redis failures block the payment path before authorization.
- Return 402 with `PAYMENT-REQUIRED` and Bazaar metadata. The agent retries with
  `PAYMENT-SIGNATURE`; the official SDK and hosted facilitator verify it.
- Fetch from the private API with a 25-second timeout, no redirects, and a 16 MiB
  response limit. Only successful 200 JSON responses are settled. No caller
  cookies, API keys, payment proofs, or identity headers reach the upstream.
- Return data only after settlement confirmation, including `PAYMENT-RESPONSE`.
  Browser CORS permits payment headers. Payment responses use `Cache-Control: no-store`.
- Unverified proofs never allocate retry entries. After successful verification,
  an atomic reservation in Redis binds the canonical
  payment payload to the original method/path/query. Concurrent or cross-query
  reuse is rejected with 409. Unsettled upstream failures release the reservation,
  so the same proof can retry after a transient failure. If releasing an unsettled
  upstream failure fails, the response explicitly says no payment settled and
  re-signing is safe.
- Settled receipts (status, `PAYMENT-RESPONSE`, the request binding and a SHA-256
  of the delivered body, never the body itself) are retained for **10 minutes**,
  then expire. Within that window, retrying the identical request with the same
  proof after a lost connection re-fetches the data from the private API and
  returns it with the original receipt, without another settlement. The replayed
  body is current data, not a snapshot of the first response. If the re-fetch
  fails, the response states that the payment is settled and to retry the same
  request and proof without re-signing; the receipt is kept.
- Verification and fetch are request-scoped with a 90-second budget. After they
  succeed, settlement has an independent 30-second deadline that survives client
  disconnection, followed by independent bounded persistence. The facilitator
  client has a 20-second request timeout and upstream reads have a 25-second limit.
- After confirmed settlement, return the body and receipt even if saving the
  completed receipt fails. Log the storage error, original request ID and
  transaction for reconciliation. The stale pending entry continues to block
  another settlement, but automatic replay is unavailable.
- Known pre-broadcast wallet/payload rejections (a conservative allowlist of CDP
  reasons, with no transaction observed) release the proof and return the SDK's
  402 and reason in `PAYMENT-RESPONSE`. Correct the wallet and re-sign. Unknown
  reasons, used nonces, transport failures, confirmation timeouts, and any
  observed transaction remain uncertain; an empty hash alone is not enough.
  See [CDP settlement reasons](https://docs.cdp.coinbase.com/api-reference/v2/rest-api/x402-facilitator/settle-payment).
- An ambiguous settlement or process crash is uncertain: retain the attempt,
  withhold paid data, and instruct the client to
  contact support with the original request ID and **not re-sign**. Replaying an
  uncertain attempt cannot recover it automatically. Operators must reconcile it
  against CDP/chain state. Storage expiry is not proof that no transfer happened;
  do not authorize a new payment solely because ten minutes have elapsed. Durable
  storage loss can also require reconciliation; this is not guaranteed delivery
  after a process crash.
- Access logs record `auth=x402`, request ID and status. Diagnostic logs include
  request ID/path, storage/upstream errors and facilitator reason/transaction
  metadata for reconciliation; signatures, payloads, bodies and credentials are
  excluded. Paid usage is not deducted from a subscriber's quota.

Transactions are limited to 100 rows per page, pages 1–100, and at most a 31-day
UTC range. Dates accept ISO 8601 or Unix seconds. Missing dates default to the last
48 hours ending at the start of the current minute, even for searches; this avoids
nanosecond cache misses but is not a fixed snapshot across minutes. Specify both
UTC bounds when paginating. Metagraph and holders support root netuid 0; the other
paid routes require netuid >= 1. Metagraph/About cap netuid at 256; the other
paid routes cap it at 65535. The quote schemas advertise the same bounds. Trailing slashes normalize to the same route. Unknown or duplicate query parameters are
rejected before payment. Existing keyed query semantics are unchanged.

### Validation

`go test -race ./...` uses an in-memory Redis and a mock facilitator to cover
quotes, settlement, failure withholding, retries, concurrency, bounds, and auth.
Normal tests never move funds; the explicit live payment test below does.
An actual testnet payment is required to verify CDP
account permissions and on-chain settlement for your receiving address.

With a testnet gateway running, request a quote without a key:

```bash
curl -i 'http://127.0.0.1:8081/api/beta/analytics/subnets/holders?netuid=64'
```

Expect 402, Base Sepolia in `PAYMENT-REQUIRED`, and the configured recipient and
amount. Use the [official x402 client examples](https://github.com/x402-foundation/x402/tree/main/examples)
with a test-USDC-funded wallet for one successful payment, then repeat the exact
signed request to confirm the same receipt and no second settlement. Confirm
invalid payment and upstream failure paths before mainnet deployment.

Bazaar metadata is attached to every paid route. CDP can index an eligible publicly reachable resource after successful
settlement; deploying this code alone does not guarantee a Bazaar listing.

To validate credentials and unsigned quotes against the live CDP facilitator,
load the gateway secret environment and run this opt-in preflight:

```bash
X402_ENABLED=true X402_LIVE_PREFLIGHT=true go test -run '^TestX402LivePreflight$' -v .
```

It requires Base Sepolia, authenticates `/supported`, and checks 402 quotes for
all five routes, including configured recipient, network, and Bazaar metadata.
It does not call `/verify` or `/settle`, move funds, or prove settlement permission.
Normal test runs skip it. The opt-in applies only to the test process and does
not enable payments in a running gateway.

For a headless end-to-end payment, load the gateway environment plus
`X402_BUYER_PRIVATE_KEY`, its matching public `X402_TEST_BUYER` address, and a
server-side `TAO_API_KEY`. Store the buyer key only in an ignored local env file
with owner-only permissions. Use a dedicated test wallet funded with Base
Sepolia USDC, separate from `X402_PAY_TO`.

```bash
X402_ENABLED=true X402_AGENT_PAYMENT=true go test -count=1 -run '^TestX402AgentPayment$' -v .
```

This opt-in test uses the official x402 Go client to request subnet 64 holders,
handle the 402 quote, sign locally, and retry automatically. It permits exactly
one authorization for 0.005 Base Sepolia test USDC to the configured recipient.
The buyer sends no API key; the local test gateway uses the server-side key to
read real holder data. After settlement, it checks that reusing the same payment
returns identical data and the same receipt. Normal test runs skip payment.

The ignored `.env.x402-agent-attempt.json` journal blocks accidental repeated
payments. Preserve and reconcile any incomplete attempt before authorizing a
new payment; do not delete it simply to rerun a failed test. The local gateway
uses ephemeral Redis, so its replay cache does not survive test completion.
Local HTTP URLs are ineligible for Bazaar discovery even when settlement
succeeds; discovery requires a publicly reachable HTTPS deployment.
