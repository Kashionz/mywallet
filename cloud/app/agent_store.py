"""agent 推上來的東西怎麼寫進資料庫。

兩條規則貫穿這個檔案：

**一、不用 `ON CONFLICT`。** 統一「一次 SELECT 撈回既有的鍵 → 在 Python 裡分
成新增與更新 → 寫回」。SQLAlchemy 的 upsert 沒有方言中立寫法，
`postgresql.insert().on_conflict_do_update()` 在 SQLite 上直接炸，寫成
`if dialect == "postgresql"` 的分支就會變成**測試永遠只走 SQLite 那半邊，
Postgres 那半邊第一次執行是在正式環境**。

這裡也沒有併發要解 —— 單一使用者、agent 是唯一寫入者、遷移是手動跑的一次性
動作。階段 5 開放遠端寫入後擋衝突的是 `portfolio.version` 樂觀鎖，也不是 upsert。

**二、時間一律由本機決定。** 見 `models.py` 的 `HistoryPoint.date` 註解。
這個檔案裡的 `_parse_dt` 會拒絕不帶時區的字串，就是那條防線的實作。
"""

from __future__ import annotations

from datetime import date as date_cls
from datetime import datetime, timezone
from typing import Any

import portfolio  # /srv/shared/portfolio.py，與本機同一份
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from .models import (
    CashAccount,
    Dividend,
    FxTransfer,
    HistoryPoint,
    Liability,
    Lot,
    MarketState,
    Portfolio,
    Repayment,
    Stock,
    Trade,
)

# 本機 history.py 的 FIELDS 是 camelCase（因為它從 snapshot 的 totals 取值），
# 資料表是 snake_case。這張表是兩邊唯一的對應處。
HISTORY_FIELDS: dict[str, str] = {
    "total": "total",
    "stockMarketValue": "stock_market_value",
    "stockCostValue": "stock_cost_value",
    "cashTwd": "cash_twd",
    "unrealized": "unrealized",
    "netUnrealized": "net_unrealized",
    "dividends": "dividends",
    # 負債與淨資產。舊的列沒有這兩欄，讀回來是 None —— **不要補 0**。
    "liabilities": "liabilities",
    "netWorth": "net_worth",
}


class PayloadError(ValueError):
    """payload 有問題。呼叫端轉成 400，訊息直接給使用者看。"""


# ── 型別轉換 ─────────────────────────────────────────────────────────────


