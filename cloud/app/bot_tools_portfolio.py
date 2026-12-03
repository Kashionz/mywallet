"""bot 的持倉工具：現金、持股、交易紀錄、股息、待領股息、換匯、負債與還款、待辦帳單、券商成交明細。

只做記帳與查詢，沒有任何下單路徑。工具清單與規則見 `docs/bot-api-design.md`。

- 驗證與試算都走既有 store 的 preview／record 與共用的 `*_logic`；這裡只把
  參數白名單化、補上台灣的今天、把例外轉成 `BotToolError`。
- 寫入工具一律帶 `version`。流水帳的刪除與待領股息的新增／捨棄在 store 層不比
  version（也不 bump），所以這裡自己先鎖再比。
- **刻意沒有**移除持股／現金帳戶、配置目標、整包替換、同步、指令佇列的工具。
  更新持股時 lot 也只能新增或修改，不能拿掉 —— 要減少持有請記一筆賣出。
- 回傳一律是挑過欄位的小物件，不把整份 snapshot 轉出去（裡面有行情連線狀態與私人備註）。
"""

from __future__ import annotations

import math
from datetime import date
from typing import Any, Awaitable, Callable

import dividend_logic
import portfolio
import trade_logic

from . import (
    bot_registry,
    broker_deal_store,
    dividend_store,
    fx_store,
    income_store,
    liability_store,
    recurring_expense_store,
    reward_store,
    trade_store,
    write_store,
)
from . import snapshot as snapshot_api
from .bot_registry import BotContext, BotToolError, Handler, tool
from .version_lock import VersionConflict, lock_portfolio, parse_version

_CONFLICT = "資料已被更新，請重新呼叫 get_portfolio 取得最新的 version 後再試"

_NOT_FOUND = (
    write_store.NotFound,
    trade_store.TradeNotFound,
    dividend_store.DividendNotFound,
    reward_store.RewardNotFound,
    fx_store.FxNotFound,
    liability_store.LiabilityNotFound,
)

LIST_LIMIT_DEFAULT = 50
LIST_LIMIT_MAX = 200

# get_portfolio 與各寫入工具回傳的欄位。snapshot 多了欄位也不會自動流出去；
# 刻意不含 note（避免使用者寫在帳戶／持股備註裡的私人資訊外流）。
_STOCK_FIELDS = (
    "id", "symbol", "name", "market", "category", "currency", "fxRate", "shares", "avgCost",
    "costValue", "price", "hasLivePrice", "change", "changePercent", "marketValue",
    "unrealized", "unrealizedPct", "netProceeds", "netUnrealized", "netUnrealizedPct",
    "dividends", "totalPl", "totalPlPct", "dayPl", "assetPct",
)
_LOT_FIELDS = ("id", "shares", "cost", "broker")
_CASH_FIELDS = ("id", "institution", "currency", "amount", "rate", "twdValue")
_LIABILITY_FIELDS = (
    "id", "kind", "institution", "currency", "balance", "rate", "monthlyPayment",
    "termMonths", "dueDay", "cashId", "fxRate", "twdValue", "due",
)

# ── 參數的 JSON Schema 片段 ─────────────────────────────────────────────

_VERSION = {
    "type": "integer",
    "description": "get_portfolio 回傳的 version（樂觀鎖）。回 conflict 時重新 get_portfolio 再試。",
}
_DATE = {"type": "string", "description": "日期，格式 YYYY-MM-DD。省略時用台灣的今天。"}
_NOTE = {"type": "string", "description": "備註（選填）。"}
_ID = {"type": "string", "minLength": 1}
_LIMIT = {
    "type": "integer",
    "minimum": 1,
    "maximum": LIST_LIMIT_MAX,
    "description": f"最多回傳幾筆（新的在前），預設 {LIST_LIMIT_DEFAULT}，上限 {LIST_LIMIT_MAX}。",
}
_SYMBOL_FILTER = {"type": "string", "description": "只看這個股票代碼（選填），例如 2330。"}
_YEAR_FILTER = {
    "type": "integer",
    "minimum": 1900,
    "maximum": 9999,
    "description": "只看這個西元年（選填），例如 2026。",
}
_START_DATE = {"type": "string", "description": "起始日期 YYYY-MM-DD（含，選填）。"}
_END_DATE = {"type": "string", "description": "結束日期 YYYY-MM-DD（含，選填）。"}
_DATE_FILTERS: dict[str, Any] = {
    "year": _YEAR_FILTER,
    "startDate": _START_DATE,
    "endDate": _END_DATE,
}

_TRADE_PROPS: dict[str, Any] = {
    "side": {"type": "string", "enum": ["buy", "sell"], "description": "buy = 買進，sell = 賣出。"},
    "symbol": {"type": "string", "minLength": 1, "description": "台股代碼，例如 2330、0050。"},
    "shares": {
        "type": "number",
        "exclusiveMinimum": 0,
        "description": "股數（不是張數，一張 = 1000 股）。用 lotAllocations 時可省略。",
    },
    "price": {"type": "number", "exclusiveMinimum": 0, "description": "每股成交價（台幣），不含手續費。"},
    "lotId": {
        "type": "string",
        "description": "賣出時要扣的持有批次 id（get_portfolio 的 stocks[].lots[].id）。賣出必填，或改用 lotAllocations。",
    },
    "lotAllocations": {
        "type": "array",
        "minItems": 1,
        "description": "一次從多個批次賣出：[{lotId, shares}, ...]。只有賣出可用。",
        "items": {
            "type": "object",
            "properties": {
                "lotId": {"type": "string", "minLength": 1},
                "shares": {"type": "number", "exclusiveMinimum": 0},
            },
            "required": ["lotId", "shares"],
            "additionalProperties": False,
        },
    },
    "cashId": {
        "type": "string",
        "description": "要連動加減的台幣現金帳戶 id（get_portfolio 的 cash[].id）。省略則不調整現金。",
    },
    "broker": {"type": "string", "description": "券商名稱或代號（選填），例如 永豐、sinopac。"},
    "name": {"type": "string", "description": "股票名稱（選填，買進新股票時用）。"},
    "market": {"type": "string", "description": "市場，預設 TSE。記錄交易只支援台股。"},
    "fee": {"type": "number", "minimum": 0, "description": "實際手續費。省略則照使用者的費率設定計算。"},
    "tax": {"type": "number", "minimum": 0, "description": "實際證交稅。省略則自動計算（買進為 0）。"},
    "date": _DATE,
    "note": _NOTE,
}
_TRADE_KEYS = tuple(_TRADE_PROPS)

