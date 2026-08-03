# Task 7 Report: Local write proxy when cloud enabled

**Status:** Complete  
**Branch:** `feat/cloud-trades-sot`  
**Commit:** `b7ebc06` — `feat: local backend proxies portfolio writes to cloud when enabled`

## What shipped

### Local (`backend/main.py`)

When `CFG.cloud_ready` (`cloud.enabled` + base_url + agent_token):

| Local endpoint | Cloud target | Notes |
|----------------|--------------|--------|
| `POST /api/trades` | same | inject `version`; keep `tradeResult` |
| `DELETE /api/trades/{id}` | same | then pull trades cache |
| `POST/PUT/DELETE /api/stocks…` | same | DELETE body `{"version"}` |
| `POST/PUT/DELETE /api/cash…` | same | DELETE body `{"version"}` |
| `POST /api/targets` | same | inject `version` |
| `POST /api/sync/{p}/apply` | `POST /api/portfolio/apply` | post-apply `stocks` + version; on cloud fail → `pull_now` restore |

- **`POST /api/trades/preview`**: stays local (cache + CFG fees).
- **`cloud_ready=false`**: existing local JSON paths unchanged.

Helpers:

- `_cloud_write(path, method, body)` — Bearer agent token; map 409/400/404 → `HTTPException` with Chinese `detail`
- `_cloud_meta_version` / `_cloud_write_version` — meta first, then `portfolio.json`
- `_refresh_cache_after_cloud_write` → `AGENT.pull_now()`; fallback write meta version from response
- `_snapshot()` injects `result["version"]` from `data/cloud_meta.json` (or portfolio file)

### `backend/cloud_agent.py`

- Public `pull_now()` for post-write cache refresh (does not require background thread).

### Cloud (required for agent proxy)

Write APIs previously **session-only**; local App only has agent token. Dual auth:

- `agent_auth.require_session_or_agent` on: trades POST/DELETE, stocks/cash/targets CRUD, `POST /api/portfolio/apply`
- GET trades / preview / snapshot still **session only**
- `/api/agent/*` still **agent only**

## Tests

```bat
cd backend && python -m unittest test_cloud_proxy test_cloud_agent test_trades test_trade_logic test_portfolio -v
:: 130 passed

cd cloud && .venv\Scripts\python -m unittest test_trades test_writes test_agent_auth test_snapshot -v
:: 86 passed
```

New: `backend/test_cloud_proxy.py` (meta version, 409/400 mapping, endpoint proxy mocks, snapshot version inject).

Cloud: agent token **can** write stocks/apply/trades; GET trades still 401 for agent.

## Files

| File | Change |
|------|--------|
| `backend/main.py` | proxy helpers + all mutating handlers |
| `backend/cloud_agent.py` | `pull_now` |
| `backend/test_cloud_proxy.py` | **new** |
| `cloud/app/agent_auth.py` | `require_session_or_agent` |
| `cloud/app/main.py` | dual auth on write routes |
| `cloud/test_trades.py` / `test_writes.py` | agent-can-write |

## Notes for Task 8

- Frontend must send `version` from snapshot on every write (local injects if missing when cloud proxy runs, but UI should still pass it for cloud browser mode).
- Map 409 → Chinese toast + refresh.
- Local DELETE stock/cash now sends JSON body only on the **cloud** hop; local-only path still has no body.

---

## Fix round (review Important findings)

### Finding 1 — refresh must not advance version without holdings
- `_refresh_cache_after_cloud_write`: pull first; on failure call `_apply_cache_from_cloud_snapshot` (stocks/cash/targets + version → `portfolio.json` + `cloud_meta` together).
- No longer writes meta version alone.
- If neither pull nor snapshot apply works → **502** (do not return 200 with stale cache).

### Finding 2 — sync apply in-memory first
- `sync.apply_plan_to_data(data, …)` mutates a dict **without saving**.
- Cloud path: `deepcopy(load)` → apply_to_data → POST `/api/portfolio/apply` → refresh only on success.
- Cloud failure: local files untouched (no restore needed).
- Local SoT path still uses `apply_plan` → `portfolio.mutate`.

### Finding 3 — cloud-off regression
- `test_create_stock_does_not_call_cloud_write` asserts `_cloud_write` never called and stock lands in local JSON.

### Also
- `cloud/test_agent_auth.py` module docstring updated for dual-auth write matrix.

### Tests (fix)
```bat
cd backend && python -m unittest test_cloud_proxy test_cloud_agent test_trades test_trade_logic -v
:: 74 passed (incl. 18 cloud_proxy)
cd backend && python -m unittest test_portfolio.TestSync -v
:: sync still green after apply_plan_to_data extract
```
