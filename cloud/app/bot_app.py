"""對外 bot 的傳輸層：MCP（Streamable HTTP）與 REST。

**這是唯一可以放上公網的 app。** 它跟主服務（`app.main`）是兩個行程、兩個
port：這裡沒有前端靜態檔、沒有 Google 登入、沒有 `/api/*`，也不掛
SessionMiddleware —— cookie 在這裡沒有任何意義。只認 `mwb_` 開頭的 bot token。

兩種傳輸都只呼叫 `bot_dispatch`，不直接碰 handler：

- `POST /mcp`：無狀態的 JSON-RPC，每個請求各自驗 token，不發 session id、
  不開 SSE。手寫而不引入 MCP SDK —— 對外入口的相依愈少愈好。
- `/v1/*`：同一批工具的 REST 版。

這個檔案 import 兩個工具模組只是為了讓它們把工具登記進 `TOOLS`。
"""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession

from . import bot_dispatch, db
from . import bot_tools_ledger, bot_tools_portfolio  # noqa: F401  登記工具
from .body_limit import BodyLimit
from .bot_dispatch import Caller, Unauthorized
from .bot_registry import BotToolError, ToolSpec
from .config import get_settings

VERSION = "0.1.0"
SERVER_NAME = "mywallet-bot"

# 工具參數都是幾個欄位的小物件，用不到主服務那 2 MiB（那是給整包匯入的）。
MAX_BODY_BYTES = 256 * 1024

# 新到舊。client 要的版本我們認得就照它的，不認得就回我們最新的，由 client
# 決定要不要繼續。我們只用 tools，這幾版在這部分的形狀相同。
MCP_VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")
MCP_MAX_BATCH = 20

INSTRUCTIONS = (
    "MyWallet 的記帳工具：記錄收支、固定收支、交易、股息、換匯與還款。"
    "這裡只做記帳，不會下單，也不會動到券商帳戶。"
    "寫入工具可以帶 idempotencyKey，重送時不會重複記帳。"
    "回傳 conflict 表示資料已被別處更新，請重新讀取後再試。"
)

# `BotToolError.code` → REST 狀態碼。MCP 不看這張表，一律 `isError: true`。
STATUS = {
    "invalid_request": 400,
    "forbidden": 403,
    "not_owned": 403,
    "not_found": 404,
    "conflict": 409,
    "rate_limited": 429,
    "unavailable": 503,
}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    cfg = get_settings()
    # 只檢查這個服務自己用得到的。Google OAuth、session 金鑰、agent token 的
    # 雜湊都不給這個容器（見 compose.yaml），所以不能沿用 `Settings.missing()`。
    missing = [
        key
        for key, value in (("DATABASE_URL", cfg.database_url), ("ALLOWED_EMAIL", cfg.allowed_email))
        if not value
    ]
    if missing:
        raise RuntimeError("缺少必要的環境變數：" + "、".join(missing))

    # 比照 app.main：`api_token` 等表要在第一個請求之前就存在。
    await db.create_all()
    print("[bot] 啟動完成")
    yield
    await db.dispose()


