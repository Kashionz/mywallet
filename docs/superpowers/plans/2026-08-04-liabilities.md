# 負債（貸款／信用卡）與還款紀錄 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 讓這個 App 記錄貸款與信用卡的未償餘額、記錄還款（含繳卡費）並同步扣現金／減負債，總覽顯示淨資產，繳款日到期時主動提示待繳。

**Architecture:** 照本 repo 既有的三層切法 —— `backend/liability_logic.py`（純函式、無 I/O、會被 COPY 進雲端容器）、`backend/liabilities.py`（本機 JSONL 適配器，`cloud.enabled=true` 時 proxy 到雲端）、`cloud/app/liability_store.py`（Postgres 適配器）。負債資料住在 `portfolio.json` 的 `liabilities` 陣列（雲端是 `liability` 表），還款流水帳住 `backend/data/repayments.jsonl`（雲端是 `repayment` 表）。

**Tech Stack:** Python 3.13 / FastAPI / SQLAlchemy 2 async / React 18 + TypeScript / Vite / Tauri

**Spec:** `docs/superpowers/specs/2026-08-04-liabilities-design.md`

## Global Constraints

- **不下單。** 本 App 只讀不寫券商。還款紀錄是記帳，不是任何金流指令。UI 文案用「記一筆還款」不用「扣款」。
- **`liability_logic.py` 只能 import 標準庫。** 它會被 `cloud/Dockerfile` COPY 進容器，容器裡只有 `portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py` / `fx_logic.py` / `liability_logic.py`。`cloud/test_snapshot.py` 有 import 白名單斷言擋著。
- **`portfolio.py` 不得 import `liability_logic`。** 依賴單向，與現行「`portfolio.py` 不 import `trades` / `trade_logic`」同一條規則。待繳計算掛在 snapshot 層，不在 `compute()` 裡。
- **`compute()` 只新增輸出，不改既有數字。** `total` / `allocation` / `holdingAllocation` / `brokerAllocation` / `cashByCurrency` / `rebalance` 一律不動。
- **`--up` / `--down` 不可用於負債。** 那是台股漲紅跌綠慣例，負債用中性色（`--ink-2` / `--ink-3`）。
- **機密不進版控。** commit 前掃 staged diff，不得出現身分證字號、密碼、API key。
- **不動走勢圖。** `backend/history.py` 的 `FIELDS`、`cloud/app/models.py` 的 `HistoryPoint` 都不加欄位。
- **金額一律 `round(x, 4)`**（與 `fx_logic` / `trade_logic` 一致），比較用 `+ 1e-9` 容差。
- **前端格式化一律走 `src/format.ts`**，不在元件裡 `toFixed`。
- **Radix 用 sub-path import**：`import * as Dialog from 'radix-ui/dialog'`。

## 四條不變條件（每個 task 都適用）

1. `principal = amount − interest`；`interest` 不可為負、不可 > `amount`；`principal` 不可 > 負債餘額。
2. 現金與負債在同一次 `portfolio.mutate()` / 同一個 DB transaction 內改動。
3. 刪除還款紀錄**不還原**現金與負債。
4. 扣款帳戶幣別必須等於負債幣別；設定負債的 `cashId` 時就先擋。

## File Structure

| 檔案 | 責任 |
|---|---|
| `backend/liability_logic.py` **新** | 還款純邏輯 + 待繳判定。無 I/O，只 import 標準庫 |
| `backend/liabilities.py` **新** | 本機 `repayments.jsonl` 適配器；`cloud.enabled=true` 時 proxy |
| `backend/portfolio.py` 改 | `normalize_liability()`、`load()` setdefault、`compute()` 輸出負債與 `netWorth` |
| `backend/main.py` 改 | 負債 CRUD + 還款端點；`_snapshot()` 掛 `due` |
| `backend/cloud_agent.py` 改 | 拉取時把 `liabilities` 寫回 `portfolio.json`、`repayments` 寫回 JSONL |
| `backend/tools/cloud_migrate.py` 改 | `--push` 帶負債與還款 |
| `cloud/app/models.py` 改 | 新表 `Liability` / `Repayment` |
| `cloud/app/liability_store.py` **新** | 雲端負債 CRUD + 還款 |
| `cloud/app/snapshot.py` 改 | `load_data()` 帶 liabilities；`build()` 掛 `due` |
| `cloud/app/agent_store.py` 改 | `export_all()` / `export_portfolio_pull()` 帶負債與還款 |
| `cloud/app/main.py` 改 | 雲端端點 |
| `cloud/Dockerfile` 改 | COPY 加 `backend/liability_logic.py` |
| `src/types.ts` 改 | `Liability` / `Repayment` / `DueStatus` / `Page` / `Totals` |
| `src/api.ts` 改 | 8 個端點的 client |
| `src/prefs.ts` 改 | `PAGES` 加 `liabilities` |
| `src/components/Sidebar.tsx` 改 | 導覽項與圖示 |
| `src/components/LiabilityTable.tsx` **新** | 負債帳戶表 |
| `src/components/LiabilityModal.tsx` **新** | 負債新增／編輯對話框 |
| `src/components/RepaymentTable.tsx` **新** | 還款紀錄表 |
| `src/components/RepaymentModal.tsx` **新** | 還款記錄／編輯對話框（含試算） |
| `src/components/DueNotice.tsx` **新** | 待繳提示列 |
| `src/components/SummaryCards.tsx` 改 | 淨資產卡 |
| `src/App.tsx` 改 | `liabilities` 分頁組裝 |

---

## Task 1: `liability_logic.py` 還款純邏輯

**Files:**
- Create: `backend/liability_logic.py`
- Test: `backend/test_liability_logic.py`

**Interfaces:**
- Consumes: 無（第一個 task）
- Produces:
  - `LiabilityError(ValueError)`
  - `parse(payload: dict) -> dict` — 回 `{date, liabilityId, cashId, amount, interest, principal, note}`
  - `preview_from_data(data: dict, payload: dict) -> dict`
  - `apply_to_data(data: dict, payload: dict, *, new_id: Callable[[str], str]) -> dict` — 回 `{"repayment": row}`
  - `reverse_repayment(data: dict, row: dict) -> None`
  - `replace_repayment(data: dict, existing: dict, payload: dict, *, new_id) -> dict`
  - `check_cash_link(data: dict, liability: dict) -> None`
  - `data` 是 `portfolio.json` 形狀的 dict，含 `cash` 與 `liabilities` 兩個陣列

- [ ] **Step 1: 寫失敗測試**

建立 `backend/test_liability_logic.py`：

```python
import unittest

import liability_logic as L


def _data():
    return {
        "cash": [
            {"id": "cash-twd", "institution": "台銀", "currency": "TWD", "amount": 100000.0},
            {"id": "cash-jpy", "institution": "國泰", "currency": "JPY", "amount": 500000.0},
        ],
        "liabilities": [
            {
                "id": "lia-home",
                "kind": "loan",
                "institution": "房貸",
                "currency": "TWD",
                "balance": 3000000.0,
                "rate": 2.1,
                "monthlyPayment": 20000.0,
                "dueDay": 10,
                "cashId": "cash-twd",
                "note": "",
            },
            {
                "id": "lia-card",
                "kind": "card",
                "institution": "國泰 CUBE 卡",
                "currency": "TWD",
                "balance": 8000.0,
                "rate": 0.0,
                "monthlyPayment": 0.0,
                "dueDay": 15,
                "cashId": "cash-twd",
                "note": "",
            },
        ],
    }


def _ids():
    seq = iter(range(1, 99))
    return lambda prefix: f"{prefix}-{next(seq):04d}"


class TestParse(unittest.TestCase):
    def test_principal_is_amount_minus_interest(self):
        p = L.parse(
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 20000, "interest": 5250}
        )
        self.assertEqual(p["principal"], 14750.0)

    def test_interest_defaults_to_zero(self):
        p = L.parse({"liabilityId": "lia-card", "cashId": "cash-twd", "amount": 8000})
        self.assertEqual(p["interest"], 0.0)
        self.assertEqual(p["principal"], 8000.0)

    def test_interest_may_not_exceed_amount(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"liabilityId": "lia-home", "amount": 100, "interest": 101})

    def test_negative_interest_rejected(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"liabilityId": "lia-home", "amount": 100, "interest": -1})

    def test_amount_must_be_positive(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"liabilityId": "lia-home", "amount": 0})

    def test_liability_required(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"amount": 100})

    def test_bad_date_rejected(self):
        with self.assertRaises(L.LiabilityError):
            L.parse({"liabilityId": "lia-home", "amount": 100, "date": "2026/08/04"})


class TestApply(unittest.TestCase):
    def test_cash_down_and_balance_down(self):
        d = _data()
        out = L.apply_to_data(
            d,
            {
                "liabilityId": "lia-home",
                "cashId": "cash-twd",
                "amount": 20000,
                "interest": 5250,
                "date": "2026-08-10",
            },
            new_id=_ids(),
        )
        self.assertEqual(d["cash"][0]["amount"], 80000.0)
        self.assertEqual(d["liabilities"][0]["balance"], 2985250.0)
        row = out["repayment"]
        self.assertEqual(row["principal"], 14750.0)
        self.assertEqual(row["liabilityName"], "房貸")
        self.assertEqual(row["cashInstitution"], "台銀")
        self.assertEqual(row["currency"], "TWD")

    def test_empty_cash_id_leaves_cash_alone(self):
        d = _data()
        L.apply_to_data(
            d,
            {"liabilityId": "lia-card", "cashId": "", "amount": 8000},
            new_id=_ids(),
        )
        self.assertEqual(d["cash"][0]["amount"], 100000.0)
        self.assertEqual(d["liabilities"][1]["balance"], 0.0)

    def test_currency_mismatch_rejected(self):
        d = _data()
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                d,
                {"liabilityId": "lia-home", "cashId": "cash-jpy", "amount": 100},
                new_id=_ids(),
            )

    def test_insufficient_cash_rejected(self):
        d = _data()
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                d,
                {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 100001},
                new_id=_ids(),
            )

    def test_principal_over_balance_rejected(self):
        d = _data()
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                d,
                {"liabilityId": "lia-card", "cashId": "cash-twd", "amount": 9000},
                new_id=_ids(),
            )

    def test_interest_only_payment_keeps_balance(self):
        d = _data()
        L.apply_to_data(
            d,
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 5000, "interest": 5000},
            new_id=_ids(),
        )
        self.assertEqual(d["liabilities"][0]["balance"], 3000000.0)
        self.assertEqual(d["cash"][0]["amount"], 95000.0)

    def test_unknown_liability_rejected(self):
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                _data(), {"liabilityId": "nope", "amount": 100}, new_id=_ids()
            )

    def test_unknown_cash_rejected(self):
        with self.assertRaises(L.LiabilityError):
            L.apply_to_data(
                _data(),
                {"liabilityId": "lia-home", "cashId": "nope", "amount": 100},
                new_id=_ids(),
            )


class TestPreview(unittest.TestCase):
    def test_preview_does_not_mutate(self):
        d = _data()
        out = L.preview_from_data(
            d, {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 20000, "interest": 5250}
        )
        self.assertEqual(d["cash"][0]["amount"], 100000.0)
        self.assertEqual(d["liabilities"][0]["balance"], 3000000.0)
        self.assertEqual(out["principal"], 14750.0)
        self.assertEqual(out["cashAfter"], 80000.0)
        self.assertEqual(out["balanceAfter"], 2985250.0)
        self.assertEqual(out["warning"], "")

    def test_preview_warns_on_insufficient_cash(self):
        out = L.preview_from_data(
            _data(), {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 100001}
        )
        self.assertIn("餘額不足", out["warning"])

    def test_preview_warns_on_currency_mismatch(self):
        out = L.preview_from_data(
            _data(), {"liabilityId": "lia-home", "cashId": "cash-jpy", "amount": 100}
        )
        self.assertIn("幣別", out["warning"])


class TestReverseAndReplace(unittest.TestCase):
    def test_reverse_restores_both_sides(self):
        d = _data()
        out = L.apply_to_data(
            d,
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 20000, "interest": 5250},
            new_id=_ids(),
        )
        L.reverse_repayment(d, out["repayment"])
        self.assertEqual(d["cash"][0]["amount"], 100000.0)
        self.assertEqual(d["liabilities"][0]["balance"], 3000000.0)

    def test_replace_keeps_id_and_applies_new_numbers(self):
        d = _data()
        first = L.apply_to_data(
            d,
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 20000, "interest": 5250},
            new_id=_ids(),
        )
        out = L.replace_repayment(
            d,
            first["repayment"],
            {"liabilityId": "lia-home", "cashId": "cash-twd", "amount": 30000, "interest": 5000},
            new_id=_ids(),
        )
        self.assertEqual(out["repayment"]["id"], first["repayment"]["id"])
        self.assertEqual(d["cash"][0]["amount"], 70000.0)
        self.assertEqual(d["liabilities"][0]["balance"], 2975000.0)

    def test_reverse_fails_when_liability_gone(self):
        d = _data()
        out = L.apply_to_data(
            d, {"liabilityId": "lia-card", "cashId": "cash-twd", "amount": 8000}, new_id=_ids()
        )
        d["liabilities"] = [l for l in d["liabilities"] if l["id"] != "lia-card"]
        with self.assertRaises(L.LiabilityError):
            L.reverse_repayment(d, out["repayment"])


class TestCheckCashLink(unittest.TestCase):
    def test_matching_currency_passes(self):
        L.check_cash_link(_data(), _data()["liabilities"][0])

    def test_mismatched_currency_rejected(self):
        lia = dict(_data()["liabilities"][0], cashId="cash-jpy")
        with self.assertRaises(L.LiabilityError):
            L.check_cash_link(_data(), lia)

    def test_empty_cash_id_passes(self):
        lia = dict(_data()["liabilities"][0], cashId="")
        L.check_cash_link(_data(), lia)

    def test_unknown_cash_id_rejected(self):
        lia = dict(_data()["liabilities"][0], cashId="nope")
        with self.assertRaises(L.LiabilityError):
            L.check_cash_link(_data(), lia)


if __name__ == "__main__":
    unittest.main()
```

