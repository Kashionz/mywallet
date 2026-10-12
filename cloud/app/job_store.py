"""券商同步的指令佇列。

## 為什麼要有這個

券商憑證只在使用者那台電腦上，**雲端永遠不會有**（`requirements.txt` 裡不會
出現 `fubon_neo` / `shioaji` / `pythonnet`）。所以遠端瀏覽器不能直接連券商，
只能下指令：遠端建立 job → 本機 agent 輪詢領取 → 用本地憑證執行 → 把結果寫
回來。**佇列搬的是「意圖」，不是憑證。**

## 三條紅線

1. **只認白名單裡的 kind。** payload 也逐欄挑，不整包轉送 —— 這張表是唯一
   從外部流進本機券商程式碼的路徑，能少一個自由度就少一個。
2. **`removeSymbols` 不存在。** 移除是唯一會讓持倉變少的路徑（CLAUDE.md 規則
   3，009816 從 7000 股被改成 335 股那次），所以遠端連「表達這個意圖」的欄位
   都沒有。想刪就到那台電腦上刪。這不是驗證問題，是介面上根本沒開這個洞。
3. **雲端不解讀結果。** `result` 原樣存 JSONB，怎麼顯示是前端的事。雲端一旦
   開始解析券商回報的形狀，就等於在這裡養了半套券商邏輯。

## 三個一定會發生的失敗

| 狀況 | 處理 |
|---|---|
| agent 離線，指令一直沒人領 | `PENDING_TTL` 之後轉 `expired`。同步一小時前的請求沒有意義，而且會在使用者早就忘記的時候突然改動持倉 |
| agent 領了之後掛掉／斷線 | `RUNNING_TIMEOUT` 之後轉 `failed`。卡在 running 的 job 會擋住後面所有的 |
| 使用者連按好幾次 | `MAX_PENDING` 擋住堆積；`claim` 用條件式 UPDATE，同一筆不會被領兩次 |

清掃是**惰性**的（每次查詢／領取時順手做），因為這個服務沒有排程器。
單人自用的量級，這樣就夠了。
"""

from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select, update

# `/srv/shared/brokers.py`，與本機同一份 —— 「哪幾家有 API」只有一個定義，
# 不在雲端另抄一份清單（抄了就會有一天對不上）。
from brokers import API_PROVIDERS
from remote_sync_contract import EXTENDED_JOB_KINDS, JOB_KINDS, clean_payload

from .models import Job, MarketState

# 能下的指令。**新增 kind 前先想清楚它會讓本機做什麼** —— 這是外部唯一能
# 觸發本機券商連線的入口。
KIND_SYNC_PLAN = "sync.plan"
KIND_SYNC_APPLY = "sync.apply"

STATUS_PENDING = "pending"
STATUS_RUNNING = "running"
STATUS_DONE = "done"
STATUS_FAILED = "failed"
STATUS_EXPIRED = "expired"

# 沒人領超過這麼久就作廢。agent 每 30 秒領一次，10 分鐘等於連掉 20 次 ——
# 那不是抖動，是那台電腦沒開機。
PENDING_TTL = timedelta(minutes=10)

# 領走之後超過這麼久沒回報就當失敗。券商查詢正常是幾秒，永豐最慢也在 15 秒
# 的節流內；3 分鐘代表 agent 掛了或行程被砍了。
RUNNING_TIMEOUT = timedelta(minutes=3)

# 同時最多幾筆待領。單人自用，超過就是使用者在連按。
MAX_PENDING = 5


class JobError(ValueError):
    """payload 有問題。呼叫端轉成 400，訊息直接給使用者看。"""


class JobNotFound(LookupError):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: datetime | None) -> datetime | None:
    """SQLite 讀回來是 naive，Postgres 是 aware。寫進去的一律 UTC。

    不補的話 `now - started` 會直接 TypeError —— 而且只在 SQLite 上綠。
    """
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def job_to_dict(row: Job) -> dict[str, Any]:
    created = _aware(row.created_at)
    started = _aware(row.started_at)
    finished = _aware(row.finished_at)
    return {
        "id": row.id,
        "kind": row.kind,
        "payload": row.payload or {},
        "status": row.status,
        "result": row.result,
        "error": row.error or "",
        "createdAt": created.isoformat() if created else None,
        "startedAt": started.isoformat() if started else None,
        "finishedAt": finished.isoformat() if finished else None,
    }


