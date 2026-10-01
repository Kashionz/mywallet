use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem};
#[cfg(desktop)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(desktop)]
use tauri_plugin_autostart::ManagerExt;

const BACKEND_PORT: u16 = 8756;

#[cfg(target_os = "ios")]
const CLOUD_URL_DEFAULT: &str = "https://wallet.kashionzarchive.com";

/// 保存後端行程，App 結束時一併關閉（桌面）。iOS 不 spawn Python。
struct BackendProcess(Mutex<Option<Child>>);

/// 使用者是否真的要結束（而不是只把視窗收到系統匣）
struct Quitting(Mutex<bool>);

/// 本機後端的啟動權杖。
///
/// 後端綁 127.0.0.1 擋不住瀏覽器 —— 使用者開著的任何網頁都能對 8756 發請求，
/// 例如拿已存的憑證去登入券商。每次 spawn 後端時產生一組隨機字串，用環境變數
/// 交給後端、用 `backend_token` 指令交給前端；別的網頁拿不到它。
/// 後端那一側見 backend/local_guard.py。iOS 不 spawn 後端，永遠是空字串。
struct BackendToken(Mutex<String>);

const TOKEN_ENV: &str = "MYWALLET_API_TOKEN";
const TOKEN_FILE: &str = "backend.token";

/// 前端用來取得 API 根。
/// - 桌面：本機後端
/// - iOS：雲端 HTTPS（原生殼是雲端客戶端，不能跑 Python）
#[tauri::command]
fn backend_base_url() -> String {
    #[cfg(target_os = "ios")]
    {
        return std::env::var("MYWALLET_CLOUD_URL").unwrap_or_else(|_| CLOUD_URL_DEFAULT.into());
    }
    #[cfg(not(target_os = "ios"))]
    {
        format!("http://127.0.0.1:{BACKEND_PORT}")
    }
}

/// `local` = 本機後端；`cloud` = 只打雲端（iOS 殼）。
#[tauri::command]
fn app_mode() -> &'static str {
    #[cfg(target_os = "ios")]
    {
        return "cloud";
    }
    #[cfg(not(target_os = "ios"))]
    {
        "local"
    }
}

#[tauri::command]
fn backend_token(state: tauri::State<'_, BackendToken>) -> String {
    state.0.lock().unwrap().clone()
}

#[cfg(desktop)]
#[tauri::command]
fn autostart_enabled(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[cfg(desktop)]
#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    result.map_err(|e| e.to_string())?;
    Ok(manager.is_enabled().unwrap_or(enabled))
}

#[cfg(not(desktop))]
#[tauri::command]
fn autostart_enabled(_app: AppHandle) -> bool {
    false
}

#[cfg(not(desktop))]
#[tauri::command]
fn set_autostart(_app: AppHandle, _enabled: bool) -> Result<bool, String> {
    Err("此平台不支援開機啟動".into())
}

fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// 桌機殼的最小寬度（`styles.css` 的 `.wb-shell { min-width }`，邏輯像素）。
/// 視窗比它窄時內容區右邊會被切掉、只能橫捲，所以視窗本身就不要縮到比它窄。
#[cfg(desktop)]
const SHELL_MIN_WIDTH: f64 = 1320.0;