- [ ] **Step 2: 跑測試確認失敗**

```
cd backend && python -m unittest test_liability_logic -v
```

Expected: FAIL — `ModuleNotFoundError: No module named 'liability_logic'`

- [ ] **Step 3: 寫實作**

建立 `backend/liability_logic.py`：

```python
"""負債（貸款／信用卡）與還款的純邏輯：不碰檔案、不碰 DB。

還款從指定現金帳戶扣 `amount`，負債餘額減 `principal = amount - interest`。
利息是純支出，不還本。刪除紀錄不還原（與股票交易、換匯一致）。

**這個檔案會被 COPY 進雲端容器**（`cloud/Dockerfile`），所以只能 import 標準庫。
加了別的 import，`cloud/test_snapshot.py` 的白名單斷言會擋下來。
"""

from __future__ import annotations

import time
from calendar import monthrange
from datetime import date
from typing import Any, Callable

NewId = Callable[[str], str]

KINDS = ("card", "loan")


class LiabilityError(ValueError):
    """使用者輸入或負債／帳戶狀態問題。"""


def _num(value: Any, default: float = 0.0) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    return n if n == n and n not in (float("inf"), float("-inf")) else default


def _clean_date(raw: Any) -> str:
    text = str(raw or "").strip()
    if not text:
        return date.today().isoformat()
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError as exc:
        raise LiabilityError("日期格式要是 YYYY-MM-DD") from exc


def _find_cash(data: dict[str, Any], cash_id: str) -> dict[str, Any] | None:
    for c in data.get("cash") or []:
        if str(c.get("id") or "") == cash_id:
            return c
    return None


def _find_liability(data: dict[str, Any], liability_id: str) -> dict[str, Any] | None:
    for l in data.get("liabilities") or []:
        if str(l.get("id") or "") == liability_id:
            return l
    return None


def _ccy(row: dict[str, Any] | None) -> str:
    return str((row or {}).get("currency") or "TWD").strip().upper() or "TWD"


# --------------------------------------------------------------------------
# 還款
# --------------------------------------------------------------------------


def parse(payload: dict[str, Any]) -> dict[str, Any]:
    liability_id = str(payload.get("liabilityId") or "").strip()
    if not liability_id:
        raise LiabilityError("請選擇要還款的負債")

    amount = _num(payload.get("amount"))
    if amount <= 0:
        raise LiabilityError("實付金額要大於 0")

    interest = _num(payload.get("interest"))
    if interest < 0:
        raise LiabilityError("利息不可為負數")
    if interest > amount + 1e-9:
        raise LiabilityError("利息不可大於實付金額")

    return {
        "date": _clean_date(payload.get("date")),
        "liabilityId": liability_id,
        "cashId": str(payload.get("cashId") or "").strip(),
        "amount": amount,
        "interest": interest,
        "principal": round(amount - interest, 4),
        "note": str(payload.get("note") or "").strip(),
    }


def check_cash_link(data: dict[str, Any], liability: dict[str, Any]) -> None:
    """負債的預設扣款帳戶幣別必須與負債幣別相同。**設定當下就擋**，
    不要等到按下確認扣款才失敗。"""
    cash_id = str(liability.get("cashId") or "").strip()
    if not cash_id:
        return
    src = _find_cash(data, cash_id)
    if src is None:
        raise LiabilityError("找不到指定的扣款帳戶")
    if _ccy(liability) != _ccy(src):
        raise LiabilityError(f"扣款帳戶是 {_ccy(src)}，負債是 {_ccy(liability)}，幣別要一致")


def preview_from_data(data: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
    """試算，不寫入。問題回在 `warning` 而不是丟例外 —— 使用者還在打字。"""
    p = parse(payload)
    lia = _find_liability(data, p["liabilityId"])
    src = _find_cash(data, p["cashId"]) if p["cashId"] else None

    warning = ""
    balance = _num((lia or {}).get("balance"))
    cash_amount = _num((src or {}).get("amount"))

    if lia is None:
        warning = "找不到這筆負債"
    elif p["cashId"] and src is None:
        warning = "找不到扣款帳戶"
    elif src is not None and _ccy(lia) != _ccy(src):
        warning = f"幣別不符：扣款帳戶是 {_ccy(src)}，負債是 {_ccy(lia)}"
    elif src is not None and cash_amount + 1e-9 < p["amount"]:
        warning = f"扣款帳戶餘額不足（{cash_amount:g}，需要 {p['amount']:g}）"
    elif p["principal"] > balance + 1e-9:
        warning = f"減本金 {p['principal']:g} 超過負債餘額 {balance:g}"

    return {
        "date": p["date"],
        "liabilityId": p["liabilityId"],
        "liabilityName": str((lia or {}).get("institution") or ""),
        "cashId": p["cashId"],
        "cashInstitution": str((src or {}).get("institution") or ""),
        "currency": _ccy(lia),
        "amount": p["amount"],
        "interest": p["interest"],
        "principal": p["principal"],
        "balanceBefore": round(balance, 4),
        "balanceAfter": round(balance - p["principal"], 4),
        "cashBefore": round(cash_amount, 4),
        "cashAfter": round(cash_amount - p["amount"], 4) if src is not None else 0.0,
        "warning": warning,
        "note": p["note"],
    }


def apply_to_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    *,
    new_id: NewId,
) -> dict[str, Any]:
    """就地改 `cash` 與 `liabilities`，回傳完整紀錄列。

    現金與負債在同一次呼叫裡改完 —— 呼叫端只要把整份 data 寫回去（本機的
    `portfolio.mutate()`／雲端的同一個 transaction），就不會有扣了現金卻沒
    減負債的中間狀態。
    """
    p = parse(payload)
    lia = _find_liability(data, p["liabilityId"])
    if lia is None:
        raise LiabilityError("找不到這筆負債")

    balance = _num(lia.get("balance"))
    if p["principal"] > balance + 1e-9:
        raise LiabilityError(
            f"減本金 {p['principal']:g} 超過負債餘額 {balance:g}，請調整金額或利息"
        )

    src: dict[str, Any] | None = None
    if p["cashId"]:
        src = _find_cash(data, p["cashId"])
        if src is None:
            raise LiabilityError("找不到扣款帳戶")
        if _ccy(lia) != _ccy(src):
            raise LiabilityError(f"扣款帳戶是 {_ccy(src)}，負債是 {_ccy(lia)}，幣別要一致")
        bal = _num(src.get("amount"))
        if bal + 1e-9 < p["amount"]:
            raise LiabilityError(f"扣款帳戶餘額不足：餘額 {bal:g}，要扣 {p['amount']:g}")
        src["amount"] = round(bal - p["amount"], 4)

    lia["balance"] = round(balance - p["principal"], 4)

    row = {
        "id": new_id("rep"),
        "ts": round(time.time()),
        "date": p["date"],
        "liabilityId": p["liabilityId"],
        # 名稱是**記錄當下**的快照：負債或帳戶刪掉之後，這筆紀錄還讀得懂
        "liabilityName": str(lia.get("institution") or ""),
        "cashId": p["cashId"],
        "cashInstitution": str((src or {}).get("institution") or ""),
        "currency": _ccy(lia),
        "amount": round(p["amount"], 4),
        "interest": round(p["interest"], 4),
        "principal": round(p["principal"], 4),
        "note": p["note"],
    }
    return {"repayment": row}


def reverse_repayment(data: dict[str, Any], row: dict[str, Any]) -> None:
    """反轉一筆還款（**編輯用**）。刪除不走這條 —— 刪除不還原。"""
    lia = _find_liability(data, str(row.get("liabilityId") or ""))
    if lia is None:
        raise LiabilityError("反轉失敗：當時的負債已不存在")

    cash_id = str(row.get("cashId") or "")
    src = _find_cash(data, cash_id) if cash_id else None
    if cash_id and src is None:
        raise LiabilityError("反轉失敗：當時的扣款帳戶已不存在")

    lia["balance"] = round(_num(lia.get("balance")) + _num(row.get("principal")), 4)
    if src is not None:
        src["amount"] = round(_num(src.get("amount")) + _num(row.get("amount")), 4)


def replace_repayment(
    data: dict[str, Any],
    existing: dict[str, Any],
    payload: dict[str, Any],
    *,
    new_id: NewId,
) -> dict[str, Any]:
    reverse_repayment(data, existing)
    outcome = apply_to_data(data, payload, new_id=new_id)
    outcome["repayment"]["id"] = str(existing["id"])
    return outcome
```

- [ ] **Step 4: 跑測試確認通過**

```
cd backend && python -m unittest test_liability_logic -v
```

Expected: 全數 PASS

- [ ] **Step 5: Commit**

```bash
git add backend/liability_logic.py backend/test_liability_logic.py
git commit -m "feat(liabilities): 還款純邏輯（parse／preview／apply／reverse）"
```

---

## Task 2: 待繳判定 `due_status()`

**Files:**
- Modify: `backend/liability_logic.py`（在檔案末端追加）
- Test: `backend/test_liability_logic.py`（追加測試類別）

**Interfaces:**
- Consumes: Task 1 的 `LiabilityError` / `_num` / `_find_liability`
- Produces:
  - `due_status(liability: dict, repayments: list[dict], today: date) -> dict`
    回 `{"tracked": False}` 或 `{"tracked": True, "dueDate": str, "paid": bool, "pending": bool, "suggested": float, "overduePeriods": int, "lastRepaidDate": str}`
  - `attach_due(liabilities: list[dict], repayments: list[dict], today: date) -> list[dict]`
    回**新的** list，每筆是 `{**liability, "due": due_status(...)}`

- [ ] **Step 1: 寫失敗測試**

在 `backend/test_liability_logic.py` 的 `if __name__` 之前追加（檔頭要多 `from datetime import date`）：

