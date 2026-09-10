use chrono::Local;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize};

#[cfg(windows)]
mod wgc_capture;

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
use windows::core::{BOOL, PCWSTR};
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, POINT, RECT};
#[cfg(windows)]
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PointerSample {
    t: f64,
    x: f64,
    y: f64,
    cursor_handle: usize,
    visible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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
    fps: i32,
    pointer_samples: usize,
    clicks: usize,
    has_audio: bool,
    warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    active: bool,
    verified: bool,
    stop_requested: bool,
    elapsed: f64,
    segments: usize,
    bytes_written: u64,
    health: String,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryResult {
    recovered: usize,
    pending: usize,
    failed: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureScreen {
    title: String,
    index: usize,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    primary: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionPreview {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    image_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSelectorPayload {
    mode: String,
    preview: RegionPreview,
    windows: Vec<CaptureWindow>,
    screens: Vec<CaptureScreen>,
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
    segment_dir: PathBuf,
    progress_path: PathBuf,
    project_name: String,
    capture_mode: String,
    microphone_device: Option<String>,
    child: Child,
    _job: RecordingJob,
    started: Instant,
    started_at: SystemTime,
    last_progress_at: Instant,
    last_progress_seconds: f64,
    event_time_offset: Option<f64>,
    verified: bool,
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
    #[cfg(windows)]
    wgc_capture: Option<wgc_capture::WgcCapture>,
    #[cfg(windows)]
    video_writer: Option<thread::JoinHandle<Result<(), String>>>,
    shared_capture_clock: bool,
    ended_elapsed: Option<f64>,
    failure: Option<String>,
}

#[derive(Default)]
struct RecorderState(Arc<Mutex<Option<RecordingSession>>>);

#[derive(Default)]
struct RenderControl {
    active: AtomicBool,
    pid: AtomicU32,
    cancel_requested: AtomicBool,
}

#[derive(Default)]
struct RenderState(Arc<RenderControl>);

#[derive(Default)]
struct TranscriptionControl {
    active: AtomicBool,
    pid: AtomicU32,
    cancel_requested: AtomicBool,
}

#[derive(Default)]
struct TranscriptionState(Arc<TranscriptionControl>);

#[derive(Default)]
struct CaptureSelectorState(Mutex<Option<CaptureSelectorPayload>>);

#[cfg(windows)]
struct RecordingJob(HANDLE);

#[cfg(windows)]
unsafe impl Send for RecordingJob {}

#[cfg(windows)]
impl RecordingJob {
    fn attach(child: &Child) -> Result<Self, String> {
        let handle = unsafe { CreateJobObjectW(None, PCWSTR::null()) }
            .map_err(|error| format!("녹화 보호 작업을 만들지 못했습니다: {error}"))?;
        let job = Self(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .map_err(|error| format!("녹화 보호 규칙을 설정하지 못했습니다: {error}"))?;
            AssignProcessToJobObject(job.0, HANDLE(child.as_raw_handle()))
                .map_err(|error| format!("녹화 프로세스를 보호하지 못했습니다: {error}"))?;
        }
        Ok(job)
    }
}

#[cfg(windows)]
impl Drop for RecordingJob {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

#[cfg(not(windows))]
struct RecordingJob;

#[cfg(not(windows))]
impl RecordingJob {
    fn attach(_child: &Child) -> Result<Self, String> {
        Ok(Self)
    }
}

fn hidden_command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
}

static BUNDLED_RUNTIME_ROOT: OnceLock<PathBuf> = OnceLock::new();
static FFMPEG_PROGRAM: OnceLock<PathBuf> = OnceLock::new();

fn initialize_bundled_runtime(app: &tauri::AppHandle) -> Result<(), String> {
    let root = app
        .path()
        .resource_dir()
        .map_err(|error| format!("앱 리소스 경로를 찾지 못했습니다: {error}"))?
        .join("runtime");
    let required = [
        root.join("ffmpeg.exe"),
        root.join("ffprobe.exe"),
        root.join("python").join("python.exe"),
        root.join("whisper").join("whisper-cli.exe"),
        root.join("runtime-manifest.json"),
    ];
    if let Some(missing) = required.iter().find(|path| !path.is_file()) {
        if cfg!(debug_assertions) {
            return Ok(());
        }
        return Err(format!(
            "설치본에 내장 런타임이 없습니다: {}. 흙캡 전체 설치본을 다시 설치해 주세요.",
            missing.display()
        ));
    }
    BUNDLED_RUNTIME_ROOT
        .set(root)
        .map_err(|_| "내장 런타임이 이미 초기화되었습니다.".to_string())
}

fn runtime_program(relative: &Path, development_fallback: &str) -> Result<PathBuf, String> {
    if let Some(root) = BUNDLED_RUNTIME_ROOT.get() {
        let program = root.join(relative);
        if program.is_file() {
            return Ok(program);
        }
        return Err(format!(
            "내장 실행파일을 찾지 못했습니다: {}",
            program.display()
        ));
    }
    if cfg!(debug_assertions) {
        Ok(PathBuf::from(development_fallback))
    } else {
        Err("내장 런타임이 초기화되지 않았습니다.".to_string())
    }
}

fn bundled_python_command() -> Result<Command, String> {
    let python = runtime_program(Path::new("python").join("python.exe").as_path(), "python")?;
    let mut command = hidden_command(python);
    if let Some(root) = BUNDLED_RUNTIME_ROOT.get() {
        let python_root = root.join("python");
        command
            .env("PYTHONHOME", &python_root)
            .env("PYTHONNOUSERSITE", "1")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .env("PYTHONUTF8", "1")
            .env("HEUKCAP_FFMPEG", root.join("ffmpeg.exe"))
            .env("HEUKCAP_FFPROBE", root.join("ffprobe.exe"));
    }
    Ok(command)
}

fn show_recording_indicator(app: &tauri::AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("recording-indicator")
        .ok_or_else(|| "녹화 표시창이 준비되지 않았습니다.".to_string())?;
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        let _ = unsafe { SetWindowDisplayAffinity(HWND(hwnd.0), WDA_EXCLUDEFROMCAPTURE) };
    }
    window.show().map_err(|error| error.to_string())
}

fn close_recording_indicator(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("recording-indicator") {
        let _ = window.hide();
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

const RECORDING_STARTUP_GRACE: Duration = Duration::from_secs(10);
const RECORDING_STALL_LIMIT: Duration = Duration::from_secs(6);
const RECORDING_STOP_TIMEOUT: Duration = Duration::from_secs(5);
const RECOVERY_STABILITY_DELAY: Duration = Duration::from_secs(3);

fn sibling_with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let name = path
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("checkpoint.json");
    path.with_file_name(format!("{name}.{suffix}"))
}

fn write_json_checkpoint<T: Serialize + ?Sized>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let temporary = sibling_with_suffix(path, "tmp");
    let previous = sibling_with_suffix(path, "prev");
    let bytes = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    let mut file = fs::File::create(&temporary).map_err(|error| error.to_string())?;
    file.write_all(&bytes).map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())?;
    drop(file);

    if path.exists() {
        let _ = fs::remove_file(&previous);
        fs::rename(path, &previous).map_err(|error| error.to_string())?;
    }
    if let Err(error) = fs::rename(&temporary, path) {
        if previous.exists() && !path.exists() {
            let _ = fs::rename(&previous, path);
        }
        return Err(error.to_string());
    }
    Ok(())
}

fn read_json_checkpoint<T: DeserializeOwned>(path: &Path) -> Option<T> {
    [path.to_path_buf(), sibling_with_suffix(path, "prev")]
        .into_iter()
        .find_map(|candidate| {
            fs::read(candidate)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        })
}

fn parse_ffmpeg_time(value: &str) -> Option<f64> {
    let mut parts = value.trim().split(':');
    let hours = parts.next()?.parse::<f64>().ok()?;
    let minutes = parts.next()?.parse::<f64>().ok()?;
    let seconds = parts.next()?.parse::<f64>().ok()?;
    Some(hours * 3600.0 + minutes * 60.0 + seconds)
}

fn parse_ffmpeg_progress(contents: &str) -> Option<f64> {
    contents
        .lines()
        .rev()
        .find_map(|line| {
            line.strip_prefix("out_time_us=")
                .or_else(|| line.strip_prefix("out_time_ms="))
                .and_then(|value| value.trim().parse::<f64>().ok())
                .map(|value| value / 1_000_000.0)
        })
        .or_else(|| {
            contents
                .lines()
                .rev()
                .find_map(|line| line.strip_prefix("out_time=").and_then(parse_ffmpeg_time))
        })
        .filter(|value| value.is_finite() && *value >= 0.0)
}

fn recording_event_time_offset(
    started_at: SystemTime,
    progress_path: &Path,
    progress_seconds: f64,
) -> f64 {
    let wall_seconds = progress_path
        .metadata()
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.duration_since(started_at).ok())
        .map(|duration| duration.as_secs_f64())
        .unwrap_or(progress_seconds);
    (wall_seconds - progress_seconds).clamp(0.0, RECORDING_STARTUP_GRACE.as_secs_f64())
}

fn align_recording_events(
    pointer: &mut Vec<PointerSample>,
    clicks: &mut Vec<ClickEvent>,
    offset: f64,
    duration: f64,
) {
    for sample in pointer.iter_mut() {
        sample.t -= offset;
    }
    for event in clicks.iter_mut() {
        event.t -= offset;
    }
    pointer.retain(|sample| sample.t >= 0.0 && sample.t <= duration + 0.05);
    clicks.retain(|event| event.t >= 0.0 && event.t <= duration + 0.05);
}

fn read_ffmpeg_progress(path: &Path) -> Option<f64> {
    fs::read_to_string(path)
        .ok()
        .and_then(|contents| parse_ffmpeg_progress(&contents))
}

fn recording_segment_metrics(segment_dir: &Path) -> (usize, u64) {
    let Ok(entries) = fs::read_dir(segment_dir) else {
        return (0, 0);
    };
    entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(OsStr::to_str) == Some("mkv"))
        .filter_map(|path| fs::metadata(path).ok())
        .fold((0, 0), |(count, bytes), metadata| {
            (count + 1, bytes.saturating_add(metadata.len()))
        })
}

fn recording_is_stalled(
    started_ago: Duration,
    verified: bool,
    last_progress_ago: Duration,
) -> bool {
    if verified {
        last_progress_ago >= RECORDING_STALL_LIMIT
    } else {
        started_ago >= RECORDING_STARTUP_GRACE
    }
}

fn wait_for_child_with_timeout(
    child: &mut Child,
    timeout: Duration,
) -> Result<(ExitStatus, bool), String> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok((status, false)),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
            Ok(None) => {
                child
                    .kill()
                    .map_err(|error| format!("녹화기 강제 종료 실패: {error}"))?;
                return child
                    .wait()
                    .map(|status| (status, true))
                    .map_err(|error| format!("녹화기 종료 확인 실패: {error}"));
            }
            Err(error) => return Err(format!("녹화기 종료 상태 확인 실패: {error}")),
        }
    }
}

