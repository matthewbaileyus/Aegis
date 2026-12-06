mod aec;
mod mcp;
mod updater;

use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn capture_primary_monitor_jpeg(max_dim: u32, quality: u8) -> Result<String, String> {
    let monitors = xcap::Monitor::all().map_err(|e| e.to_string())?;
    let monitor = monitors
        .iter()
        .find(|m| m.is_primary().unwrap_or(false))
        .or_else(|| monitors.first())
        .ok_or("No monitor found")?;
    let cap = monitor.capture_image().map_err(|e| e.to_string())?;
    let w = cap.width();
    let h = cap.height();
    let raw = cap.into_raw();
    let rgba = image::RgbaImage::from_raw(w, h, raw).ok_or("Failed to build RGBA image")?;
    let dyn_img = image::DynamicImage::ImageRgba8(rgba);
    let resized = dyn_img.resize(max_dim, max_dim, image::imageops::FilterType::Triangle);
    let rgb = resized.to_rgb8();
    let mut buf = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, quality);
    enc.encode(
        rgb.as_raw(),
        rgb.width(),
        rgb.height(),
        image::ExtendedColorType::Rgb8,
    )
    .map_err(|e| e.to_string())?;
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(buf))
}

#[tauri::command]
fn capture_screen_jpeg() -> Result<String, String> {
    capture_primary_monitor_jpeg(1024, 78)
}

fn spawn_program(program: &str, args: &[&str]) -> Result<(), String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to launch '{}': {}", program, e))
}

#[cfg(windows)]
fn spawn_cmd_start(target: &str) -> Result<(), String> {
    Command::new("cmd")
        .args(["/C", "start", "", target])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to start '{}': {}", target, e))
}

#[cfg(not(windows))]
fn spawn_cmd_start(target: &str) -> Result<(), String> {
    Err(format!("Unsupported platform for launching '{}'", target))
}

fn try_existing_paths(candidates: &[String]) -> Option<Result<(), String>> {
    for path in candidates {
        if Path::new(path).exists() {
            return Some(spawn_program(path, &[]));
        }
    }
    None
}

fn collect_shortcuts(dir: &Path, depth: u8, out: &mut Vec<(String, std::path::PathBuf)>) {
    if depth == 0 || !dir.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_shortcuts(&path, depth - 1, out);
        } else if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            let ext_low = ext.to_lowercase();
            if ext_low == "lnk" || ext_low == "url" {
                if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                    out.push((stem.to_string(), path));
                }
            }
        }
    }
}

