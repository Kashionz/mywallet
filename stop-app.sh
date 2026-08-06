#!/usr/bin/env bash
# 關掉這個專案還在跑的 App 實例，把 port 讓出來。
# 對應 Windows 的 stop-app.ps1。一律用 port 認定，不靠行程名字。
set -euo pipefail
repo="$(cd "$(dirname "$0")" && pwd)"
backend_port=8756
cfg="$repo/backend/config.ini"
if [[ -f "$cfg" ]]; then
  p=$(grep -E '^\s*port\s*=' "$cfg" | head -1 | sed -E 's/.*=\s*([0-9]+).*/\1/' || true)
  if [[ -n "${p:-}" ]]; then backend_port="$p"; fi
fi

ports=(1420 "$backend_port")
killed=0

for port in "${ports[@]}"; do
  if command -v lsof >/dev/null 2>&1; then
    pids=$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
  else
    pids=$(ss -lptn "sport = :$port" 2>/dev/null | sed -n 's/.*pid=\([0-9]*\).*/\1/p' || true)
  fi
  for pid in $pids; do
    [[ -z "$pid" || "$pid" = "0" ]] && continue
    echo "關閉 PID $pid（port $port）及其 process group"
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    sleep 0.3
    kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    killed=1
  done
done

# 這個 repo 底下的 tauri / cargo 開發行程
if command -v pgrep >/dev/null 2>&1; then
  while read -r pid; do
    [[ -z "$pid" ]] && continue
    cmd=$(ps -p "$pid" -o command= 2>/dev/null || true)
    if [[ "$cmd" == *"$repo"* ]]; then
      echo "關閉 repo 相關行程 PID $pid"
      kill -TERM "$pid" 2>/dev/null || true
      killed=1
    fi
  done < <(pgrep -f 'tauri|mywallet' 2>/dev/null || true)
fi

sleep 1

stuck=()
for port in "${ports[@]}"; do
  if command -v lsof >/dev/null 2>&1; then
    if lsof -tiTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then stuck+=("$port"); fi
  fi
done

if (( ${#stuck[@]} > 0 )); then
  echo "警告：port ${stuck[*]} 仍被佔用，可能是別的程式在用。" >&2
  exit 1
fi

if (( killed == 0 )); then
  echo "沒有找到還在跑的實例，port 是乾淨的。"
else
  echo "已釋放 port ${ports[*]}。"
fi
