import { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import appIcon from "./assets/focus-capture-icon.png";
import "./App.css";

type StopResult = {
  projectDir: string;
  mediaPath: string;
  duration: number;
  width: number;
  height: number;
  pointerSamples: number;
  clicks: number;
};

type RecordingStatus = {
  active: boolean;
  stopRequested: boolean;
  elapsed: number;
};

type Cut = { id: string; start: number; end: number };
type Subtitle = { id: string; start: number; end: number; text: string };
type CanvasPreset = "source" | "wide" | "vertical" | "square" | "classic";
type VideoFit = "contain" | "cover";
type CursorStyle = "clean" | "dark" | "accent" | "dot";
type ClickStyle = "ripple" | "glow" | "dot" | "spark" | "none";

type EditState = {
  canvasPreset: CanvasPreset;
  outputWidth: number;
  outputHeight: number;
  videoFit: VideoFit;
  padding: number;
  cornerRadius: number;
  shadowBlur: number;
  shadowOpacity: number;
  backgroundA: string;
  backgroundB: string;
  cursorScale: number;
  cursorStyle: CursorStyle;
  cursorColor: string;
  clickStyle: ClickStyle;
  clickColor: string;
  clickSize: number;
  zoomLevel: number;
  zoomInDuration: number;
  zoomHoldDuration: number;
  zoomOutDuration: number;
  autoZoom: boolean;
  trimStart: number;
  trimEnd: number;
  cuts: Cut[];
  subtitles: Subtitle[];
  subtitleSize: number;
  zooms: never[];
};

const initialEdit: EditState = {
  canvasPreset: "source",
  outputWidth: 1920,
  outputHeight: 1080,
  videoFit: "contain",
  padding: 0.075,
  cornerRadius: 28,
  shadowBlur: 42,
  shadowOpacity: 0.42,
  backgroundA: "#0b1020",
  backgroundB: "#5b4bdb",
  cursorScale: 1.15,
  cursorStyle: "clean",
  cursorColor: "#7c6df2",
  clickStyle: "ripple",
  clickColor: "#78d8ff",
  clickSize: 1,
  zoomLevel: 1.38,
  zoomInDuration: 0.42,
  zoomHoldDuration: 1.15,
  zoomOutDuration: 0.55,
  autoZoom: true,
  trimStart: 0,
  trimEnd: 0,
  cuts: [],
  subtitles: [],
  subtitleSize: 42,
  zooms: [],
};

const cursorChoices: { value: CursorStyle; label: string; glyph: string }[] = [
  { value: "clean", label: "클린 화이트", glyph: "↖" },
  { value: "dark", label: "다크 대비", glyph: "↖" },
  { value: "accent", label: "컬러 포인터", glyph: "↖" },
  { value: "dot", label: "미니멀 도트", glyph: "●" },
];

const clickChoices: { value: ClickStyle; label: string; glyph: string }[] = [
  { value: "ripple", label: "소프트 링", glyph: "◎" },
  { value: "glow", label: "글로우", glyph: "◉" },
  { value: "dot", label: "팝 도트", glyph: "●" },
  { value: "spark", label: "스파크", glyph: "✦" },
  { value: "none", label: "효과 없음", glyph: "—" },
];

function formatTime(value: number) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

function id(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function even(value: number) {
  const rounded = Math.max(2, Math.round(value));
  return rounded - (rounded % 2);
}

function sourceCanvasSize(width: number, height: number) {
  if (!width || !height) return { width: 1920, height: 1080 };
  return width >= height
    ? { width: even(1080 * width / height), height: 1080 }
    : { width: 1080, height: even(1080 * height / width) };
}

function presetSize(preset: CanvasPreset, project: StopResult | null) {
  if (preset === "source" && project) return sourceCanvasSize(project.width, project.height);
  if (preset === "vertical") return { width: 1080, height: 1920 };
  if (preset === "square") return { width: 1080, height: 1080 };
  if (preset === "classic") return { width: 1440, height: 1080 };
  return { width: 1920, height: 1080 };
}

function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stoppingRef = useRef(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [project, setProject] = useState<StopResult | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [edit, setEdit] = useState<EditState>(initialEdit);
  const [status, setStatus] = useState("새 녹화를 시작하면 클릭이 자동 줌 후보가 됩니다.");
  const [rendering, setRendering] = useState(false);
  const [lastOutput, setLastOutput] = useState("");
  const [activePanel, setActivePanel] = useState<"style" | "motion" | "caption" | "cut">("style");

  const duration = project?.duration ?? 0;
  const mediaUrl = useMemo(() => (project ? convertFileSrc(project.mediaPath) : ""), [project]);

  const patchEdit = <K extends keyof EditState>(key: K, value: EditState[K]) => {
    setEdit((previous) => ({ ...previous, [key]: value }));
  };

  function applyCanvasPreset(preset: CanvasPreset) {
    const size = presetSize(preset, project);
    setEdit((previous) => ({
      ...previous,
      canvasPreset: preset,
      outputWidth: size.width,
      outputHeight: size.height,
    }));
  }

  function fitCanvasToSource() {
    if (!project) return;
    const size = sourceCanvasSize(project.width, project.height);
    setEdit((previous) => ({
      ...previous,
      canvasPreset: "source",
      outputWidth: size.width,
      outputHeight: size.height,
      videoFit: "contain",
      padding: 0,
      cornerRadius: 0,
      shadowBlur: 0,
      shadowOpacity: 0,
    }));
  }

  async function startRecording() {
    if (recording || countdown !== null) return;
    stoppingRef.current = false;
    setLastOutput("");
    for (let value = 3; value >= 1; value -= 1) {
      setCountdown(value);
      setStatus(`${value}초 후 전체 화면 녹화를 시작합니다.`);
      await new Promise((resolve) => window.setTimeout(resolve, 750));
    }
    setCountdown(null);
    try {
      await invoke("start_recording");
      setRecording(true);
      setElapsed(0);
      setStatus("녹화 중 · 클릭과 커서 움직임을 별도로 기록하고 있습니다. F9로 종료");
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      await getCurrentWindow().minimize();
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function stopRecording() {
    if (!recording || stoppingRef.current) return;
    stoppingRef.current = true;
    try {
      const result = await invoke<StopResult>("stop_recording");
      setProject(result);
      const canvas = sourceCanvasSize(result.width, result.height);
      setEdit({ ...initialEdit, ...canvas, trimEnd: result.duration });
      setRecording(false);
      setElapsed(result.duration);
      setStatus(`녹화 완료 · 커서 ${result.pointerSamples.toLocaleString()}개 · 클릭 ${result.clicks}개`);
      await getCurrentWindow().unminimize();
      await getCurrentWindow().show();
      await getCurrentWindow().setFocus();
    } catch (error) {
      setStatus(String(error));
      setRecording(false);
    } finally {
      stoppingRef.current = false;
    }
  }

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(async () => {
      try {
        const next = await invoke<RecordingStatus>("recording_status");
        setElapsed(next.elapsed);
        if (next.stopRequested) await stopRecording();
      } catch (error) {
        setStatus(String(error));
      }
    }, 220);
    return () => window.clearInterval(timer);
  }, [recording]);

  function seek(value: number) {
    setCurrentTime(value);
    if (videoRef.current) videoRef.current.currentTime = value;
  }

  function addCut() {
    if (!duration) return;
    const start = Math.max(edit.trimStart, currentTime);
    const end = Math.min(edit.trimEnd || duration, start + 1.5);
    patchEdit("cuts", [...edit.cuts, { id: id("cut"), start, end }]);
    setActivePanel("cut");
  }

  function addSubtitle() {
    if (!duration) return;
    const start = currentTime;
    const end = Math.min(duration, start + 3);
    patchEdit("subtitles", [...edit.subtitles, { id: id("sub"), start, end, text: "여기에 자막을 입력하세요" }]);
    setActivePanel("caption");
  }

  async function render() {
    if (!project || rendering) return;
    setRendering(true);
    setStatus(`${edit.outputWidth}×${edit.outputHeight} 영상을 렌더링하고 있습니다. 원본은 그대로 보존됩니다.`);
    try {
      const output = await invoke<string>("render_project", {
        request: { projectDir: project.projectDir, edit },
      });
      setLastOutput(output);
      setStatus("렌더 완료 · 자동 줌, 커서, 컷, 자막과 스타일이 적용됐습니다.");
    } catch (error) {
      setStatus(String(error));
    } finally {
      setRendering(false);
    }
  }

  async function reveal(path: string) {
    await invoke("reveal_path", { path });
  }

  const previewStyle = {
    background: `linear-gradient(145deg, ${edit.backgroundA}, ${edit.backgroundB})`,
    padding: `${Math.round(edit.padding * 100)}%`,
    aspectRatio: `${edit.outputWidth} / ${edit.outputHeight}`,
    width: `min(100%, calc((100vh - 360px) * ${edit.outputWidth / edit.outputHeight}))`,
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-mark"><img src={appIcon} alt="" /></div>
          <div>
            <strong>Focus Capture</strong>
            <span>로컬 스마트 화면 녹화</span>
          </div>
        </div>
        <div className="record-controls">
          {recording ? (
            <button className="record-button stop" onClick={stopRecording}>
              <i /> {formatTime(elapsed)} 녹화 종료
            </button>
          ) : (
            <button className="record-button" onClick={startRecording} disabled={countdown !== null}>
              <i /> {countdown ? `${countdown}` : "새 녹화"}
            </button>
          )}
          <button className="render-button" onClick={render} disabled={!project || rendering}>
            {rendering ? "렌더링 중…" : "MP4 내보내기"}
          </button>
        </div>
      </header>

      <section className="workspace">
        <nav className="toolrail" aria-label="편집 도구">
          <button className={activePanel === "style" ? "active" : ""} onClick={() => setActivePanel("style")}><b>◇</b><span>스타일</span></button>
          <button className={activePanel === "motion" ? "active" : ""} onClick={() => setActivePanel("motion")}><b>⌁</b><span>움직임</span></button>
          <button className={activePanel === "caption" ? "active" : ""} onClick={() => setActivePanel("caption")}><b>T</b><span>자막</span></button>
          <button className={activePanel === "cut" ? "active" : ""} onClick={() => setActivePanel("cut")}><b>✂</b><span>컷</span></button>
        </nav>

        <section className="stage-column">
          <div className="stage" style={previewStyle}>
            {mediaUrl ? (
              <video
                ref={videoRef}
                src={mediaUrl}
                onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
                style={{ borderRadius: edit.cornerRadius, boxShadow: `0 ${Math.round(edit.shadowBlur / 2)}px ${edit.shadowBlur}px rgba(0,0,0,${edit.shadowOpacity})`, objectFit: edit.videoFit }}
                controls
              />
            ) : (
              <div className="empty-stage">
                <div className="cursor-demo">↖</div>
                <h2>클릭하면, 자연스럽게 집중합니다.</h2>
                <p>화면은 깨끗하게 녹화하고 커서와 클릭은 별도 데이터로 남깁니다.</p>
                <button onClick={startRecording}>3초 뒤 녹화 시작</button>
              </div>
            )}
          </div>
          <div className="stage-meta">
            <span>{project ? `${project.width}×${project.height} 원본 → ${edit.outputWidth}×${edit.outputHeight}` : "전체 화면 · 30fps"}</span>
            <span className="status-dot" />
            <p>{status}</p>
            {lastOutput && <button onClick={() => reveal(lastOutput)}>완성 파일 보기</button>}
          </div>
        </section>

        <aside className="inspector">
          {activePanel === "style" && (
            <>
              <PanelTitle eyebrow="FRAME" title="화면 스타일" description="영상 프레임과 배경을 다듬습니다." />
              <label className="select-control">
                <span><b>출력 화면</b><em>{edit.outputWidth} × {edit.outputHeight}</em></span>
                <select value={edit.canvasPreset} onChange={(event) => applyCanvasPreset(event.target.value as CanvasPreset)}>
                  <option value="source">원본 화면 비율</option>
                  <option value="wide">가로 16:9 · 1920×1080</option>
                  <option value="vertical">세로 9:16 · 1080×1920</option>
                  <option value="square">정사각형 · 1080×1080</option>
                  <option value="classic">클래식 4:3 · 1440×1080</option>
                </select>
              </label>
              <div className="fit-control">
                <span><b>영상 맞춤</b><em>{edit.videoFit === "contain" ? "전체 표시" : "화면 채우기"}</em></span>
                <div className="segmented">
                  <button className={edit.videoFit === "contain" ? "active" : ""} onClick={() => patchEdit("videoFit", "contain")}>전체 표시</button>
                  <button className={edit.videoFit === "cover" ? "active" : ""} onClick={() => patchEdit("videoFit", "cover")}>화면 채우기</button>
                </div>
              </div>
              <button className="wide-action subtle" onClick={fitCanvasToSource} disabled={!project}>원본 화면과 딱 맞추기</button>
              <Control label="화면 여백" value={`${Math.round(edit.padding * 100)}%`}><input type="range" min="0" max="0.2" step="0.005" value={edit.padding} onChange={(e) => patchEdit("padding", Number(e.target.value))} /></Control>
              <Control label="모서리 라운딩" value={`${edit.cornerRadius}px`}><input type="range" min="0" max="80" value={edit.cornerRadius} onChange={(e) => patchEdit("cornerRadius", Number(e.target.value))} /></Control>
              <Control label="그림자 흐림" value={`${edit.shadowBlur}px`}><input type="range" min="0" max="100" value={edit.shadowBlur} onChange={(e) => patchEdit("shadowBlur", Number(e.target.value))} /></Control>
              <Control label="그림자 농도" value={`${Math.round(edit.shadowOpacity * 100)}%`}><input type="range" min="0" max="0.8" step="0.01" value={edit.shadowOpacity} onChange={(e) => patchEdit("shadowOpacity", Number(e.target.value))} /></Control>
              <div className="color-pair"><label>배경 시작<input type="color" value={edit.backgroundA} onChange={(e) => patchEdit("backgroundA", e.target.value)} /></label><label>배경 끝<input type="color" value={edit.backgroundB} onChange={(e) => patchEdit("backgroundB", e.target.value)} /></label></div>
            </>
          )}

          {activePanel === "motion" && (
            <>
              <PanelTitle eyebrow="MOTION" title="자동 움직임" description="클릭을 묶어 흔들림이 적은 줌을 만듭니다." />
              <label className="toggle-row"><span><b>스마트 자동 줌</b><small>모든 클릭이 아닌 의미 있는 묶음만</small></span><input type="checkbox" checked={edit.autoZoom} onChange={(e) => patchEdit("autoZoom", e.target.checked)} /></label>
              <Control label="확대 배율" value={`${edit.zoomLevel.toFixed(2)}×`}><input type="range" min="1.1" max="2" step="0.01" value={edit.zoomLevel} onChange={(e) => patchEdit("zoomLevel", Number(e.target.value))} /></Control>
              <div className="section-label">줌 타이밍</div>
              <Control label="진입 속도" value={`${edit.zoomInDuration.toFixed(2)}초`}><input type="range" min="0.15" max="1.2" step="0.05" value={edit.zoomInDuration} onChange={(e) => patchEdit("zoomInDuration", Number(e.target.value))} /></Control>
              <Control label="머무는 시간" value={`${edit.zoomHoldDuration.toFixed(2)}초`}><input type="range" min="0.3" max="3" step="0.05" value={edit.zoomHoldDuration} onChange={(e) => patchEdit("zoomHoldDuration", Number(e.target.value))} /></Control>
              <Control label="복귀 속도" value={`${edit.zoomOutDuration.toFixed(2)}초`}><input type="range" min="0.2" max="1.5" step="0.05" value={edit.zoomOutDuration} onChange={(e) => patchEdit("zoomOutDuration", Number(e.target.value))} /></Control>
              <div className="section-label">커서 스타일</div>
              <div className="preset-grid cursor-presets">
                {cursorChoices.map((choice) => (
                  <button key={choice.value} className={`preset-option ${edit.cursorStyle === choice.value ? "active" : ""}`} onClick={() => patchEdit("cursorStyle", choice.value)}>
                    <i className={`cursor-swatch ${choice.value}`} style={choice.value === "accent" || choice.value === "dot" ? { color: edit.cursorColor } : undefined}>{choice.glyph}</i>
                    <span>{choice.label}</span>
                  </button>
                ))}
              </div>
              <Control label="커서 크기" value={`${edit.cursorScale.toFixed(2)}×`}><input type="range" min="0.7" max="2" step="0.01" value={edit.cursorScale} onChange={(e) => patchEdit("cursorScale", Number(e.target.value))} /></Control>
              <label className="single-color">커서 강조색<input type="color" value={edit.cursorColor} onChange={(e) => patchEdit("cursorColor", e.target.value)} /></label>
              <div className="section-label">클릭 애니메이션</div>
              <div className="preset-grid click-presets">
                {clickChoices.map((choice) => (
                  <button key={choice.value} className={`preset-option ${edit.clickStyle === choice.value ? "active" : ""}`} onClick={() => patchEdit("clickStyle", choice.value)}>
                    <i className={`click-swatch ${choice.value}`} style={{ color: edit.clickColor }}>{choice.glyph}</i>
                    <span>{choice.label}</span>
                  </button>
                ))}
              </div>
              <Control label="클릭 효과 크기" value={`${edit.clickSize.toFixed(2)}×`}><input type="range" min="0.6" max="1.8" step="0.05" value={edit.clickSize} onChange={(e) => patchEdit("clickSize", Number(e.target.value))} /></Control>
              <label className="single-color">클릭 효과색<input type="color" value={edit.clickColor} onChange={(e) => patchEdit("clickColor", e.target.value)} /></label>
              <div className="info-card">클릭 위치는 영상과 별도로 기록됩니다. 그래서 녹화 후에도 커서를 부드럽게 만들고 크기를 바꿀 수 있습니다.</div>
            </>
          )}

          {activePanel === "caption" && (
            <>
              <PanelTitle eyebrow="CAPTIONS" title="자막" description="현재 재생 위치에 자막을 추가합니다." />
              <button className="wide-action" onClick={addSubtitle} disabled={!project}>+ {formatTime(currentTime)}에 자막 추가</button>
              <Control label="자막 크기" value={`${edit.subtitleSize}px`}><input type="range" min="24" max="64" value={edit.subtitleSize} onChange={(e) => patchEdit("subtitleSize", Number(e.target.value))} /></Control>
              <div className="item-list">
                {edit.subtitles.map((subtitle) => (
                  <div className="edit-item" key={subtitle.id}>
                    <textarea value={subtitle.text} onChange={(e) => patchEdit("subtitles", edit.subtitles.map((item) => item.id === subtitle.id ? { ...item, text: e.target.value } : item))} />
                    <TimeFields start={subtitle.start} end={subtitle.end} onChange={(start, end) => patchEdit("subtitles", edit.subtitles.map((item) => item.id === subtitle.id ? { ...item, start, end } : item))} />
                    <button className="remove" onClick={() => patchEdit("subtitles", edit.subtitles.filter((item) => item.id !== subtitle.id))}>삭제</button>
                  </div>
                ))}
                {!edit.subtitles.length && <div className="empty-list">아직 자막이 없습니다.</div>}
              </div>
            </>
          )}

          {activePanel === "cut" && (
            <>
              <PanelTitle eyebrow="CUT" title="컷 편집" description="원본을 보존한 채 제외할 구간만 기록합니다." />
              <div className="trim-grid"><label>시작<input type="number" step="0.1" value={edit.trimStart} onChange={(e) => patchEdit("trimStart", Number(e.target.value))} /></label><label>끝<input type="number" step="0.1" value={edit.trimEnd} onChange={(e) => patchEdit("trimEnd", Number(e.target.value))} /></label></div>
              <button className="wide-action" onClick={addCut} disabled={!project}>+ 현재 위치부터 1.5초 잘라내기</button>
              <div className="item-list">
                {edit.cuts.map((cut) => (
                  <div className="edit-item cut-item" key={cut.id}>
                    <TimeFields start={cut.start} end={cut.end} onChange={(start, end) => patchEdit("cuts", edit.cuts.map((item) => item.id === cut.id ? { ...item, start, end } : item))} />
                    <button className="remove" onClick={() => patchEdit("cuts", edit.cuts.filter((item) => item.id !== cut.id))}>되돌리기</button>
                  </div>
                ))}
                {!edit.cuts.length && <div className="empty-list">잘라낼 구간이 없습니다.</div>}
              </div>
            </>
          )}
        </aside>
      </section>

      <section className="timeline">
        <div className="transport"><button onClick={() => videoRef.current?.paused ? videoRef.current?.play() : videoRef.current?.pause()}>▶</button><b>{formatTime(currentTime)}</b><span>/ {formatTime(duration)}</span></div>
        <div className="tracks">
          <input className="scrubber" type="range" min="0" max={Math.max(0.01, duration)} step="0.01" value={Math.min(currentTime, duration)} onChange={(e) => seek(Number(e.target.value))} disabled={!project} />
          <Track label="VIDEO" duration={duration}>{duration > 0 && <div className="clip full">SCREEN</div>}{edit.cuts.map((cut) => <div key={cut.id} className="cut-block" style={{ left: `${cut.start / duration * 100}%`, width: `${(cut.end - cut.start) / duration * 100}%` }} />)}</Track>
          <Track label="ZOOM" duration={duration}>{project && edit.autoZoom && <div className="zoom-hint">클릭 {project.clicks}개 · {edit.zoomInDuration.toFixed(2)}초 진입</div>}</Track>
          <Track label="TEXT" duration={duration}>{edit.subtitles.map((sub) => <div key={sub.id} className="caption-block" style={{ left: `${sub.start / duration * 100}%`, width: `${(sub.end - sub.start) / duration * 100}%` }}>{sub.text}</div>)}</Track>
        </div>
      </section>
    </main>
  );
}

function PanelTitle({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return <div className="panel-title"><span>{eyebrow}</span><h2>{title}</h2><p>{description}</p></div>;
}

function Control({ label, value, children }: { label: string; value: string; children: React.ReactNode }) {
  return <label className="control"><span><b>{label}</b><em>{value}</em></span>{children}</label>;
}

function TimeFields({ start, end, onChange }: { start: number; end: number; onChange: (start: number, end: number) => void }) {
  return <div className="time-fields"><label>시작<input type="number" step="0.1" value={start.toFixed(1)} onChange={(e) => onChange(Number(e.target.value), end)} /></label><label>끝<input type="number" step="0.1" value={end.toFixed(1)} onChange={(e) => onChange(start, Number(e.target.value))} /></label></div>;
}

function Track({ label, children }: { label: string; duration: number; children: React.ReactNode }) {
  return <div className="track"><span>{label}</span><div className="track-lane">{children}</div></div>;
}

export default App;
