# Cloud Trades + Portfolio SoT Implementation Plan

> **Status:** Tasks 1–10 implemented on `feat/cloud-trades-sot`（程式完成，**未**在此計畫中執行 Fly 部署）。Task 11 = 整合驗證／部署 checklist。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Postgres the sole source of truth for holdings and trades; enable full trade recording (and stock/cash/target writes) on the cloud browser while local App, when `cloud.enabled=true`, writes via cloud APIs and keeps JSON only as cache.

**Architecture:** Extract pure trade-apply logic into `backend/trade_logic.py` (no file/DB I/O). Cloud adapters load holdings from SQL into the same dict shape as `portfolio.load()`, call the pure function inside a DB transaction with `portfolio.version` optimistic locking, and persist. Local `trades.py` / portfolio mutate paths either stay on JSON (`cloud.enabled=false`) or HTTP-proxy to cloud then refresh cache (`cloud.enabled=true`). Agent stops overwriting stock/lot/cash from local; only pushes `market_state` + history and pulls portfolio+trades.

**Tech Stack:** FastAPI, SQLAlchemy async, Postgres (prod) / SQLite (tests), existing `portfolio.py` / `fees.py` / `brokers.py`, React frontend, local `cloud_agent.py` + `requests`.

**Spec:** `docs/superpowers/specs/2026-08-03-cloud-trades-sot-design.md`

## Global Constraints

- **No order placement** anywhere (cloud or local); UI copy stays 記錄, not 賣出-as-order.
- **No broker SDKs** in `cloud/requirements.txt` or cloud container.
- **`lot.cost` = raw fill price only** (fees never enter cost).
- **Sell must name a lot** (auto only if single lot); never guess multi-lot.
- **Delete trade never reverses holdings.**
- **Optimistic lock:** body `version` required on all mutating portfolio/trade-record endpoints; mismatch → **409** with readable Chinese detail; no auto-merge.
- **Trade date** comes from client; cloud must not use container `date.today()` as the trade calendar day without client input (empty client date may default only in pure logic the same way local does today).
- **Migration** inserts `trade` rows only; never re-run `record()` against holdings.
- **`portfolio.py` must not import trades / trade_logic** if that would expand cloud import graph unsafely; pure module may import `fees` + `brokers` only.
- **Import whitelist:** container shared modules remain limited; extend Dockerfile `COPY` + `cloud/test_snapshot.py` whitelist when adding `trade_logic.py`.
- **`cloud.enabled=false`:** local behavior identical to pre-feature JSON SoT.
- Verify: `cd backend && python -m unittest test_portfolio test_trades test_trade_logic test_cloud_agent -v` (as tests exist); `cd cloud && .venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes -v`; `npm run typecheck`.

---

## File map

