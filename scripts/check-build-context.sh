#!/usr/bin/env bash
#
# 驗證 `cloud/Dockerfile` 的 build context —— **用量的驗證，不要用讀的**。
#
# 為什麼需要這支：`.gitignore` 擋不住 Docker，那份 `.dockerignore` 是機密進入
# build context 的唯一防線。而 Docker 的忽略樣式**不會遞迴**（`.venv/` 只擋
# 根目錄那一層，要 `**/.venv/` 才擋得到 `cloud/.venv`）—— 這個坑踩過一次，
# 68.8MB 的 venv 整包進了 context，而「機密掃描沒掃到東西」只是因為 repo 裡
# 剛好沒有憑證檔，規則其實是壞的。
#
# 所以這裡做三件事，缺一不可：
#
#   1. 體積上限（預設 4096 KB）—— 抓「整包資料夾意外進來」。正常的原始碼約
#      2.5 MB（工作台重構後前端約 1.5 MB）；venv／node_modules 這類外洩是幾十 MB 起跳，
#      所以上限留一倍餘裕就好，不要為了原始碼長大而一直往上調
#   2. 禁入清單            —— 抓「單一機密檔意外進來」
#   3. 必要檔案清單        —— 抓「規則寫太兇，把 Dockerfile 要 COPY 的共用
#                             模組也擋掉了」。少了這條，把 `.dockerignore`
#                             寫成 `*` 也會「通過」。
#
# 用法：從 repo 根目錄執行
#     ./scripts/check-build-context.sh
#     CONTEXT_MAX_KB=8192 ./scripts/check-build-context.sh
set -euo pipefail

MAX_KB="${CONTEXT_MAX_KB:-4096}"

cd "$(dirname "$0")/.."

if ! docker info >/dev/null 2>&1; then
  echo "✗ 連不上 Docker daemon，無法驗證 build context" >&2
  exit 1
fi

# 禁入：這些出現在 context 裡就是 .dockerignore 破了。
# 樣式是給 `find` 用的（-path / -name），不是 .dockerignore 語法。
FORBIDDEN_NAMES=('*.pfx' '*.p12' '*.log' '*.dump' '*.db' '*.sqlite' '*.sqlite3' '.env' 'config.ini')
FORBIDDEN_DIRS=('node_modules' '.venv' 'venv' '__pycache__' 'target' '.git')

# 必要：cloud/Dockerfile 會 COPY 這些共用模組進 /srv/shared。
# 少了任何一個，部署出來的映像會在 import 時掛掉。
REQUIRED=(
  cloud/app/main.py
  cloud/app/bot_app.py
  cloud/requirements.txt
  backend/portfolio.py
  backend/fees.py
  backend/brokers.py
  backend/trade_logic.py
  backend/fx_logic.py
  backend/liability_logic.py
  backend/dividend_logic.py
  backend/expense_logic.py
  backend/income_logic.py
  backend/recurring_expense_logic.py
  backend/ai_analysis.py
  backend/remote_sync_contract.py
  backend/profile_logic.py
)

probe=$(mktemp)
trap 'rm -f "$probe"' EXIT

{
  echo 'FROM alpine:3'
  echo 'COPY . /ctx'
  # busybox 的 du 沒有 -b，用 -k（KB）；輸出加前綴方便從 build log 撈出來
  echo 'RUN du -sk /ctx | awk "{print \"CONTEXT_KB=\" \$1}"'

  for name in "${FORBIDDEN_NAMES[@]}"; do
    echo "RUN find /ctx -name '$name' -print | sed 's/^/FORBIDDEN=/' ; true"
  done
  for dir in "${FORBIDDEN_DIRS[@]}"; do
    echo "RUN find /ctx -type d -name '$dir' -print | sed 's/^/FORBIDDEN=/' ; true"
  done
  for path in "${REQUIRED[@]}"; do
    echo "RUN test -f '/ctx/$path' || (echo 'MISSING=$path' && false)"
  done
} > "$probe"

echo "→ 建置探針映像（context = repo 根目錄）…"
log=$(docker build --no-cache --progress=plain -f "$probe" . 2>&1) || {
  echo "$log" >&2
  echo "✗ 探針建置失敗 —— 往上找 MISSING= 看是哪個必要檔案被 .dockerignore 擋掉了" >&2
  exit 1
}

kb=$(printf '%s\n' "$log" | grep -o 'CONTEXT_KB=[0-9][0-9]*' | head -1 | cut -d= -f2)
if [[ -z "$kb" ]]; then
  echo "$log" >&2
  echo "✗ 讀不到 context 體積" >&2
  exit 1
fi

# grep -v 掉自己那行 echo 指令的回音（buildkit 會把 RUN 指令本身也印出來）
forbidden=$(printf '%s\n' "$log" | grep -o 'FORBIDDEN=/ctx/[^ ]*' | sed 's/^FORBIDDEN=//' | sort -u || true)

fail=0

echo "→ context 體積：${kb} KB（上限 ${MAX_KB} KB）"
if (( kb > MAX_KB )); then
  echo "✗ build context 超過上限。多半是某個資料夾沒被 .dockerignore 擋到；" >&2
  echo "  加規則時一律用 '**/' 開頭，Docker 的樣式不會遞迴。" >&2
  fail=1
fi

if [[ -n "$forbidden" ]]; then
  echo "✗ 這些不該進 build context：" >&2
  printf '    %s\n' $forbidden >&2
  fail=1
else
  echo "→ 禁入清單：乾淨"
fi

echo "→ 必要共用模組：${#REQUIRED[@]} 個都在"

if (( fail )); then
  exit 1
fi

echo "✓ build context 檢查通過"
