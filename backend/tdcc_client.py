"""集保 e 存摺（TDCC ePassbook）行動 App API 的協定層。**只讀。**

移植自 TedLin1993/all-set-tw（MIT）的 `tdcc-epassbook-client.ts`。這是逆向的私有
協定：App 版本、apiVer、User-Agent 都寫死，集保一改版就會壞 —— 壞的時候要
**報錯**（`TdccError`），不能安靜回 0。

加密只是混淆，沒有伺服器發的秘密：
- 只有 userID／loginCode／otp 三個欄位用 AES-256-CBC 加密。金鑰由
  `base64(ts + APP_INFO + devType)` 前後交錯取 32 個字元；IV 是 ASCII 的 "0"×16
  （0x30，**不是**全零位元組）；PKCS#7 padding。
- header 的 `sequence = base64(ts)`，`signature = base64(sha256(requestBody 的 JSON))`，
  body 為空時簽 ts。JSON 序列化要跟 JS 的 `JSON.stringify` 一致（無空白、非 ASCII
  不轉義、欄位順序不變），簽章和送出用**同一份 bytes**。
- 每個回應的 `responseHeader.tokenID` 有值就更新，之後的請求帶它。

端點是白名單，只開登入／驗證與兩支唯讀查詢（TR001 持倉、TSP006 交割戶餘額）。
沒有 TSP007（明細）、TR002（異動）、TR087（走勢：它的 richUrl query 本身就是憑證）。
寄 OTP（AU013／AU014）**只能由使用者按鈕觸發**，呼叫端要帶 `user_triggered=True`。

這個模組不寫檔、不 log、不 import 本機其他模組（方便單獨測試）。
`cryptography` 是 guarded import：沒裝時 `available()` 回 False，其他功能照常。
"""

from __future__ import annotations

import base64
import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Callable

try:
    from cryptography.hazmat.primitives import padding
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    _CRYPTO_OK = True
except Exception:  # noqa: BLE001 — 套件沒裝
    _CRYPTO_OK = False

BASE_URL = "https://epassbooksys.tdcc.com.tw/MPSBKV2/rest/"
HOST = "epassbooksys.tdcc.com.tw"
PATH_PREFIX = "/MPSBKV2/rest/"
APP_INFO = "tw.com.tdcc.epassbook:3.3.8"
API_VER = "20250220"
DEFAULT_LAST_UPDATE = "19000101000000"
AES_IV = b"0" * 16
USER_AGENT = "okhttp/4.9.3"
MAX_RESPONSE_BYTES = 1_000_000
TIMEOUT = (5, 15)

# 協定修訂號：改了端點／欄位就 +1。session 層用它解除「協定壞掉」的熔斷。
PROTOCOL_REV = 2

# 白名單 —— 這裡沒有的端點連組 URL 都不行
ENDPOINTS = frozenset({"CM001", "AU001", "AU013", "AU014", "AU015", "TR001", "tsp/TSP006"})
OTP_SEND_ENDPOINTS = frozenset({"AU013", "AU014"})

# 需要裝置驗證（走 OTP）
DEVICE_VERIFICATION_CODES = frozenset({"C9999", "D0005"})
# 存著的 tokenId 已死，不是帳密錯。D9993／D9998 字面是「操作錯誤，請稍後再試」，
# 但集保 App 3.3.8 改版後舊 token 一律回這兩個碼，稍後再試也不會好（上游 all-set-tw #201）。
SESSION_EXPIRED_CODES = frozenset({"D0006", "D0007", "A0001", "A0002", "T8000", "D9993", "D9998"})
# OTP 過期
OTP_EXPIRED_CODES = frozenset({"V0017"})

Transport = Callable[[str, dict[str, str], bytes], tuple[int, bytes]]


def available() -> bool:
    return _CRYPTO_OK


class TdccError(Exception):
    """集保回了非 0000 的 returnCode，或 HTTP／協定層出錯。`code` 給熔斷分類用。"""

    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(f"[{code}] {message}" if message else code)
        self.code = code
        self.detail = message

    @property
    def needs_device_verification(self) -> bool:
        return self.code in DEVICE_VERIFICATION_CODES

    @property
    def session_expired(self) -> bool:
        return self.code in SESSION_EXPIRED_CODES

    @property
    def otp_expired(self) -> bool:
        return self.code in OTP_EXPIRED_CODES

    @property
    def is_transient(self) -> bool:
        """集保忙碌、維護、限流或網路斷線：稍後再試就會好，不能當成協定改版。"""
        if self.code in ("NETWORK_TIMEOUT", "NETWORK_ERROR", "HTTP_429"):
            return True
        return self.code.startswith("HTTP_5")

    @property
    def is_protocol(self) -> bool:
        if self.is_transient:
            return False
        return self.code.startswith("HTTP_") or self.code in ("BAD_JSON", "BAD_SHAPE", "TOO_LARGE", "REDIRECT")