```python
class TestDueStatus(unittest.TestCase):
    def _card(self, **over):
        base = {
            "id": "lia-card",
            "kind": "card",
            "balance": 8000.0,
            "monthlyPayment": 0.0,
            "dueDay": 15,
        }
        base.update(over)
        return base

    def _loan(self, **over):
        base = {
            "id": "lia-home",
            "kind": "loan",
            "balance": 3000000.0,
            "monthlyPayment": 20000.0,
            "dueDay": 10,
        }
        base.update(over)
        return base

    def test_untracked_when_due_day_zero(self):
        out = L.due_status(self._card(dueDay=0), [], date(2026, 8, 4))
        self.assertFalse(out["tracked"])

    def test_due_date_is_this_month_when_already_passed(self):
        out = L.due_status(self._card(), [], date(2026, 8, 20))
        self.assertEqual(out["dueDate"], "2026-08-15")

    def test_due_date_falls_back_to_last_month(self):
        out = L.due_status(self._card(), [], date(2026, 8, 4))
        self.assertEqual(out["dueDate"], "2026-07-15")

    def test_day_31_clamps_to_end_of_short_month(self):
        out = L.due_status(self._card(dueDay=31), [], date(2026, 2, 28))
        self.assertEqual(out["dueDate"], "2026-02-28")

    def test_pending_when_no_repayment_at_all(self):
        out = L.due_status(self._card(), [], date(2026, 8, 20))
        self.assertTrue(out["pending"])
        self.assertFalse(out["paid"])
        self.assertEqual(out["overduePeriods"], 0)
        self.assertEqual(out["lastRepaidDate"], "")

    def test_paid_when_repayment_after_previous_due(self):
        rows = [{"liabilityId": "lia-card", "date": "2026-08-14"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 20))
        self.assertTrue(out["paid"])
        self.assertFalse(out["pending"])

    def test_early_payment_counts_as_paid(self):
        # 本期繳款日 08-15 還沒到，上期是 07-15；07-20 那筆算本期已繳
        rows = [{"liabilityId": "lia-card", "date": "2026-07-20"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 4))
        self.assertEqual(out["dueDate"], "2026-07-15")
        self.assertTrue(out["paid"])

    def test_overdue_periods_counted_from_last_repayment(self):
        # 最後一筆 2026-05-14；本期 08-15，中間漏了 06-15 與 07-15
        rows = [{"liabilityId": "lia-card", "date": "2026-05-14"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 20))
        self.assertFalse(out["paid"])
        self.assertEqual(out["overduePeriods"], 2)

    def test_other_liabilities_repayments_ignored(self):
        rows = [{"liabilityId": "lia-home", "date": "2026-08-14"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 20))
        self.assertFalse(out["paid"])

    def test_suggested_is_balance_for_card(self):
        out = L.due_status(self._card(), [], date(2026, 8, 20))
        self.assertEqual(out["suggested"], 8000.0)

    def test_suggested_is_monthly_payment_for_loan(self):
        out = L.due_status(self._loan(), [], date(2026, 8, 20))
        self.assertEqual(out["suggested"], 20000.0)

    def test_suggested_clamps_to_balance_on_final_payment(self):
        out = L.due_status(self._loan(balance=500.0), [], date(2026, 8, 20))
        self.assertEqual(out["suggested"], 500.0)

    def test_zero_balance_is_not_pending(self):
        out = L.due_status(self._card(balance=0.0), [], date(2026, 8, 20))
        self.assertTrue(out["tracked"])
        self.assertFalse(out["pending"])

    def test_malformed_repayment_date_ignored(self):
        rows = [{"liabilityId": "lia-card", "date": "not-a-date"}]
        out = L.due_status(self._card(), rows, date(2026, 8, 20))
        self.assertTrue(out["pending"])
        self.assertEqual(out["overduePeriods"], 0)


class TestAttachDue(unittest.TestCase):
    def test_attaches_due_without_mutating_input(self):
        src = _data()["liabilities"]
        out = L.attach_due(src, [], date(2026, 8, 20))
        self.assertIn("due", out[0])
        self.assertNotIn("due", src[0])
        self.assertEqual(len(out), 2)
```

- [ ] **Step 2: 跑測試確認失敗**

```
cd backend && python -m unittest test_liability_logic.TestDueStatus -v
```

Expected: FAIL — `AttributeError: module 'liability_logic' has no attribute 'due_status'`

- [ ] **Step 3: 寫實作**

在 `backend/liability_logic.py` 末端追加：

```python
# --------------------------------------------------------------------------
# 待繳判定
# --------------------------------------------------------------------------
#
# **純計算，不寫任何資料。** 本機與遠端瀏覽器各自算各自的，結果一致，而且不會
# 有「兩邊都自動扣一次」的重複寫入問題。按下確認之後走的是跟手動記帳完全同一
# 條寫入路徑，沒有第二條分支要維護。


def _clamp_day(year: int, month: int, day: int) -> date:
    """`dueDay=31` 遇到小月就 clamp 到月底。"""
    return date(year, month, min(day, monthrange(year, month)[1]))


def _prev_month(d: date) -> tuple[int, int]:
    return (d.year - 1, 12) if d.month == 1 else (d.year, d.month - 1)


def due_status(
    liability: dict[str, Any],
    repayments: list[dict[str, Any]],
    today: date,
) -> dict[str, Any]:
    try:
        day = int(_num(liability.get("dueDay")))
    except (TypeError, ValueError):
        day = 0
    if day < 1 or day > 31:
        return {"tracked": False}

    # 本期繳款日 = 最近一個已過（含今天）的繳款日
    this_month = _clamp_day(today.year, today.month, day)
    if this_month <= today:
        due = this_month
    else:
        py, pm = _prev_month(today)
        due = _clamp_day(py, pm, day)

    py, pm = _prev_month(due)
    prev_due = _clamp_day(py, pm, day)

    lia_id = str(liability.get("id") or "")
    dates: list[date] = []
    for r in repayments or []:
        if str(r.get("liabilityId") or "") != lia_id:
            continue
        try:
            dates.append(date.fromisoformat(str(r.get("date") or "")))
        except ValueError:
            continue  # 壞掉的日期當作沒有，不要讓整個提示崩掉
    dates.sort()
    last = dates[-1] if dates else None

    # 刻意用「上一期繳款日之後有沒有紀錄」判斷，而不是比對金額 —— 實付金額本來
    # 就常常跟月付金不同（多還、少還、卡費變動），拿金額當條件只會產生假的未繳提示。
    paid = last is not None and last > prev_due

    overdue = 0
    if not paid and last is not None:
        cursor = due
        while overdue < 60:  # 五年上限，避免髒資料把迴圈拉爆
            cy, cm = _prev_month(cursor)
            cursor = _clamp_day(cy, cm, day)
            if cursor <= last:
                break
            overdue += 1

    balance = _num(liability.get("balance"))
    if str(liability.get("kind") or "loan") == "card":
        suggested = balance
    else:
        monthly = _num(liability.get("monthlyPayment"))
        # 最後一期的月付金會超過剩餘本金，clamp 才不會每次都撞到「超過餘額」
        suggested = min(monthly, balance) if monthly > 0 else 0.0

    return {
        "tracked": True,
        "dueDate": due.isoformat(),
        "paid": paid,
        # 餘額 0 的卡片不必提醒 —— 天天亮的警告等於沒有警告
        "pending": (not paid) and balance > 0,
        "suggested": round(max(suggested, 0.0), 4),
        "overduePeriods": overdue,
        "lastRepaidDate": last.isoformat() if last else "",
    }


def attach_due(
    liabilities: list[dict[str, Any]],
    repayments: list[dict[str, Any]],
    today: date,
) -> list[dict[str, Any]]:
    """回傳每筆掛上 `due` 的**新** list，不改動輸入。

    掛在 snapshot 層而不是 `compute()` 裡，因為 `portfolio.py` 不 import
    `liability_logic`（依賴單向，與 `trades` / `trade_logic` 同一條規則）。
    """
    return [{**l, "due": due_status(l, repayments, today)} for l in liabilities or []]
```

- [ ] **Step 4: 跑測試確認通過**

```
cd backend && python -m unittest test_liability_logic -v
```

Expected: 全數 PASS

- [ ] **Step 5: Commit**

```bash
git add backend/liability_logic.py backend/test_liability_logic.py
git commit -m "feat(liabilities): 待繳判定 due_status／attach_due"
```

---

## Task 3: `portfolio.py` 負債正規化與計算

**Files:**
- Modify: `backend/portfolio.py`
- Test: `backend/test_portfolio.py`（追加測試）

**Interfaces:**
- Consumes: 無（`portfolio.py` **不得** import `liability_logic`）
- Produces:
  - `portfolio.normalize_liability(payload: dict, existing_id: str | None = None) -> dict`
  - `portfolio.load()` 保證有 `data["liabilities"]`
  - `compute()` 新增輸出：`liabilities: list[dict]`（每筆含 `twdValue`，**不含** `due`）、`totals.liabilities`、`totals.netWorth`

- [ ] **Step 1: 寫失敗測試**

在 `backend/test_portfolio.py` 追加：

```python
class TestLiabilities(unittest.TestCase):
    def _data(self):
        return {
            "version": 1,
            "stocks": [],
            "cash": [{"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 100000.0}],
            "liabilities": [
                {
                    "id": "lia-home",
                    "kind": "loan",
                    "institution": "房貸",
                    "currency": "TWD",
                    "balance": 3000000.0,
                    "rate": 2.1,
                    "monthlyPayment": 20000.0,
                    "dueDay": 10,
                    "cashId": "c1",
                    "note": "",
                },
                {
                    "id": "lia-jpy",
                    "kind": "loan",
                    "institution": "日圓貸",
                    "currency": "JPY",
                    "balance": 1000000.0,
                    "rate": 1.0,
                    "monthlyPayment": 0.0,
                    "dueDay": 0,
                    "cashId": "",
                    "note": "",
                },
            ],
            "targets": {"stock": 70, "cash": 30},
        }

    def test_normalize_liability_defaults(self):
        row = portfolio.normalize_liability({"institution": "卡", "kind": "card"})
        self.assertTrue(row["id"].startswith("lia-"))
        self.assertEqual(row["currency"], "TWD")
        self.assertEqual(row["balance"], 0.0)
        self.assertEqual(row["dueDay"], 0)
        self.assertEqual(row["cashId"], "")

    def test_normalize_liability_rejects_unknown_kind(self):
        row = portfolio.normalize_liability({"institution": "x", "kind": "mortgage"})
        self.assertEqual(row["kind"], "loan")

    def test_normalize_liability_clamps_due_day(self):
        self.assertEqual(portfolio.normalize_liability({"dueDay": 99})["dueDay"], 31)
        self.assertEqual(portfolio.normalize_liability({"dueDay": -3})["dueDay"], 0)

    def test_compute_totals_liabilities_and_net_worth(self):
        out = portfolio.compute(self._data(), {}, {"TWD": 1.0, "JPY": 0.21})
        self.assertEqual(out["totals"]["liabilities"], 3210000.0)
        self.assertEqual(out["totals"]["total"], 100000.0)
        self.assertEqual(out["totals"]["netWorth"], -3110000.0)

    def test_compute_liability_rows_have_twd_value(self):
        out = portfolio.compute(self._data(), {}, {"TWD": 1.0, "JPY": 0.21})
        rows = {r["id"]: r for r in out["liabilities"]}
        self.assertEqual(rows["lia-jpy"]["twdValue"], 210000.0)
        self.assertEqual(rows["lia-jpy"]["currency"], "JPY")
        self.assertNotIn("due", rows["lia-jpy"])

    def test_liabilities_do_not_touch_allocation_or_rebalance(self):
        with_liab = portfolio.compute(self._data(), {}, {"TWD": 1.0, "JPY": 0.21})
        bare = dict(self._data())
        bare["liabilities"] = []
        without = portfolio.compute(bare, {}, {"TWD": 1.0, "JPY": 0.21})
        self.assertEqual(with_liab["allocation"], without["allocation"])
        self.assertEqual(with_liab["rebalance"], without["rebalance"])
        self.assertEqual(with_liab["brokerAllocation"], without["brokerAllocation"])
        self.assertEqual(with_liab["holdingAllocation"], without["holdingAllocation"])
        self.assertEqual(with_liab["totals"]["total"], without["totals"]["total"])

    def test_compute_without_liabilities_key(self):
        bare = {"stocks": [], "cash": [], "targets": {}}
        out = portfolio.compute(bare, {}, {"TWD": 1.0})
        self.assertEqual(out["liabilities"], [])
        self.assertEqual(out["totals"]["liabilities"], 0.0)
        self.assertEqual(out["totals"]["netWorth"], 0.0)
```

- [ ] **Step 2: 跑測試確認失敗**

```
cd backend && python -m unittest test_portfolio.TestLiabilities -v
```

Expected: FAIL — `AttributeError: module 'portfolio' has no attribute 'normalize_liability'`

- [ ] **Step 3: 寫實作**

3a. `backend/portfolio.py` 的 `EMPTY` 加一行：

```python
EMPTY: dict[str, Any] = {
    "version": 1,
    "stocks": [],
    "cash": [],
    "liabilities": [],
    "targets": {"stock": 0, "cash": 0},
}
```

3b. `load()` 的 setdefault 區塊加一行（在 `data.setdefault("cash", [])` 之後）：

```python
    data.setdefault("liabilities", [])
```

3c. 在 `normalize_cash()` 之後追加：

