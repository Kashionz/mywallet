"""中國信託行動銀行（MobileFirst App API）的協定層。**只讀。**

移植自 TedLin1993/all-set-tw（MIT）的 `ctbc-mobile-api.ts`。逆向的私有協定：App 版本、
client secret、PIN 加密用的 RSA 公鑰都寫死在程式裡（來自公開的 Android 套件），
中信改版就會壞 —— 壞了要報錯，不能安靜回 0。

流程：`/oauth/token`（client_credentials）→ `/main/init`（裝置指紋）→ handshake →
`/twrbm-general/ot001/010` 登入 → 資源查詢 → `/ot002/010` 登出。每個資源請求都是
POST 同一個 endpoint，body 是一個 envelope（`resource` 欄位指定要哪支），header 帶
`checksum = sha256hex(body)`、`Bearer access_token`、滾動的 `x-auth-token`。

使用者代號與網銀密碼用 App 的 `makeEncryptPINClear`：XOR 混淆 → PBKDF2(SHA1, 1 輪)
導 AES-256 key → AES-CBC（IV 全零）→ RSA PKCS#1 v1.5 包 AES key。身分證字號**明文**
放在 `custId`（上游三家 App 型銀行都是這樣）。

跟上游的兩個刻意差異：
1. **重複登入／裝置確認不自動按「確定」。** 上游收到 `dupLoginCheckTimestamp` 或
   `deviceBindBlackListCheckTimestamp` 會自動帶時間戳重送（等於幫使用者按確認，
   可能把手機上的官方 App 踢掉）。這裡丟 `CtbcConfirmRequired`，由使用者在 UI 按
   「確認並繼續」後才帶 `confirm=True` 重送一次。
2. **deviceCode 由呼叫端持久化**，不是每次隨機 —— 每次都像一台新裝置會反覆觸發
   裝置綁定確認。

資源白名單只有登入／登出、活存總覽、信用卡帳單。沒有轉帳、沒有繳費。
不寫檔、不 log、不 import 本機其他模組。
"""

from __future__ import annotations

import hashlib
import json
import secrets
import time
import uuid
from typing import Any, Callable

try:
    from cryptography.hazmat.primitives import hashes, padding
    from cryptography.hazmat.primitives.asymmetric import padding as apadding
    from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicNumbers
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    _CRYPTO_OK = True
except Exception:  # noqa: BLE001
    _CRYPTO_OK = False

ORIGIN = "https://eb.ctbcbank.com/IMP"
HOST = "eb.ctbcbank.com"
APPLICATION = "EBMW_Adapter"
RESOURCE_ENDPOINT = f"{ORIGIN}/api/adapters/{APPLICATION}/resource/ebmwResource"
APP_VERSION = "5.2.26"
WEB_VERSION = "20260722182433427"
# MobileFirst 的 client credential，出自公開的 Android 套件（上游註解）
PUBLIC_CLIENT_TOKEN = "2ae74c0ad7a14739a2aab7340616d70e"
TIMEOUT = (10, 45)
MAX_RESPONSE_BYTES = 2_000_000
PROTOCOL_REV = 1

PIN_RSA_EXPONENT = int("9719", 16)
PIN_RSA_MODULUS = int(
    "DF63FFC2F35068BA9A964D234C3400E6394148BC69DF0DD8257340747AD73BF8514C76254F5BEA223BFF76B63840034518E0FA0A1E1905129EC69203A0873A63E5238FFE538DBEFBB64F9318C0BEEF75595DE991E004213B7FE9DA62229BDA1722B45ABAF906F26CF6D88B5BE8F18C26FCA630C6813B0D370E64E1C8D80A790F936C064A5620BFA2C6EE4B5BB962F7703A258028D53923866E43C98C36758262D6DE9D02DECFD74B211E3233924D499B864E1CA86DF012EAFFC9933A0CD2E011843B772E53C6435F78A60437E82D1677664221D01F59797D28771B2AE207EAB00E8500AA2A4FB61FF330B59FC5B699A241D9A44139CF876A74F0DE180107D7DF",
    16,
)

LOGIN_RESOURCE = "/twrbm-general/ot001/010"
LOGOUT_RESOURCE = "/twrbm-general/ot002/010"
DEPOSIT_OVERVIEW_RESOURCE = "/twrbm-deposit/qu001/010"
CREDIT_CARD_BILLS_RESOURCE = "/twrbm-card/qu002/010"