| Path | Role |
|------|------|
| `backend/trade_logic.py` | **Create.** Pure parse/costs/preview_from_data/apply_to_data/summarize. |
| `backend/trades.py` | **Modify.** Thin JSONL + `portfolio.mutate` adapter calling `trade_logic`. |
| `backend/test_trade_logic.py` | **Create.** Pure-function tests (no filesystem portfolio). |
| `backend/test_trades.py` | **Modify.** Keep integration tests; still pass after refactor. |
| `cloud/app/models.py` | **Modify.** Add `Trade` ORM model. |
| `cloud/app/trade_store.py` | **Create.** Async list/preview/record/delete; version checks; map ORM ↔ dict. |
| `cloud/app/write_store.py` | **Create.** Stock/cash/targets mutations + optional sync-apply batch; version. |
| `cloud/app/main.py` | **Modify.** Session write routes; agent portfolio GET; `capabilities.edit=True`. |
| `cloud/app/snapshot.py` | **Modify.** `capabilities.edit: True`. |
| `cloud/app/agent_store.py` | **Modify.** `export_all` already exists; ensure pull shape + trades export/import; document state never writes holdings (state already market-only — verify). |
| `cloud/Dockerfile` | **Modify.** `COPY backend/trade_logic.py` into `/srv/shared/`. |
| `cloud/test_trades.py` | **Create.** API tests for trades + version. |
| `cloud/test_writes.py` | **Create.** Stock/cash/targets write + 409. |
| `cloud/test_snapshot.py` | **Modify.** Expect `edit: true`; whitelist `trade_logic`. |
| `backend/cloud_agent.py` | **Modify.** Periodic GET portfolio; write cache files. |
| `backend/main.py` | **Modify.** When cloud on, proxy trades + portfolio writes; else local. |
| `backend/settings.py` | **Check/modify** if helpers needed for cloud base URL/token from CFG. |
| `src/api.ts` | **Modify.** Send `version` on writes; map 409. |
| `src/App.tsx` / modals | **Modify.** Pass version; handle 409; remove cloud `hidePages` trades. |
| `src/types.ts` | **Modify.** Snapshot `version` usage if needed. |
| `docs` / `CLAUDE.md` / `README.md` | **Modify.** SoT + cloud trades after behavior lands. |
| migrate tool | **Modify** `backend/tools/cloud_migrate.py` (or agent import) for trades-only import. |

---

### Task 1: Pure trade logic module

**Files:**
- Create: `backend/trade_logic.py`
- Create: `backend/test_trade_logic.py`
- Modify: `backend/trades.py` (delegate; keep public API)
- Test: `backend/test_trade_logic.py`, `backend/test_trades.py`

**Interfaces:**
- Produces:
  - `class TradeError(ValueError)`
  - `parse(payload: dict) -> dict` — normalized fields (`side`, `symbol`, `shares`, `price`, `date`, `broker`, `note`, `lotId`, `name`, `market`, `fee`, `tax`)
  - `costs(parsed, fee_discount: float, min_fee: float) -> dict` — `amount`, `fee`, `tax`, `net`
  - `preview_from_data(data: dict, payload: dict, fee_discount, min_fee) -> dict` — same shape as current `preview()` output; **does not** call `portfolio.load()`
  - `apply_to_data(data: dict, payload: dict, fee_discount, min_fee, *, new_id) -> dict` where `new_id(prefix: str) -> str` is injected (local: `portfolio.new_id`; cloud: same style `trd-`/`lot-`/`stk-` generator)
    - Returns:
      ```python
      {
        "trade": { ... full trade row without requiring prior append ... },
        "lotClosed": bool,
        "stockRemoved": bool,
        "lostDividends": float,
      }
      ```
    - Mutates `data["stocks"]` in place (same semantics as current `record` apply).
  - `summarize(rows: list[dict], *, year: str | None = None) -> dict`
  - `filter_sort_trades(rows, limit=0, symbol="") -> list[dict]`

- Consumes: `fees`, `brokers` only. **No** `portfolio` import.

- [ ] **Step 1: Write failing pure tests** in `backend/test_trade_logic.py`

```python
import unittest
from trade_logic import TradeError, apply_to_data, preview_from_data

def _id(prefix: str) -> str:
    _id.n = getattr(_id, "n", 0) + 1
    return f"{prefix}-{_id.n}"

class TestApplyBuy(unittest.TestCase):
    def test_buy_cost_is_raw_price_not_including_fee(self):
        data = {"stocks": [], "cash": [], "targets": {"stock": 0, "cash": 0}}
        out = apply_to_data(
            data,
            {"side": "buy", "symbol": "2330", "shares": 1000, "price": 100, "date": "2026-08-01"},
            fee_discount=0.3,
            min_fee=20,
            new_id=_id,
        )
        lot = data["stocks"][0]["lots"][0]
        self.assertEqual(lot["cost"], 100.0)
        self.assertGreater(out["trade"]["fee"], 0)
        self.assertEqual(out["trade"]["side"], "buy")

class TestApplySell(unittest.TestCase):
    def test_ambiguous_lot_raises(self):
        data = {
            "stocks": [{
                "id": "stk-1", "symbol": "2330", "name": "TSMC", "market": "TSE",
                "dividends": 0, "lots": [
                    {"id": "lot-a", "shares": 1000, "cost": 90, "broker": "fubon", "note": ""},
                    {"id": "lot-b", "shares": 500, "cost": 95, "broker": "sinopac", "note": ""},
                ],
            }],
            "cash": [], "targets": {},
        }
        with self.assertRaises(TradeError):
            apply_to_data(
                data,
                {"side": "sell", "symbol": "2330", "shares": 100, "price": 100, "date": "2026-08-01"},
                1.0, 20, new_id=_id,
            )
```

