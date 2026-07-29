@echo off
chcp 65001 >nul
cd /d "%~dp0backend"
echo 啟動 MyWallet 後端（Ctrl+C 結束）...
python main.py
pause