# --------------------------------------------------------------------------
# 加密（純函式，可對 golden vector）
# --------------------------------------------------------------------------


def timestamp(now: datetime | None = None) -> str:
    d = now or datetime.now(timezone.utc)
    return d.strftime("%Y%m%dT%H%M%S") + f"{d.microsecond // 1000:03d}Z"


def derive_key(ts: str, dev_type: str) -> str:
    encoded = base64.b64encode((ts + APP_INFO + dev_type).encode("utf-8")).decode("ascii")
    chars = list(encoded)
    out: list[str] = []
    for index in range(len(chars)):
        source = index - index // 2 if index % 2 == 0 else len(chars) - 1 - index // 2
        out.append(chars[source] if 0 <= source < len(chars) else "")
        if len(out) == 32:
            break
    key = "".join(out)
    return "*" * (32 - len(key)) + key if len(key) < 32 else key


def aes_encrypt(key: str, plaintext: str) -> str:
    if not _CRYPTO_OK:
        raise TdccError("NO_CRYPTO", "需要安裝 cryptography 套件")
    padder = padding.PKCS7(128).padder()
    data = padder.update(plaintext.encode("utf-8")) + padder.finalize()
    enc = Cipher(algorithms.AES(key.encode("utf-8")), modes.CBC(AES_IV)).encryptor()
    return base64.b64encode(enc.update(data) + enc.finalize()).decode("ascii")


def signature(data: bytes) -> str:
    return base64.b64encode(hashlib.sha256(data).digest()).decode("ascii")


def sequence(ts: str) -> str:
    return base64.b64encode(ts.encode("ascii")).decode("ascii")


def dumps(obj: Any) -> bytes:
    """跟 JS `JSON.stringify` 一致：無空白、非 ASCII 原樣、順序保留。"""
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


# --------------------------------------------------------------------------
# 傳輸
# --------------------------------------------------------------------------


def _requests_transport(url: str, headers: dict[str, str], body: bytes) -> tuple[int, bytes]:
    import requests

    try:
        res = requests.post(url, headers=headers, data=body, timeout=TIMEOUT, allow_redirects=False, stream=True)
        try:
            if 300 <= res.status_code < 400:
                raise TdccError("REDIRECT", "集保回了轉址，已中止")
            length = res.headers.get("Content-Length")
            if length and int(length) > MAX_RESPONSE_BYTES:
                raise TdccError("TOO_LARGE", "回應過大")
            content = res.raw.read(MAX_RESPONSE_BYTES + 1, decode_content=True)
            if len(content) > MAX_RESPONSE_BYTES:
                raise TdccError("TOO_LARGE", "回應過大")
            return res.status_code, content
        finally:
            res.close()
    except requests.exceptions.Timeout as exc:
        raise TdccError("NETWORK_TIMEOUT", "連線逾時") from exc
    except requests.exceptions.RequestException as exc:
        raise TdccError("NETWORK_ERROR", "連線失敗") from exc


