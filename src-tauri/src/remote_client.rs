/// 遠端桌面版只使用建置時指定的 HTTPS 服務，不退回本機或舊雲端。
pub fn validate_base(value: &str) -> Result<String, String> {
    let url = tauri::Url::parse(value).map_err(|_| "家用服務網址無效")?;
    if url.scheme() != "https" || url.host_str().is_none()
        || !url.username().is_empty() || url.password().is_some()
        || url.path() != "/" || url.query().is_some() || url.fragment().is_some()
    {
        return Err("家用服務必須是沒有帳密、路徑與查詢參數的 HTTPS 網址".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub fn configured_base() -> Result<String, String> {
    validate_base(option_env!("MYWALLET_CLOUD_URL").ok_or("尚未設定家用服務網址")?)
}

#[cfg(test)]
mod tests {
    #[test]
    fn remote_service_requires_an_https_origin() {
        assert_eq!(super::validate_base("https://home.example.ts.net/").unwrap(), "https://home.example.ts.net");
        for value in ["http://127.0.0.1:8756", "https://user:secret@home.example", "https://home.example/api", "https://home.example?token=secret", "https://home.example#token", "file:///tmp/app"] {
            assert!(super::validate_base(value).is_err());
        }
    }
}