def _parse_dt(raw: Any) -> datetime | None:
    """把 agent 送來的時間轉成帶時區的 datetime。

    接受 epoch 秒數（絕對時間，沒有時區歧義）與帶時區的 ISO 字串。
    **不帶時區的字串一律拒絕** —— Postgres 會把它當成 UTC 存進去，顯示出來
    早 8 小時，而且不會有任何錯誤訊息。
    """
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        raise PayloadError("時間欄位的型別不對")
    if isinstance(raw, (int, float)):
        return datetime.fromtimestamp(float(raw), tz=timezone.utc)

    text = str(raw).strip()
    if text.endswith("Z") or text.endswith("z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        raise PayloadError(f"看不懂的時間格式：{raw}")
    if parsed.tzinfo is None:
        raise PayloadError(f"時間必須帶時區：{raw}")
    return parsed


def _parse_date(raw: Any) -> date_cls:
    """歷史紀錄的日期。**必填，不補預設值。**

    這裡不寫 `or date.today()` 是刻意的 —— 那個看似無害的預設值就是
    「早上 08:00 前蓋掉前一天」那個 bug 的入口。寧可整包 400 退回。
    """
    if not raw:
        raise PayloadError("歷史紀錄缺少 date，雲端不會自己補")
    try:
        return date_cls.fromisoformat(str(raw).strip())
    except ValueError:
        raise PayloadError(f"看不懂的日期：{raw}")


def _num(raw: Any) -> float | None:
    if raw is None or raw == "":
        return None
    try:
        return float(raw)
    except (TypeError, ValueError):
        return None


# ── 行情快照 ─────────────────────────────────────────────────────────────


async def _state_row(session: AsyncSession, user_id: int) -> MarketState:
    row = await session.get(MarketState, user_id)
    if row is None:
        row = MarketState(user_id=user_id, quotes={}, envelope={})
        session.add(row)
    return row


async def touch_heartbeat(session: AsyncSession, user_id: int) -> datetime:
    """心跳：只更新 `agent_seen_at`，什麼都不碰。

    刻意不順便帶 `activeProvider` 進來。那個值已經在 `envelope["connection"]`
    裡，讓心跳也寫一份等於同一個事實有兩個來源，而它們會不一致（心跳每 30 秒，
    envelope 只在 App 視窗開著時更新）。

    心跳只回答一個問題：**那台電腦還活著嗎。** 報價多舊是另一個問題，由 `ts`
    回答；數字是不是成本價估算是第三個問題，由 `envelope` 回答。三個分開。
    """
    row = await _state_row(session, user_id)
    now = datetime.now(timezone.utc)
    row.agent_seen_at = now
    await session.commit()
    return now


async def push_state(session: AsyncSession, user_id: int, payload: dict[str, Any]) -> None:
    """整批替換報價與 envelope。推送同時也算一次心跳。

    **只寫 `MarketState`（quotes / envelope / ts / agent_seen_at）。**
    絕不碰 Stock / Lot / CashAccount / Portfolio / Trade —— 持倉的 SoT 是雲端
    寫入 API 與交易紀錄，本機 agent 只靠 `GET /api/agent/portfolio` 拉快取。
    舊版若仍在 state payload 裡塞 holdings，這裡會默默忽略，避免空窗把雲端
    交易結果蓋掉。
    """
    quotes = payload.get("quotes")
    envelope = payload.get("envelope")
    if not isinstance(quotes, dict) or not isinstance(envelope, dict):
        raise PayloadError("quotes 與 envelope 都必須是物件")

    row = await _state_row(session, user_id)
    row.quotes = quotes
    row.envelope = envelope
    row.ts = _parse_dt(payload.get("ts")) or datetime.now(timezone.utc)
    row.agent_seen_at = datetime.now(timezone.utc)
    await session.commit()


# ── 歷史 ─────────────────────────────────────────────────────────────────


async def push_history(
    session: AsyncSession, user_id: int, points: list[dict[str, Any]]
) -> dict[str, int]:
    result = await _write_history(session, user_id, points)
    await session.commit()
    return result


async def _write_history(
    session: AsyncSession, user_id: int, points: list[dict[str, Any]]
) -> dict[str, int]:
    """寫入每日淨值。同一天已有紀錄就覆蓋（本機也是保留當天最後一筆）。

    一次 SELECT 撈回這個使用者所有既有的日期，再在 Python 裡分流 —— 兩千筆
    是一次查詢加一次 flush，不是兩千次來回。

    不 commit，讓匯入可以把持倉與歷史放在同一個交易裡。
    """
    if not isinstance(points, list):
        raise PayloadError("points 必須是陣列")

    existing: dict[date_cls, HistoryPoint] = {
        row.date: row
        for row in (
            await session.execute(select(HistoryPoint).where(HistoryPoint.user_id == user_id))
        )
        .scalars()
        .all()
    }

    created = 0
    updated = 0
    for item in points:
        if not isinstance(item, dict):
            raise PayloadError("points 的每一筆都必須是物件")

        day = _parse_date(item.get("date"))
        row = existing.get(day)
        if row is None:
            row = HistoryPoint(user_id=user_id, date=day)
            session.add(row)
            existing[day] = row
            created += 1
        else:
            updated += 1

        row.ts = _parse_dt(item.get("ts"))
        row.source = str(item.get("source") or "")
        for camel, column in HISTORY_FIELDS.items():
            setattr(row, column, _num(item.get(camel)))

    await session.flush()
    return {"created": created, "updated": updated}


async def _write_trades(
    session: AsyncSession, user_id: int, trades: list[dict[str, Any]]
) -> dict[str, int]:
    """遷移用：依 trade `id` upsert 交易列。

    **只寫 `trade` 表，不呼叫 `apply_to_data`、不改持倉、不 bump version。**
    本機 `trades.jsonl` 是已套用過持倉的流水帳；雲端持倉由同次 import 的
    `portfolio` 搬進來，再對交易列重套 apply 會把股數算兩次。

    與 history 相同：一次 SELECT 既有列，Python 裡分流新增／更新；不 prune
    （刪除走 session 端 DELETE，不跟 bulk import 共用）。
    """
    if not isinstance(trades, list):
        raise PayloadError("trades 必須是陣列")

    existing: dict[str, Trade] = {
        row.id: row
        for row in (
            await session.execute(select(Trade).where(Trade.user_id == user_id))
        )
        .scalars()
        .all()
    }

    created = 0
    updated = 0
    for item in trades:
        if not isinstance(item, dict):
            raise PayloadError("trades 的每一筆都必須是物件")
        tid = str(item.get("id") or "").strip()
        if not tid:
            raise PayloadError("每一筆交易都要有 id")

        day_raw = item.get("date")
        if not day_raw:
            raise PayloadError(f"交易 {tid} 缺少 date")
        try:
            day = date_cls.fromisoformat(str(day_raw).strip())
        except ValueError:
            raise PayloadError(f"交易 {tid} 的 date 看不懂：{day_raw}")

        ts_raw = item.get("ts")
        if isinstance(ts_raw, (int, float)) and not isinstance(ts_raw, bool):
            ts = datetime.fromtimestamp(float(ts_raw), tz=timezone.utc)
        else:
            # jsonl 幾乎都有 epoch ts；缺了就用交易日 UTC 午夜，不要用 now()
            # （重跑 import 會被當成「更新」且時間漂移）
            ts = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)

        row = existing.get(tid)
        if row is None:
            row = Trade(
                id=tid,
                user_id=user_id,
                ts=ts,
                date=day,
                side="",
                symbol="",
                shares=0,
                price=0,
                amount=0,
                net=0,
            )
            session.add(row)
            existing[tid] = row
            created += 1
        else:
            updated += 1

        row.ts = ts
        row.date = day
        row.side = str(item.get("side") or "")
        row.symbol = str(item.get("symbol") or "")
        row.name = str(item.get("name") or "")
        row.shares = _num(item.get("shares")) or 0.0
        row.price = _num(item.get("price")) or 0.0
        row.amount = _num(item.get("amount")) or 0.0
        row.fee = _num(item.get("fee")) or 0.0
        row.tax = _num(item.get("tax")) or 0.0
        row.net = _num(item.get("net")) or 0.0
        row.broker = str(item.get("broker") or "")
        row.note = str(item.get("note") or "")
        row.stock_id = str(item.get("stockId") or "")
        row.lot_id = str(item.get("lotId") or "")
        row.cash_id = str(item.get("cashId") or "")
        row.dca = bool(item.get("dca"))
        cb = item.get("costBasis")
        row.cost_basis = _num(cb) if cb is not None and cb != "" else None
        rz = item.get("realized")
        row.realized = _num(rz) if rz is not None and rz != "" else None

    await session.flush()
    return {"created": created, "updated": updated}