Add parallel cases ported from `test_trades.py` for: sell deducts named lot only, sell whole lot removes it, sell all removes stock + lostDividends, preview does not mutate data.

- [ ] **Step 2: Run tests — expect fail** (module missing)

```bat
cd backend && python -m unittest test_trade_logic -v
```

Expected: `ModuleNotFoundError` or import errors.

- [ ] **Step 3: Implement `trade_logic.py`** by moving logic from `trades.py` (`_parse`, `_costs`, `_pick_lot`, apply body, summarize, preview-with-data-arg). Use injected `new_id`. `apply_to_data` builds the full `trade` dict (including `id` via `new_id("trd")`, `ts` via `time.time()`).

- [ ] **Step 4: Refactor `trades.py`** to call `trade_logic` and keep:

```python
def preview(...):
    return trade_logic.preview_from_data(portfolio.load(), payload, fee_discount, min_fee)

def record(...):
    # mutate holdings via portfolio.mutate + apply_to_data inside, then append JSONL
    # preserve "mutate holdings first, then append trade" local ordering
```

- [ ] **Step 5: Run both test modules**

```bat
cd backend && python -m unittest test_trade_logic test_trades -v
```

Expected: all OK.

- [ ] **Step 6: Commit**

```bash
git add backend/trade_logic.py backend/test_trade_logic.py backend/trades.py backend/test_trades.py
git commit -m "refactor: extract pure trade_logic for shared local/cloud use"
```

---

### Task 2: Cloud Trade model + list/delete (no holdings mutate yet)

**Files:**
- Modify: `cloud/app/models.py`
- Create: `cloud/app/trade_store.py` (list + delete + row mappers first)
- Modify: `cloud/app/main.py`
- Create: `cloud/test_trades.py`
- Modify: `cloud/Dockerfile` only if needed later for trade_logic (Task 3)

**Interfaces:**
- Produces ORM `Trade` matching spec columns (`id`, `user_id`, `ts`, `date`, `side`, `symbol`, `name`, `shares`, `price`, `amount`, `fee`, `tax`, `net`, `broker`, `note`, `stock_id`, `lot_id`, `cost_basis`, `realized`).
- API camelCase via mapper `trade_to_dict(row) -> dict` matching frontend `Trade` in `src/types.ts`.

- [ ] **Step 1: Failing test — list empty, delete 404**

```python
# cloud/test_trades.py pattern like test_snapshot
def test_list_trades_requires_login(self):
    self.assertEqual(self.client.get("/api/trades").status_code, 401)

def test_list_trades_empty(self):
    self.login()
    body = self.client.get("/api/trades").json()
    self.assertEqual(body["trades"], [])
    self.assertEqual(body["summary"]["count"], 0)

def test_delete_missing_is_404(self):
    self.login()
    self.assertEqual(self.client.delete("/api/trades/trd-nope").status_code, 404)
```

- [ ] **Step 2: Run — expect fail** (404 on list route or 401-only)

```bat
cd cloud && .venv\Scripts\python -m unittest test_trades -v
```

- [ ] **Step 3: Add model + list/delete endpoints**

