use serde::Serialize;

const RELEASES_LATEST_API: &str = "https://api.github.com/repos/matthewbaileyus/Aegis/releases/latest";
const ALLOWED_DOWNLOAD_PREFIX: &str = "https://github.com/matthewbaileyus/Aegis/releases/download/";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub update_available: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_notes: String,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub html_url: String,
}

fn parse_semver(raw: &str) -> (u64, u64, u64) {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let mut parts = trimmed.split(['.', '-', '+']);
    let major = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let minor = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    (major, minor, patch)
}

fn pick_platform_asset<'a>(assets: &'a [serde_json::Value]) -> Option<(String, String)> {
    let preferred_suffixes: &[&str] = if cfg!(target_os = "windows") {
        &["-setup.exe", ".msi"]
    } else if cfg!(target_os = "macos") {
        if cfg!(target_arch = "aarch64") {
            &["aarch64.dmg", "arm64.dmg", ".dmg"]
        } else {
            &["x64.dmg", "x86_64.dmg", ".dmg"]
        }
    } else {
        &[".AppImage", ".deb"]
    };

    for suffix in preferred_suffixes {
        for asset in assets {
            let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let url = asset
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if name.ends_with(suffix) && url.starts_with(ALLOWED_DOWNLOAD_PREFIX) {
                return Some((name.to_string(), url.to_string()));
            }
        }
    }
    None
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent(format!("Aegis/{}", current_version))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let resp = client
        .get(RELEASES_LATEST_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub Releases: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub API returned HTTP {}", resp.status().as_u16()));
    }

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub release payload: {}", e))?;

    let tag = body
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Latest release missing tag_name".to_string())?;
    let latest_version = tag.trim_start_matches(['v', 'V']).to_string();
    let html_url = body
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("https://github.com/matthewbaileyus/Aegis/releases/latest")
        .to_string();
    let release_notes = body
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(360)
        .collect::<String>();

    let assets = body
        .get("assets")
        .and_then(|v| v.as_array())
        .map(|a| a.as_slice())
        .unwrap_or(&[]);

    let picked = pick_platform_asset(assets);
    let update_available = parse_semver(&latest_version) > parse_semver(&current_version);

    Ok(UpdateInfo {
        update_available,
        current_version,
        latest_version,
        release_notes,
        asset_name: picked.as_ref().map(|(n, _)| n.clone()),
        download_url: picked.map(|(_, u)| u),
        html_url,
    })
}

#[tauri::command]
pub async fn install_latest_update(
    app: tauri::AppHandle,
    download_url: String,
    asset_name: String,
) -> Result<String, String> {
    if !download_url.starts_with(ALLOWED_DOWNLOAD_PREFIX) {
        return Err("Refusing to download from an unrecognized update URL.".to_string());
    }

    let safe_name = std::path::Path::new(&asset_name)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid installer filename.".to_string())?
        .to_string();

    let update_dir = std::env::temp_dir().join("AegisUpdate");
    std::fs::create_dir_all(&update_dir)
        .map_err(|e| format!("Failed to create temp update folder: {}", e))?;
    let dest_path = update_dir.join(&safe_name);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .user_agent(format!("Aegis/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let resp = client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| format!("Download failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Installer download returned HTTP {}", resp.status().as_u16()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading installer bytes: {}", e))?;

    std::fs::write(&dest_path, &bytes)
        .map_err(|e| format!("Failed saving installer: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        if safe_name.to_lowercase().ends_with(".msi") {
            std::process::Command::new("msiexec")
                .args(["/i", &dest_path.to_string_lossy()])
                .spawn()
                .map_err(|e| format!("Failed to launch MSI installer: {}", e))?;
        } else {
            std::process::Command::new(&dest_path)
                .spawn()
                .map_err(|e| format!("Failed to launch setup installer: {}", e))?;
        }
        // Exit cleanly after a brief beat so the installer can update Aegis in-place.
        let app_clone = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(650));
            app_clone.exit(0);
        });
        Ok(format!("Launching {}...", safe_name))
    }

    #[cfg(target_os = "macos")]
    {
        let _ = app;
        std::process::Command::new("open")
            .arg(&dest_path)
            .spawn()
            .map_err(|e| format!("Failed to open DMG installer: {}", e))?;
        Ok(format!("Opened {} — drag Aegis into Applications to complete the update.", safe_name))
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = app;
        Ok(format!("Downloaded update to {}", dest_path.display()))
    }
}