fn find_and_launch_shortcut(query: &str) -> Result<String, String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Err("App name cannot be empty.".to_string());
    }
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(profile) = std::env::var("USERPROFILE") {
        roots.push(std::path::PathBuf::from(&profile).join("Desktop"));
    }
    roots.push(std::path::PathBuf::from(r"C:\Users\Public\Desktop"));
    if let Ok(appdata) = std::env::var("APPDATA") {
        roots.push(std::path::PathBuf::from(&appdata).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Ok(progdata) = std::env::var("ProgramData") {
        roots.push(std::path::PathBuf::from(&progdata).join(r"Microsoft\Windows\Start Menu\Programs"));
    }

    let mut shortcuts = Vec::new();
    for root in &roots {
        collect_shortcuts(root, 3, &mut shortcuts);
    }

    let query_words: Vec<&str> = q
        .split_whitespace()
        .filter(|w| !matches!(*w, "the" | "app" | "application" | "program" | "google" | "microsoft"))
        .collect();

    // 1. Exact stem match
    let matched = shortcuts
        .iter()
        .find(|(name, _)| name.to_lowercase() == q)
        // 2. Full query substring match
        .or_else(|| shortcuts.iter().find(|(name, _)| name.to_lowercase().contains(&q)))
        // 3. All meaningful query words match (e.g. "antigravity google app" -> "Antigravity")
        .or_else(|| {
            if query_words.is_empty() {
                None
            } else {
                shortcuts.iter().find(|(name, _)| {
                    let low = name.to_lowercase();
                    query_words.iter().all(|w| low.contains(w))
                })
            }
        })
        // 4. Any meaningful word (>=4 chars) matches
        .or_else(|| {
            shortcuts.iter().find(|(name, _)| {
                let low = name.to_lowercase();
                query_words.iter().any(|w| w.len() >= 4 && low.contains(w))
            })
        });

    if let Some((display_name, path)) = matched {
        let path_str = path.to_string_lossy().to_string();
        spawn_program("explorer.exe", &[&path_str])?;
        Ok(format!("Opened {}", display_name))
    } else {
        Err(format!(
            "Could not find an installed app or Desktop shortcut matching '{}'.",
            query.trim()
        ))
    }
}

#[tauri::command]
fn open_app(app: tauri::AppHandle, app_name: String) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        return mac_mgmt::open_app(&app_name);
    }

    #[cfg(not(target_os = "macos"))]
    {
    let normalized = app_name.trim().to_lowercase();
    match normalized.as_str() {
        "calculator" | "calc" => {
            spawn_program("calc.exe", &[])?;
            Ok("Opened Calculator".to_string())
        }
        "notepad" => {
            spawn_program("notepad.exe", &[])?;
            Ok("Opened Notepad".to_string())
        }
        "explorer" | "file explorer" | "files" => {
            spawn_program("explorer.exe", &[])?;
            Ok("Opened File Explorer".to_string())
        }
        "recycle bin" | "recycling bin" | "trash" => {
            spawn_program("explorer.exe", &["shell:RecycleBinFolder"])?;
            Ok("Opened Recycle Bin".to_string())
        }
        "downloads" => {
            spawn_program("explorer.exe", &["shell:Downloads"])?;
            Ok("Opened Downloads".to_string())
        }
        "documents" | "my documents" => {
            spawn_program("explorer.exe", &["shell:Personal"])?;
            Ok("Opened Documents".to_string())
        }
        "pictures" | "my pictures" => {
            spawn_program("explorer.exe", &["shell:My Pictures"])?;
            Ok("Opened Pictures".to_string())
        }
        "desktop" => {
            spawn_program("explorer.exe", &["shell:Desktop"])?;
            Ok("Opened Desktop folder".to_string())
        }
        "this pc" | "my computer" => {
            spawn_program("explorer.exe", &["shell:MyComputerFolder"])?;
            Ok("Opened This PC".to_string())
        }
        "control panel" => {
            spawn_program("control.exe", &[])?;
            Ok("Opened Control Panel".to_string())
        }
        "settings" | "windows settings" => {
            app.opener()
                .open_url("ms-settings:", None::<&str>)
                .or_else(|_| spawn_program("explorer.exe", &["ms-settings:"]))
                .map_err(|e| format!("Failed to open Windows Settings: {}", e))?;
            Ok("Opened Windows Settings".to_string())
        }
        "terminal" | "powershell" | "windows terminal" => {
            spawn_program("wt.exe", &[])
                .or_else(|_| spawn_program("powershell.exe", &[]))?;
            Ok("Opened Terminal".to_string())
        }
        "chrome" | "google chrome" => {
            let mut candidates = vec![
                r"C:\Program Files\Google\Chrome\Application\chrome.exe".to_string(),
                r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe".to_string(),
            ];
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                candidates.push(format!(r"{}\Google\Chrome\Application\chrome.exe", local));
            }
            if let Some(res) = try_existing_paths(&candidates) {
                res?;
            } else {
                spawn_program("chrome.exe", &[])
                    .or_else(|_| spawn_cmd_start("chrome"))?;
            }
            Ok("Opened Google Chrome".to_string())
        }
        "edge" | "microsoft edge" => {
            let candidates = vec![
                r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe".to_string(),
                r"C:\Program Files\Microsoft\Edge\Application\msedge.exe".to_string(),
            ];
            if let Some(res) = try_existing_paths(&candidates) {
                res?;
            } else {
                spawn_program("msedge.exe", &[])
                    .or_else(|_| spawn_cmd_start("msedge"))?;
            }
            Ok("Opened Microsoft Edge".to_string())
        }
        "vscode" | "vs code" | "visual studio code" => {
            let mut candidates = vec![
                r"C:\Program Files\Microsoft VS Code\Code.exe".to_string(),
            ];
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                candidates.push(format!(r"{}\Programs\Microsoft VS Code\Code.exe", local));
            }
            if let Some(res) = try_existing_paths(&candidates) {
                res?;
            } else {
                spawn_cmd_start("code")?;
            }
            Ok("Opened Visual Studio Code".to_string())
        }
        "spotify" => {
            let mut candidates = Vec::new();
            if let Ok(roaming) = std::env::var("APPDATA") {
                candidates.push(format!(r"{}\Spotify\Spotify.exe", roaming));
            }
            if let Some(res) = try_existing_paths(&candidates) {
                res?;
            } else {
                app.opener()
                    .open_url("spotify:", None::<&str>)
                    .or_else(|_| spawn_program("Spotify.exe", &[]))
                    .map_err(|e| format!("Failed to open Spotify: {}", e))?;
            }
            Ok("Opened Spotify".to_string())
        }
        "paint" => {
            spawn_program("mspaint.exe", &[])?;
            Ok("Opened Paint".to_string())
        }
        "snipping tool" => {
            spawn_program("SnippingTool.exe", &[])?;
            Ok("Opened Snipping Tool".to_string())
        }
        "task manager" => {
            spawn_program("taskmgr.exe", &[])?;
            Ok("Opened Task Manager".to_string())
        }
        "figma" => {
            let mut candidates = Vec::new();
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                candidates.push(format!(r"{}\Figma\Figma.exe", local));
            }
            if let Some(res) = try_existing_paths(&candidates) {
                res?;
                Ok("Opened Figma Desktop".to_string())
            } else {
                app.opener()
                    .open_url("https://www.figma.com", None::<&str>)
                    .map_err(|e| format!("Failed to open Figma: {}", e))?;
                Ok("Opened Figma Web".to_string())
            }
        }
        _ => find_and_launch_shortcut(&app_name),
    }
    }
}

static LAST_OPENED_URL: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();

#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<String, String> {
    let raw = url.trim();
    if raw.is_empty() {
        return Err("URL cannot be empty.".to_string());
    }
    if raw.chars().any(|c| c.is_whitespace()) {
        return Err("URL must not contain whitespace.".to_string());
    }

    let candidate = if raw.contains(':') {
        raw.to_string()
    } else {
        format!("https://{}", raw)
    };

    let parsed = tauri::Url::parse(&candidate)
        .map_err(|_| format!("Invalid URL '{}'.", raw))?;

    if parsed.scheme() != "https" {
        return Err(format!(
            "Only https:// URLs are allowed (rejected '{}').",
            parsed.scheme()
        ));
    }

    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err("URL must include a valid host.".to_string());
    }

    let normalized = parsed.as_str().trim_end_matches('/').to_lowercase();
    let guard_lock = LAST_OPENED_URL.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = guard_lock.lock() {
        if let Some((prev_url, when)) = guard.as_ref() {
            if prev_url == &normalized && when.elapsed() < Duration::from_millis(2500) {
                return Ok(format!("Already opened {}", parsed.as_str()));
            }
        }
        *guard = Some((normalized, Instant::now()));
    }

    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| format!("Failed to open URL: {}", e))?;

    Ok(format!("Opened {}", parsed.as_str()))
}