fn resolve_ffmpeg() -> Result<PathBuf, String> {
    let ffmpeg = runtime_program(Path::new("ffmpeg.exe"), "ffmpeg")?;
    let status = hidden_command(&ffmpeg)
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "FFmpeg를 찾지 못했습니다. PATH에 ffmpeg를 추가해 주세요.".to_string())?;
    if status.success() {
        Ok(ffmpeg)
    } else {
        Err("FFmpeg 실행에 실패했습니다.".to_string())
    }
}

fn find_ffmpeg() -> Result<PathBuf, String> {
    if let Some(program) = FFMPEG_PROGRAM.get() {
        return Ok(program.clone());
    }
    let mut last_error = "FFmpeg 실행 경로를 준비하지 못했습니다.".to_string();
    for attempt in 0..20 {
        match cache_resolved_program(&FFMPEG_PROGRAM, resolve_ffmpeg) {
            Ok(program) => return Ok(program),
            Err(error) if error.contains("내장 런타임이 초기화되지 않았습니다") && attempt < 19 =>
            {
                last_error = error;
                thread::sleep(Duration::from_millis(25));
            }
            Err(error) => return Err(error),
        }
    }
    Err(last_error)
}

fn cache_resolved_program<F>(cache: &OnceLock<PathBuf>, resolver: F) -> Result<PathBuf, String>
where
    F: FnOnce() -> Result<PathBuf, String>,
{
    if let Some(program) = cache.get() {
        return Ok(program.clone());
    }
    let resolved = resolver()?;
    let _ = cache.set(resolved.clone());
    Ok(cache.get().cloned().unwrap_or(resolved))
}

fn parse_dshow_audio_devices(output: &str) -> Vec<AudioDevice> {
    let mut devices = Vec::new();
    for line in output.lines().filter(|line| line.contains("(audio)")) {
        let Some(start) = line.find('"') else {
            continue;
        };
        let rest = &line[start + 1..];
        let Some(end) = rest.find('"') else {
            continue;
        };
        let name = rest[..end].trim();
        if !name.is_empty()
            && !devices
                .iter()
                .any(|device: &AudioDevice| device.name == name)
        {
            devices.push(AudioDevice {
                name: name.to_string(),
            });
        }
    }
    devices
}

#[tauri::command]
fn list_audio_devices() -> Result<Vec<AudioDevice>, String> {
    let output = hidden_command(find_ffmpeg()?)
        .args([
            "-hide_banner",
            "-list_devices",
            "true",
            "-f",
            "dshow",
            "-i",
            "dummy",
        ])
        .output()
        .map_err(|error| format!("마이크 목록을 가져오지 못했습니다: {error}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    Ok(parse_dshow_audio_devices(&stderr))
}

fn probe_media_duration(path: &Path) -> Result<f64, String> {
    let ffprobe = runtime_program(Path::new("ffprobe.exe"), "ffprobe")?;
    let output = hidden_command(ffprobe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(path)
        .output()
        .map_err(|error| format!("원본 영상 길이 확인 실패: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "원본 영상 길이 확인 실패: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<f64>()
        .map_err(|error| format!("원본 영상 길이를 읽지 못했습니다: {error}"))
}

fn recording_segments(segment_dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut segments = fs::read_dir(segment_dir)
        .map_err(|error| format!("녹화 조각을 읽지 못했습니다: {error}"))?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(OsStr::to_str) == Some("mkv"))
        .collect::<Vec<_>>();
    segments.sort();
    if segments.is_empty() {
        Err("저장된 녹화 조각이 없습니다.".to_string())
    } else {
        Ok(segments)
    }
}

fn consolidate_recording_segments(
    segment_dir: &Path,
    output_path: &Path,
    log_path: &Path,
) -> Result<(), String> {
    let segments = recording_segments(segment_dir)?;
    let concat_path = segment_dir.join("segments.txt");
    let concat_body = segments
        .iter()
        .filter_map(|path| path.file_name().and_then(OsStr::to_str))
        .map(|name| format!("file '{name}'"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&concat_path, concat_body).map_err(|error| error.to_string())?;
    let log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|error| error.to_string())?;
    let status = hidden_command(find_ffmpeg()?)
        .current_dir(segment_dir)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "warning",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            "segments.txt",
            "-c",
            "copy",
        ])
        .arg(output_path)
        .stdout(Stdio::null())
        .stderr(Stdio::from(log))
        .status()
        .map_err(|error| format!("녹화 조각 병합 실패: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!(
            "녹화 조각 병합에 실패했습니다. 조각 원본은 {}에 남아 있습니다.",
            segment_dir.display()
        ))
    }
}

fn remux_recording(raw_path: &Path, preview_path: &Path, log_path: &Path) -> Result<(), String> {
    let log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|error| error.to_string())?;
    let status = hidden_command(find_ffmpeg()?)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(raw_path)
        .args(["-c", "copy", "-movflags", "+faststart"])
        .arg(preview_path)
        .stdout(Stdio::null())
        .stderr(Stdio::from(log))
        .status()
        .map_err(|error| format!("미리보기 MP4 생성 실패: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!(
            "미리보기 MP4 생성에 실패했습니다. 원본 MKV는 {}에 남아 있습니다.",
            raw_path.display()
        ))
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

fn clamp_capture_region(
    desktop: (i32, i32, i32, i32),
    requested: (i32, i32, i32, i32),
) -> (i32, i32, i32, i32) {
    let (desktop_x, desktop_y, desktop_width, desktop_height) = desktop;
    let (requested_x, requested_y, requested_width, requested_height) = requested;
    let desktop_width = desktop_width.max(2);
    let desktop_height = desktop_height.max(2);
    let mut width = requested_width.max(160).min(desktop_width);
    let mut height = requested_height.max(100).min(desktop_height);
    width -= width.rem_euclid(2);
    height -= height.rem_euclid(2);

    let max_x = desktop_x
        .saturating_add(desktop_width)
        .saturating_sub(width);
    let max_y = desktop_y
        .saturating_add(desktop_height)
        .saturating_sub(height);
    let x = requested_x.clamp(desktop_x, max_x);
    let y = requested_y.clamp(desktop_y, max_y);
    (x, y, width, height)
}

fn recording_video_filter(capture_mode: &str) -> Option<&'static str> {
    (capture_mode == "window").then_some("crop=trunc(iw/2)*2:trunc(ih/2)*2")
}

#[cfg(windows)]
fn start_wgc_with_window_fallback(
    request: wgc_capture::CaptureRequest,
) -> Result<(Option<wgc_capture::WgcCapture>, Option<String>), String> {
    match wgc_capture::start(request.clone()) {
        Ok(capture) => Ok((Some(capture), None)),
        Err(error) if request.mode == "window" => Ok((None, Some(error))),
        Err(error) => Err(error),
    }
}

#[cfg(windows)]
fn spawn_wgc_video_writer(
    frames: crossbeam_channel::Receiver<wgc_capture::CapturedFrame>,
    pool: wgc_capture::FramePool,
    mut stdin: ChildStdin,
    running: Arc<AtomicBool>,
    epoch: Instant,
    fps: u32,
) -> thread::JoinHandle<Result<(), String>> {
    thread::spawn(move || {
        let fps = fps.max(1);
        let frame_interval = Duration::from_secs_f64(1.0 / f64::from(fps));
        let mut next_slot = 0_u64;
        let mut last_frame: Option<Vec<u8>> = None;

        let write_frame = |stdin: &mut ChildStdin, data: &[u8]| -> Result<(), String> {
            stdin
                .write_all(data)
                .map_err(|error| format!("WGC 화면 프레임을 인코더에 쓰지 못했습니다: {error}"))
        };

        while running.load(Ordering::Relaxed) {
            match frames.recv_timeout(frame_interval / 2) {
                Ok(frame) => {
                    let target_slot = (frame.timestamp.as_secs_f64() * f64::from(fps))
                        .round()
                        .max(0.0) as u64;
                    if target_slot < next_slot {
                        if let Some(previous) = last_frame.replace(frame.data) {
                            pool.put(previous);
                        }
                        continue;
                    }
                    if let Some(previous) = &last_frame {
                        for _ in next_slot..target_slot {
                            write_frame(&mut stdin, previous)?;
                        }
                    }
                    write_frame(&mut stdin, &frame.data)?;
                    next_slot = target_slot + 1;
                    if let Some(previous) = last_frame.replace(frame.data) {
                        pool.put(previous);
                    }
                }
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                    let target_slot = (epoch.elapsed().as_secs_f64() * f64::from(fps))
                        .floor()
                        .max(0.0) as u64;
                    if let Some(previous) = &last_frame {
                        while next_slot <= target_slot && running.load(Ordering::Relaxed) {
                            write_frame(&mut stdin, previous)?;
                            next_slot += 1;
                        }
                    }
                }
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
            }
        }
        if let Some(frame) = last_frame {
            pool.put(frame);
        }
        let _ = stdin.flush();
        Ok(())
    })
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

fn capture_windows() -> Result<Vec<CaptureWindow>, String> {
    #[cfg(windows)]
    {
        let mut result: Vec<CaptureWindow> = Vec::new();
        unsafe {
            EnumWindows(Some(collect_window), LPARAM(&mut result as *mut _ as isize))
                .map_err(|error| error.to_string())?;
        }
        result.dedup_by(|left, right| left.handle == right.handle);
        Ok(result)
    }
    #[cfg(not(windows))]
    {
        Ok(Vec::new())
    }
}

#[tauri::command]
fn list_capture_windows() -> Result<Vec<CaptureWindow>, String> {
    capture_windows()
}

fn capture_region_preview() -> Result<RegionPreview, String> {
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
    Ok(RegionPreview {
        x,
        y,
        width,
        height,
        image_path: preview_path.to_string_lossy().to_string(),
    })
}

#[tauri::command]
fn open_region_selector() -> Result<RegionPreview, String> {
    capture_region_preview()
}

fn capture_screens(app: &tauri::AppHandle) -> Result<Vec<CaptureScreen>, String> {
    let primary = app.primary_monitor().map_err(|error| error.to_string())?;
    let mut monitors = app
        .available_monitors()
        .map_err(|error| error.to_string())?;
    monitors.sort_by_key(|monitor| (monitor.position().x, monitor.position().y));
    let mut screens: Vec<CaptureScreen> = monitors
        .into_iter()
        .enumerate()
        .map(|(index, monitor)| {
            let is_primary = primary.as_ref().is_some_and(|candidate| {
                candidate.position() == monitor.position() && candidate.size() == monitor.size()
            });
            CaptureScreen {
                title: if is_primary {
                    format!("스크린 {} · 주 모니터", index + 1)
                } else {
                    format!("스크린 {}", index + 1)
                },
                index,
                x: monitor.position().x,
                y: monitor.position().y,
                width: monitor.size().width,
                height: monitor.size().height,
                primary: is_primary,
            }
        })
        .collect();
    if !screens.iter().any(|screen| screen.primary) {
        if let Some(first) = screens.first_mut() {
            first.primary = true;
            first.title = "스크린 1 · 주 모니터".to_string();
        }
    }
    Ok(screens)
}

