fn main() {
    println!("cargo:rerun-if-env-changed=MYWALLET_CLOUD_URL");
    // 直接 cargo build 也必須重新建立白名單資源，避免沿用舊的 staging。
    let status = std::process::Command::new("node")
        .arg("../scripts/stage-backend.mjs")
        .status()
        .expect("無法執行後端資源白名單檢查");
    assert!(status.success(), "後端資源白名單檢查失敗");
    let manifest = std::fs::read_to_string("../scripts/backend-resources.txt").unwrap();
    for file in manifest
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
    {
        println!("cargo:rerun-if-changed=../backend/{file}");
    }
    println!("cargo:rerun-if-changed=../scripts/stage-backend.mjs");
    println!("cargo:rerun-if-changed=../scripts/backend-resources.txt");
    tauri_build::build()
}