#[cfg(windows)]
mod win_mgmt {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetSystemMetrics, GetWindowLongW, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, MoveWindow, PostMessageW,
        SetForegroundWindow, ShowWindow, SystemParametersInfoW, GWL_EXSTYLE, SM_CXSCREEN,
        SM_CYSCREEN, SPI_GETWORKAREA, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE, SW_SHOW, WM_CLOSE,
        WS_EX_TOOLWINDOW,
    };

    struct EnumState {
        self_pid: u32,
        windows: Vec<(HWND, String)>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        unsafe {
            if IsWindowVisible(hwnd) == 0 {
                return 1;
            }
            let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
            if (ex_style as u32 & WS_EX_TOOLWINDOW) != 0 {
                return 1;
            }

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            let state = &mut *(lparam as *mut EnumState);
            if pid == state.self_pid {
                return 1;
            }

            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return 1;
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let read = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if read <= 0 {
                return 1;
            }
            let title = String::from_utf16_lossy(&buf[..read as usize]).trim().to_string();
            if title.is_empty() || title == "Program Manager" {
                return 1;
            }
            let labeled = if IsIconic(hwnd) != 0 {
                format!("{} [minimized]", title)
            } else {
                title
            };
            state.windows.push((hwnd, labeled));
            1
        }
    }

    fn collect_windows() -> Vec<(HWND, String)> {
        let mut state = EnumState {
            self_pid: std::process::id(),
            windows: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(enum_proc), &mut state as *mut EnumState as LPARAM);
        }
        state.windows
    }

    pub fn list_windows() -> Result<Vec<String>, String> {
        let mut titles = Vec::new();
        for (_, title) in collect_windows() {
            if !titles.contains(&title) {
                titles.push(title);
            }
        }
        Ok(titles)
    }

    pub fn manage(title_query: &str, action: &str) -> Result<String, String> {
        let query = title_query.trim().to_lowercase();
        if query.is_empty() {
            return Err("Window title query cannot be empty.".to_string());
        }
        let act = action.trim().to_lowercase();
        let valid_actions = [
            "focus",
            "minimize",
            "maximize",
            "restore",
            "snap_left",
            "snap_right",
            "close",
        ];
        if !valid_actions.contains(&act.as_str()) {
            return Err(format!(
                "Unsupported action '{}'. Valid actions: focus, minimize, maximize, restore, snap_left, snap_right, close.",
                action
            ));
        }

        let windows = collect_windows();
        let matches: Vec<(HWND, String)> = windows
            .into_iter()
            .filter(|(_, t)| t.to_lowercase().contains(&query))
            .collect();
        if matches.is_empty() {
            return Err(format!("No open window found matching '{}'.", title_query.trim()));
        }

        if act == "close" {
            // Prefer exact or app-suffix match (e.g. "... - Chrome") and close only the best match
            // so a broad query never accidentally closes unrelated IDE/browser windows.
            let mut scored: Vec<(i32, HWND, String)> = matches
                .into_iter()
                .map(|(hwnd, title)| {
                    let tl = title.to_lowercase();
                    let score = if tl == query {
                        0
                    } else if tl.ends_with(&format!(" - {}", query))
                        || tl.ends_with(&format!(" — {}", query))
                        || tl.starts_with(&query)
                    {
                        1
                    } else {
                        2
                    };
                    (score, hwnd, title)
                })
                .collect();
            scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.2.len().cmp(&b.2.len())));
            let (_, hwnd, matched_title) = scored.into_iter().next().unwrap();
            unsafe {
                PostMessageW(hwnd, WM_CLOSE, 0, 0);
            }
            return Ok(format!("Closed window '{}'", matched_title));
        }

        let (hwnd, matched_title) = matches.into_iter().next().unwrap();

        unsafe {
            match act.as_str() {
                "focus" => {
                    if IsIconic(hwnd) != 0 {
                        ShowWindow(hwnd, SW_RESTORE);
                    } else {
                        ShowWindow(hwnd, SW_SHOW);
                    }
                    SetForegroundWindow(hwnd);
                }
                "minimize" => {
                    ShowWindow(hwnd, SW_MINIMIZE);
                }
                "maximize" => {
                    ShowWindow(hwnd, SW_MAXIMIZE);
                    SetForegroundWindow(hwnd);
                }
                "restore" => {
                    ShowWindow(hwnd, SW_RESTORE);
                    SetForegroundWindow(hwnd);
                }
                "close" => {
                    PostMessageW(hwnd, WM_CLOSE, 0, 0);
                }
                "snap_left" | "snap_right" => {
                    ShowWindow(hwnd, SW_RESTORE);
                    let mut rect = RECT {
                        left: 0,
                        top: 0,
                        right: GetSystemMetrics(SM_CXSCREEN),
                        bottom: GetSystemMetrics(SM_CYSCREEN),
                    };
                    let _ = SystemParametersInfoW(
                        SPI_GETWORKAREA,
                        0,
                        &mut rect as *mut RECT as *mut _,
                        0,
                    );
                    let work_w = (rect.right - rect.left).max(200);
                    let work_h = (rect.bottom - rect.top).max(200);
                    let half_w = work_w / 2;
                    if act == "snap_left" {
                        MoveWindow(hwnd, rect.left, rect.top, half_w, work_h, 1);
                    } else {
                        MoveWindow(hwnd, rect.left + half_w, rect.top, work_w - half_w, work_h, 1);
                    }
                    SetForegroundWindow(hwnd);
                }
                _ => unreachable!(),
            }
        }

        Ok(format!("Applied '{}' to window '{}'", act, matched_title))
    }

    pub fn primary_screen_size() -> (i32, i32) {
        unsafe {
            (
                GetSystemMetrics(SM_CXSCREEN).max(1),
                GetSystemMetrics(SM_CYSCREEN).max(1),
            )
        }
    }
}

#[cfg(target_os = "macos")]
mod mac_mgmt {
    use std::path::PathBuf;
    use std::process::Command;

    fn run_osascript(script: &str) -> Result<String, String> {
        let out = Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|e| format!("Failed to run osascript: {}", e))?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    fn escape_applescript(s: &str) -> String {
        s.replace('\\', "\\\\").replace('"', "\\\"")
    }