#[tauri::command]
fn get_capture_selector_payload(
    state: tauri::State<'_, CaptureSelectorState>,
) -> Result<Option<CaptureSelectorPayload>, String> {
    state
        .0
        .lock()
        .map(|payload| payload.clone())
        .map_err(|_| "화면 선택기 상태 잠금이 손상되었습니다.".to_string())
}

#[tauri::command]
fn prepare_capture_selector(
    app: tauri::AppHandle,
    state: tauri::State<'_, CaptureSelectorState>,
    mode: String,
) -> Result<(), String> {
    let main = app
        .get_webview_window("main")
        .ok_or_else(|| "흙캡 기본 창을 찾지 못했습니다.".to_string())?;
    let overlay = app
        .get_webview_window("capture-selector")
        .ok_or_else(|| "화면 선택 창을 찾지 못했습니다.".to_string())?;

    main.hide().map_err(|error| error.to_string())?;
    thread::sleep(Duration::from_millis(180));

    let prepared = (|| -> Result<CaptureSelectorPayload, String> {
        let preview = capture_region_preview()?;
        let windows = capture_windows()?;
        let screens = capture_screens(&app)?;
        overlay
            .set_position(PhysicalPosition::new(preview.x, preview.y))
            .map_err(|error| error.to_string())?;
        overlay
            .set_size(PhysicalSize::new(
                preview.width as u32,
                preview.height as u32,
            ))
            .map_err(|error| error.to_string())?;
        let payload = CaptureSelectorPayload {
            mode,
            preview,
            windows,
            screens,
        };
        *state
            .0
            .lock()
            .map_err(|_| "화면 선택기 상태 잠금이 손상되었습니다.".to_string())? =
            Some(payload.clone());
        overlay.show().map_err(|error| error.to_string())?;
        overlay.set_focus().map_err(|error| error.to_string())?;
        overlay
            .emit("capture-selector-open", payload.clone())
            .map_err(|error| error.to_string())?;
        Ok(payload)
    })();

    match prepared {
        Ok(_) => Ok(()),
        Err(error) => {
            let _ = overlay.hide();
            let _ = main.show();
            let _ = main.set_focus();
            Err(error)
        }
    }
}

#[tauri::command]
fn complete_capture_selector(
    app: tauri::AppHandle,
    state: tauri::State<'_, CaptureSelectorState>,
    target: Option<CaptureTarget>,
) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window("capture-selector") {
        overlay.hide().map_err(|error| error.to_string())?;
    }
    if let Ok(mut payload) = state.0.lock() {
        *payload = None;
    }
    if let Some(main) = app.get_webview_window("main") {
        main.show().map_err(|error| error.to_string())?;
        main.set_focus().map_err(|error| error.to_string())?;
    }
    app.emit_to("main", "capture-selector-result", target)
        .map_err(|error| error.to_string())
}

fn checkpoint_recording_events(
    events_dir: &Path,
    pointer: &Arc<Mutex<Vec<PointerSample>>>,
    clicks: &Arc<Mutex<Vec<ClickEvent>>>,
) -> Result<(), String> {
    let pointer_snapshot = pointer
        .lock()
        .map_err(|_| "커서 체크포인트 잠금 오류".to_string())?
        .clone();
    let click_snapshot = clicks
        .lock()
        .map_err(|_| "클릭 체크포인트 잠금 오류".to_string())?
        .clone();
    write_json_checkpoint(&events_dir.join("pointer.live.json"), &pointer_snapshot)?;
    write_json_checkpoint(&events_dir.join("clicks.live.json"), &click_snapshot)
}

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn spawn_tracker(
    app: tauri::AppHandle,
    started: Instant,
    events_dir: PathBuf,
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
        let mut last_checkpoint = Instant::now();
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
                running.store(false, Ordering::Relaxed);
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
            if last_checkpoint.elapsed() >= Duration::from_secs(2) {
                if let Err(error) = checkpoint_recording_events(&events_dir, &pointer, &clicks) {
                    eprintln!("녹화 이벤트 체크포인트 실패: {error}");
                }
                last_checkpoint = Instant::now();
            }
            thread::sleep(Duration::from_millis(8));
        }
        if let Err(error) = checkpoint_recording_events(&events_dir, &pointer, &clicks) {
            eprintln!("마지막 녹화 이벤트 체크포인트 실패: {error}");
        }
    })
}

#[cfg(not(windows))]
#[allow(clippy::too_many_arguments)]
fn spawn_tracker(
    _app: tauri::AppHandle,
    _started: Instant,
    events_dir: PathBuf,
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
        let _ = checkpoint_recording_events(&events_dir, &_pointer, &_clicks);
    })
}

fn spawn_recording_watchdog(app: tauri::AppHandle, recorder: Arc<Mutex<Option<RecordingSession>>>) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(500));
        let (finished, failed) = {
            let Ok(mut guard) = recorder.lock() else {
                restore_main_window(&app);
                return;
            };
            let Some(session) = guard.as_mut() else {
                return;
            };
            let (_, bytes_written) = recording_segment_metrics(&session.segment_dir);
            if let Some(progress) = read_ffmpeg_progress(&session.progress_path) {
                if progress > session.last_progress_seconds + 0.001 {
                    session.last_progress_seconds = progress;
                    session.last_progress_at = Instant::now();
                }
            }
            if !session.verified && session.last_progress_seconds >= 0.05 && bytes_written > 0 {
                session.verified = true;
                let event_time_offset = if session.shared_capture_clock {
                    0.0
                } else {
                    recording_event_time_offset(
                        session.started_at,
                        &session.progress_path,
                        session.last_progress_seconds,
                    )
                };
                session.event_time_offset = Some(event_time_offset);
                let manifest_path = session.project_dir.join("project.json");
                let mut manifest = read_json_value(&manifest_path, json!({}));
                manifest["capture"]["verified"] = Value::Bool(true);
                manifest["capture"]["pointerTimeOffset"] = Value::from(event_time_offset);
                manifest["updatedAt"] = Value::String(Local::now().to_rfc3339());
                let _ = write_json_checkpoint(&manifest_path, &manifest);
            }
            let requested = session.stop_requested.load(Ordering::Relaxed);
            let process_result = session.child.try_wait();
            match process_result {
                Ok(None)
                    if !requested
                        && session.failure.is_none()
                        && recording_is_stalled(
                            session.started.elapsed(),
                            session.verified,
                            session.last_progress_at.elapsed(),
                        ) =>
                {
                    session.failure = Some(if session.verified {
                        format!(
                            "실제 영상 저장이 {:.1}초에서 {}초 이상 멈췄습니다. 녹화를 중단하고 저장된 조각을 복구합니다.",
                            session.last_progress_seconds,
                            RECORDING_STALL_LIMIT.as_secs()
                        )
                    } else {
                        "녹화기가 실행됐지만 실제 영상 프레임 저장을 확인하지 못했습니다. 빈 녹화로 표시하지 않고 복구를 시도합니다.".to_string()
                    });
                    request_session_stop(session);
                    (false, true)
                }
                Ok(None) => (false, session.failure.is_some()),
                Ok(Some(status)) => {
                    session.running.store(false, Ordering::Relaxed);
                    session
                        .ended_elapsed
                        .get_or_insert(session.last_progress_seconds);
                    if !requested && session.failure.is_none() {
                        session.failure = Some(format!(
                            "화면 녹화기가 {:.1}초에 예기치 않게 종료됐습니다 (종료 코드 {}). 저장된 구간을 복구합니다.",
                            session.last_progress_seconds,
                            status.code().map_or_else(|| "없음".to_string(), |code| code.to_string())
                        ));
                        session.stop_requested.store(true, Ordering::Relaxed);
                    }
                    (true, session.failure.is_some())
                }
                Err(error) => {
                    session.running.store(false, Ordering::Relaxed);
                    session.stop_requested.store(true, Ordering::Relaxed);
                    session.failure = Some(format!("화면 녹화기 상태 확인 실패: {error}"));
                    (true, true)
                }
            }
        };
        if failed {
            restore_main_window(&app);
        }
        if finished || failed {
            return;
        }
    });
}

