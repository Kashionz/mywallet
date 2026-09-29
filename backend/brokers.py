"""券商代號處理。

持股可能分散在多家券商，其中只有部分提供 API。每一筆 lot 都可以標上券商，
同步時只會替換「該券商」的批次，其他券商（含手動維護的）完全不動。

broker 是自由欄位，不限於有 API 的券商 —— 國泰、元大這類沒有 API 的
一樣可以標記，只是永遠靠手動維護。
"""

from __future__ import annotations

from typing import Any

# 有 API 可自動同步庫存的券商（僅永豐）
# 元大 API 已移除；富邦只做行情備援，帳務不再同步
# yuanta / cathay / kgi 等仍可當 lot.broker 手動標記
API_PROVIDERS = ("sinopac",)

# 能提供行情的券商。**不是** API_PROVIDERS 的子集：
# 富邦在 QUOTE 但不在 API —— 不要「順手」改回子集關係。
QUOTE_PROVIDERS = ("fubon", "sinopac")

# 常見寫法都收斂到同一個代號，避免「永豐」和「永豐金」被當成兩家
ALIASES: dict[str, str] = {
    "fubon": "fubon",
    "富邦": "fubon",
    "富邦證券": "fubon",
    "富邦證": "fubon",
    "sinopac": "sinopac",
    "永豐": "sinopac",
    "永豐金": "sinopac",
    "永豐證券": "sinopac",
    "永豐金證券": "sinopac",
    "cathay": "cathay",
    "國泰": "cathay",
    "國泰證券": "cathay",
    "國泰綜合證券": "cathay",
    "yuanta": "yuanta",
    "元大": "yuanta",
    "元大證券": "yuanta",
    "kgi": "kgi",
    "凱基": "kgi",
    "凱基證券": "kgi",
    "binance": "binance",
    "幣安": "binance",
}

LABELS: dict[str, str] = {
    "fubon": "富邦",
    "sinopac": "永豐",
    "cathay": "國泰",
    "yuanta": "元大",
    "kgi": "凱基",
    "binance": "幣安",
}

# 前端下拉建議用；使用者仍可自行輸入其他名稱
SUGGESTIONS = ("sinopac", "yuanta", "cathay", "fubon", "kgi", "binance")


def normalize(value: Any) -> str:
    """把使用者輸入或 API 回傳的券商名稱收斂成代號。無法辨識時原樣保留。"""
    if not value:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    return ALIASES.get(text, ALIASES.get(text.lower(), text))


def label(code: str) -> str:
    """給介面顯示用的名稱。未標記回「未指定」。"""
    if not code:
        return "未指定"
    return LABELS.get(code, code)


def has_api(code: str) -> bool:
    """能否走台股券商庫存同步；幣安現貨走獨立流程。"""
    return code in API_PROVIDERS


def has_quotes(code: str) -> bool:
    """能否提供行情報價。"""
    return code in QUOTE_PROVIDERS