    fn find_macos_app(query: &str) -> Option<(String, PathBuf)> {
        let mut dirs = vec![
            PathBuf::from("/Applications"),
            PathBuf::from("/System/Applications"),
            PathBuf::from("/System/Applications/Utilities"),
        ];
        if let Ok(home) = std::env::var("HOME") {
            dirs.push(PathBuf::from(&home).join("Applications"));
        }

        let mut apps: Vec<(String, PathBuf)> = Vec::new();
        for dir in dirs {
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("app")).unwrap_or(false) {
                        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                            apps.push((stem.to_string(), path));
                        }
                    }
                }
            }
        }

        let q = query.trim().to_lowercase();
        apps.iter()
            .find(|(n, _)| n.to_lowercase() == q)
            .or_else(|| apps.iter().find(|(n, _)| n.to_lowercase().contains(&q)))
            .cloned()
    }

    pub fn open_app(app_name: &str) -> Result<String, String> {
        let raw = app_name.trim();
        let norm = raw.to_lowercase();
        let home = std::env::var("HOME").unwrap_or_default();

        // Special macOS folders
        let folder_path: Option<(&str, PathBuf)> = match norm.as_str() {
            "downloads" => Some(("Downloads", PathBuf::from(&home).join("Downloads"))),
            "documents" | "my documents" => Some(("Documents", PathBuf::from(&home).join("Documents"))),
            "pictures" | "my pictures" => Some(("Pictures", PathBuf::from(&home).join("Pictures"))),
            "desktop" => Some(("Desktop", PathBuf::from(&home).join("Desktop"))),
            "trash" | "recycle bin" | "recycling bin" => Some(("Trash", PathBuf::from(&home).join(".Trash"))),
            _ => None,
        };
        if let Some((label, path)) = folder_path {
            Command::new("open")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to open {}: {}", label, e))?;
            return Ok(format!("Opened {}", label));
        }

        let mapped = match norm.as_str() {
            "calculator" | "calc" => "Calculator",
            "notepad" | "notes" => "Notes",
            "explorer" | "file explorer" | "files" | "finder" => "Finder",
            "settings" | "system settings" | "system preferences" | "control panel" => "System Settings",
            "terminal" | "powershell" | "windows terminal" => "Terminal",
            "chrome" | "google chrome" => "Google Chrome",
            "safari" => "Safari",
            "edge" | "microsoft edge" => "Microsoft Edge",
            "vscode" | "vs code" | "visual studio code" => "Visual Studio Code",
            "spotify" => "Spotify",
            "figma" => "Figma",
            "activity monitor" | "task manager" => "Activity Monitor",
            _ => raw,
        };

        // Try exact / mapped macOS app name first
        let status = Command::new("open").args(["-a", mapped]).status();
        if matches!(status, Ok(s) if s.success()) {
            return Ok(format!("Opened {}", mapped));
        }

        // Fallback: fuzzy search /Applications and ~/Applications
        if let Some((name, path)) = find_macos_app(raw) {
            Command::new("open")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to open {}: {}", name, e))?;
            return Ok(format!("Opened {}", name));
        }

        Err(format!("Could not find a macOS application matching '{}'.", raw))
    }

    pub fn list_windows() -> Result<Vec<String>, String> {
        let script = r#"
            tell application "System Events"
                set outList to {}
                repeat with p in (every application process whose visible is true)
                    set pName to name of p
                    if pName is not "Aegis" and pName is not "aegis" then
                        try
                            set wNames to name of every window of p
                            if (count of wNames) > 0 then
                                repeat with wn in wNames
                                    if wn is not "" then
                                        set end of outList to (wn as text) & " - " & pName
                                    else
                                        set end of outList to pName
                                    end if
                                end repeat
                            else
                                set end of outList to pName
                            end if
                        on error
                            set end of outList to pName
                        end try
                    end if
                end repeat
                set AppleScript's text item delimiters to linefeed
                return outList as text
            end tell
        "#;
        let out = run_osascript(script)?;
        let mut titles = Vec::new();
        for line in out.lines() {
            let clean = line.trim().to_string();
            if !clean.is_empty() && !titles.contains(&clean) {
                titles.push(clean);
            }
        }
        Ok(titles)
    }

    pub fn manage(title_query: &str, action: &str) -> Result<String, String> {
        let query = title_query.trim().to_lowercase();
        if query.is_empty() {
            return Err("Window title query cannot be empty.".to_string());
        }
        let act = action.trim().to_lowercase();
        let windows = list_windows()?;
        let matched = windows
            .into_iter()
            .find(|t| t.to_lowercase().contains(&query))
            .ok_or_else(|| format!("No open window found matching '{}'.", title_query.trim()))?;

        // Extract app name (after last " - " if present)
        let app_name = matched
            .rsplit_once(" - ")
            .map(|(_, app)| app.trim())
            .unwrap_or(matched.as_str());
        let esc_app = escape_applescript(app_name);

        let script = match act.as_str() {
            "focus" | "restore" => format!(r#"tell application "{}" to activate"#, esc_app),
            "minimize" => format!(
                r#"tell application "System Events" to tell process "{}" to set value of attribute "AXMinimized" of front window to true"#,
                esc_app
            ),
            "maximize" => format!(
                r#"
                tell application "Finder" to set b to bounds of window of desktop
                tell application "{}"
                    activate
                    try
                        set bounds of front window to b
                    end try
                end tell
                "#,
                esc_app
            ),
            "snap_left" => format!(
                r#"
                tell application "Finder" to set b to bounds of window of desktop
                set w to (item 3 of b) / 2
                tell application "{}"
                    activate
                    try
                        set bounds of front window to {{0, 25, w, item 4 of b}}
                    end try
                end tell
                "#,
                esc_app
            ),
            "snap_right" => format!(
                r#"
                tell application "Finder" to set b to bounds of window of desktop
                set w to (item 3 of b) / 2
                tell application "{}"
                    activate
                    try
                        set bounds of front window to {{w, 25, item 3 of b, item 4 of b}}
                    end try
                end tell
                "#,
                esc_app
            ),
            "close" => format!(
                r#"
                tell application "{}"
                    try
                        close front window
                    on error
                        quit
                    end try
                end tell
                "#,
                esc_app
            ),
            _ => {
                return Err(format!(
                    "Unsupported action '{}'. Valid actions: focus, minimize, maximize, restore, snap_left, snap_right, close.",
                    action
                ));
            }
        };

        run_osascript(&script)?;
        Ok(format!("Applied '{}' to '{}'", act, matched))
    }
}

#[tauri::command]
fn list_open_windows(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let mut titles: Vec<String> = Vec::new();
    for (label, win) in app.webview_windows() {
        if label == "main" {
            continue;
        }
        if win.is_visible().unwrap_or(false) {
            let title = win
                .title()
                .ok()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| label.clone());
            if !titles.contains(&title) {
                titles.push(title);
            }
        }
    }

    #[cfg(windows)]
    {
        if let Ok(ext) = win_mgmt::list_windows() {
            for t in ext {
                if !titles.contains(&t) {
                    titles.push(t);
                }
            }
        }
        Ok(titles)
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(ext) = mac_mgmt::list_windows() {
            for t in ext {
                if !titles.contains(&t) {
                    titles.push(t);
                }
            }
        }
        Ok(titles)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Ok(titles)
    }
}

