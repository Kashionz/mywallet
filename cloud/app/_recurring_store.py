"""雲端固定收入／固定支出共用的參數化 Store 基底。

兩條線（`income_store` / `recurring_expense_store`）95% 邏輯同構，差異集中在
資料表、前綴、是否有 `merchant` 欄位、日期／名稱欄位名及是否附 `summary`。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .common import TAIPEI, new_id, to_epoch


@dataclass(frozen=True)
class RecurringSpec:
    owner_module: Any
    rule_model: type
    occ_model: type
    logic: Any
    error_cls: type[Exception]
    not_found_cls: type[LookupError]
    rule_prefix: str
    occ_prefix: str
    rule_id_key: str
    rule_id_col: str
    date_key: str
    date_col: str
    name_key: str
    name_col: str
    done_status: str
    has_merchant: bool
    has_summary: bool
    rule_not_found_msg: str
    occ_not_found_msg: str
    incomplete_msg: str


class RecurringStore:
    def __init__(self, spec: RecurringSpec) -> None:
        self.spec = spec

    def rule_dict(self, row: Any) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": row.id,
            "ts": to_epoch(row.ts),
            "name": row.name,
            "category": row.category,
        }
        if self.spec.has_merchant:
            out["merchant"] = row.merchant or ""
        out.update(
            {
                "currency": row.currency,
                "expectedAmount": float(row.expected_amount),
                "dayOfMonth": row.day_of_month,
                "startMonth": row.start_month,
                "endMonth": row.end_month or "",
                "active": bool(row.active),
                "note": row.note or "",
            }
        )
        return out

    def occurrence_dict(self, row: Any) -> dict[str, Any]:
        s = self.spec
        dt_val = getattr(row, s.date_col)
        out: dict[str, Any] = {
            "id": row.id,
            "ts": to_epoch(row.ts),
            s.rule_id_key: getattr(row, s.rule_id_col),
            "period": row.period,
            "status": row.status,
            s.date_key: dt_val.isoformat() if dt_val else "",
            "amount": float(row.amount or 0),
            s.name_key: getattr(row, s.name_col),
            "category": row.category,
        }
        if s.has_merchant:
            out["merchant"] = row.merchant or ""
        out.update({"currency": row.currency, "note": row.note or ""})
        return out

    async def _rows(self, session: AsyncSession, user_id: int):
        s = self.spec
        rules = (
            await session.execute(select(s.rule_model).where(s.rule_model.user_id == user_id))
        ).scalars().all()
        occs = (
            await session.execute(select(s.occ_model).where(s.occ_model.user_id == user_id))
        ).scalars().all()
        return list(rules), list(occs)

    def _apply_rule(self, row: Any, parsed: dict[str, Any]) -> None:
        row.name = parsed["name"]
        row.category = parsed["category"]
        if self.spec.has_merchant:
            row.merchant = parsed["merchant"]
        row.currency = parsed["currency"]
        row.expected_amount = parsed["expectedAmount"]
        row.day_of_month = parsed["dayOfMonth"]
        row.start_month = parsed["startMonth"]
        row.end_month = parsed["endMonth"]
        row.active = parsed["active"]
        row.note = parsed["note"]

    def _blank_rule(self, rule_id: str, user_id: int) -> Any:
        kwargs: dict[str, Any] = dict(
            id=rule_id,
            user_id=user_id,
            ts=datetime.now(timezone.utc),
            name="",
            category="",
            currency="",
            expected_amount=0,
            day_of_month=1,
            start_month="",
            end_month="",
            active=True,
            note="",
        )
        if self.spec.has_merchant:
            kwargs["merchant"] = ""
        return self.spec.rule_model(**kwargs)

    def _taipei_now(self) -> datetime:
        # 允許測試 patch 呼叫端模組（如 recurring_expense_store.datetime）的 now()
        dt_cls = getattr(self.spec.owner_module, "datetime", datetime)
        return dt_cls.now(TAIPEI)

    async def load(
        self, session: AsyncSession, user_id: int, *, year: int = 0, query: str = ""
    ) -> dict[str, Any]:
        s = self.spec
        rule_rows, occ_rows = await self._rows(session, user_id)
        rules = [self.rule_dict(r) for r in rule_rows]
        all_occs = [self.occurrence_dict(r) for r in occ_rows]
        occurrences = s.logic.filter_occurrences(all_occs, year=year, query=query)
        result: dict[str, Any] = {
            "rules": sorted(rules, key=lambda r: (not r["active"], r["name"].casefold())),
            "occurrences": occurrences,
            "due": s.logic.due_items(rules, all_occs, self._taipei_now().date()),
            "categories": list(s.logic.DEFAULT_CATEGORIES),
        }
        if s.has_summary:
            result["summary"] = s.logic.summarize(occurrences)
        return result

    async def create_rule(
        self, session: AsyncSession, user_id: int, body: dict[str, Any]
    ) -> dict[str, Any]:
        s = self.spec
        parsed = s.logic.parse_rule(body)
        row = self._blank_rule(new_id(s.rule_prefix), user_id)
        self._apply_rule(row, parsed)
        session.add(row)
        await session.commit()
        await session.refresh(row)
        return {"rule": self.rule_dict(row)}

    async def update_rule(
        self, session: AsyncSession, user_id: int, rule_id: str, body: dict[str, Any]
    ) -> dict[str, Any]:
        s = self.spec
        row = await session.get(s.rule_model, rule_id)
        if row is None or row.user_id != user_id:
            raise s.not_found_cls(s.rule_not_found_msg)
        self._apply_rule(row, s.logic.parse_rule(body))
        row.ts = datetime.now(timezone.utc)
        await session.commit()
        await session.refresh(row)
        return {"rule": self.rule_dict(row)}

    async def archive_rule(
        self, session: AsyncSession, user_id: int, rule_id: str
    ) -> dict[str, Any]:
        s = self.spec
        row = await session.get(s.rule_model, rule_id)
        if row is None or row.user_id != user_id:
            raise s.not_found_cls(s.rule_not_found_msg)
        current = self._taipei_now().strftime("%Y-%m")
        row.active = False
        row.end_month = min(row.end_month, current) if row.end_month else current
        row.ts = datetime.now(timezone.utc)
        await session.commit()
        await session.refresh(row)
        return {"rule": self.rule_dict(row)}

    async def resolve(
        self,
        session: AsyncSession,
        user_id: int,
        rule_id: str,
        period: str,
        status: str,
        body: dict[str, Any],
    ) -> dict[str, Any]:
        s = self.spec
        rule = await session.get(s.rule_model, rule_id)
        if rule is None or rule.user_id != user_id:
            raise s.not_found_cls(s.rule_not_found_msg)
        parsed = s.logic.parse_resolution(self.rule_dict(rule), period, status, body)
        kwargs: dict[str, Any] = {
            "id": new_id(s.occ_prefix),
            "user_id": user_id,
            s.rule_id_col: rule_id,
            "ts": datetime.now(timezone.utc),
            "period": parsed["period"],
            "status": status,
            s.date_col: date.fromisoformat(parsed[s.date_key]) if parsed[s.date_key] else None,
            "amount": parsed["amount"],
            s.name_col: parsed[s.name_key],
            "category": parsed["category"],
            "currency": parsed["currency"],
            "note": parsed["note"],
        }
        if s.has_merchant:
            kwargs["merchant"] = parsed["merchant"]
        row = s.occ_model(**kwargs)
        session.add(row)
        try:
            await session.commit()
        except IntegrityError as exc:
            await session.rollback()
            raise s.error_cls("這個月份已經處理過了") from exc
        await session.refresh(row)
        return {"occurrence": self.occurrence_dict(row)}

    async def update_occurrence(
        self, session: AsyncSession, user_id: int, occurrence_id: str, body: dict[str, Any]
    ) -> dict[str, Any]:
        s = self.spec
        row = await session.get(s.occ_model, occurrence_id)
        if row is None or row.user_id != user_id:
            raise s.not_found_cls(s.occ_not_found_msg)
        synthetic: dict[str, Any] = {
            "id": getattr(row, s.rule_id_col),
            "name": getattr(row, s.name_col),
            "category": row.category,
            "currency": row.currency,
            "startMonth": row.period,
            "endMonth": row.period,
        }
        if s.has_merchant:
            synthetic["merchant"] = row.merchant
        parsed = s.logic.parse_resolution(synthetic, row.period, s.done_status, body)
        row.ts = datetime.now(timezone.utc)
        row.status = s.done_status
        setattr(row, s.date_col, date.fromisoformat(parsed[s.date_key]))
        row.amount = parsed["amount"]
        if s.has_merchant:
            row.merchant = parsed["merchant"]
        row.note = parsed["note"]
        await session.commit()
        await session.refresh(row)
        return {"occurrence": self.occurrence_dict(row)}

    async def delete_occurrence(
        self, session: AsyncSession, user_id: int, occurrence_id: str
    ) -> dict[str, Any]:
        s = self.spec
        row = await session.get(s.occ_model, occurrence_id)
        if row is None or row.user_id != user_id:
            raise s.not_found_cls(s.occ_not_found_msg)
        await session.delete(row)
        await session.commit()
        return {"ok": True, "removed": occurrence_id}

    async def upsert_many(
        self,
        session: AsyncSession,
        user_id: int,
        rules: list[dict[str, Any]],
        occurrences: list[dict[str, Any]],
    ) -> dict[str, int]:
        s = self.spec
        created = updated = 0
        existing_rules, existing_occs = await self._rows(session, user_id)
        rule_map = {r.id: r for r in existing_rules}
        occ_map = {r.id: r for r in existing_occs}

        for item in rules:
            parsed = s.logic.parse_rule(item)
            rid = str(item.get("id"))
            row = rule_map.get(rid)
            if row is None:
                row = self._blank_rule(rid, user_id)
                session.add(row)
                rule_map[row.id] = row
                created += 1
            else:
                updated += 1
            self._apply_rule(row, parsed)
            row.ts = datetime.fromtimestamp(float(item.get("ts") or 0), timezone.utc)

        for item in occurrences:
            occ_id = str(item.get("id") or "")
            rule_id = str(item.get(s.rule_id_key) or "")
            source = rule_map.get(rule_id) or next(
                (r for r in rules if str(r.get("id")) == rule_id), None
            )
            if not occ_id or source is None:
                raise s.error_cls(s.incomplete_msg)
            rule_data = self.rule_dict(source) if isinstance(source, s.rule_model) else source
            parsed = s.logic.parse_resolution(
                rule_data, str(item.get("period")), str(item.get("status")), item
            )
            row = occ_map.get(occ_id)
            if row is None:
                kwargs: dict[str, Any] = {
                    "id": occ_id,
                    "user_id": user_id,
                    s.rule_id_col: rule_id,
                    "ts": datetime.now(timezone.utc),
                    "period": parsed["period"],
                    "status": parsed["status"],
                    s.date_col: None,
                    "amount": 0,
                    s.name_col: "",
                    "category": "",
                    "currency": "",
                    "note": "",
                }
                if s.has_merchant:
                    kwargs["merchant"] = ""
                row = s.occ_model(**kwargs)
                session.add(row)
                occ_map[occ_id] = row
                created += 1
            else:
                updated += 1
            row.ts = datetime.fromtimestamp(float(item.get("ts") or 0), timezone.utc)
            row.status = parsed["status"]
            setattr(
                row,
                s.date_col,
                date.fromisoformat(parsed[s.date_key]) if parsed[s.date_key] else None,
            )
            row.amount = parsed["amount"]
            setattr(row, s.name_col, str(item.get(s.name_key) or parsed[s.name_key]))
            row.category = str(item.get("category") or parsed["category"])
            if s.has_merchant:
                row.merchant = parsed["merchant"]
            row.currency = str(item.get("currency") or parsed["currency"])
            row.note = parsed["note"]

        await session.flush()
        return {"created": created, "updated": updated}
