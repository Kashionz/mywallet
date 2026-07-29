use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use tauri::{Manager, RunEvent};

const BACKEND_PORT: u16 = 8756;

/// 保存後端行程，App 結束時一併關閉
struct BackendProcess(Mutex<Option<Child>>);

/// 前端用來取得後端位址
#[tauri::command]
fn backend_base_url() -> String {
    format!("http://127.0.0.1:{BACKEND_PORT}")
}

/// 判斷 port 是否已被佔用（代表後端已在跑，例如開發時手動啟動）
fn port_in_use(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_err()
}

/// 找出可用的 Python 直譯器，回傳「真正的 python 執行檔絕對路徑」。
///
/// 透過 shell 執行候選指令並印出 sys.executable，所以 pyenv / conda 這類
/// 用 .bat 或 .cmd shim 的安裝方式也能正確解析（Rust 的 Command 只會補 .exe）。
fn find_python() -> Option<String> {
    if let Ok(p) = std::env::var("MYWALLET_PYTHON") {
        if Path::new(&p).exists() {
            return Some(p);
        }
    }

    let probes = ["python", "python3", "py -3", "py", "python3.12", "python3.11"];

    for probe in probes {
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

/// 最後手段：直接掃常見的安裝位置（pyenv-win、官方安裝檔、conda）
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

#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn no_window(_cmd: &mut Command) {}

/// 依序嘗試找出 backend/main.py 的位置
fn locate_backend(app: &tauri::AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    // 1. 環境變數覆寫
    if let Ok(p) = std::env::var("MYWALLET_BACKEND") {
        candidates.push(PathBuf::from(p));
    }

    // 2. 打包後的 resource 目錄
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("backend").join("main.py"));
    }

    // 3. 開發模式：src-tauri/../backend
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest.join("..").join("backend").join("main.py"));

    // 4. 執行檔旁邊
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("backend").join("main.py"));
            candidates.push(dir.join("..").join("backend").join("main.py"));
        }
    }

    candidates.into_iter().find(|p| p.exists())
}

fn spawn_backend(app: &tauri::AppHandle) -> Option<Child> {
    if port_in_use(BACKEND_PORT) {
        eprintln!("[mywallet] port {BACKEND_PORT} 已在使用中，沿用現有後端");
        return None;
    }

    let script = match locate_backend(app) {
        Some(p) => p,
        None => {
            eprintln!("[mywallet] 找不到 backend/main.py，請手動啟動後端");
            return None;
        }
    };

    let python = match find_python() {
        Some(p) => p,
        None => {
            eprintln!("[mywallet] 系統找不到 Python，請先安裝 Python 3.10+");
            return None;
        }
    };

    let workdir = script.parent().map(Path::to_path_buf).unwrap_or_default();

    let mut cmd = Command::new(&python);
    cmd.arg(&script)
        .current_dir(&workdir)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    no_window(&mut cmd);

    match cmd.spawn() {
        Ok(child) => {
            println!("[mywallet] 後端已啟動：{} {}", python, script.display());
            Some(child)
        }
        Err(e) => {
            eprintln!("[mywallet] 後端啟動失敗：{e}");
            None
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![backend_base_url])
        .setup(|app| {
            let handle = app.handle().clone();
            let child = spawn_backend(&handle);
            if let Some(c) = child {
                let state = app.state::<BackendProcess>();
                *state.0.lock().unwrap() = Some(c);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Tauri 初始化失敗")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                let state = app_handle.state::<BackendProcess>();
                // 先把 child 取出來，讓 MutexGuard 在這一行結束時就釋放
                let child = state.0.lock().unwrap().take();
                if let Some(mut c) = child {
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }
        });
}