#[tauri::command]
fn start_recording(
    app: tauri::AppHandle,
    state: tauri::State<'_, RecorderState>,
    render_state: tauri::State<'_, RenderState>,
    transcription_state: tauri::State<'_, TranscriptionState>,
    target: Option<CaptureTarget>,
    project_name: Option<String>,
    microphone_device: Option<String>,
) -> Result<StartResult, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "녹화 상태 잠금 오류".to_string())?;
    if guard.is_some() {
        return Err("이미 녹화 중입니다.".to_string());
    }
    if render_state.0.active.load(Ordering::Acquire) {
        return Err("영상 렌더링이 끝난 뒤 녹화를 시작해 주세요.".to_string());
    }
    if transcription_state.0.active.load(Ordering::Acquire) {
        return Err("로컬 자막 작업이 끝난 뒤 녹화를 시작해 주세요.".to_string());
    }
    let ffmpeg = find_ffmpeg()?;
    let project_root = default_project_root()?;
    fs::create_dir_all(&project_root).map_err(|e| e.to_string())?;
    let now = Local::now();
    let project_dir = project_root.join(now.format("%Y%m%d_%H%M%S_%3f").to_string());
    let project_name = project_name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("흙캡 녹화 {}", Local::now().format("%m-%d %H:%M")));
    let microphone_device = microphone_device
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    fs::create_dir_all(project_dir.join("media")).map_err(|e| e.to_string())?;
    fs::create_dir_all(project_dir.join("events")).map_err(|e| e.to_string())?;
    fs::create_dir_all(project_dir.join("logs")).map_err(|e| e.to_string())?;
    let segment_dir = project_dir.join("media").join("segments");
    fs::create_dir_all(&segment_dir).map_err(|e| e.to_string())?;
    let segment_pattern = segment_dir.join("screen_%05d.mkv");
    let recording_log_path = project_dir.join("logs").join("recording-ffmpeg.log");
    let progress_path = project_dir.join("logs").join("recording-progress.log");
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
        "region" | "screen" => {
            let (desktop_x, desktop_y, desktop_w, desktop_h) = capture_bounds();
            let (x, y, width, height) = clamp_capture_region(
                (desktop_x, desktop_y, desktop_w, desktop_h),
                (
                    selected.x.unwrap_or(desktop_x),
                    selected.y.unwrap_or(desktop_y),
                    selected.width.unwrap_or(desktop_w),
                    selected.height.unwrap_or(desktop_h),
                ),
            );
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

    #[cfg(windows)]
    let (wgc_capture, wgc_fallback_reason) = if capture_mode != "full" {
        let result = start_wgc_with_window_fallback(wgc_capture::CaptureRequest {
            mode: capture_mode.clone(),
            window_handle: selected.handle,
            x: origin_x,
            y: origin_y,
            width,
            height,
            fps: 30,
        });
        match result {
            Ok((capture, fallback_reason)) => {
                if let Some(error) = &fallback_reason {
                    eprintln!("WGC 창 캡처 시작 실패, gdigrab으로 전환: {error}");
                }
                (capture, fallback_reason)
            }
            Err(error) => {
                let _ = fs::remove_dir_all(&project_dir);
                return Err(error);
            }
        }
    } else {
        (None, None)
    };
    #[cfg(windows)]
    if let Some(capture) = &wgc_capture {
        width = capture.width;
        height = capture.height;
    }
    #[cfg(windows)]
    let using_wgc = wgc_capture.is_some();
    #[cfg(not(windows))]
    let using_wgc = false;
    #[cfg(not(windows))]
    let wgc_fallback_reason: Option<String> = None;
    let capture_engine = if using_wgc {
        "windows-graphics-capture"
    } else if wgc_fallback_reason.is_some() {
        "ffmpeg-gdigrab-window-fallback"
    } else {
        "ffmpeg-gdigrab"
    };

    let created_at = now.to_rfc3339();
    let mut draft_manifest = json!({
        "schemaVersion": 2,
        "name": project_name,
        "createdAt": created_at,
        "updatedAt": created_at,
        "media": {
            "screen": "media/screen.mp4",
            "recovery": "media/screen.mkv",
            "segments": "media/segments"
        },
        "capture": {
            "mode": capture_mode,
            "originX": origin_x, "originY": origin_y,
            "width": width, "height": height,
            "fps": 30, "duration": 0.0,
            "engine": capture_engine,
            "wgcFallbackReason": wgc_fallback_reason,
            "audio": {
                "enabled": microphone_device.is_some(),
                "source": "microphone",
                "device": microphone_device
            },
            "inProgress": true, "verified": false
        },
        "events": {
            "pointer": "events/pointer.json", "clicks": "events/clicks.json",
            "pointerLive": "events/pointer.live.json", "clicksLive": "events/clicks.live.json"
        }
    });
    write_json_checkpoint(&project_dir.join("project.json"), &draft_manifest)?;

    let mut command = hidden_command(ffmpeg);
    command.args(["-y", "-hide_banner", "-loglevel", "warning"]);
    if using_wgc {
        command.args([
            "-f",
            "rawvideo",
            "-pixel_format",
            "bgra",
            "-video_size",
            &format!("{width}x{height}"),
            "-framerate",
            "30",
            "-thread_queue_size",
            "1024",
            "-i",
            "pipe:0",
        ]);
    } else {
        command.args(["-f", "gdigrab", "-draw_mouse", "0", "-framerate", "30"]);
        if capture_mode == "region" || capture_mode == "screen" {
            command
                .args(["-offset_x", &origin_x.to_string()])
                .args(["-offset_y", &origin_y.to_string()])
                .args(["-video_size", &format!("{width}x{height}")]);
        }
        command.args(["-thread_queue_size", "1024", "-i", &input]);
    }
    if let Some(device) = &microphone_device {
        command
            .args([
                "-thread_queue_size",
                "1024",
                "-f",
                "dshow",
                "-audio_buffer_size",
                "50",
                "-i",
            ])
            .arg(format!("audio={device}"));
    }
    let recording_log = fs::File::create(&recording_log_path)
        .map_err(|e| format!("녹화 오류 로그를 만들지 못했습니다: {e}"))?;
    command.args(["-map", "0:v:0"]);
    if microphone_device.is_some() {
        command.args([
            "-map",
            "1:a:0",
            "-af",
            "aresample=async=1:first_pts=0",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ar",
            "48000",
            "-ac",
            "2",
        ]);
    } else {
        command.arg("-an");
    }
    if !using_wgc {
        if let Some(filter) = recording_video_filter(&capture_mode) {
            command.args(["-vf", filter]);
        }
    }
    let child = command
        .args([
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
            "-force_key_frames",
            "expr:gte(t,n_forced*10)",
            "-stats_period",
            "0.1",
            "-progress",
        ])
        .arg(&progress_path)
        .args([
            "-f",
            "segment",
            "-segment_time",
            "10",
            "-reset_timestamps",
            "1",
            "-segment_format",
            "matroska",
            "-flush_packets",
            "1",
        ])
        .arg(&segment_pattern)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::from(recording_log))
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(error) => {
            let _ = fs::remove_dir_all(&project_dir);
            return Err(format!("화면 녹화 시작 실패: {error}"));
        }
    };
    let job = match RecordingJob::attach(&child) {
        Ok(job) => job,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            let (_, recorded_bytes) = recording_segment_metrics(&segment_dir);
            if recorded_bytes == 0 {
                let _ = fs::remove_dir_all(&project_dir);
                return Err(error);
            }
            draft_manifest["capture"]["inProgress"] = Value::Bool(true);
            draft_manifest["capture"]["startFailed"] = Value::Bool(true);
            draft_manifest["failure"] = Value::String(error.clone());
            draft_manifest["updatedAt"] = Value::String(Local::now().to_rfc3339());
            let _ = write_json_checkpoint(&project_dir.join("project.json"), &draft_manifest);
            return Err(error);
        }
    };
    #[cfg(windows)]
    let started = wgc_capture
        .as_ref()
        .map(|capture| capture.epoch)
        .unwrap_or_else(Instant::now);
    #[cfg(not(windows))]
    let started = Instant::now();
    let started_at = SystemTime::now();
    let pointer = Arc::new(Mutex::new(Vec::new()));
    let clicks = Arc::new(Mutex::new(Vec::new()));
    let running = Arc::new(AtomicBool::new(true));
    let stop_requested = Arc::new(AtomicBool::new(false));
    #[cfg(windows)]
    let video_writer = if let Some(capture) = &wgc_capture {
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "WGC 인코더 입력 파이프를 열지 못했습니다.".to_string())?;
        Some(spawn_wgc_video_writer(
            capture.frames.clone(),
            capture.pool.clone(),
            stdin,
            running.clone(),
            capture.epoch,
            30,
        ))
    } else {
        None
    };
    let ffmpeg_stdin = Arc::new(Mutex::new(if using_wgc {
        None
    } else {
        child.stdin.take()
    }));
    let tracker = spawn_tracker(
        app.clone(),
        started,
        project_dir.join("events"),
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
        segment_dir,
        progress_path,
        project_name,
        capture_mode: capture_mode.clone(),
        microphone_device,
        child,
        _job: job,
        started,
        started_at,
        last_progress_at: started,
        last_progress_seconds: 0.0,
        event_time_offset: None,
        verified: false,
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
        #[cfg(windows)]
        wgc_capture,
        #[cfg(windows)]
        video_writer,
        shared_capture_clock: using_wgc,
        ended_elapsed: None,
        failure: None,
    });
    drop(guard);
    spawn_recording_watchdog(app.clone(), state.0.clone());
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

fn request_session_stop(session: &RecordingSession) {
    session.stop_requested.store(true, Ordering::Relaxed);
    session.running.store(false, Ordering::Relaxed);
    if let Ok(mut stdin_guard) = session.ffmpeg_stdin.lock() {
        if let Some(mut stdin) = stdin_guard.take() {
            let _ = stdin.write_all(b"q\n");
            let _ = stdin.flush();
        }
    }
}

