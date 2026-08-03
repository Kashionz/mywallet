# Task 6 Report: Agent pull + stop treating local as holdings publisher

**Status:** Complete  
**Branch:** `feat/cloud-trades-sot`  
**Commit:** `858c477` — `feat: agent pulls portfolio and trades cache from cloud SoT`

## What shipped

### Cloud API

| Method | Path | Auth | Notes |
|--------|------|------|--------|
| GET | `/api/agent/portfolio` | agent token | `{ portfolio: {stocks,cash,targets}, version, trades }` |
| GET | `/api/agent/export` | agent token | still flat migrate shape; now also includes `version` + `trades` |

- `export_all` loads trades via `trade_store.load` (camelCase list).
- `export_portfolio_pull` wraps stocks/cash/targets under `portfolio` for local cache shape.
- Session cookie → 401 on agent routes (matrix extended).

### `push_state` verification

**Already market-only** (no code path change needed for safety):

- Writes only `MarketState`: `quotes`, `envelope`, `ts`, `agent_seen_at`.
- Does not touch Stock / Lot / CashAccount / Portfolio / Trade.
- Docstring updated: holdings in state payload are ignored; SoT is cloud write APIs + agent pull.

Test: `test_state_never_writes_stock_rows` posts dirty state with fake stocks/portfolio keys → stock count stays 0.

### Local agent (`backend/cloud_agent.py`)

| Behavior | Detail |
|----------|--------|
| Pull on start | Immediate `GET /api/agent/portfolio` before first wait |
| Pull every cycle | After heartbeat or state/history push (`PULL_EVERY_N_CYCLES = 1`) |
| Cache writes | `portfolio.save` → `portfolio.json`; `trades.replace_all` → rewrite `trades.jsonl`; `cloud_meta.json` `{version}` |
| Push still | Only `quotes` + `envelope` + `ts` (and optional history points) |
| Docs | Module + `offer` / `_push` comments: **holdings push via state is forbidden** |

### `trades.replace_all`

Public helper for SoT cache rewrite (full replace, not append).

## Tests

```bat
cd backend && python -m unittest test_cloud_agent -v
:: 22 passed

cd cloud && .venv\Scripts\python -m unittest test_agent_auth test_import test_trades test_writes test_snapshot -v
:: agent_auth+import 46; trades+writes+snapshot 65 — all OK
```

New coverage:
- Cloud: portfolio export shape; after import; session 401; state never writes stocks
- Backend: apply writes portfolio/trades/meta; rewrite not append; `_get` path; bad shape; state payload has no holdings

## Files

| File | Change |
|------|--------|
| `cloud/app/agent_store.py` | `export_all` +trades; `export_portfolio_pull`; `push_state` docs |
| `cloud/app/main.py` | `GET /api/agent/portfolio` |
| `cloud/test_agent_auth.py` | portfolio pull + matrix + state-not-holdings |
| `backend/cloud_agent.py` | pull loop, cache apply, GET helper, docs |
| `backend/trades.py` | `replace_all` |
| `backend/test_cloud_agent.py` | pull cache tests; lifecycle mocks pull |
| `.gitignore` | `backend/data/cloud_meta.json` |

## Notes for Task 7

- `data/cloud_meta.json` is written on every successful pull — inject `result["version"]` from it in `_snapshot()`.
- Local write proxy should use that version; after successful cloud write, either re-pull or update cache from response + bump meta.
- `export` now has extra `trades` key; `cloud_migrate.diff` only compares stocks/cash/targets so migrate `--check` stays valid.