async def _write_repayments(
    session: AsyncSession, user_id: int, repayments: list[dict[str, Any]]
) -> dict[str, int]:
    """遷移用：依 repayment `id` upsert。不 re-apply 負債／現金。"""
    if not isinstance(repayments, list):
        raise PayloadError("repayments 必須是陣列")

    existing: dict[str, Repayment] = {
        row.id: row
        for row in (
            await session.execute(select(Repayment).where(Repayment.user_id == user_id))
        )
        .scalars()
        .all()
    }

    created = 0
    updated = 0
    for item in repayments:
        if not isinstance(item, dict):
            raise PayloadError("repayments 的每一筆都必須是物件")
        rid = str(item.get("id") or "").strip()
        if not rid:
            raise PayloadError("每一筆還款都要有 id")

        day_raw = item.get("date")
        if not day_raw:
            raise PayloadError(f"還款 {rid} 缺少 date")
        try:
            day = date_cls.fromisoformat(str(day_raw).strip())
        except ValueError:
            raise PayloadError(f"還款 {rid} 的 date 看不懂：{day_raw}")

        ts_raw = item.get("ts")
        if isinstance(ts_raw, (int, float)) and not isinstance(ts_raw, bool):
            ts = datetime.fromtimestamp(float(ts_raw), tz=timezone.utc)
        else:
            ts = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)

        row = existing.get(rid)
        if row is None:
            row = Repayment(
                id=rid,
                user_id=user_id,
                ts=ts,
                date=day,
                amount=0,
                principal=0,
            )
            session.add(row)
            existing[rid] = row
            created += 1
        else:
            updated += 1

        row.ts = ts
        row.date = day
        row.liability_id = str(item.get("liabilityId") or "")
        row.liability_name = str(item.get("liabilityName") or "")
        row.cash_id = str(item.get("cashId") or "")
        row.cash_institution = str(item.get("cashInstitution") or "")
        row.currency = str(item.get("currency") or "TWD")
        row.amount = _num(item.get("amount")) or 0.0
        row.interest = _num(item.get("interest")) or 0.0
        row.principal = _num(item.get("principal")) or 0.0
        row.note = str(item.get("note") or "")

    await session.flush()
    return {"created": created, "updated": updated}