# 內建的 /docs、/redoc、/openapi.json 全關：公網上不需要一份互動式文件。
app = FastAPI(
    title="MyWallet Bot API",
    version=VERSION,
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    # 回應裡是帳務資料，中間的任何一層都不該留一份。
    response.headers["Cache-Control"] = "no-store"
    return response


app.add_middleware(BodyLimit, max_bytes=MAX_BODY_BYTES)


def _error_body(code: str, message: str) -> dict[str, Any]:
    return {"error": {"code": code, "message": message}}


@app.exception_handler(Unauthorized)
async def unauthorized(_request: Request, _exc: Unauthorized) -> JSONResponse:
    # 不說原因：「沒帶」「格式不對」「已撤銷」對外是同一件事。
    return JSONResponse(
        _error_body("unauthorized", "未授權"), 401, headers={"WWW-Authenticate": "Bearer"}
    )


async def require_caller(
    request: Request, session: AsyncSession = Depends(db.get_session)
) -> Caller:
    return await bot_dispatch.authenticate(session, request.headers.get("authorization"))


def _parse_json(raw: bytes) -> Any:
    """解析 body。巢狀過深的 JSON 會讓解析器 RecursionError，一併當成格式錯誤。"""
    try:
        return json.loads(raw)
    except (ValueError, RecursionError):
        raise ValueError("JSON 解析失敗") from None


# ── 健康檢查 ─────────────────────────────────────────────────────────────


@app.get("/healthz")
async def healthz() -> dict[str, Any]:
    # 唯一不需要驗證的端點，所以什麼都不透露：沒有版本、沒有資料庫狀態。
    return {"ok": True}


# ── MCP ─────────────────────────────────────────────────────────────────


def _rpc_result(request_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _rpc_error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _tool_text(payload: dict[str, Any], *, is_error: bool) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "isError": is_error,
    }


def _mcp_tool(spec: ToolSpec) -> dict[str, Any]:
    return {
        "name": spec.name,
        "description": spec.description,
        "inputSchema": bot_dispatch.mcp_input_schema(spec),
        "annotations": {"readOnlyHint": not spec.write},
    }


def _initialize(params: Any) -> dict[str, Any]:
    wanted = params.get("protocolVersion") if isinstance(params, dict) else None
    return {
        "protocolVersion": wanted if wanted in MCP_VERSIONS else MCP_VERSIONS[0],
        "capabilities": {"tools": {"listChanged": False}},
        "serverInfo": {"name": SERVER_NAME, "version": VERSION},
        "instructions": INSTRUCTIONS,
    }


async def _rpc(session: AsyncSession, caller: Caller, message: Any) -> dict[str, Any] | None:
    """處理一則 JSON-RPC 訊息。不需要回應的（通知、client 的回覆）回 None。"""
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
        return _rpc_error(None, -32600, "不是合法的 JSON-RPC 2.0 訊息")
    method = message.get("method")
    if method is None and ("result" in message or "error" in message):
        return None  # client 對我們的回覆；我們從不發請求，收下就好
    if not isinstance(method, str):
        return _rpc_error(message.get("id"), -32600, "缺少 method")
    # 沒有 id 就是通知（`notifications/initialized` 等）。**通知永遠不執行工具**，
    # 不然少寫一個 id 的 `tools/call` 就成了沒有回應、也查不到結果的寫入。
    if "id" not in message:
        return None

    request_id = message["id"]
    params = message.get("params")

    if method == "initialize":
        return _rpc_result(request_id, _initialize(params))
    if method == "ping":
        return _rpc_result(request_id, {})
    if method == "tools/list":
        tools = [_mcp_tool(spec) for spec in bot_dispatch.visible_tools(caller)]
        return _rpc_result(request_id, {"tools": tools})
    if method == "tools/call":
        if not isinstance(params, dict) or not isinstance(params.get("name"), str):
            return _rpc_error(request_id, -32602, "tools/call 需要 name")
        arguments = params.get("arguments")
        if arguments is None:
            arguments = {}
        if not isinstance(arguments, dict):
            return _rpc_error(request_id, -32602, "arguments 必須是物件")
        try:
            result = await bot_dispatch.call(session, caller, params["name"], arguments)
        except BotToolError as exc:
            # 工具層的錯誤不是協定錯誤：回 `isError`，模型才看得到訊息並自己修正。
            return _rpc_result(
                request_id, _tool_text(_error_body(exc.code, exc.message), is_error=True)
            )
        return _rpc_result(request_id, _tool_text(result, is_error=False))
    return _rpc_error(request_id, -32601, "不支援的 method")


# 只登記 POST，所以 `GET /mcp`（client 想開 SSE 串流）與 DELETE 會由框架回
# 405 ＋ `Allow: POST` —— 規格裡「這個伺服器不提供串流」的正式說法。
@app.post("/mcp")
async def mcp(
    request: Request,
    caller: Caller = Depends(require_caller),
    session: AsyncSession = Depends(db.get_session),
) -> Response:
    try:
        message = _parse_json(await request.body())
    except ValueError as exc:
        return JSONResponse(_rpc_error(None, -32700, str(exc)), 400)

    if isinstance(message, list):
        if not message or len(message) > MCP_MAX_BATCH:
            return JSONResponse(
                _rpc_error(None, -32600, f"批次請求要有 1 到 {MCP_MAX_BATCH} 則訊息"), 400
            )
        replies = []
        for item in message:
            reply = await _rpc(session, caller, item)
            if reply is not None:
                replies.append(reply)
        return JSONResponse(replies) if replies else Response(status_code=202)

    reply = await _rpc(session, caller, message)
    return Response(status_code=202) if reply is None else JSONResponse(reply)


# ── REST ────────────────────────────────────────────────────────────────


def _rest_error(exc: BotToolError) -> JSONResponse:
    headers = {"Retry-After": "60"} if exc.code == "rate_limited" else None
    return JSONResponse(
        _error_body(exc.code, exc.message), STATUS.get(exc.code, 400), headers=headers
    )


@app.get("/v1/tools")
async def list_tools(caller: Caller = Depends(require_caller)) -> dict[str, Any]:
    return {
        "tools": [
            {
                "name": spec.name,
                "description": spec.description,
                "scope": spec.scope,
                "write": spec.write,
                "inputSchema": spec.input_schema,
            }
            for spec in bot_dispatch.visible_tools(caller)
        ]
    }


@app.post("/v1/tools/{name}")
async def call_tool(
    name: str,
    request: Request,
    caller: Caller = Depends(require_caller),
    session: AsyncSession = Depends(db.get_session),
) -> Response:
    """body 就是工具參數；沒有參數的工具可以不帶 body。"""
    raw = await request.body()
    try:
        args = _parse_json(raw) if raw.strip() else {}
        result = await bot_dispatch.call(
            session, caller, name, args, request.headers.get("idempotency-key")
        )
    except ValueError as exc:
        return _rest_error(BotToolError(str(exc), "invalid_request"))
    except BotToolError as exc:
        return _rest_error(exc)
    return JSONResponse(result)


_ERROR_SCHEMA = {
    "type": "object",
    "required": ["error"],
    "properties": {
        "error": {
            "type": "object",
            "required": ["code", "message"],
            "properties": {"code": {"type": "string"}, "message": {"type": "string"}},
        }
    },
}


def _openapi_operation(spec: ToolSpec) -> dict[str, Any]:
    operation: dict[str, Any] = {
        "operationId": spec.name,
        "summary": spec.description,
        "requestBody": {
            "required": bool(spec.input_schema.get("required")),
            "content": {"application/json": {"schema": spec.input_schema}},
        },
        "responses": {
            "200": {
                "description": "工具的結果",
                "content": {"application/json": {"schema": {"type": "object"}}},
            },
            "default": {"$ref": "#/components/responses/Error"},
        },
    }
    if spec.write:
        operation["parameters"] = [
            {
                "name": "Idempotency-Key",
                "in": "header",
                "required": False,
                "description": "重送同一次操作時帶同一個值，就不會重複記帳。",
                "schema": {"type": "string", "maxLength": bot_dispatch.MAX_IDEMPOTENCY_KEY},
            }
        ]
    return operation


@app.get("/v1/openapi.json")
async def openapi(caller: Caller = Depends(require_caller)) -> dict[str, Any]:
    """由 `TOOLS` 產生，只含這把 token 用得到的工具。"""
    return {
        "openapi": "3.1.0",
        "info": {"title": "MyWallet Bot API", "version": VERSION, "description": INSTRUCTIONS},
        "paths": {
            f"/v1/tools/{spec.name}": {"post": _openapi_operation(spec)}
            for spec in bot_dispatch.visible_tools(caller)
        },
        "components": {
            "securitySchemes": {"bearer": {"type": "http", "scheme": "bearer"}},
            "responses": {
                "Error": {
                    "description": "錯誤。code 是固定值，message 可以轉述給使用者。",
                    "content": {"application/json": {"schema": _ERROR_SCHEMA}},
                }
            },
        },
        "security": [{"bearer": []}],
    }
