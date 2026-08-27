use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
use windows::core::BOOL;
#[cfg(windows)]
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_F9, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetCursorInfo, GetCursorPos, GetSystemMetrics, GetWindowRect,
    GetWindowTextLengthW, GetWindowTextW, IsWindowVisible, SetWindowDisplayAffinity, CURSORINFO,
    CURSOR_SHOWING, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    WDA_EXCLUDEFROMCAPTURE,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PointerSample {
    t: f64,
    x: f64,
    y: f64,
    cursor_handle: usize,
    visible: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClickEvent {
    t: f64,
    x: f64,
    y: f64,
    button: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartResult {
    project_dir: String,
    capture_mode: String,
    width: i32,
    height: i32,
    origin_x: i32,
    origin_y: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopResult {
    project_dir: String,
    media_path: String,
    duration: f64,
    width: i32,
    height: i32,
    pointer_samples: usize,
    clicks: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    active: bool,
    stop_requested: bool,
    elapsed: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTarget {
    mode: String,
    title: Option<String>,
    handle: Option<isize>,
    x: Option<i32>,
    y: Option<i32>,
    width: Option<i32>,
    height: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureWindow {
    title: String,
    handle: isize,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderRequest {
    project_dir: String,
    edit: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProjectRequest {
    project_dir: String,
    name: String,
    edit: Value,
}

struct RecordingSession {
    project_dir: PathBuf,
    project_name: String,
    capture_mode: String,
    child: Child,
    started: Instant,
    width: i32,
    height: i32,
    origin_x: i32,
    origin_y: i32,
    pointer: Arc<Mutex<Vec<PointerSample>>>,
    clicks: Arc<Mutex<Vec<ClickEvent>>>,
    running: Arc<AtomicBool>,
    stop_requested: Arc<AtomicBool>,
    ffmpeg_stdin: Arc<Mutex<Option<ChildStdin>>>,
    tracker: Option<thread::JoinHandle<()>>,
}

#[derive(Default)]
struct RecorderState(Mutex<Option<RecordingSession>>);

fn hidden_command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
}

fn show_recording_indicator(app: &tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("recording-indicator") {
        window.show().map_err(|error| error.to_string())?;
        return Ok(());
    }
    let (desktop_x, desktop_y, desktop_width, _) = capture_bounds();
    let window = WebviewWindowBuilder::new(
        app,
        "recording-indicator",
        WebviewUrl::App("index.html?recordingIndicator=1".into()),
    )
    .title("흙캡 녹화 중")
    .inner_size(238.0, 56.0)
    .position(
        (desktop_x + desktop_width - 258) as f64,
        (desktop_y + 20) as f64,
    )
    .resizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .shadow(true)
    .build()
    .map_err(|error| format!("녹화 표시창을 열지 못했습니다: {error}"))?;
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        let _ = unsafe { SetWindowDisplayAffinity(HWND(hwnd.0), WDA_EXCLUDEFROMCAPTURE) };
    }
    Ok(())
}

fn close_recording_indicator(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("recording-indicator") {
        let _ = window.destroy();
    }
}

fn default_project_root() -> Result<PathBuf, String> {
    let profile = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or_else(|| "USERPROFILE을 찾을 수 없습니다.".to_string())?;
    Ok(profile.join("Videos").join("흙캡").join("Projects"))
}

fn legacy_project_root() -> Result<PathBuf, String> {
    let profile = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or_else(|| "USERPROFILE을 찾을 수 없습니다.".to_string())?;
    Ok(profile
        .join("Videos")
        .join("Focus Capture")
        .join("Projects"))
}

fn project_roots() -> Result<Vec<PathBuf>, String> {
    Ok(vec![default_project_root()?, legacy_project_root()?])
}

fn find_ffmpeg() -> Result<String, String> {
    let status = hidden_command("ffmpeg")
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "FFmpeg를 찾지 못했습니다. PATH에 ffmpeg를 추가해 주세요.".to_string())?;
    if status.success() {
        Ok("ffmpeg".to_string())
    } else {
        Err("FFmpeg 실행에 실패했습니다.".to_string())
    }
}

#[cfg(windows)]
fn capture_bounds() -> (i32, i32, i32, i32) {
    unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    }
}

#[cfg(not(windows))]
fn capture_bounds() -> (i32, i32, i32, i32) {
    (0, 0, 1920, 1080)
}

#[cfg(windows)]
unsafe extern "system" fn collect_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }
    let title_length = GetWindowTextLengthW(hwnd);
    if title_length <= 0 {
        return BOOL(1);
    }
    let mut title_buffer = vec![0_u16; title_length as usize + 1];
    let copied = GetWindowTextW(hwnd, &mut title_buffer);
    if copied <= 0 {
        return BOOL(1);
    }
    let title = String::from_utf16_lossy(&title_buffer[..copied as usize]);
    if title.trim().is_empty() || title == "Program Manager" {
        return BOOL(1);
    }
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() {
        return BOOL(1);
    }
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    if width < 160 || height < 100 {
        return BOOL(1);
    }
    let windows = &mut *(lparam.0 as *mut Vec<CaptureWindow>);
    windows.push(CaptureWindow {
        title,
        handle: hwnd.0 as isize,
        x: rect.left,
        y: rect.top,
        width,
        height,
    });
    BOOL(1)
}

#[tauri::command]
fn list_capture_windows() -> Result<Vec<CaptureWindow>, String> {
    #[cfg(windows)]
    {
        let mut result: Vec<CaptureWindow> = Vec::new();
        unsafe {
            EnumWindows(Some(collect_window), LPARAM(&mut result as *mut _ as isize))
                .map_err(|error| error.to_string())?;
        }
        result.sort_by(|left, right| left.title.to_lowercase().cmp(&right.title.to_lowercase()));
        result.dedup_by(|left, right| left.handle == right.handle);
        Ok(result)
    }
    #[cfg(not(windows))]
    {
        Ok(Vec::new())
    }
}

#[tauri::command]
fn open_region_selector() -> Result<Value, String> {
    let (x, y, width, height) = capture_bounds();
    let preview_dir = std::env::temp_dir().join("heukcap");
    fs::create_dir_all(&preview_dir).map_err(|error| error.to_string())?;
    let preview_path = preview_dir.join("region-preview.png");
    let output = hidden_command(find_ffmpeg()?)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "gdigrab",
            "-draw_mouse",
            "1",
            "-framerate",
            "1",
            "-i",
            "desktop",
            "-frames:v",
            "1",
        ])
        .arg(&preview_path)
        .output()
        .map_err(|error| format!("화면 미리보기를 만들지 못했습니다: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "화면 미리보기 캡처 실패: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(json!({
        "x": x,
        "y": y,
        "width": width,
        "height": height,
        "imagePath": preview_path.to_string_lossy(),
    }))
}

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn spawn_tracker(
    app: tauri::AppHandle,
    started: Instant,
    origin_x: i32,
    origin_y: i32,
    width: i32,
    height: i32,
    pointer: Arc<Mutex<Vec<PointerSample>>>,
    clicks: Arc<Mutex<Vec<ClickEvent>>>,
    running: Arc<AtomicBool>,
    stop_requested: Arc<AtomicBool>,
    ffmpeg_stdin: Arc<Mutex<Option<ChildStdin>>>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut previous_buttons = [false; 3];
        let mut previous_f9 = false;
        while running.load(Ordering::Relaxed) {
            let t = started.elapsed().as_secs_f64();
            let mut point = POINT::default();
            let mut info = CURSORINFO {
                cbSize: std::mem::size_of::<CURSORINFO>() as u32,
                ..Default::default()
            };
            unsafe {
                let _ = GetCursorPos(&mut point);
                let _ = GetCursorInfo(&mut info);
            }
            let x = ((point.x - origin_x) as f64).clamp(0.0, (width - 1).max(0) as f64);
            let y = ((point.y - origin_y) as f64).clamp(0.0, (height - 1).max(0) as f64);
            if let Ok(mut samples) = pointer.lock() {
                samples.push(PointerSample {
                    t,
                    x,
                    y,
                    cursor_handle: info.hCursor.0 as usize,
                    visible: info.flags == CURSOR_SHOWING,
                });
            }

            let keys = [
                VK_LBUTTON.0 as i32,
                VK_RBUTTON.0 as i32,
                VK_MBUTTON.0 as i32,
            ];
            let names = ["left", "right", "middle"];
            for index in 0..keys.len() {
                let down = unsafe { GetAsyncKeyState(keys[index]) } < 0;
                if down && !previous_buttons[index] {
                    if let Ok(mut events) = clicks.lock() {
                        events.push(ClickEvent {
                            t,
                            x,
                            y,
                            button: names[index].to_string(),
                        });
                    }
                }
                previous_buttons[index] = down;
            }

            let f9 = unsafe { GetAsyncKeyState(VK_F9.0 as i32) } < 0;
            if f9 && !previous_f9 {
                stop_requested.store(true, Ordering::Relaxed);
                if let Ok(mut stdin_guard) = ffmpeg_stdin.lock() {
                    if let Some(mut stdin) = stdin_guard.take() {
                        let _ = stdin.write_all(b"q\n");
                        let _ = stdin.flush();
                    }
                }
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                close_recording_indicator(&app);
            }
            previous_f9 = f9;
            thread::sleep(Duration::from_millis(8));
        }
    })
}