async def _write_dividends(
    session: AsyncSession, user_id: int, dividends: list[dict[str, Any]]
) -> dict[str, int]:
    """遷移用：依 dividend `id` upsert。不 re-apply 現金與累計股息。"""
    if not isinstance(dividends, list):
        raise PayloadError("dividends 必須是陣列")

    existing: dict[str, Dividend] = {
        r.id: r
        for r in (
            await session.execute(select(Dividend).where(Dividend.user_id == user_id))
        )
        .scalars()
        .all()
    }
    created = updated = 0
    for item in dividends:
        if not isinstance(item, dict):
            raise PayloadError("dividends 的每一筆都必須是物件")
        did = str(item.get("id") or "").strip()
        if not did:
            raise PayloadError("每一筆股息都要有 id")
        day_raw = item.get("date")
        if not day_raw:
            raise PayloadError(f"股息 {did} 缺少 date")
        try:
            day = date_cls.fromisoformat(str(day_raw).strip())
        except ValueError as exc:
            raise PayloadError(f"股息 {did} 的 date 看不懂：{day_raw}") from exc
        ts_raw = item.get("ts")
        if isinstance(ts_raw, (int, float)) and not isinstance(ts_raw, bool):
            ts = datetime.fromtimestamp(float(ts_raw), tz=timezone.utc)
        else:
            ts = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)

        div_row = existing.get(did)
        if div_row is None:
            div_row = Dividend(id=did, user_id=user_id, ts=ts, date=day, amount=0)
            session.add(div_row)
            existing[did] = div_row
            created += 1
        else:
            updated += 1
        div_row.ts = ts
        div_row.date = day
        div_row.stock_id = str(item.get("stockId") or "")
        div_row.symbol = str(item.get("symbol") or "")
        div_row.name = str(item.get("name") or "")
        div_row.cash_id = str(item.get("cashId") or "")
        div_row.cash_institution = str(item.get("cashInstitution") or "")
        div_row.amount = _num(item.get("amount")) or 0.0
        div_row.note = str(item.get("note") or "")

    await session.flush()
    return {"created": created, "updated": updated}


async def _write_fx_transfers(
    session: AsyncSession, user_id: int, transfers: list[dict[str, Any]]
) -> dict[str, int]:
    """遷移用：依 fx transfer `id` upsert。不 re-apply 現金餘額。"""
    if not isinstance(transfers, list):
        raise PayloadError("fxTransfers 必須是陣列")

    existing: dict[str, FxTransfer] = {
        r.id: r
        for r in (
            await session.execute(select(FxTransfer).where(FxTransfer.user_id == user_id))
        )
        .scalars()
        .all()
    }
    created = updated = 0
    for item in transfers:
        if not isinstance(item, dict):
            raise PayloadError("fxTransfers 的每一筆都必須是物件")
        fid = str(item.get("id") or "").strip()
        if not fid:
            raise PayloadError("每一筆換匯都要有 id")
        day_raw = item.get("date")
        if not day_raw:
            raise PayloadError(f"換匯 {fid} 缺少 date")
        try:
            day = date_cls.fromisoformat(str(day_raw).strip())
        except ValueError as exc:
            raise PayloadError(f"換匯 {fid} 的 date 看不懂：{day_raw}") from exc
        ts_raw = item.get("ts")
        if isinstance(ts_raw, (int, float)) and not isinstance(ts_raw, bool):
            ts = datetime.fromtimestamp(float(ts_raw), tz=timezone.utc)
        else:
            ts = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)

        fx_row = existing.get(fid)
        if fx_row is None:
            fx_row = FxTransfer(
                id=fid,
                user_id=user_id,
                ts=ts,
                date=day,
                from_amount=0,
                to_amount=0,
                rate=0,
                is_fx=False,
            )
            session.add(fx_row)
            existing[fid] = fx_row
            created += 1
        else:
            updated += 1
        fx_row.ts = ts
        fx_row.date = day
        fx_row.from_cash_id = str(item.get("fromCashId") or "")
        fx_row.to_cash_id = str(item.get("toCashId") or "")
        fx_row.from_institution = str(item.get("fromInstitution") or "")
        fx_row.to_institution = str(item.get("toInstitution") or "")
        fx_row.from_currency = str(item.get("fromCurrency") or "TWD").upper()
        fx_row.to_currency = str(item.get("toCurrency") or "TWD").upper()
        fx_row.from_amount = _num(item.get("fromAmount")) or 0.0
        fx_row.to_amount = _num(item.get("toAmount")) or 0.0
        fx_row.rate = _num(item.get("rate")) or 0.0
        fx_row.is_fx = bool(item.get("isFx"))
        fx_row.note = str(item.get("note") or "")

    await session.flush()
    return {"created": created, "updated": updated}


# ── 遷移：匯入與匯出 ─────────────────────────────────────────────────────


async def _load_stocks(session: AsyncSession, user_id: int) -> list[Stock]:
    return list(
        (
            await session.execute(
                select(Stock)
                .where(Stock.user_id == user_id)
                .options(selectinload(Stock.lots))
                .order_by(Stock.sort_order, Stock.id)
            )
        )
        .scalars()
        .all()
    )