```python
LIABILITY_KINDS = ("card", "loan")


def normalize_liability(payload: dict[str, Any], existing_id: str | None = None) -> dict[str, Any]:
    """負債帳戶。`kind` 只有 card / loan 兩種，認不出來一律當 loan。

    `rate` / `monthlyPayment` **只顯示，不參與任何自動計算** —— 唯一的用途是
    待繳提示拿 `monthlyPayment` 當貸款的預填金額（見 liability_logic.due_status）。
    """
    kind = str(payload.get("kind") or "loan").strip().lower()
    if kind not in LIABILITY_KINDS:
        kind = "loan"

    try:
        due_day = int(float(payload.get("dueDay") or 0))
    except (TypeError, ValueError):
        due_day = 0

    def num(key: str) -> float:
        try:
            return float(payload.get(key) or 0)
        except (TypeError, ValueError):
            return 0.0

    return {
        "id": existing_id or str(payload.get("id") or new_id("lia")),
        "kind": kind,
        "institution": str(payload.get("institution") or "").strip(),
        "currency": str(payload.get("currency") or "TWD").strip().upper() or "TWD",
        "balance": num("balance"),
        "rate": num("rate"),
        "monthlyPayment": num("monthlyPayment"),
        # 0 = 不追蹤到期；1–31 才會進待繳判定
        "dueDay": max(0, min(31, due_day)),
        # 指定扣款帳戶。幣別檢查在 liability_logic.check_cash_link，不在這裡
        # —— 這個函式看不到 cash 陣列。
        "cashId": str(payload.get("cashId") or "").strip(),
        "note": str(payload.get("note") or ""),
    }
```

3d. `compute()` 內，現金那一段（`cash.sort(...)` 之後、`total = ...` 之前）插入：

```python
    # 負債。**不進 total、不進 allocation、不進 rebalance** —— 目標配置只在
    # 資產之間分配，貸款不該讓「台股佔比」失真，也不該讓 rebalance 建議去追
    # 一個被負債壓低的分母。
    liabilities: list[dict[str, Any]] = []
    liability_total_twd = 0.0
    for l in data.get("liabilities") or []:
        currency = str(l.get("currency") or "TWD").upper()
        balance = float(l.get("balance") or 0)
        rate = float(rates.get(currency, 1.0))
        twd = balance * rate
        liability_total_twd += twd
        liabilities.append(
            {
                "id": l.get("id"),
                "kind": str(l.get("kind") or "loan"),
                "institution": l.get("institution", ""),
                "currency": currency,
                "balance": round(balance, 2),
                "rate": float(l.get("rate") or 0),
                "monthlyPayment": float(l.get("monthlyPayment") or 0),
                "dueDay": int(l.get("dueDay") or 0),
                "cashId": str(l.get("cashId") or ""),
                "fxRate": round(rate, 6),
                "twdValue": round(twd, 2),
                "note": l.get("note", ""),
            }
        )

    liabilities.sort(key=lambda x: x["twdValue"], reverse=True)
```

3e. `compute()` 的 return dict：`"cash": cash,` 之後加 `"liabilities": liabilities,`；`totals` 內 `"cashTwd": ...` 之後加：

```python
            "liabilities": round(liability_total_twd, 2),
            "netWorth": round(total - liability_total_twd, 2),
```

- [ ] **Step 4: 跑測試確認通過**

```
cd backend && python -m unittest test_portfolio test_trades test_trade_logic test_fx_transfers -v
cd cloud && .venv/Scripts/python -m unittest test_snapshot -v
```

Expected: 全數 PASS（`portfolio.py` 是共用檔案，兩套都要綠）

- [ ] **Step 5: Commit**

```bash
git add backend/portfolio.py backend/test_portfolio.py
git commit -m "feat(liabilities): portfolio 支援負債與淨資產計算"
```

---

## Task 4: `liabilities.py` 本機適配器

**Files:**
- Create: `backend/liabilities.py`
- Test: `backend/test_liabilities.py`

**Interfaces:**
- Consumes: Task 1–3 的 `liability_logic` 與 `portfolio`
- Produces:
  - `liabilities.LiabilityError`（re-export）
  - `load(limit: int = 0) -> dict` — `{"repayments": [...], "summary": {"count": int}}`
  - `rows() -> list[dict]` — 只取還款列，給 snapshot 掛 `due` 用
  - `preview(payload) -> dict`
  - `record(payload) -> dict` — `{"repayment": row}`
  - `update(repayment_id, payload) -> dict`
  - `delete(repayment_id) -> dict`
  - `replace_all(rows: list[dict]) -> None` — agent 拉取用

- [ ] **Step 1: 寫失敗測試**

建立 `backend/test_liabilities.py`：

```python
import json
import tempfile
import unittest
from pathlib import Path

import liabilities
import portfolio

SEED = {
    "version": 1,
    "stocks": [],
    "cash": [{"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 100000.0}],
    "liabilities": [
        {
            "id": "lia-card",
            "kind": "card",
            "institution": "國泰 CUBE 卡",
            "currency": "TWD",
            "balance": 8000.0,
            "rate": 0.0,
            "monthlyPayment": 0.0,
            "dueDay": 15,
            "cashId": "c1",
            "note": "",
        }
    ],
    "targets": {"stock": 70, "cash": 30},
}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self._pf, self._bk = portfolio.DATA_PATH, portfolio.BACKUP_DIR
        self._rp = liabilities.DATA_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"
        liabilities.DATA_PATH = root / "repayments.jsonl"
        portfolio.DATA_PATH.write_text(json.dumps(SEED), encoding="utf-8")

    def tearDown(self):
        portfolio.DATA_PATH, portfolio.BACKUP_DIR = self._pf, self._bk
        liabilities.DATA_PATH = self._rp
        self.tmp.cleanup()


class TestRecord(Base):
    def test_record_moves_cash_and_balance_and_appends_row(self):
        out = liabilities.record(
            {"liabilityId": "lia-card", "cashId": "c1", "amount": 8000, "date": "2026-08-15"}
        )
        self.assertEqual(out["repayment"]["principal"], 8000.0)
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 92000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 0.0)
        self.assertEqual(liabilities.load()["summary"]["count"], 1)

    def test_record_rejects_over_balance(self):
        with self.assertRaises(liabilities.LiabilityError):
            liabilities.record({"liabilityId": "lia-card", "cashId": "c1", "amount": 9000})
        # 失敗不得留下半套：現金與餘額都不能動
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 100000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 8000.0)
        self.assertEqual(liabilities.load()["summary"]["count"], 0)


class TestUpdateDelete(Base):
    def test_update_reverses_then_applies(self):
        first = liabilities.record(
            {"liabilityId": "lia-card", "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        liabilities.update(
            first["repayment"]["id"],
            {"liabilityId": "lia-card", "cashId": "c1", "amount": 5000, "date": "2026-08-15"},
        )
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 95000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 3000.0)
        rows = liabilities.load()["repayments"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["amount"], 5000.0)
        self.assertEqual(rows[0]["id"], first["repayment"]["id"])

    def test_delete_removes_row_but_restores_nothing(self):
        first = liabilities.record(
            {"liabilityId": "lia-card", "cashId": "c1", "amount": 3000, "date": "2026-08-15"}
        )
        liabilities.delete(first["repayment"]["id"])
        self.assertEqual(liabilities.load()["summary"]["count"], 0)
        data = portfolio.load()
        self.assertEqual(data["cash"][0]["amount"], 97000.0)
        self.assertEqual(data["liabilities"][0]["balance"], 5000.0)

    def test_delete_unknown_raises(self):
        with self.assertRaises(liabilities.LiabilityError):
            liabilities.delete("rep-nope")


class TestReplaceAll(Base):
    def test_replace_all_overwrites_file(self):
        liabilities.record({"liabilityId": "lia-card", "cashId": "c1", "amount": 1000})
        liabilities.replace_all([{"id": "rep-x", "date": "2026-01-01", "amount": 5}])
        rows = liabilities.load()["repayments"]
        self.assertEqual([r["id"] for r in rows], ["rep-x"])

    def test_replace_all_rejects_non_list(self):
        with self.assertRaises(liabilities.LiabilityError):
            liabilities.replace_all({"nope": 1})


class TestRows(Base):
    def test_rows_returns_plain_list(self):
        liabilities.record({"liabilityId": "lia-card", "cashId": "c1", "amount": 1000})
        self.assertEqual(len(liabilities.rows()), 1)


if __name__ == "__main__":
    unittest.main()
```

- [ ] **Step 2: 跑測試確認失敗**

```
cd backend && python -m unittest test_liabilities -v
```

Expected: FAIL — `ModuleNotFoundError: No module named 'liabilities'`

- [ ] **Step 3: 寫實作**

建立 `backend/liabilities.py`（形狀照抄 `fx_transfers.py`）：

```python
"""還款流水帳：JSONL `data/repayments.jsonl`。

負債與現金的變更走 `portfolio.mutate()`（同一把鎖、同一次寫入）；紀錄本身
可刪（**不還原**）或 update（反轉再套用）。

`cloud.enabled = true` 時本機不是真實來源 —— `main.py` 會先 proxy 到雲端，
成功後由 agent 把雲端資料寫回這裡當快取（`replace_all`）。
"""

from __future__ import annotations

import copy
import json
import threading
from pathlib import Path
from typing import Any

import liability_logic
import portfolio

BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "data" / "repayments.jsonl"
_lock = threading.RLock()

LiabilityError = liability_logic.LiabilityError


def _read_lines() -> list[dict[str, Any]]:
    if not DATA_PATH.exists():
        return []
    rows: list[dict[str, Any]] = []
    try:
        with DATA_PATH.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(row, dict) and row.get("id"):
                    rows.append(row)
    except OSError:
        return []
    return rows


def _rewrite_locked(rows: list[dict[str, Any]]) -> None:
    tmp = DATA_PATH.with_suffix(".jsonl.tmp")
    tmp.parent.mkdir(parents=True, exist_ok=True)
    with tmp.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(DATA_PATH)


def _append_locked(row: dict[str, Any]) -> None:
    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DATA_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def replace_all(rows: list[dict[str, Any]]) -> None:
    if not isinstance(rows, list):
        raise LiabilityError("repayments 必須是陣列")
    cleaned = [r for r in rows if isinstance(r, dict) and r.get("id")]
    with _lock:
        _rewrite_locked(cleaned)


def rows() -> list[dict[str, Any]]:
    """只取列，給 snapshot 掛 `due` 用。"""
    with _lock:
        return _read_lines()


def load(limit: int = 0) -> dict[str, Any]:
    data = rows()
    data.sort(key=lambda r: (str(r.get("date") or ""), float(r.get("ts") or 0)), reverse=True)
    total = len(data)
    if limit and limit > 0:
        data = data[:limit]
    return {"repayments": data, "summary": {"count": total}}


def preview(payload: dict[str, Any]) -> dict[str, Any]:
    return liability_logic.preview_from_data(portfolio.load(), payload)


def record(payload: dict[str, Any]) -> dict[str, Any]:
    liability_logic.parse(payload)
    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            box.append(
                liability_logic.apply_to_data(data, payload, new_id=portfolio.new_id)
            )
        except LiabilityError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise LiabilityError(error[0])
    if not box:
        raise LiabilityError("無法套用這筆還款")
    with _lock:
        _append_locked(box[0]["repayment"])
    return box[0]


def update(repayment_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    liability_logic.parse(payload)
    with _lock:
        existing = next(
            (r for r in _read_lines() if str(r.get("id")) == str(repayment_id)), None
        )
    if existing is None:
        raise LiabilityError("找不到這筆還款紀錄")

    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            # 先在副本上跑完反轉＋套用，成功了才寫回 data —— 中途失敗時
            # data 一個欄位都沒被改過
            draft = copy.deepcopy(data)
            outcome = liability_logic.replace_repayment(
                draft, existing, payload, new_id=portfolio.new_id
            )
            data["cash"] = draft.get("cash") or []
            data["liabilities"] = draft.get("liabilities") or []
            box.append(outcome)
        except LiabilityError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise LiabilityError(error[0])
    if not box:
        raise LiabilityError("無法更新這筆還款")

    new_row = box[0]["repayment"]
    with _lock:
        current = _read_lines()
        found = False
        for i, r in enumerate(current):
            if str(r.get("id")) == str(repayment_id):
                current[i] = new_row
                found = True
                break
        if not found:
            current.append(new_row)
        _rewrite_locked(current)
    return box[0]


def delete(repayment_id: str) -> dict[str, Any]:
    """只刪紀錄，現金與負債餘額**不還原**。

    紀錄寫下之後餘額可能已被手動改過、負債可能已刪除，「反向套用」在那些情況
    下不是失敗就是安靜地寫錯數字。寧可讓使用者自己去負債頁改一行。
    """
    with _lock:
        current = _read_lines()
        keep = [r for r in current if str(r.get("id")) != str(repayment_id)]
        if len(keep) == len(current):
            raise LiabilityError("找不到這筆還款紀錄")
        _rewrite_locked(keep)
    return {"ok": True, "removed": repayment_id}
```