# ── payload 白名單 ───────────────────────────────────────────────────────


def _clean_provider(raw: Any) -> str:
    provider = str(raw or "").strip().lower()
    if provider not in API_PROVIDERS:
        raise JobError(f"沒有 API 的券商不能遠端同步：{raw or '（空白）'}")
    return provider


def _clean_payload(kind: str, raw: Any) -> dict[str, Any]:
    """逐欄挑出允許的參數。**不整包轉送。**"""
    payload = raw if isinstance(raw, dict) else {}

    if kind in EXTENDED_JOB_KINDS:
        try:
            return clean_payload(kind, raw)
        except ValueError as exc:
            raise JobError(str(exc)) from exc

    # 明確擋掉並說清楚，不要安靜地丟掉 —— 使用者以為勾了會刪，結果沒刪，
    # 那比直接拒絕更糟。
    if payload.get("removeSymbols"):
        raise JobError(
            "遠端不能移除持倉。移除是唯一會讓股數變少的路徑，只能在那台電腦上操作。"
        )

    if kind == KIND_SYNC_PLAN:
        # 純比對，不寫任何東西
        return {"provider": _clean_provider(payload.get("provider"))}

    if kind == KIND_SYNC_APPLY:
        symbols = payload.get("symbols")
        if not isinstance(symbols, list) or not symbols:
            raise JobError("沒有選擇要同步的項目")
        clean = [s.strip() for s in (str(x) for x in symbols) if s.strip()]
        if not clean:
            raise JobError("沒有選擇要同步的項目")
        if len(clean) > 200:
            raise JobError("一次最多同步 200 檔")
        return {
            "provider": _clean_provider(payload.get("provider")),
            "symbols": clean,
            "importDividends": bool(payload.get("importDividends")),
        }

    raise JobError(f"不認得的指令：{kind}")


# ── 清掃 ─────────────────────────────────────────────────────────────────


async def sweep(session, user_id: int) -> None:
    """把過期與逾時的 job 收掉。**惰性執行**，不 commit（由呼叫端收尾）。

    這裡不用 `ON CONFLICT` 也不用 raw SQL 的理由跟 agent_store 一樣：
    方言中立的寫法才會在 SQLite 的測試與 Postgres 的正式環境走同一條路。
    """
    now = _now()

    await session.execute(
        update(Job)
        .where(
            Job.user_id == user_id,
            Job.status == STATUS_PENDING,
            Job.created_at < now - PENDING_TTL,
        )
        .values(
            status=STATUS_EXPIRED,
            finished_at=now,
            error=(
                f"等了 {int(PENDING_TTL.total_seconds() // 60)} 分鐘還是沒有本機來領，"
                "已作廢。請確認那台電腦有開機且後端在跑。"
            ),
        )
    )
    await session.execute(
        update(Job)
        .where(
            Job.user_id == user_id,
            Job.status == STATUS_RUNNING,
            Job.started_at < now - RUNNING_TIMEOUT,
        )
        .values(
            status=STATUS_FAILED,
            finished_at=now,
            error=(
                f"本機領走之後 {int(RUNNING_TIMEOUT.total_seconds() // 60)} 分鐘沒有回報，"
                "無法確認是否已套用，請重新讀取資料確認結果，勿直接重送。"
            ),
        )
    )


# ── 瀏覽器端 ─────────────────────────────────────────────────────────────


async def create(session, user_id: int, body: dict[str, Any]) -> dict[str, Any]:
    kind = str((body or {}).get("kind") or "").strip()
    if kind not in JOB_KINDS:
        raise JobError(f"不認得的指令：{kind or '（空白）'}")

    payload = _clean_payload(kind, (body or {}).get("payload"))

    await sweep(session, user_id)

    if kind in EXTENDED_JOB_KINDS:
        state = await session.get(MarketState, user_id)
        if state is None or not state.agent_seen_at or _now() - _aware(state.agent_seen_at) > timedelta(seconds=90):
            raise JobError("Windows 同步端目前離線，請開啟 Windows 的 MyWallet")
        supported = (state.envelope or {}).get("remoteJobKinds", [])
        if kind not in supported:
            raise JobError("請先更新 Windows 桌面版並開啟 MyWallet，才能執行此同步功能")
        duplicate = (await session.execute(select(Job.id).where(
            Job.user_id == user_id, Job.kind == kind, Job.status.in_((STATUS_PENDING, STATUS_RUNNING))
        ).limit(1))).scalar_one_or_none()
        if duplicate:
            raise JobError("同一項同步正在處理，請先等待結果，勿重複送出")

    pending = list(
        (
            await session.execute(
                select(Job.id).where(
                    Job.user_id == user_id,
                    Job.status.in_((STATUS_PENDING, STATUS_RUNNING)),
                )
            )
        )
        .scalars()
        .all()
    )
    if len(pending) >= MAX_PENDING:
        raise JobError(
            f"已經有 {len(pending)} 個指令在排隊了。等本機處理完再送，"
            "或確認那台電腦是不是沒開機。"
        )

    row = Job(
        id="job-" + secrets.token_hex(4),
        user_id=user_id,
        kind=kind,
        payload=payload,
        status=STATUS_PENDING,
        created_at=_now(),
    )
    session.add(row)
    await session.commit()
    return job_to_dict(row)


