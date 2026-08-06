#!/usr/bin/env bash
# 只跑後端（不開 Tauri）。macOS / Linux 用；Windows 見 start-backend.bat。
set -euo pipefail
cd "$(dirname "$0")/backend"
echo "啟動 MyWallet 後端（Ctrl+C 結束）…"
# 建議用 Homebrew / venv 的 python3；系統 /usr/bin/python3 通常裝不了套件
if [[ -n "${MYWALLET_PYTHON:-}" ]]; then
  exec "$MYWALLET_PYTHON" main.py
fi
exec python3 main.py
