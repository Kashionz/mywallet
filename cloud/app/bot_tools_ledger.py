"""bot 的收支與總覽工具：單筆收支、批次記帳、分類、固定收支、現金流總結、資產摘要、歷史走勢、AI 健檢紀錄。

工具清單與規則見 `docs/bot-api-design.md`。

這一層只做三件事：把 bot 的參數整理成既有 store 認得的 body、把 store 與共用
`*_logic` 的例外轉成 `BotToolError`、登記「誰建立的」。金額、日期、期別的驗證
都留在 `expense_logic`／`income_logic`／`recurring_expense_logic`，不在這裡重寫。
"""

from __future__ import annotations

import math
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any, Callable

import expense_logic  # /srv/shared/expense_logic.py
import income_logic  # /srv/shared/income_logic.py
import recurring_expense_logic  # /srv/shared/recurring_expense_logic.py

from . import ai_store, bot_registry, expense_store, income_store, recurring_expense_store, snapshot
from .bot_registry import BotContext, BotToolError, Handler
from .models import Expense, ExpenseOccurrence, IncomeOccurrence, RecurringExpense, RecurringIncome

LIST_LIMIT_DEFAULT = 50
LIST_LIMIT_MAX = 200
BATCH_ENTRY_MAX = 20
HISTORY_DAYS_DEFAULT = 30
HISTORY_DAYS_MAX = 3650
AI_LIMIT_DEFAULT = 5

_NOT_FOUND = (
    expense_store.ExpenseNotFound,
    income_store.IncomeNotFound,
    recurring_expense_store.RecurringExpenseNotFound,
)
_INVALID = (
    expense_logic.ExpenseError,
    income_logic.IncomeError,
    recurring_expense_logic.RecurringExpenseError,
)

_TYPE_LABELS = {"string": "字串", "integer": "整數", "number": "數字", "array": "陣列", "object": "物件"}


def _clean(args: Any, schema: dict[str, Any], path: str = "") -> dict[str, Any]:
    """擋掉不認得的參數與型別不對的值；`null` 視同沒給。

    只檢查形狀。拼錯的參數名（`ammount`）若被悄悄略過，update 會變成「成功但
    什麼都沒改」，所以不認得的鍵一律報錯。金額大於 0、日期合不合法仍由共用的
    `*_logic` 判斷。
    """
    where = path.rstrip(".") or "參數"
    if not isinstance(args, dict):
        raise BotToolError(f"{where} 必須是物件")
    properties = schema["properties"]
    unknown = sorted(f"{path}{key}" for key in args if key not in properties)
    if unknown:
        raise BotToolError("不認得的參數：" + "、".join(unknown))
    cleaned: dict[str, Any] = {}
    for key, value in args.items():
        if value is None:
            continue
        field_name = f"{path}{key}"
        spec = properties[key]
        kind = spec["type"]
        if kind == "array":
            if not isinstance(value, list):
                raise BotToolError(f"{field_name} 必須是陣列")
            min_items = int(spec.get("minItems") or 0)
            max_items = int(spec.get("maxItems") or 0)
            if min_items and len(value) < min_items:
                raise BotToolError(f"{field_name} 至少要有 {min_items} 筆")
            if max_items and len(value) > max_items:
                raise BotToolError(f"{field_name} 最多只能有 {max_items} 筆")
            item_spec = spec.get("items") or {}
            if item_spec.get("type") == "object":
                value = [_clean(item, item_spec, f"{field_name}[{idx}].") for idx, item in enumerate(value)]
            cleaned[key] = value
            continue
        if kind == "object":
            cleaned[key] = _clean(value, spec, f"{field_name}.")
            continue
        number = isinstance(value, (int, float)) and not isinstance(value, bool)
        if kind == "string":
            ok = isinstance(value, str)
        elif kind == "integer":
            ok = number and math.isfinite(value) and float(value).is_integer()
            value = int(value) if ok else value
        else:
            # `float(True)` 是 1.0、`float("nan") <= 0` 是 False，共用的 parse 都擋不到
            ok = number and math.isfinite(value)
        if not ok:
            raise BotToolError(f"{field_name} 必須是{_TYPE_LABELS[kind]}")
        if "enum" in spec and value not in spec["enum"]:
            raise BotToolError(f"{field_name} 只能是 " + "、".join(spec["enum"]))
        cleaned[key] = value
    for key in schema.get("required") or ():
        if cleaned.get(key) in (None, ""):
            raise BotToolError(f"缺少必要參數：{path}{key}")
    return cleaned