fn restore_main_window(app: &tauri::AppHandle) {
    close_recording_indicator(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn recording_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, RecorderState>,
) -> RecordingStatus {
    let Ok(mut guard) = state.0.lock() else {
        return RecordingStatus {
            active: false,
            verified: false,
            stop_requested: false,
            elapsed: 0.0,
            segments: 0,
            bytes_written: 0,
            health: "failed".to_string(),
            error: Some("녹화 상태를 확인하지 못했습니다.".to_string()),
        };
    };
    let result = match guard.as_mut() {
        Some(session) => {
            let (segments, bytes_written) = recording_segment_metrics(&session.segment_dir);
            if let Some(progress) = read_ffmpeg_progress(&session.progress_path) {
                if progress > session.last_progress_seconds + 0.001 {
                    session.last_progress_seconds = progress;
                    session.last_progress_at = Instant::now();
                }
            }
            if !session.verified && session.last_progress_seconds >= 0.05 && bytes_written > 0 {
                session.verified = true;
                let event_time_offset = if session.shared_capture_clock {
                    0.0
                } else {
                    recording_event_time_offset(
                        session.started_at,
                        &session.progress_path,
                        session.last_progress_seconds,
                    )
                };
                session.event_time_offset = Some(event_time_offset);
                let manifest_path = session.project_dir.join("project.json");
                let mut manifest = read_json_value(&manifest_path, json!({}));
                manifest["capture"]["verified"] = Value::Bool(true);
                manifest["capture"]["pointerTimeOffset"] = Value::from(event_time_offset);
                manifest["updatedAt"] = Value::String(Local::now().to_rfc3339());
                let _ = write_json_checkpoint(&manifest_path, &manifest);
            }
            let mut requested = session.stop_requested.load(Ordering::Relaxed);
            match session.child.try_wait() {
                Ok(None) => {
                    if !requested
                        && session.failure.is_none()
                        && recording_is_stalled(
                            session.started.elapsed(),
                            session.verified,
                            session.last_progress_at.elapsed(),
                        )
                    {
                        let message = if session.verified {
                            format!(
                                "실제 영상 저장이 {:.1}초에서 {}초 이상 멈췄습니다. 녹화를 중단하고 저장된 조각을 복구합니다.",
                                session.last_progress_seconds,
                                RECORDING_STALL_LIMIT.as_secs()
                            )
                        } else {
                            "녹화기가 실행됐지만 실제 영상 프레임 저장을 확인하지 못했습니다. 빈 녹화로 표시하지 않고 복구를 시도합니다.".to_string()
                        };
                        session.failure = Some(message);
                        request_session_stop(session);
                        requested = true;
                    }
                    let health = if session.failure.is_some() {
                        "stalled"
                    } else if requested {
                        "stopping"
                    } else if session.verified {
                        "recording"
                    } else {
                        "starting"
                    };
                    RecordingStatus {
                        active: !requested && session.failure.is_none(),
                        verified: session.verified,
                        stop_requested: requested,
                        elapsed: session.last_progress_seconds,
                        segments,
                        bytes_written,
                        health: health.to_string(),
                        error: session.failure.clone(),
                    }
                }
                Ok(Some(status)) => {
                    let elapsed = *session
                        .ended_elapsed
                        .get_or_insert(session.last_progress_seconds);
                    session.running.store(false, Ordering::Relaxed);
                    if !requested && session.failure.is_none() {
                        session.failure = Some(format!(
                            "화면 녹화기가 {elapsed:.1}초에 예기치 않게 종료됐습니다 (종료 코드 {}). 저장된 구간을 복구합니다.",
                            status.code().map_or_else(|| "없음".to_string(), |code| code.to_string())
                        ));
                        session.stop_requested.store(true, Ordering::Relaxed);
                    }
                    RecordingStatus {
                        active: false,
                        verified: session.verified,
                        stop_requested: session.stop_requested.load(Ordering::Relaxed),
                        elapsed,
                        segments,
                        bytes_written,
                        health: if session.failure.is_some() {
                            "failed"
                        } else {
                            "stopping"
                        }
                        .to_string(),
                        error: session.failure.clone(),
                    }
                }
                Err(error) => {
                    let elapsed = *session
                        .ended_elapsed
                        .get_or_insert(session.last_progress_seconds);
                    session.running.store(false, Ordering::Relaxed);
                    session.stop_requested.store(true, Ordering::Relaxed);
                    session.failure = Some(format!("화면 녹화기 상태 확인 실패: {error}"));
                    RecordingStatus {
                        active: false,
                        verified: session.verified,
                        stop_requested: true,
                        elapsed,
                        segments,
                        bytes_written,
                        health: "failed".to_string(),
                        error: session.failure.clone(),
                    }
                }
            }
        }
        None => RecordingStatus {
            active: false,
            verified: false,
            stop_requested: false,
            elapsed: 0.0,
            segments: 0,
            bytes_written: 0,
            health: "idle".to_string(),
            error: None,
        },
    };
    let failed = result.error.is_some();
    drop(guard);
    if failed {
        restore_main_window(&app);
    }
    result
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
    request_session_stop(session);
    drop(guard);
    restore_main_window(&app);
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
    session.running.store(false, Ordering::Relaxed);
    request_session_stop(&session);
    #[cfg(windows)]
    let capture_dropped = if let Some(capture) = session.wgc_capture.as_mut() {
        let dropped = capture.dropped_count();
        capture.stop();
        dropped
    } else {
        0
    };
    #[cfg(not(windows))]
    let capture_dropped = 0_u64;
    #[cfg(windows)]
    if let Some(writer) = session.video_writer.take() {
        if let Ok(Err(error)) = writer.join() {
            session.failure.get_or_insert(error);
        }
    }
    let (status, forced_stop) =
        wait_for_child_with_timeout(&mut session.child, RECORDING_STOP_TIMEOUT)?;
    let observed_elapsed =
        read_ffmpeg_progress(&session.progress_path).unwrap_or(session.last_progress_seconds);
    if let Some(tracker) = session.tracker.take() {
        let _ = tracker.join();
    }
    let mut warning = session.failure.clone();
    if forced_stop && warning.is_none() {
        warning = Some(format!(
            "녹화기가 {}초 안에 닫히지 않아 강제 종료했습니다. 완료된 녹화 조각은 그대로 복구했습니다.",
            RECORDING_STOP_TIMEOUT.as_secs()
        ));
    }
    if !status.success() && warning.is_none() {
        warning = Some(format!(
            "화면 녹화기가 정상 종료되지 않았습니다 (종료 코드 {}). 저장된 구간을 복구했습니다.",
            status
                .code()
                .map_or_else(|| "없음".to_string(), |code| code.to_string())
        ));
    }

    let mut pointer = session
        .pointer
        .lock()
        .map_err(|_| "커서 데이터 잠금 오류".to_string())?
        .clone();
    let mut clicks = session
        .clicks
        .lock()
        .map_err(|_| "클릭 데이터 잠금 오류".to_string())?
        .clone();
    let events_dir = session.project_dir.join("events");
    write_json_checkpoint(&events_dir.join("pointer.json"), &pointer)?;
    write_json_checkpoint(&events_dir.join("clicks.json"), &clicks)?;
    let raw_path = session.project_dir.join("media").join("screen.mkv");
    let preview_path = session.project_dir.join("media").join("screen.mp4");
    let recording_log_path = session
        .project_dir
        .join("logs")
        .join("recording-ffmpeg.log");
    consolidate_recording_segments(&session.segment_dir, &raw_path, &recording_log_path)?;
    remux_recording(&raw_path, &preview_path, &recording_log_path)?;
    let duration = probe_media_duration(&preview_path)?;
    if duration <= 0.0 {
        return Err("실제 녹화 영상 길이가 0초입니다.".to_string());
    }
    let event_time_offset = session.event_time_offset.unwrap_or(0.0);
    align_recording_events(&mut pointer, &mut clicks, event_time_offset, duration);
    if (observed_elapsed - duration).abs() > 2.0 && warning.is_none() {
        warning = Some(format!(
            "화면 기록 길이({duration:.1}초)와 녹화 타이머({observed_elapsed:.1}초)가 달라 실제 영상 길이로 저장했습니다."
        ));
    }
    write_json_checkpoint(&events_dir.join("pointer.json"), &pointer)?;
    write_json_checkpoint(&events_dir.join("clicks.json"), &clicks)?;
    let media_path = preview_path;
    let manifest_path = session.project_dir.join("project.json");
    let mut manifest = read_json_value(&manifest_path, json!({}));
    manifest["schemaVersion"] = Value::from(2);
    manifest["name"] = Value::String(session.project_name);
    manifest["updatedAt"] = Value::String(Local::now().to_rfc3339());
    manifest["media"] = json!({
        "screen": "media/screen.mp4", "recovery": "media/screen.mkv",
        "segments": "media/segments"
    });
    manifest["capture"] = json!({
        "mode": session.capture_mode,
        "originX": session.origin_x, "originY": session.origin_y,
        "width": session.width, "height": session.height,
        "fps": 30, "duration": duration,
        "engine": if session.shared_capture_clock { "windows-graphics-capture" } else { "ffmpeg-gdigrab" },
        "droppedFrames": capture_dropped,
        "audio": {
            "enabled": session.microphone_device.is_some(),
            "source": "microphone",
            "device": session.microphone_device
        },
        "pointerTimeOffset": event_time_offset,
        "inProgress": false, "verified": session.verified,
        "recovered": warning.is_some()
    });
    manifest["events"] =
        json!({ "pointer": "events/pointer.json", "clicks": "events/clicks.json" });
    if let Some(message) = &warning {
        manifest["recoveryWarning"] = Value::String(message.clone());
    }
    write_json_checkpoint(&manifest_path, &manifest)?;
    if warning.is_none() {
        let _ = fs::remove_dir_all(&session.segment_dir);
        for path in [
            events_dir.join("pointer.live.json"),
            events_dir.join("clicks.live.json"),
        ] {
            let _ = fs::remove_file(&path);
            let _ = fs::remove_file(sibling_with_suffix(&path, "prev"));
            let _ = fs::remove_file(sibling_with_suffix(&path, "tmp"));
        }
    }

    Ok(StopResult {
        project_dir: session.project_dir.to_string_lossy().to_string(),
        media_path: media_path.to_string_lossy().to_string(),
        duration,
        width: session.width,
        height: session.height,
        fps: 30,
        pointer_samples: pointer.len(),
        clicks: clicks.len(),
        has_audio: session.microphone_device.is_some(),
        warning,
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

fn transcription_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("scripts")
        .join("transcribe_project.py");
    if dev.exists() {
        return Ok(dev);
    }
    let bundled = app
        .path()
        .resource_dir()
        .map_err(|error| format!("앱 리소스 경로를 찾지 못했습니다: {error}"))?
        .join("scripts")
        .join("transcribe_project.py");
    if bundled.exists() {
        Ok(bundled)
    } else {
        Err("로컬 자막 스크립트를 찾지 못했습니다.".to_string())
    }
}

const TRANSCRIPTION_MODEL_BYTES: u64 = 190_085_487;
const TRANSCRIPTION_MODEL_NAME: &str = "ggml-small-q5_1.bin";

fn transcription_model_root() -> Result<PathBuf, String> {
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "LOCALAPPDATA를 찾을 수 없습니다.".to_string())?;
    Ok(local_app_data
        .join("HeukCap")
        .join("models")
        .join("whisper"))
}

fn transcription_progress_path() -> Result<PathBuf, String> {
    Ok(transcription_model_root()?.join("transcription.progress.json"))
}

fn cleanup_transcription_work_files() {
    let Ok(model_root) = transcription_model_root() else {
        return;
    };
    let Some(app_root) = model_root.parent().and_then(Path::parent) else {
        return;
    };
    let work_root = app_root.join("transcription-work");
    for name in ["input.wav", "captions.srt"] {
        let _ = fs::remove_file(work_root.join(name));
    }
}

fn transcription_model_installed(model_root: &Path) -> bool {
    model_root
        .join(TRANSCRIPTION_MODEL_NAME)
        .metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() == TRANSCRIPTION_MODEL_BYTES)
}

fn whisper_program() -> Result<PathBuf, String> {
    if let Some(root) = BUNDLED_RUNTIME_ROOT.get() {
        let program = root.join("whisper").join("whisper-cli.exe");
        if program.is_file() {
            return Ok(program);
        }
    }
    if cfg!(debug_assertions) {
        let program = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("runtime")
            .join("windows-x86_64")
            .join("whisper")
            .join("whisper-cli.exe");
        if program.is_file() {
            return Ok(program);
        }
    }
    Err("내장 로컬 자막 실행파일이 없습니다. 흙캡 전체 설치본을 다시 설치해 주세요.".to_string())
}

fn read_json_value(path: &Path, fallback: Value) -> Value {
    read_json_checkpoint(path).unwrap_or(fallback)
}

fn recording_segments_are_stable(segment_dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(segment_dir) else {
        return true;
    };
    entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(OsStr::to_str) == Some("mkv"))
        .filter_map(|path| path.metadata().ok())
        .filter_map(|metadata| metadata.modified().ok())
        .all(|modified| {
            SystemTime::now()
                .duration_since(modified)
                .unwrap_or_default()
                >= RECOVERY_STABILITY_DELAY
        })
}

fn mark_empty_recording_failed(
    project_dir: &Path,
    manifest: &mut Value,
    message: &str,
) -> Result<(), String> {
    manifest["updatedAt"] = Value::String(Local::now().to_rfc3339());
    manifest["capture"]["inProgress"] = Value::Bool(false);
    manifest["capture"]["verified"] = Value::Bool(false);
    manifest["capture"]["failed"] = Value::Bool(true);
    manifest["capture"]["duration"] = Value::from(0.0);
    manifest["recoveryWarning"] = Value::String(message.to_string());
    write_json_checkpoint(&project_dir.join("project.json"), manifest)
}