```python
# models.py
class Trade(Base):
    __tablename__ = "trade"
    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), index=True)
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    date: Mapped[date] = mapped_column(sa.Date, nullable=False)
    side: Mapped[str] = mapped_column(sa.Text, nullable=False)
    # ... remaining columns per spec; Numeric(18,4) for money fields
```

```python
# main.py
@app.get("/api/trades")
async def list_trades(..., user=Depends(auth.require_user), session=Depends(db.get_session)):
    return await trade_store.load(session, user.id, limit=limit, symbol=symbol)

@app.delete("/api/trades/{trade_id}")
async def remove_trade(...):
    # delete row only; no version bump
```

Use `create_all` already in lifespan — new table appears in tests via `reset_db`.

- [ ] **Step 4: Tests pass**

```bat
cd cloud && .venv\Scripts\python -m unittest test_trades -v
```

- [ ] **Step 5: Commit**

```bash
git add cloud/app/models.py cloud/app/trade_store.py cloud/app/main.py cloud/test_trades.py
git commit -m "feat(cloud): trade table plus list and delete endpoints"
```

---

### Task 3: Cloud preview + record (mutate holdings + version)

**Files:**
- Modify: `cloud/Dockerfile` — COPY `trade_logic.py`
- Modify: `cloud/test_snapshot.py` — whitelist includes `trade_logic`
- Modify: `cloud/app/trade_store.py` — `preview`, `record`
- Modify: `cloud/app/main.py` — POST routes
- Modify: `cloud/app/snapshot.py` — `edit: True`
- Modify: `cloud/test_trades.py`

**Interfaces:**
- Consumes: `trade_logic.apply_to_data`, `trade_logic.preview_from_data`, `snapshot.load_data`, `snapshot.build` (or equivalent).
- `record(session, user_id, body) -> snapshot dict`:
  1. Load portfolio row; `if body["version"] != row.version: raise Conflict`
  2. `data = await snapshot.load_data(session, user_id)`
  3. `outcome = trade_logic.apply_to_data(data, body, fee_discount, min_fee, new_id=...)`
  4. Persist stocks/lots from `data` (replace strategy: update existing stocks/lots to match dict — reuse patterns from `agent_store.import_all` carefully, or write focused upsert of affected symbols only).
  5. Insert `Trade` from `outcome["trade"]`
  6. `row.version += 1`
  7. `await session.commit()`
  8. Return `await snapshot.build(...)` plus `tradeResult` and new `version`

Fee params: from `market_state.envelope["fees"]` if present else defaults `discount=1.0`, `minFee=20`.

- [ ] **Step 1: Failing tests**

```python
def test_record_buy_requires_version(self):
    self.login()
    # seed holdings via agent import if needed
    r = self.client.post("/api/trades", json={
        "side": "buy", "symbol": "2330", "shares": 1000, "price": 100, "date": "2026-08-01",
    })
    self.assertIn(r.status_code, (400, 422))

def test_record_buy_bumps_version_and_lists(self):
    self.login()
    # ensure portfolio version 1 exists (import empty or example)
    ver = self.client.get("/api/snapshot").json()["version"]
    r = self.client.post("/api/trades", json={
        "version": ver, "side": "buy", "symbol": "0050", "shares": 1000,
        "price": 100, "date": "2026-08-01", "name": "元大台灣50",
    })
    self.assertEqual(r.status_code, 200, r.text)
    body = r.json()
    self.assertEqual(body["version"], ver + 1)
    self.assertEqual(body["tradeResult"]["trade"]["side"], "buy")
    # lot cost is raw price
    stock = next(s for s in body["stocks"] if s["symbol"] == "0050")
    self.assertEqual(stock["lots"][-1]["cost"], 100)

def test_record_version_conflict_409(self):
    self.login()
    r = self.client.post("/api/trades", json={
        "version": 999999, "side": "buy", "symbol": "2330", "shares": 1, "price": 1, "date": "2026-08-01",
    })
    self.assertEqual(r.status_code, 409)

def test_preview_does_not_write(self):
    self.login()
    before = self.client.get("/api/trades").json()["summary"]["count"]
    self.client.post("/api/trades/preview", json={
        "side": "buy", "symbol": "2330", "shares": 1000, "price": 100, "date": "2026-08-01",
    })
    after = self.client.get("/api/trades").json()["summary"]["count"]
    self.assertEqual(before, after)

def test_delete_does_not_revert_holdings(self):
    # record buy, note shares, delete trade, shares unchanged
    ...
```

