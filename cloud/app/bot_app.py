"""對外 bot 的傳輸層：MCP（Streamable HTTP）與 REST。

**這是唯一可以放上公網的 app。** 它跟主服務（`app.main`）是兩個行程、兩個
port：這裡沒有前端靜態檔、沒有 Google 登入、沒有 `/api/*`，也不掛
SessionMiddleware —— cookie 在這裡沒有任何意義。只認 `mwb_` 開頭的 bot token。

兩種傳輸都只呼叫 `bot_dispatch`，不直接碰 handler：

- `POST /mcp`：無狀態的 JSON-RPC，每個請求各自驗 token，不發 session id、
  不開 SSE。手寫而不引入 MCP SDK —— 對外入口的相依愈少愈好。
- `/v1/*`：同一批工具的 REST 版。
- `/oauth/*` 與 `/.well-known/*`：給只會走 OAuth 的 bot 用（見 `bot_oauth.py`）。
  `BOT_BASE_URL` 沒設定時這些路徑全部是 404。

這個檔案 import 兩個工具模組只是為了讓它們把工具登記進 `TOOLS`。
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import parse_qs, unquote_plus, urlencode, urlsplit, urlunsplit

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession

from . import bot_dispatch, bot_oauth, bot_store, db
from . import bot_tools_ledger, bot_tools_portfolio  # noqa: F401  登記工具
from .body_limit import BodyLimit
from .bot_dispatch import Caller, Unauthorized
from .bot_registry import BotToolError, ToolSpec
from .config import get_settings

log = logging.getLogger("mywallet.bot")

VERSION = "0.1.0"
SERVER_NAME = "mywallet-bot"

# 工具參數都是幾個欄位的小物件，用不到主服務那 2 MiB（那是給整包匯入的）。
MAX_BODY_BYTES = 256 * 1024

# 新到舊。client 要的版本我們認得就照它的，不認得就回我們最新的，由 client
# 決定要不要繼續。我們只用 tools，這幾版在這部分的形狀相同。
MCP_VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")
MCP_MAX_BATCH = 20

INSTRUCTIONS = (
    "MyWallet 的記帳與帳務查詢工具：記錄單筆／批次收支、固定收支、交易、股息、待領股息、換匯與還款；"
    "查詢月度／年度現金流報表、資產總覽、淨值歷史走勢、近期應繳帳單、券商成交明細與歷史 AI 健檢報告。"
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


def _setup_call_log() -> None:
    """讓 `mywallet.bot.calls` 的 INFO 真的印出來。

    沒有設定時 root logger 只放 WARNING 以上，uvicorn 也只管它自己的 logger。
    這裡只掛這一個 logger，不動 root；已經有 handler（重複啟動、測試）就不再加。
    """
    calls = bot_dispatch.call_log
    calls.setLevel(logging.INFO)
    if calls.handlers:
        return
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(levelname)s:     [bot] %(message)s"))
    calls.addHandler(handler)
    # 不往上傳：`mywallet.bot` 若被別處掛了 handler，同一行不會印兩次。
    calls.propagate = False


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
    _setup_call_log()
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
    response.headers["X-Frame-Options"] = "DENY"
    if not get_settings().dev:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    # 回應裡是帳務資料，中間的任何一層都不該留一份。
    response.headers["Cache-Control"] = "no-store"
    return response


app.add_middleware(BodyLimit, max_bytes=MAX_BODY_BYTES)


def _error_body(code: str, message: str) -> dict[str, Any]:
    return {"error": {"code": code, "message": message}}


@app.exception_handler(Unauthorized)
async def unauthorized(_request: Request, _exc: Unauthorized) -> JSONResponse:
    # 不說原因：「沒帶」「格式不對」「已撤銷」對外是同一件事。
    challenge = "Bearer"
    base = get_settings().bot_base_url
    if base:
        # MCP client 靠這個找到授權伺服器的位置（RFC 9728）。
        challenge += f' resource_metadata="{base}/.well-known/oauth-protected-resource"'
    return JSONResponse(
        _error_body("unauthorized", "未授權"), 401, headers={"WWW-Authenticate": challenge}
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


# ── OAuth ───────────────────────────────────────────────────────────────
#
# 這一段的端點都**不需要 bot token**（它們就是用來換 token 的），所以每一條都
# 先看 `BOT_BASE_URL`：沒設定就當這些路徑不存在。


def _oauth_base() -> str | None:
    return get_settings().bot_base_url or None


def _not_found() -> JSONResponse:
    return JSONResponse({"detail": "Not Found"}, 404)


def _oauth_error(error: str, description: str, status: int = 400) -> JSONResponse:
    return JSONResponse({"error": error, "error_description": description}, status)


@app.get("/.well-known/oauth-protected-resource")
@app.get("/.well-known/oauth-protected-resource/mcp")
async def oauth_protected_resource() -> Response:
    base = _oauth_base()
    if base is None:
        return _not_found()
    return JSONResponse(
        {
            "resource": f"{base}/mcp",
            "authorization_servers": [base],
            "bearer_methods_supported": ["header"],
            "scopes_supported": list(bot_store.SCOPES),
        }
    )


@app.get("/.well-known/oauth-authorization-server")
async def oauth_authorization_server() -> Response:
    base = _oauth_base()
    if base is None:
        return _not_found()
    return JSONResponse(
        {
            "issuer": base,
            "authorization_endpoint": f"{base}/oauth/authorize",
            "token_endpoint": f"{base}/oauth/token",
            "response_types_supported": ["code"],
            "grant_types_supported": ["authorization_code"],
            "code_challenge_methods_supported": ["S256"],
            # 沒有 `none`：client_secret 是這個流程唯一的一道門。
            "token_endpoint_auth_methods_supported": [
                "client_secret_post",
                "client_secret_basic",
            ],
            "scopes_supported": list(bot_store.SCOPES),
        }
    )


def _redirect_with(uri: str, params: dict[str, str]) -> RedirectResponse:
    url = urlsplit(uri)
    query = "&".join(part for part in (url.query, urlencode(params)) if part)
    return RedirectResponse(urlunsplit(url._replace(query=query)), 302)


@app.get("/oauth/authorize")
async def oauth_authorize(request: Request) -> Response:
    """發一張一次性的授權碼並轉回 bot 供應商。沒有登入頁，也不碰資料庫。"""
    if _oauth_base() is None:
        return _not_found()
    params = request.query_params
    client_id = params.get("client_id", "")
    redirect_uri = params.get("redirect_uri", "")
    # 回呼網址與 client_id 有問題時**不能轉址**（RFC 6749 §4.1.2.1），直接回錯誤。
    if not bot_oauth.redirect_allowed(redirect_uri, get_settings().bot_oauth_redirect_hosts):
        try:
            host = urlsplit(redirect_uri).hostname or ""
        except ValueError:
            host = ""
        # 留一筆 log：第一次接新的 bot 時，要靠它知道該把哪個主機加進允許清單。
        log.warning("oauth authorize: 回呼主機不在允許清單 host=%r", host[:200])
        return _oauth_error(
            "invalid_request",
            f"回呼網址的主機 {host[:200]!r} 不在允許清單（BOT_OAUTH_REDIRECT_HOSTS），或不是 https",
        )
    if not bot_oauth.client_id_ok(client_id):
        return _oauth_error("invalid_client", "client_id 格式不正確")

    state = params.get("state")

    def back(fields: dict[str, str]) -> RedirectResponse:
        return _redirect_with(redirect_uri, {**fields, **({"state": state} if state else {})})

    if params.get("response_type") != "code":
        return back({"error": "unsupported_response_type"})
    challenge = params.get("code_challenge", "")
    if params.get("code_challenge_method") != "S256" or not bot_oauth.challenge_ok(challenge):
        return back({"error": "invalid_request", "error_description": "PKCE S256 is required"})
    return back({"code": bot_oauth.issue_code(client_id, redirect_uri, challenge)})


def _client_credentials(request: Request, form: dict[str, str]) -> tuple[str, str]:
    """client_secret_basic 或 client_secret_post；都沒有就回空字串。"""
    scheme, _, encoded = (request.headers.get("authorization") or "").partition(" ")
    if scheme.lower() == "basic":
        try:
            client_id, _, secret = base64.b64decode(encoded, validate=True).decode().partition(":")
        except (binascii.Error, UnicodeDecodeError):
            return "", ""
        return unquote_plus(client_id), unquote_plus(secret)
    return form.get("client_id", ""), form.get("client_secret", "")


@app.post("/oauth/token")
async def oauth_token(
    request: Request, session: AsyncSession = Depends(db.get_session)
) -> Response:
    """授權碼 + client_secret + PKCE → access token（就是那把 `mwb_` token）。"""
    if _oauth_base() is None:
        return _not_found()
    try:
        raw = (await request.body()).decode()
    except UnicodeDecodeError:
        return _oauth_error("invalid_request", "body 必須是 application/x-www-form-urlencoded")
    form = {key: values[-1] for key, values in parse_qs(raw).items()}
    if form.get("grant_type") != "authorization_code":
        return _oauth_error("unsupported_grant_type", "只支援 authorization_code")

    # 先驗 client，再碰授權碼：沒有 secret 的人連作廢別人的碼都做不到。
    client_id, secret = _client_credentials(request, form)
    try:
        caller = await bot_dispatch.authenticate(session, f"Bearer {secret}")
    except Unauthorized:
        caller = None
    if caller is None or caller.token_id != client_id:
        return _oauth_error("invalid_client", "client 驗證失敗", 401)

    pending = bot_oauth.redeem_code(form.get("code", ""))
    if (
        pending is None
        or pending.client_id != client_id
        or pending.redirect_uri != form.get("redirect_uri", "")
        or not bot_oauth.pkce_ok(form.get("code_verifier", ""), pending.challenge)
    ):
        return _oauth_error("invalid_grant", "授權碼無效、已過期，或 PKCE 不符")
    return JSONResponse(
        {
            "access_token": secret,
            "token_type": "Bearer",
            "scope": " ".join(sorted(caller.scopes)),
        }
    )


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