fn recover_interrupted_project(project_dir: &Path) -> Result<f64, String> {
    let manifest_path = project_dir.join("project.json");
    let mut manifest = read_json_value(&manifest_path, json!({}));
    let segment_dir = project_dir.join("media").join("segments");
    recording_segments(&segment_dir)?;

    let raw_path = project_dir.join("media").join("screen.mkv");
    let preview_path = project_dir.join("media").join("screen.mp4");
    let log_path = project_dir.join("logs").join("recovery.log");
    consolidate_recording_segments(&segment_dir, &raw_path, &log_path)?;
    remux_recording(&raw_path, &preview_path, &log_path)?;
    let duration = probe_media_duration(&preview_path)?;
    if duration <= 0.0 {
        return Err(
            "복구한 영상의 실제 길이가 0초입니다. 녹화 조각은 그대로 보존했습니다.".to_string(),
        );
    }

    let events_dir = project_dir.join("events");
    let pointer_path = events_dir.join("pointer.json");
    let clicks_path = events_dir.join("clicks.json");
    let mut pointer: Vec<PointerSample> = read_json_checkpoint(&pointer_path)
        .or_else(|| read_json_checkpoint(&events_dir.join("pointer.live.json")))
        .unwrap_or_default();
    let mut clicks: Vec<ClickEvent> = read_json_checkpoint(&clicks_path)
        .or_else(|| read_json_checkpoint(&events_dir.join("clicks.live.json")))
        .unwrap_or_default();
    let event_time_offset = manifest
        .pointer("/capture/pointerTimeOffset")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    align_recording_events(&mut pointer, &mut clicks, event_time_offset, duration);
    write_json_checkpoint(&pointer_path, &pointer)?;
    write_json_checkpoint(&clicks_path, &clicks)?;

    manifest["schemaVersion"] = Value::from(2);
    manifest["updatedAt"] = Value::String(Local::now().to_rfc3339());
    manifest["media"] = json!({
        "screen": "media/screen.mp4", "recovery": "media/screen.mkv",
        "segments": "media/segments"
    });
    manifest["capture"]["duration"] = Value::from(duration);
    manifest["capture"]["inProgress"] = Value::Bool(false);
    manifest["capture"]["verified"] = Value::Bool(true);
    manifest["capture"]["recovered"] = Value::Bool(true);
    manifest["events"] =
        json!({ "pointer": "events/pointer.json", "clicks": "events/clicks.json" });
    manifest["recoveryWarning"] = Value::String(
        "앱이 정상 종료되기 전에 끝난 녹화를 완료된 MKV 조각에서 자동 복구했습니다.".to_string(),
    );
    write_json_checkpoint(&manifest_path, &manifest)?;
    Ok(duration)
}

#[tauri::command]
fn recover_incomplete_projects(
    state: tauri::State<'_, RecorderState>,
) -> Result<RecoveryResult, String> {
    let active_project = state
        .0
        .lock()
        .map_err(|_| "녹화 상태 잠금 오류".to_string())?
        .as_ref()
        .map(|session| session.project_dir.clone());
    let mut result = RecoveryResult {
        recovered: 0,
        pending: 0,
        failed: Vec::new(),
    };
    for root in project_roots()? {
        if !root.exists() {
            continue;
        }
        for entry in fs::read_dir(root).map_err(|error| error.to_string())? {
            let Ok(entry) = entry else { continue };
            let project_dir = entry.path();
            let manifest_path = project_dir.join("project.json");
            if !project_dir.is_dir() || !manifest_path.exists() {
                continue;
            }
            let manifest = read_json_value(&manifest_path, json!({}));
            if !manifest
                .pointer("/capture/inProgress")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                continue;
            }
            if active_project.as_ref() == Some(&project_dir) {
                result.pending += 1;
                continue;
            }
            let segment_dir = project_dir.join("media").join("segments");
            let (segment_count, segment_bytes) = recording_segment_metrics(&segment_dir);
            if segment_count == 0 || segment_bytes == 0 {
                let name = manifest
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("이름 없는 녹화")
                    .to_string();
                let message = "녹화 장치가 첫 영상 프레임을 만들기 전에 종료되어 복구할 원본이 없습니다. 실패 기록과 오류 로그는 보관했습니다.";
                let mut failed_manifest = manifest;
                match mark_empty_recording_failed(&project_dir, &mut failed_manifest, message) {
                    Ok(()) => result.failed.push(format!("{name}: {message}")),
                    Err(error) => result.failed.push(format!("{name}: {error}")),
                }
                continue;
            }
            if !recording_segments_are_stable(&segment_dir) {
                result.pending += 1;
                continue;
            }
            match recover_interrupted_project(&project_dir) {
                Ok(_) => result.recovered += 1,
                Err(error) => result.failed.push(format!(
                    "{}: {error}",
                    manifest
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("이름 없는 녹화")
                )),
            }
        }
    }
    Ok(result)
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
    if manifest
        .pointer("/capture/failed")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Err("이 녹화는 첫 영상 프레임이 저장되기 전에 실패해 열 수 있는 원본이 없습니다. 보관함의 폴더 버튼에서 오류 로그를 확인할 수 있습니다.".to_string());
    }
    if manifest
        .pointer("/capture/inProgress")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Err(
            "이 녹화는 중단 복구를 기다리고 있습니다. 잠시 뒤 보관함을 다시 열어 주세요."
                .to_string(),
        );
    }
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
    let reported_duration = capture
        .get("duration")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let effective_duration = probe_media_duration(&media_path)
        .ok()
        .filter(|duration| *duration > 0.0)
        .unwrap_or(reported_duration);
    Ok(json!({
        "project": {
            "projectDir": project_dir.to_string_lossy(),
            "mediaPath": media_path.to_string_lossy(),
            "duration": effective_duration,
            "width": capture.get("width").and_then(Value::as_i64).unwrap_or(0),
            "height": capture.get("height").and_then(Value::as_i64).unwrap_or(0),
            "fps": capture.get("fps").and_then(Value::as_f64).unwrap_or(30.0),
            "pointerSamples": pointers.as_array().map(Vec::len).unwrap_or(0),
            "clicks": clicks.as_array().map(Vec::len).unwrap_or(0),
            "captureMode": capture.get("mode").and_then(Value::as_str).unwrap_or("full"),
            "hasAudio": capture.pointer("/audio/enabled").and_then(Value::as_bool).unwrap_or(false),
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

fn compare_project_summaries(left: &Value, right: &Value) -> std::cmp::Ordering {
    let unavailable = |project: &Value| {
        project
            .get("failed")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            || project
                .get("inProgress")
                .and_then(Value::as_bool)
                .unwrap_or(false)
    };
    unavailable(left).cmp(&unavailable(right)).then_with(|| {
        right
            .get("updatedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .cmp(left.get("updatedAt").and_then(Value::as_str).unwrap_or(""))
    })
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
            let in_progress = capture
                .get("inProgress")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let recovered = capture
                .get("recovered")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let failed = capture
                .get("failed")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            projects.push(json!({
                "projectDir": path.to_string_lossy(),
                "name": manifest.get("name").and_then(Value::as_str).unwrap_or("이름 없는 프로젝트"),
                "createdAt": manifest.get("createdAt").and_then(Value::as_str).unwrap_or(""),
                "updatedAt": manifest.get("updatedAt").and_then(Value::as_str).unwrap_or(""),
                "duration": capture.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
                "width": capture.get("width").and_then(Value::as_i64).unwrap_or(0),
                "height": capture.get("height").and_then(Value::as_i64).unwrap_or(0),
                "captureMode": capture.get("mode").and_then(Value::as_str).unwrap_or("full"),
                "hasAudio": capture.pointer("/audio/enabled").and_then(Value::as_bool).unwrap_or(false),
                "clicks": click_count,
                "saved": path.join("edit.json").exists(),
                "inProgress": in_progress,
                "recovered": recovered,
                "failed": failed,
                "packagePath": manifest.get("packagePath").and_then(Value::as_str),
            }));
        }
    }
    projects.sort_by(compare_project_summaries);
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
    write_json_checkpoint(&project_dir.join("edit.autosave.json"), &edit)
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
    write_json_checkpoint(&project_dir.join("edit.json"), &request.edit)?;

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
    write_json_checkpoint(&project_dir.join("project.json"), &manifest)?;

    let output = bundled_python_command()?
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

fn render_project_blocking(
    app: tauri::AppHandle,
    request: RenderRequest,
    control: Arc<RenderControl>,
) -> Result<String, String> {
    let project_dir = checked_project_dir(&request.project_dir)?;
    let progress_path = project_dir.join("render.progress.json");
    fs::write(
        &progress_path,
        serde_json::to_vec(&json!({
            "status": "queued", "percent": 0.0, "currentFrame": 0,
            "totalFrames": 0, "message": "렌더 작업을 시작합니다.", "output": ""
        }))
        .map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    let render_edit = project_dir.join("edit.render.json");
    let result = (|| -> Result<String, String> {
        fs::write(
            &render_edit,
            serde_json::to_vec_pretty(&request.edit).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let mut command = bundled_python_command()?;
        let mut child = command
            .arg(renderer_script(&app)?)
            .arg(&project_dir)
            .arg(&render_edit)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("렌더러 실행 실패: {e}"))?;
        control.pid.store(child.id(), Ordering::Release);
        let _job = match RecordingJob::attach(&child) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "렌더 프로세스를 안전하게 보호하지 못했습니다: {error}"
                ));
            }
        };
        if control.cancel_requested.load(Ordering::Acquire) {
            let _ = child.kill();
        }
        let output = child
            .wait_with_output()
            .map_err(|e| format!("렌더러 종료 확인 실패: {e}"))?;
        control.pid.store(0, Ordering::Release);
        if control.cancel_requested.load(Ordering::Acquire) {
            return Err("영상 내보내기를 중지했습니다.".to_string());
        }
        if !output.status.success() {
            return Err(format!(
                "렌더 실패: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if path.is_empty() {
            Err("렌더 결과 경로가 비어 있습니다.".to_string())
        } else {
            Ok(path)
        }
    })();
    if result.is_err() {
        cleanup_partial_exports(&project_dir);
    }
    if let Err(error) = &result {
        let previous = read_json_value(&progress_path, json!({}));
        let _ = fs::write(
            &progress_path,
            serde_json::to_vec(&json!({
                "status": "error",
                "percent": previous.get("percent").and_then(Value::as_f64).unwrap_or(0.0),
                "currentFrame": previous.get("currentFrame").and_then(Value::as_u64).unwrap_or(0),
                "totalFrames": previous.get("totalFrames").and_then(Value::as_u64).unwrap_or(0),
                "message": error,
                "output": ""
            }))
            .unwrap_or_default(),
        );
    }
    result
}

#[tauri::command]
async fn render_project(
    app: tauri::AppHandle,
    request: RenderRequest,
    recorder_state: tauri::State<'_, RecorderState>,
    render_state: tauri::State<'_, RenderState>,
    transcription_state: tauri::State<'_, TranscriptionState>,
) -> Result<String, String> {
    {
        let recorder_guard = recorder_state
            .0
            .lock()
            .map_err(|_| "녹화 상태 잠금 오류".to_string())?;
        if recorder_guard.is_some() {
            return Err("녹화 중에는 영상을 렌더링할 수 없습니다.".to_string());
        }
        if transcription_state.0.active.load(Ordering::Acquire) {
            return Err("로컬 자막 작업이 끝난 뒤 영상을 렌더링해 주세요.".to_string());
        }
        if render_state
            .0
            .active
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err("이미 영상 렌더링이 진행 중입니다.".to_string());
        }
    }
    render_state
        .0
        .cancel_requested
        .store(false, Ordering::Release);
    render_state.0.pid.store(0, Ordering::Release);
    let control = render_state.0.clone();
    let worker_control = control.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        render_project_blocking(app, request, worker_control)
    })
    .await
    .map_err(|error| format!("렌더 작업 스레드 오류: {error}"));
    control.pid.store(0, Ordering::Release);
    control.active.store(false, Ordering::Release);
    result?
}