async def import_all(
    session: AsyncSession, user_id: int, payload: dict[str, Any]
) -> dict[str, Any]:
    """把本機整份持倉（與歷史）寫進來。

    **`prune` 是唯一會讓資料變少的路徑，而且要獨立指定。**

    這是照 `sync.py` 的既有原則來的（CLAUDE.md 規則 3）：移除走獨立參數、不跟
    一般寫入共用。理由一樣 —— 這個專案被靜默覆蓋咬過一次（009816 從 7000 股
    變 335 股）。不帶 `prune` 的匯入跑幾次都安全，只會新增與更新。

    `stk-` / `lot-` / `cash-` 的 id 原樣沿用本機的，所以重跑是冪等的。
    """
    data = payload.get("portfolio")
    if not isinstance(data, dict):
        raise PayloadError("portfolio 必須是物件")

    incoming_stocks = data.get("stocks")
    incoming_cash = data.get("cash")
    if not isinstance(incoming_stocks, list) or not isinstance(incoming_cash, list):
        raise PayloadError("portfolio.stocks 與 portfolio.cash 都必須是陣列")

    prune = bool(payload.get("prune"))

    # 遷移與一般寫入鎖同一列，避免持倉改了而舊版客戶端仍能覆蓋。
    from .version_lock import lock_portfolio, parse_version, VersionConflict

    expected = parse_version(payload)
    row = await lock_portfolio(session, user_id)
    if expected != int(row.version):
        raise VersionConflict("雲端持倉已更新，請重新比對後再匯入")

    existing = {s.id: s for s in await _load_stocks(session, user_id)}
    existing_lots = {lot.id: lot for s in existing.values() for lot in s.lots}
    existing_cash = {
        c.id: c
        for c in (
            await session.execute(select(CashAccount).where(CashAccount.user_id == user_id))
        )
        .scalars()
        .all()
    }

    seen_stocks: set[str] = set()
    seen_lots: set[str] = set()
    seen_cash: set[str] = set()

    for order, raw in enumerate(incoming_stocks):
        if not isinstance(raw, dict):
            raise PayloadError("stocks 的每一筆都必須是物件")
        sid = str(raw.get("id") or "").strip()
        symbol = str(raw.get("symbol") or "").strip()
        if not sid or not symbol:
            raise PayloadError("每一檔都要有 id 與 symbol")

        stock = existing.get(sid)
        if stock is None:
            stock = Stock(id=sid, user_id=user_id, symbol=symbol)
            session.add(stock)
            existing[sid] = stock
        seen_stocks.add(sid)

        stock.symbol = symbol
        stock.name = str(raw.get("name") or "")
        stock.market = str(raw.get("market") or "TSE")
        stock.dividends = _num(raw.get("dividends")) or 0.0
        # 本機的 stocks 是有序陣列，順序靠這個欄位保下來
        stock.sort_order = order

        for raw_lot in raw.get("lots") or []:
            if not isinstance(raw_lot, dict):
                raise PayloadError("lots 的每一筆都必須是物件")
            lid = str(raw_lot.get("id") or "").strip()
            if not lid:
                raise PayloadError(f"{symbol} 有一批 lot 沒有 id")

            lot = existing_lots.get(lid)
            if lot is None:
                lot = Lot(id=lid, stock_id=sid)
                session.add(lot)
                existing_lots[lid] = lot
            seen_lots.add(lid)

            lot.stock_id = sid
            lot.shares = _num(raw_lot.get("shares")) or 0.0
            lot.cost = _num(raw_lot.get("cost")) or 0.0
            # broker 空字串＝未指定，同步時會被保護不動（見本機 sync.py）
            lot.broker = str(raw_lot.get("broker") or "")
            lot.note = str(raw_lot.get("note") or "")
            lot.dca = bool(raw_lot.get("dca"))

    for raw in incoming_cash:
        if not isinstance(raw, dict):
            raise PayloadError("cash 的每一筆都必須是物件")
        cid = str(raw.get("id") or "").strip()
        if not cid:
            raise PayloadError("每一筆現金都要有 id")

        acct = existing_cash.get(cid)
        if acct is None:
            acct = CashAccount(id=cid, user_id=user_id)
            session.add(acct)
            existing_cash[cid] = acct
        seen_cash.add(cid)

        acct.institution = str(raw.get("institution") or "")
        acct.currency = str(raw.get("currency") or "TWD").upper()
        acct.amount = _num(raw.get("amount")) or 0.0
        acct.note = str(raw.get("note") or "")

    targets = data.get("targets")
    if isinstance(targets, dict):
        # 鍵的清單只有 portfolio.normalize_targets 一份（台股／美股／加密貨幣／現金）
        row.targets = portfolio.normalize_targets(targets)

    removed = {"stocks": 0, "lots": 0, "cash": 0}
    if prune:
        for sid, stock in list(existing.items()):
            if sid not in seen_stocks:
                await session.delete(stock)  # lots 跟著 cascade
                removed["stocks"] += 1
                removed["lots"] += len(stock.lots)
                existing.pop(sid)
        for lid, lot in list(existing_lots.items()):
            if lid not in seen_lots and lot.stock_id in existing:
                await session.delete(lot)
                removed["lots"] += 1
        for cid, acct in list(existing_cash.items()):
            if cid not in seen_cash:
                await session.delete(acct)
                removed["cash"] += 1

    history_result = {"created": 0, "updated": 0}
    points = (payload.get("history") or {}).get("points")
    if points:
        history_result = await _write_history(session, user_id, points)

    # 可選：只 upsert 交易列。不 apply、不 bump version（version 只跟持倉寫入走）。
    trades_result = {"created": 0, "updated": 0}
    raw_trades = payload.get("trades")
    if raw_trades:
        trades_result = await _write_trades(session, user_id, raw_trades)

    # 負債等同持倉：出現的 upsert；--prune 時才刪雲端多出來的。
    lia_result = {"created": 0, "updated": 0, "removed": 0}
    incoming_liabilities = data.get("liabilities")
    if isinstance(incoming_liabilities, list):
        from .write_store import sync_liabilities

        if prune:
            await sync_liabilities(session, user_id, incoming_liabilities)
            lia_result["updated"] = len(incoming_liabilities)
        else:
            # 不 prune：只 upsert，不刪多出來的
            existing_lia = {
                l.id: l
                for l in (
                    await session.execute(
                        select(Liability).where(Liability.user_id == user_id)
                    )
                )
                .scalars()
                .all()
            }
            for raw in incoming_liabilities:
                if not isinstance(raw, dict):
                    continue
                lid = str(raw.get("id") or "").strip()
                if not lid:
                    continue
                lia_row = existing_lia.get(lid)
                if lia_row is None:
                    lia_row = Liability(id=lid, user_id=user_id)
                    session.add(lia_row)
                    existing_lia[lid] = lia_row
                    lia_result["created"] += 1
                else:
                    lia_result["updated"] += 1
                kind = str(raw.get("kind") or "loan").strip().lower()
                lia_row.kind = kind if kind in ("card", "loan") else "loan"
                lia_row.institution = str(raw.get("institution") or "")
                lia_row.currency = str(raw.get("currency") or "TWD").upper()
                lia_row.balance = _num(raw.get("balance")) or 0.0
                lia_row.rate = _num(raw.get("rate")) or 0.0
                lia_row.monthly_payment = _num(raw.get("monthlyPayment")) or 0.0
                lia_row.term_months = max(0, min(600, int(float(raw.get("termMonths") or 0))))
                lia_row.due_day = max(0, min(31, int(float(raw.get("dueDay") or 0))))
                lia_row.cash_id = str(raw.get("cashId") or "")
                lia_row.due_ack_date = str(raw.get("dueAckDate") or "")
                lia_row.note = str(raw.get("note") or "")
    elif prune and incoming_liabilities is None:
        pass  # 沒送 liabilities 就不動

    # 還款：依 id upsert，**不 re-apply 負債餘額**（與 trades 相同理由）
    repay_result = {"created": 0, "updated": 0}
    raw_repayments = payload.get("repayments")
    if raw_repayments:
        repay_result = await _write_repayments(session, user_id, raw_repayments)

    dividend_result = {"created": 0, "updated": 0}
    raw_dividends = payload.get("dividends")
    if raw_dividends:
        dividend_result = await _write_dividends(session, user_id, raw_dividends)

    fx_result = {"created": 0, "updated": 0}
    raw_fx = payload.get("fxTransfers")
    if raw_fx:
        fx_result = await _write_fx_transfers(session, user_id, raw_fx)

    # 待領股息：依 id upsert，**不入帳**
    reward_result = {"created": 0, "updated": 0}
    raw_rewards = payload.get("dividendRewards")
    if raw_rewards:
        from . import reward_store as reward_store_mod

        reward_result = await reward_store_mod.replace_all(session, user_id, raw_rewards)

    # 消費只 upsert 流水列，不修改 portfolio 或 version。
    expense_result = {"created": 0, "updated": 0}
    raw_expenses = payload.get("expenses")
    if raw_expenses:
        from . import expense_store as expense_store_mod

        try:
            expense_result = await expense_store_mod.upsert_many(
                session, user_id, raw_expenses
            )
        except ValueError as exc:
            raise PayloadError(str(exc)) from exc

    category_result: list[str] | None = None
    raw_categories = payload.get("expenseCategories")
    if raw_categories is not None:
        from . import expense_store as expense_store_mod

        try:
            category_result = await expense_store_mod.replace_categories(
                session, user_id, raw_categories, commit=False
            )
        except ValueError as exc:
            raise PayloadError(str(exc)) from exc

    income_result = {"created": 0, "updated": 0}
    raw_income_rules = payload.get("recurringIncomes")
    raw_income_occurrences = payload.get("incomeOccurrences")
    if raw_income_rules or raw_income_occurrences:
        from . import income_store as income_store_mod
        try:
            income_result = await income_store_mod.upsert_many(
                session, user_id, raw_income_rules or [], raw_income_occurrences or []
            )
        except ValueError as exc:
            raise PayloadError(str(exc)) from exc

    recurring_expense_result = {"created": 0, "updated": 0}
    raw_recurring_expense_rules = payload.get("recurringExpenses")
    raw_expense_occurrences = payload.get("expenseOccurrences")
    if raw_recurring_expense_rules or raw_expense_occurrences:
        from . import recurring_expense_store as recurring_expense_store_mod
        try:
            recurring_expense_result = await recurring_expense_store_mod.upsert_many(
                session, user_id, raw_recurring_expense_rules or [], raw_expense_occurrences or []
            )
        except ValueError as exc:
            raise PayloadError(str(exc)) from exc

    # 個人資料：部分更新（只改有帶的欄位），不影響持倉。本機從沒設定過就不會帶這個鍵。
    profile_result: dict[str, Any] | None = None
    raw_profile = payload.get("profile")
    if raw_profile is not None:
        import profile_logic

        from . import profile_store as profile_store_mod

        try:
            profile_result = await profile_store_mod.update(
                session, user_id, raw_profile, commit=False
            )
        except profile_logic.ProfileError as exc:
            raise PayloadError(str(exc)) from exc

    row.version = expected + 1
    row.updated_at = datetime.now(timezone.utc)
    await session.commit()
    return {
        "version": int(row.version),
        "stocks": len(seen_stocks),
        "lots": len(seen_lots),
        "cash": len(seen_cash),
        "removed": removed,
        "history": history_result,
        "trades": trades_result,
        "liabilities": lia_result,
        "repayments": repay_result,
        "dividends": dividend_result,
        "fxTransfers": fx_result,
        "dividendRewards": reward_result,
        "expenses": expense_result,
        "expenseCategories": category_result,
        "incomes": income_result,
        "recurringExpenses": recurring_expense_result,
        "profile": profile_result,
        "pruned": prune,
    }


