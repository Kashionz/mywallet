"""往外送之前遮掉會洩漏身分的字串。

`/api/status` 與券商狀態訊息都會顯示在畫面上，也可能出現在截圖、log 或被別的
程式讀到。身分證字號、金鑰原值一律不出後端 —— 前端要改就讓使用者重新輸入，
留空則沿用已存的值（`routers/providers.py` 的登入端點就是這樣接的）。
"""

from __future__ import annotations

import re

# 身分證字號與居留證號：一個英文字母，第二碼是數字（新式）或 A–D（舊式居留證），
# 後面 8 碼數字。前後不能黏著其他英數字，免得誤傷路徑裡的長串編號。
_TW_ID = re.compile(r"(?<![A-Za-z0-9])[A-Za-z][0-9A-Da-d]\d{8}(?![0-9])")


def mask_key(value: str) -> str:
    """API 金鑰：頭尾各留四碼。"""
    if not value:
        return ""
    if len(value) <= 8:
        return value[:2] + "…"
    return f"{value[:4]}…{value[-4:]}"


def mask_id(value: str) -> str:
    """身分證字號／登入 ID：`A123456789` → `A1******89`。四碼以內整段遮掉。"""
    value = value.strip()
    if len(value) <= 4:
        return "*" * len(value)
    return value[:2] + "*" * (len(value) - 4) + value[-2:]


def mask_path(path: str, *secrets: str) -> str:
    """遮掉路徑裡的身分證字號（與 `secrets` 裡的帳號），其餘原樣保留。

    富邦憑證的慣例位置是 `C:\\CAFubon\\<身分證字號>\\<身分證字號>.pfx`，
    只遮帳號欄位不夠。資料夾結構與副檔名留著，使用者才看得出指到哪個檔。
    """
    if not path:
        return ""
    out = path
    for secret in secrets:
        secret = secret.strip()
        # 太短的字串拿去替換會把路徑其他地方一起遮掉
        if len(secret) >= 5:
            masked = mask_id(secret)
            out = re.sub(re.escape(secret), lambda _m: masked, out, flags=re.IGNORECASE)
    return _TW_ID.sub(lambda m: mask_id(m.group(0)), out)