#[tauri::command]
fn manage_window(app: tauri::AppHandle, title_query: String, action: String) -> Result<String, String> {
    let query = title_query.trim().to_lowercase();
    let act = action.trim().to_lowercase();

    // First check Aegis's own secondary panel windows (e.g. Aegis Dashboard, Plug-ins, Upload Files),
    // never touching the main orb window.
    if !query.is_empty() {
        let mut panel_match: Option<(String, tauri::WebviewWindow)> = None;
        for (label, win) in app.webview_windows() {
            if label == "main" {
                continue;
            }
            let title = win.title().unwrap_or_else(|_| label.clone());
            let title_l = title.to_lowercase();
            let label_l = label.to_lowercase();
            let is_match = title_l.contains(&query)
                || label_l.contains(&query)
                || (query.contains("aegis") && label_l.starts_with("panel-"))
                || (query.contains("dashboard") && label_l == "panel-dashboard")
                || (query.contains("plugin") && label_l == "panel-plugins")
                || (query.contains("upload") && label_l == "panel-upload");
            if is_match {
                panel_match = Some((title, win));
                break;
            }
        }

        if let Some((matched_title, win)) = panel_match {
            match act.as_str() {
                "close" => {
                    let _ = win.close();
                    return Ok(format!("Closed window '{}'", matched_title));
                }
                "focus" => {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                    return Ok(format!("Focused window '{}'", matched_title));
                }
                "minimize" => {
                    let _ = win.minimize();
                    return Ok(format!("Minimized window '{}'", matched_title));
                }
                "maximize" => {
                    let _ = win.maximize();
                    return Ok(format!("Maximized window '{}'", matched_title));
                }
                "restore" => {
                    let _ = win.unminimize();
                    let _ = win.show();
                    return Ok(format!("Restored window '{}'", matched_title));
                }
                _ => {}
            }
        } else if query.contains("aegis") {
            return Err("No open Aegis panel window found.".to_string());
        }
    }

    #[cfg(windows)]
    {
        win_mgmt::manage(&title_query, &action)
    }
    #[cfg(target_os = "macos")]
    {
        mac_mgmt::manage(&title_query, &action)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (title_query, action);
        Err("Window management is only supported on Windows and macOS.".to_string())
    }
}

#[tauri::command]
fn desktop_click(x: i32, y: i32, button: String, double_click: bool) -> Result<String, String> {
    let nx = x.clamp(0, 1000);
    let ny = y.clamp(0, 1000);
    if nx >= 965 && ny <= 35 {
        return Err(
            "Blocked accidental click in the top-right window Close (X) button area (x>=965, y<=35). Click lower below the titlebar or use open_url."
                .to_string(),
        );
    }
    let btn = match button.trim().to_lowercase().as_str() {
        "" | "left" => Button::Left,
        "right" => Button::Right,
        "middle" => Button::Middle,
        other => {
            return Err(format!(
                "Unsupported mouse button '{}'. Use left, right, or middle.",
                other
            ))
        }
    };

    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    let (screen_w, screen_h) = enigo.main_display().unwrap_or_else(|_| {
        #[cfg(windows)]
        {
            win_mgmt::primary_screen_size()
        }
        #[cfg(not(windows))]
        {
            (1920, 1080)
        }
    });

    let px = ((nx as f64 / 1000.0) * (screen_w.max(1) - 1) as f64).round() as i32;
    let py = ((ny as f64 / 1000.0) * (screen_h.max(1) - 1) as f64).round() as i32;

    enigo
        .move_mouse(px, py, Coordinate::Abs)
        .map_err(|e| e.to_string())?;
    enigo
        .button(btn, Direction::Click)
        .map_err(|e| e.to_string())?;
    if double_click {
        thread::sleep(Duration::from_millis(45));
        enigo
            .button(btn, Direction::Click)
            .map_err(|e| e.to_string())?;
    }

    Ok(format!(
        "{} {:?} at ({}, {}) -> ({}px, {}px)",
        if double_click { "Double-clicked" } else { "Clicked" },
        btn,
        nx,
        ny,
        px,
        py
    ))
}

#[tauri::command]
fn desktop_type(text: String, press_enter: bool) -> Result<String, String> {
    if text.is_empty() && !press_enter {
        return Err("Nothing to type.".to_string());
    }
    if text.chars().count() > 2000 {
        return Err("Text exceeds the 2000-character safety limit.".to_string());
    }

    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    if !text.is_empty() {
        enigo.text(&text).map_err(|e| e.to_string())?;
    }
    if press_enter {
        enigo
            .key(Key::Return, Direction::Click)
            .map_err(|e| e.to_string())?;
    }

    Ok(format!(
        "Typed {} character(s){}",
        text.chars().count(),
        if press_enter { " + Enter" } else { "" }
    ))
}

#[tauri::command]
fn desktop_scroll(direction: String, amount: i32) -> Result<String, String> {
    let dir = direction.trim().to_lowercase();
    if dir != "up" && dir != "down" {
        return Err("Scroll direction must be 'up' or 'down'.".to_string());
    }
    let notches = amount.clamp(1, 15);
    let delta = if dir == "down" { notches } else { -notches };

    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    enigo
        .scroll(delta, Axis::Vertical)
        .map_err(|e| e.to_string())?;

    Ok(format!("Scrolled {} by {} notch(es)", dir, notches))
}

fn parse_key_name(name: &str) -> Result<Key, String> {
    match name {
        "ctrl" | "control" => Ok(Key::Control),
        "shift" => Ok(Key::Shift),
        "alt" => Ok(Key::Alt),
        "win" | "meta" | "super" => Ok(Key::Meta),
        "tab" => Ok(Key::Tab),
        "enter" | "return" => Ok(Key::Return),
        "esc" | "escape" => Ok(Key::Escape),
        "space" => Ok(Key::Space),
        "backspace" => Ok(Key::Backspace),
        "delete" | "del" => Ok(Key::Delete),
        "up" | "arrowup" => Ok(Key::UpArrow),
        "down" | "arrowdown" => Ok(Key::DownArrow),
        "left" | "arrowleft" => Ok(Key::LeftArrow),
        "right" | "arrowright" => Ok(Key::RightArrow),
        "home" => Ok(Key::Home),
        "end" => Ok(Key::End),
        "pageup" => Ok(Key::PageUp),
        "pagedown" => Ok(Key::PageDown),
        "f1" => Ok(Key::F1),
        "f2" => Ok(Key::F2),
        "f3" => Ok(Key::F3),
        "f4" => Ok(Key::F4),
        "f5" => Ok(Key::F5),
        "f6" => Ok(Key::F6),
        "f7" => Ok(Key::F7),
        "f8" => Ok(Key::F8),
        "f9" => Ok(Key::F9),
        "f10" => Ok(Key::F10),
        "f11" => Ok(Key::F11),
        "f12" => Ok(Key::F12),
        s if s.chars().count() == 1 => {
            let c = s.chars().next().unwrap();
            if c.is_ascii_alphanumeric() {
                Ok(Key::Unicode(c))
            } else {
                Err(format!("Unsupported hotkey character '{}'.", s))
            }
        }
        other => Err(format!("Unsupported key '{}'.", other)),
    }
}