fn cleanup_partial_exports(project_dir: &Path) {
    let exports = project_dir.join("exports");
    let Ok(entries) = fs::read_dir(exports) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file()
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(".partial.mp4"))
        {
            let _ = fs::remove_file(path);
        }
    }
}

#[tauri::command]
fn cancel_render(
    project_dir: String,
    render_state: tauri::State<'_, RenderState>,
) -> Result<(), String> {
    let project_dir = checked_project_dir(&project_dir)?;
    if !render_state.0.active.load(Ordering::Acquire) {
        return Ok(());
    }
    render_state
        .0
        .cancel_requested
        .store(true, Ordering::Release);
    let pid = render_state.0.pid.load(Ordering::Acquire);
    if pid != 0 {
        #[cfg(windows)]
        {
            let output = hidden_command("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output()
                .map_err(|error| format!("렌더 프로세스 중지 실패: {error}"))?;
            if !output.status.success() {
                render_state
                    .0
                    .cancel_requested
                    .store(false, Ordering::Release);
                return Err(format!(
                    "렌더 프로세스를 중지하지 못했습니다: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
        #[cfg(not(windows))]
        {
            let output = hidden_command("kill")
                .args(["-TERM", &pid.to_string()])
                .output()
                .map_err(|error| format!("렌더 프로세스 중지 실패: {error}"))?;
            if !output.status.success() {
                render_state
                    .0
                    .cancel_requested
                    .store(false, Ordering::Release);
                return Err(format!(
                    "렌더 프로세스를 중지하지 못했습니다: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
    }
    cleanup_partial_exports(&project_dir);
    Ok(())
}

#[tauri::command]
fn render_status(project_dir: String) -> Result<Value, String> {
    let project_dir = checked_project_dir(&project_dir)?;
    Ok(read_json_value(
        &project_dir.join("render.progress.json"),
        json!({
            "status": "queued", "percent": 0.0, "currentFrame": 0,
            "totalFrames": 0, "message": "렌더 작업을 기다리고 있습니다.", "output": ""
        }),
    ))
}

fn write_transcription_progress(status: &str, percent: f64, message: &str) {
    let Ok(path) = transcription_progress_path() else {
        return;
    };
    let _ = fs::create_dir_all(path.parent().unwrap_or_else(|| Path::new(".")));
    let _ = write_json_checkpoint(
        &path,
        &json!({
            "status": status,
            "percent": percent,
            "message": message,
            "modelInstalled": transcription_model_root()
                .map(|root| transcription_model_installed(&root))
                .unwrap_or(false),
            "expectedModelBytes": TRANSCRIPTION_MODEL_BYTES
        }),
    );
}

fn run_transcription_process(
    mut command: Command,
    control: Arc<TranscriptionControl>,
) -> Result<Value, String> {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("로컬 자막 도구 실행 실패: {error}"))?;
    control.pid.store(child.id(), Ordering::Release);
    let _job = match RecordingJob::attach(&child) {
        Ok(job) => job,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "로컬 자막 프로세스를 안전하게 보호하지 못했습니다: {error}"
            ));
        }
    };
    if control.cancel_requested.load(Ordering::Acquire) {
        let _ = child.kill();
    }
    let output = child
        .wait_with_output()
        .map_err(|error| format!("로컬 자막 도구 종료 확인 실패: {error}"))?;
    control.pid.store(0, Ordering::Release);
    if control.cancel_requested.load(Ordering::Acquire) {
        return Err("로컬 자막 만들기를 중지했습니다.".to_string());
    }
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "로컬 자막 만들기에 실패했습니다.".to_string()
        } else {
            stderr
        });
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let result_line = stdout
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .ok_or_else(|| "로컬 자막 결과가 비어 있습니다.".to_string())?;
    serde_json::from_str(result_line)
        .map_err(|error| format!("로컬 자막 결과를 읽지 못했습니다: {error}"))
}

fn begin_transcription(
    recorder_state: &RecorderState,
    render_state: &RenderState,
    transcription_state: &TranscriptionState,
) -> Result<Arc<TranscriptionControl>, String> {
    if recorder_state
        .0
        .lock()
        .map_err(|_| "녹화 상태 잠금 오류".to_string())?
        .is_some()
    {
        return Err("녹화를 종료한 뒤 로컬 자막을 만들어 주세요.".to_string());
    }
    if render_state.0.active.load(Ordering::Acquire) {
        return Err("영상 내보내기가 끝난 뒤 로컬 자막을 만들어 주세요.".to_string());
    }
    if transcription_state
        .0
        .active
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("이미 로컬 자막 작업이 진행 중입니다.".to_string());
    }
    transcription_state
        .0
        .cancel_requested
        .store(false, Ordering::Release);
    transcription_state.0.pid.store(0, Ordering::Release);
    Ok(transcription_state.0.clone())
}

fn finish_transcription(control: &TranscriptionControl, result: &Result<Value, String>) {
    control.pid.store(0, Ordering::Release);
    control.active.store(false, Ordering::Release);
    if let Err(error) = result {
        if control.cancel_requested.load(Ordering::Acquire) {
            write_transcription_progress("cancelled", 0.0, "로컬 자막 만들기를 중지했습니다.");
        } else {
            write_transcription_progress("error", 0.0, error);
        }
    }
}

#[tauri::command]
fn transcription_status(
    transcription_state: tauri::State<'_, TranscriptionState>,
) -> Result<Value, String> {
    let model_root = transcription_model_root()?;
    let model_path = model_root.join(TRANSCRIPTION_MODEL_NAME);
    let installed = transcription_model_installed(&model_root);
    let model_bytes = model_path
        .metadata()
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    let mut status = read_json_value(
        &transcription_progress_path()?,
        json!({
            "status": if installed { "ready" } else { "idle" },
            "percent": if installed { 100.0 } else { 0.0 },
            "message": if installed { "한국어 자막 모델이 준비되어 있습니다." } else { "처음 사용할 때 한국어 모델을 내려받습니다." }
        }),
    );
    status["active"] = Value::Bool(transcription_state.0.active.load(Ordering::Acquire));
    status["modelInstalled"] = Value::Bool(installed);
    status["modelBytes"] = Value::from(model_bytes);
    status["expectedModelBytes"] = Value::from(TRANSCRIPTION_MODEL_BYTES);
    Ok(status)
}

#[tauri::command]
async fn download_transcription_model(
    app: tauri::AppHandle,
    recorder_state: tauri::State<'_, RecorderState>,
    render_state: tauri::State<'_, RenderState>,
    transcription_state: tauri::State<'_, TranscriptionState>,
) -> Result<Value, String> {
    let control = begin_transcription(&recorder_state, &render_state, &transcription_state)?;
    let worker_control = control.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let model_root = transcription_model_root()?;
        fs::create_dir_all(&model_root).map_err(|error| error.to_string())?;
        let mut command = bundled_python_command()?;
        command
            .arg(transcription_script(&app)?)
            .arg("download")
            .arg(&model_root)
            .arg(transcription_progress_path()?);
        run_transcription_process(command, worker_control)
    })
    .await
    .map_err(|error| format!("모델 다운로드 작업 스레드 오류: {error}"))?;
    finish_transcription(&control, &result);
    result
}

#[tauri::command]
async fn transcribe_project(
    app: tauri::AppHandle,
    project_dir: String,
    recorder_state: tauri::State<'_, RecorderState>,
    render_state: tauri::State<'_, RenderState>,
    transcription_state: tauri::State<'_, TranscriptionState>,
) -> Result<Value, String> {
    let project_dir = checked_project_dir(&project_dir)?;
    let worker_project_dir = project_dir.clone();
    let control = begin_transcription(&recorder_state, &render_state, &transcription_state)?;
    let worker_control = control.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let model_root = transcription_model_root()?;
        let mut command = bundled_python_command()?;
        command
            .arg(transcription_script(&app)?)
            .arg("transcribe")
            .arg(&model_root)
            .arg(transcription_progress_path()?)
            .arg("--project-dir")
            .arg(&worker_project_dir)
            .arg("--whisper")
            .arg(whisper_program()?)
            .arg("--ffmpeg")
            .arg(find_ffmpeg()?);
        run_transcription_process(command, worker_control)
    })
    .await
    .map_err(|error| format!("로컬 자막 작업 스레드 오류: {error}"))?;
    if control.cancel_requested.load(Ordering::Acquire) {
        cleanup_transcription_work_files();
    }
    finish_transcription(&control, &result);
    result
}

