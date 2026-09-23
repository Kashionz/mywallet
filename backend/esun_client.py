"""玉山銀行行動網銀（ebank.esunbank.com.tw 行動版）的協定層。**只讀。**

移植自 TedLin1993/all-set-tw（MIT）的 `esun.ts`。上游正式路徑是用瀏覽器登入、之後帶
cookie 打網銀內部的 `*.json`；但它也留了一條**沒被啟用**的純 HTTP 登入
（`EsunHttpClient.login()`：使用者名稱 AES-CBC、密碼 RSA），這裡走的就是那條 ——
不需要 Playwright、不需要瀏覽器。**它在上游沒有經過正式環境驗證**，UI 要講清楚；
壞了會報錯（`EsunError`），不會安靜回 0。

登入：
1. GET indexMobile.jsp（拿初始 cookie）
2. POST fco08/fco08001/home/initData.json → `txn`
3. GET sys/loadAesData.do → `publickey`（base64 的 AES key）、`iv`（base64）、`factory`
4. GET sys/loadE2EData.do → `publickey`（RSA 公鑰 PEM）、`timefactor`
5. POST fco08/fco08001/home/FCO08001_LoginCheck.do
   {custid, name: base64(AES-CBC(username))__factory, pxsswd: "{len},{base64(RSA(password+timefactor))}", …}
   回 `rsStatus.code` 9017 = 別處已登入。上游會自動帶 `duplicateLogin:"Y"` 重送（等於把
   使用者自己的網銀踢掉）；這裡改成丟 `EsunConfirmRequired`，使用者按過確認才重送。

每個回應的 `txnduptoken` header 要記下來，下一個請求帶回去。回應 `rsStatus.code`
0000 是成功、3018 是「無資料」（當空）。

端點白名單只有登入那幾支、存款總覽、信用卡清單與總覽。沒有轉帳、沒有繳費、沒有明細。
不寫檔、不 log、不 import 本機其他模組。
"""

from __future__ import annotations

import base64
import json
import time
from typing import Any, Callable

try:
    from cryptography.hazmat.primitives import padding, serialization
    from cryptography.hazmat.primitives.asymmetric import padding as apadding
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    _CRYPTO_OK = True
except Exception:  # noqa: BLE001
    _CRYPTO_OK = False

ORIGIN = "https://ebank.esunbank.com.tw"
HOME_PATH = "/indexMobile.jsp"
LOGIN_INIT_PATH = "/fco08/fco08001/home/initData.json"
AES_DATA_PATH = "/sys/loadAesData.do"
E2E_DATA_PATH = "/sys/loadE2EData.do"
LOGIN_CHECK_PATH = "/fco08/fco08001/home/FCO08001_LoginCheck.do"
ACCOUNT_OVERVIEW_PATH = "/fms01/fms01029/home/initData.json"
CREDIT_CARD_DETAIL_PATH = "/fcm01/fcm01003/home/detail/processDetail.json"
CREDIT_CARD_OVERVIEW_PATH = "/fcm01/fcm01010/home/initData.json"

PATHS = frozenset(
    {HOME_PATH, LOGIN_INIT_PATH, AES_DATA_PATH, E2E_DATA_PATH, LOGIN_CHECK_PATH, ACCOUNT_OVERVIEW_PATH, CREDIT_CARD_DETAIL_PATH, CREDIT_CARD_OVERVIEW_PATH}
)
USER_AGENT = "Mozilla/5.0 AppleWebKit/537.36 Chrome/147 Safari/537.36"
TIMEOUT = (10, 30)
MAX_RESPONSE_BYTES = 2_000_000
PROTOCOL_REV = 1
DUPLICATE_LOGIN_CODE = "9017"
NO_DATA_CODE = "3018"

# transport(method, url, headers, body_bytes|None, cookies dict) -> (status, headers, body, set_cookies dict)
Transport = Callable[[str, str, dict[str, str], bytes | None, dict[str, str]], tuple[int, dict[str, str], bytes, dict[str, str]]]


def available() -> bool:
    return _CRYPTO_OK


class EsunError(Exception):
    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(f"[{code}] {message}" if message else code)
        self.code = code
        self.detail = message

    @property
    def is_protocol(self) -> bool:
        return self.code.startswith("HTTP_") or self.code in ("BAD_JSON", "BAD_SHAPE", "TOO_LARGE", "TRANSPORT", "NOT_JSON", "NO_SESSION")