async def export_all(session: AsyncSession, user_id: int) -> dict[str, Any]:
    """匯出原始持倉，給 `cloud_migrate --check` 逐筆比對用。

    **刻意不含報價、不含市值。** 遷移要驗證的是「持倉有沒有搬對」，而市值的
    輸入裡有一個會自己動的變數（報價），拿它當驗收標準只會得到一個時紅時綠、
    兩週後被關掉的檢查。這裡的每個欄位重跑都是同樣結果。

    含 `version` 與完整 `trades` 列表（camelCase），本機 agent pull 與
    `GET /api/agent/portfolio` 共用這份原始資料。
    """
    from . import trade_store

    stocks = await _load_stocks(session, user_id)
    cash = (
        (
            await session.execute(
                select(CashAccount)
                .where(CashAccount.user_id == user_id)
                .order_by(CashAccount.id)
            )
        )
        .scalars()
        .all()
    )
    row = await session.get(Portfolio, user_id)

    dates = (
        (
            await session.execute(
                select(HistoryPoint.date)
                .where(HistoryPoint.user_id == user_id)
                .order_by(HistoryPoint.date)
            )
        )
        .scalars()
        .all()
    )
    trades_payload = await trade_store.load(session, user_id)
    from . import broker_deal_store

    broker_deals_payload = await broker_deal_store.load(session, user_id)
    from . import dividend_store as dividend_store_mod
    from . import expense_store as expense_store_mod
    from . import fx_store as fx_store_mod
    from . import liability_store as liability_store_mod
    from . import reward_store as reward_store_mod

    fx_payload = await fx_store_mod.load(session, user_id)
    repay_payload = await liability_store_mod.load(session, user_id)
    div_payload = await dividend_store_mod.load(session, user_id)
    reward_payload = await reward_store_mod.load(session, user_id)
    expense_payload = await expense_store_mod.load(session, user_id)
    from . import income_store as income_store_mod
    income_payload = await income_store_mod.load(session, user_id)
    from . import recurring_expense_store as recurring_expense_store_mod
    recurring_expense_payload = await recurring_expense_store_mod.load(session, user_id)
    from . import profile_store as profile_store_mod
    profile_payload = await profile_store_mod.load(session, user_id)

    liabilities = (
        (
            await session.execute(
                select(Liability)
                .where(Liability.user_id == user_id)
                .order_by(Liability.id)
            )
        )
        .scalars()
        .all()
    )

    from .schema import SCHEMA_VERSION

    return {
        "schemaVersion": SCHEMA_VERSION,
        "stocks": [
            {
                "id": s.id,
                "symbol": s.symbol,
                "name": s.name,
                "market": s.market,
                "dividends": float(s.dividends or 0),
                "sortOrder": s.sort_order,
                "lots": [
                    {
                        "id": lot.id,
                        "shares": float(lot.shares or 0),
                        "cost": float(lot.cost or 0),
                        "broker": lot.broker,
                        "note": lot.note,
                        "dca": bool(lot.dca),
                    }
                    for lot in s.lots
                ],
            }
            for s in stocks
        ],
        "cash": [
            {
                "id": c.id,
                "institution": c.institution,
                "currency": c.currency,
                "amount": float(c.amount or 0),
                "note": c.note,
            }
            for c in cash
        ],
        "liabilities": [
            {
                "id": l.id,
                "kind": l.kind,
                "institution": l.institution,
                "currency": l.currency,
                "balance": float(l.balance or 0),
                "rate": float(l.rate or 0),
                "monthlyPayment": float(l.monthly_payment or 0),
                "termMonths": int(l.term_months or 0),
                "dueDay": int(l.due_day or 0),
                "cashId": l.cash_id or "",
                "dueAckDate": l.due_ack_date or "",
                "note": l.note or "",
            }
            for l in liabilities
        ],
        "targets": portfolio.normalize_targets((row.targets if row else None) or {}),
        "version": int(row.version) if row else 1,
        "trades": trades_payload["trades"],
        "brokerDeals": broker_deals_payload["deals"],
        "fxTransfers": fx_payload["transfers"],
        "repayments": repay_payload["repayments"],
        "dividends": div_payload["dividends"],
        "dividendRewards": reward_payload["rewards"],
        "expenses": expense_payload["expenses"],
        "expenseCategories": expense_payload["categories"],
        "recurringIncomes": income_payload["rules"],
        "incomeOccurrences": income_payload["occurrences"],
        "recurringExpenses": recurring_expense_payload["rules"],
        "expenseOccurrences": recurring_expense_payload["occurrences"],
        "profile": profile_payload,
        # 歷史只回摘要 —— 兩千筆逐筆比對沒有意義，日期集合對得起來就夠了
        "history": {
            "count": len(dates),
            "firstDate": dates[0].isoformat() if dates else None,
            "lastDate": dates[-1].isoformat() if dates else None,
        },
    }