#[tauri::command]
fn desktop_hotkey(keys: Vec<String>) -> Result<String, String> {
    if keys.is_empty() || keys.len() > 4 {
        return Err("Provide between 1 and 4 keys for a hotkey.".to_string());
    }

    let normalized: Vec<String> = keys
        .iter()
        .map(|k| k.trim().to_lowercase())
        .filter(|k| !k.is_empty())
        .collect();

    if normalized.is_empty() {
        return Err("Provide at least one valid key.".to_string());
    }

    let has = |targets: &[&str]| normalized.iter().any(|k| targets.contains(&k.as_str()));
    let has_alt = has(&["alt"]);
    let has_ctrl = has(&["ctrl", "control"]);
    let has_win = has(&["win", "meta", "super"]);

    if (has_alt && has(&["f4"]))
        || (has_win && has(&["r", "l", "x"]))
        || (has_ctrl && has_alt && has(&["del", "delete"]))
    {
        return Err(format!(
            "Blocked unsafe hotkey combination: {}",
            normalized.join("+")
        ));
    }

    let mut parsed_keys = Vec::with_capacity(normalized.len());
    for k in &normalized {
        parsed_keys.push(parse_key_name(k)?);
    }

    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    let mut pressed = Vec::new();
    let result: Result<(), String> = (|| {
        if parsed_keys.len() == 1 {
            enigo
                .key(parsed_keys[0], Direction::Click)
                .map_err(|e| e.to_string())?;
        } else {
            for &key in &parsed_keys[..parsed_keys.len() - 1] {
                enigo
                    .key(key, Direction::Press)
                    .map_err(|e| e.to_string())?;
                pressed.push(key);
            }
            let last = *parsed_keys.last().unwrap();
            enigo
                .key(last, Direction::Click)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })();

    for key in pressed.into_iter().rev() {
        let _ = enigo.key(key, Direction::Release);
    }

    result?;
    Ok(format!("Pressed hotkey {}", normalized.join("+")))
}

fn resolve_safe_home_path(raw: &str) -> Result<std::path::PathBuf, String> {
    let home_str = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "Could not determine user home directory.".to_string())?;
    let home = std::fs::canonicalize(&home_str)
        .map_err(|e| format!("Failed to resolve home directory: {}", e))?;

    let trimmed = raw.trim();
    let candidate = if trimmed.is_empty() || trimmed == "~" {
        home.clone()
    } else if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        home.join(rest)
    } else {
        let p = Path::new(trimmed);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            home.join(p)
        }
    };

    let canonical = std::fs::canonicalize(&candidate)
        .map_err(|_| format!("Path not found: '{}'.", trimmed))?;

    if !canonical.starts_with(&home) {
        return Err("Access denied: path must be inside your user home directory.".to_string());
    }

    let lower = canonical.to_string_lossy().to_lowercase();
    for blocked in ["\\.ssh", "/.ssh", "\\.aws", "/.aws", "\\.gnupg", "/.gnupg", "\\credentials"] {
        if lower.contains(blocked) {
            return Err("Access denied: sensitive directory is protected.".to_string());
        }
    }

    Ok(canonical)
}

#[tauri::command]
fn fs_list_dir(path: String) -> Result<Vec<String>, String> {
    let dir = resolve_safe_home_path(&path)?;
    if !dir.is_dir() {
        return Err(format!("'{}' is not a directory.", path.trim()));
    }
    let mut entries = Vec::new();
    let read = std::fs::read_dir(&dir).map_err(|e| format!("Failed to read directory: {}", e))?;
    for item in read.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        let is_dir = item.file_type().map(|t| t.is_dir()).unwrap_or(false);
        entries.push(if is_dir { format!("[dir] {}", name) } else { name });
    }
    entries.sort_by_key(|s| s.to_lowercase());
    if entries.len() > 50 {
        entries.truncate(50);
        entries.push("... (truncated to 50 entries)".to_string());
    }
    Ok(entries)
}

#[tauri::command]
fn fs_read_file(path: String) -> Result<String, String> {
    let file = resolve_safe_home_path(&path)?;
    if !file.is_file() {
        return Err(format!("'{}' is not a file.", path.trim()));
    }
    let bytes = std::fs::read(&file).map_err(|e| format!("Failed to read file: {}", e))?;
    let max_bytes = 16_384;
    let truncated = bytes.len() > max_bytes;
    let slice = if truncated { &bytes[..max_bytes] } else { &bytes[..] };
    let mut text = String::from_utf8_lossy(slice).to_string();
    if truncated {
        text.push_str("\n...[truncated]");
    }
    Ok(text)
}

#[tauri::command]
fn read_clipboard() -> Result<String, String> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| format!("Failed to access clipboard: {}", e))?;
    let text = clipboard
        .get_text()
        .map_err(|e| format!("Clipboard has no readable text: {}", e))?;
    let max_chars = 16_000;
    if text.chars().count() > max_chars {
        let truncated: String = text.chars().take(max_chars).collect();
        Ok(format!("{}\n...[truncated]", truncated))
    } else {
        Ok(text)
    }
}

#[tauri::command]
fn write_clipboard(text: String) -> Result<String, String> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| format!("Failed to access clipboard: {}", e))?;
    let len = text.chars().count();
    clipboard
        .set_text(text)
        .map_err(|e| format!("Failed to write to clipboard: {}", e))?;
    Ok(format!("Copied {} character(s) to clipboard", len))
}

