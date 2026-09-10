//! Windows.Graphics.Capture input for smooth screen recording.
//!
//! The frame timestamps and the pointer tracker share the same `Instant` epoch.
//! This avoids the warm-up-offset guess that was necessary with FFmpeg gdigrab.

use crossbeam_channel::{Receiver, Sender};
use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, HMONITOR, MONITORINFO};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::{GraphicsCaptureApi, InternalCaptureControl};
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};
use windows_capture::window::Window;

const CHANNEL_CAPACITY: usize = 8;
const POOL_CAPACITY: usize = CHANNEL_CAPACITY + 2;

#[derive(Clone)]
pub struct FramePool(Arc<Mutex<Vec<Vec<u8>>>>);

impl FramePool {
    fn new() -> Self {
        Self(Arc::new(Mutex::new(Vec::new())))
    }

    fn take(&self, size: usize) -> Vec<u8> {
        let mut buffer = self
            .0
            .lock()
            .ok()
            .and_then(|mut pool| pool.pop())
            .unwrap_or_default();
        buffer.resize(size, 0);
        buffer
    }

    pub fn put(&self, mut buffer: Vec<u8>) {
        buffer.clear();
        if let Ok(mut pool) = self.0.lock() {
            if pool.len() < POOL_CAPACITY {
                pool.push(buffer);
            }
        }
    }
}

pub struct CapturedFrame {
    pub data: Vec<u8>,
    pub timestamp: Duration,
}

pub struct WgcCapture {
    pub width: i32,
    pub height: i32,
    pub epoch: Instant,
    pub frames: Receiver<CapturedFrame>,
    pub pool: FramePool,
    pub dropped: Arc<AtomicU64>,
    stop_capture: Option<Box<dyn FnOnce() + Send>>,
}

impl WgcCapture {
    pub fn dropped_count(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    pub fn stop(&mut self) {
        if let Some(stop) = self.stop_capture.take() {
            stop();
        }
    }
}

impl Drop for WgcCapture {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Clone)]
pub struct CaptureRequest {
    pub mode: String,
    pub window_handle: Option<isize>,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub fps: u32,
}

