"""永豐已成交回報的唯讀流水帳；不調整持股或現金。"""

from __future__ import annotations

import hashlib
import json
import math
import threading
from collections.abc import Mapping
from datetime import datetime, timedelta, timezone
from typing import Any

import portfolio

DATA_PATH = portfolio.resolve_data_dir() / "broker_deals.jsonl"
_lock = threading.RLock()
_TAIPEI = timezone(timedelta(hours=8))


class BrokerDealError(ValueError):
    pass


def _text(value: Any) -> str:
    return str(getattr(value, "value", value) or "").split(".")[-1].strip()


def _timestamp(value: Any) -> datetime:
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, (int, float)):
        try:
            dt = datetime.fromtimestamp(value, tz=_TAIPEI)
        except (ValueError, OverflowError, OSError) as exc:
            raise BrokerDealError("永豐成交回報缺少有效成交時間") from exc
    else:
        try:
            dt = datetime.fromisoformat(str(value).strip())
        except ValueError as exc:
            raise BrokerDealError("永豐成交回報缺少有效的成交時間") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_TAIPEI)
    return dt.astimezone(_TAIPEI)


_DEAL_FIELDS = (
    "broker_id", "account_id", "ordno", "seqno", "exchange_seq", "event_id",
    "code", "action", "order_lot", "quantity", "price", "ts",
)


def _invalid_deal_event(event: Any) -> BrokerDealError:
    # 只顯示 Python 型別，不把可能含帳號的 SDK 原始回報放進 API 錯誤。
    return BrokerDealError(f"永豐股票成交回報格式不正確（資料型別：{type(event).__name__}）")


def _deal_fields(event: Any) -> Mapping[str, Any]:
    """接受 SDK 的字典、映射及模型回報；只擷取成交所需欄位。"""
    if isinstance(event, str):
        try:
            event = json.loads(event)
        except json.JSONDecodeError as exc:
            raise _invalid_deal_event(event) from exc
    if isinstance(event, Mapping):
        return event
    for method_name in ("model_dump", "dict"):
        method = getattr(event, method_name, None)
        if callable(method):
            try:
                fields = method()
            except Exception as exc:
                raise _invalid_deal_event(event) from exc
            if isinstance(fields, Mapping):
                return fields
    getter = getattr(event, "get", None)
    if callable(getter):
        try:
            return {key: getter(key) for key in _DEAL_FIELDS}
        except Exception as exc:
            raise _invalid_deal_event(event) from exc
    if all(hasattr(event, key) for key in ("code", "action", "order_lot", "quantity", "price", "ts")):
        return {key: getattr(event, key, None) for key in _DEAL_FIELDS}
    raise _invalid_deal_event(event)


def parse_records(records: list[Any]) -> list[dict[str, Any]]:
    """只收股票成交，不把委託或期權當台股交易；不保存帳號與原始回報。"""
    out: dict[str, dict[str, Any]] = {}
    for item in records:
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            raise BrokerDealError("永豐委託成交回報格式不正確")
        state, event = item
        if _text(state) not in ("StockDeal", "SDEAL"):
            continue
        event = _deal_fields(event)
        symbol = str(event.get("code") or "").strip()
        side = {"Buy": "buy", "Sell": "sell"}.get(_text(event.get("action")))
        lot = _text(event.get("order_lot"))
        try:
            quantity = float(event.get("quantity"))
            price = float(event.get("price"))
        except (TypeError, ValueError) as exc:
            raise BrokerDealError("永豐成交回報的股數或價格不正確") from exc
        if not symbol or not side or lot not in ("Common", "Odd", "IntradayOdd", "Fixing"):
            raise BrokerDealError("永豐成交回報缺少代號、買賣別或交易單位")
        if not math.isfinite(quantity) or not math.isfinite(price) or quantity <= 0 or price <= 0:
            raise BrokerDealError("永豐成交回報的股數或價格不正確")
        shares = quantity * (1000 if lot in ("Common", "Fixing") else 1)
        if not shares.is_integer():
            raise BrokerDealError("永豐成交回報的股數不是整數")
        dt = _timestamp(event.get("ts"))
        # 歷史回報的 event_id 可能為空；成交欄位形成可重跑的固定 ID。
        identity = [
            str(event.get(key) or "")
            for key in ("broker_id", "account_id", "ordno", "seqno", "exchange_seq", "event_id")
        ] + [symbol, side, lot, dt.isoformat(), str(int(shares)), str(price)]
        digest = hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()[:32]
        row = {
            "id": f"sinopac-{digest}",
            "broker": "sinopac",
            "date": dt.date().isoformat(),
            "ts": int(dt.timestamp()),
            "side": side,
            "symbol": symbol,
            "shares": int(shares),
            "price": price,
            "orderLot": lot,
        }
        out[row["id"]] = row
    return sorted(out.values(), key=lambda row: (row["ts"], row["id"]), reverse=True)


def _read() -> list[dict[str, Any]]:
    if not DATA_PATH.exists():
        return []
    rows = []
    with DATA_PATH.open("r", encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                raise BrokerDealError("已保存的永豐成交紀錄損壞，請先檢查資料檔") from exc
            if not isinstance(row, dict) or not row.get("id"):
                raise BrokerDealError("已保存的永豐成交紀錄格式不正確")
            rows.append(row)
    return rows


def replace_all(rows: list[dict[str, Any]]) -> None:
    """雲端 SoT 拉取快取；只接受已整理的列。"""
    if not isinstance(rows, list) or any(not isinstance(row, dict) or not row.get("id") for row in rows):
        raise BrokerDealError("brokerDeals 必須是有效陣列")
    with _lock:
        if not rows and not DATA_PATH.exists():
            return
        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = DATA_PATH.with_suffix(".jsonl.tmp")
        with tmp.open("w", encoding="utf-8") as fh:
            for row in rows:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
        tmp.replace(DATA_PATH)


def merge(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """重複查當日成交時冪等；不覆寫既有其他日期。"""
    with _lock:
        existing = {row["id"]: row for row in _read()}
        added = sum(row["id"] not in existing for row in rows)
        existing.update({row["id"]: row for row in rows})
        combined = sorted(existing.values(), key=lambda row: (row["ts"], row["id"]), reverse=True)
        replace_all(combined)
    return {"added": added, "deals": combined}


def load() -> dict[str, Any]:
    with _lock:
        rows = _read()
    return {"deals": sorted(rows, key=lambda row: (row["ts"], row["id"]), reverse=True)}
