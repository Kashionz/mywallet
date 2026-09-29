"""流水帳：純消費、交易、已領股息、待領股息、換匯／轉帳。

共同性質，改之前先看懂：

- 除了純消費紀錄外，記一筆／領取通常會同時改動持倉／現金。
- **刪一筆不還原任何東西。** 紀錄寫下之後那批 lot 可能已被同步收合、被手動
  編輯、甚至整檔移除，「反向套用」在那些情況下不是失敗就是安靜地寫錯數字。
  UI 的確認框有義務把這件事講出來。
- 所以刪除走 `runtime.proxy_ledger_delete()`（不 bump version），
  記錄／領取走 `runtime.proxy_write()`（帶樂觀鎖）。
- **待領建立／丟棄**不動持倉、不 bump version。

**`trades.py` 是記帳，不是下單。** UI 文案用「記錄」不用「賣出」。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

import dividend_rewards
import dividends
import broker_deals
import expenses
import fx_transfers
import incomes
import recurring_expenses
import runtime
import trades

router = APIRouter()


# --------------------------------------------------------------------------
# 固定收入（純流水，不改 portfolio）
# --------------------------------------------------------------------------


@router.get("/api/incomes")
def list_incomes(year: int = 0, q: str = "") -> dict[str, Any]:
    return incomes.load(year=year, query=q)


def _cache_income_rule(response: dict[str, Any]) -> None:
    row = response.get("rule") if isinstance(response, dict) else None
    if isinstance(row, dict):
        incomes.upsert_rule(row)


def _cache_income_occurrence(response: dict[str, Any]) -> None:
    row = response.get("occurrence") if isinstance(response, dict) else None
    if isinstance(row, dict):
        incomes.upsert_occurrence(row)


@router.post("/api/recurring-incomes")
def create_recurring_income(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(
        "/api/recurring-incomes", "POST", body, _cache_income_rule
    )
    if proxied is not None:
        return proxied
    try:
        return incomes.create_rule(body)
    except incomes.IncomeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/api/recurring-incomes/{rule_id}")
def update_recurring_income(rule_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(
        f"/api/recurring-incomes/{rule_id}", "PUT", body, _cache_income_rule
    )
    if proxied is not None:
        return proxied
    try:
        return incomes.update_rule(rule_id, body)
    except incomes.IncomeError as exc:
        raise HTTPException(status_code=404 if "找不到" in str(exc) else 400, detail=str(exc)) from exc


@router.post("/api/recurring-incomes/{rule_id}/archive")
def archive_recurring_income(rule_id: str) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(
        f"/api/recurring-incomes/{rule_id}/archive", "POST", {}, _cache_income_rule
    )
    if proxied is not None:
        return proxied
    try:
        return incomes.archive_rule(rule_id)
    except incomes.IncomeError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/api/recurring-incomes/{rule_id}/periods/{period}/receive")
def receive_recurring_income(rule_id: str, period: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    path = f"/api/recurring-incomes/{rule_id}/periods/{period}/receive"
    proxied = runtime.proxy_ledger_write(path, "POST", body, _cache_income_occurrence)
    if proxied is not None:
        return proxied
    try:
        return incomes.resolve_period(rule_id, period, "received", body)
    except incomes.IncomeError as exc:
        raise HTTPException(status_code=404 if "找不到" in str(exc) else 400, detail=str(exc)) from exc


@router.post("/api/recurring-incomes/{rule_id}/periods/{period}/skip")
def skip_recurring_income(rule_id: str, period: str, body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    path = f"/api/recurring-incomes/{rule_id}/periods/{period}/skip"
    proxied = runtime.proxy_ledger_write(path, "POST", body, _cache_income_occurrence)
    if proxied is not None:
        return proxied
    try:
        return incomes.resolve_period(rule_id, period, "skipped", body)
    except incomes.IncomeError as exc:
        raise HTTPException(status_code=404 if "找不到" in str(exc) else 400, detail=str(exc)) from exc


@router.put("/api/income-occurrences/{occurrence_id}")
def update_income_occurrence(occurrence_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(
        f"/api/income-occurrences/{occurrence_id}", "PUT", body, _cache_income_occurrence
    )
    if proxied is not None:
        return proxied
    try:
        return incomes.update_occurrence(occurrence_id, body)
    except incomes.IncomeError as exc:
        raise HTTPException(status_code=404 if "找不到" in str(exc) else 400, detail=str(exc)) from exc


@router.delete("/api/income-occurrences/{occurrence_id}")
def remove_income_occurrence(occurrence_id: str) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_delete(
        f"/api/income-occurrences/{occurrence_id}",
        occurrence_id,
        lambda: incomes.delete_occurrence(occurrence_id),
    )
    if proxied is not None:
        return proxied
    try:
        return incomes.delete_occurrence(occurrence_id)
    except incomes.IncomeError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 固定支出（純流水，不改 portfolio）
# --------------------------------------------------------------------------


@router.get("/api/recurring-expenses")
def list_recurring_expenses(year: int = 0, q: str = "") -> dict[str, Any]:
    return recurring_expenses.load(year=year, query=q)


def _cache_recurring_expense_rule(response: dict[str, Any]) -> None:
    row = response.get("rule") if isinstance(response, dict) else None
    if isinstance(row, dict):
        recurring_expenses.upsert_rule(row)


def _cache_expense_occurrence(response: dict[str, Any]) -> None:
    row = response.get("occurrence") if isinstance(response, dict) else None
    if isinstance(row, dict):
        recurring_expenses.upsert_occurrence(row)


@router.post("/api/recurring-expenses")
def create_recurring_expense(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write("/api/recurring-expenses", "POST", body, _cache_recurring_expense_rule)
    if proxied is not None:
        return proxied
    try:
        return recurring_expenses.create_rule(body)
    except recurring_expenses.RecurringExpenseError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/api/recurring-expenses/{rule_id}")
def update_recurring_expense(rule_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(f"/api/recurring-expenses/{rule_id}", "PUT", body, _cache_recurring_expense_rule)
    if proxied is not None:
        return proxied
    try:
        return recurring_expenses.update_rule(rule_id, body)
    except recurring_expenses.RecurringExpenseError as exc:
        raise HTTPException(status_code=404 if "找不到" in str(exc) else 400, detail=str(exc)) from exc


@router.post("/api/recurring-expenses/{rule_id}/archive")
def archive_recurring_expense(rule_id: str) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(f"/api/recurring-expenses/{rule_id}/archive", "POST", {}, _cache_recurring_expense_rule)
    if proxied is not None:
        return proxied
    try:
        return recurring_expenses.archive_rule(rule_id)
    except recurring_expenses.RecurringExpenseError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/api/recurring-expenses/{rule_id}/periods/{period}/pay")
def pay_recurring_expense(rule_id: str, period: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    path = f"/api/recurring-expenses/{rule_id}/periods/{period}/pay"
    proxied = runtime.proxy_ledger_write(path, "POST", body, _cache_expense_occurrence)
    if proxied is not None:
        return proxied
    try:
        return recurring_expenses.resolve_period(rule_id, period, "paid", body)
    except recurring_expenses.RecurringExpenseError as exc:
        raise HTTPException(status_code=404 if "找不到" in str(exc) else 400, detail=str(exc)) from exc


@router.post("/api/recurring-expenses/{rule_id}/periods/{period}/skip")
def skip_recurring_expense(rule_id: str, period: str, body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    path = f"/api/recurring-expenses/{rule_id}/periods/{period}/skip"
    proxied = runtime.proxy_ledger_write(path, "POST", body, _cache_expense_occurrence)
    if proxied is not None:
        return proxied
    try:
        return recurring_expenses.resolve_period(rule_id, period, "skipped", body)
    except recurring_expenses.RecurringExpenseError as exc:
        raise HTTPException(status_code=404 if "找不到" in str(exc) else 400, detail=str(exc)) from exc


@router.put("/api/expense-occurrences/{occurrence_id}")
def update_expense_occurrence(occurrence_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(f"/api/expense-occurrences/{occurrence_id}", "PUT", body, _cache_expense_occurrence)
    if proxied is not None:
        return proxied
    try:
        return recurring_expenses.update_occurrence(occurrence_id, body)
    except recurring_expenses.RecurringExpenseError as exc:
        raise HTTPException(status_code=404 if "找不到" in str(exc) else 400, detail=str(exc)) from exc


@router.delete("/api/expense-occurrences/{occurrence_id}")
def remove_expense_occurrence(occurrence_id: str) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_delete(
        f"/api/expense-occurrences/{occurrence_id}", occurrence_id,
        lambda: recurring_expenses.delete_occurrence(occurrence_id),
    )
    if proxied is not None:
        return proxied
    try:
        return recurring_expenses.delete_occurrence(occurrence_id)
    except recurring_expenses.RecurringExpenseError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 消費紀錄（純流水，不改 portfolio）
# --------------------------------------------------------------------------


@router.get("/api/expenses")
def list_expenses(
    limit: int = 0, year: int = 0, category: str = "", q: str = ""
) -> dict[str, Any]:
    return expenses.load(limit=limit, year=year, category=category, query=q)


def _cache_expense_categories(response: dict[str, Any]) -> None:
    values = response.get("categories") if isinstance(response, dict) else None
    if isinstance(values, list):
        expenses.replace_categories(values)


@router.post("/api/expense-categories")
def create_expense_category(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(
        "/api/expense-categories", "POST", body, _cache_expense_categories
    )
    if proxied is not None:
        return proxied
    try:
        return expenses.add_category(body.get("name"))
    except expenses.ExpenseError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/api/expense-categories")
def remove_expense_category(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(
        "/api/expense-categories",
        "DELETE",
        body,
        _cache_expense_categories,
    )
    if proxied is not None:
        return proxied
    try:
        return expenses.delete_category(body.get("name"))
    except expenses.ExpenseError as exc:
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc


def _cache_expense_response(response: dict[str, Any]) -> None:
    row = response.get("expense") if isinstance(response, dict) else None
    if isinstance(row, dict):
        expenses.upsert_row(row)


@router.post("/api/expenses")
def create_expense(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(
        "/api/expenses", "POST", body, _cache_expense_response
    )
    if proxied is not None:
        return proxied
    try:
        return expenses.record(body)
    except expenses.ExpenseError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/api/expenses/{expense_id}")
def update_expense(expense_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_write(
        f"/api/expenses/{expense_id}", "PUT", body, _cache_expense_response
    )
    if proxied is not None:
        return proxied
    try:
        return expenses.update(expense_id, body)
    except expenses.ExpenseError as exc:
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc


@router.delete("/api/expenses/{expense_id}")
def remove_expense(expense_id: str) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_delete(
        f"/api/expenses/{expense_id}", expense_id, lambda: expenses.delete(expense_id)
    )
    if proxied is not None:
        return proxied
    try:
        return expenses.delete(expense_id)
    except expenses.ExpenseError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 交易紀錄
# --------------------------------------------------------------------------


@router.get("/api/broker-deals")
def list_broker_deals() -> dict[str, Any]:
    """已保存的券商成交；純查詢，不影響記帳交易。"""
    return broker_deals.load()


@router.post("/api/broker-deals/sinopac/sync")
def sync_sinopac_deals() -> dict[str, Any]:
    """人工觸發當日成交查詢；只有已登入的本機 SDK 會被呼叫。"""
    result = runtime.HUB.sinopac.deal_records()
    if not result.get("ok"):
        raise HTTPException(status_code=502, detail=result.get("error") or "查詢永豐成交失敗")
    try:
        rows = broker_deals.parse_records(result["records"])
    except broker_deals.BrokerDealError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if runtime.CFG.cloud_ready:
        saved = runtime.cloud_write("/api/broker-deals/import", "POST", {"deals": rows})
        broker_deals.replace_all(saved["deals"])
        return saved
    return broker_deals.merge(rows)


@router.get("/api/trades")
def list_trades(limit: int = 0, symbol: str = "") -> dict[str, Any]:
    return trades.load(limit=limit, symbol=symbol)


@router.post("/api/trades/preview")
def preview_trade(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """表單的即時試算。費率取自 config.ini，所以計算只實作在後端一次。

    cloud 模式下也走本機（本機持倉快取 + CFG 費率），延遲較低；真正寫入才 proxy。
    """
    try:
        return trades.preview(
            body, fee_discount=runtime.CFG.fee_discount, min_fee=runtime.CFG.min_fee
        )
    except trades.TradeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/trades")
def create_trade(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """記一筆買進或賣出，並同步扣加持倉。"""
    # 新代碼要重抓報價與名稱，所以 clear_quotes
    proxied = runtime.proxy_write(
        "/api/trades", "POST", body, clear_quotes=True, result_key="tradeResult"
    )
    if proxied is not None:
        return proxied

    try:
        outcome = trades.record(
            body, fee_discount=runtime.CFG.fee_discount, min_fee=runtime.CFG.min_fee
        )
    except trades.TradeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    runtime.HUB.clear_cache()
    snapshot = runtime.snapshot()
    snapshot["tradeResult"] = outcome
    return snapshot


@router.put("/api/trades/{trade_id}")
def update_trade(trade_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """編輯交易：反轉舊影響後套用新內容。"""
    proxied = runtime.proxy_write(
        f"/api/trades/{trade_id}", "PUT", body, clear_quotes=True, result_key="tradeResult"
    )
    if proxied is not None:
        return proxied

    try:
        outcome = trades.update(
            trade_id, body, fee_discount=runtime.CFG.fee_discount, min_fee=runtime.CFG.min_fee
        )
    except trades.TradeError as exc:
        # 找不到 → 404；反轉失敗等 → 400
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc

    runtime.HUB.clear_cache()
    snapshot = runtime.snapshot()
    snapshot["tradeResult"] = outcome
    return snapshot


@router.delete("/api/trades/{trade_id}")
def remove_trade(trade_id: str) -> dict[str, Any]:
    """只刪紀錄，持倉不動 —— 理由見 trades.delete() 的說明。"""
    proxied = runtime.proxy_ledger_delete(
        f"/api/trades/{trade_id}", trade_id, lambda: trades.delete(trade_id)
    )
    if proxied is not None:
        return proxied

    try:
        return trades.delete(trade_id)
    except trades.TradeError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 已領股息
# --------------------------------------------------------------------------


@router.get("/api/dividends")
def list_dividends(limit: int = 0, symbol: str = "") -> dict[str, Any]:
    return dividends.load(limit=limit, symbol=symbol)


@router.post("/api/dividends/preview")
def preview_dividend(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return dividends.preview(body)
    except dividends.DividendError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/dividends")
def create_dividend(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """記一筆已領股息：加現金、加該檔 stock.dividends。"""
    proxied = runtime.proxy_write(
        "/api/dividends", "POST", body, result_key="dividendResult"
    )
    if proxied is not None:
        return proxied

    try:
        outcome = dividends.record(body)
    except dividends.DividendError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    snapshot = runtime.snapshot()
    snapshot["dividendResult"] = outcome
    return snapshot


@router.delete("/api/dividends/{dividend_id}")
def remove_dividend(dividend_id: str) -> dict[str, Any]:
    """只刪流水，不還原現金與累計已領股利。"""
    proxied = runtime.proxy_ledger_delete(
        f"/api/dividends/{dividend_id}", dividend_id, lambda: dividends.delete(dividend_id)
    )
    if proxied is not None:
        return proxied

    try:
        return dividends.delete(dividend_id)
    except dividends.DividendError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 股息待領（領取前佇列）
# --------------------------------------------------------------------------


@router.get("/api/dividend-rewards")
def list_dividend_rewards() -> dict[str, Any]:
    return dividend_rewards.load()


@router.post("/api/dividend-rewards")
def create_dividend_reward(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """新增待領；不動現金。雲端開啟時轉送後 pull 對齊本地佇列。"""
    if runtime.CFG.cloud_ready:
        res = runtime.cloud_write("/api/dividend-rewards", "POST", body or {})
        try:
            runtime.AGENT.pull_now()
        except Exception as exc:  # noqa: BLE001
            print(f"[mywallet] 新增待領後 pull 失敗：{exc}")
            reward = res.get("reward") if isinstance(res, dict) else None
            if isinstance(reward, dict) and reward.get("id"):
                try:
                    rows = dividend_rewards.load().get("rewards") or []
                    if not any(str(r.get("id")) == str(reward["id"]) for r in rows):
                        rows = list(rows) + [reward]
                        dividend_rewards.replace_all(rows)
                except Exception:  # noqa: BLE001
                    pass
        return res if isinstance(res, dict) else {"reward": res}

    try:
        return dividend_rewards.create(body)
    except dividend_rewards.DividendError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/api/dividend-rewards/{reward_id}")
def discard_dividend_reward(reward_id: str) -> dict[str, Any]:
    """丟棄待領；不動現金。"""
    proxied = runtime.proxy_ledger_delete(
        f"/api/dividend-rewards/{reward_id}",
        reward_id,
        lambda: dividend_rewards.discard(reward_id),
    )
    if proxied is not None:
        return proxied

    try:
        return dividend_rewards.discard(reward_id)
    except dividend_rewards.DividendError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/api/dividend-rewards/{reward_id}/claim")
def claim_dividend_reward(reward_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """領取：全額入指定台幣帳戶，寫已入帳流水，清掉待領。"""
    proxied = runtime.proxy_write(
        f"/api/dividend-rewards/{reward_id}/claim",
        "POST",
        body,
        result_key="dividendResult",
    )
    if proxied is not None:
        return proxied

    try:
        outcome = dividend_rewards.claim(reward_id, body or {})
    except dividend_rewards.DividendError as exc:
        code = 404 if "找不到這筆待領" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc

    snapshot = runtime.snapshot()
    snapshot["dividendResult"] = outcome
    return snapshot


# --------------------------------------------------------------------------
# 換匯／轉帳
# --------------------------------------------------------------------------


@router.get("/api/fx-transfers")
def list_fx_transfers(limit: int = 0) -> dict[str, Any]:
    return fx_transfers.load(limit=limit)


@router.post("/api/fx-transfers/preview")
def preview_fx_transfer(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return fx_transfers.preview(body)
    except fx_transfers.FxError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/fx-transfers")
def create_fx_transfer(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_write("/api/fx-transfers", "POST", body, result_key="fxResult")
    if proxied is not None:
        return proxied

    try:
        outcome = fx_transfers.record(body)
    except fx_transfers.FxError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    snapshot = runtime.snapshot()
    snapshot["fxResult"] = outcome
    return snapshot


@router.put("/api/fx-transfers/{transfer_id}")
def update_fx_transfer(transfer_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_write(
        f"/api/fx-transfers/{transfer_id}", "PUT", body, result_key="fxResult"
    )
    if proxied is not None:
        return proxied

    try:
        outcome = fx_transfers.update(transfer_id, body)
    except fx_transfers.FxError as exc:
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    snapshot = runtime.snapshot()
    snapshot["fxResult"] = outcome
    return snapshot


@router.delete("/api/fx-transfers/{transfer_id}")
def remove_fx_transfer(transfer_id: str) -> dict[str, Any]:
    proxied = runtime.proxy_ledger_delete(
        f"/api/fx-transfers/{transfer_id}", transfer_id, lambda: fx_transfers.delete(transfer_id)
    )
    if proxied is not None:
        return proxied

    try:
        return fx_transfers.delete(transfer_id)
    except fx_transfers.FxError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