- [ ] **Step 2: Run — fail**

- [ ] **Step 3: Implement record/preview + Dockerfile COPY**

```dockerfile
COPY backend/portfolio.py backend/fees.py backend/brokers.py backend/trade_logic.py /srv/shared/
```

Update whitelist assertion in `test_snapshot.py` to allow `trade_logic` as a fourth shared module (and only those).

Set `capabilities.edit` to `True` in `snapshot.py`.

- [ ] **Step 4: Tests pass** including `test_snapshot` (edit true)

```bat
cd cloud && .venv\Scripts\python -m unittest test_trades test_snapshot -v
```

- [ ] **Step 5: Commit**

```bash
git add backend/trade_logic.py cloud/Dockerfile cloud/app/trade_store.py cloud/app/main.py cloud/app/snapshot.py cloud/test_trades.py cloud/test_snapshot.py
git commit -m "feat(cloud): record and preview trades with version lock"
```

---

### Task 4: Cloud stock / cash / targets write APIs

**Files:**
- Create: `cloud/app/write_store.py`
- Modify: `cloud/app/main.py`
- Create: `cloud/test_writes.py`

**Interfaces:**
- Mirror local routes from `backend/main.py` (stocks POST/PUT/DELETE, cash POST/PUT/DELETE, targets POST).
- Every mutation: require `version` in body; 409 on mismatch; bump version; return full snapshot (same as local write endpoints returning `_snapshot()`).
- Reuse `portfolio.normalize_stock` / normalize helpers if available without pulling non-shared modules — prefer calling functions already in `portfolio.py`.

- [ ] **Step 1: Failing tests** for create stock, update, delete, targets, 409

```python
def test_create_stock_with_version(self):
    self.login()
    ver = self.client.get("/api/snapshot").json()["version"]
    r = self.client.post("/api/stocks", json={
        "version": ver,
        "symbol": "2330", "name": "台積電", "market": "TSE",
        "lots": [{"shares": 1000, "cost": 500, "broker": "fubon"}],
    })
    self.assertEqual(r.status_code, 200)
    self.assertEqual(r.json()["version"], ver + 1)
```

- [ ] **Step 2: Implement write_store + routes**

- [ ] **Step 3: Tests pass**

```bat
cd cloud && .venv\Scripts\python -m unittest test_writes -v
```

- [ ] **Step 4: Commit**

```bash
git add cloud/app/write_store.py cloud/app/main.py cloud/test_writes.py
git commit -m "feat(cloud): portfolio write APIs with optimistic locking"
```

---

### Task 5: Optional sync-apply batch endpoint

**Files:**
- Modify: `cloud/app/write_store.py`, `cloud/app/main.py`
- Modify: `cloud/test_writes.py`
- Later local: `backend/main.py` sync apply branch

**Interfaces:**
- `POST /api/sync/{provider}/apply` on **cloud** is wrong name if no broker — better:

```http
POST /api/portfolio/apply
{ "version": N, "stocks": [ ... full stocks array after plan ... ] }
```

or structured ops from local `apply_plan` result. Prefer: body contains the **post-apply holdings dict** (stocks + optional cash) + version; cloud replaces holdings in one transaction (like import without prune of unrelated cash if not sent).

Spec intent: local still runs `sync.build_plan` / computes new lots; **persist** happens on cloud.

