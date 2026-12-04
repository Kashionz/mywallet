# build context 是 **repo 根目錄**，不是 cloud/ ——
#   cloud/selfhost/compose.yaml 的 build.context 指向 repo 根，由 scripts/selfhost.py up 建置
#
# 因為雲端要跟本機共用 portfolio.py / fees.py / brokers.py，而且前端也在這裡
# 建置。所有 COPY 的來源路徑都相對 repo 根，所以 cloud/ 底下的東西要寫
# `cloud/` 前綴。
#
# 機密由 repo 根的 .dockerignore 擋在 context 之外 —— .gitignore 擋不住 Docker。

# ── 前端 ────────────────────────────────────────────────────────────────
#
# **在容器裡建，不要 COPY 本機的 dist/。** COPY 的話會有「部署到幾週前建的
# 舊畫面」這種靜默錯誤：畫面看起來正常，只是不是你現在的程式碼，而且沒有
# 任何東西會告訴你。在這裡建就保證映像裡的前端與這次 commit 的原始碼一致。
#
# `npm run build` 是 `tsc --noEmit && vite build`，所以型別錯誤會擋下部署。
FROM node:22-slim AS ui

WORKDIR /ui

# .npmrc 一起帶：這台開發機的系統環境變數設了 NODE_ENV=production，
# 會讓 npm 略過 devDependencies（vite、typescript 全沒了）。那份設定檔用
# include=dev 蓋掉它，容器裡帶著也無害。
COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build

# ── 服務 ────────────────────────────────────────────────────────────────
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /srv

COPY cloud/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY cloud/app ./app

# 跟本機共用的計算邏輯。清單必須明列，而且是 COPY 不是複製貼上 ——
# 分岔了不會有人發現。
#
# 它們是純函式、不碰券商 SDK、也不在 import 時做檔案 I/O，所以可以直接搬。
# backend/ 不是 package（本機靠 cwd 進 sys.path），所以這裡用 PYTHONPATH 讓
# `import portfolio` 在雲端也成立，而不必去動本機的 import 結構。
#
# 有人給 portfolio.py 加一行 `import market_data`，這個容器會在啟動時炸，而本
# 機測試照樣全綠（本機 sys.path 什麼都找得到）—— cloud/test_snapshot.py 的
# import 白名單斷言就是為了在本機提前抓到這件事。
COPY backend/portfolio.py backend/fees.py backend/brokers.py backend/trade_logic.py backend/fx_logic.py backend/liability_logic.py backend/dividend_logic.py backend/expense_logic.py backend/income_logic.py backend/recurring_expense_logic.py backend/ai_analysis.py backend/remote_sync_contract.py backend/profile_logic.py /srv/shared/
ENV PYTHONPATH=/srv/shared

# 前端。main.py 會把它掛在 /，所以同源之後 CORS 可以整個關掉。
COPY --from=ui /ui/dist ./dist

# 不用 root 跑
RUN useradd --create-home --uid 10001 mywallet
USER mywallet

EXPOSE 8080

# --proxy-headers：前面的反向代理（Tailscale Serve）做 TLS 終結，沒有它 authlib 產生的
# redirect_uri 會變成 http，跟 Google Console 登記的對不起來。
CMD ["uvicorn", "app.main:app", \
     "--host", "0.0.0.0", "--port", "8080", \
     "--proxy-headers", "--forwarded-allow-ips", "*"]