/// 還原上次的視窗位置與大小，再把寬度撐到至少 `SHELL_MIN_WIDTH`。
///
/// window-state 記的是實體像素：在 125% 縮放下存了 1550，還原回來只有 1240 邏輯像素，
/// 比版面窄。螢幕本身不夠寬時以工作區為上限（這時只能橫捲），不讓視窗超出螢幕。
#[cfg(desktop)]
fn fit_main_window(app: &AppHandle) {
    use tauri::{LogicalSize, PhysicalPosition, PhysicalSize};
    use tauri_plugin_window_state::{StateFlags, WindowExt};

    let Some(w) = app.get_webview_window("main") else {
        return;
    };
    let _ = w.restore_state(StateFlags::all());
    let Ok(Some(monitor)) = w.current_monitor() else {
        return;
    };
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let work_w = work.size.width as f64 / scale;
    let work_h = work.size.height as f64 / scale;

    let min_w = SHELL_MIN_WIDTH.min(work_w);
    let _ = w.set_min_size(Some(LogicalSize::new(min_w, 660.0_f64.min(work_h))));

    if w.is_maximized().unwrap_or(false) {
        return;
    }
    let Ok(size) = w.outer_size() else { return };
    let cur = size.to_logical::<f64>(scale);
    if cur.width >= min_w {
        return;
    }
    let _ = w.set_size(LogicalSize::new(min_w, cur.height.min(work_h)));

    // 撐寬之後右邊可能跑出螢幕：往左推回工作區
    if let (Ok(pos), Ok(new_size)) = (w.outer_position(), w.outer_size()) {
        let PhysicalSize { width, height } = new_size;
        let right = work.position.x + work.size.width as i32;
        let bottom = work.position.y + work.size.height as i32;
        let x = pos.x.min(right - width as i32).max(work.position.x);
        let y = pos.y.min(bottom - height as i32).max(work.position.y);
        if (x, y) != (pos.x, pos.y) {
            let _ = w.set_position(PhysicalPosition::new(x, y));
        }
    }
}

/// 判斷 port 是否已被佔用（代表後端已在跑，例如開發時手動啟動）
fn port_in_use(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_err()
}

/// 找出後端要用的 Python，優先採用專案虛擬環境。
///
/// 透過 shell 執行候選指令並印出 sys.executable，所以 pyenv / conda 這類
/// 用 .bat 或 .cmd shim 的安裝方式也能正確解析（Rust 的 Command 只會補 .exe）。
fn find_python(backend_script: &Path) -> Option<String> {
    if let Ok(p) = std::env::var("MYWALLET_PYTHON") {
        if let Ok(path) = dunce::canonicalize(&p) {
            if path.is_file() {
                return Some(path.to_string_lossy().into_owned());
            }
        }
    }

    // 開發環境的 .venv 不會被包進 App；打包版仍可用下方的系統 Python。
    if let Some(backend_dir) = backend_script.parent() {
        for root in [backend_dir.parent(), Some(backend_dir)]
            .into_iter()
            .flatten()
        {
            #[cfg(windows)]
            let python = root.join(".venv").join("Scripts").join("python.exe");
            #[cfg(not(windows))]
            let python = root.join(".venv").join("bin").join("python");
            if let Ok(path) = dunce::canonicalize(&python) {
                return Some(path.to_string_lossy().into_owned());
            }
        }
    }

    for probe in python_probes() {
        let script = format!("{probe} -c \"import sys;print(sys.executable)\"");

        let mut cmd = shell_command(&script);
        cmd.stdout(Stdio::piped()).stderr(Stdio::null());
        no_window(&mut cmd);

        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !path.is_empty() && Path::new(&path).exists() {
                    return Some(path);
                }
            }
        }
    }

    scan_common_python_paths()
}

/// Windows 必須指定可執行副檔名；pyenv 同時放 Unix shim 與 .bat，
/// 裸用 python3.13 會讓 cmd 嘗試以檔案關聯開啟 .13 檔。
#[cfg(windows)]
fn python_probes() -> &'static [&'static str] {
    &[
        "py.exe -3.13",
        "python3.13.exe",
        "python3.13.bat",
        "python.exe",
        "python.bat",
        "python.cmd",
        "python3.exe",
        "python3.bat",
        "python3.cmd",
        "py.exe -3",
        "py.exe",
        "python3.12.exe",
        "python3.12.bat",
        "python3.11.exe",
        "python3.11.bat",
    ]
}

#[cfg(not(windows))]
fn python_probes() -> &'static [&'static str] {
    &[
        "py -3.13",
        "python3.13",
        "python",
        "python3",
        "py -3",
        "py",
        "python3.12",
        "python3.11",
    ]
}

#[cfg(all(test, windows))]
mod python_probe_tests {
    #[test]
    fn python_probes_do_not_open_extensionless_pyenv_shims() {
        for probe in super::python_probes() {
            let program = probe.split_whitespace().next().unwrap();
            assert!(
                program.ends_with(".exe") || program.ends_with(".bat") || program.ends_with(".cmd"),
                "Windows 探測不可透過檔案關聯開啟 {program}"
            );
        }
    }