#[cfg(not(windows))]
#[allow(clippy::too_many_arguments)]
fn spawn_tracker(
    _app: tauri::AppHandle,
    _started: Instant,
    _origin_x: i32,
    _origin_y: i32,
    _width: i32,
    _height: i32,
    _pointer: Arc<Mutex<Vec<PointerSample>>>,
    _clicks: Arc<Mutex<Vec<ClickEvent>>>,
    running: Arc<AtomicBool>,
    _stop_requested: Arc<AtomicBool>,
    _ffmpeg_stdin: Arc<Mutex<Option<ChildStdin>>>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        while running.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(100));
        }
    })
}

#[tauri::command]
fn start_recording(
    app: tauri::AppHandle,
    state: tauri::State<'_, RecorderState>,
    target: Option<CaptureTarget>,
    project_name: Option<String>,
) -> Result<StartResult, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "녹화 상태 잠금 오류".to_string())?;
    if guard.is_some() {
        return Err("이미 녹화 중입니다.".to_string());
    }
    let ffmpeg = find_ffmpeg()?;
    let project_root = default_project_root()?;
    fs::create_dir_all(&project_root).map_err(|e| e.to_string())?;
    let project_dir = project_root.join(Local::now().format("%Y%m%d_%H%M%S").to_string());
    let project_name = project_name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("흙캡 녹화 {}", Local::now().format("%m-%d %H:%M")));
    fs::create_dir_all(project_dir.join("media")).map_err(|e| e.to_string())?;
    fs::create_dir_all(project_dir.join("events")).map_err(|e| e.to_string())?;
    let raw_path = project_dir.join("media").join("screen.mkv");
    let selected = target.unwrap_or(CaptureTarget {
        mode: "full".to_string(),
        title: None,
        handle: None,
        x: None,
        y: None,
        width: None,
        height: None,
    });
    let capture_mode = selected.mode.to_lowercase();
    let (origin_x, origin_y, mut width, mut height, input) = match capture_mode.as_str() {
        "region" => {
            let (desktop_x, desktop_y, desktop_w, desktop_h) = capture_bounds();
            let x = selected.x.unwrap_or(desktop_x);
            let y = selected.y.unwrap_or(desktop_y);
            let width = selected.width.unwrap_or(desktop_w).clamp(160, desktop_w);
            let height = selected.height.unwrap_or(desktop_h).clamp(100, desktop_h);
            (x, y, width, height, "desktop".to_string())
        }
        "window" => {
            let title = selected
                .title
                .clone()
                .filter(|value| !value.trim().is_empty())
                .ok_or_else(|| "녹화할 창 제목이 없습니다.".to_string())?;
            let x = selected.x.unwrap_or(0);
            let y = selected.y.unwrap_or(0);
            let width = selected.width.unwrap_or(1280).max(160);
            let height = selected.height.unwrap_or(720).max(100);
            let _ = selected.handle;
            (x, y, width, height, format!("title={title}"))
        }
        _ => {
            let (x, y, width, height) = capture_bounds();
            (x, y, width, height, "desktop".to_string())
        }
    };
    width -= width.rem_euclid(2);
    height -= height.rem_euclid(2);

    let mut command = hidden_command(ffmpeg);
    command.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "warning",
        "-f",
        "gdigrab",
        "-draw_mouse",
        "0",
        "-framerate",
        "30",
    ]);
    if capture_mode == "region" {
        command
            .args(["-offset_x", &origin_x.to_string()])
            .args(["-offset_y", &origin_y.to_string()])
            .args(["-video_size", &format!("{width}x{height}")]);
    }
    let mut child = command
        .args(["-i", &input])
        .args([
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
        ])
        .arg(&raw_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("화면 녹화 시작 실패: {e}"))?;
    let ffmpeg_stdin = Arc::new(Mutex::new(child.stdin.take()));

    let started = Instant::now();
    let pointer = Arc::new(Mutex::new(Vec::new()));
    let clicks = Arc::new(Mutex::new(Vec::new()));
    let running = Arc::new(AtomicBool::new(true));
    let stop_requested = Arc::new(AtomicBool::new(false));
    let tracker = spawn_tracker(
        app.clone(),
        started,
        origin_x,
        origin_y,
        width,
        height,
        pointer.clone(),
        clicks.clone(),
        running.clone(),
        stop_requested.clone(),
        ffmpeg_stdin.clone(),
    );

    *guard = Some(RecordingSession {
        project_dir: project_dir.clone(),
        project_name,
        capture_mode: capture_mode.clone(),
        child,
        started,
        width,
        height,
        origin_x,
        origin_y,
        pointer,
        clicks,
        running,
        stop_requested,
        ffmpeg_stdin,
        tracker: Some(tracker),
    });
    drop(guard);
    if let Err(error) = show_recording_indicator(&app) {
        eprintln!("{error}");
    }

    Ok(StartResult {
        project_dir: project_dir.to_string_lossy().to_string(),
        capture_mode,
        width,
        height,
        origin_x,
        origin_y,
    })
}