class EsunConfirmRequired(EsunError):
    """別處已登入（9017）：要使用者確認才重送（會把那邊踢掉）。"""

    def __init__(self) -> None:
        super().__init__("CONFIRM_REQUIRED", "duplicate-login")
        self.kind = "duplicate-login"


# --------------------------------------------------------------------------
# 加密（純函式）
# --------------------------------------------------------------------------


def encrypt_username(username: str, key_b64: str, iv_b64: str, factory: str) -> str:
    if not _CRYPTO_OK:
        raise EsunError("NO_CRYPTO", "需要安裝 cryptography 套件")
    key = base64.b64decode(key_b64)
    iv = base64.b64decode(iv_b64)
    padder = padding.PKCS7(128).padder()
    data = padder.update(username.encode("utf-8")) + padder.finalize()
    enc = Cipher(algorithms.AES(key), modes.CBC(iv)).encryptor()
    return base64.b64encode(enc.update(data) + enc.finalize()).decode("ascii") + f"__{factory}"


def encrypt_password(password: str, timefactor: str, public_key_pem: str) -> str:
    if not _CRYPTO_OK:
        raise EsunError("NO_CRYPTO", "需要安裝 cryptography 套件")
    pem = public_key_pem.strip()
    if "-----BEGIN" not in pem:
        pem = "-----BEGIN PUBLIC KEY-----\n" + pem + "\n-----END PUBLIC KEY-----"
    key = serialization.load_pem_public_key(pem.encode("ascii"))
    encrypted = key.encrypt((password + timefactor).encode("utf-8"), apadding.PKCS1v15())
    return f"{len(password)},{base64.b64encode(encrypted).decode('ascii')}"


# --------------------------------------------------------------------------
# 傳輸
# --------------------------------------------------------------------------


def _requests_transport(method: str, url: str, headers: dict[str, str], body: bytes | None, cookies: dict[str, str]):
    import requests

    try:
        res = requests.request(method, url, headers=headers, data=body, cookies=cookies, timeout=TIMEOUT, allow_redirects=True, stream=True)
    except requests.RequestException as exc:
        raise EsunError("TRANSPORT", "連不上玉山網銀") from exc
    try:
        content = res.raw.read(MAX_RESPONSE_BYTES + 1, decode_content=True)
        if len(content) > MAX_RESPONSE_BYTES:
            raise EsunError("TOO_LARGE", "回應過大")
        # 含轉址過程中所有 Set-Cookie
        jar: dict[str, str] = {}
        for r in list(res.history) + [res]:
            for c in r.cookies:
                jar[c.name] = c.value
        return res.status_code, {k.lower(): v for k, v in res.headers.items()}, content, jar
    finally:
        res.close()


def _s(value: Any) -> str:
    return value if isinstance(value, str) else ("" if value is None else str(value))