#[derive(Clone, Copy, Debug)]
struct CropRect {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

enum Target {
    Monitor(Monitor),
    Window(Window),
}

struct ForwarderFlags {
    tx: Sender<CapturedFrame>,
    meta_tx: Sender<([u32; 2], Instant)>,
    dropped: Arc<AtomicU64>,
    crop: Option<CropRect>,
    fps: u32,
    pool: FramePool,
}

pub fn start(request: CaptureRequest) -> Result<WgcCapture, String> {
    if !GraphicsCaptureApi::is_supported().unwrap_or(false) {
        return Err("이 PC에서 Windows Graphics Capture를 사용할 수 없습니다.".to_string());
    }
    let (target, crop) = resolve_target(&request)?;
    let (tx, rx) = crossbeam_channel::bounded(CHANNEL_CAPACITY);
    let (meta_tx, meta_rx) = crossbeam_channel::bounded(1);
    let dropped = Arc::new(AtomicU64::new(0));
    let pool = FramePool::new();
    let flags = ForwarderFlags {
        tx,
        meta_tx,
        dropped: dropped.clone(),
        crop,
        fps: request.fps.clamp(1, 60),
        pool: pool.clone(),
    };

    let cursor = if GraphicsCaptureApi::is_cursor_settings_supported().unwrap_or(false) {
        CursorCaptureSettings::WithoutCursor
    } else {
        CursorCaptureSettings::Default
    };
    let border = if GraphicsCaptureApi::is_border_settings_supported().unwrap_or(false) {
        DrawBorderSettings::WithoutBorder
    } else {
        DrawBorderSettings::Default
    };
    let min_interval =
        if GraphicsCaptureApi::is_minimum_update_interval_supported().unwrap_or(false) {
            MinimumUpdateIntervalSettings::Custom(Duration::from_secs_f64(
                1.0 / f64::from(request.fps.max(1)),
            ))
        } else {
            MinimumUpdateIntervalSettings::Default
        };

    let control = match target {
        Target::Monitor(monitor) => FrameForwarder::start_free_threaded(Settings::new(
            monitor,
            cursor,
            border,
            SecondaryWindowSettings::Default,
            min_interval,
            DirtyRegionSettings::Default,
            ColorFormat::Bgra8,
            flags,
        )),
        Target::Window(window) => FrameForwarder::start_free_threaded(Settings::new(
            window,
            cursor,
            border,
            SecondaryWindowSettings::Default,
            min_interval,
            DirtyRegionSettings::Default,
            ColorFormat::Bgra8,
            flags,
        )),
    }
    .map_err(|error| format!("WGC 화면 캡처를 시작하지 못했습니다: {error}"))?;

    let first_frame_timeout = if request.mode == "window" {
        Duration::from_secs(2)
    } else {
        Duration::from_secs(5)
    };
    let ([width, height], epoch) = meta_rx.recv_timeout(first_frame_timeout).map_err(|_| {
        format!(
            "WGC가 {}초 안에 첫 화면 프레임을 보내지 않았습니다.",
            first_frame_timeout.as_secs()
        )
    })?;
    let stop_capture = Box::new(move || {
        let _ = control.stop();
    });
    Ok(WgcCapture {
        width: width as i32,
        height: height as i32,
        epoch,
        frames: rx,
        pool,
        dropped,
        stop_capture: Some(stop_capture),
    })
}

fn resolve_target(request: &CaptureRequest) -> Result<(Target, Option<CropRect>), String> {
    if request.mode == "window" {
        let handle = request
            .window_handle
            .ok_or_else(|| "선택한 창의 핸들이 없습니다.".to_string())?;
        let window = Window::from_raw_hwnd(handle as *mut c_void);
        if !window.is_valid() {
            return Err("선택한 창이 닫혔거나 더 이상 유효하지 않습니다.".to_string());
        }
        return Ok((Target::Window(window), None));
    }

    let requested = RECT {
        left: request.x,
        top: request.y,
        right: request.x.saturating_add(request.width),
        bottom: request.y.saturating_add(request.height),
    };
    let monitor = Monitor::enumerate()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|monitor| {
            monitor_rect(HMONITOR(monitor.as_raw_hmonitor())).is_some_and(|rect| {
                requested.left >= rect.left
                    && requested.top >= rect.top
                    && requested.right <= rect.right
                    && requested.bottom <= rect.bottom
            })
        })
        .ok_or_else(|| {
            "선택 영역이 두 모니터에 걸쳐 있습니다. 한 모니터 안에서 영역을 선택해 주세요."
                .to_string()
        })?;
    let rect = monitor_rect(HMONITOR(monitor.as_raw_hmonitor()))
        .ok_or_else(|| "선택한 모니터 좌표를 읽지 못했습니다.".to_string())?;
    let full_monitor = requested.left == rect.left
        && requested.top == rect.top
        && requested.right == rect.right
        && requested.bottom == rect.bottom;
    let crop = (!full_monitor).then_some(CropRect {
        x: (requested.left - rect.left).max(0) as u32,
        y: (requested.top - rect.top).max(0) as u32,
        width: request.width.max(2) as u32,
        height: request.height.max(2) as u32,
    });
    Ok((Target::Monitor(monitor), crop))
}

fn monitor_rect(monitor: HMONITOR) -> Option<RECT> {
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        GetMonitorInfoW(monitor, &mut info)
            .as_bool()
            .then_some(info.rcMonitor)
    }
}

fn qpc_now_100ns() -> i64 {
    let mut counts = 0i64;
    let mut frequency = 0i64;
    unsafe {
        if QueryPerformanceCounter(&mut counts).is_err()
            || QueryPerformanceFrequency(&mut frequency).is_err()
            || frequency <= 0
        {
            return 0;
        }
    }
    (i128::from(counts) * 10_000_000 / i128::from(frequency)) as i64
}