- [ ] **Step 4: 跑測試確認通過**

```
cd backend && python -m unittest test_liabilities -v
```

Expected: 全數 PASS

- [ ] **Step 5: Commit**

```bash
git add backend/liabilities.py backend/test_liabilities.py
git commit -m "feat(liabilities): 本機還款流水帳適配器"
```

---

## Task 5: 本機 API 端點

**Files:**
- Modify: `backend/main.py`
- Test: 手動打端點（見 Step 4）

**Interfaces:**
- Consumes: Task 1–4
- Produces（本機與雲端同一形狀）:
  - `GET /api/liabilities?limit=0` → `{"repayments": [...], "summary": {...}}`
  - `POST|PUT|DELETE /api/liabilities[/{id}]` → snapshot
  - `POST /api/repayments/preview` → preview dict
  - `POST|PUT /api/repayments[/{id}]` → snapshot + `repaymentResult`
  - `DELETE /api/repayments/{id}` → `{"ok": true, "removed": id}`
  - snapshot 的 `liabilities[]` 每筆多一個 `due` 區塊

- [ ] **Step 1: 加 import 與 `_snapshot()` 掛 `due`**

`backend/main.py` 的 import 區加（照字母序放在 `import history` 附近）：

```python
import liabilities
import liability_logic
```

在 `_snapshot()` 內，`result = portfolio.compute(...)` 之後、`result["fx"] = rate_info` 之前插入：

```python
    # 待繳判定掛在這一層而不是 compute() 裡 —— portfolio.py 不 import
    # liability_logic（依賴單向），而且 compute() 拿不到還款流水帳。
    result["liabilities"] = liability_logic.attach_due(
        result.get("liabilities") or [], liabilities.rows(), date.today()
    )
```

檔頭若還沒有 `from datetime import date` 就補上。

- [ ] **Step 2: 加負債 CRUD 端點**

在 `backend/main.py` 的現金 CRUD 區塊之後、換匯區塊之前插入：

```python
# --------------------------------------------------------------------------
# 負債（貸款／信用卡）
# --------------------------------------------------------------------------


def _check_cash_link(item: dict[str, Any]) -> None:
    """扣款帳戶幣別必須等於負債幣別。**設定當下就擋**，不要等到記還款才失敗。"""
    try:
        liability_logic.check_cash_link(portfolio.load(), item)
    except liability_logic.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/liabilities")
def create_liability(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/liabilities", "POST", payload)
        return _snapshot_after_cloud(cloud_res)

    item = portfolio.normalize_liability(body)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="負債名稱不可空白")
    _check_cash_link(item)
    portfolio.mutate(lambda d: d.setdefault("liabilities", []).append(item))
    return _snapshot()


@app.put("/api/liabilities/{liability_id}")
def update_liability(liability_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write(f"/api/liabilities/{liability_id}", "PUT", payload)
        return _snapshot_after_cloud(cloud_res)

    item = portfolio.normalize_liability(body, existing_id=liability_id)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="負債名稱不可空白")
    _check_cash_link(item)
    found = {"hit": False}

    def apply(d: dict[str, Any]) -> None:
        rows = d.setdefault("liabilities", [])
        for i, l in enumerate(rows):
            if l.get("id") == liability_id:
                rows[i] = item
                found["hit"] = True
                return

    portfolio.mutate(apply)
    if not found["hit"]:
        raise HTTPException(status_code=404, detail="找不到該負債")
    return _snapshot()


@app.delete("/api/liabilities/{liability_id}")
def delete_liability(
    liability_id: str, body: dict[str, Any] | None = Body(None)
) -> dict[str, Any]:
    """刪負債**保留**既有還款紀錄 —— 紀錄有 liabilityName 快照，仍讀得懂。
    與刪股票不刪交易紀錄一致。"""
    if CFG.cloud_ready:
        cloud_res = _cloud_write(
            f"/api/liabilities/{liability_id}",
            "DELETE",
            {"version": _resolve_write_version(body)},
        )
        return _snapshot_after_cloud(cloud_res)

    portfolio.mutate(
        lambda d: d.__setitem__(
            "liabilities",
            [l for l in (d.get("liabilities") or []) if l.get("id") != liability_id],
        )
    )
    return _snapshot()
```

- [ ] **Step 3: 加還款端點**

接在上面之後：

```python
@app.get("/api/liabilities")
def list_repayments(limit: int = 0) -> dict[str, Any]:
    return liabilities.load(limit=limit)


@app.post("/api/repayments/preview")
def preview_repayment(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return liabilities.preview(body)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/repayments")
def create_repayment(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/repayments", "POST", payload)
        result = cloud_res.get("repaymentResult")
        snapshot = _snapshot_after_cloud(cloud_res)
        if result is not None:
            snapshot["repaymentResult"] = result
        return snapshot
    try:
        outcome = liabilities.record(body)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    snapshot = _snapshot()
    snapshot["repaymentResult"] = outcome
    return snapshot


@app.put("/api/repayments/{repayment_id}")
def edit_repayment(repayment_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write(f"/api/repayments/{repayment_id}", "PUT", payload)
        result = cloud_res.get("repaymentResult")
        snapshot = _snapshot_after_cloud(cloud_res)
        if result is not None:
            snapshot["repaymentResult"] = result
        return snapshot
    try:
        outcome = liabilities.update(repayment_id, body)
    except liabilities.LiabilityError as exc:
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    snapshot = _snapshot()
    snapshot["repaymentResult"] = outcome
    return snapshot


@app.delete("/api/repayments/{repayment_id}")
def remove_repayment(repayment_id: str) -> dict[str, Any]:
    if CFG.cloud_ready:
        cloud_res = _cloud_write(f"/api/repayments/{repayment_id}", "DELETE", None)
        try:
            AGENT.pull_now()
        except Exception as exc:  # noqa: BLE001
            print(f"[mywallet] 刪還款後 pull 失敗：{exc}")
            try:
                liabilities.delete(repayment_id)
            except liabilities.LiabilityError:
                pass
        return cloud_res if cloud_res else {"ok": True, "removed": repayment_id}
    try:
        return liabilities.delete(repayment_id)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
```

- [ ] **Step 4: 打真實端點驗證**

**Python 不會熱重載**，獨立腳本驗證不算數 —— 一定要打執行中的後端。先確認 `config.ini` 的 `[cloud] enabled` 暫時設為 `false`（本輪先驗本機路徑），然後：

```bash
cd backend && python -m uvicorn main:app --host 127.0.0.1 --port 8756 &
sleep 3
curl -s -X POST localhost:8756/api/liabilities -H 'Content-Type: application/json' \
  -d '{"kind":"card","institution":"測試卡","currency":"TWD","balance":8000,"dueDay":15}' \
  | python -c "import sys,json;d=json.load(sys.stdin);print(d['liabilities'],d['totals']['netWorth'])"
```

Expected: 印出一筆負債（含 `due` 區塊）與變小的 `netWorth`

```bash
LIA=$(curl -s localhost:8756/api/snapshot | python -c "import sys,json;print(json.load(sys.stdin)['liabilities'][0]['id'])")
curl -s -X POST localhost:8756/api/repayments/preview -H 'Content-Type: application/json' \
  -d "{\"liabilityId\":\"$LIA\",\"amount\":8000}"
```

Expected: `balanceAfter` = 0、`warning` = `""`

驗完把剛剛建立的測試負債刪掉：

```bash
curl -s -X DELETE localhost:8756/api/liabilities/$LIA
```

- [ ] **Step 5: Commit**

```bash
git add backend/main.py
git commit -m "feat(liabilities): 本機負債與還款 API 端點"
```

---

## Task 6: 前端型別、API client、導覽

**Files:**
- Modify: `src/types.ts`, `src/api.ts`, `src/prefs.ts`, `src/components/Sidebar.tsx`

**Interfaces:**
- Consumes: Task 5 的端點形狀
- Produces:
  - `Liability` / `Repayment` / `DueStatus` / `RepaymentPreview` / `RepaymentsResponse` 型別
  - `Page` 多一個 `'liabilities'`
  - `Totals` 多 `liabilities` / `netWorth`
  - `Snapshot` 多 `liabilities: Liability[]` 與可選 `repaymentResult`
  - `api.liabilities` / `previewRepayment` / `createLiability` / `updateLiability` / `deleteLiability` / `createRepayment` / `updateRepayment` / `deleteRepayment`

- [ ] **Step 1: 加型別**

`src/types.ts`：

```ts
export type LiabilityKind = 'card' | 'loan';

export interface DueStatus {
  tracked: boolean;
  /** tracked=false 時以下欄位不存在 */
  dueDate?: string;
  paid?: boolean;
  pending?: boolean;
  suggested?: number;
  overduePeriods?: number;
  lastRepaidDate?: string;
}

export interface Liability {
  id: string;
  kind: LiabilityKind;
  institution: string;
  currency: string;
  balance: number;
  /** 年利率 %，0 = 未填。只顯示，不參與計算 */
  rate: number;
  /** 月付金，0 = 未填。只顯示，外加當作貸款待繳的預填金額 */
  monthlyPayment: number;
  /** 每月繳款日 1–31，0 = 不追蹤到期 */
  dueDay: number;
  /** 指定扣款帳戶，空 = 每次自己選 */
  cashId: string;
  fxRate: number;
  twdValue: number;
  note: string;
  due: DueStatus;
}

export interface Repayment {
  id: string;
  ts: number;
  date: string;
  liabilityId: string;
  /** 記錄當下的名稱快照 */
  liabilityName: string;
  cashId: string;
  cashInstitution: string;
  currency: string;
  /** 實付總額，扣現金 */
  amount: number;
  /** 其中利息，只支出不還本 */
  interest: number;
  /** amount − interest，只有這部分減負債 */
  principal: number;
  note: string;
}

export interface RepaymentsResponse {
  repayments: Repayment[];
  summary: { count: number };
}

export interface RepaymentPreview {
  date: string;
  liabilityId: string;
  liabilityName: string;
  cashId: string;
  cashInstitution: string;
  currency: string;
  amount: number;
  interest: number;
  principal: number;
  balanceBefore: number;
  balanceAfter: number;
  cashBefore: number;
  cashAfter: number;
  warning: string;
  note: string;
}

export interface RepaymentResult {
  repayment: Repayment;
}
```

`Page` 改成：

```ts
export type Page =
  | 'overview'
  | 'stocks'
  | 'cash'
  | 'liabilities'
  | 'targets'
  | 'trades'
  | 'history';
```

`Totals` 加：

```ts
  /** 負債台幣總額。total 不含它 */
  liabilities: number;
  /** total − liabilities */
  netWorth: number;
```

`Snapshot` 加：

```ts
  liabilities: Liability[];
  /** 只有從記錄還款的端點回來的 snapshot 才有 */
  repaymentResult?: RepaymentResult;
```

- [ ] **Step 2: 加 API client**

`src/api.ts` 的 import 加 `Liability`（未直接用可略）、`RepaymentPreview`、`RepaymentsResponse`；在 `deleteFx` 之後追加：

```ts
  liabilities: (limit = 0) =>
    request<RepaymentsResponse>(`/api/liabilities?limit=${limit}`),
  createLiability: (l: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/liabilities', json(withVersion({ ...l }, version), 'POST')),
  updateLiability: (id: string, l: Record<string, unknown>, version?: number) =>
    request<Snapshot>(`/api/liabilities/${id}`, json(withVersion({ ...l }, version), 'PUT')),
  deleteLiability: (id: string, version?: number) =>
    request<Snapshot>(`/api/liabilities/${id}`, json(withVersion({}, version), 'DELETE')),
  previewRepayment: (r: Record<string, unknown>) =>
    request<RepaymentPreview>('/api/repayments/preview', json(r, 'POST')),
  createRepayment: (r: Record<string, unknown>, version?: number) =>
    request<Snapshot>('/api/repayments', json(withVersion({ ...r }, version), 'POST')),
  updateRepayment: (id: string, r: Record<string, unknown>, version?: number) =>
    request<Snapshot>(`/api/repayments/${id}`, json(withVersion({ ...r }, version), 'PUT')),
  deleteRepayment: (id: string) =>
    request<{ ok: boolean }>(`/api/repayments/${id}`, { method: 'DELETE' }),
```

若 `json()` 目前不支援 `'DELETE'`，改用與 `deleteCash` 相同的既有寫法（照 `src/api.ts` 裡 `deleteCash` 的形狀複製）。

- [ ] **Step 3: 導覽與偏好**