- [ ] **Step 1: Test** apply replaces lots for given symbols in one version bump

- [ ] **Step 2: Implement** `write_store.replace_holdings(session, user_id, version, data)`

- [ ] **Step 3: Commit**

```bash
git commit -m "feat(cloud): portfolio apply endpoint for broker sync results"
```

---

### Task 6: Agent pull + stop treating local as holdings publisher

**Files:**
- Modify: `cloud/app/agent_store.py` — `export_all` include `version` + `trades` list
- Modify: `cloud/app/main.py` — `GET /api/agent/portfolio` (alias of export + trades + version)
- Modify: `backend/cloud_agent.py` — GET pull, write `portfolio.json` + `trades.jsonl`
- Modify: `backend/test_cloud_agent.py` if present / create minimal tests with mocked HTTP
- Verify: `POST /api/agent/state` path never writes Stock/Lot (read `push_state` — should only touch MarketState)

**Interfaces:**
- `GET /api/agent/portfolio` → `{ "portfolio": { stocks, cash, targets }, "version": N, "trades": [ ... ] }`
- Local agent after pull:
  - `portfolio.save`-equivalent write to `data/portfolio.json` (use `portfolio.save` carefully — may bump backups OK)
  - rewrite `trades.jsonl` from list

- [ ] **Step 1: Cloud test** agent token can GET portfolio; session cannot (mirror matrix)

```python
def test_agent_portfolio_export_shape(self):
    r = self.client.get("/api/agent/portfolio", headers=AUTH)
    self.assertEqual(r.status_code, 200)
    body = r.json()
    self.assertIn("version", body)
    self.assertIn("portfolio", body)
    self.assertIn("trades", body)
```

- [ ] **Step 2: Implement GET + agent pull loop** (interval: e.g. with heartbeat / every N cycles)

- [ ] **Step 3: Document in agent comments** that holdings push via state is forbidden

- [ ] **Step 4: Commit**

```bash
git commit -m "feat: agent pulls portfolio and trades cache from cloud SoT"
```

---

### Task 7: Local write proxy when cloud enabled

**Files:**
- Modify: `backend/main.py` — trades + stock/cash/targets + sync apply
- Modify: `backend/settings.py` / CFG if needed (`cloud_enabled`, `cloud_base_url`, `cloud_agent_token`)
- Modify: `backend/trades.py` optional thin check — prefer proxy only at HTTP layer in `main.py`

**Interfaces:**
- Helper:

```python
def _cloud_write(path: str, method: str, body: dict | None) -> dict:
    # Authorization: Bearer agent token
    # raise HTTPException 409/400 mapping detail
```

- When `CFG.cloud_enabled` and token/base present:
  - `POST /api/trades` local → cloud `POST /api/trades` with version from last pull/cache
  - On success, refresh local cache from response snapshot + pull trades list
- When disabled: existing local handlers unchanged

**Version source for local UI:** local snapshot must expose cloud `version`. After pull, store version in portfolio file sidecar or inject in `_snapshot()` from a small `data/cloud_meta.json` `{ "version": N }` written by agent pull.

- [ ] **Step 1: Define `cloud_meta.json`** write on pull; `_snapshot()` sets `result["version"] = meta["version"]`

- [ ] **Step 2: Proxy trade create/delete/preview** (preview can stay local with trade_logic + portfolio.load for latency, fees from CFG — acceptable; record/delete must proxy)

- [ ] **Step 3: Proxy stock/cash/targets writes**

- [ ] **Step 4: Proxy sync apply** to `POST /api/portfolio/apply`

- [ ] **Step 5: Manual/unit test** with mocked requests or cloud TestClient if runnable

- [ ] **Step 6: Commit**

```bash
git commit -m "feat: local backend proxies portfolio writes to cloud when enabled"
```

---

### Task 8: Frontend version, 409, restore cloud trades UI