    #[test]
    fn python_probes_keep_windows_pyenv_shims() {
        let probes = super::python_probes();
        assert!(probes.contains(&"python3.13.bat"));
        assert!(probes.contains(&"python.bat"));
        assert!(probes.contains(&"python.cmd"));
    }
}

/// 最後手段：直接掃常見的安裝位置。
#[cfg(windows)]
fn scan_common_python_paths() -> Option<String> {
    let mut roots: Vec<PathBuf> = Vec::new();

    if let Ok(home) = std::env::var("USERPROFILE") {
        let h = PathBuf::from(&home);
        roots.push(h.join(".pyenv").join("pyenv-win").join("versions"));
        roots.push(h.join("anaconda3"));
        roots.push(h.join("miniconda3"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        roots.push(PathBuf::from(local).join("Programs").join("Python"));
    }

    let mut found: Vec<PathBuf> = Vec::new();
    for root in roots {
        let direct = root.join("python.exe");
        if direct.exists() {
            found.push(direct);
        }
        if let Ok(entries) = std::fs::read_dir(&root) {
            for e in entries.flatten() {
                let exe = e.path().join("python.exe");
                if exe.exists() {
                    found.push(exe);
                }
            }
        }
    }

    // 版本號字串排序，取最新的一個
    found.sort();
    found.pop().map(|p| p.to_string_lossy().into_owned())
}

/// macOS / Linux：Homebrew、pyenv、系統 python3（系統版放最後，通常裝不了套件）
#[cfg(not(windows))]
fn scan_common_python_paths() -> Option<String> {
    let mut found: Vec<PathBuf> = Vec::new();

    for c in [
        "/opt/homebrew/bin/python3", // Apple Silicon Homebrew
        "/usr/local/bin/python3",    // Intel Homebrew
    ] {
        let p = PathBuf::from(c);
        if p.exists() {
            found.push(p);
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let versions = PathBuf::from(&home).join(".pyenv").join("versions");
        if let Ok(entries) = std::fs::read_dir(&versions) {
            let mut vers: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin").join("python"))
                .filter(|p| p.exists())
                .collect();
            vers.sort();
            found.extend(vers);
        }
    }

    // 系統內建放最後：macOS 的 /usr/bin/python3 是 externally-managed，pip install 會失敗
    let system = PathBuf::from("/usr/bin/python3");
    if system.exists() {
        found.push(system);
    }

    found
        .into_iter()
        .next()
        .map(|p| p.to_string_lossy().into_owned())
}

/// 開 App 時在背景檢查銀行網銀元件（Playwright），缺少才安裝；不擋啟動。
///
/// 後端在啟動時就 import Playwright（`bank_browser.py`），所以這次裝好的要下次開 App
/// 才用得到 —— 玉山／國泰缺元件時的錯誤訊息本來就請使用者重新啟動。
#[cfg(desktop)]
fn ensure_bank_browser_in_background(app: &AppHandle) {
    let Some(script) = locate_backend(app) else {
        return;
    };
    let requirements = script
        .parent()
        .map(|dir| dir.join("requirements-browser.txt"))
        .unwrap_or_default();
    std::thread::spawn(move || {
        let Some(python) = find_python(&script) else {
            return;
        };
        match ensure_bank_browser(&python, &requirements) {
            Ok(true) => println!("[mywallet] 已安裝銀行網銀元件，下次開啟 App 後可連線玉山／國泰"),
            Ok(false) => {}
            Err(e) => eprintln!("[mywallet] 瀏覽器元件自動安裝失敗：{e}"),
        }
    });
}

/// 用後端實際使用的 Python 檢查銀行網銀元件；缺少時自動安裝。回傳這次有沒有安裝。
/// Playwright 使用電腦上已有的 Edge，不需要下載它自帶的瀏覽器。
fn ensure_bank_browser(python: &str, requirements: &Path) -> Result<bool, String> {
    let mut probe = Command::new(python);
    probe
        .args([
            "-c",
            "import importlib.metadata as m; from playwright.sync_api import sync_playwright; assert int(m.version('pyee').split('.')[0]) == 13",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    no_window(&mut probe);
    if probe.status().map_err(|e| e.to_string())?.success() {
        return Ok(false);
    }

    println!("[mywallet] 正在安裝銀行網銀所需的瀏覽器元件");
    let mut install = Command::new(python);
    install.args([
        "-m",
        "pip",
        "install",
        "--disable-pip-version-check",
        "--no-input",
        "-r",
    ]);
    install.arg(requirements);
    no_window(&mut install);
    let output = install.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }

    let mut verify = Command::new(python);
    verify
        .args(["-c", "from playwright.sync_api import sync_playwright"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    no_window(&mut verify);
    if verify.status().map_err(|e| e.to_string())?.success() {
        Ok(true)
    } else {
        Err("安裝完成，但 Python 無法載入 Playwright".into())
    }
}

#[cfg(windows)]
fn shell_command(script: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut cmd = Command::new("cmd");
    cmd.arg("/C");
    // raw_arg：不要讓 Rust 幫忙加引號，否則 cmd 會解析錯誤
    cmd.raw_arg(script);
    cmd
}

#[cfg(not(windows))]
fn shell_command(script: &str) -> Command {
    let mut cmd = Command::new("sh");
    cmd.arg("-c").arg(script);
    cmd
}

/// 關掉整個行程樹。
///
/// 開發模式的 uvicorn 會另外 fork 一個重載子行程，只 kill 父行程會留下孤兒
/// 繼續佔住 8756，下次開 App 就會「沿用現有後端」跑到舊程式碼。
#[cfg(windows)]
fn kill_tree(pid: u32) {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    no_window(&mut cmd);
    let _ = cmd.status();
}

/// Unix：spawn 時用 process_group(0) 開新 process group，這裡殺整個 group。
/// 舊的 `pkill -P` 只殺「子」行程、父行程自己活著 —— uvicorn reload 模式下
/// 父行程會留著佔 8756。
#[cfg(not(windows))]
fn kill_tree(pid: u32) {
    use std::time::Duration;
    // 負的 PID = process group（與 process_group(0) 對應）
    let pgid = format!("-{pid}");
    let _ = Command::new("kill")
        .args(["-TERM", &pgid])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    std::thread::sleep(Duration::from_millis(400));
    let _ = Command::new("kill")
        .args(["-KILL", &pgid])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn no_window(_cmd: &mut Command) {}

/// 依序嘗試找出 backend/main.py 的位置（程式碼；資料已外移到 MYWALLET_DATA_DIR）。
fn locate_backend(app: &tauri::AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    // 1. 環境變數覆寫
    if let Ok(p) = std::env::var("MYWALLET_BACKEND") {
        candidates.push(PathBuf::from(p));
    }

    // 2. 開發模式：專案原始碼的 backend/
    //
    //    仍排在 resource_dir 前面：開發時要跑原始碼（熱重載監看的也是這份），
    //    不是 target/debug 裡那份資源複本。
    //    持倉／設定已改寫到 MYWALLET_DATA_DIR，所以「寫進 target 被覆蓋」的舊坑
    //    不再成立；這個排序現在只關乎「跑哪一份 .py」。
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest.join("..").join("backend").join("main.py"));

    // 3. 打包後的 resource 目錄
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("backend").join("main.py"));
    }

    // 4. 執行檔旁邊
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("backend").join("main.py"));
            candidates.push(dir.join("..").join("backend").join("main.py"));
        }
    }

    candidates
        .into_iter()
        .find_map(|p| dunce::canonicalize(p).ok().filter(|path| path.is_file()))
}

/// 32 bytes 的 OS 亂數，轉成 hex。
fn new_token() -> Option<String> {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).ok()?;
    Some(buf.iter().map(|b| format!("{b:02x}")).collect())
}