class TdccClient:
    """一台「裝置」對集保的連線。裝置身分（devId／devType／devModel）由呼叫端持久化。"""

    def __init__(
        self,
        dev_id: str,
        dev_type: str = "Android:14",
        dev_model: str = "SM-G991B",
        token_id: str | None = None,
        transport: Transport | None = None,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.dev_id = dev_id
        self.dev_type = dev_type
        self.dev_model = dev_model
        self.token_id = token_id
        self._transport = transport or _requests_transport
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        # 傳輸層計數：一個 client 物件代表一次操作，AU001 最多 2 次（含 session 過期重登）
        self.login_attempts = 0
        self.max_login_attempts = 2

    # ---------- 封包 ----------

    def _post(
        self,
        endpoint: str,
        body: dict[str, Any],
        *,
        encrypt_fields: tuple[str, ...] = (),
        allowed_codes: frozenset[str] = frozenset(),
        user_triggered: bool = False,
    ) -> dict[str, Any]:
        if endpoint not in ENDPOINTS:
            raise TdccError("FORBIDDEN_ENDPOINT", f"{endpoint} 不在白名單")
        if endpoint in OTP_SEND_ENDPOINTS and not user_triggered:
            raise TdccError("OTP_NOT_USER_TRIGGERED", "寄送驗證碼只能由使用者操作觸發")
        if endpoint == "AU001":
            if self.login_attempts >= self.max_login_attempts:
                raise TdccError("LOGIN_ATTEMPTS", "登入次數已達上限，未再送出")
            self.login_attempts += 1

        ts = timestamp(self._clock())
        request_body: dict[str, Any] = dict(body)
        if encrypt_fields:
            key = derive_key(ts, self.dev_type)
            for field in encrypt_fields:
                if isinstance(request_body.get(field), str):
                    request_body[field] = aes_encrypt(key, request_body[field])

        body_bytes = dumps(request_body) if request_body else None
        sign_input = body_bytes if body_bytes is not None else ts.encode("ascii")
        header = {
            "appInfo": APP_INFO,
            "devID": self.dev_id,
            "devType": self.dev_type,
            "sequence": sequence(ts),
            "signature": signature(sign_input),
            "tokenID": self.token_id,
        }
        envelope = dumps({"requestHeader": header, "requestBody": request_body if request_body else {}})

        url = BASE_URL + endpoint
        assert url.startswith("https://" + HOST + PATH_PREFIX)
        status, content = self._transport(
            url,
            {
                "Content-Type": "application/json; charset=utf-8",
                "User-Agent": USER_AGENT,
                "Connection": "Keep-Alive",
                "Accept-Encoding": "gzip",
            },
            envelope,
        )
        if status != 200:
            raise TdccError(f"HTTP_{status}", "集保 e 存摺請求失敗")
        try:
            payload = json.loads(content.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise TdccError("BAD_JSON", "集保回應不是 JSON") from exc
        if not isinstance(payload, dict):
            raise TdccError("BAD_SHAPE", "集保回應形狀不符")

        rh = payload.get("responseHeader") or {}
        if isinstance(rh, dict) and rh.get("tokenID"):
            self.token_id = str(rh["tokenID"])
        code = str((rh or {}).get("returnCode") or "0000") if isinstance(rh, dict) else "0000"
        if code != "0000" and code not in allowed_codes:
            msg = str(rh.get("returnMsg") or "") if isinstance(rh, dict) else ""
            raise TdccError(code, msg or "集保 e 存摺錯誤")
        rb = payload.get("responseBody")
        out: dict[str, Any] = dict(rb) if isinstance(rb, dict) else {}
        out["_returnCode"] = code
        return out

    # ---------- 登入與驗證 ----------

    def initial_token(self) -> None:
        res = self._post("CM001", {})
        if res.get("tokenID"):
            self.token_id = str(res["tokenID"])

    def login(self, user_id: str, password: str) -> dict[str, Any]:
        res = self._post(
            "AU001",
            {
                "apiVer": API_VER,
                "devModel": self.dev_model,
                "loginCode": password,
                "loginType": "M",
                "networkType": "WIFI",
                "userID": user_id,
            },
            encrypt_fields=("userID", "loginCode"),
        )
        if isinstance(res.get("tokenID"), str):
            self.token_id = res["tokenID"]
        return res

    def request_email_otp(self, user_id: str, *, user_triggered: bool) -> dict[str, Any]:
        return self._post(
            "AU013",
            {"apiVer": API_VER, "applyType": "D", "birthday": "", "userID": user_id},
            encrypt_fields=("userID",),
            user_triggered=user_triggered,
        )

    def request_mobile_otp(self, user_id: str, *, user_triggered: bool) -> dict[str, Any]:
        return self._post(
            "AU014",
            {"applyType": "D", "birthday": "", "userID": user_id},
            encrypt_fields=("userID",),
            user_triggered=user_triggered,
        )

    def verify_otp(self, user_id: str, otp: str, channel: str = "email") -> dict[str, Any]:
        return self._post(
            "AU015",
            {
                "applyType": "D",
                "birthday": "",
                "otp": otp,
                "sendType": "MOBILE" if channel == "sms" else "EMAIL",
                "userID": user_id,
            },
            encrypt_fields=("userID", "otp"),
        )

    # ---------- 唯讀查詢 ----------

    def positions(self) -> dict[str, Any]:
        return self._post("TR001", {"lastUpdateTime": DEFAULT_LAST_UPDATE})

    def bank_balances(self) -> dict[str, Any]:
        return self._post("tsp/TSP006", {})
