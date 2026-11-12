"""從資料庫組出一份跟本機 `/api/snapshot` **形狀完全相同**的 JSON。

```
DB（stock / lot / cash_account / portfolio.targets）+ market_state
    → 組成 portfolio.py 認得的 data dict（數值一律明確 float）
    → portfolio.compute(...)          ← 跟本機同一份 code，不是抄的
    → 疊回 envelope（fx / fees / connection / refreshSeconds / sparklines，原樣搬）
    → 加上 version / freshness / capabilities
```

形狀相同是硬要求：前端 `types.ts` 一個字都不用改，桌面版與瀏覽器版共用同一套
元件。差別只有多出來的那三個欄位。

`portfolio` 與 `brokers` 來自 `/srv/shared`（`Dockerfile` 的 `COPY` + `PYTHONPATH`），
本機跑測試時由 `_testenv.py` 把 `backend/` 加進 `sys.path`。**兩邊是同一份檔案，
不是兩份。**
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import selectinload

import liability_logic  # /srv/shared/liability_logic.py，與本機同一份
import fees as fee_logic  # /srv/shared/fees.py，與本機同一份
import portfolio  # /srv/shared/portfolio.py，與本機同一份

from .agent_store import HISTORY_FIELDS
from .models import CashAccount, HistoryPoint, Liability, MarketState, Portfolio, Stock, Trade
from .schema import SCHEMA_VERSION

TAIPEI = timezone(timedelta(hours=8))

# 心跳每 30 秒一次，這個門檻容得下連掉 3 次加網路抖動。
#
# 偏短是刻意的：誤報 offline 只是橫幅多顯示一分鐘且會自癒，漏報則是「盯著凍住
# 的數字以為是活的」—— 那正是整個架構要防的失敗。
OFFLINE_AFTER = timedelta(minutes=2)

# market_state 還沒有任何東西時（agent 沒推過）也要回得出完整形狀，
# 否則前端會在還沒踩到資料之前就先炸在 undefined 上。
ENVELOPE_DEFAULTS: dict[str, Any] = {
    "fx": {"rates": {"TWD": 1.0}, "source": "fallback", "updatedAt": 0},
    "fees": {"discount": 1.0, "minFee": 20.0},
    "connection": {
        "provider": "auto",
        "activeProvider": None,
        "providers": {},
        "logged_in": False,
        "message": "尚未收到本機的行情狀態",
    },
    "refreshSeconds": 0,
    # 個股 7 日走勢點（本機 price_history.py 記的，雲端沒有來源）。空的 = 不畫線。
    "sparklines": {},
}


def _f(value: Any) -> float:
    """數值一律明確轉 float。

    `Numeric(18, 4)` 在 Postgres 讀回來是 `Decimal`，SQLite 沒有對應型別會退成
    `float`。不在這裡收斂的話，**SQLite 的測試永遠綠、正式環境形狀不同** ——
    而形狀不同正是這一層唯一可能出錯的地方（`compute()` 是共用的，不會分岔）。
    """
    return float(value or 0)


def _aware(dt: datetime | None) -> datetime | None:
    """把資料庫讀回來的時間補成帶時區的。

    同樣是 SQLite 與 Postgres 的裂縫：`DateTime(timezone=True)` 在 Postgres 回
    aware，SQLite 回 naive。我們寫進去的一律是 UTC，所以 naive 就補 UTC。

    不補的話 `now - seen` 會直接 TypeError（naive 與 aware 不能相減）。
    """
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


# ── 持倉 ─────────────────────────────────────────────────────────────────


async def load_data(session, user_id: int) -> dict[str, Any]:
    """組成 `portfolio.compute()` 認得的 data dict。

    鍵名跟本機 `portfolio.json` 對齊（camelCase / 扁平），不是資料表的 snake_case。
    """
    stocks = (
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
    row = await session.get(Portfolio, user_id)
    targets = (row.targets if row else None) or {}

    return {
        "stocks": [
            {
                "id": s.id,
                "symbol": s.symbol,
                "name": s.name,
                "market": s.market,
                "dividends": _f(s.dividends),
                "lots": [
                    {
                        "id": lot.id,
                        "shares": _f(lot.shares),
                        "cost": _f(lot.cost),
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
                "amount": _f(c.amount),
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
                "balance": _f(l.balance),
                "rate": _f(l.rate),
                "monthlyPayment": _f(l.monthly_payment),
                "termMonths": int(l.term_months or 0),
                "dueDay": int(l.due_day or 0),
                "cashId": l.cash_id or "",
                "dueAckDate": l.due_ack_date or "",
                "note": l.note,
            }
            for l in liabilities
        ],
        "targets": portfolio.normalize_targets(targets),
    }


# ── 新鮮度 ───────────────────────────────────────────────────────────────


def freshness(
    state: MarketState | None,
    currencies: list[str],
    now: datetime | None = None,
) -> dict[str, Any]:
    """回傳四個**彼此獨立的事實**，不是一個 `stale` 布林。

    為什麼不是布林：台股 09:00–13:30 收盤，晚上十點看到「20 小時前的報價」是
    完全正常的。如果那也亮警告，兩週後就會被訓練成無視 —— 而這個警告是整個架構
    防靜默出錯的唯一防線，被無視等於沒做。

    為什麼不需要台股行事曆：直覺解法是判斷「現在是不是交易時段」，但雲端沒有
    假日／颱風假／補班日的資料。有了獨立心跳就繞開了整個問題 ——
    **agent 在線就代表本機也拿不到更新的價**，收盤後報價停在 13:30 而心跳還在
    跳，那顯示的是收盤價，是對的。stale 的語意因此從「報價舊了」變成
    「聯絡不上本機」。

    四個事實：

    - `agent`  —— 本機還活著嗎（唯一該警告的狀態）
    - `basis`  —— 市值是報價算的還是**成本價估算**的。沒有行情來源時
      `compute()` 會靜靜退回成本價，畫面上市值 ≈ 成本、未實現損益 ≈ 0，
      看起來完全正常，數字卻沒有市場含義。這比「舊」嚴重。
    - `rates`  —— 匯率是線上取得還是離線備援。`portfolio.py` 對找不到的幣別
      會用 `1.0`，一筆 10,000 USD 的現金會被算成 10,000 台幣。
    - `quotesAt` / `agentSeenAt` —— 原始時間戳，只顯示不警告。
    """
    now = now or datetime.now(timezone.utc)

    ts = _aware(state.ts) if state else None
    seen = _aware(state.agent_seen_at) if state else None
    env = (state.envelope if state else None) or {}
    conn = env.get("connection") or {}
    fx = env.get("fx") or {}
    rates = fx.get("rates") or {}

    missing = sorted({c for c in currencies if c and c != "TWD" and c not in rates})

    return {
        "quotesAt": ts.isoformat() if ts else None,
        "agentSeenAt": seen.isoformat() if seen else None,
        "agent": "online" if seen is not None and (now - seen) <= OFFLINE_AFTER else "offline",
        "basis": "quote" if conn.get("activeProvider") else "cost",
        "rates": "live" if fx.get("source") == "online" and not missing else "fallback",
        # 哪些幣別會被當成 1.0 —— 讓橫幅講得出具體是哪一筆現金不準
        "missingRates": missing,
    }


# ── 快照 ─────────────────────────────────────────────────────────────────


async def build(session, user_id: int, now: datetime | None = None) -> dict[str, Any]:
    data = await load_data(session, user_id)
    state = await session.get(MarketState, user_id)

    env = dict(ENVELOPE_DEFAULTS)
    env.update((state.envelope if state else None) or {})

    fx = env.get("fx") or ENVELOPE_DEFAULTS["fx"]
    fees = env.get("fees") or ENVELOPE_DEFAULTS["fees"]
    today = (now or datetime.now(timezone.utc)).astimezone(TAIPEI).date()
    today_buys = (await session.execute(
        select(Trade).where(Trade.user_id == user_id, Trade.date == today, Trade.side == "buy")
    )).scalars().all()

    result = portfolio.compute(
        data,
        (state.quotes if state else None) or {},
        fx.get("rates") or {"TWD": 1.0},
        fee_table=fee_logic.from_json(fees),
        day_trades=[
            {"stockId": t.stock_id, "lotId": t.lot_id, "side": t.side,
             "shares": float(t.shares), "price": float(t.price)}
            for t in today_buys
        ],
    )

    # envelope 原樣疊回去。**逐欄挑會漏** —— 下次本機在 _snapshot() 多疊一個
    # key 時，症狀是遠端某個畫面空白而沒有任何測試會擋。
    result.update(env)

    # 待繳判定跟本機 _snapshot() 走同一支純函式，遠端與本機看到的結果一致
    from . import liability_store

    # 「今天」是台北的日期（跟固定收入／支出的 store 一樣）：用 UTC 的話台北 0–8 點
    # 算的是前一天，到期日當天早上瀏覽器版還看不到待繳
    result["liabilities"] = liability_logic.attach_due(
        result.get("liabilities") or [],
        await liability_store.list_all_rows(session, user_id),
        (now or datetime.now(timezone.utc)).astimezone(TAIPEI).date(),
    )

    row = await session.get(Portfolio, user_id)
    result["version"] = int(row.version) if row else 1
    result["freshness"] = freshness(state, [c["currency"] for c in data["cash"]], now)
    # 這份 snapshot 是哪一版的 schema 產的。瀏覽器版直接吃這裡；桌面版走
    # 本機後端，由 agent 從心跳取得（見 cloud_agent.schema_drift）。
    result["schemaVersion"] = SCHEMA_VERSION

    # 能力由後端宣告，不是前端偵測環境。
    #
    # `brokerActions`：**直接**操作券商（登入、當場查庫存）。雲端的
    #   requirements.txt 永遠不會有券商 SDK，所以恆為 False，
    #   而且指令佇列做出來之後**也還是 False** —— 這裡沒有券商連線可言。
    # `edit`：遠端可記帳／改持倉（帶 portfolio.version 樂觀鎖）。
    # `remoteSync`：能不能**請本機**去同步（指令佇列）。跟 brokerActions 分開
    #   是因為它們是兩件事：一個是「我這裡連得到券商」，一個是「我可以請那台
    #   電腦幫我連」。合成一個布林的話，遠端會顯示出根本不存在的券商登入面板。
    #
    # **隱藏 UI 不是安全機制** —— 沒宣告的能力後端也沒有對應端點。
    result["capabilities"] = {"brokerActions": False, "edit": True, "remoteSync": True, "remoteSyncTools": True}

    return result


# ── 歷史 ─────────────────────────────────────────────────────────────────


def _point(row: HistoryPoint) -> dict[str, Any]:
    ts = _aware(row.ts)
    point: dict[str, Any] = {
        "date": row.date.isoformat(),
        # 本機寫的是 epoch 秒數（history.py 的 round(time.time())），
        # 前端 types.ts 也宣告成 number。轉回去，形狀才一致。
        "ts": int(ts.timestamp()) if ts else None,
        "source": row.source,
    }
    for camel, column in HISTORY_FIELDS.items():
        value = getattr(row, column)
        point[camel] = None if value is None else round(float(value), 2)
    return point


async def load_history(session, user_id: int, days: int = 0) -> dict[str, Any]:
    """對齊本機 `history.load()` 的回傳形狀。

    每日一筆是寫入時就保證的（`(user_id, date)` 為鍵），所以這裡不用再去重。
    本機沒開機的日子沒有資料點 —— 走勢圖直接斷開，不補值也不內插。
    """
    stmt = select(HistoryPoint).where(HistoryPoint.user_id == user_id)
    if days and days > 0:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).date()
        stmt = stmt.where(HistoryPoint.date >= cutoff)

    rows = (await session.execute(stmt.order_by(HistoryPoint.date))).scalars().all()
    points = [_point(r) for r in rows]

    first = points[0] if points else None
    last = points[-1] if points else None
    change = None
    change_pct = None
    if first and last and isinstance(first.get("total"), (int, float)):
        base = float(first["total"])
        change = round(float(last["total"]) - base, 2)
        change_pct = round(change / base * 100, 2) if base else 0.0

    return {
        "points": points,
        "count": len(points),
        "firstDate": first["date"] if first else None,
        "lastDate": last["date"] if last else None,
        "change": change,
        "changePct": change_pct,
    }