`src/prefs.ts` 的 `PAGES` 改：

```ts
const PAGES: readonly Page[] = [
  'overview',
  'stocks',
  'cash',
  'liabilities',
  'targets',
  'trades',
  'history',
];
```

`src/components/Sidebar.tsx`：`ICONS` 加一個（放在 `cash` 之後）——

```tsx
  // 帳單／收據：一張紙加一條撕邊，跟 cash 的卡片造型區隔
  liabilities: (
    <>
      <path d="M6 3.5h12v17l-3-1.8-3 1.8-3-1.8-3 1.8z" />
      <path d="M9.5 8.5h5" />
      <path d="M9.5 12.5h5" />
    </>
  ),
```

`NAV` 在 `cash` 之後插入：

```tsx
  { id: 'liabilities', label: '負債' },
```

`Props.counts` 型別改成 `{ stocks: number; cash: number; liabilities: number }`，並在 badge 判斷處（現行 `if (id === 'cash' && counts.cash)` 那一段）追加：

```tsx
    if (id === 'liabilities' && counts.liabilities) return String(counts.liabilities);
```

- [ ] **Step 4: typecheck**

```
npm run typecheck
```

Expected: 只剩 `App.tsx` 缺 `counts.liabilities` 與 `page === 'liabilities'` 分支的錯誤 —— 那是 Task 8 補。先在 `App.tsx` 傳 `counts={{ stocks: ..., cash: ..., liabilities: snap?.liabilities.length ?? 0 }}` 讓 typecheck 過。

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/api.ts src/prefs.ts src/components/Sidebar.tsx src/App.tsx
git commit -m "feat(liabilities): 前端型別、API client 與導覽項"
```

---

## Task 7: `LiabilityTable` 與 `LiabilityModal`

**Files:**
- Create: `src/components/LiabilityTable.tsx`, `src/components/LiabilityModal.tsx`

**Interfaces:**
- Consumes: Task 6 的 `Liability` / `CashRow` / `api`
- Produces:
  - `<LiabilityTable rows={Liability[]} cash={CashRow[]} onEdit? onDelete? />`
  - `<LiabilityModal row?={Liability} cash={CashRow[]} onClose={() => void} onSubmit={(payload: Record<string, unknown>) => Promise<void>} />`

- [ ] **Step 1: 寫 `LiabilityTable`**

```tsx
import type { CashRow, Liability } from '../types';
import { money } from '../format';

interface Props {
  rows: Liability[];
  cash: CashRow[];
  onEdit?: (row: Liability) => void;
  onDelete?: (row: Liability) => void;
}

const KIND_LABEL: Record<Liability['kind'], string> = { card: '信用卡', loan: '貸款' };