#[tauri::command]
fn cancel_transcription(
    transcription_state: tauri::State<'_, TranscriptionState>,
) -> Result<(), String> {
    if !transcription_state.0.active.load(Ordering::Acquire) {
        return Ok(());
    }
    transcription_state
        .0
        .cancel_requested
        .store(true, Ordering::Release);
    let pid = transcription_state.0.pid.load(Ordering::Acquire);
    if pid != 0 {
        #[cfg(windows)]
        {
            let output = hidden_command("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output()
                .map_err(|error| format!("로컬 자막 프로세스 중지 실패: {error}"))?;
            if !output.status.success() {
                return Err(format!(
                    "로컬 자막 프로세스를 중지하지 못했습니다: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
        #[cfg(not(windows))]
        {
            let output = hidden_command("kill")
                .args(["-TERM", &pid.to_string()])
                .output()
                .map_err(|error| format!("로컬 자막 프로세스 중지 실패: {error}"))?;
            if !output.status.success() {
                return Err("로컬 자막 프로세스를 중지하지 못했습니다.".to_string());
            }
        }
    }
    write_transcription_progress("cancelled", 0.0, "로컬 자막 만들기를 중지했습니다.");
    cleanup_transcription_work_files();
    Ok(())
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

#[cfg(test)]
#[allow(clippy::items_after_test_module)]
mod tests {
    use super::*;

    fn test_dir(label: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("heukcap-{label}-{}-{unique}", std::process::id()))
    }

    #[test]
    fn failed_program_resolution_is_not_cached() {
        let cache = OnceLock::new();
        assert!(cache_resolved_program(&cache, || Err("not ready".to_string())).is_err());
        assert!(cache.get().is_none());

        let expected = PathBuf::from("ffmpeg-ready.exe");
        assert_eq!(
            cache_resolved_program(&cache, || Ok(expected.clone())).unwrap(),
            expected
        );
        assert_eq!(cache.get(), Some(&expected));
    }

    #[test]
    fn clamps_the_real_failed_region_inside_the_desktop() {
        let region = clamp_capture_region((0, 0, 1920, 1080), (6, 5, 1920, 1022));
        assert_eq!(region, (0, 5, 1920, 1022));
        assert!(region.0 + region.2 <= 1920);
        assert!(region.1 + region.3 <= 1080);
    }

    #[test]
    fn clamps_regions_on_a_negative_origin_multi_monitor_desktop() {
        let region = clamp_capture_region((-1920, -120, 4480, 1560), (2400, 1300, 900, 500));
        assert_eq!(region, (1660, 940, 900, 500));
        assert!(region.0 >= -1920);
        assert!(region.0 + region.2 <= 2560);
        assert!(region.1 >= -120);
        assert!(region.1 + region.3 <= 1440);
    }

    #[cfg(windows)]
    #[test]
    fn window_wgc_start_failure_falls_back_to_gdigrab() {
        let (capture, reason) = start_wgc_with_window_fallback(wgc_capture::CaptureRequest {
            mode: "window".to_string(),
            window_handle: Some(0),
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
            fps: 30,
        })
        .expect("window capture should offer the compatibility fallback");
        assert!(capture.is_none());
        assert!(reason.is_some());
    }

    #[test]
    fn aligns_cursor_and_click_events_to_the_first_video_frame() {
        let mut pointer = vec![
            PointerSample {
                t: 0.10,
                x: 10.0,
                y: 10.0,
                cursor_handle: 1,
                visible: true,
            },
            PointerSample {
                t: 0.35,
                x: 40.0,
                y: 30.0,
                cursor_handle: 1,
                visible: true,
            },
            PointerSample {
                t: 1.20,
                x: 100.0,
                y: 80.0,
                cursor_handle: 1,
                visible: true,
            },
        ];
        let mut clicks = vec![ClickEvent {
            t: 0.50,
            x: 42.0,
            y: 31.0,
            button: "left".to_string(),
        }];

        align_recording_events(&mut pointer, &mut clicks, 0.25, 1.0);

        assert_eq!(pointer.len(), 2);
        assert!((pointer[0].t - 0.10).abs() < 1e-9);
        assert!((pointer[1].t - 0.95).abs() < 1e-9);
        assert_eq!(clicks.len(), 1);
        assert!((clicks[0].t - 0.25).abs() < 1e-9);
    }

    #[test]
    fn lists_openable_projects_before_failed_or_pending_entries() {
        let mut projects = [
            json!({ "name": "실패", "failed": true, "updatedAt": "2026-08-28T11:00:00+09:00" }),
            json!({ "name": "열림", "failed": false, "inProgress": false, "updatedAt": "2026-08-27T11:00:00+09:00" }),
            json!({ "name": "복구 대기", "inProgress": true, "updatedAt": "2026-08-29T11:00:00+09:00" }),
        ];

        projects.sort_by(compare_project_summaries);

        assert_eq!(projects[0]["name"], "열림");
        assert_eq!(projects[1]["name"], "복구 대기");
        assert_eq!(projects[2]["name"], "실패");
    }

    #[test]
    fn empty_interrupted_recording_becomes_an_honest_failed_draft() {
        let root = test_dir("empty-recording");
        fs::create_dir_all(&root).unwrap();
        let mut manifest = json!({
            "name": "빈 녹화",
            "capture": { "duration": 0, "inProgress": true, "verified": false }
        });
        mark_empty_recording_failed(&root, &mut manifest, "첫 프레임 없음").unwrap();
        let saved = read_json_value(&root.join("project.json"), json!({}));
        assert_eq!(
            saved.pointer("/capture/inProgress"),
            Some(&Value::Bool(false))
        );
        assert_eq!(saved.pointer("/capture/failed"), Some(&Value::Bool(true)));
        assert_eq!(
            saved.pointer("/recoveryWarning").and_then(Value::as_str),
            Some("첫 프레임 없음")
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn parses_actual_ffmpeg_output_time() {
        let progress = "out_time_us=500000\nprogress=continue\nout_time_us=2345000\nprogress=end\n";
        assert_eq!(parse_ffmpeg_progress(progress), Some(2.345));
        assert_eq!(
            parse_ffmpeg_progress("out_time=01:02:03.500000\n"),
            Some(3723.5)
        );
    }

    #[test]
    fn parses_only_directshow_audio_devices() {
        let output = r#"[dshow @ 0001] "Logi Camera" (video)
[dshow @ 0001]   Alternative name "@device_pnp_camera"
[dshow @ 0001] "마이크(Logi C270 HD WebCam)" (audio)
[dshow @ 0001]   Alternative name "@device_cm_logi"
[dshow @ 0001] "마이크(Realtek(R) Audio)" (audio)"#;
        assert_eq!(
            parse_dshow_audio_devices(output),
            vec![
                AudioDevice {
                    name: "마이크(Logi C270 HD WebCam)".to_string()
                },
                AudioDevice {
                    name: "마이크(Realtek(R) Audio)".to_string()
                }
            ]
        );
    }

    #[test]
    fn only_calls_verified_recording_stalled_after_progress_stops() {
        assert!(!recording_is_stalled(
            Duration::from_secs(20),
            true,
            Duration::from_secs(5)
        ));
        assert!(recording_is_stalled(
            Duration::from_secs(20),
            true,
            Duration::from_secs(6)
        ));
        assert!(!recording_is_stalled(
            Duration::from_secs(9),
            false,
            Duration::from_secs(9)
        ));
        assert!(recording_is_stalled(
            Duration::from_secs(10),
            false,
            Duration::from_secs(10)
        ));
    }

    #[test]
    fn checkpoint_keeps_a_readable_previous_copy() {
        let root = test_dir("checkpoint");
        fs::create_dir_all(&root).unwrap();
        let path = root.join("events.json");
        write_json_checkpoint(&path, &vec![1_u8]).unwrap();
        write_json_checkpoint(&path, &vec![2_u8]).unwrap();
        fs::write(&path, b"{").unwrap();
        let recovered: Vec<u8> = read_json_checkpoint(&path).unwrap();
        assert_eq!(recovered, vec![1]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn rebuilds_an_interrupted_project_from_segments_and_live_events() {
        let root = test_dir("recovery");
        let segment_dir = root.join("media").join("segments");
        let events_dir = root.join("events");
        fs::create_dir_all(&segment_dir).unwrap();
        fs::create_dir_all(&events_dir).unwrap();
        fs::create_dir_all(root.join("logs")).unwrap();
        let segment_pattern = segment_dir.join("screen_%05d.mkv");
        let status = hidden_command("ffmpeg")
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x90:rate=30:duration=2.4",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-force_key_frames",
                "expr:gte(t,n_forced*1)",
                "-f",
                "segment",
                "-segment_time",
                "1",
                "-reset_timestamps",
                "1",
                "-segment_format",
                "matroska",
            ])
            .arg(&segment_pattern)
            .status()
            .unwrap();
        assert!(status.success());
        write_json_checkpoint(
            &root.join("project.json"),
            &json!({
                "schemaVersion": 2,
                "name": "중단 복구 테스트",
                "createdAt": "2026-08-28T00:00:00+09:00",
                "updatedAt": "2026-08-28T00:00:00+09:00",
                "capture": { "mode": "full", "width": 160, "height": 90, "fps": 30, "duration": 0, "inProgress": true }
            }),
        )
        .unwrap();
        write_json_checkpoint(
            &events_dir.join("pointer.live.json"),
            &vec![
                PointerSample {
                    t: 0.5,
                    x: 10.0,
                    y: 10.0,
                    cursor_handle: 1,
                    visible: true,
                },
                PointerSample {
                    t: 9.0,
                    x: 20.0,
                    y: 20.0,
                    cursor_handle: 1,
                    visible: true,
                },
            ],
        )
        .unwrap();
        write_json_checkpoint(
            &events_dir.join("clicks.live.json"),
            &Vec::<ClickEvent>::new(),
        )
        .unwrap();

        let duration = recover_interrupted_project(&root).unwrap();
        assert!((2.3..=2.5).contains(&duration));
        assert!(root.join("media").join("screen.mkv").exists());
        assert!(root.join("media").join("screen.mp4").exists());
        let manifest = read_json_value(&root.join("project.json"), json!({}));
        assert_eq!(
            manifest.pointer("/capture/inProgress"),
            Some(&Value::Bool(false))
        );
        assert_eq!(
            manifest.pointer("/capture/recovered"),
            Some(&Value::Bool(true))
        );
        let pointer: Vec<PointerSample> =
            read_json_checkpoint(&events_dir.join("pointer.json")).unwrap();
        assert_eq!(pointer.len(), 1);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn window_recording_crops_odd_capture_dimensions_for_h264() {
        assert_eq!(
            recording_video_filter("window"),
            Some("crop=trunc(iw/2)*2:trunc(ih/2)*2")
        );
        assert_eq!(recording_video_filter("screen"), None);
        assert_eq!(recording_video_filter("region"), None);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(RecorderState::default())
        .manage(RenderState::default())
        .manage(TranscriptionState::default())
        .manage(CaptureSelectorState::default())
        .setup(|app| {
            initialize_bundled_runtime(app.handle()).map_err(std::io::Error::other)?;
            thread::spawn(|| {
                let _ = find_ffmpeg();
            });
            close_recording_indicator(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(indicator) = window
                    .app_handle()
                    .get_webview_window("recording-indicator")
                {
                    let _ = indicator.destroy();
                }
                if let Some(selector) = window.app_handle().get_webview_window("capture-selector") {
                    let _ = selector.destroy();
                }
            }
            if window.label() == "capture-selector" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                    restore_main_window(window.app_handle());
                    let _ = window.app_handle().emit_to(
                        "main",
                        "capture-selector-result",
                        Option::<CaptureTarget>::None,
                    );
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_capture_windows,
            list_audio_devices,
            open_region_selector,
            get_capture_selector_payload,
            prepare_capture_selector,
            complete_capture_selector,
            start_recording,
            recording_status,
            request_stop_recording,
            stop_recording,
            recover_incomplete_projects,
            list_projects,
            load_project,
            autosave_project,
            save_project,
            render_project,
            cancel_render,
            render_status,
            transcription_status,
            download_transcription_model,
            transcribe_project,
            cancel_transcription,
            reveal_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running HeukCap");
}
