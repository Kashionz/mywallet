"""AI 資產健檢端點。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

import ai_analysis
import ai_history
import expenses
import runtime

router = APIRouter()


@router.post("/api/ai/analyze")
def analyze_portfolio() -> dict[str, Any]:
    """依目前 snapshot 產生風險摘要並保存；不寫入任何帳務資料。"""
    cfg = runtime.CFG
    try:
        return ai_history.save(
            ai_analysis.analyze(
                runtime.snapshot(),
                cfg.openai_api_key,
                cfg.openai_model,
                expenses.load(limit=0).get("expenses") or [],
            )
        )
    except ai_analysis.AnalysisError as exc:
        status = 503 if not cfg.openai_api_key else 502
        raise HTTPException(status_code=status, detail=str(exc)) from exc


@router.get("/api/ai/analyses")
def list_analyses(limit: int = 20) -> dict[str, Any]:
    return ai_history.load(limit)