_DIVIDEND_PROPS: dict[str, Any] = {
    "stockId": {"type": "string", "description": "持股 id（get_portfolio 的 stocks[].id）。與 symbol 擇一。"},
    "symbol": {"type": "string", "description": "股票代碼。與 stockId 擇一，必須是目前持有的股票。"},
    "cashId": {"type": "string", "minLength": 1, "description": "股息入帳的台幣現金帳戶 id。"},
    "amount": {"type": "number", "exclusiveMinimum": 0, "description": "實領金額（台幣）。"},
    "date": _DATE,
    "note": _NOTE,
}
_DIVIDEND_KEYS = tuple(_DIVIDEND_PROPS)

_REWARD_PROPS: dict[str, Any] = {
    "stockId": {"type": "string", "description": "持股 id（get_portfolio 的 stocks[].id）。與 symbol 擇一。"},
    "symbol": {"type": "string", "description": "股票代碼。與 stockId 擇一，必須是目前持有的股票。"},
    "amount": {"type": "number", "exclusiveMinimum": 0, "description": "待領股息金額（台幣）。"},
    "note": _NOTE,
}
_REWARD_KEYS = tuple(_REWARD_PROPS)

_FX_PROPS: dict[str, Any] = {
    "fromCashId": {"type": "string", "minLength": 1, "description": "轉出的現金帳戶 id。"},
    "toCashId": {"type": "string", "minLength": 1, "description": "轉入的現金帳戶 id，不能跟轉出相同。"},
    "fromAmount": {"type": "number", "exclusiveMinimum": 0, "description": "轉出金額（轉出帳戶的幣別）。"},
    "toAmount": {"type": "number", "exclusiveMinimum": 0, "description": "轉入金額（轉入帳戶的幣別）。同幣別轉帳時與 fromAmount 相同。"},
    "date": _DATE,
    "note": _NOTE,
}
_FX_KEYS = tuple(_FX_PROPS)

_REPAYMENT_PROPS: dict[str, Any] = {
    "liabilityId": {"type": "string", "minLength": 1, "description": "要還款的負債 id（get_portfolio 的 liabilities[].id）。"},
    "amount": {"type": "number", "exclusiveMinimum": 0, "description": "這次實付的總金額（含利息）。"},
    "interest": {"type": "number", "minimum": 0, "description": "其中的利息，預設 0。負債餘額只減 amount − interest。"},
    "cashId": {"type": "string", "description": "扣款的現金帳戶 id，幣別要與負債相同。省略則不扣現金。"},
    "date": _DATE,
    "note": _NOTE,
}
_REPAYMENT_KEYS = tuple(_REPAYMENT_PROPS)

_LOT_ITEM = {
    "type": "object",
    "properties": {
        "id": {"type": "string", "description": "只在 update_stock_holding 用：要修改的既有批次 id。省略代表新增一批。"},
        "shares": {"type": "number", "exclusiveMinimum": 0, "description": "股數（或加密貨幣的數量）。"},
        "cost": {"type": "number", "minimum": 0, "description": "每股成交價，不含手續費。台股是台幣，美股、英股與加密貨幣是 USD。"},
        "broker": {"type": "string", "description": "這批放在哪家券商（選填）。"},
        "note": _NOTE,
    },
    "required": ["shares", "cost"],
    "additionalProperties": False,
}
_MARKET = {
    "type": "string",
    "enum": ["TSE", "OTC", "US", "UK", "CRYPTO"],
    "description": "TSE = 上市、OTC = 上櫃、US = 美股、UK = 英股（倫敦的 USD 交易線，例如 VALU）、CRYPTO = 加密貨幣。預設 TSE。",
}

_LIABILITY_PROPS: dict[str, Any] = {
    "kind": {"type": "string", "enum": ["loan", "card"], "description": "loan = 貸款，card = 信用卡。預設 loan。"},
    "institution": {"type": "string", "minLength": 1, "description": "負債名稱，例如「台新房貸」。"},
    "currency": {"type": "string", "description": "幣別代碼，預設 TWD。"},
    "balance": {"type": "number", "minimum": 0, "description": "目前尚欠的餘額。"},
    "rate": {"type": "number", "minimum": 0, "description": "年利率（%），選填。"},
    "monthlyPayment": {"type": "number", "minimum": 0, "description": "每月應繳金額，選填。"},
    "termMonths": {"type": "integer", "minimum": 0, "maximum": 600, "description": "剩餘期數（月），0 = 未填。"},
    "dueDay": {"type": "integer", "minimum": 0, "maximum": 31, "description": "每月繳款日 1–31；0 = 不追蹤到期。"},
    "cashId": {"type": "string", "description": "預設扣款的現金帳戶 id，幣別要與負債相同。空字串 = 不指定。"},
    "note": _NOTE,
}
_LIABILITY_KEYS = tuple(_LIABILITY_PROPS)


# ── 登記、參數檢查、例外轉換 ────────────────────────────────────────────