def _tool(
    name: str,
    *,
    scope: str,
    description: str,
    properties: dict[str, Any],
    required: tuple[str, ...] = (),
    write: bool = False,
) -> Callable[[Handler], Handler]:
    """`bot_registry.tool` 加上這個模組共用的參數檢查與例外轉換。"""
    schema = {
        "type": "object",
        "properties": properties,
        "required": list(required),
        "additionalProperties": False,
    }

    def register(fn: Handler) -> Handler:
        async def handler(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
            cleaned = _clean(args, schema)
            try:
                return await fn(ctx, cleaned)
            except _NOT_FOUND as exc:
                raise BotToolError(str(exc), "not_found") from exc
            except _INVALID as exc:
                raise BotToolError(str(exc)) from exc

        handler.__name__ = fn.__name__
        return bot_registry.tool(
            name, scope=scope, description=description, input_schema=schema, write=write
        )(handler)

    return register


def _today() -> str:
    return bot_registry.today().isoformat()


def _parse_iso_date(raw: str, label: str) -> str:
    text = str(raw or "").strip()
    try:
        parsed = date.fromisoformat(text)
    except ValueError as exc:
        raise BotToolError(f"{label} 必須是 YYYY-MM-DD 格式的合法日期") from exc
    if parsed.isoformat() != text:
        raise BotToolError(f"{label} 必須是 YYYY-MM-DD 格式的合法日期")
    return text


def _require_changes(args: dict[str, Any], identity: tuple[str, ...]) -> dict[str, Any]:
    changes = {key: value for key, value in args.items() if key not in identity}
    if not changes:
        raise BotToolError("請至少提供一個要修改的欄位")
    return changes


def _summarize_entries(rows: list[dict[str, Any]], target_kind: str) -> dict[str, Any]:
    """依指定 kind（expense 或 income）統計筆數、各幣別總額與各分類總額。"""
    filtered = [row for row in rows if expense_logic.row_kind(row) == target_kind]
    currency_totals: dict[str, dict[str, Any]] = {}
    categories: dict[str, dict[str, dict[str, Any]]] = {}

    for row in filtered:
        currency = str(row.get("currency") or "TWD").strip().upper() or "TWD"
        amount = float(row.get("amount") or 0.0)
        total = currency_totals.setdefault(
            currency, {"currency": currency, "amount": 0.0, "count": 0}
        )
        total["amount"] = round(total["amount"] + amount, 4)
        total["count"] += 1

        category = str(row.get("category") or "其他").strip() or "其他"
        by_currency = categories.setdefault(category, {})
        cat_total = by_currency.setdefault(
            currency, {"currency": currency, "amount": 0.0, "count": 0}
        )
        cat_total["amount"] = round(cat_total["amount"] + amount, 4)
        cat_total["count"] += 1

    def currency_key(value: str) -> tuple[int, str]:
        return (0 if value == "TWD" else 1, value)

    return {
        "count": len(filtered),
        "byCurrency": sorted(currency_totals.values(), key=lambda item: currency_key(item["currency"])),
        "byCategory": [
            {
                "category": category,
                "byCurrency": sorted(values.values(), key=lambda item: currency_key(item["currency"])),
            }
            for category, values in sorted(categories.items(), key=lambda item: item[0].casefold())
        ],
    }


# ── 參數說明（多個工具共用）──────────────────────────────────────────────

_AMOUNT = "金額，必須大於 0 的數字，單位是 currency 的幣別（預設新台幣元），不要帶千分位或貨幣符號"
_ACTUAL_AMOUNT = "實際金額，必須大於 0 的數字，單位是規則的幣別，不要帶千分位或貨幣符號"
_CURRENCY = {"type": "string", "description": "幣別代碼，例如 TWD、USD、JPY。沒給就是 TWD"}
_DATE_FORMAT = "格式 YYYY-MM-DD（例如 2026-03-05）"
_MONTH_FORMAT = "格式 YYYY-MM（例如 2026-03）"
_RECURRING_KIND = {
    "type": "string",
    "enum": ["income", "expense"],
    "description": "income = 固定收入（薪資、租金收入等），expense = 固定支出（房租、訂閱、保費等）",
}
_ENTRY_FIELDS: dict[str, Any] = {
    "kind": {
        "type": "string",
        "enum": ["expense", "income"],
        "description": "expense = 支出（預設），income = 單筆收入（例如賣掉二手物品、獎金）",
    },
    "title": {"type": "string", "description": "項目名稱，例如「午餐」、「高鐵票」"},
    "amount": {"type": "number", "description": _AMOUNT},
    "date": {"type": "string", "description": "發生日期，" + _DATE_FORMAT},
    "category": {
        "type": "string",
        "description": "分類名稱，請用 list_categories 回傳的其中一個；沒給就是「其他」",
    },
    "merchant": {"type": "string", "description": "店家或對象，可省略"},
    "currency": _CURRENCY,
    "note": {"type": "string", "description": "備註，可省略"},
}
_RULE_FIELDS: dict[str, Any] = {
    "name": {"type": "string", "description": "規則名稱，例如「薪水」、「房租」、「Netflix」"},
    "expectedAmount": {"type": "number", "description": "每月預期" + _AMOUNT},
    "dayOfMonth": {
        "type": "integer",
        "description": "每月幾號入帳或扣款，1 到 31；該月沒有這一天時算月底",
    },
    "startMonth": {"type": "string", "description": "從哪個月開始，" + _MONTH_FORMAT},
    "endMonth": {
        "type": "string",
        "description": "最後一個月，" + _MONTH_FORMAT + "；沒有結束月份就省略或給空字串",
    },
    "category": {
        "type": "string",
        "description": "分類。固定收入用 list_categories 的 incomeCategories，"
        "固定支出用 categories；沒給就是「其他」",
    },
    "merchant": {"type": "string", "description": "付款對象。只有固定支出（kind=expense）可以給"},
    "currency": _CURRENCY,
    "note": {"type": "string", "description": "備註，可省略"},
}


# ── 分類 ─────────────────────────────────────────────────────────────────


@_tool(
    "list_categories",
    scope="ledger:read",
    description=(
        "列出記帳可用的分類。新增收支或固定收支之前先呼叫，從回傳的名稱裡挑一個，"
        "不要自己發明分類。categories 給支出、單筆收入與固定支出用；"
        "incomeCategories 給固定收入用。不需要參數。"
    ),
    properties={},
)
async def list_categories(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    return {
        "categories": await expense_store.categories(ctx.session, ctx.user_id),
        "incomeCategories": list(income_logic.DEFAULT_CATEGORIES),
    }


@_tool(
    "add_category",
    scope="ledger:write",
    description=(
        "新增一個支出分類。只有在 list_categories 裡沒有合適的分類、而且使用者明確"
        "要求新增時才用。同名分類已存在時不會重複新增。這個 API 不提供刪除分類。"
    ),
    properties={"name": {"type": "string", "description": "分類名稱，1 到 30 個字"}},
    required=("name",),
    write=True,
)
async def add_category(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    name = expense_logic.parse_category_name(args["name"])
    result = await expense_store.add_category(ctx.session, ctx.user_id, name)
    return {"name": name, "categories": result["categories"]}


# ── 單筆收支與批次記帳 ───────────────────────────────────────────────────


@_tool(
    "list_ledger_entries",
    scope="ledger:read",
    description=(
        "查詢單筆收支紀錄（不含固定收支，那個用 list_recurring；若要看單筆＋固定收支的"
        "整體月度或年度報表，請用 get_cashflow_summary）。所有參數都可省略，省略就是不篩選。"
        "結果由新到舊排序；每筆的 editable = true 代表是這個 bot 建立的。count 是符合條件的"
        "總筆數，truncated 為 true 表示還有紀錄沒列出來。expenseSummary 與 incomeSummary "
        "分別是符合條件的單筆支出與單筆收入合計，依幣別與分類加總。"
    ),
    properties={
        "year": {"type": "integer", "description": "只看這個西元年，例如 2026"},
        "month": {"type": "string", "description": "只看這個月份，" + _MONTH_FORMAT},
        "startDate": {"type": "string", "description": "起始日期（含），" + _DATE_FORMAT},
        "endDate": {"type": "string", "description": "結束日期（含），" + _DATE_FORMAT},
        "category": {"type": "string", "description": "只看這個分類，名稱要完全相同"},
        "query": {"type": "string", "description": "關鍵字，比對項目、分類、店家與備註"},
        "kind": {
            "type": "string",
            "enum": ["expense", "income"],
            "description": "只看支出（expense）或只看單筆收入（income）；省略就是兩種都列",
        },
        "limit": {
            "type": "integer",
            "description": f"最多回傳幾筆，1 到 {LIST_LIMIT_MAX}，預設 {LIST_LIMIT_DEFAULT}",
        },
    },
)
async def list_ledger_entries(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    year = args.get("year", 0)
    if "year" in args and not 1900 <= year <= 9999:
        raise BotToolError("year 必須是四位數的西元年")
    month = ""
    if "month" in args:
        month = income_logic.parse_month(args["month"], label="month")
        if year and not month.startswith(f"{year:04d}-"):
            raise BotToolError("year 與 month 不一致")
    start_date = _parse_iso_date(args["startDate"], "startDate") if "startDate" in args else ""
    end_date = _parse_iso_date(args["endDate"], "endDate") if "endDate" in args else ""
    if start_date and end_date and start_date > end_date:
        raise BotToolError("startDate 不可晚於 endDate")

    limit = args.get("limit", LIST_LIMIT_DEFAULT)
    if not 1 <= limit <= LIST_LIMIT_MAX:
        raise BotToolError(f"limit 必須是 1 到 {LIST_LIMIT_MAX}")
    kind = args.get("kind")
    loaded = await expense_store.load(
        ctx.session,
        ctx.user_id,
        year=year,
        category=args.get("category", ""),
        query=args.get("query", ""),
    )
    entries = []
    for row in loaded["expenses"]:
        row_date = str(row.get("date") or "")
        if month and not row_date.startswith(f"{month}-"):
            continue
        if start_date and row_date < start_date:
            continue
        if end_date and row_date > end_date:
            continue
        if kind is not None and expense_logic.row_kind(row) != kind:
            continue
        entries.append(row)

    sliced = entries[:limit]
    owned = await ctx.owned_ids("expense", [str(r.get("id") or "") for r in sliced])
    page = [{**row, "editable": str(row.get("id") or "") in owned} for row in sliced]

    result: dict[str, Any] = {
        "entries": page,
        "count": len(entries),
        "truncated": len(entries) > limit,
    }
    if kind != "income":
        result["expenseSummary"] = _summarize_entries(entries, "expense")
    if kind != "expense":
        result["incomeSummary"] = _summarize_entries(entries, "income")
    return result


@_tool(
    "add_ledger_entry",
    scope="ledger:write",
    description=(
        "記一筆支出或單筆收入。使用者說「午餐 120」、「昨天搭計程車 350」、"
        "「賣掉舊手機收 8000」時用這個；若使用者一次給多筆帳，請改用 add_ledger_entries。"
        "每月固定發生的薪水、房租、訂閱不要用這個，改用 resolve_recurring_period 標記那一期。"
        "必填 title 與 amount；date 沒給就記在台灣時間的今天。回傳 entry，其中的 id 之後修改或刪除要用。"
    ),
    properties=_ENTRY_FIELDS,
    required=("title", "amount"),
    write=True,
)
async def add_ledger_entry(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    body = {**args, "date": args.get("date") or _today()}
    result = await expense_store.record(ctx.session, ctx.user_id, body)
    ctx.mark_created("expense", result["expense"]["id"])
    return {"entry": result["expense"]}


@_tool(
    "add_ledger_entries",
    scope="ledger:write",
    description=(
        f"一次記多筆單筆支出或單筆收入（1 到 {BATCH_ENTRY_MAX} 筆）。使用者一次列出多筆消費"
        "（例如「早餐 65、咖啡 120、晚餐 250」或對帳明細）時用這個。"
        "整批會一起驗證：只要其中一筆格式不合法，整批都不會寫入。"
        "每筆必填 title 與 amount；date 沒給就用台灣時間的今天。回傳 entries 與 count。"
    ),
    properties={
        "entries": {
            "type": "array",
            "minItems": 1,
            "maxItems": BATCH_ENTRY_MAX,
            "description": f"要新增的收支清單，1 到 {BATCH_ENTRY_MAX} 筆",
            "items": {
                "type": "object",
                "properties": _ENTRY_FIELDS,
                "required": ["title", "amount"],
                "additionalProperties": False,
            },
        }
    },
    required=("entries",),
    write=True,
)
async def add_ledger_entries(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    default_date = _today()
    parsed_list = [
        expense_logic.parse({**item, "date": item.get("date") or default_date})
        for item in args["entries"]
    ]
    now = datetime.now(timezone.utc)
    rows: list[Expense] = []
    for parsed in parsed_list:
        row = Expense(
            id=f"exp-{uuid.uuid4().hex[:8]}",
            user_id=ctx.user_id,
            ts=now,
            date=date.fromisoformat(parsed["date"]),
            kind=parsed["kind"],
            title=parsed["title"],
            category=parsed["category"],
            merchant=parsed["merchant"],
            currency=parsed["currency"],
            amount=parsed["amount"],
            note=parsed["note"],
        )
        ctx.session.add(row)
        rows.append(row)
        ctx.mark_created("expense", row.id)
    await ctx.session.commit()
    for row in rows:
        await ctx.session.refresh(row)
    out = [expense_store.expense_to_dict(row) for row in rows]
    return {"entries": out, "count": len(out)}


@_tool(
    "update_ledger_entry",
    scope="ledger:write",
    description=(
        "修改一筆單筆收支。只能改這個 bot 自己建立的紀錄，使用者在 App 裡記的改不了"
        "（會回 not_owned）。只需要給 id 和要改的欄位，沒給的欄位維持原值；"
        "merchant 或 note 給空字串表示清空。"
    ),
    properties={
        "id": {"type": "string", "description": "紀錄的 id（exp- 開頭），來自 add_ledger_entry 或 list_ledger_entries"},
        **_ENTRY_FIELDS,
    },
    required=("id",),
    write=True,
)
async def update_ledger_entry(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    entry_id = args["id"]
    changes = _require_changes(args, ("id",))
    await ctx.require_owned("expense", entry_id)
    row = await ctx.session.get(Expense, entry_id)
    if row is None or row.user_id != ctx.user_id:
        raise BotToolError("找不到這筆收支紀錄", "not_found")
    body = {**expense_store.expense_to_dict(row), **changes}
    result = await expense_store.update(ctx.session, ctx.user_id, entry_id, body)
    return {"entry": result["expense"]}


@_tool(
    "delete_ledger_entry",
    scope="ledger:write",
    description=(
        "刪除一筆單筆收支。只能刪這個 bot 自己建立的紀錄（否則回 not_owned）。"
        "刪除無法復原，使用者明確要求時才用；記錯金額請改用 update_ledger_entry。"
    ),
    properties={"id": {"type": "string", "description": "紀錄的 id（exp- 開頭）"}},
    required=("id",),
    write=True,
)
async def delete_ledger_entry(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    entry_id = args["id"]
    await ctx.require_owned("expense", entry_id)
    result = await expense_store.delete(ctx.session, ctx.user_id, entry_id)
    await ctx.forget("expense", entry_id)
    return result


# ── 固定收入與固定支出 ───────────────────────────────────────────────────


@dataclass(frozen=True)
class _Recurring:
    """固定收入與固定支出兩套 store 形狀相同，差別只有這幾個名字。"""

    label: str
    store: Any
    rule_model: type
    occurrence_model: type
    rule_kind: str
    occurrence_kind: str
    done_status: str
    date_field: str
    has_merchant: bool


_RECURRING = {
    "income": _Recurring(
        label="固定收入",
        store=income_store,
        rule_model=RecurringIncome,
        occurrence_model=IncomeOccurrence,
        rule_kind="recurring_income",
        occurrence_kind="income_occurrence",
        done_status="received",
        date_field="receivedDate",
        has_merchant=False,
    ),
    "expense": _Recurring(
        label="固定支出",
        store=recurring_expense_store,
        rule_model=RecurringExpense,
        occurrence_model=ExpenseOccurrence,
        rule_kind="recurring_expense",
        occurrence_kind="expense_occurrence",
        done_status="paid",
        date_field="paidDate",
        has_merchant=True,
    ),
}


def _recurring(args: dict[str, Any]) -> _Recurring:
    spec = _RECURRING[args["kind"]]
    if "merchant" in args and not spec.has_merchant:
        raise BotToolError("固定收入沒有 merchant 欄位")
    return spec


async def _own_row(ctx: BotContext, model: type, record_id: str, message: str) -> Any:
    row = await ctx.session.get(model, record_id)
    if row is None or row.user_id != ctx.user_id:
        raise BotToolError(message, "not_found")
    return row


@_tool(
    "list_recurring",
    scope="ledger:read",
    description=(
        "列出固定收入或固定支出：rules 是規則（每月預期金額與日期），occurrences 是"
        "已經處理過的各期紀錄，due 是到今天為止還沒處理的期別（state：overdue 已逾期、"
        "due 今天到期、upcoming 本月稍後）。要標記某一期之前先用這個找出規則的 id 與"
        "期別。kind 必填；year 與 query 只篩選 occurrences。"
    ),
    properties={
        "kind": _RECURRING_KIND,
        "year": {"type": "integer", "description": "只看這個西元年的各期紀錄，例如 2026"},
        "query": {"type": "string", "description": "關鍵字，比對各期紀錄的名稱、分類與備註"},
    },
    required=("kind",),
)
async def list_recurring(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    spec = _recurring(args)
    year = args.get("year", 0)
    if "year" in args and not 1900 <= year <= 9999:
        raise BotToolError("year 必須是四位數的西元年")
    loaded = await spec.store.load(
        ctx.session, ctx.user_id, year=year, query=args.get("query", "")
    )
    return {"kind": args["kind"], **loaded}


@_tool(
    "create_recurring_rule",
    scope="ledger:write",
    description=(
        "新增一條每月固定發生的收入或支出規則（薪水、房租、訂閱、保費）。規則只是"
        "「每月預期會發生」，不會自動記帳；實際入帳或扣款後要用 "
        "resolve_recurring_period 標記那一期。必填 kind、name、expectedAmount、"
        "dayOfMonth；startMonth 沒給就從台灣時間的這個月開始。回傳 rule，其中的 id "
        "之後要用。"
    ),
    properties={"kind": _RECURRING_KIND, **_RULE_FIELDS},
    required=("kind", "name", "expectedAmount", "dayOfMonth"),
    write=True,
)
async def create_recurring_rule(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    spec = _recurring(args)
    body = {key: value for key, value in args.items() if key != "kind"}
    body["startMonth"] = body.get("startMonth") or bot_registry.today().strftime("%Y-%m")
    result = await spec.store.create_rule(ctx.session, ctx.user_id, body)
    ctx.mark_created(spec.rule_kind, result["rule"]["id"])
    return result


@_tool(
    "update_recurring_rule",
    scope="ledger:write",
    description=(
        "修改一條固定收入或固定支出規則（例如調薪、房租漲價、改扣款日）。只能改這個 "
        "bot 自己建立的規則（否則回 not_owned）。給 kind、ruleId 和要改的欄位，沒給的"
        "欄位維持原值；endMonth 給空字串表示取消結束月份。已經處理過的各期紀錄不會"
        "跟著變。要停用規則請用 archive_recurring_rule。"
    ),
    properties={
        "kind": _RECURRING_KIND,
        "ruleId": {"type": "string", "description": "規則的 id（固定收入 rin- 開頭、固定支出 rex- 開頭）"},
        **_RULE_FIELDS,
    },
    required=("kind", "ruleId"),
    write=True,
)
async def update_recurring_rule(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    spec = _recurring(args)
    rule_id = args["ruleId"]
    changes = _require_changes(args, ("kind", "ruleId"))
    await ctx.require_owned(spec.rule_kind, rule_id)
    row = await _own_row(ctx, spec.rule_model, rule_id, f"找不到這筆{spec.label}")
    body = {**spec.store.rule_dict(row), **changes}
    return await spec.store.update_rule(ctx.session, ctx.user_id, rule_id, body)


@_tool(
    "archive_recurring_rule",
    scope="ledger:write",
    description=(
        "停用一條固定收入或固定支出規則（離職、退租、取消訂閱）：結束月份鎖在台灣時間"
        "的這個月，之後不再產生待處理的期別，既有紀錄保留。只能停用這個 bot 自己建立"
        "的規則（否則回 not_owned）。"
    ),
    properties={
        "kind": _RECURRING_KIND,
        "ruleId": {"type": "string", "description": "規則的 id（rin- 或 rex- 開頭）"},
    },
    required=("kind", "ruleId"),
    write=True,
)
async def archive_recurring_rule(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    spec = _recurring(args)
    rule_id = args["ruleId"]
    await ctx.require_owned(spec.rule_kind, rule_id)
    return await spec.store.archive_rule(ctx.session, ctx.user_id, rule_id)


@_tool(
    "resolve_recurring_period",
    scope="ledger:write",
    description=(
        "把某條固定收入或固定支出規則的某一期標成已處理。使用者說「這個月薪水入帳了」、"
        "「房租繳了」、「這個月的訂閱不扣」時用這個；任何規則都可以標，包含使用者在 "
        "App 裡建立的。先用 list_recurring 的 rules 與 due 找出 ruleId 與 period。"
        "status：固定收入用 received（已收到）、固定支出用 paid（已支付），兩者都可用 "
        "skipped（這一期略過，不記金額）。標成 received／paid 時，date 沒給就用台灣時間"
        "的今天，amount 沒給就用規則的預期金額；金額與預期不同時務必給 amount。"
        "同一期只能處理一次，重複會報錯。回傳 occurrence，其中的 id 之後修改或刪除要用。"
    ),
    properties={
        "kind": _RECURRING_KIND,
        "ruleId": {"type": "string", "description": "規則的 id（rin- 或 rex- 開頭）"},
        "period": {
            "type": "string",
            "description": "要標記的期別（哪一個月），" + _MONTH_FORMAT + "，必須在規則的有效期間內",
        },
        "status": {
            "type": "string",
            "enum": ["received", "paid", "skipped"],
            "description": "received 只給 kind=income，paid 只給 kind=expense，skipped 兩者皆可",
        },
        "date": {"type": "string", "description": "實際收到或支付的日期，" + _DATE_FORMAT + "；skipped 時忽略"},
        "amount": {"type": "number", "description": _ACTUAL_AMOUNT + "；skipped 時忽略"},
        "merchant": {"type": "string", "description": "這一期的付款對象，只有 kind=expense 可以給；沒給就沿用規則的"},
        "note": {"type": "string", "description": "備註，可省略"},
    },
    required=("kind", "ruleId", "period", "status"),
    write=True,
)
async def resolve_recurring_period(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    spec = _recurring(args)
    status = args["status"]
    if status not in (spec.done_status, "skipped"):
        raise BotToolError(f"{spec.label}的 status 只能是 {spec.done_status} 或 skipped")
    rule = await _own_row(ctx, spec.rule_model, args["ruleId"], f"找不到這筆{spec.label}")
    body: dict[str, Any] = {"note": args.get("note", "")}
    if "merchant" in args:
        body["merchant"] = args["merchant"]
    if status != "skipped":
        body[spec.date_field] = args.get("date") or _today()
        body["amount"] = args.get("amount", float(rule.expected_amount))
    result = await spec.store.resolve(
        ctx.session, ctx.user_id, args["ruleId"], args["period"], status, body
    )
    ctx.mark_created(spec.occurrence_kind, result["occurrence"]["id"])
    return result


@_tool(
    "update_recurring_occurrence",
    scope="ledger:write",
    description=(
        "修改某一期固定收支的處理紀錄（金額記錯、日期記錯）。只能改這個 bot 自己用 "
        "resolve_recurring_period 建立的紀錄（否則回 not_owned）。給 kind、"
        "occurrenceId 和要改的欄位，沒給的維持原值。修改後這一期一律變成已收到／"
        "已支付；原本是 skipped 的紀錄必須給 amount，date 沒給則用台灣時間的今天。"
        "要改回「略過」請先刪除再重新標記。"
    ),
    properties={
        "kind": _RECURRING_KIND,
        "occurrenceId": {"type": "string", "description": "各期紀錄的 id（固定收入 inc- 開頭、固定支出 exo- 開頭）"},
        "date": {"type": "string", "description": "實際收到或支付的日期，" + _DATE_FORMAT},
        "amount": {"type": "number", "description": _ACTUAL_AMOUNT},
        "merchant": {"type": "string", "description": "付款對象，只有 kind=expense 可以給"},
        "note": {"type": "string", "description": "備註；給空字串表示清空"},
    },
    required=("kind", "occurrenceId"),
    write=True,
)
async def update_recurring_occurrence(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    spec = _recurring(args)
    occurrence_id = args["occurrenceId"]
    changes = _require_changes(args, ("kind", "occurrenceId"))
    await ctx.require_owned(spec.occurrence_kind, occurrence_id)
    row = await _own_row(ctx, spec.occurrence_model, occurrence_id, f"找不到這筆{spec.label}紀錄")
    current = spec.store.occurrence_dict(row)
    body: dict[str, Any] = {
        spec.date_field: changes.get("date") or current[spec.date_field] or _today(),
        "amount": changes.get("amount", current["amount"]),
        "note": changes.get("note", current["note"]),
    }
    if "merchant" in changes:
        body["merchant"] = changes["merchant"]
    return await spec.store.update_occurrence(ctx.session, ctx.user_id, occurrence_id, body)


@_tool(
    "delete_recurring_occurrence",
    scope="ledger:write",
    description=(
        "刪除某一期固定收支的處理紀錄，那一期會回到「尚未處理」。只能刪這個 bot 自己"
        "建立的紀錄（否則回 not_owned）。標錯期別或標錯規則時用；只是金額或日期記錯"
        "請用 update_recurring_occurrence。"
    ),
    properties={
        "kind": _RECURRING_KIND,
        "occurrenceId": {"type": "string", "description": "各期紀錄的 id（inc- 或 exo- 開頭）"},
    },
    required=("kind", "occurrenceId"),
    write=True,
)
async def delete_recurring_occurrence(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    spec = _recurring(args)
    occurrence_id = args["occurrenceId"]
    await ctx.require_owned(spec.occurrence_kind, occurrence_id)
    result = await spec.store.delete_occurrence(ctx.session, ctx.user_id, occurrence_id)
    await ctx.forget(spec.occurrence_kind, occurrence_id)
    return result


# ── 月度／年度現金流總結 ─────────────────────────────────────────────────


@_tool(
    "get_cashflow_summary",
    scope="ledger:read",
    description=(
        "彙總某一個月份（period，預設台灣時間本月）或整年度（year）的收支現金流："
        "整合「單筆收支（list_ledger_entries）」與「已處理的固定收支（list_recurring）」，"
        "依幣別算出單筆收入、固定收入、總收入、單筆支出、固定支出、總支出與淨現金流"
        "（netCashflow = totalIncome − totalExpense），以及合併後的支出分類排行"
        "（expenseByCategory）與尚未處理的固定收支（pendingRecurring）。"
        "使用者問「我這個月花了多少」、「10 月結餘多少」、「今年各分類花費」時優先用這個。"
    ),
    properties={
        "period": {
            "type": "string",
            "description": "要看的月份，" + _MONTH_FORMAT + "；與 year 擇一，都省略時預設台灣時間本月",
        },
        "year": {
            "type": "integer",
            "description": "要看的整年西元年（例如 2026）；與 period 擇一",
        },
    },
)
async def get_cashflow_summary(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    if "period" in args and "year" in args:
        raise BotToolError("period 與 year 請擇一提供")
    year = args.get("year", 0)
    if "year" in args and not 1900 <= year <= 9999:
        raise BotToolError("year 必須是四位數的西元年")
    period = ""
    if "period" in args:
        period = income_logic.parse_month(args["period"], label="period")
    elif not year:
        period = bot_registry.today().strftime("%Y-%m")

    prefix = f"{period}-" if period else f"{year:04d}-"
    period_prefix = period if period else f"{year:04d}-"

    exp_loaded = await expense_store.load(ctx.session, ctx.user_id, year=year if year else 0)
    inc_loaded = await income_store.load(ctx.session, ctx.user_id, year=year if year else 0)
    rec_exp_loaded = await recurring_expense_store.load(ctx.session, ctx.user_id, year=year if year else 0)

    entries = [row for row in exp_loaded["expenses"] if str(row.get("date") or "").startswith(prefix)]
    inc_occs = [
        row for row in inc_loaded["occurrences"]
        if (row.get("period") == period if period else str(row.get("period") or "").startswith(period_prefix))
        and row.get("status") == "received"
    ]
    exp_occs = [
        row for row in rec_exp_loaded["occurrences"]
        if (row.get("period") == period if period else str(row.get("period") or "").startswith(period_prefix))
        and row.get("status") == "paid"
    ]

    by_ccy: dict[str, dict[str, Any]] = {}

    def _bucket(ccy: str) -> dict[str, Any]:
        code = str(ccy or "TWD").strip().upper() or "TWD"
        return by_ccy.setdefault(
            code,
            {
                "currency": code,
                "oneOffIncome": 0.0,
                "oneOffIncomeCount": 0,
                "recurringIncomeReceived": 0.0,
                "recurringIncomeCount": 0,
                "totalIncome": 0.0,
                "oneOffExpense": 0.0,
                "oneOffExpenseCount": 0,
                "recurringExpensePaid": 0.0,
                "recurringExpenseCount": 0,
                "totalExpense": 0.0,
                "netCashflow": 0.0,
            },
        )

    cat_totals: dict[tuple[str, str], dict[str, Any]] = {}

    def _add_expense_cat(ccy: str, cat: str, amount: float) -> None:
        code = str(ccy or "TWD").strip().upper() or "TWD"
        name = str(cat or "其他").strip() or "其他"
        item = cat_totals.setdefault(
            (code, name),
            {"currency": code, "category": name, "amount": 0.0, "count": 0},
        )
        item["amount"] = round(item["amount"] + amount, 4)
        item["count"] += 1

    for row in entries:
        b = _bucket(row.get("currency", "TWD"))
        amt = float(row.get("amount") or 0.0)
        if expense_logic.row_kind(row) == "income":
            b["oneOffIncome"] = round(b["oneOffIncome"] + amt, 4)
            b["oneOffIncomeCount"] += 1
        else:
            b["oneOffExpense"] = round(b["oneOffExpense"] + amt, 4)
            b["oneOffExpenseCount"] += 1
            _add_expense_cat(b["currency"], row.get("category", "其他"), amt)

    for row in inc_occs:
        b = _bucket(row.get("currency", "TWD"))
        amt = float(row.get("amount") or 0.0)
        b["recurringIncomeReceived"] = round(b["recurringIncomeReceived"] + amt, 4)
        b["recurringIncomeCount"] += 1

    for row in exp_occs:
        b = _bucket(row.get("currency", "TWD"))
        amt = float(row.get("amount") or 0.0)
        b["recurringExpensePaid"] = round(b["recurringExpensePaid"] + amt, 4)
        b["recurringExpenseCount"] += 1
        _add_expense_cat(b["currency"], row.get("category", "其他"), amt)

    for b in by_ccy.values():
        b["totalIncome"] = round(b["oneOffIncome"] + b["recurringIncomeReceived"], 4)
        b["totalExpense"] = round(b["oneOffExpense"] + b["recurringExpensePaid"], 4)
        b["netCashflow"] = round(b["totalIncome"] - b["totalExpense"], 4)

    def _ccy_key(code: str) -> tuple[int, str]:
        return (0 if code == "TWD" else 1, code)

    sorted_ccy = sorted(by_ccy.values(), key=lambda x: _ccy_key(x["currency"]))

    expense_by_category = []
    for item in sorted(
        cat_totals.values(),
        key=lambda x: (_ccy_key(x["currency"]), -x["amount"], x["category"]),
    ):
        total_exp = by_ccy[item["currency"]]["totalExpense"]
        pct = round(item["amount"] / total_exp * 100, 2) if total_exp > 0 else 0.0
        expense_by_category.append({**item, "percent": pct})

    due_incomes = [
        d for d in inc_loaded["due"]
        if (d.get("period") == period if period else str(d.get("period") or "").startswith(period_prefix))
    ]
    due_expenses = [
        d for d in rec_exp_loaded["due"]
        if (d.get("period") == period if period else str(d.get("period") or "").startswith(period_prefix))
    ]

    return {
        "period": period or None,
        "year": year or None,
        "byCurrency": sorted_ccy,
        "expenseByCategory": expense_by_category,
        "pendingRecurring": {
            "income": due_incomes,
            "expense": due_expenses,
        },
    }


# ── 資產摘要、歷史走勢与 AI 健檢報告 ─────────────────────────────────────


def _freshness_notes(freshness: dict[str, Any]) -> list[str]:
    """把新鮮度的四個事實翻成 bot 可以直接轉述的句子。沒有問題就是空陣列。"""
    notes: list[str] = []
    if freshness.get("agent") != "online":
        notes.append("目前聯絡不上使用者的本機，數字停在最後一次同步的時間（agentSeenAt）")
    if freshness.get("basis") != "quote":
        notes.append("沒有行情來源，持股市值是用成本價估算的，不代表目前市價")
    if freshness.get("rates") != "live":
        note = "匯率是離線備援值，外幣資產換算成新台幣可能不準"
        missing = freshness.get("missingRates") or []
        if missing:
            note += "；這些幣別沒有匯率、被當成 1:1：" + "、".join(missing)
        notes.append(note)
    return notes


@_tool(
    "get_summary",
    scope="summary:read",
    description=(
        "取得資產總覽：淨資產（netWorth）、總資產（totalAssets）、總負債"
        "（totalLiabilities）、整體持股成本與市值、未實現損益（unrealized／unrealizedPct）、"
        "扣稅費後淨損益（netUnrealized／netUnrealizedPct）、累計已領股息（dividends）、"
        "含息總損益（totalPl／totalPlPct）、今日損益（dayPl／dayPlPct），以及各資產類別"
        "的金額（value）及占總資產的百分比（percent，0 到 100）。金額一律是換算後的新台幣元。"
        "不含逐筆持股、帳戶與券商。回答前請看 freshness 與 notes：notes 不是空的就代表"
        "數字有保留，要一併告訴使用者。不需要參數。"
    ),
    properties={},
)
async def get_summary(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    snap = await snapshot.build(ctx.session, ctx.user_id)
    # 雲端還沒收過任何資料時 compute() 一樣會回出全 0 的 totals。那不是「資產為 0」，
    # 是「還沒同步」，照實回會讓 bot 告訴使用者他身無分文。
    if not (snap.get("stocks") or snap.get("cash") or snap.get("liabilities")):
        raise BotToolError("雲端還沒有任何持股、現金或負債資料，無法計算資產摘要", "unavailable")
    totals = snap["totals"]
    freshness = snap["freshness"]
    # 逐欄挑，不是整包轉送：snapshot 多疊一個含帳戶名稱的欄位時不會跟著流出去
    return {
        "currency": "TWD",
        "netWorth": totals["netWorth"],
        "totalAssets": totals["total"],
        "totalLiabilities": totals["liabilities"],
        "stockMarketValue": totals["stockMarketValue"],
        "stockCostValue": totals["stockCostValue"],
        "cashTwd": totals["cashTwd"],
        "unrealized": totals["unrealized"],
        "unrealizedPct": totals["unrealizedPct"],
        "netUnrealized": totals["netUnrealized"],
        "netUnrealizedPct": totals["netUnrealizedPct"],
        "dividends": totals["dividends"],
        "totalPl": totals["totalPl"],
        "totalPlPct": totals["totalPlPct"],
        "dayPl": totals["dayPl"],
        "dayPlPct": totals["dayPlPct"],
        "allocation": [
            {
                "key": row["key"],
                "label": row["label"],
                "value": row["value"],
                "percent": row["percent"],
            }
            for row in snap["allocation"]
        ],
        "freshness": {
            "quotesAt": freshness["quotesAt"],
            "agentSeenAt": freshness["agentSeenAt"],
            "agent": freshness["agent"],
            "basis": freshness["basis"],
            "rates": freshness["rates"],
            "missingRates": list(freshness["missingRates"]),
        },
        "notes": _freshness_notes(freshness),
    }


def _downsample_points(points: list[dict[str, Any]], granularity: str) -> list[dict[str, Any]]:
    if granularity == "daily" or len(points) <= 2:
        return points
    buckets: dict[Any, dict[str, Any]] = {}
    for pt in points:
        d = date.fromisoformat(str(pt["date"]))
        if granularity == "weekly":
            iso = d.isocalendar()
            key: Any = (iso[0], iso[1])
        else:
            key = str(pt["date"])[:7]
        buckets[key] = pt
    sampled = list(buckets.values())
    if points[0]["date"] != sampled[0]["date"]:
        sampled.insert(0, points[0])
    return sampled


_HISTORY_POINT_KEYS = (
    "date",
    "netWorth",
    "total",
    "stockMarketValue",
    "stockCostValue",
    "cashTwd",
    "liabilities",
    "unrealized",
    "netUnrealized",
    "dividends",
)


@_tool(
    "get_history",
    scope="summary:read",
    description=(
        "查詢每日資產與淨值的歷史走勢：回傳區間起訖日、總資產與淨資產的區間漲跌金額與百分比"
        "（totalChange／totalChangePct、netWorthChange／netWorthChangePct）、區間最高與最低點"
        "（highPoint／lowPoint），以及歷史資料點序列（points）。"
        "使用者問「我這個月資產成長多少」、「過去半年淨值走勢」時用這個。"
        f"days 預設 {HISTORY_DAYS_DEFAULT} 天（給 0 代表全部歷史）；長天期可把 granularity 設為 "
        "weekly 或 monthly 以取每週／每月最後一筆。"
    ),
    properties={
        "days": {
            "type": "integer",
            "description": f"往回看幾天，0 到 {HISTORY_DAYS_MAX}（0 代表全部歷史），預設 {HISTORY_DAYS_DEFAULT}",
        },
        "granularity": {
            "type": "string",
            "enum": ["daily", "weekly", "monthly"],
            "description": "資料點密度：daily 每日（預設）、weekly 每週最後一筆、monthly 每月最後一筆",
        },
    },
)
async def get_history(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    days = args.get("days", HISTORY_DAYS_DEFAULT)
    if not 0 <= days <= HISTORY_DAYS_MAX:
        raise BotToolError(f"days 必須是 0 到 {HISTORY_DAYS_MAX}")
    granularity = args.get("granularity", "daily")
    loaded = await snapshot.load_history(ctx.session, ctx.user_id, days)
    raw_points = loaded["points"]
    if not raw_points:
        raise BotToolError("目前還沒有任何歷史淨值紀錄", "unavailable")

    clean_points = [{k: pt.get(k) for k in _HISTORY_POINT_KEYS} for pt in raw_points]
    first = clean_points[0]
    last = clean_points[-1]

    nw_change = None
    nw_change_pct = None
    if isinstance(first.get("netWorth"), (int, float)) and isinstance(last.get("netWorth"), (int, float)):
        base_nw = float(first["netWorth"])
        nw_change = round(float(last["netWorth"]) - base_nw, 2)
        nw_change_pct = round(nw_change / base_nw * 100, 2) if base_nw else 0.0

    def _metric(pt: dict[str, Any]) -> float:
        nw = pt.get("netWorth")
        if isinstance(nw, (int, float)):
            return float(nw)
        return float(pt.get("total") or 0.0)

    high_pt = max(clean_points, key=_metric)
    low_pt = min(clean_points, key=_metric)
    sampled = _downsample_points(clean_points, granularity)

    return {
        "currency": "TWD",
        "granularity": granularity,
        "firstDate": loaded["firstDate"],
        "lastDate": loaded["lastDate"],
        "totalPoints": loaded["count"],
        "count": len(sampled),
        "totalChange": loaded["change"],
        "totalChangePct": loaded["changePct"],
        "netWorthChange": nw_change,
        "netWorthChangePct": nw_change_pct,
        "highPoint": {
            "date": high_pt["date"],
            "netWorth": high_pt["netWorth"],
            "total": high_pt["total"],
        },
        "lowPoint": {
            "date": low_pt["date"],
            "netWorth": low_pt["netWorth"],
            "total": low_pt["total"],
        },
        "points": sampled,
    }


@_tool(
    "list_ai_analyses",
    scope="summary:read",
    description=(
        "讀取使用者過去在 App 裡產生的 AI 資產健檢報告（唯讀歷史紀錄，不會觸發新的 AI 分析）。"
        f"結果由新到舊排序，limit 預設 {AI_LIMIT_DEFAULT}，上限 {ai_store.KEEP}。"
    ),
    properties={
        "limit": {
            "type": "integer",
            "description": f"最多回傳幾份報告，1 到 {ai_store.KEEP}，預設 {AI_LIMIT_DEFAULT}",
        }
    },
)
async def list_ai_analyses(ctx: BotContext, args: dict[str, Any]) -> dict[str, Any]:
    limit = args.get("limit", AI_LIMIT_DEFAULT)
    if not 1 <= limit <= ai_store.KEEP:
        raise BotToolError(f"limit 必須是 1 到 {ai_store.KEEP}")
    return await ai_store.load(ctx.session, ctx.user_id, limit)