#[tauri::command]
fn recording_status(state: tauri::State<'_, RecorderState>) -> RecordingStatus {
    let Ok(guard) = state.0.lock() else {
        return RecordingStatus {
            active: false,
            stop_requested: false,
            elapsed: 0.0,
        };
    };
    match guard.as_ref() {
        Some(session) => RecordingStatus {
            active: true,
            stop_requested: session.stop_requested.load(Ordering::Relaxed),
            elapsed: session.started.elapsed().as_secs_f64(),
        },
        None => RecordingStatus {
            active: false,
            stop_requested: false,
            elapsed: 0.0,
        },
    }
}

#[tauri::command]
fn request_stop_recording(
    app: tauri::AppHandle,
    state: tauri::State<'_, RecorderState>,
) -> Result<(), String> {
    let guard = state
        .0
        .lock()
        .map_err(|_| "녹화 상태 잠금 오류".to_string())?;
    let session = guard
        .as_ref()
        .ok_or_else(|| "녹화 중이 아닙니다.".to_string())?;
    session.stop_requested.store(true, Ordering::Relaxed);
    if let Ok(mut stdin_guard) = session.ffmpeg_stdin.lock() {
        if let Some(mut stdin) = stdin_guard.take() {
            let _ = stdin.write_all(b"q\n");
            let _ = stdin.flush();
        }
    }
    drop(guard);
    close_recording_indicator(&app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn stop_recording(
    app: tauri::AppHandle,
    state: tauri::State<'_, RecorderState>,
) -> Result<StopResult, String> {
    let mut session = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "녹화 상태 잠금 오류".to_string())?;
        guard
            .take()
            .ok_or_else(|| "녹화 중이 아닙니다.".to_string())?
    };
    close_recording_indicator(&app);
    let duration = session.started.elapsed().as_secs_f64();
    session.running.store(false, Ordering::Relaxed);
    if let Ok(mut stdin_guard) = session.ffmpeg_stdin.lock() {
        if let Some(mut stdin) = stdin_guard.take() {
            let _ = stdin.write_all(b"q\n");
            let _ = stdin.flush();
        }
    }
    let status = session.child.wait().map_err(|e| e.to_string())?;
    if let Some(tracker) = session.tracker.take() {
        let _ = tracker.join();
    }
    if !status.success() {
        return Err("녹화 프로세스가 정상적으로 종료되지 않았습니다.".to_string());
    }

    let pointer = session
        .pointer
        .lock()
        .map_err(|_| "커서 데이터 잠금 오류".to_string())?
        .clone();
    let clicks = session
        .clicks
        .lock()
        .map_err(|_| "클릭 데이터 잠금 오류".to_string())?
        .clone();
    fs::write(
        session.project_dir.join("events").join("pointer.json"),
        serde_json::to_vec(&pointer).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::write(
        session.project_dir.join("events").join("clicks.json"),
        serde_json::to_vec(&clicks).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    let raw_path = session.project_dir.join("media").join("screen.mkv");
    let preview_path = session.project_dir.join("media").join("screen.mp4");
    let remux = hidden_command("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(&raw_path)
        .args(["-c", "copy", "-movflags", "+faststart"])
        .arg(&preview_path)
        .status()
        .map_err(|e| format!("미리보기 MP4 생성 실패: {e}"))?;
    if !remux.success() {
        return Err("미리보기 MP4 생성에 실패했습니다.".to_string());
    }
    let media_path = preview_path;
    let now = Local::now();
    let manifest = json!({
        "schemaVersion": 1,
        "name": session.project_name,
        "createdAt": now.to_rfc3339(),
        "updatedAt": now.to_rfc3339(),
        "media": { "screen": "media/screen.mp4", "recovery": "media/screen.mkv" },
        "capture": {
            "mode": session.capture_mode,
            "originX": session.origin_x, "originY": session.origin_y,
            "width": session.width, "height": session.height,
            "fps": 30, "duration": duration
        },
        "events": { "pointer": "events/pointer.json", "clicks": "events/clicks.json" }
    });
    fs::write(
        session.project_dir.join("project.json"),
        serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    Ok(StopResult {
        project_dir: session.project_dir.to_string_lossy().to_string(),
        media_path: media_path.to_string_lossy().to_string(),
        duration,
        width: session.width,
        height: session.height,
        pointer_samples: pointer.len(),
        clicks: clicks.len(),
    })
}

fn renderer_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("scripts")
        .join("render_project.py");
    if dev.exists() {
        return Ok(dev);
    }
    let bundled = app
        .path()
        .resource_dir()
        .map_err(|e| format!("앱 리소스 경로를 찾지 못했습니다: {e}"))?
        .join("scripts")
        .join("render_project.py");
    if bundled.exists() {
        Ok(bundled)
    } else {
        Err("렌더러 스크립트를 찾지 못했습니다.".to_string())
    }
}

fn package_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("scripts")
        .join("project_package.py");
    if dev.exists() {
        return Ok(dev);
    }
    let bundled = app
        .path()
        .resource_dir()
        .map_err(|error| format!("앱 리소스 경로를 찾지 못했습니다: {error}"))?
        .join("scripts")
        .join("project_package.py");
    if bundled.exists() {
        Ok(bundled)
    } else {
        Err("프로젝트 패키지 스크립트를 찾지 못했습니다.".to_string())
    }
}

fn read_json_value(path: &Path, fallback: Value) -> Value {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(fallback)
}

fn checked_project_dir(value: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(value)
        .canonicalize()
        .map_err(|error| format!("프로젝트 경로를 열 수 없습니다: {error}"))?;
    let new_root = default_project_root()?;
    fs::create_dir_all(&new_root).map_err(|error| error.to_string())?;
    let mut allowed = false;
    for root in project_roots()? {
        if !root.exists() {
            continue;
        }
        let root = root.canonicalize().map_err(|error| error.to_string())?;
        if path.starts_with(root) {
            allowed = true;
            break;
        }
    }
    if !allowed || !path.join("project.json").exists() {
        return Err("흙캡 프로젝트 보관함 밖의 경로입니다.".to_string());
    }
    Ok(path)
}

fn project_payload(project_dir: &Path) -> Result<Value, String> {
    let manifest = read_json_value(&project_dir.join("project.json"), json!({}));
    let saved_edit = project_dir.join("edit.json");
    let autosave_edit = project_dir.join("edit.autosave.json");
    let edit_path = if autosave_edit.exists()
        && (!saved_edit.exists()
            || autosave_edit
                .metadata()
                .and_then(|value| value.modified())
                .ok()
                > saved_edit
                    .metadata()
                    .and_then(|value| value.modified())
                    .ok())
    {
        &autosave_edit
    } else {
        &saved_edit
    };
    let edit = read_json_value(edit_path, json!({}));
    let pointers = read_json_value(&project_dir.join("events").join("pointer.json"), json!([]));
    let clicks = read_json_value(&project_dir.join("events").join("clicks.json"), json!([]));
    let capture = manifest
        .get("capture")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let media_name = manifest
        .pointer("/media/screen")
        .and_then(Value::as_str)
        .unwrap_or("media/screen.mp4");
    let media_path = project_dir.join(media_name);
    Ok(json!({
        "project": {
            "projectDir": project_dir.to_string_lossy(),
            "mediaPath": media_path.to_string_lossy(),
            "duration": capture.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
            "width": capture.get("width").and_then(Value::as_i64).unwrap_or(0),
            "height": capture.get("height").and_then(Value::as_i64).unwrap_or(0),
            "pointerSamples": pointers.as_array().map(Vec::len).unwrap_or(0),
            "clicks": clicks.as_array().map(Vec::len).unwrap_or(0),
            "captureMode": capture.get("mode").and_then(Value::as_str).unwrap_or("full"),
        },
        "name": manifest.get("name").and_then(Value::as_str).unwrap_or("이름 없는 프로젝트"),
        "createdAt": manifest.get("createdAt").and_then(Value::as_str).unwrap_or(""),
        "updatedAt": manifest.get("updatedAt").and_then(Value::as_str).unwrap_or(""),
        "packagePath": manifest.get("packagePath").and_then(Value::as_str),
        "saved": saved_edit.exists(),
        "recoveredAutosave": edit_path.as_path() == autosave_edit.as_path(),
        "edit": edit,
        "pointers": pointers,
        "clickEvents": clicks,
    }))
}

#[tauri::command]
fn list_projects() -> Result<Value, String> {
    let new_root = default_project_root()?;
    fs::create_dir_all(&new_root).map_err(|error| error.to_string())?;
    let mut projects: Vec<Value> = Vec::new();
    for root in project_roots()? {
        if !root.exists() {
            continue;
        }
        for entry in fs::read_dir(&root).map_err(|error| error.to_string())? {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if !path.is_dir() || !path.join("project.json").exists() {
                continue;
            }
            let manifest = read_json_value(&path.join("project.json"), json!({}));
            let capture = manifest
                .get("capture")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let click_count = read_json_value(&path.join("events").join("clicks.json"), json!([]))
                .as_array()
                .map(Vec::len)
                .unwrap_or(0);
            projects.push(json!({
                "projectDir": path.to_string_lossy(),
                "name": manifest.get("name").and_then(Value::as_str).unwrap_or("이름 없는 프로젝트"),
                "createdAt": manifest.get("createdAt").and_then(Value::as_str).unwrap_or(""),
                "updatedAt": manifest.get("updatedAt").and_then(Value::as_str).unwrap_or(""),
                "duration": capture.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
                "width": capture.get("width").and_then(Value::as_i64).unwrap_or(0),
                "height": capture.get("height").and_then(Value::as_i64).unwrap_or(0),
                "captureMode": capture.get("mode").and_then(Value::as_str).unwrap_or("full"),
                "clicks": click_count,
                "saved": path.join("edit.json").exists(),
                "packagePath": manifest.get("packagePath").and_then(Value::as_str),
            }));
        }
    }
    projects.sort_by(|left, right| {
        right
            .get("updatedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .cmp(left.get("updatedAt").and_then(Value::as_str).unwrap_or(""))
    });
    Ok(Value::Array(projects))
}

#[tauri::command]
fn load_project(project_dir: String) -> Result<Value, String> {
    let project_dir = checked_project_dir(&project_dir)?;
    project_payload(&project_dir)
}

#[tauri::command]
fn autosave_project(project_dir: String, edit: Value) -> Result<(), String> {
    let project_dir = checked_project_dir(&project_dir)?;
    fs::write(
        project_dir.join("edit.autosave.json"),
        serde_json::to_vec_pretty(&edit).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())
}

fn safe_project_name(value: &str) -> String {
    let result: String = value
        .chars()
        .map(|character| {
            if matches!(
                character,
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
            ) {
                '_'
            } else {
                character
            }
        })
        .collect();
    let result = result.trim().trim_matches('.');
    if result.is_empty() {
        "흙캡 프로젝트".to_string()
    } else {
        result.chars().take(80).collect()
    }
}

#[tauri::command]
fn save_project(app: tauri::AppHandle, request: SaveProjectRequest) -> Result<String, String> {
    let project_dir = checked_project_dir(&request.project_dir)?;
    let project_name = if request.name.trim().is_empty() {
        "흙캡 프로젝트"
    } else {
        request.name.trim()
    };
    fs::write(
        project_dir.join("edit.json"),
        serde_json::to_vec_pretty(&request.edit).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;

    let mut manifest = read_json_value(&project_dir.join("project.json"), json!({}));
    manifest["name"] = Value::String(project_name.to_string());
    manifest["updatedAt"] = Value::String(Local::now().to_rfc3339());
    let project_id = project_dir
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("project");
    let packages = default_project_root()?
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("Packages");
    fs::create_dir_all(&packages).map_err(|error| error.to_string())?;
    let package_path = packages.join(format!(
        "{}_{}.heukcap",
        project_id,
        safe_project_name(project_name)
    ));
    manifest["packagePath"] = Value::String(package_path.to_string_lossy().to_string());
    fs::write(
        project_dir.join("project.json"),
        serde_json::to_vec_pretty(&manifest).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;

    let output = hidden_command("python")
        .arg(package_script(&app)?)
        .arg("pack")
        .arg(&project_dir)
        .arg(&package_path)
        .output()
        .map_err(|error| format!("프로젝트 패키지 저장 실패: {error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    let _ = fs::remove_file(project_dir.join("edit.autosave.json"));
    Ok(package_path.to_string_lossy().to_string())
}

#[tauri::command]
fn render_project(app: tauri::AppHandle, request: RenderRequest) -> Result<String, String> {
    let project_dir = checked_project_dir(&request.project_dir)?;
    let render_edit = project_dir.join("edit.render.json");
    fs::write(
        &render_edit,
        serde_json::to_vec_pretty(&request.edit).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let output = hidden_command("python")
        .arg(renderer_script(&app)?)
        .arg(&project_dir)
        .arg(&render_edit)
        .output()
        .map_err(|e| format!("렌더러 실행 실패: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "렌더 실패: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path.is_empty() {
        Err("렌더 결과 경로가 비어 있습니다.".to_string())
    } else {
        Ok(path)
    }
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    hidden_command("explorer")
        .arg("/select,")
        .arg(path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(RecorderState::default())
        .invoke_handler(tauri::generate_handler![
            list_capture_windows,
            open_region_selector,
            start_recording,
            recording_status,
            request_stop_recording,
            stop_recording,
            list_projects,
            load_project,
            autosave_project,
            save_project,
            render_project,
            reveal_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running HeukCap");
}