def _check(value: Any, schema: dict[str, Any], path: str) -> None:
    """照工具自己的 input_schema 檢查參數：型別不對、多了不認得的欄位都擋下來。"""
    kind = schema.get("type")
    where = path or "參數"
    if kind == "object":
        if not isinstance(value, dict):
            raise BotToolError(f"{where} 必須是物件")
        props = schema.get("properties") or {}
        unknown = sorted(set(value) - set(props))
        if unknown:
            raise BotToolError("不認得的參數：" + "、".join(f"{path}{key}" for key in unknown))
        for key in schema.get("required") or ():
            if value.get(key) is None:
                if key == "version":
                    raise BotToolError("缺少 version：請先呼叫 get_portfolio 取得後再送")
                raise BotToolError(f"缺少必要參數：{path}{key}")
        for key, sub in props.items():
            if value.get(key) is not None:
                _check(value[key], sub, f"{path}{key}.")
        return
    name = path.rstrip(".")
    if kind == "array":
        if not isinstance(value, list):
            raise BotToolError(f"{name} 必須是陣列")
        if len(value) < int(schema.get("minItems") or 0):
            raise BotToolError(f"{name} 至少要有 {schema['minItems']} 項")
        for index, item in enumerate(value):
            _check(item, schema.get("items") or {}, f"{name}[{index}].")
        return
    if kind == "string":
        if not isinstance(value, str):
            raise BotToolError(f"{name} 必須是字串")
        if len(value.strip()) < int(schema.get("minLength") or 0):
            raise BotToolError(f"{name} 不可空白")
    elif kind in ("number", "integer"):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise BotToolError(f"{name} 必須是數字")
        if kind == "integer" and float(value) != int(value):
            raise BotToolError(f"{name} 必須是整數")
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            raise BotToolError(f"{name} 要大於 {schema['exclusiveMinimum']}")
        if "minimum" in schema and value < schema["minimum"]:
            raise BotToolError(f"{name} 不可小於 {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            raise BotToolError(f"{name} 不可大於 {schema['maximum']}")
    elif kind == "boolean" and not isinstance(value, bool):
        raise BotToolError(f"{name} 必須是 true 或 false")
    if "enum" in schema and value not in schema["enum"]:
        raise BotToolError(f"{name} 只能是 " + "、".join(str(v) for v in schema["enum"]))


def _register(
    name: str,
    *,
    scope: str,
    description: str,
    properties: dict[str, Any] | None = None,
    required: tuple[str, ...] = (),
    write: bool = False,
) -> Callable[[Handler], Handler]:
    """`@tool` 外面再包一層：寫入工具自動加 `version`，並統一檢查參數與轉例外。"""
    props = dict(properties or {})
    need = list(required)
    if write:
        props["version"] = _VERSION
        need.append("version")
    schema = {"type": "object", "properties": props, "required": need, "additionalProperties": False}

    def wrap(fn: Handler) -> Handler:
        async def handler(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
            if args is not None and not isinstance(args, dict):
                raise BotToolError("參數必須是物件")
            # null 視同沒給，store 的預設值才接得上
            clean = {key: value for key, value in (args or {}).items() if value is not None}
            _check(clean, schema, "")
            try:
                return await fn(ctx, clean)
            except BotToolError:
                raise
            except VersionConflict as exc:
                raise BotToolError(_CONFLICT, "conflict") from exc
            except _NOT_FOUND as exc:
                raise BotToolError(str(exc), "not_found") from exc
            except ValueError as exc:
                # MissingVersion、WriteError 與各 *_logic 的錯誤都是 ValueError，訊息是寫給使用者看的
                raise BotToolError(str(exc) or "輸入不合法") from exc

        handler.__name__ = fn.__name__
        return tool(name, scope=scope, description=description, input_schema=schema, write=write)(handler)

    return wrap


def _pick(args: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    return {key: args[key] for key in keys if key in args}


def _dated(args: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    """組出要交給 store 的 body。沒給日期就補台灣的今天 —— 共用邏輯的預設是
    容器的 `date.today()`（UTC），台北 0–8 點會記成前一天。"""
    body = _pick(args, keys)
    if not str(body.get("date") or "").strip():
        body["date"] = bot_registry.today().isoformat()
    if "version" in args:
        body["version"] = args["version"]
    return body


async def _check_version(ctx: BotContext, args: dict[str, Any]) -> int:
    """先鎖再比（同 store 的寫入）。流水帳刪除與待領股息新增／捨棄在 store 層沒有這一步。"""
    wanted = parse_version(args)
    row = await lock_portfolio(ctx.session, ctx.user_id)
    current = int(row.version)
    if wanted != current:
        raise VersionConflict(_CONFLICT)
    return current


def _limit(args: dict[str, Any]) -> int:
    return int(args.get("limit") or LIST_LIMIT_DEFAULT)


def _only(row: dict[str, Any], fields: tuple[str, ...]) -> dict[str, Any]:
    return {key: row.get(key) for key in fields}


def _stock_view(stock: dict[str, Any]) -> dict[str, Any]:
    view = _only(stock, _STOCK_FIELDS)
    view["lots"] = [_only(lot, _LOT_FIELDS) for lot in stock.get("lots") or []]
    return view


def _find(rows: list[dict[str, Any]], record_id: str, missing: str) -> dict[str, Any]:
    for row in rows or []:
        if str(row.get("id") or "") == record_id:
            return row
    raise BotToolError(missing, "not_found")


def _parse_iso_date(raw: str, label: str) -> str:
    text = str(raw or "").strip()
    try:
        parsed = date.fromisoformat(text)
    except ValueError as exc:
        raise BotToolError(f"{label} 必須是 YYYY-MM-DD 格式的合法日期") from exc
    if parsed.isoformat() != text:
        raise BotToolError(f"{label} 必須是 YYYY-MM-DD 格式的合法日期")
    return text


def _filter_by_date(rows: list[dict[str, Any]], args: dict[str, Any]) -> list[dict[str, Any]]:
    year = int(args.get("year") or 0)
    start_date = _parse_iso_date(args["startDate"], "startDate") if "startDate" in args else ""
    end_date = _parse_iso_date(args["endDate"], "endDate") if "endDate" in args else ""
    if start_date and end_date and start_date > end_date:
        raise BotToolError("startDate 不可晚於 endDate")
    if not (year or start_date or end_date):
        return rows
    out: list[dict[str, Any]] = []
    for row in rows:
        d = str(row.get("date") or "")
        if year and not d.startswith(f"{year:04d}-"):
            continue
        if start_date and d < start_date:
            continue
        if end_date and d > end_date:
            continue
        out.append(row)
    return out


async def _attach_editable(
    ctx: BotContext, kind: str, rows: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    owned = await ctx.owned_ids(kind, [str(r.get("id") or "") for r in rows])
    return [{**row, "editable": str(row.get("id") or "") in owned} for row in rows]


# ── 讀取 ────────────────────────────────────────────────────────────────


@_register(
    "get_portfolio",
    scope="portfolio:read",
    description=(
        "讀取目前的持倉：version、持股（含每一批 lot 的 id、股數、成本，以及報酬率 unrealizedPct、"
        "扣稅費後淨損益 netUnrealized、含息總損益 totalPl、今日損益 dayPl、佔總資產百分比 assetPct）、"
        "現金帳戶、負債（含 due 待繳狀態）、目前匯率（fx）與目標配置再平衡試算（rebalance）。"
        "所有寫入工具都要帶這裡回傳的 version；寫入成功後 version 會變，下一次寫入要用新的值。"
        "各項的 editable = true 代表是這個 bot 建立的，才能用 update_* 修改。"
        "金額欄位：amount／balance 是原幣，twdValue、marketValue、costValue 是換算後的台幣。"
    ),
)
async def get_portfolio(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    snap = await snapshot_api.build(ctx.session, ctx.user_id)
    fx = snap.get("fx") or {}
    reb = snap.get("rebalance") or {}
    out: dict[str, Any] = {
        "version": snap["version"],
        "stocks": [],
        "cash": [],
        "liabilities": [],
        "fx": {
            "rates": dict(fx.get("rates") or {"TWD": 1.0}),
            "source": fx.get("source") or "fallback",
        },
        "rebalance": {
            "enabled": bool(reb.get("enabled")),
            "band": reb.get("band"),
            "balanced": bool(reb.get("balanced")),
            "rows": list(reb.get("rows") or []),
        },
    }
    for key, kind, view in (
        ("stocks", "stock", _stock_view),
        ("cash", "cash", lambda row: _only(row, _CASH_FIELDS)),
        ("liabilities", "liability", lambda row: _only(row, _LIABILITY_FIELDS)),
    ):
        rows = snap.get(key) or []
        owned = await ctx.owned_ids(kind, [str(r.get("id") or "") for r in rows])
        for row in rows:
            item = view(row)
            item["editable"] = str(row.get("id") or "") in owned
            out[key].append(item)
    return out


@_register(
    "list_trades",
    scope="portfolio:read",
    description=(
        "列出交易紀錄（買進／賣出的記帳），新的在前。支援依 symbol、side（buy／sell）、"
        "year、startDate、endDate 篩選；summary 是篩選後、截斷前的統計。"
        "每筆有 id、date、side、symbol、shares、price、fee、tax、net、editable，賣出另有 realized（實現損益）。"
    ),
    properties={
        "limit": _LIMIT,
        "symbol": _SYMBOL_FILTER,
        "side": {"type": "string", "enum": ["buy", "sell"], "description": "只看買進（buy）或賣出（sell）（選填）。"},
        "cashId": {"type": "string", "description": "只看扣款／入帳於這個現金帳戶的交易（選填）。"},
        **_DATE_FILTERS,
    },
)
async def list_trades(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    loaded = await trade_store.load(
        ctx.session, ctx.user_id, limit=0, symbol=args.get("symbol") or ""
    )
    rows = _filter_by_date(loaded["trades"], args)
    if "side" in args:
        rows = [r for r in rows if r.get("side") == args["side"]]
    if "cashId" in args:
        cid = args["cashId"].strip()
        rows = [r for r in rows if r.get("cashId") == cid]
    limit = _limit(args)
    page = await _attach_editable(ctx, "trade", rows[:limit])
    return {
        "trades": page,
        "count": len(rows),
        "truncated": len(rows) > limit,
        "summary": trade_logic.summarize(rows),
    }


@_register(
    "list_dividends",
    scope="portfolio:read",
    description=(
        "列出已領股息紀錄，新的在前。支援依 symbol、cashId、year、startDate、endDate 篩選；"
        "summary 是篩選後、截斷前的統計。"
    ),
    properties={
        "limit": _LIMIT,
        "symbol": _SYMBOL_FILTER,
        "cashId": {"type": "string", "description": "只看入帳於這個現金帳戶的股息（選填）。"},
        **_DATE_FILTERS,
    },
)
async def list_dividends(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    loaded = await dividend_store.load(
        ctx.session, ctx.user_id, limit=0, symbol=args.get("symbol") or ""
    )
    rows = _filter_by_date(loaded["dividends"], args)
    if "cashId" in args:
        cid = args["cashId"].strip()
        rows = [r for r in rows if r.get("cashId") == cid]
    limit = _limit(args)
    page = await _attach_editable(ctx, "dividend", rows[:limit])
    return {
        "dividends": page,
        "count": len(rows),
        "truncated": len(rows) > limit,
        "summary": dividend_logic.summarize(rows),
    }


@_register(
    "list_fx_transfers",
    scope="portfolio:read",
    description=(
        "列出換匯與帳戶間轉帳紀錄，新的在前。isFx = true 是換匯，false 是同幣別轉帳。"
        "支援依 cashId（轉出或轉入帳戶）、isFx、year、startDate、endDate 篩選。"
    ),
    properties={
        "limit": _LIMIT,
        "cashId": {"type": "string", "description": "只看涉及這個現金帳戶（轉出或轉入）的紀錄（選填）。"},
        "isFx": {"type": "boolean", "description": "true 只看換匯，false 只看同幣別轉帳（選填）。"},
        **_DATE_FILTERS,
    },
)
async def list_fx_transfers(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    loaded = await fx_store.load(ctx.session, ctx.user_id, limit=0)
    rows = _filter_by_date(loaded["transfers"], args)
    if "cashId" in args:
        cid = args["cashId"].strip()
        rows = [r for r in rows if r.get("fromCashId") == cid or r.get("toCashId") == cid]
    if "isFx" in args:
        rows = [r for r in rows if bool(r.get("isFx")) is args["isFx"]]
    limit = _limit(args)
    page = await _attach_editable(ctx, "fx_transfer", rows[:limit])
    return {
        "transfers": page,
        "count": len(rows),
        "truncated": len(rows) > limit,
        "summary": {
            "count": len(rows),
            "fxCount": sum(1 for r in rows if r.get("isFx")),
            "transferCount": sum(1 for r in rows if not r.get("isFx")),
        },
    }


@_register(
    "list_repayments",
    scope="portfolio:read",
    description=(
        "列出負債的還款紀錄，新的在前。amount 是實付金額，其中 interest 是利息、principal 是減少的本金。"
        "支援依 liabilityId、year、startDate、endDate 篩選。"
    ),
    properties={
        "limit": _LIMIT,
        "liabilityId": {"type": "string", "description": "只看這筆負債的還款紀錄（選填）。"},
        "cashId": {"type": "string", "description": "只看從這個現金帳戶扣款的還款紀錄（選填）。"},
        **_DATE_FILTERS,
    },
)
async def list_repayments(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    loaded = await liability_store.load(ctx.session, ctx.user_id, limit=0)
    rows = _filter_by_date(loaded["repayments"], args)
    if "liabilityId" in args:
        lid = args["liabilityId"].strip()
        rows = [r for r in rows if r.get("liabilityId") == lid]
    if "cashId" in args:
        cid = args["cashId"].strip()
        rows = [r for r in rows if r.get("cashId") == cid]
    limit = _limit(args)
    page = await _attach_editable(ctx, "repayment", rows[:limit])
    return {
        "repayments": page,
        "count": len(rows),
        "truncated": len(rows) > limit,
        "summary": {
            "count": len(rows),
            "totalAmount": round(sum(float(r.get("amount") or 0) for r in rows), 4),
            "totalPrincipal": round(sum(float(r.get("principal") or 0) for r in rows), 4),
            "totalInterest": round(sum(float(r.get("interest") or 0) for r in rows), 4),
        },
    }


# ── 待領股息、待辦總覽與唯讀券商成交 ────────────────────────────────────


@_register(
    "list_dividend_rewards",
    scope="portfolio:read",
    description=(
        "列出尚未領取入帳的「待領股息」清單與總額統計（summary）。"
        "每筆有 id、stockId、symbol、name、amount、note 與 editable（是否為這個 bot 建立）。"
        "實際入帳時請用 claim_dividend_reward。"
    ),
)
async def list_dividend_rewards(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    loaded = await reward_store.load(ctx.session, ctx.user_id)
    rewards = await _attach_editable(ctx, "dividend_reward", loaded["rewards"])
    return {
        "rewards": rewards,
        "count": len(rewards),
        "summary": loaded["summary"],
    }


@_register(
    "create_dividend_reward",
    scope="portfolio:write",
    description=(
        "登記一筆「待領股息」（收到配息通知但還沒入帳時先記下來，不會變動現金與持股累計股息）。"
        "stockId 與 symbol 擇一必填，且必須是目前持有的股票；amount 是待領台幣金額。"
        "要帶 get_portfolio 的 version。之後實際領到錢時用 claim_dividend_reward 入帳。"
    ),
    properties=_REWARD_PROPS,
    required=("amount",),
    write=True,
)
async def create_dividend_reward(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    version = await _check_version(ctx, args)
    out = await reward_store.create(ctx.session, ctx.user_id, _pick(args, _REWARD_KEYS))
    reward = out["reward"]
    ctx.mark_created("dividend_reward", reward["id"])
    return {"version": version, "reward": reward}


@_register(
    "claim_dividend_reward",
    scope="portfolio:write",
    description=(
        "把一筆待領股息（list_dividend_rewards 的 id）領取入帳：轉成正式的已領股息紀錄，"
        "累加該持股的股息並把金額加進 cashId 指定的台幣現金帳戶，同時移除該筆待領項目。"
        "任何待領股息都可以領取入帳（含使用者在 App 建立的）；產生的股息紀錄歸這個 bot 所有。"
        "要帶 get_portfolio 的 version。回傳新的 version 與建立的 dividend 紀錄。"
    ),
    properties={
        "id": {**_ID, "description": "待領股息 id（dvr- 開頭）。"},
        "cashId": {**_ID, "description": "股息入帳的台幣現金帳戶 id（get_portfolio 的 cash[].id）。"},
    },
    required=("id", "cashId"),
    write=True,
)
async def claim_dividend_reward(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    reward_id = args["id"]
    snap = await reward_store.claim(
        ctx.session,
        ctx.user_id,
        reward_id,
        {"cashId": args["cashId"], "version": args["version"]},
    )
    div = snap["dividendResult"]["dividend"]
    await ctx.forget("dividend_reward", reward_id)
    ctx.mark_created("dividend", div["id"])
    return {"version": snap["version"], "dividend": div, "rewardId": reward_id}


@_register(
    "discard_dividend_reward",
    scope="portfolio:write",
    description=(
        "捨棄一筆待領股息（不入帳，直接刪除待領項目）。只能捨棄這個 bot 自己用 "
        "create_dividend_reward 建立的待領股息，其他的會回 not_owned。"
        "要帶 get_portfolio 的 version。"
    ),
    properties={"id": {**_ID, "description": "待領股息 id（rew- 開頭）。"}},
    required=("id",),
    write=True,
)
async def discard_dividend_reward(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    reward_id = args["id"]
    await ctx.require_owned("dividend_reward", reward_id)
    version = await _check_version(ctx, args)
    await reward_store.discard(ctx.session, ctx.user_id, reward_id)
    await ctx.forget("dividend_reward", reward_id)
    return {"ok": True, "removed": reward_id, "version": version}


@_register(
    "get_upcoming_dues",
    scope="portfolio:read",
    description=(
        "一次查詢近期應繳帳單與待辦事項總覽："
        "1. pendingLiabilities：本期尚未繳款且餘額 > 0 的貸款與信用卡（含 dueDate、suggested 建議應繳金額、overduePeriods 逾期期數）；"
        "2. upcomingLiabilities：有設定繳款日、本期已處理完畢的負債與下次繳款日（nextDueDate）；"
        "3. dividendRewards：尚未領取入帳的待領股息清單；"
        "4. 若這把 token 同時有 ledger:read 權限，一併附上 recurringIncomeDue（待收固定收入）與 recurringExpenseDue（待付固定支出）。"
        "使用者問「我最近有哪些帳單要繳」、「有什麼待辦帳務」時優先用這個。"
    ),
)
async def get_upcoming_dues(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    snap = await snapshot_api.build(ctx.session, ctx.user_id)
    rewards = await reward_store.load(ctx.session, ctx.user_id)

    pending_liabilities: list[dict[str, Any]] = []
    upcoming_liabilities: list[dict[str, Any]] = []
    for row in snap.get("liabilities") or []:
        due = row.get("due") or {}
        if not due.get("tracked"):
            continue
        item = _only(row, _LIABILITY_FIELDS)
        if due.get("pending"):
            pending_liabilities.append(item)
        else:
            upcoming_liabilities.append(item)

    out: dict[str, Any] = {
        "today": bot_registry.today().isoformat(),
        "pendingLiabilities": pending_liabilities,
        "upcomingLiabilities": upcoming_liabilities,
        "dividendRewards": rewards["rewards"],
        "dividendRewardsSummary": rewards["summary"],
    }
    if "ledger:read" in ctx.scopes:
        inc = await income_store.load(ctx.session, ctx.user_id)
        exp = await recurring_expense_store.load(ctx.session, ctx.user_id)
        out["recurringIncomeDue"] = inc["due"]
        out["recurringExpenseDue"] = exp["due"]
    return out


@_register(
    "list_broker_deals",
    scope="portfolio:read",
    description=(
        "列出從使用者本機券商 SDK 同步匯入的「券商成交明細」（唯讀，與手動記帳的 list_trades 分開）。"
        "支援依 symbol、side（buy／sell）、year、startDate、endDate 與 limit 篩選。"
    ),
    properties={
        "limit": _LIMIT,
        "symbol": _SYMBOL_FILTER,
        "side": {"type": "string", "enum": ["buy", "sell"], "description": "只看買進（buy）或賣出（sell）（選填）。"},
        **_DATE_FILTERS,
    },
)
async def list_broker_deals(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    loaded = await broker_deal_store.load(ctx.session, ctx.user_id)
    rows = _filter_by_date(loaded["deals"], args)
    if "symbol" in args:
        want = args["symbol"].strip()
        if want:
            rows = [r for r in rows if r.get("symbol") == want]
    if "side" in args:
        rows = [r for r in rows if r.get("side") == args["side"]]
    limit = _limit(args)
    return {
        "deals": rows[:limit],
        "count": len(rows),
        "truncated": len(rows) > limit,
    }


# ── 試算（不寫入）───────────────────────────────────────────────────────


def _trade_body(args: dict[str, Any]) -> dict[str, Any]:
    """賣出一定要講清楚扣哪一批。共用邏輯在「整檔只有一批」時會自己挑，
    bot 不該靠這個猜 —— 要它先讀 get_portfolio 再明確指定。"""
    if args.get("side") == "sell" and not str(args.get("lotId") or "").strip() and not args.get("lotAllocations"):
        raise BotToolError(
            "賣出必須指定要扣的持有批次：請先用 get_portfolio 查 stocks[].lots[].id，"
            "再帶 lotId 或 lotAllocations"
        )
    return _dated(args, _TRADE_KEYS)


@_register(
    "preview_trade",
    scope="portfolio:read",
    description=(
        "試算一筆交易的手續費、證交稅、淨額與（賣出時的）實現損益，不寫入任何資料。"
        "記錄交易前先呼叫這個，把結果給使用者確認後再用同樣的參數呼叫 record_trade。"
        "回傳的 warning 不是空字串時，代表照這樣記錄會被拒絕，要先修正參數。"
        "參數與 record_trade 相同（不需要 version）；賣出一樣必須指定 lotId 或 lotAllocations。只支援台股。"
    ),
    properties=_TRADE_PROPS,
    required=("side", "symbol", "price"),
)
async def preview_trade(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return await trade_store.preview(ctx.session, ctx.user_id, _trade_body(args))


@_register(
    "preview_dividend",
    scope="portfolio:read",
    description=(
        "試算一筆已領股息入帳後的累計股息與現金餘額，不寫入。"
        "warning 不是空字串時代表照這樣記錄會被拒絕。確認後用同樣的參數呼叫 record_dividend。"
    ),
    properties=_DIVIDEND_PROPS,
    required=("cashId", "amount"),
)
async def preview_dividend(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return await dividend_store.preview(ctx.session, ctx.user_id, _dated(args, _DIVIDEND_KEYS))


@_register(
    "preview_fx_transfer",
    scope="portfolio:read",
    description=(
        "試算一筆換匯或帳戶間轉帳：兩邊的幣別、匯率（rate = toAmount ÷ fromAmount）與目前餘額，不寫入。"
        "warning 不是空字串時代表照這樣記錄會被拒絕。確認後用同樣的參數呼叫 record_fx_transfer。"
    ),
    properties=_FX_PROPS,
    required=("fromCashId", "toCashId", "fromAmount", "toAmount"),
)
async def preview_fx_transfer(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return await fx_store.preview(ctx.session, ctx.user_id, _dated(args, _FX_KEYS))


@_register(
    "preview_repayment",
    scope="portfolio:read",
    description=(
        "試算一筆還款：本金與利息的拆分、還款後的負債餘額與扣款帳戶餘額，不寫入。"
        "warning 不是空字串時代表照這樣記錄會被拒絕。確認後用同樣的參數呼叫 record_repayment。"
    ),
    properties=_REPAYMENT_PROPS,
    required=("liabilityId", "amount"),
)
async def preview_repayment(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return await liability_store.preview(ctx.session, ctx.user_id, _dated(args, _REPAYMENT_KEYS))


# ── 記錄流水帳 ──────────────────────────────────────────────────────────


@_register(
    "record_trade",
    scope="portfolio:write",
    description=(
        "記錄一筆已經成交的買進或賣出（只是記帳，不會連到券商，也不會產生任何交易）。"
        "流程：get_portfolio 取 version → preview_trade 試算並請使用者確認 → record_trade。"
        "買進會在該股票下新增一批 lot（沒有這檔就新增持股）；"
        "賣出必須用 lotId 或 lotAllocations 指定要扣的批次，整批賣完該批會消失，整檔賣完持股會從清單移除。"
        "帶 cashId 會同步加減該台幣帳戶的餘額。只支援台股。"
        "回傳新的 version 與建立的交易紀錄 trades（跨批賣出時每批一筆）。"
    ),
    properties=_TRADE_PROPS,
    required=("side", "symbol", "price"),
    write=True,
)
async def record_trade(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    result = await trade_store.record(ctx.session, ctx.user_id, _trade_body(args))
    outcome = result["tradeResult"]
    for row in outcome["trades"]:
        ctx.mark_created("trade", row["id"])
    return {
        "version": result["version"],
        "trades": outcome["trades"],
        "lotClosed": outcome["lotClosed"],
        "stockRemoved": outcome["stockRemoved"],
        "lostDividends": outcome["lostDividends"],
        "cashDelta": outcome["cashDelta"],
    }


@_register(
    "record_dividend",
    scope="portfolio:write",
    description=(
        "記錄一筆已領到的現金股息：累加到該持股的股息，並把金額加進指定的台幣現金帳戶。"
        "流程：get_portfolio 取 version、stockId 與 cashId → preview_dividend → record_dividend。"
        "回傳新的 version 與建立的紀錄。"
    ),
    properties=_DIVIDEND_PROPS,
    required=("cashId", "amount"),
    write=True,
)
async def record_dividend(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    result = await dividend_store.record(ctx.session, ctx.user_id, _dated(args, _DIVIDEND_KEYS))
    row = result["dividendResult"]["dividend"]
    ctx.mark_created("dividend", row["id"])
    return {"version": result["version"], "dividend": row}


@_register(
    "record_fx_transfer",
    scope="portfolio:write",
    description=(
        "記錄一筆換匯或帳戶間轉帳：從 fromCashId 扣 fromAmount、在 toCashId 加 toAmount。"
        "兩個帳戶幣別不同就是換匯。轉出帳戶餘額不足會被拒絕。"
        "流程：get_portfolio 取 version 與帳戶 id → preview_fx_transfer → record_fx_transfer。"
        "回傳新的 version 與建立的紀錄。"
    ),
    properties=_FX_PROPS,
    required=("fromCashId", "toCashId", "fromAmount", "toAmount"),
    write=True,
)
async def record_fx_transfer(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    result = await fx_store.record(ctx.session, ctx.user_id, _dated(args, _FX_KEYS))
    row = result["fxResult"]["transfer"]
    ctx.mark_created("fx_transfer", row["id"])
    return {"version": result["version"], "transfer": row}


@_register(
    "record_repayment",
    scope="portfolio:write",
    description=(
        "記錄一筆負債還款：負債餘額減少 amount − interest；帶 cashId 時同時從該帳戶扣 amount。"
        "流程：get_portfolio 取 version 與 liabilityId → preview_repayment → record_repayment。"
        "回傳新的 version 與建立的紀錄。"
    ),
    properties=_REPAYMENT_PROPS,
    required=("liabilityId", "amount"),
    write=True,
)
async def record_repayment(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    result = await liability_store.record(ctx.session, ctx.user_id, _dated(args, _REPAYMENT_KEYS))
    row = result["repaymentResult"]["repayment"]
    ctx.mark_created("repayment", row["id"])
    return {"version": result["version"], "repayment": row}


# ── 刪除流水帳（限自己建立的）──────────────────────────────────────────

_DELETE_NOTE = (
    "只能刪除這個 bot 自己記錄的那幾筆，其他的會回 not_owned。"
    "刪除只拿掉紀錄本身，**不會**還原持倉、現金或負債餘額；需要的話請另外記一筆反向的紀錄或請使用者自行調整。"
    "要帶 get_portfolio 的 version。"
)


async def _delete_ledger(
    ctx: BotContext,
    args: dict[str, Any],
    kind: str,
    delete: Callable[..., Awaitable[dict[str, Any]]],
) -> dict[str, Any]:
    record_id = args["id"]
    await ctx.require_owned(kind, record_id)
    version = await _check_version(ctx, args)
    await delete(ctx.session, ctx.user_id, record_id)
    await ctx.forget(kind, record_id)
    # 刪流水帳不動持倉，version 不變
    return {"ok": True, "removed": record_id, "version": version}


@_register(
    "delete_trade",
    scope="portfolio:write",
    description="刪除一筆交易紀錄（list_trades 的 id）。" + _DELETE_NOTE,
    properties={"id": {**_ID, "description": "交易紀錄 id。"}},
    required=("id",),
    write=True,
)
async def delete_trade(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return await _delete_ledger(ctx, args, "trade", trade_store.delete)


@_register(
    "delete_dividend",
    scope="portfolio:write",
    description="刪除一筆股息紀錄（list_dividends 的 id）。" + _DELETE_NOTE,
    properties={"id": {**_ID, "description": "股息紀錄 id。"}},
    required=("id",),
    write=True,
)
async def delete_dividend(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return await _delete_ledger(ctx, args, "dividend", dividend_store.delete)


@_register(
    "delete_fx_transfer",
    scope="portfolio:write",
    description="刪除一筆換匯／轉帳紀錄（list_fx_transfers 的 id）。" + _DELETE_NOTE,
    properties={"id": {**_ID, "description": "換匯／轉帳紀錄 id。"}},
    required=("id",),
    write=True,
)
async def delete_fx_transfer(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return await _delete_ledger(ctx, args, "fx_transfer", fx_store.delete)


@_register(
    "delete_repayment",
    scope="portfolio:write",
    description="刪除一筆還款紀錄（list_repayments 的 id）。" + _DELETE_NOTE,
    properties={"id": {**_ID, "description": "還款紀錄 id。"}},
    required=("id",),
    write=True,
)
async def delete_repayment(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return await _delete_ledger(ctx, args, "repayment", liability_store.delete)


# ── 持股 ────────────────────────────────────────────────────────────────


@_register(
    "add_stock_holding",
    scope="portfolio:write",
    description=(
        "新增一檔目前還沒有的持股（用來補登既有部位，不會連動現金，也不留交易紀錄）。"
        "lots 至少一批：每批的股數與每股成本。"
        "已經持有的股票不能再新增 —— 台股加碼請用 record_trade 記錄買進。"
        "流程：get_portfolio 取 version 並確認還沒有這檔 → add_stock_holding。"
        "回傳新的 version 與建立的持股（含 id 與各批 lot 的 id）。"
    ),
    properties={
        "symbol": {"type": "string", "minLength": 1, "description": "代碼：台股如 2330，美股如 AAPL，加密貨幣如 BTC。"},
        "name": {"type": "string", "description": "名稱（選填）。"},
        "market": _MARKET,
        "lots": {"type": "array", "minItems": 1, "items": _LOT_ITEM, "description": "持有批次：[{shares, cost, broker?, note?}, ...]。"},
    },
    required=("symbol", "lots"),
    write=True,
)
async def add_stock_holding(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    if any(lot.get("id") for lot in args["lots"]):
        raise BotToolError("新增持股時不能指定 lot 的 id")
    stock_id = portfolio.new_id("stk")
    body = {**_pick(args, ("symbol", "name", "market", "lots")), "id": stock_id, "version": args["version"]}

    # (user_id, symbol) 是唯一鍵：同一檔再新增一列會撞資料庫，先講清楚
    symbol = portfolio.normalize_stock(body)["symbol"]
    data = await snapshot_api.load_data(ctx.session, ctx.user_id)
    if any(str(s.get("symbol") or "") == symbol for s in data["stocks"]):
        raise BotToolError(f"持股裡已經有 {symbol}：台股加碼請用 record_trade 記錄買進")

    snap = await write_store.create_stock(ctx.session, ctx.user_id, body)
    ctx.mark_created("stock", stock_id)
    return {"version": snap["version"], "stock": _stock_view(_find(snap["stocks"], stock_id, "找不到該持股"))}


@_register(
    "update_stock_holding",
    scope="portfolio:write",
    description=(
        "修改這個 bot 自己用 add_stock_holding 建立的持股（其他的會回 not_owned）。"
        "可以改 name、market，以及用 lots 修改或新增批次：帶 id 的是修改那一批的股數／成本，"
        "不帶 id 的是新增一批；沒列到的批次維持原樣。"
        "不能改代碼，也不能移除批次或把股數改成 0 —— 要減少持有請用 record_trade 記錄賣出。"
        "沒給的欄位維持原值。要帶 get_portfolio 的 version。"
    ),
    properties={
        "id": {**_ID, "description": "持股 id（get_portfolio 的 stocks[].id）。"},
        "name": {"type": "string", "description": "名稱。"},
        "market": _MARKET,
        "lots": {"type": "array", "minItems": 1, "items": _LOT_ITEM, "description": "要修改（帶 id）或新增（不帶 id）的批次。"},
    },
    required=("id",),
    write=True,
)
async def update_stock_holding(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    stock_id = args["id"]
    await ctx.require_owned("stock", stock_id)
    if not any(key in args for key in ("name", "market", "lots")):
        raise BotToolError("沒有要修改的欄位")
    data = await snapshot_api.load_data(ctx.session, ctx.user_id)
    current = _find(data["stocks"], stock_id, "找不到該持股")

    lots = [dict(lot) for lot in current.get("lots") or []]
    by_id = {str(lot["id"]): lot for lot in lots}
    seen: set[str] = set()
    for change in args.get("lots") or []:
        lot_id = str(change.get("id") or "").strip()
        if not lot_id:
            lots.append(_pick(change, ("shares", "cost", "broker", "note")))
        elif lot_id not in by_id:
            # 別檔股票的 lot id 混進來的話，寫回去時會把那一批搬過來
            raise BotToolError(f"這檔持股沒有批次 {lot_id}")
        elif lot_id in seen:
            raise BotToolError("同一批不可重複指定")
        else:
            seen.add(lot_id)
            by_id[lot_id].update(_pick(change, ("shares", "cost", "broker", "note")))

    body = {
        "symbol": current["symbol"],
        "name": args.get("name", current.get("name")),
        "market": args.get("market", current.get("market")),
        "dividends": current.get("dividends"),
        "lots": lots,
        "version": args["version"],
    }
    snap = await write_store.update_stock(ctx.session, ctx.user_id, stock_id, body)
    return {"version": snap["version"], "stock": _stock_view(_find(snap["stocks"], stock_id, "找不到該持股"))}


# ── 現金帳戶 ────────────────────────────────────────────────────────────

_CASH_PROPS: dict[str, Any] = {
    "institution": {"type": "string", "minLength": 1, "description": "帳戶名稱，例如「玉山銀行」。不要放帳號。"},
    "currency": {"type": "string", "description": "幣別代碼，例如 TWD、USD。預設 TWD。"},
    "amount": {"type": "number", "minimum": 0, "description": "目前餘額（該幣別的原幣金額）。預設 0。"},
    "note": _NOTE,
}
_CASH_KEYS = tuple(_CASH_PROPS)


@_register(
    "add_cash_account",
    scope="portfolio:write",
    description=(
        "新增一個現金帳戶（補登既有的存款）。同一家銀行的不同幣別要分開建。"
        "流程：get_portfolio 取 version 並確認還沒有這個帳戶 → add_cash_account。"
        "回傳新的 version 與建立的帳戶（含 id）。"
    ),
    properties=_CASH_PROPS,
    required=("institution",),
    write=True,
)
async def add_cash_account(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    cash_id = portfolio.new_id("cash")
    body = {**_pick(args, _CASH_KEYS), "id": cash_id, "version": args["version"]}
    snap = await write_store.create_cash(ctx.session, ctx.user_id, body)
    ctx.mark_created("cash", cash_id)
    return {
        "version": snap["version"],
        "cash": _only(_find(snap["cash"], cash_id, "找不到該帳戶"), _CASH_FIELDS),
    }


@_register(
    "update_cash_account",
    scope="portfolio:write",
    description=(
        "修改這個 bot 自己用 add_cash_account 建立的現金帳戶（其他的會回 not_owned）："
        "名稱、幣別、餘額、備註。沒給的欄位維持原值。"
        "資金進出請優先用 record_fx_transfer、record_trade 的 cashId 等流水帳工具，這個工具只用來更正。"
        "要帶 get_portfolio 的 version。"
    ),
    properties={"id": {**_ID, "description": "現金帳戶 id（get_portfolio 的 cash[].id）。"}, **_CASH_PROPS},
    required=("id",),
    write=True,
)
async def update_cash_account(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    cash_id = args["id"]
    await ctx.require_owned("cash", cash_id)
    changes = _pick(args, _CASH_KEYS)
    if not changes:
        raise BotToolError("沒有要修改的欄位")
    data = await snapshot_api.load_data(ctx.session, ctx.user_id)
    current = _find(data["cash"], cash_id, "找不到該帳戶")
    body = {**_pick(current, _CASH_KEYS), **changes, "version": args["version"]}
    snap = await write_store.update_cash(ctx.session, ctx.user_id, cash_id, body)
    return {
        "version": snap["version"],
        "cash": _only(_find(snap["cash"], cash_id, "找不到該帳戶"), _CASH_FIELDS),
    }


# ── 負債 ────────────────────────────────────────────────────────────────


@_register(
    "add_liability",
    scope="portfolio:write",
    description=(
        "新增一筆負債（貸款或信用卡）。balance 是目前尚欠的金額。"
        "之後每次還款用 record_repayment 記錄，餘額會跟著減少。"
        "流程：get_portfolio 取 version → add_liability。回傳新的 version 與建立的負債（含 id）。"
    ),
    properties=_LIABILITY_PROPS,
    required=("institution", "balance"),
    write=True,
)
async def add_liability(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    liability_id = portfolio.new_id("lia")
    body = {**_pick(args, _LIABILITY_KEYS), "id": liability_id, "version": args["version"]}
    snap = await liability_store.create_liability(ctx.session, ctx.user_id, body)
    ctx.mark_created("liability", liability_id)
    return {
        "version": snap["version"],
        "liability": _only(_find(snap["liabilities"], liability_id, "找不到該負債"), _LIABILITY_FIELDS),
    }


@_register(
    "update_liability",
    scope="portfolio:write",
    description=(
        "修改這個 bot 自己用 add_liability 建立的負債（其他的會回 not_owned）。沒給的欄位維持原值。"
        "還款請用 record_repayment，不要直接改 balance；這個工具只用來更正資料。"
        "要帶 get_portfolio 的 version。"
    ),
    properties={"id": {**_ID, "description": "負債 id（get_portfolio 的 liabilities[].id）。"}, **_LIABILITY_PROPS},
    required=("id",),
    write=True,
)
async def update_liability(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    liability_id = args["id"]
    await ctx.require_owned("liability", liability_id)
    changes = _pick(args, _LIABILITY_KEYS)
    if not changes:
        raise BotToolError("沒有要修改的欄位")
    data = await snapshot_api.load_data(ctx.session, ctx.user_id)
    current = _find(data["liabilities"], liability_id, "找不到該負債")
    # dueAckDate（忽略本期待繳）不是 bot 能設的欄位，原樣帶回去才不會被清掉
    body = {
        **_pick(current, _LIABILITY_KEYS),
        "dueAckDate": current.get("dueAckDate") or "",
        **changes,
        "version": args["version"],
    }
    snap = await liability_store.update_liability(ctx.session, ctx.user_id, liability_id, body)
    return {
        "version": snap["version"],
        "liability": _only(_find(snap["liabilities"], liability_id, "找不到該負債"), _LIABILITY_FIELDS),
    }


@_register(
    "delete_liability",
    scope="portfolio:write",
    description=(
        "刪除這個 bot 自己用 add_liability 建立的負債（其他的會回 not_owned）。"
        "既有的還款紀錄會保留。要帶 get_portfolio 的 version。回傳新的 version。"
    ),
    properties={"id": {**_ID, "description": "負債 id（get_portfolio 的 liabilities[].id）。"}},
    required=("id",),
    write=True,
)
async def delete_liability(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    liability_id = args["id"]
    await ctx.require_owned("liability", liability_id)
    snap = await liability_store.delete_liability(
        ctx.session, ctx.user_id, liability_id, {"version": args["version"]}
    )
    await ctx.forget("liability", liability_id)
    return {"ok": True, "removed": liability_id, "version": snap["version"]}
