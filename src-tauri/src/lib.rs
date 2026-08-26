use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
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
use tauri::Manager;

#[cfg(windows)]
use windows::Win32::Foundation::POINT;
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_F9, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorInfo, GetCursorPos, GetSystemMetrics, CURSORINFO, CURSOR_SHOWING, SM_CXVIRTUALSCREEN,
    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderRequest {
    project_dir: String,
    edit: Value,
}

struct RecordingSession {
    project_dir: PathBuf,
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

fn default_project_root() -> Result<PathBuf, String> {
    let profile = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or_else(|| "USERPROFILE을 찾을 수 없습니다.".to_string())?;
    Ok(profile
        .join("Videos")
        .join("Focus Capture")
        .join("Projects"))
}

fn find_ffmpeg() -> Result<String, String> {
    let status = Command::new("ffmpeg")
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
    fs::create_dir_all(project_dir.join("media")).map_err(|e| e.to_string())?;
    fs::create_dir_all(project_dir.join("events")).map_err(|e| e.to_string())?;
    let raw_path = project_dir.join("media").join("screen.mkv");
    let (origin_x, origin_y, width, height) = capture_bounds();

    let mut child = Command::new(ffmpeg)
        .args([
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
            "-i",
            "desktop",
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
        app,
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

    Ok(StartResult {
        project_dir: project_dir.to_string_lossy().to_string(),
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
fn stop_recording(state: tauri::State<'_, RecorderState>) -> Result<StopResult, String> {
    let mut session = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "녹화 상태 잠금 오류".to_string())?;
        guard
            .take()
            .ok_or_else(|| "녹화 중이 아닙니다.".to_string())?
    };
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
    let remux = Command::new("ffmpeg")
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
    let manifest = json!({
        "schemaVersion": 1,
        "createdAt": Local::now().to_rfc3339(),
        "media": { "screen": "media/screen.mp4", "recovery": "media/screen.mkv" },
        "capture": {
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

#[tauri::command]
fn render_project(app: tauri::AppHandle, request: RenderRequest) -> Result<String, String> {
    let project_dir = PathBuf::from(&request.project_dir);
    if !project_dir.join("project.json").exists() {
        return Err("올바른 Focus Capture 프로젝트가 아닙니다.".to_string());
    }
    fs::write(
        project_dir.join("edit.json"),
        serde_json::to_vec_pretty(&request.edit).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let output = Command::new("python")
        .arg(renderer_script(&app)?)
        .arg(&project_dir)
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
    Command::new("explorer")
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
            start_recording,
            recording_status,
            stop_recording,
            render_project,
            reveal_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running Focus Capture");
}
