# 關掉這個專案還在跑的 App 實例，把 port 讓出來。
#
# 為什麼需要它：`npm run app` 從背景或別的終端機啟動時，關掉視窗不一定會收掉
# 整棵行程樹 —— Vite 佔著 1420、Python 後端佔著 8756，下一次 `npm run app` 就
# 會在 "Port 1420 is already in use" 掛掉。CLAUDE.md 記過同一類問題：uvicorn
# 的重載模式會 fork 子行程，只 kill 父行程會留下孤兒佔住 8756。
#
# 用法：
#   npm run app:stop      只關掉
#   npm run app:fresh     關掉再啟動
#
# **一律用路徑或 port 認定目標，不靠行程名字。** 只看名字的話，會連你另一個
# 專案的 cargo 建置、或另一份安裝好的 MyWallet 一起殺掉。

$ErrorActionPreference = 'Stop'
$repo = $PSScriptRoot

# 後端 port 以 config.ini 為準（使用者可能改過），讀不到才用預設值
$backendPort = 8756
$cfg = Join-Path $repo 'backend\config.ini'
if (Test-Path $cfg) {
    $m = Select-String -Path $cfg -Pattern '^\s*port\s*=\s*(\d+)' -ErrorAction SilentlyContinue |
         Select-Object -First 1
    if ($m) { $backendPort = [int]$m.Matches[0].Groups[1].Value }
}

$ports = @(1420, $backendPort)
$targets = [System.Collections.Generic.List[int]]::new()

# 1) 佔用 port 的行程 —— 這是最確定的認定方式
foreach ($p in $ports) {
    $conns = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    foreach ($id in ($conns | Select-Object -ExpandProperty OwningProcess -Unique)) {
        if ($id -and $id -ne 0) { $targets.Add([int]$id) }
    }
}

# 2) 這個 repo 底下的 Tauri 視窗與 cargo 建置。**必須比對路徑** —— 名字相同
#    但跑在別處的行程不能碰。
foreach ($name in 'mywallet.exe', 'cargo.exe') {
    Get-CimInstance Win32_Process -Filter "Name='$name'" -ErrorAction SilentlyContinue |
        Where-Object {
            ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($repo, 'OrdinalIgnoreCase')) -or
            ($_.CommandLine -and $_.CommandLine -like "*$repo*")
        } |
        ForEach-Object { $targets.Add([int]$_.ProcessId) }
}

$targets = $targets | Select-Object -Unique
if (-not $targets) {
    Write-Host '沒有找到還在跑的實例，port 是乾淨的。'
    exit 0
}

foreach ($id in $targets) {
    $pr = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (-not $pr) { continue }
    Write-Host "關閉 $($pr.ProcessName) (PID $id) 及其子行程"
    # /T 連子行程一起收 —— 只 kill 父行程會留下孤兒佔著 port
    cmd /c "taskkill /PID $id /T /F >nul 2>&1"
}

Start-Sleep -Seconds 2

$stuck = @()
foreach ($p in $ports) {
    if (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) { $stuck += $p }
}

if ($stuck) {
    Write-Host "警告：port $($stuck -join '、') 仍被佔用，可能是別的程式在用。" -ForegroundColor Yellow
    exit 1
}

Write-Host "已釋放 port $($ports -join '、')。"
