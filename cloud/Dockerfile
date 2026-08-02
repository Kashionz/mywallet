# build context 是 **repo 根目錄**，不是 cloud/ ——
#   fly deploy --config cloud/fly.toml .        （在 repo 根執行）
#
# 因為雲端要跟本機共用 portfolio.py / fees.py / brokers.py。所有 COPY 的來源
# 路徑都相對 repo 根，所以 cloud/ 底下的東西要寫 `cloud/` 前綴。
#
# 機密由 repo 根的 .dockerignore 擋在 context 之外 —— .gitignore 擋不住 Docker。

FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /srv

COPY cloud/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY cloud/app ./app

# 跟本機共用的計算邏輯。**只有這三個檔案**，而且是 COPY 不是複製貼上 ——
# 分岔了不會有人發現。
#
# 它們是純函式、不碰券商 SDK、也不在 import 時做檔案 I/O，所以可以直接搬。
# backend/ 不是 package（本機靠 cwd 進 sys.path），所以這裡用 PYTHONPATH 讓
# `import portfolio` 在雲端也成立，而不必去動本機的 import 結構。
#
# 有人給 portfolio.py 加一行 `import market_data`，這個容器會在啟動時炸，而本
# 機測試照樣全綠（本機 sys.path 什麼都找得到）—— cloud/test_snapshot.py 的
# import 白名單斷言就是為了在本機提前抓到這件事。
COPY backend/portfolio.py backend/fees.py backend/brokers.py /srv/shared/
ENV PYTHONPATH=/srv/shared

# 不用 root 跑
RUN useradd --create-home --uid 10001 mywallet
USER mywallet

EXPOSE 8080

# --proxy-headers：Fly.io 在前面做 TLS 終結，沒有它 authlib 產生的
# redirect_uri 會變成 http，跟 Google Console 登記的對不起來。
CMD ["uvicorn", "app.main:app", \
     "--host", "0.0.0.0", "--port", "8080", \
     "--proxy-headers", "--forwarded-allow-ips", "*"]