**Files:**
- Modify: `src/api.ts`
- Modify: `src/App.tsx`
- Modify: `src/components/TradeModal.tsx` (pass version)
- Modify: stock/cash/targets modals similarly
- Modify: `src/components/Sidebar.tsx` — keep hidePages API but App passes `[]` always or only hide nothing for trades
- Modify: `src/types.ts` if needed

**Interfaces:**
- All write helpers include `version: snap.version` from current snapshot.
- On 409:

```typescript
if (res.status === 409) throw new ConflictError(detail);
```

App catches ConflictError → alert Chinese message + `pull()` refresh.

- [ ] **Step 1: Remove trades hide for `!canEdit`** — with edit true on cloud, trades show; keep graceful message only if 404 for old servers

- [ ] **Step 2: Wire version into createTrade and stock/cash saves**

- [ ] **Step 3: `npm run typecheck`**

- [ ] **Step 4: Commit**

```bash
git commit -m "feat(ui): send portfolio version on writes and handle 409"
```

---

### Task 9: Trades migration (import only rows)

**Files:**
- Modify: `cloud/app/agent_store.py` — `import_all` accepts optional `trades: []`
- Modify: `backend/tools/cloud_migrate.py` (path: find actual tool) to send trades.jsonl
- Modify: `cloud/test_import.py`

**Rules:**
- Upsert by trade `id`
- **Do not** call `apply_to_data`
- Do not bump version per trade during bulk import (single optional version set from portfolio import only)

- [ ] **Step 1: Test** import two trades twice → still two rows, holdings unchanged

- [ ] **Step 2: Implement**

- [ ] **Step 3: Commit**

```bash
git commit -m "feat(cloud): idempotent trades import without re-applying holdings"
```

---

### Task 10: Docs, CLAUDE.md, deploy notes

**Files:**
- Modify: `CLAUDE.md` — cloud SoT, trades on cloud, agent pull, version
- Modify: `README.md` — cloud can record trades when logged in
- Modify: `docs/cloud-stage-2-4-plan.md` or short pointer in design doc status → implemented
- Spec status line → 實作中／完成

- [x] **Step 1: Update docs** accurately (no claim of stage 6 job queue)

- [x] **Step 2: Commit**

```bash
git commit -m "docs: cloud SoT and remote trade recording"
```

---

### Task 11: Integration verification checklist

Not a code task — run before calling done:

- [ ] `cd backend && python -m unittest test_portfolio test_trades test_trade_logic -v`
- [ ] `cd cloud && .venv\Scripts\python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes -v`
- [ ] `npm run typecheck`
- [ ] Deploy cloud: `fly deploy --config cloud/fly.toml .` (with user approval)
- [ ] Migrate trades once from desktop machine
- [ ] Manual: browser record buy → shares change; delete trade → shares unchanged
- [ ] Manual: local cloud on → pull sees trade; second device 409 if stale version

---

## Spec coverage (self-review)

| Spec section | Task |
|--------------|------|
| Pure trade rules / shared logic | 1 |
| `trade` table | 2 |
| list/preview/record/delete API | 2–3 |
| version on POST trades; DELETE no bump | 3 |
| stock/cash/targets writes + 409 | 4 |
| sync apply via cloud | 5, 7 |
| agent pull; no holdings overwrite via state | 6 |
| local proxy when cloud on | 7 |
| frontend version/409; trades UI on cloud | 8 |
| migrate trades rows only | 9 |
| docs | 10 |
| success criteria | 11 |
| `cloud.enabled=false` unchanged | 7 (branch), 1 (local path) |
| no broker SDK on cloud | Dockerfile whitelist tasks 1–3 |

## Placeholder / consistency scan

- Function names locked: `apply_to_data`, `preview_from_data`, `TradeError`, `POST /api/portfolio/apply`, `GET /api/agent/portfolio`, `cloud_meta.json` version.
- No TBD steps remain; fee source = envelope fees with defaults.

---