async def load(session, user_id: int, limit: int = 20) -> dict[str, Any]:
    await sweep(session, user_id)
    await session.commit()

    stmt = select(Job).where(Job.user_id == user_id).order_by(Job.created_at.desc())
    if limit and limit > 0:
        stmt = stmt.limit(limit)
    rows = (await session.execute(stmt)).scalars().all()
    return {"jobs": [job_to_dict(r) for r in rows]}


async def get_one(session, user_id: int, job_id: str) -> dict[str, Any]:
    await sweep(session, user_id)
    await session.commit()

    row = await session.get(Job, job_id)
    if row is None or row.user_id != user_id:
        raise JobNotFound("找不到這個指令")
    return job_to_dict(row)


# ── agent 端 ─────────────────────────────────────────────────────────────


async def claim(session, user_id: int, kinds: list[str] | None = None) -> dict[str, Any] | None:
    """領一筆待處理的指令。沒有就回 `None`。

    **一次只領一筆。** agent 是單執行緒的，而券商查詢要幾秒到十幾秒 —— 一次領
    三筆會讓心跳停掉快一分鐘，雲端那邊就顯示成「這台電腦沒有開機」，而它明明
    開著。那正是整個架構最想避免的誤報。

    領取用**條件式 UPDATE**（`WHERE status = 'pending'`）再看影響列數，
    而不是先 SELECT 再 UPDATE。後者在兩個 agent 同時跑時（例如孤兒後端還活著
    佔著 port 那種情況）會把同一筆領兩次，然後同一個同步跑兩遍。
    """
    await sweep(session, user_id)

    now = _now()
    while True:
        row = (
            await session.execute(
                select(Job)
                .where(Job.user_id == user_id, Job.status == STATUS_PENDING,
                       Job.kind.in_(kinds if kinds is not None else (KIND_SYNC_PLAN, KIND_SYNC_APPLY)))
                .order_by(Job.created_at)
                .limit(1)
            )
        ).scalar_one_or_none()
        if row is None:
            await session.commit()
            return None

        result = await session.execute(
            update(Job)
            .where(Job.id == row.id, Job.status == STATUS_PENDING)
            .values(status=STATUS_RUNNING, started_at=now)
        )
        if result.rowcount:
            await session.commit()
            await session.refresh(row)
            return job_to_dict(row)
        # 被別人搶走了，看下一筆
        await session.commit()


async def report(session, user_id: int, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
    """agent 回報執行結果。

    只接受**還在 running** 的 job：逾時被判失敗之後又姍姍來遲的回報必須丟掉，
    否則使用者會看到「失敗」變回「成功」，而那個成功是十分鐘前的事實。
    """
    row = await session.get(Job, job_id)
    if row is None or row.user_id != user_id:
        raise JobNotFound("找不到這個指令")

    if row.status != STATUS_RUNNING:
        return {"ok": False, "ignored": True, "status": row.status, "job": job_to_dict(row)}

    ok = bool((body or {}).get("ok"))
    row.status = STATUS_DONE if ok else STATUS_FAILED
    row.finished_at = _now()
    row.error = "" if ok else str((body or {}).get("error") or "執行失敗")
    result = (body or {}).get("result")
    # 雲端不解讀結果，只存。形狀由本機與前端約定。
    row.result = result if isinstance(result, dict) else None

    await session.commit()
    return {"ok": True, "job": job_to_dict(row)}