#[tauri::command]
fn mcp_connect_server(config: mcp::McpServerConfig) -> Result<Vec<mcp::McpToolInfo>, String> {
    mcp::connect_server(config)
}

#[tauri::command]
fn mcp_disconnect_server(server_id: String) -> Result<String, String> {
    mcp::disconnect_server(&server_id)
}

#[tauri::command]
fn mcp_list_tools() -> Vec<mcp::McpToolInfo> {
    mcp::list_all_tools()
}

#[tauri::command]
fn mcp_call_tool(
    server_id: String,
    tool_name: String,
    arguments: serde_json::Value,
) -> Result<serde_json::Value, String> {
    mcp::call_tool(&server_id, &tool_name, arguments)
}

#[tauri::command]
fn get_autostart_enabled(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_autostart::ManagerExt;
        app.autolaunch().is_enabled().map_err(|e| e.to_string())
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = app;
        Ok(false)
    }
}

#[tauri::command]
fn set_autostart_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_autostart::ManagerExt;
        let mgr = app.autolaunch();
        if enabled {
            mgr.enable().map_err(|e| e.to_string())?;
        } else {
            mgr.disable().map_err(|e| e.to_string())?;
        }
        mgr.is_enabled().map_err(|e| e.to_string())
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (app, enabled);
        Ok(false)
    }
}

static HTTP_CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();

fn shared_http_client() -> &'static reqwest::blocking::Client {
    HTTP_CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(45))
            .build()
            .expect("Failed to build shared HTTP client")
    })
}

#[tauri::command]
fn anthropic_messages(
    api_key: String,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("Missing Anthropic API key.".to_string());
    }
    let resp = shared_http_client()
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .map_err(|e| format!("Anthropic request failed: {}", e))?;
    let status = resp.status();
    let val: serde_json::Value = resp
        .json()
        .map_err(|e| format!("Invalid Anthropic JSON: {}", e))?;
    if !status.is_success() {
        let msg = val
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("Anthropic API error");
        return Err(format!("HTTP {}: {}", status.as_u16(), msg));
    }
    Ok(val)
}

#[tauri::command]
fn openai_realtime_session(
    api_key: String,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("Missing OpenAI API key.".to_string());
    }
    let resp = shared_http_client()
        .post("https://api.openai.com/v1/realtime/client_secrets")
        .header("Authorization", format!("Bearer {}", key))
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .map_err(|e| format!("OpenAI session request failed: {}", e))?;
    let status = resp.status();
    let val: serde_json::Value = resp
        .json()
        .map_err(|e| format!("Invalid OpenAI JSON: {}", e))?;
    if !status.is_success() {
        let msg = val
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("OpenAI API error");
        return Err(format!("HTTP {}: {}", status.as_u16(), msg));
    }
    Ok(val)
}

#[tauri::command]
fn openai_vision_inspect(
    api_key: String,
    image_b64: String,
    question: String,
) -> Result<String, String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("Missing OpenAI API key.".to_string());
    }
    let prompt = if question.trim().is_empty() {
        "Describe clearly and accurately what is currently visible on this Windows desktop screen: active apps, window titles, key text, and main visual elements."
    } else {
        question.trim()
    };
    let full_prompt = format!(
        "{}\n\nNote: If asked where a UI button/element is, provide its center in normalized 0..1000 coordinates (x: 0=left..1000=right, y: 0=top..1000=bottom). Never point to the top-right Windows close button (x>=965, y<=35).",
        prompt
    );
    let body = serde_json::json!({
        "model": "gpt-4o-mini",
        "max_tokens": 350,
        "messages": [
            {
                "role": "user",
                "content": [
                    { "type": "text", "text": full_prompt },
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": format!("data:image/jpeg;base64,{}", image_b64),
                            "detail": "high"
                        }
                    }
                ]
            }
        ]
    });
    let resp = shared_http_client()
        .post("https://api.openai.com/v1/chat/completions")
        .header("Authorization", format!("Bearer {}", key))
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .map_err(|e| format!("OpenAI vision request failed: {}", e))?;
    let status = resp.status();
    let val: serde_json::Value = resp
        .json()
        .map_err(|e| format!("Invalid OpenAI vision JSON: {}", e))?;
    if !status.is_success() {
        let msg = val
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("OpenAI vision error");
        return Err(format!("HTTP {}: {}", status.as_u16(), msg));
    }
    let content = val
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|t| t.as_str())
        .unwrap_or("No visual description returned.");
    Ok(content.to_string())
}

