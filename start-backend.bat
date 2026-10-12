@echo off
chcp 65001 >nul
cd /d "%~dp0backend"
if not defined MYWALLET_API_TOKEN (
    echo 請先設定 MYWALLET_API_TOKEN；手動前端的配對方式請見 README。
    exit /b 1
)
echo 啟動 MyWallet 後端（Ctrl+C 結束）...
if defined MYWALLET_PYTHON (
    "%MYWALLET_PYTHON%" main.py
) else if exist "..\.venv\Scripts\python.exe" (
    "..\.venv\Scripts\python.exe" main.py
) else (
    python main.py
)
pause
