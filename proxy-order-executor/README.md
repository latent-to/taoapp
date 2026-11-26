# Proxy Order Executor - Python

## Quick Start

```bash
pip install -r requirements.txt
python3 twap_order_scheduler.py
```

## Data Flow

1. **TWAP Scheduler** (`twap_order_scheduler.py`) polls ClickHouse for pending/active orders
2. **Seed Phrase Retrieval**: For each order, fetches seed phrase from Infisical using the order's `proxy_account` as the secret name
3. **Wallet Management**: Creates `SubstrateKeypair` wallet objects from seed phrases and caches them in memory. Seed phrases are never stored in memory
4. **Stake Executor** (`proxy_staking_executor.py`) handles individual stake transactions:
   - Takes wallet object (not seed phrase) from scheduler
   - Creates proxy call wrapping `add_stake_limit`/`remove_stake_limit`
   - Signs with proxy account on behalf of controller account
   - Verifies proxy relationship before execution
5. **ClickHouse** updates order state

## Subtensor error messages

Human-readable SubtensorModule errors (for failed transactions) are loaded from the TAO API (`GET /api/beta/chain/subtensor-errors`) by `subtensor_errors_client.py`, with an in-process cache.

| Variable | Default | Meaning |
|----------|---------|---------|
| `TAO_API_BASE_URL` | `https://api.tao.app` | API origin (scheme optional; `https` is assumed if omitted) |
| `TAO_API_KEY` | _(empty)_ | **Required** for `https://api.tao.app` (401 without it); optional for a local API that does not enforce keys |
| `SUBTENSOR_ERRORS_CACHE_TTL_SEC` | `43200` (12h) | How long to reuse the in-memory map before refetching |
| `SUBTENSOR_ERRORS_REQUEST_TIMEOUT_SEC` | `15` | HTTP timeout for the fetch |

If the API is unreachable and there is no cached copy yet, a small built-in fallback map is used (enough for common staking errors).