/// 權杖另寫一份到資料目錄，給「沿用現有後端」那條路用：上次沒關乾淨的後端
/// 還佔著 8756 時，這次的殼要拿到**那個**後端的權杖，否則每個請求都是 403。
///
/// 檔案跟 config.ini（裡面有密碼）在同一個目錄 —— 讀得到它的程式本來就讀得到
/// 更多。要防的是網頁，網頁讀不到檔案。
fn write_token_file(path: &Path, token: &str) -> std::io::Result<()> {
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)?.write_all(token.as_bytes())
}

fn read_token_file(app: &tauri::AppHandle) -> String {
    app.path()
        .app_data_dir()
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join(TOKEN_FILE)).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

/// 啟動後端，回傳行程與前端要帶的權杖（沒有權杖時是空字串）。
fn spawn_backend(app: &tauri::AppHandle, skip_sinopac_auto_login: bool) -> (Option<Child>, String) {
    if port_in_use(BACKEND_PORT) {
        eprintln!("[mywallet] port {BACKEND_PORT} 已在使用中，沿用現有後端");
        // 沿用上一次的殼寫下的權杖。讀不到（例如是 start-backend 手動起的）
        // 就不帶 —— 那種後端本來就不驗權杖。
        return (None, read_token_file(app));
    }

    // 寧可不啟動也不要少一道防線：沒有權杖的後端對所有網頁敞開
    let Some(token) = new_token() else {
        eprintln!("[mywallet] 無法產生啟動權杖，不啟動後端");
        return (None, String::new());
    };

    let script = match locate_backend(app) {
        Some(p) => p,
        None => {
            eprintln!("[mywallet] 找不到 backend/main.py，請手動啟動後端");
            return (None, String::new());
        }
    };

    let python = match find_python(&script) {
        Some(p) => p,
        None => {
            eprintln!("[mywallet] 系統找不到 Python，請先安裝 Python 3.10+");
            return (None, String::new());
        }
    };

    let workdir = script.parent().map(Path::to_path_buf).unwrap_or_default();

    let mut cmd = Command::new(&python);
    cmd.arg(&script)
        .current_dir(&workdir)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8")
        // 開發模式讓後端自己監看 .py 變更並重啟，改 Python 不必重建整個 App
        .env(
            "MYWALLET_RELOAD",
            if cfg!(debug_assertions) { "1" } else { "0" },
        )
        .env(
            "MYWALLET_SKIP_SINOPAC_AUTO_LOGIN",
            if skip_sinopac_auto_login { "1" } else { "0" },
        )
        .env(TOKEN_ENV, &token)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    // 持倉／設定寫到 Application Support，不要寫進 bundle 或 target/
    match app.path().app_data_dir() {
        Ok(dir) => {
            if let Err(e) = std::fs::create_dir_all(&dir) {
                eprintln!("[mywallet] 無法建立資料目錄 {}：{e}", dir.display());
            } else {
                println!("[mywallet] 資料目錄：{}", dir.display());
                cmd.env("MYWALLET_DATA_DIR", &dir);
                if let Err(e) = write_token_file(&dir.join(TOKEN_FILE), &token) {
                    eprintln!("[mywallet] 無法寫入啟動權杖檔：{e}");
                }
            }
        }
        Err(e) => eprintln!("[mywallet] 無法解析 app_data_dir：{e}"),
    }

    // Unix：自己開 process group，結束時 kill_tree 才能連 uvicorn reload 子行程一起收
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    no_window(&mut cmd);

    match cmd.spawn() {
        Ok(child) => {
            println!("[mywallet] 後端已啟動：{} {}", python, script.display());
            (Some(child), token)
        }
        Err(e) => {
            eprintln!("[mywallet] 後端啟動失敗：{e}");
            (None, String::new())
        }
    }
}

