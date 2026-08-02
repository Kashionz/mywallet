"""雲端服務的套件初始化。

這裡只做一件事：**確保共用模組（portfolio / fees / brokers）找得到。**

它們是本機 `backend/` 底下的檔案，雲端與本機用同一份、不是兩份複本。三種執行
環境的解析方式不一樣：

| 環境 | 怎麼找到 |
|---|---|
| 容器 | `Dockerfile` 的 `COPY ... /srv/shared` + `ENV PYTHONPATH=/srv/shared` |
| 測試 | `_testenv.py` 把 `backend/` 插進 `sys.path` |
| 本機 `uvicorn app.main:app` | **這裡** |

沒有這一段的話，README 寫的本機開發指令會直接 `ModuleNotFoundError`。

刻意先試 import 再退回 —— 容器裡 `PYTHONPATH` 已經有了就不會走到下面，而容器
裡也**沒有** `../backend` 這個目錄，所以萬一哪天 `Dockerfile` 的 COPY 被改壞，
這段退路也救不了它，仍然會大聲炸掉。這是刻意的：它是給開發用的便利，不是讓
部署問題安靜消失的地毯。
"""

from __future__ import annotations

try:  # 容器與測試環境會走這條
    import brokers  # noqa: F401
except ModuleNotFoundError:  # 本機直接跑 uvicorn 時
    import sys
    from pathlib import Path

    _backend = Path(__file__).resolve().parent.parent.parent / "backend"
    if _backend.is_dir() and str(_backend) not in sys.path:
        sys.path.insert(0, str(_backend))