RESOURCES = frozenset({LOGIN_RESOURCE, LOGOUT_RESOURCE, DEPOSIT_OVERVIEW_RESOURCE, CREDIT_CARD_BILLS_RESOURCE})

# 中信回這些代碼代表要在官方 App 做驗證（裝置綁定／OTP）
VERIFICATION_CODES = frozenset({"0526", "2802", "2911", "4002", "4050", "9015", "9030"})

Transport = Callable[[str, dict[str, str], bytes], tuple[int, dict[str, str], bytes]]


def available() -> bool:
    return _CRYPTO_OK


class CtbcError(Exception):
    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(f"[{code}] {message}" if message else code)
        self.code = code
        self.detail = message

    @property
    def is_protocol(self) -> bool:
        return self.code.startswith("HTTP_") or self.code in ("BAD_JSON", "BAD_SHAPE", "TOO_LARGE", "REDIRECT", "TRANSPORT")


class CtbcVerificationRequired(CtbcError):
    """要到官方 App 完成裝置綁定／OTP，這裡做不到。"""


class CtbcConfirmRequired(CtbcError):
    """中信問「有另一個登入／新裝置，要繼續嗎？」—— 要使用者按過確認才重送。"""

    def __init__(self, kind: str, timestamp: str) -> None:
        super().__init__("CONFIRM_REQUIRED", kind)
        self.kind = kind  # "duplicate-login" | "device-bind"
        self.timestamp = timestamp


# --------------------------------------------------------------------------
# PIN 加密（可獨立測試）
# --------------------------------------------------------------------------


def _random_digits(n: int, rnd: Callable[[int], bytes]) -> str:
    return "".join(str(b % 10) for b in rnd(n))


def encrypt_pin(value: str, rnd: Callable[[int], bytes] | None = None) -> str:
    """App 5.2.26 的 `makeEncryptPINClear`。明文只活在這個函式裡。"""
    if not _CRYPTO_OK:
        raise CtbcError("NO_CRYPTO", "需要安裝 cryptography 套件")
    if not value:
        raise CtbcError("EMPTY_FIELD", "登入欄位不可空白")
    rnd = rnd or secrets.token_bytes
    xor_key = _random_digits(len(value), rnd)
    xor_text = "".join(chr(ord(c) ^ ord(k)) for c, k in zip(value, xor_key))
    clear_text = f"{len(value):02d}{xor_key}{xor_text}"
    password = _random_digits(10, rnd)
    salt = rnd(16)
    aes_key = hashlib.pbkdf2_hmac("sha1", password.encode("latin-1"), salt, 1, dklen=32)

    padder = padding.PKCS7(128).padder()
    data = padder.update(clear_text.encode("utf-8")) + padder.finalize()
    enc = Cipher(algorithms.AES(aes_key), modes.CBC(b"\x00" * 16)).encryptor()
    cipher_hex = (enc.update(data) + enc.finalize()).hex()

    public_key = RSAPublicNumbers(PIN_RSA_EXPONENT, PIN_RSA_MODULUS).public_key()
    wrapped = public_key.encrypt(aes_key, apadding.PKCS1v15())
    return f"{cipher_hex}|{wrapped.hex().rjust(512, '0')}"


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def dumps(obj: Any) -> bytes:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


# --------------------------------------------------------------------------
# 傳輸
# --------------------------------------------------------------------------


def _requests_transport(url: str, headers: dict[str, str], body: bytes) -> tuple[int, dict[str, str], bytes]:
    import requests

    try:
        res = requests.post(url, headers=headers, data=body, timeout=TIMEOUT, allow_redirects=False, stream=True)
    except requests.RequestException as exc:
        raise CtbcError("TRANSPORT", "連不上中信行動銀行") from exc
    try:
        if 300 <= res.status_code < 400:
            raise CtbcError("REDIRECT", "中信回了轉址，已中止")
        content = res.raw.read(MAX_RESPONSE_BYTES + 1, decode_content=True)
        if len(content) > MAX_RESPONSE_BYTES:
            raise CtbcError("TOO_LARGE", "回應過大")
        return res.status_code, {k.lower(): v for k, v in res.headers.items()}, content
    finally:
        res.close()


def _s(value: Any) -> str:
    return value if isinstance(value, str) else ("" if value is None else str(value))


