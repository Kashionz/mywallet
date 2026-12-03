"""固定收入與固定支出路由（純流水，不改 portfolio）。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

import income_logic
import recurring_expense_logic

from .. import agent_auth, auth, db, income_store, recurring_expense_store
from ..models import User

router = APIRouter()


# ── 固定收入 ────────────────────────────────────────────────────────────


@router.get("/api/incomes")
async def list_incomes(
    year: int = 0,
    q: str = "",
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await income_store.load(session, user.id, year=year, query=q)


@router.post("/api/recurring-incomes")
async def create_recurring_income(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await income_store.create_rule(session, user.id, body)
    except income_logic.IncomeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/recurring-incomes/{rule_id}")
async def update_recurring_income(
    rule_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await income_store.update_rule(session, user.id, rule_id, body)
    except income_store.IncomeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except income_logic.IncomeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.post("/api/recurring-incomes/{rule_id}/archive")
async def archive_recurring_income(
    rule_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await income_store.archive_rule(session, user.id, rule_id)
    except income_store.IncomeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@router.post("/api/recurring-incomes/{rule_id}/periods/{period}/receive")
async def receive_recurring_income(
    rule_id: str,
    period: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await income_store.resolve(session, user.id, rule_id, period, "received", body)
    except income_store.IncomeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except income_logic.IncomeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.post("/api/recurring-incomes/{rule_id}/periods/{period}/skip")
async def skip_recurring_income(
    rule_id: str,
    period: str,
    body: dict[str, Any] = Body(default={}),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await income_store.resolve(session, user.id, rule_id, period, "skipped", body)
    except income_store.IncomeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except income_logic.IncomeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/income-occurrences/{occurrence_id}")
async def update_income_occurrence(
    occurrence_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await income_store.update_occurrence(session, user.id, occurrence_id, body)
    except income_store.IncomeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except income_logic.IncomeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/income-occurrences/{occurrence_id}")
async def delete_income_occurrence(
    occurrence_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await income_store.delete_occurrence(session, user.id, occurrence_id)
    except income_store.IncomeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 固定支出 ────────────────────────────────────────────────────────────


@router.get("/api/recurring-expenses")
async def list_recurring_expenses(
    year: int = 0,
    q: str = "",
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await recurring_expense_store.load(session, user.id, year=year, query=q)


@router.post("/api/recurring-expenses")
async def create_recurring_expense(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await recurring_expense_store.create_rule(session, user.id, body)
    except recurring_expense_logic.RecurringExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/recurring-expenses/{rule_id}")
async def update_recurring_expense(
    rule_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await recurring_expense_store.update_rule(session, user.id, rule_id, body)
    except recurring_expense_store.RecurringExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except recurring_expense_logic.RecurringExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.post("/api/recurring-expenses/{rule_id}/archive")
async def archive_recurring_expense(
    rule_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await recurring_expense_store.archive_rule(session, user.id, rule_id)
    except recurring_expense_store.RecurringExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@router.post("/api/recurring-expenses/{rule_id}/periods/{period}/pay")
async def pay_recurring_expense(
    rule_id: str,
    period: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await recurring_expense_store.resolve(session, user.id, rule_id, period, "paid", body)
    except recurring_expense_store.RecurringExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except recurring_expense_logic.RecurringExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.post("/api/recurring-expenses/{rule_id}/periods/{period}/skip")
async def skip_recurring_expense(
    rule_id: str,
    period: str,
    body: dict[str, Any] = Body(default={}),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await recurring_expense_store.resolve(session, user.id, rule_id, period, "skipped", body)
    except recurring_expense_store.RecurringExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except recurring_expense_logic.RecurringExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.put("/api/expense-occurrences/{occurrence_id}")
async def update_expense_occurrence(
    occurrence_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await recurring_expense_store.update_occurrence(session, user.id, occurrence_id, body)
    except recurring_expense_store.RecurringExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except recurring_expense_logic.RecurringExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.delete("/api/expense-occurrences/{occurrence_id}")
async def delete_expense_occurrence(
    occurrence_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await recurring_expense_store.delete_occurrence(session, user.id, occurrence_id)
    except recurring_expense_store.RecurringExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