export default function LiabilityTable({ rows, cash, onEdit, onDelete }: Props) {
  const canAct = Boolean(onEdit || onDelete);
  const cashName = (id: string) => cash.find((c) => c.id === id)?.institution ?? '';

  if (rows.length === 0) {
    return <div className="empty">還沒有負債。貸款與信用卡的未償餘額都記在這裡。</div>;
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>名稱</th>
          <th>種類</th>
          <th className="num">餘額</th>
          <th className="num">台幣值</th>
          <th className="num">年利率</th>
          <th className="num">月付</th>
          <th>繳款日</th>
          <th>扣款帳戶</th>
          <th>備註</th>
          {canAct && <th style={{ width: onEdit && onDelete ? 72 : 44 }} />}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td>
              <div className="sym">
                <span className="n">{r.institution}</span>
                <span className="c">{r.currency}</span>
              </div>
            </td>
            <td>
              <span className="tag" style={{ marginLeft: 0 }}>
                {KIND_LABEL[r.kind]}
              </span>
            </td>
            {/* 負債用中性色。--up / --down 是台股漲跌慣例，不是好壞的通用語意 */}
            <td className="num">{money(r.balance)}</td>
            <td className="num" style={{ color: 'var(--ink-2)' }}>
              {money(r.twdValue)}
            </td>
            <td className="num">{r.rate > 0 ? `${r.rate}%` : '—'}</td>
            <td className="num">{r.monthlyPayment > 0 ? money(r.monthlyPayment) : '—'}</td>
            <td>{r.dueDay > 0 ? `每月 ${r.dueDay} 號` : '—'}</td>
            <td style={{ color: 'var(--ink-3)', fontSize: 12 }}>
              {r.cashId ? cashName(r.cashId) || r.cashId : '未指定'}
            </td>
            <td style={{ color: 'var(--ink-3)', fontSize: 12 }}>{r.note || '—'}</td>
            {canAct && (
              <td>
                <div className="row-actions">
                  {onEdit && (
                    <button className="btn ghost icon" title="編輯" onClick={() => onEdit(r)}>
                      ✎
                    </button>
                  )}
                  {onDelete && (
                    <button className="btn ghost icon" title="刪除" onClick={() => onDelete(r)}>
                      ✕
                    </button>
                  )}
                </div>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

- [ ] **Step 2: 寫 `LiabilityModal`**

版型照 `src/components/CashModal.tsx`（**先讀那個檔案**，沿用它的 `Modal` 包裝、`field` class 與送出／錯誤處理慣例）。表單欄位：

| 欄位 | 控制項 | 驗證 |
|---|---|---|
| 種類 | `<select>` card / loan | — |
| 名稱 | text | 空白時停用送出 |
| 幣別 | text（大寫） | 預設 TWD |
| 目前餘額 | number | ≥ 0 |
| 年利率 % | number，選填 | ≥ 0 |
| 月付金 | number，選填 | ≥ 0 |
| 繳款日 | number 1–31，選填（0 = 不追蹤） | 0–31 |
| 扣款帳戶 | `<select>`，選項只列**與負債幣別相同**的現金帳戶，外加「不指定」 | — |
| 備註 | text | — |

關鍵行為：幣別改變時，若目前選的 `cashId` 幣別已不符，**自動清成空字串**並在欄位下方顯示一行提示「幣別改了，扣款帳戶已清空」。這是不變條件 4 在前端的對應 —— 後端 `check_cash_link` 仍會擋，但不要讓使用者按下送出才發現。

送出時 `onSubmit({ kind, institution, currency, balance, rate, monthlyPayment, dueDay, cashId, note })`。

- [ ] **Step 3: typecheck**

```
npm run typecheck
```

Expected: PASS（元件尚未被引用也會過）

- [ ] **Step 4: 目視確認**

暫時在 `App.tsx` 的 `cash` 分頁底部插入 `<LiabilityTable rows={[]} cash={snap?.cash ?? []} />`，`npm run app`，確認空狀態文案顯示正常，然後**移除這行暫時的程式碼**。

- [ ] **Step 5: Commit**

```bash
git add src/components/LiabilityTable.tsx src/components/LiabilityModal.tsx
git commit -m "feat(liabilities): 負債表格與新增／編輯對話框"
```

---

## Task 8: 還款元件、待繳列與 `liabilities` 分頁

**Files:**
- Create: `src/components/RepaymentTable.tsx`, `src/components/RepaymentModal.tsx`, `src/components/DueNotice.tsx`
- Modify: `src/App.tsx`

**Interfaces:**
- Consumes: Task 6–7
- Produces:
  - `<RepaymentTable rows={Repayment[]} onEdit? onDelete? />`
  - `<RepaymentModal row?={Repayment} liabilities={Liability[]} cash={CashRow[]} preset?={{ liabilityId: string; amount: number }} onClose onSubmit />`
  - `<DueNotice rows={Liability[]} onPay={(l: Liability) => void} />`
  - `App.tsx` 新增 `page === 'liabilities'` 區塊與 `repayList` 狀態

- [ ] **Step 1: 寫 `DueNotice`**

```tsx
import type { Liability } from '../types';
import { money } from '../format';

interface Props {
  rows: Liability[];
  onPay?: (row: Liability) => void;
}

/**
 * 待繳提示。**純顯示** —— 這裡不會扣任何錢，按下按鈕只是把還款對話框
 * 預填好打開。文案用「記一筆還款」不用「扣款」，不要讓人以為按下去會送出金流。
 */
export default function DueNotice({ rows, onPay }: Props) {
  const pending = rows.filter((r) => r.due.tracked && r.due.pending);
  if (pending.length === 0) return null;

  return (
    <div className="notice info" style={{ display: 'grid', gap: 8 }}>
      {pending.map((r) => (
        <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span>
            <strong>{r.institution}</strong> {r.due.dueDate} 到期
            {(r.due.overduePeriods ?? 0) > 0 && (
              <span style={{ color: 'var(--ink-3)' }}>
                （已過 {r.due.overduePeriods} 期未記）
              </span>
            )}
            {(r.due.suggested ?? 0) > 0 && <> · 約 {money(r.due.suggested ?? 0)} {r.currency}</>}
          </span>
          <span className="grow" />
          {onPay && (
            <button className="btn" onClick={() => onPay(r)}>
              記一筆還款
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
```

- [ ] **Step 2: 寫 `RepaymentTable`**

欄位：日期、負債（`liabilityName`）、扣款帳戶（`cashInstitution || '不動現金'`）、實付（`amount` + `currency`）、其中利息（`interest > 0` 才顯示，否則 `—`）、減本金（`principal`）、備註、操作。版型照 `src/components/FxTable.tsx`（同樣的 `table` / `sym` / `row-actions` class），空狀態文案：「還沒有還款紀錄。」金額一律用 `money()`。**不套 `trendClass`。**

- [ ] **Step 3: 寫 `RepaymentModal`**

版型照 `src/components/FxModal.tsx`（**先讀那個檔案**，沿用它的試算 debounce 與 `warning` 呈現）。欄位：

| 欄位 | 控制項 |
|---|---|
| 日期 | date，預設今天 |
| 負債 | `<select>`，`preset` 有值時預選並鎖定 |
| 實付金額 | number，`preset.amount` 預填 |
| 其中利息 | number，選填，預設 0，欄位說明寫「留空＝全額扣本金」 |
| 扣款帳戶 | `<select>`，選項只列**與所選負債幣別相同**的現金帳戶，外加「不動現金」；預設帶入負債的 `cashId` |
| 備註 | text |

輸入變動時（250ms debounce）呼叫 `api.previewRepayment(...)`，把回傳的 `principal` / `balanceAfter` / `cashAfter` 顯示在對話框下方，`warning` 非空時用 `notice err` 呈現並**停用送出**。

送出 `onSubmit({ date, liabilityId, cashId, amount, interest, note })`。

- [ ] **Step 4: 組裝 `liabilities` 分頁**

`src/App.tsx`：

1. import 四個新元件與 `RepaymentsResponse` 型別。
2. 加狀態：`const [repayList, setRepayList] = useState<RepaymentsResponse | null>(null);` 與 `pullRepay`（照現行 `pullFx` 的形狀複製，改呼叫 `api.liabilities()`）。
3. `modal` 的 union 加 `{ kind: 'liability'; row?: Liability }` 與 `{ kind: 'repayment'; row?: Repayment; preset?: { liabilityId: string; amount: number } }`。
4. 在 `page === 'cash'` 區塊之後插入：

```tsx
{page === 'liabilities' && (
  <>
    <DueNotice
      rows={snap?.liabilities ?? []}
      onPay={
        canEdit
          ? (l) =>
              setModal({
                kind: 'repayment',
                preset: { liabilityId: l.id, amount: l.due.suggested ?? 0 },
              })
          : undefined
      }
    />

    <section className="glass panel">
      <div className="panel-head">
        <h2>負債帳戶</h2>
        <span className="sub">{money(totals?.liabilities ?? 0)}</span>
        <span className="grow" />
        {canEdit && (
          <button className="btn primary" onClick={() => setModal({ kind: 'liability' })}>
            ＋ 新增負債
          </button>
        )}
      </div>
      <LiabilityTable
        rows={snap?.liabilities ?? []}
        cash={snap?.cash ?? []}
        onEdit={canEdit ? (row) => setModal({ kind: 'liability', row }) : undefined}
        onDelete={
          canEdit
            ? (row) =>
                ask(
                  '刪除負債',
                  `確定要刪除「${row.institution}」嗎？\n\n既有的還款紀錄會保留。`,
                  async () => {
                    try {
                      apply(await api.deleteLiability(row.id, snap?.version));
                    } catch (e) {
                      if (await handleConflict(e)) return;
                      throw e;
                    }
                  },
                )
            : undefined
        }
      />
    </section>

    <section className="glass panel" style={{ marginTop: 16 }}>
      <div className="panel-head">
        <h2>還款紀錄</h2>
        <span className="sub">
          {repayList ? `${repayList.summary.count} 筆` : '手動記錄'}
        </span>
        <span className="grow" />
        {canEdit && (
          <button className="btn primary" onClick={() => setModal({ kind: 'repayment' })}>
            ＋ 記一筆還款
          </button>
        )}
      </div>
      <RepaymentTable
        rows={repayList?.repayments ?? []}
        onEdit={canEdit ? (row) => setModal({ kind: 'repayment', row }) : undefined}
        onDelete={
          canEdit
            ? (row) =>
                ask(
                  '刪除還款紀錄',
                  `確定刪除 ${row.date}「${row.liabilityName} ${row.amount}」？\n\n現金餘額與負債餘額都不會跟著還原。`,
                  async () => {
                    try {
                      await api.deleteRepayment(row.id);
                      await pullRepay();
                      await refresh();
                    } catch (e) {
                      if (await handleConflict(e)) return;
                      throw e;
                    }
                  },
                )
            : undefined
        }
      />
    </section>
  </>
)}
```

5. 在 modal 渲染區塊加兩個分支，送出後 `apply(snapshot)` 並 `await pullRepay()`。
6. `counts` 傳 `liabilities: snap?.liabilities.length ?? 0`。

- [ ] **Step 5: typecheck 與目視驗證**

```
npm run typecheck && npm run app
```

Expected: typecheck PASS；App 開起來側邊欄有「負債」分頁，能新增一筆卡片、記一筆還款、看到現金與餘額同時變動。驗完把測試資料刪掉。

> 注意：切分頁會改掉 `localStorage` 記的偏好。驗完切回使用者原本的分頁，或在收工訊息裡講出來。

- [ ] **Step 6: Commit**

```bash
git add src/components/RepaymentTable.tsx src/components/RepaymentModal.tsx src/components/DueNotice.tsx src/App.tsx
git commit -m "feat(liabilities): 還款紀錄、待繳提示與負債分頁"
```

---

## Task 9: 總覽淨資產卡

**Files:**
- Modify: `src/components/SummaryCards.tsx`

**Interfaces:**
- Consumes: Task 6 的 `Totals.liabilities` / `Totals.netWorth`
- Produces: 無新介面

- [ ] **Step 1: 加卡片**

在 `SummaryCards` 的「總資產」卡之後插入：

```tsx
{/* 負債為 0 時整張卡不顯示 —— 沒有負債的人不需要看到一行 0 */}
{t.liabilities > 0 && (
  <div className="card">
    <div className="k">淨資產</div>
    <div className="v">{money(t.netWorth)}</div>
    <div className="s">總資產 {money(t.total)} ／ 負債 {money(t.liabilities)}</div>
  </div>
)}
```

不套 `trendClass` —— 淨資產不是損益，沒有漲跌語意。

- [ ] **Step 2: typecheck**

```
npm run typecheck
```

Expected: PASS

- [ ] **Step 3: 目視確認**

`npm run app`，在負債分頁建一筆負債，切回總覽確認淨資產卡出現且數字 = 總資產 − 負債；刪掉負債後卡片消失。

- [ ] **Step 4: Commit**

```bash
git add src/components/SummaryCards.tsx
git commit -m "feat(liabilities): 總覽淨資產卡"
```

---

## Task 10: 雲端資料表與容器邊界

**Files:**
- Modify: `cloud/app/models.py`, `cloud/Dockerfile`, `cloud/test_snapshot.py`

**Interfaces:**
- Consumes: Task 1 的 `liability_logic`
- Produces: `Liability` / `Repayment` two ORM models（`db.create_all()` 會自動建，**不需要 ALTER**）

> 邊界（Dockerfile COPY 與 import 白名單）跟 model 一起做，不要留到最後 —— 漏了會在部署那一刻才炸。

- [ ] **Step 1: 更新白名單測試（會先失敗）**

`cloud/test_snapshot.py`：`ALLOWED` 集合加 `"liability_logic"`；逐檔檢查的迴圈 `for name in ("fees", "brokers", "trade_logic", "fx_logic"):` 改成 `for name in ("fees", "brokers", "trade_logic", "fx_logic", "liability_logic"):`；檔頭那段說明容器內容的註解一併補上 `liability_logic`。

- [ ] **Step 2: 跑測試確認失敗**

```
cd cloud && .venv/Scripts/python -m unittest test_snapshot -v
```

Expected: FAIL — 迴圈找不到 `liability_logic` 之外，或（若 `sys.path` 找得到）通過但 Dockerfile 尚未 COPY

- [ ] **Step 3: 加 models 與 COPY**

`cloud/app/models.py` 末端追加：

```python
class Liability(Base):
    """一筆負債（貸款或信用卡）。對齊本機 `portfolio.json` 的 `liabilities` 一列。

    **不進 `portfolio.compute()` 的 `total`** —— 總資產仍是股票 + 現金，
    負債另算 `totals.liabilities` 與 `totals.netWorth`。

    `rate` / `monthly_payment` 只顯示，不參與任何自動計算。
    `cash_id` 是預設扣款帳戶，幣別必須與本列相同（`liability_logic.check_cash_link`）；
    只是記錄指向，**不是 FK** —— 現金帳戶刪掉時這列還要在。
    """

    __tablename__ = "liability"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(sa.Text, nullable=False, default="loan")
    institution: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    balance: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    rate: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    monthly_payment: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    # 1–31；0 = 不追蹤到期
    due_day: Mapped[int] = mapped_column(sa.Integer, nullable=False, default=0)
    cash_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")


class Repayment(Base):
    """一筆還款。對齊本機 `repayments.jsonl` 一列。

    `liability_id` / `cash_id` 只是記錄當下的指向，**不是 FK**；
    `liability_name` / `cash_institution` 是當下的名稱快照，負債或帳戶刪掉之後
    這筆紀錄仍然讀得懂。

    `principal = amount - interest`，只有 principal 減負債餘額；利息是純支出。
    """

    __tablename__ = "repayment"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    # 由客戶端／本機傳入，雲端不用 date.today() 猜（容器是 UTC）
    date: Mapped[date] = mapped_column(sa.Date, nullable=False)
    liability_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    liability_name: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    cash_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    cash_institution: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    interest: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    principal: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (sa.Index("ix_repayment_user_date", "user_id", "date"),)
```

`cloud/Dockerfile` 第 55 行末尾加 `backend/liability_logic.py`（在 `backend/fx_logic.py` 之後、`/srv/shared/` 之前），並更新它上方那段「**只有這幾個檔案**」的註解數量。

- [ ] **Step 4: 跑測試確認通過**

```
cd cloud && .venv/Scripts/python -m unittest test_snapshot test_auth test_agent_auth test_import test_trades test_writes -v
```

Expected: 全數 PASS

驗證 build context 沒被撐大：

```bash
docker build --no-cache --progress=plain -f <(printf 'FROM alpine:3\nCOPY . /ctx\nRUN du -sh /ctx') .
```

Expected: 約 1.0MB

- [ ] **Step 5: Commit**

```bash
git add cloud/app/models.py cloud/Dockerfile cloud/test_snapshot.py
git commit -m "feat(cloud): 負債與還款資料表、共用模組進容器"
```

---

## Task 11: `liability_store.py` 與雲端 snapshot

**Files:**
- Create: `cloud/app/liability_store.py`
- Modify: `cloud/app/snapshot.py`, `cloud/app/write_store.py`
- Test: `cloud/test_liabilities.py`

**Interfaces:**
- Consumes: Task 10 的 models、Task 1–2 的 `liability_logic`、既有 `version_lock` 與 `snapshot`
- Produces:
  - `liability_store.LiabilityError` / `LiabilityNotFound` / `VersionConflict` / `MissingVersion`（re-export）
  - `load(session, user_id, *, limit=0) -> dict`
  - `create_liability(session, user_id, body) -> dict`（回 snapshot）
  - `update_liability(session, user_id, liability_id, body) -> dict`
  - `delete_liability(session, user_id, liability_id, body) -> dict`
  - `preview(session, user_id, body) -> dict`
  - `record(session, user_id, body) -> dict`（回 snapshot + `repaymentResult`）
  - `update(session, user_id, repayment_id, body) -> dict`
  - `delete(session, user_id, repayment_id) -> dict`
  - `list_all_rows(session, user_id) -> list[dict]`
  - `write_store.sync_liabilities(session, user_id, liabilities: list) -> None`
  - `snapshot.load_data()` 多回 `liabilities`；`snapshot.build()` 的 `liabilities` 每筆掛 `due`

- [ ] **Step 1: 寫失敗測試**

建立 `cloud/test_liabilities.py`，照 `cloud/test_trades.py` 的骨架（`_testenv` 建 SQLite、建立使用者與 session cookie）。必要案例：

```python
def test_create_liability_bumps_version(self): ...
def test_create_liability_requires_version(self): ...        # 400
def test_create_liability_stale_version_conflicts(self): ... # 409
def test_liability_with_mismatched_cash_currency_rejected(self): ...  # 400
def test_record_repayment_moves_cash_and_balance(self): ...
def test_record_repayment_over_balance_rejected(self): ...   # 400
def test_update_repayment_reverses_then_applies(self): ...
def test_delete_repayment_restores_nothing(self): ...
def test_delete_liability_keeps_repayments(self): ...
def test_snapshot_exposes_net_worth_and_due(self): ...
def test_due_pending_when_due_day_passed(self): ...
```

`test_snapshot_exposes_net_worth_and_due` 要斷言 `GET /api/snapshot` 的 `totals.netWorth == totals.total - totals.liabilities`，且 `liabilities[0]["due"]["tracked"] is True`。

- [ ] **Step 2: 跑測試確認失敗**

```
cd cloud && .venv/Scripts/python -m unittest test_liabilities -v
```

Expected: FAIL — 端點 404 / 模組不存在

- [ ] **Step 3: 寫實作**

3a. `cloud/app/write_store.py` 追加（形狀照 `sync_cash`）：

```python
async def sync_liabilities(
    session: AsyncSession, user_id: int, liabilities: list[Any]
) -> None:
    """出現的 upsert，沒出現的刪掉。還款連動負債餘額時也會呼叫。"""
    existing_rows = (
        (await session.execute(select(Liability).where(Liability.user_id == user_id)))
        .scalars()
        .all()
    )
    existing = {l.id: l for l in existing_rows}
    seen: set[str] = set()

    for raw in liabilities:
        if not isinstance(raw, dict):
            continue
        lid = str(raw.get("id") or "").strip()
        if not lid:
            continue

        row = existing.get(lid)
        if row is None:
            row = Liability(id=lid, user_id=user_id)
            session.add(row)
            existing[lid] = row
        seen.add(lid)

        kind = str(raw.get("kind") or "loan").strip().lower()
        row.kind = kind if kind in ("card", "loan") else "loan"
        row.institution = str(raw.get("institution") or "")
        row.currency = str(raw.get("currency") or "TWD").upper()
        row.balance = float(raw.get("balance") or 0)
        row.rate = float(raw.get("rate") or 0)
        row.monthly_payment = float(raw.get("monthlyPayment") or 0)
        row.due_day = max(0, min(31, int(float(raw.get("dueDay") or 0))))
        row.cash_id = str(raw.get("cashId") or "")
        row.note = str(raw.get("note") or "")

    for lid, row in list(existing.items()):
        if lid not in seen:
            await session.delete(row)
            existing.pop(lid, None)
```

`write_store.py` 的 import 加 `Liability`。

3b. `cloud/app/snapshot.py` 的 `load_data()`：查 `Liability` 表，回傳 dict 加

```python
        "liabilities": [
            {
                "id": l.id,
                "kind": l.kind,
                "institution": l.institution,
                "currency": l.currency,
                "balance": _f(l.balance),
                "rate": _f(l.rate),
                "monthlyPayment": _f(l.monthly_payment),
                "dueDay": int(l.due_day or 0),
                "cashId": l.cash_id or "",
                "note": l.note,
            }
            for l in liabilities
        ],
```

`build()` 內，`result.update(env)` **之後**（envelope 不會覆蓋 `liabilities`，但擺後面才不會被將來新增的 key 蓋掉）插入：

```python
    # 待繳判定跟本機 _snapshot() 走同一支純函式，遠端與本機看到的結果一致
    from . import liability_store

    result["liabilities"] = liability_logic.attach_due(
        result.get("liabilities") or [],
        await liability_store.list_all_rows(session, user_id),
        (now or datetime.now(timezone.utc)).date(),
    )
```

檔頭加 `import liability_logic`。

> 日期用 `now` 的日期。容器是 UTC，台灣時間快 8 小時 —— 這裡只影響待繳提示早／晚幾小時出現，不寫入任何資料，所以可以接受；**不要**因此去改 `HistoryPoint.date` 那條「日期一律由本機決定」的規則。

3c. 建立 `cloud/app/liability_store.py`，形狀照 `cloud/app/fx_store.py`：`load` / `preview` / `record` / `update` / `delete` / `list_all_rows`，加上 `create_liability` / `update_liability` / `delete_liability`（後三者照 `write_store` 的 cash CRUD 形狀：`lock_portfolio` → 比對 version → 改 → `prow.version += 1` → commit → `snapshot.build()`）。

`record()` 的核心：

```python
async def record(session: AsyncSession, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    client_version = parse_version(body)
    prow = await lock_portfolio(session, user_id)
    current = int(prow.version)
    if client_version != current:
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")

    data = await snapshot_api.load_data(session, user_id)
    outcome = liability_logic.apply_to_data(data, body, new_id=_new_id)
    # 現金與負債在同一個 transaction 內改完
    await sync_cash(session, user_id, data.get("cash") or [])
    await sync_liabilities(session, user_id, data.get("liabilities") or [])
    await _insert(session, user_id, outcome["repayment"])
    prow.version = current + 1
    prow.updated_at = datetime.now(timezone.utc)
    await session.commit()
    result = await snapshot_api.build(session, user_id)
    result["repaymentResult"] = outcome
    return result
```

`create_liability` 要在寫入前呼叫 `liability_logic.check_cash_link(data, item)`，`item` 由 `portfolio.normalize_liability(body)` 產生。

- [ ] **Step 4: 跑測試確認通過**

```
cd cloud && .venv/Scripts/python -m unittest test_liabilities test_snapshot test_writes test_trades -v
```

Expected: 全數 PASS

- [ ] **Step 5: Commit**

```bash
git add cloud/app/liability_store.py cloud/app/snapshot.py cloud/app/write_store.py cloud/test_liabilities.py
git commit -m "feat(cloud): 負債與還款 store、snapshot 掛待繳"
```

---

## Task 12: 雲端端點

**Files:**
- Modify: `cloud/app/main.py`
- Test: `cloud/test_liabilities.py`（Task 11 已寫，此時應該全綠）

**Interfaces:**
- Consumes: Task 11 的 `liability_store`
- Produces: 與本機同形狀的 8 個端點

- [ ] **Step 1: 加端點**

`cloud/app/main.py` 的 fx 區塊之後插入 8 個端點，形狀照 fx 那一組：

- `GET /api/liabilities` — `Depends(auth.current_user)`
- `POST /api/repayments/preview` — `Depends(auth.current_user)`
- `POST|PUT|DELETE /api/liabilities[/{id}]` — `Depends(agent_auth.require_session_or_agent)`
- `POST|PUT|DELETE /api/repayments[/{id}]` — `Depends(agent_auth.require_session_or_agent)`

例外對應：`VersionConflict` → 409、`MissingVersion` → 400、`LiabilityNotFound` → 404、`LiabilityError` → 400。

- [ ] **Step 2: 跑測試**

```
cd cloud && .venv/Scripts/python -m unittest test_liabilities -v
```

Expected: 全數 PASS

- [ ] **Step 3: 全套雲端測試**

```
cd cloud && .venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes test_liabilities -v
```

Expected: 全數 PASS

- [ ] **Step 4: Commit**

```bash
git add cloud/app/main.py
git commit -m "feat(cloud): 負債與還款 API 端點"
```

---

## Task 13: Agent 拉取、proxy 與遷移

**Files:**
- Modify: `cloud/app/agent_store.py`, `backend/cloud_agent.py`, `backend/tools/cloud_migrate.py`
- Test: `backend/test_cloud_agent.py`, `backend/test_cloud_proxy.py`

**Interfaces:**
- Consumes: Task 11–12
- Produces:
  - `export_all()` / `export_portfolio_pull()` 多 `liabilities`（在 `portfolio` 內）與 `repayments`
  - `cloud_agent._apply_remote_portfolio()` 把 `liabilities` 寫回 `portfolio.json`、`repayments` 寫回 JSONL

> **這是整個計畫最容易漏、後果最嚴重的一步。** `_apply_remote_portfolio()` 目前用
> `stocks` / `cash` / `targets` **重建整份** `portfolio.json`。不把 `liabilities`
> 加進去的話，每次雲端拉取都會把負債清光，而且本機測試不會告訴你。

- [ ] **Step 1: 寫失敗測試**

`backend/test_cloud_agent.py` 追加：

```python
def test_apply_remote_portfolio_keeps_liabilities(self):
    body = {
        "portfolio": {
            "stocks": [],
            "cash": [{"id": "c1", "institution": "台銀", "currency": "TWD", "amount": 1000}],
            "liabilities": [
                {
                    "id": "lia-1",
                    "kind": "card",
                    "institution": "卡",
                    "currency": "TWD",
                    "balance": 500,
                    "rate": 0,
                    "monthlyPayment": 0,
                    "dueDay": 15,
                    "cashId": "c1",
                    "note": "",
                }
            ],
            "targets": {"stock": 70, "cash": 30},
        },
        "version": 7,
        "trades": [],
        "fxTransfers": [],
        "repayments": [{"id": "rep-1", "date": "2026-08-15", "liabilityId": "lia-1"}],
    }
    AGENT._apply_remote_portfolio(body)
    data = portfolio.load()
    self.assertEqual(len(data["liabilities"]), 1)
    self.assertEqual(data["liabilities"][0]["balance"], 500)
    self.assertEqual(len(liabilities.rows()), 1)

def test_apply_remote_portfolio_without_liabilities_key(self):
    body = {
        "portfolio": {"stocks": [], "cash": [], "targets": {}},
        "version": 1,
        "trades": [],
        "fxTransfers": [],
    }
    AGENT._apply_remote_portfolio(body)
    self.assertEqual(portfolio.load()["liabilities"], [])
```

（`AGENT` / 匯入方式照該檔既有測試的寫法。）

- [ ] **Step 2: 跑測試確認失敗**

```
cd backend && python -m unittest test_cloud_agent -v
```

Expected: FAIL — `KeyError: 'liabilities'` 或長度 0

- [ ] **Step 3: 寫實作**

3a. `cloud/app/agent_store.py` 的 `export_all()`：查 `Liability` 表、呼叫 `liability_store.load()`，回傳 dict 加 `"liabilities": [...]`（camelCase）與 `"repayments": repay_payload["repayments"]`。

`export_portfolio_pull()` 改成：

```python
    return {
        "portfolio": {
            "stocks": raw["stocks"],
            "cash": raw["cash"],
            "liabilities": raw.get("liabilities") or [],
            "targets": raw["targets"],
        },
        "version": raw["version"],
        "trades": raw["trades"],
        "fxTransfers": raw.get("fxTransfers") or [],
        "repayments": raw.get("repayments") or [],
    }
```

3b. `backend/cloud_agent.py` 的 `_apply_remote_portfolio()`：import 區加 `import liabilities`；`data` 建構加一行

```python
            "liabilities": pf.get("liabilities") if isinstance(pf.get("liabilities"), list) else [],
```

在 `fx_transfers.replace_all(fx_rows)` 之後追加：

```python
        repay_rows = body.get("repayments")
        if repay_rows is None:
            repay_rows = []
        if not isinstance(repay_rows, list):
            raise RuntimeError("雲端 portfolio 的 repayments 必須是陣列")
        liabilities.replace_all(repay_rows)
```

3c. `backend/tools/cloud_migrate.py`：`--push` 的 payload 加 `liabilities` 與 `repayments`；`--check` 的比對加負債筆數與餘額總和。`--prune` **不動還款**（與 trades 一致），但**要 prune 負債**（負債等同持倉，與 cash 同一類）。

3d. `cloud/app/agent_store.py` 的 import 端點（`_write_trades` 所在的整份 import 流程）加 `liabilities` / `repayments` 的處理：負債走 `write_store.sync_liabilities`，還款逐筆依 id upsert、**不 re-apply 負債餘額**（與 trades 相同的理由：本機列已經套用過了）。

- [ ] **Step 4: 跑測試確認通過**

```
cd backend && python -m unittest test_portfolio test_trades test_trade_logic test_cloud_agent test_cloud_proxy test_fx_transfers test_liability_logic test_liabilities -v
cd cloud && .venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes test_liabilities -v
```

Expected: 兩套全綠

- [ ] **Step 5: 端到端驗證**

把 `config.ini` 的 `[cloud] enabled` 設回 `true`，`npm run app`，在負債分頁新增一筆負債、記一筆還款，然後等 agent 拉取一輪，確認 `backend/data/portfolio.json` 的 `liabilities` **還在**且與畫面一致。

- [ ] **Step 6: Commit**

```bash
git add cloud/app/agent_store.py backend/cloud_agent.py backend/tools/cloud_migrate.py backend/test_cloud_agent.py backend/test_cloud_proxy.py
git commit -m "feat(cloud): agent 拉取負債與還款、遷移一併帶上"
```

---

## Task 14: 文件

**Files:**
- Modify: `CLAUDE.md`, `README.md`, `docs/superpowers/specs/2026-08-04-liabilities-design.md`

- [ ] **Step 1: 更新 `CLAUDE.md`**

- 「這是什麼」段：本機 JSON 清單加 `repayments.jsonl`。
- 共用檔案那段：`portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py` / `fx_logic.py` 後面加 `liability_logic.py`，數量從「這幾個」改成正確描述。
- 新增一節「負債與還款（`liabilities.py` / `liability_logic.py`）」，寫四條不變條件、待繳為什麼不自動扣、`portfolio.py` 不 import `liability_logic` 的理由。
- 「常用指令」的兩行測試指令加上新測試模組。
- 資料模型節加 `Liability` / `Repayment`。
- `compute()` 欄位表加 `liabilities` / `netWorth`。

- [ ] **Step 2: 更新 `README.md`**

使用說明加「負債」分頁：怎麼新增貸款／信用卡、待繳提示怎麼運作（**不會自動扣款**）、刪除紀錄不還原。

- [ ] **Step 3: 更新 spec 狀態**

`docs/superpowers/specs/2026-08-04-liabilities-design.md` 檔頭的「狀態」改成 `**實作完成**`（雲端仍待部署驗證的話寫清楚）。

- [ ] **Step 4: 最終驗證**

```
cd backend && python -m unittest test_portfolio test_trades test_trade_logic test_cloud_agent test_cloud_proxy test_fx_transfers test_liability_logic test_liabilities -v
cd cloud && .venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes test_liabilities -v
npm run typecheck
git diff --cached -- . | grep -iE "password|api_key|[A-Z][0-9]{9}" || echo "無機密"
```

Expected: 兩套測試全綠、typecheck 通過、機密掃描無命中

- [ ] **Step 5: Commit**

```bash
git add CLAUDE.md README.md docs/superpowers/specs/2026-08-04-liabilities-design.md
git commit -m "docs: 負債與還款紀錄的開發參考與使用說明"
```

---

## Self-Review 紀錄

- **Spec coverage：** 目標 1（負債餘額＋淨資產）→ Task 3、9；目標 2（還款扣現金減負債）→ Task 1、4、5；目標 3（指定扣款帳戶＋待繳）→ Task 2、8；目標 4（雲端一致、遠端可編）→ Task 10–13。非目標（走勢圖、自動扣款、刷卡逐筆、攤還試算、隱含換匯）在計畫裡都沒有對應 task，正確。
- **四條不變條件：** 1 → Task 1 Step 1 的 `TestParse` / `TestApply`；2 → Task 4 `test_record_rejects_over_balance` 與 Task 11 的同 transaction；3 → Task 4 `test_delete_removes_row_but_restores_nothing`、Task 8 的確認框文案；4 → Task 1 `TestCheckCashLink`、Task 5 `_check_cash_link`、Task 7 幣別改變清空 `cashId`。
- **型別一致性：** `due_status` 的輸出 key（`tracked` / `dueDate` / `paid` / `pending` / `suggested` / `overduePeriods` / `lastRepaidDate`）在 Task 2、6（`DueStatus`）、8（`DueNotice`）三處一致。`repaymentResult` 在 Task 5、6、11 一致。`liabilities.rows()` 在 Task 4 定義、Task 5 使用。`sync_liabilities` 在 Task 11 定義並於同 task 使用。
- **已知取捨：** 雲端待繳用 UTC 日期算，與本機的台灣日期可能差幾小時。因為它不寫入任何資料、只影響提示出現時機，接受；已在 Task 11 Step 3b 寫明，並明確不去動 `HistoryPoint.date` 的既有規則。