async def export_portfolio_pull(session: AsyncSession, user_id: int) -> dict[str, Any]:
    """本機 agent 拉快取用的形狀：`portfolio` + `version` + `trades` + `fxTransfers` + `repayments`。

    與 `/api/agent/export` 共用同一份資料，只是把 stocks/cash/liabilities/targets
    包進 `portfolio`，對齊本機 `portfolio.json` 的頂層結構。
    """
    from .schema import SCHEMA_VERSION

    raw = await export_all(session, user_id)
    return {
        # 版本掛在每一個 agent 端點上（不只心跳）—— 理由見 main.py 的 agent_state
        "schemaVersion": SCHEMA_VERSION,
        "portfolio": {
            "stocks": raw["stocks"],
            "cash": raw["cash"],
            "liabilities": raw.get("liabilities") or [],
            "targets": raw["targets"],
        },
        "version": raw["version"],
        "trades": raw["trades"],
        "brokerDeals": raw.get("brokerDeals") or [],
        "fxTransfers": raw.get("fxTransfers") or [],
        "repayments": raw.get("repayments") or [],
        "dividends": raw.get("dividends") or [],
        "dividendRewards": raw.get("dividendRewards") or [],
        "expenses": raw.get("expenses") or [],
        "expenseCategories": raw.get("expenseCategories") or [],
        "recurringIncomes": raw.get("recurringIncomes") or [],
        "incomeOccurrences": raw.get("incomeOccurrences") or [],
        "recurringExpenses": raw.get("recurringExpenses") or [],
        "expenseOccurrences": raw.get("expenseOccurrences") or [],
        # schema 20：顯示名稱＋頭像。從沒設定過時 updatedAt 為 null，本機會保留自己的快取
        "profile": raw["profile"],
    }
