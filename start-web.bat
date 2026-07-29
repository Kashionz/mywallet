@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 以瀏覽器模式啟動（不需要 Rust）
echo 後端請另外用 start-backend.bat 開啟
echo.
npm run dev
pause