def _rec(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


class CtbcSession:
    """一次登入到登出的生命週期。`device_code` 由呼叫端提供並持久化。"""

    def __init__(
        self,
        device_code: str,
        transport: Transport | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.device_code = device_code
        self.device_ixd = device_code.replace("-", "")
        self._transport = transport or _requests_transport
        self._clock = clock or time.time
        self.client_no = str(int(self._clock() * 1000))
        self.access_token = ""
        self.x_auth_token = ""
        self.transaction_token = "mfpInit"
        self.seed = ""
        self.logged_in = False
        self.login_attempts = 0
        self.max_login_attempts = 2  # 1 次登入 + 使用者確認後的 1 次重送

    # ---------- HTTP ----------

    def _post(self, url: str, body: bytes, headers: dict[str, str]) -> dict[str, Any]:
        assert url.startswith(ORIGIN + "/")
        status, res_headers, content = self._transport(url, headers, body)
        if status != 200:
            raise CtbcError(f"HTTP_{status}", "中信行動銀行請求失敗")
        try:
            data = json.loads(content.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise CtbcError("BAD_JSON", "中信回應不是 JSON") from exc
        if not isinstance(data, dict):
            raise CtbcError("BAD_SHAPE", "中信回應形狀不符")
        nxt = res_headers.get("x-auth-token")
        if nxt:
            self.x_auth_token = nxt
        return data

    def _base_headers(self) -> dict[str, str]:
        return {"Accept": "application/json", "Content-Type": "application/json", "Authorization": f"Bearer {self.access_token}"}

    def _envelope(self, rq_data: dict[str, Any], resource: str | None = None) -> dict[str, Any]:
        out: dict[str, Any] = {
            "deviceIxd": self.device_ixd,
            "trackingIxd": str(uuid.uuid4()),
            "txnIxd": "",
            "model": "Google Pixel 8",
            "platform": "Android",
            "version": "15",
            "network": "wifi",
            "appVer": APP_VERSION,
            "clientNo": self.client_no,
            "clientTime": str(int(self._clock() * 1000)),
            "locale": "zh_TW",
            "fromSys": "0",
            "seed": self.seed,
            "deviceToken": "",
            "buildDisplay": "AP3A.241005.015",
            "rqData": rq_data,
            "webVer": WEB_VERSION,
        }
        if resource:
            out["resource"] = resource
        if self.transaction_token != "mfpInit":
            out["token"] = self.transaction_token
        return out

    def _post_resource(self, body: dict[str, Any], headers: dict[str, str]) -> dict[str, Any]:
        raw = dumps(body)
        return self._post(RESOURCE_ENDPOINT, raw, {**self._base_headers(), "checksum": sha256_hex(raw), "deviceCode": self.device_code, **headers})

    def _update_session(self, res: dict[str, Any]) -> None:
        tok = _s(res.get("token"))
        if tok:
            self.transaction_token = tok
        seed = _s(_rec(res.get("rsData")).get("seed"))
        if seed:
            self.seed = seed

    # ---------- 生命週期 ----------

    def bootstrap(self) -> None:
        url = (
            f"{ORIGIN}/oauth/token?grant_type=client_credentials&scope=PUBLIC"
            f"&client_id={APPLICATION}&client_secret={PUBLIC_CLIENT_TOKEN}"
        )
        tok = self._post(url, b"", {"Content-Type": "application/x-www-form-urlencoded"})
        self.access_token = _s(tok.get("access_token"))
        if not self.access_token:
            raise CtbcError("INIT", "中信行動銀行服務初始化失敗")
        init = self._post(
            f"{ORIGIN}/main/init",
            dumps(
                {
                    "application": APPLICATION,
                    "deviceCode": self.device_code,
                    "deviceManufacturer": "Google",
                    "deviceModel": "Pixel 8",
                    "devicePlatform": "Android",
                    "deviceVersion": "15",
                    "pclientTime": int(self._clock() * 1000),
                    "randomNumber": "",
                    "clientPubk": "",
                }
            ),
            self._base_headers(),
        )
        if _s(init.get("statusCode")) != "0000":
            raise CtbcError("INIT", "中信行動銀行服務初始化失敗")
        hs = self._post_resource(self._envelope({}), {"X-Request-Type": "handshakewb"})
        if hs.get("success") is not True:
            raise CtbcError("HANDSHAKE", "中信行動銀行安全連線失敗")
        self._update_session(hs)

    def login(self, user_id: str, account: str, password: str, *, confirm: dict[str, str] | None = None) -> None:
        """`confirm`：使用者按過確認後，帶上一次回應給的時間戳重送（`{"kind": ..., "timestamp": ...}`）。"""
        if self.login_attempts >= self.max_login_attempts:
            raise CtbcError("LOGIN_ATTEMPTS", "登入次數已達上限，未再送出")
        self.login_attempts += 1
        req: dict[str, Any] = {
            "loginType": "PW",
            "custId": user_id,
            "uniNo": "",
            "bankIdNo": "",
            "cardIdNo": "",
            "isMvpApp": False,
            "isCoverApp": False,
            "custSeqFIDO": "",
            "deviceBindBlackList": "Y",
            "userId": encrypt_pin(account),
            "pin": encrypt_pin(password),
        }
        if confirm:
            key = "deviceBindBlackListCheckTimestamp" if confirm.get("kind") == "device-bind" else "dupLoginCheckTimestamp"
            req[key] = confirm.get("timestamp", "")
        res = self.resource(LOGIN_RESOURCE, req)
        data = _rec(res.get("rsData"))
        device_ts = _s(data.get("deviceBindBlackListCheckTimestamp")).strip()
        dup_ts = _s(data.get("dupLoginCheckTimestamp")).strip()
        if device_ts and not (confirm and confirm.get("kind") == "device-bind"):
            raise CtbcConfirmRequired("device-bind", device_ts)
        if dup_ts and not (confirm and confirm.get("kind") == "duplicate-login"):
            raise CtbcConfirmRequired("duplicate-login", dup_ts)
        if data.get("needBindDevice") is True or device_ts or dup_ts or _has_verification_flag(data):
            raise CtbcVerificationRequired("VERIFY", "中信要求裝置綁定或一次性密碼確認，請先到官方 App 完成驗證")
        self.logged_in = True

    def logout(self) -> None:
        if not self.logged_in:
            return
        try:
            self.resource(LOGOUT_RESOURCE, {})
        except CtbcError:
            pass  # best effort
        finally:
            self.logged_in = False

    def resource(self, resource: str, rq_data: dict[str, Any]) -> dict[str, Any]:
        if resource not in RESOURCES:
            raise CtbcError("FORBIDDEN_RESOURCE", f"{resource} 不在白名單")
        headers: dict[str, str] = {}
        if self.transaction_token == "mfpInit":
            headers["X-Requested-With"] = "MFPInit"
        if not self.logged_in:
            headers["X-Request-Type"] = "preLogin"
        if self.x_auth_token:
            headers["x-auth-token"] = self.x_auth_token
        res = self._post_resource(self._envelope(rq_data, resource), headers)
        self._update_session(res)
        self._assert_success(res, resource)
        return res

    def deposit_overview(self) -> dict[str, Any]:
        return self.resource(DEPOSIT_OVERVIEW_RESOURCE, {})

    def credit_card_bills(self) -> dict[str, Any]:
        return self.resource(CREDIT_CARD_BILLS_RESOURCE, {})

    # ---------- 錯誤判定 ----------

    def _assert_success(self, res: dict[str, Any], resource: str) -> None:
        is_login = resource == LOGIN_RESOURCE
        code = _s(res.get("code"))
        status = _s(res.get("statusCode"))
        system = _s(res.get("sys") or res.get("systemId"))
        if not is_login and (code == "8888" or (system == "ESB" and code == "9201")):
            return
        failed = (code and code != "0000") or (status and status != "0000") or res.get("success") is False
        if not failed:
            return
        if (code or status) in VERIFICATION_CODES or _has_verification_flag(_rec(res.get("rsData"))):
            raise CtbcVerificationRequired(code or status or "VERIFY", "中信登入需要重新驗證，請先到官方 App 完成驗證")
        msg = _s(res.get("message") or res.get("msg") or _rec(res.get("rsData")).get("message"))
        raise CtbcError(code or status or "FAILED", msg[:120] if msg else "中信回報失敗")


def _has_verification_flag(data: dict[str, Any]) -> bool:
    import re

    for key, value in data.items():
        k = str(key)
        if not (
            re.search(r"^(?:need|require|required|pending|challenge).*(?:otp|verify|verification|binddevice|twostage)", k, re.I)
            or re.search(r"(?:otp|verify|verification|binddevice|twostage).*(?:required|pending|challenge)$", k, re.I)
        ):
            continue
        if value is True or value == 1 or re.match(r"^(?:y|yes|required|pending|true|1)$", _s(value).strip(), re.I):
            return True
    return False
