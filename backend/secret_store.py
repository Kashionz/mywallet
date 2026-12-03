"""本機機密存放：Windows 用 DPAPI、macOS 用鑰匙圈。零新相依。

`config.ini` 是明文；券商那幾組憑證歷史上就放在那裡，靠 `.gitignore` 擋。
集保 e 存摺的裝置身分與登入 token 比 API key 更敏感（裝置一旦被信任就不再要
OTP），所以另開這個模組，不再往 config.ini 放。

- Windows：`CryptProtectData` 綁定目前的 Windows 使用者，密文存
  `<data>/secrets/<name>.dpapi`。換使用者或重灌就解不開 —— 這時集保要重做 OTP，
  但現金的綁定不受影響（綁定在 source_links.json，不在這裡）。
- macOS：`security -i` 從 stdin 下指令，值不會出現在 argv（`ps` 看不到）。
- 其他平台：`available()` 回 False，呼叫端要退回「不記住」模式。

只存 JSON 物件；不寫 log。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

import portfolio

SECRETS_DIR = portfolio.resolve_data_dir() / "secrets"
KEYCHAIN_ACCOUNT = "mywallet"
KEYCHAIN_SERVICE_PREFIX = "com.geai.mywallet."

_lock = threading.RLock()


class SecretStoreUnavailable(RuntimeError):
    """這個平台沒有可用的機密存放。"""


# --------------------------------------------------------------------------
# 後端：每個實作三個方法 put / get / delete，值都是 bytes
# --------------------------------------------------------------------------


class _DpapiBackend:
    def __init__(self) -> None:
        import ctypes
        import ctypes.wintypes as wt

        self._ct = ctypes
        self._wt = wt
        self._crypt32 = ctypes.windll.crypt32  # type: ignore[attr-defined]
        self._kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]

        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

        self._blob = DATA_BLOB

    def _to_blob(self, data: bytes):
        buf = self._ct.create_string_buffer(data, len(data))
        return self._blob(len(data), self._ct.cast(buf, self._ct.POINTER(self._ct.c_char)))

    def _from_blob(self, blob) -> bytes:
        try:
            return self._ct.string_at(blob.pbData, blob.cbData)
        finally:
            self._kernel32.LocalFree(blob.pbData)

    def _crypt(self, protect: bool, data: bytes, entropy: bytes) -> bytes:
        inp = self._to_blob(data)
        ent = self._to_blob(entropy)
        out = self._blob()
        fn = self._crypt32.CryptProtectData if protect else self._crypt32.CryptUnprotectData
        # CRYPTPROTECT_UI_FORBIDDEN = 0x01
        ok = fn(
            self._ct.byref(inp),
            None,
            self._ct.byref(ent),
            None,
            None,
            0x01,
            self._ct.byref(out),
        )
        if not ok:
            raise OSError(f"DPAPI {'protect' if protect else 'unprotect'} failed")
        return self._from_blob(out)

    def _path(self, name: str) -> Path:
        return SECRETS_DIR / f"{name}.dpapi"

    def put(self, name: str, data: bytes) -> None:
        SECRETS_DIR.mkdir(parents=True, exist_ok=True)
        blob = self._crypt(True, data, name.encode("utf-8"))
        tmp = self._path(name).with_suffix(".dpapi.tmp")
        tmp.write_bytes(blob)
        tmp.replace(self._path(name))

    def get(self, name: str) -> bytes | None:
        path = self._path(name)
        if not path.exists():
            return None
        try:
            return self._crypt(False, path.read_bytes(), name.encode("utf-8"))
        except OSError:
            return None  # 換了使用者／重灌：當成沒有

    def delete(self, name: str) -> None:
        try:
            self._path(name).unlink()
        except FileNotFoundError:
            pass


class _KeychainBackend:
    def _run(self, commands: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["security", "-i"],
            input=commands,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )

    @staticmethod
    def _q(value: str) -> str:
        return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'

    def put(self, name: str, data: bytes) -> None:
        svc = KEYCHAIN_SERVICE_PREFIX + name
        # -U：已存在就更新。值以 hex 傳，避開引號與非 ASCII 的轉義問題
        res = self._run(
            f"add-generic-password -U -a {self._q(KEYCHAIN_ACCOUNT)} -s {self._q(svc)} -X {data.hex()}\n"
        )
        if res.returncode != 0:
            raise OSError("keychain write failed")

    def get(self, name: str) -> bytes | None:
        svc = KEYCHAIN_SERVICE_PREFIX + name
        res = self._run(f"find-generic-password -a {self._q(KEYCHAIN_ACCOUNT)} -s {self._q(svc)} -w\n")
        if res.returncode != 0:
            return None
        raw = res.stdout.strip()
        if not raw:
            return None
        try:
            return bytes.fromhex(raw)
        except ValueError:
            return raw.encode("utf-8")

    def delete(self, name: str) -> None:
        svc = KEYCHAIN_SERVICE_PREFIX + name
        self._run(f"delete-generic-password -a {self._q(KEYCHAIN_ACCOUNT)} -s {self._q(svc)}\n")


class MemoryBackend:
    """測試用。CI 沒有 DPAPI 也沒有鑰匙圈。"""

    def __init__(self) -> None:
        self.items: dict[str, bytes] = {}

    def put(self, name: str, data: bytes) -> None:
        self.items[name] = data

    def get(self, name: str) -> bytes | None:
        return self.items.get(name)

    def delete(self, name: str) -> None:
        self.items.pop(name, None)


_backend: Any = None
_backend_resolved = False


def _resolve_backend() -> Any:
    global _backend, _backend_resolved
    if _backend_resolved:
        return _backend
    _backend_resolved = True
    if os.environ.get("MYWALLET_SECRET_STORE") == "memory":
        _backend = MemoryBackend()
    elif sys.platform == "win32":
        try:
            _backend = _DpapiBackend()
        except Exception:  # noqa: BLE001 — 沒有 crypt32（極少見）就當不可用
            _backend = None
    elif sys.platform == "darwin":
        _backend = _KeychainBackend()
    else:
        _backend = None
    return _backend


def use_backend(backend: Any) -> None:
    """測試或特殊部署用：直接指定後端。"""
    global _backend, _backend_resolved
    _backend = backend
    _backend_resolved = True


def available() -> bool:
    return _resolve_backend() is not None


_VALID_NAME = __import__("re").compile(r"^[A-Za-z0-9._-]+$")


def _check_name(name: str) -> str:
    if not isinstance(name, str) or not _VALID_NAME.fullmatch(name) or ".." in name:
        raise ValueError(f"不合法的機密名稱：{name!r}")
    return name


def put(name: str, value: dict[str, Any]) -> None:
    _check_name(name)
    backend = _resolve_backend()
    if backend is None:
        raise SecretStoreUnavailable("這個平台沒有可用的機密存放")
    with _lock:
        backend.put(name, json.dumps(value, ensure_ascii=False).encode("utf-8"))


def get(name: str) -> dict[str, Any] | None:
    _check_name(name)
    backend = _resolve_backend()
    if backend is None:
        return None
    with _lock:
        raw = backend.get(name)
    if not raw:
        return None
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) else None


def delete(name: str) -> None:
    _check_name(name)
    backend = _resolve_backend()
    if backend is None:
        return
    with _lock:
        backend.delete(name)