struct FrameForwarder {
    flags: ForwarderFlags,
    epoch_qpc: i64,
    epoch: Instant,
    expected: Option<[u32; 2]>,
    next_slot: u64,
}

impl GraphicsCaptureApiHandler for FrameForwarder {
    type Flags = ForwarderFlags;
    type Error = Box<dyn std::error::Error + Send + Sync>;

    fn new(context: Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(Self {
            flags: context.flags,
            epoch_qpc: qpc_now_100ns(),
            epoch: Instant::now(),
            expected: None,
            next_slot: 0,
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        _control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let timestamp_raw = frame.timestamp().map(|value| value.Duration).unwrap_or(0);
        if timestamp_raw > 0 && self.epoch_qpc > 0 {
            let seconds = (timestamp_raw - self.epoch_qpc).max(0) as f64 / 10_000_000.0;
            let slot = (seconds * f64::from(self.flags.fps)).round().max(0.0) as u64;
            if slot < self.next_slot {
                return Ok(());
            }
            self.next_slot = slot + 1;
        }

        let mut buffer = match self.flags.crop {
            Some(crop) => {
                let width = crop.width.min(frame.width().saturating_sub(crop.x)) & !1;
                let height = crop.height.min(frame.height().saturating_sub(crop.y)) & !1;
                if width < 2 || height < 2 {
                    return Err("WGC 선택 영역이 현재 화면 프레임을 벗어났습니다.".into());
                }
                frame.buffer_crop(crop.x, crop.y, crop.x + width, crop.y + height)?
            }
            None => {
                let width = frame.width() & !1;
                let height = frame.height() & !1;
                if width != frame.width() || height != frame.height() {
                    frame.buffer_crop(0, 0, width, height)?
                } else {
                    frame.buffer()?
                }
            }
        };
        let width = buffer.width() & !1;
        let height = buffer.height() & !1;
        if width < 2 || height < 2 {
            return Ok(());
        }
        match self.expected {
            None => {
                self.expected = Some([width, height]);
                let _ = self.flags.meta_tx.send(([width, height], self.epoch));
            }
            Some(expected) if expected != [width, height] => return Ok(()),
            Some(_) => {}
        }

        let row_bytes = width as usize * 4;
        let source_pitch = buffer.row_pitch() as usize;
        let source = buffer.as_raw_buffer();
        let mut data = self.flags.pool.take(row_bytes * height as usize);
        if source_pitch == row_bytes {
            let data_len = data.len();
            data.copy_from_slice(&source[..data_len]);
        } else {
            for row in 0..height as usize {
                let source_start = row * source_pitch;
                let target_start = row * row_bytes;
                data[target_start..target_start + row_bytes]
                    .copy_from_slice(&source[source_start..source_start + row_bytes]);
            }
        }
        let timestamp = if timestamp_raw > 0 && self.epoch_qpc > 0 {
            Duration::from_nanos(timestamp_raw.saturating_sub(self.epoch_qpc).max(0) as u64 * 100)
        } else {
            self.epoch.elapsed()
        };
        let captured = CapturedFrame { data, timestamp };
        match self.flags.tx.try_send(captured) {
            Ok(()) => {}
            Err(crossbeam_channel::TrySendError::Full(frame)) => {
                self.flags.dropped.fetch_add(1, Ordering::Relaxed);
                self.flags.pool.put(frame.data);
            }
            Err(crossbeam_channel::TrySendError::Disconnected(frame)) => {
                self.flags.pool.put(frame.data);
            }
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn captures_real_wgc_frames_with_monotonic_timestamps() {
        let monitor = Monitor::primary().expect("primary monitor");
        let rect = monitor_rect(HMONITOR(monitor.as_raw_hmonitor())).expect("monitor rect");
        let mut capture = start(CaptureRequest {
            mode: "screen".to_string(),
            window_handle: None,
            x: rect.left,
            y: rect.top,
            width: rect.right - rect.left,
            height: rect.bottom - rect.top,
            fps: 30,
        })
        .expect("start WGC");
        let mut timestamps = Vec::new();
        for _ in 0..12 {
            let frame = capture
                .frames
                .recv_timeout(Duration::from_secs(2))
                .expect("WGC frame");
            assert_eq!(
                frame.data.len(),
                capture.width as usize * capture.height as usize * 4
            );
            timestamps.push(frame.timestamp);
            capture.pool.put(frame.data);
        }
        assert!(timestamps.windows(2).all(|pair| pair[0] <= pair[1]));
        capture.stop();
    }

    #[test]
    #[ignore = "requires HEUKCAP_TEST_WINDOW_HANDLE on an interactive Windows desktop"]
    fn captures_real_window_by_handle() {
        let handle = std::env::var("HEUKCAP_TEST_WINDOW_HANDLE")
            .expect("HEUKCAP_TEST_WINDOW_HANDLE")
            .parse::<isize>()
            .expect("numeric window handle");
        let mut capture = start(CaptureRequest {
            mode: "window".to_string(),
            window_handle: Some(handle),
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
            fps: 30,
        })
        .expect("start window WGC");
        let frame = capture
            .frames
            .recv_timeout(Duration::from_secs(2))
            .expect("window WGC frame");
        assert_eq!(
            frame.data.len(),
            capture.width as usize * capture.height as usize * 4
        );
        capture.pool.put(frame.data);
        capture.stop();
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn records_real_wgc_frames_through_the_ffmpeg_pipe() {
        use std::process::Stdio;
        use std::sync::atomic::AtomicBool;
        use std::thread;

        let monitor = Monitor::primary().expect("primary monitor");
        let rect = monitor_rect(HMONITOR(monitor.as_raw_hmonitor())).expect("monitor rect");
        let mut capture = start(CaptureRequest {
            mode: "screen".to_string(),
            window_handle: None,
            x: rect.left,
            y: rect.top,
            width: rect.right - rect.left,
            height: rect.bottom - rect.top,
            fps: 30,
        })
        .expect("start WGC");
        let output =
            std::env::temp_dir().join(format!("heukcap-wgc-pipeline-{}.mkv", std::process::id()));
        let ffmpeg = crate::find_ffmpeg().expect("ffmpeg");
        let mut child = crate::hidden_command(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "rawvideo",
                "-pixel_format",
                "bgra",
                "-video_size",
                &format!("{}x{}", capture.width, capture.height),
                "-framerate",
                "30",
                "-i",
                "pipe:0",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
            ])
            .arg(&output)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn ffmpeg");
        let running = Arc::new(AtomicBool::new(true));
        let writer = crate::spawn_wgc_video_writer(
            capture.frames.clone(),
            capture.pool.clone(),
            child.stdin.take().expect("ffmpeg stdin"),
            running.clone(),
            capture.epoch,
            30,
        );
        thread::sleep(Duration::from_secs(3));
        running.store(false, Ordering::Relaxed);
        capture.stop();
        writer
            .join()
            .expect("writer thread")
            .expect("writer result");
        let status = child.wait().expect("ffmpeg exit");
        assert!(status.success());
        assert!(output.metadata().expect("recorded output").len() > 10_000);

        let probe = ffmpeg.with_file_name("ffprobe.exe");
        let frames = crate::hidden_command(probe)
            .args([
                "-v",
                "error",
                "-count_frames",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=nb_read_frames",
                "-of",
                "default=nokey=1:noprint_wrappers=1",
            ])
            .arg(&output)
            .output()
            .expect("ffprobe");
        let frame_count = String::from_utf8_lossy(&frames.stdout)
            .trim()
            .parse::<u32>()
            .expect("frame count");
        assert!((75..=105).contains(&frame_count), "frames={frame_count}");
        std::fs::remove_file(output).expect("remove test output");
    }
}