class EsunSession:
    """一次登入的生命週期。cookie 只活在記憶體。"""

    def __init__(self, transport: Transport | None = None, clock: Callable[[], float] | None = None) -> None:
        self._transport = transport or _requests_transport
        self._clock = clock or time.time
        self.cookies: dict[str, str] = {}
        self.txn_dup_token = ""
        self.logged_in = False
        self.login_attempts = 0
        self.max_login_attempts = 2  # 1 次 + 使用者確認重複登入後的 1 次

    # ---------- HTTP ----------

    def _request(self, method: str, path: str, body: bytes | None = None, extra_headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
        if path not in PATHS:
            raise EsunError("FORBIDDEN_PATH", f"{path} 不在白名單")
        headers = {"user-agent": USER_AGENT, "accept-language": "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7", **(extra_headers or {})}
        status, res_headers, content, set_cookies = self._transport(method, ORIGIN + path, headers, body, dict(self.cookies))
        for k, v in set_cookies.items():
            if v:
                self.cookies[k] = v
            else:
                self.cookies.pop(k, None)
        tok = res_headers.get("txnduptoken")
        if tok:
            self.txn_dup_token = tok
        if status != 200:
            raise EsunError(f"HTTP_{status}", "玉山網銀請求失敗")
        return status, res_headers, content

    def _json_headers(self) -> dict[str, str]:
        return {
            "accept": "application/json, text/javascript, */*; q=0.01",
            "content-type": "application/json",
            "referer": ORIGIN + HOME_PATH,
            "txnduptoken": self.txn_dup_token,
            "x-requested-with": "XMLHttpRequest",
        }

    def _parse_envelope(self, res_headers: dict[str, str], content: bytes, path: str) -> dict[str, Any]:
        ctype = res_headers.get("content-type", "")
        if "json" not in ctype.lower():
            # 沒登入或 session 掉了會被導到登入頁（HTML）
            raise EsunError("NOT_JSON", f"{path} 回的不是 JSON（可能已登出）")
        try:
            data = json.loads(content.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise EsunError("BAD_JSON", "玉山回應不是 JSON") from exc
        if not isinstance(data, dict):
            raise EsunError("BAD_SHAPE", "玉山回應形狀不符")
        return data

    def _get_json(self, path: str) -> dict[str, Any]:
        _, h, c = self._request("GET", path, None, self._json_headers())
        env = self._parse_envelope(h, c, path)
        self._assert_ok(env, path)
        rs = env.get("rsData")
        return rs if isinstance(rs, dict) else {}

    def _post_envelope(self, path: str, rq_data: dict[str, Any] | None) -> dict[str, Any]:
        body = json.dumps({"clientTime": int(self._clock() * 1000), "rqData": rq_data}, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        _, h, c = self._request("POST", path, body, self._json_headers())
        return self._parse_envelope(h, c, path)

    def _post_json(self, path: str, rq_data: dict[str, Any] | None) -> dict[str, Any]:
        env = self._post_envelope(path, rq_data)
        code = _s((env.get("rsStatus") or {}).get("code")) if isinstance(env.get("rsStatus"), dict) else ""
        if code == NO_DATA_CODE:
            return {}
        self._assert_ok(env, path)
        rs = env.get("rsData")
        return rs if isinstance(rs, dict) else {}

    @staticmethod
    def _status(env: dict[str, Any]) -> tuple[str, str]:
        st = env.get("rsStatus")
        if not isinstance(st, dict):
            return "", ""
        return _s(st.get("code")), _s(st.get("message"))

    def _assert_ok(self, env: dict[str, Any], path: str) -> None:
        code, message = self._status(env)
        if code and code != "0000":
            raise EsunError(code, message or f"玉山回報 {code}（{path}）")

    # ---------- 登入 ----------

    def login(self, user_id: str, account: str, password: str, *, confirm_duplicate: bool = False) -> None:
        if self.login_attempts >= self.max_login_attempts:
            raise EsunError("LOGIN_ATTEMPTS", "登入次數已達上限，未再送出")
        self.login_attempts += 1
        self._request("GET", HOME_PATH)
        init = self._post_json(LOGIN_INIT_PATH, {})
        aes = self._get_json(AES_DATA_PATH)
        e2e = self._get_json(E2E_DATA_PATH)
        for field, src in (("publickey", aes), ("iv", aes), ("factory", aes), ("publickey", e2e), ("timefactor", e2e)):
            if not _s(src.get(field)):
                raise EsunError("BAD_SHAPE", "玉山登入沒有回傳預期的加密參數")
        payload: dict[str, Any] = {
            "custid": user_id.upper(),
            "name": encrypt_username(account, aes["publickey"], aes["iv"], aes["factory"]),
            "pxsswd": encrypt_password(password, e2e["timefactor"], e2e["publickey"]),
            "magicNumber": "",
            "loginType": "GENERAL",
            "srcChannel": "MB",
            "targetTaskId": init.get("txn") or None,
        }
        if confirm_duplicate:
            payload["duplicateLogin"] = "Y"
        env = self._post_envelope(LOGIN_CHECK_PATH, payload)
        code, message = self._status(env)
        if code == DUPLICATE_LOGIN_CODE and not confirm_duplicate:
            raise EsunConfirmRequired()
        if code and code != "0000":
            raise EsunError(code, message or "玉山登入失敗")
        rs = env.get("rsData") if isinstance(env.get("rsData"), dict) else {}
        if not rs.get("targetTaskId") and not self.cookies:
            raise EsunError("NO_SESSION", "玉山登入沒有建立 session")
        self.logged_in = True

    # ---------- 唯讀查詢 ----------

    def account_overview(self) -> dict[str, Any]:
        return self._post_json(ACCOUNT_OVERVIEW_PATH, {})

    def credit_card_detail(self) -> dict[str, Any]:
        return self._post_json(CREDIT_CARD_DETAIL_PATH, {"detailCategoryId": "03"})

    def credit_card_overview(self) -> dict[str, Any]:
        return self._post_json(CREDIT_CARD_OVERVIEW_PATH, {})