#[tauri::command]
fn openai_tts(api_key: String, voice: String, text: String) -> Result<String, String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("Missing OpenAI API key for HD voice.".to_string());
    }
    let input = text.trim();
    if input.is_empty() {
        return Err("Empty TTS text.".to_string());
    }
    let clean_voice = voice.trim();
    let target_voice = if clean_voice.is_empty() { "marin" } else { clean_voice };
    let body = serde_json::json!({
        "model": "gpt-4o-mini-tts",
        "voice": target_voice,
        "input": input,
        "response_format": "mp3"
    });
    let resp = shared_http_client()
        .post("https://api.openai.com/v1/audio/speech")
        .header("Authorization", format!("Bearer {}", key))
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .map_err(|e| format!("OpenAI TTS request failed: {}", e))?;
    let status = resp.status();
    if !status.is_success() {
        let err_txt = resp.text().unwrap_or_default();
        return Err(format!("OpenAI TTS HTTP {}: {}", status.as_u16(), err_txt.chars().take(160).collect::<String>()));
    }
    let bytes = resp.bytes().map_err(|e| format!("Failed reading TTS audio: {}", e))?;
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
fn media_control(action: String, steps: Option<i32>) -> Result<String, String> {
    let act = action.trim().to_lowercase();
    let count = steps.unwrap_or(3).clamp(1, 20);
    let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    match act.as_str() {
        "volume_up" => {
            for _ in 0..count {
                enigo.key(Key::VolumeUp, Direction::Click).map_err(|e| e.to_string())?;
                thread::sleep(Duration::from_millis(25));
            }
            Ok(format!("Turned volume up ({} steps)", count))
        }
        "volume_down" => {
            for _ in 0..count {
                enigo.key(Key::VolumeDown, Direction::Click).map_err(|e| e.to_string())?;
                thread::sleep(Duration::from_millis(25));
            }
            Ok(format!("Turned volume down ({} steps)", count))
        }
        "volume_mute" | "mute" => {
            enigo.key(Key::VolumeMute, Direction::Click).map_err(|e| e.to_string())?;
            Ok("Toggled system mute".to_string())
        }
        "play_pause" | "play" | "pause" => {
            enigo.key(Key::MediaPlayPause, Direction::Click).map_err(|e| e.to_string())?;
            Ok("Toggled media play/pause".to_string())
        }
        "next_track" | "next" => {
            enigo.key(Key::MediaNextTrack, Direction::Click).map_err(|e| e.to_string())?;
            Ok("Skipped to next track".to_string())
        }
        "prev_track" | "previous" | "prev" => {
            enigo.key(Key::MediaPrevTrack, Direction::Click).map_err(|e| e.to_string())?;
            Ok("Returned to previous track".to_string())
        }
        _ => Err(format!(
            "Unsupported media action '{}'. Use volume_up, volume_down, volume_mute, play_pause, next_track, or prev_track.",
            action
        )),
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MemoryItem {
    id: String,
    text: String,
    created_at: u64,
}

fn memory_file_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed creating app data dir: {}", e))?;
    Ok(dir.join("memory.json"))
}

fn load_memories(app: &tauri::AppHandle) -> Result<Vec<MemoryItem>, String> {
    let path = memory_file_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

fn save_memories(app: &tauri::AppHandle, items: &[MemoryItem]) -> Result<(), String> {
    let path = memory_file_path(app)?;
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

#[tauri::command]
fn memory_list(app: tauri::AppHandle) -> Result<Vec<MemoryItem>, String> {
    load_memories(&app)
}

#[tauri::command]
fn memory_save(app: tauri::AppHandle, text: String) -> Result<String, String> {
    let clean = text.trim();
    if clean.is_empty() {
        return Err("Memory text cannot be empty.".to_string());
    }
    let mut items = load_memories(&app)?;
    let lower = clean.to_lowercase();
    if items.iter().any(|m| m.text.to_lowercase() == lower) {
        return Ok(format!("Already remembered: {}", clean));
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    items.push(MemoryItem {
        id: format!("mem-{}", now),
        text: clean.chars().take(300).collect(),
        created_at: now,
    });
    if items.len() > 50 {
        let excess = items.len() - 50;
        items.drain(0..excess);
    }
    save_memories(&app, &items)?;
    Ok(format!("Remembered: {}", clean))
}

#[tauri::command]
fn memory_delete(app: tauri::AppHandle, query: String) -> Result<String, String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Err("Provide a memory id or keyword to forget.".to_string());
    }
    let mut items = load_memories(&app)?;
    let before = items.len();
    items.retain(|m| m.id.to_lowercase() != q && !m.text.to_lowercase().contains(&q));
    let removed = before - items.len();
    if removed == 0 {
        return Err(format!("No saved memory matched '{}'.", query.trim()));
    }
    save_memories(&app, &items)?;
    Ok(format!("Forgot {} memory item(s) matching '{}'", removed, query.trim()))
}

#[tauri::command]
fn secret_get(name: String) -> Result<String, String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Ok(String::new());
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        let entry = keyring::Entry::new("Aegis", clean).map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(val) => Ok(val),
            Err(keyring::Error::NoEntry) => Ok(String::new()),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Ok(String::new())
    }
}

#[tauri::command]
fn secret_set(name: String, value: String) -> Result<(), String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Err("Secret name cannot be empty.".to_string());
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        let entry = keyring::Entry::new("Aegis", clean).map_err(|e| e.to_string())?;
        if value.trim().is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(e.to_string()),
            }
        } else {
            entry.set_password(value.trim()).map_err(|e| e.to_string())
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = value;
        Ok(())
    }
}

#[tauri::command]
fn secret_delete(name: String) -> Result<(), String> {
    secret_set(name, String::new())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }))
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                None,
            ));
    }

    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let show_hide = MenuItem::with_id(app, "show_hide", "Show / Hide Orb", true, None::<&str>)?;
            let toggle_ghost = MenuItem::with_id(app, "toggle_ghost", "Toggle Solid / Ghost Mode", true, None::<&str>)?;
            let open_dashboard = MenuItem::with_id(app, "open_dashboard", "Open Dashboard", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Aegis", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_hide, &toggle_ghost, &open_dashboard, &quit])?;

            let mut tray_builder = TrayIconBuilder::with_id("aegis-tray")
                .tooltip("Aegis")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show_hide" => {
                        if let Some(win) = app.get_webview_window("main") {
                            if win.is_visible().unwrap_or(true) {
                                let _ = win.hide();
                            } else {
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        }
                    }
                    "toggle_ghost" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.emit("tray-toggle-ghost", ());
                        }
                    }
                    "open_dashboard" => {
                        if let Some(dash) = app.get_webview_window("panel-dashboard") {
                            let _ = dash.show();
                            let _ = dash.set_focus();
                        } else if let Some(main_win) = app.get_webview_window("main") {
                            let _ = main_win.emit("tray-open-dashboard", ());
                        }
                    }
                    "quit" => {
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
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("main") {
                            if !win.is_visible().unwrap_or(false) {
                                let _ = win.show();
                                let _ = win.set_focus();
                            } else if win.is_focused().unwrap_or(false) {
                                let _ = win.hide();
                            } else {
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            capture_screen_jpeg,
            open_app,
            open_url,
            list_open_windows,
            manage_window,
            desktop_click,
            desktop_type,
            desktop_scroll,
            desktop_hotkey,
            fs_list_dir,
            fs_read_file,
            read_clipboard,
            write_clipboard,
            mcp_connect_server,
            mcp_disconnect_server,
            mcp_list_tools,
            mcp_call_tool,
            get_autostart_enabled,
            set_autostart_enabled,
            anthropic_messages,
            openai_realtime_session,
            openai_vision_inspect,
            openai_tts,
            media_control,
            memory_list,
            memory_save,
            memory_delete,
            secret_get,
            secret_set,
            secret_delete,
            aec::aec_start,
            aec::aec_stop,
            updater::check_for_updates,
            updater::install_latest_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
