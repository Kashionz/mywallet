"""把本機的持倉、歷史與交易紀錄遷移到雲端。

一次性工具，**使用者自己在終端機執行**，App 不會呼叫它。整份資產配置不該多
一條路徑：不從瀏覽器上傳，也不讓雲端來讀本機檔案。

用法（在 backend 目錄下執行）：

    python tools/cloud_migrate.py --check           # 只比對，不寫入
    python tools/cloud_migrate.py --push            # 只新增與更新，永不刪
    python tools/cloud_migrate.py --push --prune    # 額外刪掉雲端多出來的持倉

交易列依 id upsert，**不 re-apply 持倉**（持倉以 portfolio 為準）。`--prune`
只動 stocks/lots/cash，不動 trade。

`base_url` 與 `agent_token` 直接讀 `config.ini` 的 `[cloud]` 段，不用打在指令上。

---

## 為什麼 --check 不比市值

第一版的想法是「比對兩邊 `/api/snapshot` 的 `totals` 到小數第 2 位」。**那個靶
是錯的** —— `totals.total` 的輸入裡有一個會自己動的變數（報價），本機打 API 與
雲端算出結果之間隔著幾秒，盤中價格就變了；`cashTwd` 依賴匯率，同樣浮動。

而遷移要驗證的根本不是市值，是**持倉有沒有搬對**。拿含浮動輸入的數字當驗收
標準，只會得到一個時紅時綠、兩週後被關掉的檢查。

所以這裡逐筆比對原始持倉，每個欄位重跑都是同樣結果。而且比原方案更嚴格：比
`totals` 只能發現總額對不上，兩個 lot 的股數互換而總數相同它抓不到，逐筆比
抓得到。

「兩邊算出來一樣」是另一件事，由 `cloud/test_snapshot.py` 用固定 fixture 驗，
不走網路。

## 為什麼刪除要獨立旗標

CLAUDE.md 規則 3 對 `sync.py` 定的原則是「移除走獨立的參數」，因為那是唯一會
讓持倉變少的路徑。這個專案被靜默覆蓋咬過一次（009816 從 7000 股變 335 股）。
遷移面對同一類風險，套同一條原則。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

# 讓腳本可以直接 import backend 的模組
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import history  # noqa: E402
import expenses  # noqa: E402
import incomes  # noqa: E402
import recurring_expenses  # noqa: E402
import liabilities  # noqa: E402
import portfolio  # noqa: E402
import settings  # noqa: E402
import trades  # noqa: E402
import user_profile  # noqa: E402

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass


TIMEOUT = 60


# ── 本機這一側 ───────────────────────────────────────────────────────────


def local_export() -> dict[str, Any]:
    """把本機的持倉整理成跟雲端 `/api/agent/export` 一樣的形狀，好逐欄比。

    `sortOrder` 用陣列位置 —— 本機的 stocks 是有序陣列，雲端用 `sort_order`
    欄位保存同一件事。
    """
    data = portfolio.load()
    return {
        "stocks": [
            {
                "id": str(s.get("id") or ""),
                "symbol": str(s.get("symbol") or ""),
                "name": str(s.get("name") or ""),
                "market": str(s.get("market") or "TSE"),
                "dividends": float(s.get("dividends") or 0),
                "sortOrder": order,
                "lots": [
                    {
                        "id": str(lot.get("id") or ""),
                        "shares": float(lot.get("shares") or 0),
                        "cost": float(lot.get("cost") or 0),
                        "broker": str(lot.get("broker") or ""),
                        "note": str(lot.get("note") or ""),
                        "dca": bool(lot.get("dca")),
                    }
                    for lot in (s.get("lots") or [])
                ],
            }
            for order, s in enumerate(data.get("stocks") or [])
        ],
        "cash": [
            {
                "id": str(c.get("id") or ""),
                "institution": str(c.get("institution") or ""),
                "currency": str(c.get("currency") or "TWD").upper(),
                "amount": float(c.get("amount") or 0),
                "note": str(c.get("note") or ""),
            }
            for c in (data.get("cash") or [])
        ],
        "liabilities": [
            {
                "id": str(l.get("id") or ""),
                "kind": str(l.get("kind") or "loan"),
                "institution": str(l.get("institution") or ""),
                "currency": str(l.get("currency") or "TWD").upper(),
                "balance": float(l.get("balance") or 0),
                "rate": float(l.get("rate") or 0),
                "monthlyPayment": float(l.get("monthlyPayment") or 0),
                "termMonths": int(l.get("termMonths") or 0),
                "dueDay": int(l.get("dueDay") or 0),
                "cashId": str(l.get("cashId") or ""),
                "dueAckDate": str(l.get("dueAckDate") or ""),
                "note": str(l.get("note") or ""),
            }
            for l in (data.get("liabilities") or [])
        ],
        "targets": data.get("targets") or {"stock": 0, "cash": 0},
    }


def local_history() -> list[dict[str, Any]]:
    """每日一筆（已去重）。`date` 原樣沿用 —— 雲端不會自己算日期。"""
    return list(history.load().get("points") or [])


def local_trades() -> list[dict[str, Any]]:
    """本機 `trades.jsonl` 全列。

    雲端 import **只寫 trade 列、不 re-apply 持倉** —— 持倉已由 portfolio
    那一段搬過去；流水帳是既成事實的副本。
    """
    return list(trades.load().get("trades") or [])


def local_repayments() -> list[dict[str, Any]]:
    """本機 `repayments.jsonl` 全列。不 re-apply 負債餘額。"""
    return list(liabilities.load().get("repayments") or [])


def local_dividend_rewards() -> list[dict[str, Any]]:
    """本機 `dividend_rewards.jsonl` 全列。不入帳。"""
    import dividend_rewards

    return list(dividend_rewards.load().get("rewards") or [])


def local_dividends() -> list[dict[str, Any]]:
    """本機 `dividends.jsonl` 全列。不重複入帳。"""
    import dividends

    return list(dividends.load().get("dividends") or [])


def local_fx_transfers() -> list[dict[str, Any]]:
    """本機 `fx_transfers.jsonl` 全列。不重複改現金。"""
    import fx_transfers

    return list(fx_transfers.load().get("transfers") or [])


def local_expenses() -> list[dict[str, Any]]:
    """本機 `expenses.jsonl` 全列；純流水，不影響任何餘額。"""
    return list(expenses.load().get("expenses") or [])


def local_expense_categories() -> list[str]:
    return expenses.load_categories()


def local_profile() -> dict[str, str] | None:
    """本機設定過的個人資料（顯示名稱＋頭像）；從沒設定過回 None，不送預設值去蓋雲端。"""
    value = user_profile.load()
    if not value.get("updatedAt"):
        return None
    return {"displayName": value["displayName"], "avatar": value["avatar"]}


def local_incomes() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    loaded = incomes.load()
    return list(loaded.get("rules") or []), list(loaded.get("occurrences") or [])


def local_recurring_expenses() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    loaded = recurring_expenses.load()
    return list(loaded.get("rules") or []), list(loaded.get("occurrences") or [])


# ── 比對 ─────────────────────────────────────────────────────────────────


def _index(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {str(r.get("id")): r for r in rows}


def _trade_field(row: dict[str, Any], field: str) -> Any:
    """交易比對用：數值欄位轉 float，其餘原樣。"""
    val = row.get(field)
    if field in (
        "shares", "price", "amount", "fee", "tax", "net", "costBasis", "realized", "ts",
    ):
        if val is None or val == "":
            return None
        try:
            return float(val)
        except (TypeError, ValueError):
            return val
    if field == "dca":
        return bool(val)
    return val if val is not None else ""


def diff(local: dict[str, Any], cloud: dict[str, Any]) -> list[str]:
    """回傳每一處差異的描述。空的代表兩邊一致。"""
    problems: list[str] = []

    l_stocks, c_stocks = _index(local["stocks"]), _index(cloud["stocks"])
    for sid in sorted(set(l_stocks) | set(c_stocks)):
        ls, cs = l_stocks.get(sid), c_stocks.get(sid)
        if ls is None:
            problems.append(f"雲端多出一檔 {sid} {cs.get('symbol')} —— 要 --prune 才會消失")
            continue
        if cs is None:
            problems.append(f"雲端缺少 {sid} {ls.get('symbol')}")
            continue

        for field in ("symbol", "name", "market", "dividends", "sortOrder"):
            if ls.get(field) != cs.get(field):
                problems.append(
                    f"{ls.get('symbol')} 的 {field} 不同：本機 {ls.get(field)!r}／雲端 {cs.get(field)!r}"
                )

        l_lots, c_lots = _index(ls["lots"]), _index(cs["lots"])
        for lid in sorted(set(l_lots) | set(c_lots)):
            ll, cl = l_lots.get(lid), c_lots.get(lid)
            if ll is None:
                problems.append(f"{cs.get('symbol')} 的雲端多出一批 {lid} —— 要 --prune")
                continue
            if cl is None:
                problems.append(f"{ls.get('symbol')} 的雲端缺少一批 {lid}")
                continue
            for field in ("shares", "cost", "broker", "note", "dca"):
                lv = bool(ll.get(field)) if field == "dca" else ll.get(field)
                cv = bool(cl.get(field)) if field == "dca" else cl.get(field)
                if lv != cv:
                    problems.append(
                        f"{ls.get('symbol')} 的 {lid} 的 {field} 不同："
                        f"本機 {lv!r}／雲端 {cv!r}"
                    )

    l_cash, c_cash = _index(local["cash"]), _index(cloud["cash"])
    for cid in sorted(set(l_cash) | set(c_cash)):
        lc, cc = l_cash.get(cid), c_cash.get(cid)
        if lc is None:
            problems.append(f"雲端多出一筆現金 {cid} {cc.get('institution')} —— 要 --prune")
            continue
        if cc is None:
            problems.append(f"雲端缺少現金 {cid} {lc.get('institution')}")
            continue
        for field in ("institution", "currency", "amount", "note"):
            if lc.get(field) != cc.get(field):
                problems.append(
                    f"現金 {cid} 的 {field} 不同：本機 {lc.get(field)!r}／雲端 {cc.get(field)!r}"
                )

    for key, _ in portfolio.CATEGORIES:
        lv = float((local["targets"] or {}).get(key) or 0)
        cv = float((cloud["targets"] or {}).get(key) or 0)
        if lv != cv:
            problems.append(f"目標比例 {key} 不同：本機 {lv}／雲端 {cv}")

    # trades 可選：兩邊都有鍵才比（舊呼叫／純持倉 fixture 不會被拖下水）
    if "trades" in local or "trades" in cloud:
        l_tr, c_tr = _index(local.get("trades") or []), _index(cloud.get("trades") or [])
        for tid in sorted(set(l_tr) | set(c_tr)):
            lt, ct = l_tr.get(tid), c_tr.get(tid)
            if lt is None:
                problems.append(f"雲端多出一筆交易 {tid} {ct.get('symbol')} —— import 不 prune 交易")
                continue
            if ct is None:
                problems.append(f"雲端缺少交易 {tid} {lt.get('symbol')}")
                continue
            for field in (
                "side", "symbol", "name", "shares", "price", "amount", "fee", "tax",
                "net", "broker", "note", "stockId", "lotId", "cashId", "dca", "date", "ts",
                "costBasis", "realized",
            ):
                if _trade_field(lt, field) != _trade_field(ct, field):
                    problems.append(
                        f"交易 {tid} 的 {field} 不同："
                        f"本機 {_trade_field(lt, field)!r}／雲端 {_trade_field(ct, field)!r}"
                    )

    # 負債等同持倉：可 prune
    if "liabilities" in local or "liabilities" in cloud:
        l_lia, c_lia = (
            _index(local.get("liabilities") or []),
            _index(cloud.get("liabilities") or []),
        )
        for lid in sorted(set(l_lia) | set(c_lia)):
            ll, cl = l_lia.get(lid), c_lia.get(lid)
            if ll is None:
                problems.append(
                    f"雲端多出一筆負債 {lid} {cl.get('institution')} —— 要 --prune 才會消失"
                )
                continue
            if cl is None:
                problems.append(f"雲端缺少負債 {lid} {ll.get('institution')}")
                continue
            for field in (
                "kind", "institution", "currency", "balance", "rate",
                "monthlyPayment", "termMonths", "dueDay", "cashId", "dueAckDate", "note",
            ):
                lv, cv = ll.get(field), cl.get(field)
                if field in ("balance", "rate", "monthlyPayment"):
                    try:
                        lv, cv = float(lv or 0), float(cv or 0)
                    except (TypeError, ValueError):
                        pass
                if field in ("dueDay", "termMonths"):
                    try:
                        lv, cv = int(lv or 0), int(cv or 0)
                    except (TypeError, ValueError):
                        pass
                if lv != cv:
                    problems.append(
                        f"負債 {lid} 的 {field} 不同：本機 {lv!r}／雲端 {cv!r}"
                    )

    # 還款不 prune
    if "repayments" in local or "repayments" in cloud:
        l_rp, c_rp = (
            _index(local.get("repayments") or []),
            _index(cloud.get("repayments") or []),
        )
        for rid in sorted(set(l_rp) | set(c_rp)):
            lr, cr = l_rp.get(rid), c_rp.get(rid)
            if lr is None:
                problems.append(
                    f"雲端多出一筆還款 {rid} —— import 不 prune 還款"
                )
                continue
            if cr is None:
                problems.append(f"雲端缺少還款 {rid}")
                continue
            for field in (
                "date", "liabilityId", "amount", "interest", "principal", "currency",
            ):
                lv, cv = lr.get(field), cr.get(field)
                if field in ("amount", "interest", "principal"):
                    try:
                        lv, cv = float(lv or 0), float(cv or 0)
                    except (TypeError, ValueError):
                        pass
                if lv != cv:
                    problems.append(
                        f"還款 {rid} 的 {field} 不同：本機 {lv!r}／雲端 {cv!r}"
                    )

    if "dividends" in local or "dividends" in cloud:
        l_dv, c_dv = (
            _index(local.get("dividends") or []),
            _index(cloud.get("dividends") or []),
        )
        for did in sorted(set(l_dv) | set(c_dv)):
            ld, cd = l_dv.get(did), c_dv.get(did)
            if ld is None:
                problems.append(f"雲端多出一筆已領股息 {did} —— import 不 prune 已領股息")
                continue
            if cd is None:
                problems.append(f"雲端缺少已領股息 {did}")
                continue
            for field in ("date", "stockId", "symbol", "cashId", "amount", "note"):
                lv, cv = ld.get(field) or "", cd.get(field) or ""
                if field == "amount":
                    lv, cv = float(ld.get(field) or 0), float(cd.get(field) or 0)
                if lv != cv:
                    problems.append(f"已領股息 {did} 的 {field} 不同：本機 {lv!r}／雲端 {cv!r}")

    if "fxTransfers" in local or "fxTransfers" in cloud:
        l_fx, c_fx = (
            _index(local.get("fxTransfers") or []),
            _index(cloud.get("fxTransfers") or []),
        )
        for fid in sorted(set(l_fx) | set(c_fx)):
            lf, cf = l_fx.get(fid), c_fx.get(fid)
            if lf is None:
                problems.append(f"雲端多出一筆換匯 {fid} —— import 不 prune 換匯")
                continue
            if cf is None:
                problems.append(f"雲端缺少換匯 {fid}")
                continue
            for field in ("date", "fromCashId", "toCashId", "fromCurrency", "toCurrency", "fromAmount", "toAmount", "note"):
                lv, cv = lf.get(field) or "", cf.get(field) or ""
                if field in ("fromAmount", "toAmount"):
                    lv, cv = float(lf.get(field) or 0), float(cf.get(field) or 0)
                if lv != cv:
                    problems.append(f"換匯 {fid} 的 {field} 不同：本機 {lv!r}／雲端 {cv!r}")

    # 消費是純流水，不 prune。
    if "expenses" in local or "expenses" in cloud:
        l_ex, c_ex = (
            _index(local.get("expenses") or []),
            _index(cloud.get("expenses") or []),
        )
        for eid in sorted(set(l_ex) | set(c_ex)):
            le, ce = l_ex.get(eid), c_ex.get(eid)
            if le is None:
                problems.append(f"雲端多出一筆消費 {eid} —— import 不 prune 消費")
                continue
            if ce is None:
                problems.append(f"雲端缺少消費 {eid}")
                continue
            for field in (
                "date", "kind", "title", "category", "merchant", "currency", "amount", "note", "ts",
            ):
                lv = le.get(field) if field != "kind" else (le.get("kind") or "expense")
                cv = ce.get(field) if field != "kind" else (ce.get("kind") or "expense")
                if field in ("amount", "ts"):
                    try:
                        lv, cv = float(lv or 0), float(cv or 0)
                    except (TypeError, ValueError):
                        pass
                if lv != cv:
                    problems.append(
                        f"消費 {eid} 的 {field} 不同：本機 {lv!r}／雲端 {cv!r}"
                    )

    # 舊的 round-trip 呼叫端可能還沒帶這個鍵；只有本機明確宣告時才比對。
    if "expenseCategories" in local:
        if (local.get("expenseCategories") or []) != (cloud.get("expenseCategories") or []):
            problems.append("消費分類不同")

    for key, label in (("recurringIncomes", "固定收入規則"), ("incomeOccurrences", "收入紀錄"),
                       ("recurringExpenses", "固定支出規則"), ("expenseOccurrences", "固定支出紀錄")):
        if key not in local and key not in cloud:
            continue
        left, right = _index(local.get(key) or []), _index(cloud.get(key) or [])
        for row_id in sorted(set(left) | set(right)):
            if row_id not in left:
                problems.append(f"雲端多出一筆{label} {row_id} —— import 不 prune")
            elif row_id not in right:
                problems.append(f"雲端缺少{label} {row_id}")
            elif left[row_id] != right[row_id]:
                problems.append(f"{label} {row_id} 的內容不同")

    return problems


# ── HTTP ─────────────────────────────────────────────────────────────────


def client(cfg: settings.Settings):
    import requests

    if not cfg.cloud_base_url:
        raise SystemExit("config.ini 的 [cloud] base_url 沒有設定")
    if not cfg.cloud_agent_token:
        raise SystemExit("config.ini 的 [cloud] agent_token 沒有設定（產生方式見 cloud/README.md）")

    session = requests.Session()
    session.headers["Authorization"] = f"Bearer {cfg.cloud_agent_token}"
    return session


def call(session, method: str, url: str, **kw) -> dict[str, Any]:
    try:
        res = session.request(method, url, timeout=TIMEOUT, **kw)
    except Exception as exc:  # 連不上、逾時、DNS…都只給一行人話
        raise SystemExit(f"連不上雲端：{type(exc).__name__}: {exc}")

    if res.status_code == 401:
        raise SystemExit("雲端回 401 —— agent_token 跟雲端的 AGENT_TOKEN_HASH 對不起來")
    if not res.ok:
        detail = ""
        try:
            detail = res.json().get("detail") or ""
        except Exception:
            detail = res.text[:200]
        raise SystemExit(f"雲端回 {res.status_code}：{detail}")
    return res.json()


# ── 指令 ─────────────────────────────────────────────────────────────────


def cmd_check(session, base: str) -> int:
    local = local_export()
    local_tr = local_trades()
    local_rp = local_repayments()
    local_dv = local_dividends()
    local_fx = local_fx_transfers()
    local_dvr = local_dividend_rewards()
    local_ex = local_expenses()
    local_ex_categories = local_expense_categories()
    local_income_rules, local_income_occurrences = local_incomes()
    local_recurring_expense_rules, local_expense_occurrences = local_recurring_expenses()
    local["trades"] = local_tr
    local["repayments"] = local_rp
    local["dividends"] = local_dv
    local["fxTransfers"] = local_fx
    local["dividendRewards"] = local_dvr
    local["expenses"] = local_ex
    local["expenseCategories"] = local_ex_categories
    local["recurringIncomes"] = local_income_rules
    local["incomeOccurrences"] = local_income_occurrences
    local["recurringExpenses"] = local_recurring_expense_rules
    local["expenseOccurrences"] = local_expense_occurrences
    cloud = call(session, "GET", f"{base}/api/agent/export")

    print(f"本機　{len(local['stocks'])} 檔、{sum(len(s['lots']) for s in local['stocks'])} 批、"
          f"{len(local['cash'])} 筆現金、{len(local.get('liabilities') or [])} 筆負債")
    print(f"雲端　{len(cloud['stocks'])} 檔、{sum(len(s['lots']) for s in cloud['stocks'])} 批、"
          f"{len(cloud['cash'])} 筆現金、{len(cloud.get('liabilities') or [])} 筆負債")

    points = local_history()
    ch = cloud.get("history") or {}
    print(f"歷史　本機 {len(points)} 筆／雲端 {ch.get('count', 0)} 筆"
          f"（{ch.get('firstDate')} ～ {ch.get('lastDate')}）")
    print(f"交易　本機 {len(local_tr)} 筆／雲端 {len(cloud.get('trades') or [])} 筆")
    print(f"還款　本機 {len(local_rp)} 筆／雲端 {len(cloud.get('repayments') or [])} 筆")
    print(f"股息　本機 {len(local_dv)} 筆／雲端 {len(cloud.get('dividends') or [])} 筆")
    print(f"換匯　本機 {len(local_fx)} 筆／雲端 {len(cloud.get('fxTransfers') or [])} 筆")
    print(
        f"待領股息　本機 {len(local_dvr)} 筆／雲端 {len(cloud.get('dividendRewards') or [])} 筆"
    )
    print(f"消費　本機 {len(local_ex)} 筆／雲端 {len(cloud.get('expenses') or [])} 筆")
    print(
        f"消費分類　本機 {len(local_ex_categories)} 個／"
        f"雲端 {len(cloud.get('expenseCategories') or [])} 個"
    )
    print(f"固定收入　本機 {len(local_income_rules)} 個來源、{len(local_income_occurrences)} 筆紀錄／"
          f"雲端 {len(cloud.get('recurringIncomes') or [])} 個來源、{len(cloud.get('incomeOccurrences') or [])} 筆紀錄")
    print(f"固定支出　本機 {len(local_recurring_expense_rules)} 個項目、{len(local_expense_occurrences)} 筆紀錄／"
          f"雲端 {len(cloud.get('recurringExpenses') or [])} 個項目、{len(cloud.get('expenseOccurrences') or [])} 筆紀錄")

    problems = diff(local, cloud)
    if not problems:
        print("\n✓ 逐筆比對一致")
        return 0

    print(f"\n✗ {len(problems)} 處不同：")
    for line in problems:
        print("  -", line)
    print("\n（--check 不會寫入任何東西。要讓雲端跟上就跑 --push；"
          "上面若有『雲端多出』才需要 --prune。）")
    return 1


def cmd_push(session, base: str, prune: bool) -> int:
    local = local_export()
    points = local_history()
    trade_rows = local_trades()
    repay_rows = local_repayments()
    div_rows = local_dividends()
    fx_rows = local_fx_transfers()
    reward_rows = local_dividend_rewards()
    expense_rows = local_expenses()
    expense_categories = local_expense_categories()
    income_rules, income_occurrences = local_incomes()
    recurring_expense_rules, expense_occurrences = local_recurring_expenses()
    profile_value = local_profile()

    cloud_info = call(session, "GET", f"{base}/api/agent/export")
    if int(cloud_info.get("schemaVersion") or 0) < 13:
        raise SystemExit("雲端尚未支援匯入版本鎖；請先部署 schema 13 以上的 cloud")
    if (div_rows or fx_rows) and int(cloud_info.get("schemaVersion") or 0) < 18:
        raise SystemExit("雲端 schema 低於 18，尚不支援匯入已領股息與換匯轉帳；請先部署最新版 cloud")
    if expense_rows and int(cloud_info.get("schemaVersion") or 0) < 6:
        raise SystemExit("雲端 schema 低於 6，尚不支援消費紀錄；請先部署最新版 cloud")
    if int(cloud_info.get("schemaVersion") or 0) < 7:
        raise SystemExit("雲端 schema 低於 7，尚不支援自訂消費分類；請先部署最新版 cloud")
    if (income_rules or income_occurrences) and int(cloud_info.get("schemaVersion") or 0) < 8:
        raise SystemExit("雲端 schema 低於 8，尚不支援固定收入；請先部署最新版 cloud")
    if (recurring_expense_rules or expense_occurrences) and int(cloud_info.get("schemaVersion") or 0) < 9:
        raise SystemExit("雲端 schema 低於 9，尚不支援固定支出；請先部署最新版 cloud")
    if profile_value is not None and int(cloud_info.get("schemaVersion") or 0) < 20:
        # 個人資料不是帳務資料，不值得為它擋下整個遷移；本機快取會保留
        print("雲端 schema 低於 20，尚不支援個人資料；這次略過顯示名稱與頭像\n")
        profile_value = None

    if prune:
        # 刪除前先把要刪的逐筆列出來 —— 不是印一個「將刪除 4 列」的數字
        # （交易／還款不 prune，只列持倉／現金／負債差集）
        check_local = {**local}
        cloud = call(session, "GET", f"{base}/api/agent/export")
        doomed = [
            p for p in diff(check_local, cloud)
            if "雲端多出" in p and "交易" not in p and "還款" not in p
        ]
        if doomed:
            print("--prune 會刪掉這些：")
            for line in doomed:
                print("  -", line)
            print()
        else:
            print("--prune：雲端沒有多出來的東西，不會刪任何資料\n")

    result = call(
        session,
        "POST",
        f"{base}/api/agent/import",
        json={
            "version": cloud_info["version"],
            "portfolio": local,
            "history": {"points": points},
            "trades": trade_rows,
            "repayments": repay_rows,
            "dividends": div_rows,
            "fxTransfers": fx_rows,
            "dividendRewards": reward_rows,
            "expenses": expense_rows,
            "expenseCategories": expense_categories,
            "recurringIncomes": income_rules,
            "incomeOccurrences": income_occurrences,
            "recurringExpenses": recurring_expense_rules,
            "expenseOccurrences": expense_occurrences,
            **({"profile": profile_value} if profile_value is not None else {}),
            "prune": prune,
        },
    )

    removed = result.get("removed") or {}
    hist = result.get("history") or {}
    tr = result.get("trades") or {}
    lia = result.get("liabilities") or {}
    rp = result.get("repayments") or {}
    dv = result.get("dividends") or {}
    fx_r = result.get("fxTransfers") or {}
    dvr = result.get("dividendRewards") or {}
    exp = result.get("expenses") or {}
    print(f"寫入　{result.get('stocks')} 檔、{result.get('lots')} 批、{result.get('cash')} 筆現金")
    print(f"負債　新增 {lia.get('created', 0)}、更新 {lia.get('updated', 0)}")
    print(f"歷史　新增 {hist.get('created', 0)}、更新 {hist.get('updated', 0)}")
    print(f"交易　新增 {tr.get('created', 0)}、更新 {tr.get('updated', 0)}")
    print(f"還款　新增 {rp.get('created', 0)}、更新 {rp.get('updated', 0)}")
    print(f"股息　新增 {dv.get('created', 0)}、更新 {dv.get('updated', 0)}")
    print(f"換匯　新增 {fx_r.get('created', 0)}、更新 {fx_r.get('updated', 0)}")
    print(f"待領股息　新增 {dvr.get('created', 0)}、更新 {dvr.get('updated', 0)}")
    print(f"消費　新增 {exp.get('created', 0)}、更新 {exp.get('updated', 0)}")
    if result.get("profile") is not None:
        print("個人資料　已寫入顯示名稱與頭像")
    if prune:
        print(f"刪除　{removed.get('stocks', 0)} 檔、{removed.get('lots', 0)} 批、"
              f"{removed.get('cash', 0)} 筆現金")

    print("\n再跑一次 --check 確認：")
    return cmd_check(session, base)


def main() -> int:
    ap = argparse.ArgumentParser(
        description="把本機持倉、歷史與交易紀錄遷移到雲端",
        epilog="--push 只新增與更新，永遠不刪；要刪持倉要另外加 --prune（交易不 prune）。",
    )
    ap.add_argument("--check", action="store_true", help="只比對，不寫入")
    ap.add_argument("--push", action="store_true", help="寫入雲端（只新增與更新）")
    ap.add_argument(
        "--prune",
        action="store_true",
        help="連同刪除雲端多出來的（本機已經沒有的）。只跟 --push 一起用",
    )
    args = ap.parse_args()

    if not args.check and not args.push:
        ap.print_help()
        return 2
    if args.prune and not args.push:
        raise SystemExit("--prune 要跟 --push 一起用")

    cfg = settings.load()
    session = client(cfg)
    base = cfg.cloud_base_url

    if args.push:
        return cmd_push(session, base, args.prune)
    return cmd_check(session, base)


if __name__ == "__main__":
    raise SystemExit(main())