/// SDK 原生連線卡住時只能結束持有它的 Python 行程；重啟受 App 管理的後端，
/// 並跳過這次啟動的永豐自動登入，讓使用者能手動測試新的 API Key。
///
/// 要 async：同步的 Tauri 指令在主執行緒上跑，而結束舊行程、等連接埠釋放、啟動新後端
/// 加起來要好幾秒，整個視窗會凍住。實際工作放 `spawn_blocking`。
#[cfg(desktop)]
#[tauri::command]
async fn restart_broker_backend(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || restart_backend_blocking(&app))
        .await
        .map_err(|e| format!("重新啟動後端失敗：{e}"))?
}

#[cfg(desktop)]
fn restart_backend_blocking(app: &AppHandle) -> Result<String, String> {
    let state = app.state::<BackendProcess>();
    let mut child = state.0.lock().unwrap();
    let Some(mut old) = child.take() else {
        return Err("目前的後端不是由 MyWallet 啟動，請手動重新啟動服務".into());
    };
    kill_tree(old.id());
    let _ = old.kill();
    let _ = old.wait();

    for _ in 0..50 {
        if !port_in_use(BACKEND_PORT) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    if port_in_use(BACKEND_PORT) {
        return Err("舊後端仍占用連接埠，請完全結束 MyWallet 後重新啟動".into());
    }

    let (next, token) = spawn_backend(app, true);
    let Some(next) = next else {
        return Err("後端重新啟動失敗，請完全結束 MyWallet 後重新啟動".into());
    };
    *child = Some(next);
    *app.state::<BackendToken>().0.lock().unwrap() = token.clone();
    Ok(token)
}

#[cfg(not(desktop))]
#[tauri::command]
async fn restart_broker_backend(_app: AppHandle) -> Result<String, String> {
    Err("此平台不支援重新啟動本機後端".into())
}

/// 建立系統匣圖示與選單（僅桌面）
#[cfg(desktop)]
fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "顯示視窗", true, None::<&str>)?;
    let refresh = MenuItem::with_id(app, "refresh", "立即更新", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "結束 MyWallet", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &refresh, &quit])?;

    TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("MyWallet · 資產配置")
        .menu(&menu)
        // 左鍵點圖示直接開視窗，不要跳選單
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "refresh" => {
                show_main_window(app);
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.eval("window.dispatchEvent(new Event('mywallet:refresh'))");
                }
            }
            "quit" => {
                *app.state::<Quitting>().0.lock().unwrap() = true;
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(desktop)]
    {
        builder = builder
            // main 的初始還原交給 setup 裡的 fit_main_window（還原之後要再修正寬度）；
            // 關閉時照樣由外掛存檔
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .skip_initial_state("main")
                    .build(),
            )
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                None,
            ));
    }

    #[cfg(target_os = "ios")]
    {
        builder = builder
            .plugin(tauri_plugin_haptics::init())
            .plugin(tauri_plugin_notification::init())
            .plugin(tauri_plugin_biometric::init());
    }

    builder
        .manage(BackendProcess(Mutex::new(None)))
        .manage(Quitting(Mutex::new(false)))
        .manage(BackendToken(Mutex::new(String::new())))
        .invoke_handler(tauri::generate_handler![
            backend_base_url,
            backend_token,
            app_mode,
            autostart_enabled,
            set_autostart,
            restart_broker_backend
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // iOS 是雲端客戶端：不 spawn Python、不掛系統匣
            #[cfg(desktop)]
            {
                fit_main_window(&handle);

                let (child, token) = spawn_backend(&handle, false);
                ensure_bank_browser_in_background(&handle);
                *app.state::<BackendToken>().0.lock().unwrap() = token;
                if let Some(c) = child {
                    let state = app.state::<BackendProcess>();
                    *state.0.lock().unwrap() = Some(c);
                }

                if let Err(e) = setup_tray(&handle) {
                    eprintln!("[mywallet] 系統匣建立失敗：{e}");
                }
            }

            #[cfg(target_os = "ios")]
            {
                println!("[mywallet] iOS cloud shell → {}", backend_base_url());
            }

            let _ = handle;
            Ok(())
        })
        .on_window_event(|window, event| {
            // 桌面：按右上角的 X 只收到系統匣
            #[cfg(desktop)]
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let quitting = *app.state::<Quitting>().0.lock().unwrap();
                if !quitting {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            let _ = (window, event);
        })
        .build(tauri::generate_context!())
        .expect("Tauri 初始化失敗")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                let state = app_handle.state::<BackendProcess>();
                let child = state.0.lock().unwrap().take();
                if let Some(mut c) = child {
                    kill_tree(c.id());
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }
        });
}
