"""雲端 SoT 樂觀鎖版本與寫入 proxy 實作。

從 `runtime.py` 拆出，讓執行期模組專注在設定、券商／銀行連線與 snapshot 組裝。
所有函式皆透過傳入的 `rt`（即 `runtime` 模組）存取動態屬性（`CFG`、`AGENT`、`HUB`、
`META_PATH` 與彼此的進入點），確保 `reload_config()` 重綁設定與單元測試的
`patch.object(runtime, ...)` 維持完全相容。
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from fastapi import HTTPException

import brokers
import global_quotes
import portfolio
import tw_closes


class CloudEndpointMissing(HTTPException):
    """雲端回 405：多半是還沒部署新端點。

    仍是一般的 502 HTTPException（既有端點行為不變）；子類別只是讓個別路由能
    **精準地**接住這一種情況改走本機（例如 `PUT /api/profile`），不必去比對 detail 字串。
    """


# --------------------------------------------------------------------------
# 雲端樂觀鎖 version
# --------------------------------------------------------------------------


def cloud_meta_version(rt: Any) -> int | None:
    """讀 agent pull 寫下的 data/cloud_meta.json；沒有就 None。"""
    try:
        if not rt.META_PATH.exists():
            return None
        meta = json.loads(rt.META_PATH.read_text(encoding="utf-8"))
        if not isinstance(meta, dict) or meta.get("version") is None:
            return None
        return int(meta["version"])
    except (OSError, TypeError, ValueError, json.JSONDecodeError):
        return None


def write_cloud_meta_version(rt: Any, version: int) -> None:
    portfolio.private_write(
        rt.META_PATH,
        json.dumps({"version": int(version)}, ensure_ascii=False, indent=2),
    )


def cloud_write_version(rt: Any) -> int:
    """樂觀鎖要用的 version：優先 cloud_meta，其次 portfolio.json。"""
    ver = rt.cloud_meta_version()
    if ver is not None:
        return ver
    try:
        return int(portfolio.load().get("version") or 1)
    except (TypeError, ValueError):
        return 1


def resolve_write_version(rt: Any, body: dict[str, Any] | None = None) -> int:
    """樂觀鎖 version：優先 request body（UI 的 snap.version），缺了才用本機 meta。

    一律覆寫成 `cloud_write_version()` 會丟掉客戶端看過的 version，在 agent pull
    落後時可能 silent-clobber 遠端已改過的資料（雲端 409 也擋不住）。
    """
    if isinstance(body, dict) and body.get("version") is not None:
        try:
            return int(body["version"])
        except (TypeError, ValueError):
            pass
    return rt.cloud_write_version()


# --------------------------------------------------------------------------
# 雲端寫入與本機快取對齊
# --------------------------------------------------------------------------


def cloud_write(rt: Any, path: str, method: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    """把本機寫入轉送到雲端（Bearer agent token）。

    409 / 4xx 轉成 HTTPException，detail 盡量保留雲端的中文訊息。
    """
    import requests

    if not rt.CFG.cloud_ready:
        raise RuntimeError("雲端未就緒")

    try:
        rt.AGENT._check_base_url(rt.CFG.cloud_base_url)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    url = rt.CFG.cloud_base_url + path
    headers = {"Authorization": f"Bearer {rt.CFG.cloud_agent_token}"}
    method_u = method.upper()
    try:
        if method_u == "GET":
            res = requests.get(url, headers=headers, timeout=20, allow_redirects=False)
        elif method_u == "DELETE":
            res = requests.delete(
                url, headers=headers, json=body if body is not None else {}, timeout=20, allow_redirects=False
            )
        elif method_u == "PUT":
            res = requests.put(
                url, headers=headers, json=body if body is not None else {}, timeout=20, allow_redirects=False
            )
        else:
            res = requests.post(
                url, headers=headers, json=body if body is not None else {}, timeout=20, allow_redirects=False
            )
    except requests.RequestException as exc:
        from cloud_agent import describe_cloud_error

        raise HTTPException(status_code=502, detail=describe_cloud_error(exc, retrying=False)) from exc

    detail = ""
    invalid_json = False
    try:
        payload = res.json() if res.content else None
    except Exception:
        payload = None
        invalid_json = True
        detail = (res.text or "")[:200]

    if isinstance(payload, dict):
        raw = payload.get("detail")
        if isinstance(raw, str):
            detail = raw
        elif raw is not None:
            detail = str(raw)

    if res.status_code == 409:
        raise HTTPException(
            status_code=409,
            detail=detail or "資料已被另一台裝置更新，請重新整理",
        )
    if res.status_code == 404:
        raise HTTPException(status_code=404, detail=detail or "找不到資源")
    if res.status_code == 400:
        raise HTTPException(status_code=400, detail=detail or "請求無效")
    if res.status_code == 401:
        raise HTTPException(
            status_code=502,
            detail=detail or "雲端拒絕了 agent token，請確認 config.ini",
        )
    # 405：多半是雲端還沒部署新端點（舊映像的 StaticFiles 對 POST 回 Method Not Allowed）
    if res.status_code == 405:
        raise CloudEndpointMissing(
            status_code=502,
            detail=(
                f"雲端尚不支援 {method_u} {path}。"
                "請把雲端服務更新到最新版（備份後在服務主機執行 python3 scripts/selfhost.py up），"
                "或暫時把 config.ini 的 [cloud] enabled 設成 false 用本機記帳。"
            ),
        )
    if not res.ok:
        raise HTTPException(
            status_code=502,
            detail=detail or f"雲端回 {res.status_code}",
        )
    if invalid_json:
        raise HTTPException(
            status_code=502,
            detail="雲端回應不是合法 JSON（可能被反向代理轉向登入頁或錯誤頁）",
        )

    if not isinstance(payload, dict):
        return {}
    return payload


def apply_cache_from_cloud_snapshot(rt: Any, cloud_response: dict[str, Any]) -> None:
    """從雲端寫入回傳的 snapshot 抽出 holdings + version，寫入本機快取。

    與 agent pull 一樣：portfolio.json 與 cloud_meta 的 version **一起**更新，
    不允許只推進 version 而持股仍是舊的。
    """
    try:
        version = int(cloud_response["version"])
    except (KeyError, TypeError, ValueError) as exc:
        raise RuntimeError("雲端回應缺少合法 version") from exc

    if not isinstance(cloud_response.get("stocks"), list):
        raise RuntimeError("雲端回應缺少 stocks，無法對齊本機快取")

    stocks: list[dict[str, Any]] = []
    for raw in cloud_response.get("stocks") or []:
        if not isinstance(raw, dict) or not raw.get("symbol"):
            continue
        lots: list[dict[str, Any]] = []
        for lot in raw.get("lots") or []:
            if not isinstance(lot, dict):
                continue
            shares = float(lot.get("shares") or 0)
            if shares <= 0:
                continue
            lots.append(
                {
                    "id": str(lot.get("id") or portfolio.new_id("lot")),
                    "shares": shares,
                    "cost": float(lot.get("cost") or 0),
                    "broker": brokers.normalize(lot.get("broker")),
                    "note": str(lot.get("note") or ""),
                    "dca": bool(lot.get("dca")),
                }
            )
        stocks.append(
            {
                "id": str(raw.get("id") or portfolio.new_id("stk")),
                "symbol": str(raw.get("symbol") or "").strip(),
                "name": str(raw.get("name") or "").strip(),
                "market": str(raw.get("market") or "TSE").strip().upper(),
                "dividends": float(raw.get("dividends") or 0),
                "lots": lots,
            }
        )

    prev = portfolio.load()

    cash: list[dict[str, Any]] = []
    if isinstance(cloud_response.get("cash"), list):
        for raw in cloud_response["cash"]:
            if not isinstance(raw, dict):
                continue
            cash.append(
                {
                    "id": str(raw.get("id") or portfolio.new_id("cash")),
                    "institution": str(raw.get("institution") or "").strip(),
                    "currency": str(raw.get("currency") or "TWD").strip().upper(),
                    "amount": float(raw.get("amount") or 0),
                    "note": str(raw.get("note") or ""),
                }
            )
    else:
        cash = list(prev.get("cash") or [])

    # 負債：舊版 fallback 若漏掉這段，會把本機 liabilities 整個清掉
    # merge 必須在 normalize 前 —— 見 portfolio.merge_liability_acks 註解
    if isinstance(cloud_response.get("liabilities"), list):
        merged = portfolio.merge_liability_acks(
            [raw for raw in cloud_response["liabilities"] if isinstance(raw, dict)],
            prev.get("liabilities") or [],
        )
        lia_rows = [portfolio.normalize_liability(raw) for raw in merged]
    else:
        lia_rows = list(prev.get("liabilities") or [])

    targets = prev.get("targets") or {"stock": 0, "cash": 0}
    reb = cloud_response.get("rebalance")
    if isinstance(reb, dict) and isinstance(reb.get("targets"), dict):
        targets = portfolio.normalize_targets(reb["targets"])

    with rt.AGENT._pull_lock:
        portfolio.save(
            {
                "version": version,
                "stocks": stocks,
                "cash": cash,
                "liabilities": lia_rows,
                "targets": targets,
            }
        )
        rt.write_cloud_meta_version(version)
        rt.AGENT._pull_seq += 1


def refresh_cache_after_cloud_write(rt: Any, cloud_response: dict[str, Any] | None = None) -> None:
    """寫入成功後把本機 JSON 快取對齊雲端 SoT。

    優先 pull；失敗時若 response 帶完整 snapshot 就從中套用 holdings+version。
    **禁止**只更新 version 而留下舊持股。
    """
    try:
        rt.AGENT.pull_now()
        return
    except Exception as exc:  # noqa: BLE001
        print(f"[mywallet] 寫入後 pull 快取失敗：{exc}")

    if cloud_response and isinstance(cloud_response.get("stocks"), list):
        try:
            rt.apply_cache_from_cloud_snapshot(cloud_response)
            return
        except Exception as exc:  # noqa: BLE001
            print(f"[mywallet] 從雲端回應套用快取失敗：{exc}")
            raise HTTPException(
                status_code=502,
                detail="雲端寫入成功但無法更新本機快取，請稍後重新整理",
            ) from exc

    # 沒有 holdings 形狀（例如 DELETE trade 只回 ok）— 不單獨 bump version
    raise HTTPException(
        status_code=502,
        detail="雲端寫入成功但無法更新本機快取，請稍後重新整理",
    )


def snapshot_after_cloud(rt: Any, cloud_response: dict[str, Any] | None = None) -> dict[str, Any]:
    rt.refresh_cache_after_cloud_write(cloud_response)
    return rt.snapshot()


# --------------------------------------------------------------------------
# 雲端 proxy 的三種形狀
# --------------------------------------------------------------------------


def proxy_write(
    rt: Any,
    path: str,
    method: str,
    body: dict[str, Any] | None = None,
    *,
    version_only: bool = False,
    clear_quotes: bool = False,
    result_key: str = "",
) -> dict[str, Any] | None:
    """會改持倉／餘額的寫入。**未啟用雲端時回 `None`，呼叫端接著走本機路徑。**"""
    if not rt.CFG.cloud_ready:
        return None

    version = rt.resolve_write_version(body)
    payload = {"version": version} if version_only else {**(body or {}), "version": version}

    cloud_res = rt.cloud_write(path, method, payload)
    carried = cloud_res.get(result_key) if result_key else None

    if clear_quotes:
        rt.HUB.clear_cache()
        global_quotes.clear_cache()
        tw_closes.clear_cache()

    snap = rt.snapshot_after_cloud(cloud_res)
    if result_key and carried is not None:
        snap[result_key] = carried
    return snap


def proxy_ledger_delete(
    rt: Any,
    path: str,
    row_id: str,
    local_delete: Callable[[], Any],
) -> dict[str, Any] | None:
    """刪流水帳一列（交易／股息／換匯／還款）。未啟用雲端時回 `None`。

    **不 bump version、不改持倉**，所以拉不到快取時可以安全降級成「只刪本機
    那一列」—— 持倉與 version 都沒動過，下一次 pull 自然會對齊。
    """
    if not rt.CFG.cloud_ready:
        return None

    cloud_res = rt.cloud_write(path, "DELETE", None)
    try:
        rt.AGENT.pull_now()
    except Exception as exc:  # noqa: BLE001
        print(f"[mywallet] 刪除後 pull 失敗：{exc}")
        try:
            local_delete()
        except Exception:  # noqa: BLE001 — 本機本來就可能已經沒有這一列
            pass
    return cloud_res if cloud_res else {"ok": True, "removed": row_id}


def proxy_ledger_write(
    rt: Any,
    path: str,
    method: str,
    body: dict[str, Any],
    local_apply: Callable[[dict[str, Any]], Any],
) -> dict[str, Any] | None:
    """只改流水列、不改 portfolio 的雲端寫入。未啟用雲端時回 `None`。

    與 `proxy_write` 不同：不加 version、不重算 snapshot。雲端成功後優先 pull
    全部快取；pull 失敗時用回應中的列更新本機，讓目前這次操作仍可立即看見。
    """
    if not rt.CFG.cloud_ready:
        return None

    cloud_res = rt.cloud_write(path, method, body or {})
    try:
        rt.AGENT.pull_now()
    except Exception as exc:  # noqa: BLE001
        print(f"[mywallet] 流水帳寫入後 pull 失敗：{exc}")
        try:
            local_apply(cloud_res)
        except Exception as cache_exc:  # noqa: BLE001
            print(f"[mywallet] 流水帳本機快取更新失敗：{cache_exc}")
    return cloud_res
