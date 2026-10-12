"""bot 的收支工具：單筆收支、分類、固定收入與固定支出、資產摘要。

工具清單與規則見 `docs/bot-api-design.md`。

這一層只做三件事：把 bot 的參數整理成既有 store 認得的 body、把 store 與共用
`*_logic` 的例外轉成 `BotToolError`、登記「誰建立的」。金額、日期、期別的驗證
都留在 `expense_logic`／`income_logic`／`recurring_expense_logic`，不在這裡重寫。
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Callable

import expense_logic  # /srv/shared/expense_logic.py
import income_logic  # /srv/shared/income_logic.py
import recurring_expense_logic  # /srv/shared/recurring_expense_logic.py

from . import bot_registry, expense_store, income_store, recurring_expense_store, snapshot
from .bot_registry import BotContext, BotToolError, Handler
from .models import Expense, ExpenseOccurrence, IncomeOccurrence, RecurringExpense, RecurringIncome

LIST_LIMIT_DEFAULT = 50
LIST_LIMIT_MAX = 200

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

_TYPE_LABELS = {"string": "字串", "integer": "整數", "number": "數字"}


def _clean(args: Any, schema: dict[str, Any]) -> dict[str, Any]:
    """擋掉不認得的參數與型別不對的值；`null` 視同沒給。

    只檢查形狀。拼錯的參數名（`ammount`）若被悄悄略過，update 會變成「成功但
    什麼都沒改」，所以不認得的鍵一律報錯。金額大於 0、日期合不合法仍由共用的
    `*_logic` 判斷。
    """
    if not isinstance(args, dict):
        raise BotToolError("參數必須是物件")
    properties = schema["properties"]
    unknown = sorted(str(key) for key in args if key not in properties)
    if unknown:
        raise BotToolError("不認得的參數：" + "、".join(unknown))
    cleaned: dict[str, Any] = {}
    for key, value in args.items():
        if value is None:
            continue
        spec = properties[key]
        kind = spec["type"]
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
            raise BotToolError(f"{key} 必須是{_TYPE_LABELS[kind]}")
        if "enum" in spec and value not in spec["enum"]:
            raise BotToolError(f"{key} 只能是 " + "、".join(spec["enum"]))
        cleaned[key] = value
    for key in schema["required"]:
        if cleaned.get(key) in (None, ""):
            raise BotToolError(f"缺少必要參數：{key}")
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


def _require_changes(args: dict[str, Any], identity: tuple[str, ...]) -> dict[str, Any]:
    changes = {key: value for key, value in args.items() if key not in identity}
    if not changes:
        raise BotToolError("請至少提供一個要修改的欄位")
    return changes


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


# ── 單筆收支 ─────────────────────────────────────────────────────────────


@_tool(
    "list_ledger_entries",
    scope="ledger:read",
    description=(
        "查詢單筆收支紀錄（不含固定收支，那個用 list_recurring）。所有參數都可省略，"
        "省略就是不篩選。結果由新到舊排序；count 是符合條件的總筆數，truncated 為 true "
        "表示還有紀錄沒列出來，請縮小條件或調高 limit。expenseSummary 是符合條件的"
        "支出合計（不含收入），依幣別與分類加總，金額單位是各自的幣別。"
    ),
    properties={
        "year": {"type": "integer", "description": "只看這個西元年，例如 2026"},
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
    entries = [
        row for row in loaded["expenses"] if kind is None or expense_logic.row_kind(row) == kind
    ]
    result: dict[str, Any] = {
        "entries": entries[:limit],
        "count": len(entries),
        "truncated": len(entries) > limit,
    }
    if kind != "income":
        summary = loaded["summary"]
        result["expenseSummary"] = {
            "count": summary["count"],
            "byCurrency": summary["byCurrency"],
            "byCategory": summary["byCategory"],
        }
    return result


@_tool(
    "add_ledger_entry",
    scope="ledger:write",
    description=(
        "記一筆支出或單筆收入。使用者說「午餐 120」、「昨天搭計程車 350」、"
        "「賣掉舊手機收 8000」時用這個。每月固定發生的薪水、房租、訂閱不要用這個，"
        "改用 resolve_recurring_period 標記那一期。必填 title 與 amount；"
        "date 沒給就記在台灣時間的今天。回傳 entry，其中的 id 之後修改或刪除要用。"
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


# ── 資產摘要 ─────────────────────────────────────────────────────────────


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
        "（totalLiabilities）與各資產類別的金額（value）及占總資產的百分比（percent，"
        "0 到 100）。金額一律是換算後的新台幣元。使用者問「我現在有多少錢」、「股票占"
        "幾成」時用這個。不含逐筆持股、帳戶與券商。回答前請看 freshness 與 notes："
        "notes 不是空的就代表數字有保留，要一併告訴使用者。不需要參數。"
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
