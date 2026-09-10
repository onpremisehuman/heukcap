import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useEffect, useMemo, useRef, useState } from "react";
import appIcon from "../design/heukcap-record-symbol.svg";
import {
  type AudioDevice, type CanvasPreset, type CaptureMode, type CaptureScreen, type CaptureTarget, type CaptureWindow,
  type ClickEvent, type ClickStyle, type Clip, type CursorStyle, type EditState,
  type LoadedProject, type PointerSample, type ProjectInfo, type ProjectSummary, type SubtitleAlignment, type SubtitleFont, type SubtitlePosition, type SubtitleStyle,
  type Subtitle,
  clipsFromLegacy, eventSequenceTimes, formatTime, id, initialEdit, locateSequenceTime,
  pointerAt, presetSize, previewZoom, sequenceDuration, smoothPointerSamples, sourceCanvasSize,
} from "./model";

type RecordingStatus = {
  active: boolean;
  verified: boolean;
  stopRequested: boolean;
  elapsed: number;
  segments: number;
  bytesWritten: number;
  health: "idle" | "starting" | "recording" | "stopping" | "stalled" | "failed";
  error?: string;
};
type StopRecordingResult = ProjectInfo & { warning?: string };
type RenderProgress = { status: "queued" | "preparing" | "rendering" | "complete" | "cancelled" | "error"; percent: number; currentFrame: number; totalFrames: number; message?: string; output?: string };
type TranscriptionProgress = { status: "idle" | "downloading" | "verifying" | "ready" | "preparing" | "transcribing" | "complete" | "cancelled" | "error"; percent: number; message?: string; active?: boolean; modelInstalled: boolean; modelBytes?: number; expectedModelBytes?: number };
type TranscriptionResult = { subtitles: Array<{ start: number; end: number; text: string }>; srtPath: string; transcriptPath: string; count: number };
type RecoveryResult = { recovered: number; pending: number; failed: string[] };
type RecordingPhase = "idle" | "countdown" | "starting" | "recording" | "stopping";
type UpdatePhase = "idle" | "checking" | "current" | "available" | "downloading" | "installing" | "error";
type Region = { x: number; y: number; width: number; height: number };
type HydratedProject = { loaded: LoadedProject; edit: EditState };
type EditTool = "selection" | "razor" | "trim";
type EditClipboard = { kind: "clip"; value: Clip } | { kind: "subtitle"; value: Subtitle };
type AgentHandoffKind = "captions" | "manual" | "both";
type ActivePanel = "style" | "motion" | "caption" | "audio" | "cut";

const cursorChoices: { value: CursorStyle; label: string; glyph: React.ReactNode }[] = [
  { value: "clean", label: "기본 화이트", glyph: <CursorGlyph style="clean" /> },
  { value: "dark", label: "둥근 화이트", glyph: <CursorGlyph style="dark" /> },
  { value: "accent", label: "라임 포인트", glyph: <CursorGlyph style="accent" /> },
  { value: "dot", label: "미니멀 도트", glyph: <CursorGlyph style="dot" /> },
];
const clickChoices: { value: ClickStyle; label: string; glyph: string }[] = [
  { value: "ripple", label: "소프트 링", glyph: "◎" },
  { value: "glow", label: "글로우", glyph: "◉" },
  { value: "dot", label: "팝 도트", glyph: "●" },
  { value: "spark", label: "스파크", glyph: "✦" },
  { value: "none", label: "효과 없음", glyph: "—" },
];
const subtitleChoices: { value: SubtitleStyle; label: string; hint: string; settings: Partial<EditState> }[] = [
  { value: "outline", label: "기본 외곽선", hint: "얇은 바깥 테두리", settings: { subtitlePosition: "bottom", subtitleAlignment: "center", subtitleColor: "#ffffff", subtitleAccentColor: "#cef26d", subtitleBackgroundColor: "#102033", subtitleBackgroundOpacity: 0, subtitleOutlineColor: "#000000", subtitleOutlineWidth: 2 } },
  { value: "box", label: "둥근 박스", hint: "테두리 없는 배경", settings: { subtitlePosition: "bottom", subtitleAlignment: "center", subtitleColor: "#ffffff", subtitleAccentColor: "#cef26d", subtitleBackgroundColor: "#102033", subtitleBackgroundOpacity: 0.8, subtitleOutlineColor: "#000000", subtitleOutlineWidth: 0 } },
  { value: "highlight", label: "강조형", hint: "중요 단어 라임", settings: { subtitlePosition: "bottom", subtitleAlignment: "center", subtitleColor: "#ffffff", subtitleAccentColor: "#cef26d", subtitleBackgroundColor: "#102033", subtitleBackgroundOpacity: 0.32, subtitleOutlineColor: "#102033", subtitleOutlineWidth: 1 } },
  { value: "youtube", label: "유튜브형", hint: "굵은 중앙 자막", settings: { subtitlePosition: "center", subtitleAlignment: "center", subtitleColor: "#ffffff", subtitleAccentColor: "#cef26d", subtitleBackgroundColor: "#000000", subtitleBackgroundOpacity: 0, subtitleOutlineColor: "#000000", subtitleOutlineWidth: 3 } },
  { value: "lowerThird", label: "하단바형", hint: "왼쪽 정보막", settings: { subtitlePosition: "bottom", subtitleAlignment: "left", subtitleColor: "#ffffff", subtitleAccentColor: "#cef26d", subtitleBackgroundColor: "#102033", subtitleBackgroundOpacity: 0.9, subtitleOutlineColor: "#000000", subtitleOutlineWidth: 0 } },
  { value: "bubble", label: "말풍선형", hint: "밝은 배경", settings: { subtitlePosition: "bottom", subtitleAlignment: "center", subtitleColor: "#102033", subtitleAccentColor: "#3770bf", subtitleBackgroundColor: "#ffffff", subtitleBackgroundOpacity: 0.94, subtitleOutlineColor: "#ffffff", subtitleOutlineWidth: 0 } },
];
const subtitleFontChoices: { value: SubtitleFont; label: string; family: string; weight: number }[] = [
  { value: "malgunBold", label: "맑은 고딕 굵게", family: '"Malgun Gothic", sans-serif', weight: 800 },
  { value: "malgun", label: "맑은 고딕", family: '"Malgun Gothic", sans-serif', weight: 500 },
  { value: "gulim", label: "굴림", family: "Gulim, sans-serif", weight: 500 },
  { value: "batang", label: "바탕", family: "Batang, serif", weight: 500 },
  { value: "gungsuh", label: "궁서", family: "Gungsuh, serif", weight: 500 },
];

function hexRgba(value: string, opacity: number) {
  const normalized = value.replace("#", "");
  const safe = /^[0-9a-f]{6}$/i.test(normalized) ? normalized : "102033";
  const [red, green, blue] = [0, 2, 4].map((offset) => Number.parseInt(safe.slice(offset, offset + 2), 16));
  return `rgba(${red}, ${green}, ${blue}, ${Math.max(0, Math.min(1, opacity))})`;
}

function subtitleParts(text: string) {
  return text.split(/(\*\*.+?\*\*)/g).filter(Boolean).map((part, index) => part.startsWith("**") && part.endsWith("**")
    ? <span className="subtitle-accent" key={`${part}-${index}`}>{part.slice(2, -2)}</span>
    : <span key={`${part}-${index}`}>{part}</span>);
}

function isTauri() { return "__TAURI_INTERNALS__" in window; }
function captureLabel(mode: CaptureMode) {
  if (mode === "region") return "지정 영역";
  if (mode === "window") return "특정 창";
  if (mode === "screen") return "선택한 모니터";
  return "모든 화면";
}
function defaultRecordingName(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `흙캡 녹화 ${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const audioWavePattern = "▂▅▃▇▄▆▂▅▃▆▄▇▃▅".repeat(32);

function transcriptForSequence(items: TranscriptionResult["subtitles"], clips: Clip[]): Subtitle[] {
  let sequenceStart = 0;
  const result: Subtitle[] = [];
  clips.forEach((clip, clipIndex) => {
    const clipLength = Math.max(0, clip.sourceEnd - clip.sourceStart);
    items.forEach((item, itemIndex) => {
      const overlapStart = Math.max(item.start, clip.sourceStart);
      const overlapEnd = Math.min(item.end, clip.sourceEnd);
      if (overlapEnd - overlapStart < 0.05) return;
      result.push({
        id: id(`local-sub-${clipIndex}-${itemIndex}`),
        start: sequenceStart + overlapStart - clip.sourceStart,
        end: sequenceStart + overlapEnd - clip.sourceStart,
        text: item.text.trim() || "[불명확]",
      });
    });
    sequenceStart += clipLength;
  });
  return result.sort((left, right) => left.start - right.start || left.end - right.end);
}

function agentHandoffPrompt(kind: AgentHandoffKind, name: string, path: string, hasAudio: boolean, subtitleStyle: SubtitleStyle, useExistingCaptions: boolean, edit: EditState) {
  const hasExistingCaptions = useExistingCaptions && edit.subtitles.length > 0;
  const existingCaptionRequest = `edit.json에 저장된 현재 자막 ${edit.subtitles.length}개를 그대로 사용해. 음성을 다시 전사하지 말고, 자막 문구를 요약·생략·재작성하지 마. 사용자가 흙캡에서 만든 문구와 타이밍을 우선하고 자막 누락 여부를 다시 판단하지 마.`;
  const request = kind === "captions"
    ? hasExistingCaptions
      ? `${existingCaptionRequest} 이 자막으로 흙캡 프로젝트와 SRT를 만들고 최종 영상에 적용해줘.`
      : "음성을 무료 로컬 방식으로 한 번 전사하고, 들리는 발화를 요약·생략·재작성하지 않은 한국어 자막 SRT와 흙캡 자막을 만들어줘. 반복, 짧은 말과 추임새도 삭제하지 말고 화면 길이에 맞게 구간만 나눠줘. 알아듣기 어려운 부분은 빼지 말고 [불명확]으로 남겨줘."
    : kind === "manual"
      ? "가벼운 매뉴얼 모드로 만들어줘. 클릭 뒤 화면이 실제로 바뀐 지점만 단계로 쓰고, 단계마다 큰 화면 1장·짧은 단계명·한 줄 행동·완료 상태만 남겨줘. 준비물·장황한 설명·마무리 팁·중복 확대 화면은 만들지 마. 클릭 대상이 아주 작을 때만 확대 화면을 추가해. 프로젝트 이름을 제목과 파일명으로 쓰고, 외부 웹폰트나 CDN 없는 단일 HTML로 만들어줘."
      : `${hasExistingCaptions ? existingCaptionRequest : "음성을 무료 로컬 방식으로 한 번 전사해 들리는 발화를 요약·생략·재작성하지 않은 자막을 만들어줘. 반복, 짧은 말과 추임새도 삭제하지 말고 화면 길이에 맞게 구간만 나누며, 불명확한 부분은 [불명확]으로 남겨줘."} 매뉴얼은 가벼운 모드로 만들어줘. 클릭 뒤 화면이 실제로 바뀐 지점만 단계로 쓰고, 단계마다 큰 화면 1장·짧은 단계명·한 줄 행동·완료 상태만 남겨줘. 준비물·장황한 설명·마무리 팁·중복 확대 화면은 만들지 마. 클릭 대상이 아주 작을 때만 확대 화면을 추가하고, 외부 웹폰트나 CDN 없는 단일 HTML로 만들어줘.`;
  const audioRequest = hasAudio
    ? "음성은 로컬 도구로 배경 잡음과 음량을 보수적으로 한 번 보정해줘. 여러 설정이나 전후 후보를 만들지 말고, 목소리를 해치지 않는 약한 기본값으로 한 번만 처리해줘."
    : "음성 트랙이 없으므로 임의의 음성이나 배경음을 추가하지 마.";
  const effectiveStyle = hasExistingCaptions ? edit.subtitleStyle : subtitleStyle;
  const preset = subtitleChoices.find((choice) => choice.value === effectiveStyle) ?? subtitleChoices[1];
  const styleSettings = hasExistingCaptions ? edit : preset.settings;
  const position = styleSettings.subtitlePosition === "top" ? "위" : styleSettings.subtitlePosition === "center" ? "가운데" : "아래";
  const font = subtitleFontChoices.find((choice) => choice.value === edit.subtitleFont) ?? subtitleFontChoices[0];
  const alignment = edit.subtitleAlignment === "left" ? "왼쪽" : edit.subtitleAlignment === "right" ? "오른쪽" : "가운데";
  const subtitleRequest = kind === "manual" ? "" : `\n${hasExistingCaptions ? "현재" : "선택"} 자막 스타일: ${preset.label} (${preset.hint})\n흙캡 프리셋 ID: ${preset.value}\n스타일 기준: 위치 ${position}, 가로 정렬 ${hasExistingCaptions ? alignment : "가운데"}, 폰트 ${hasExistingCaptions ? font.label : "맑은 고딕 굵게"}, 글자색 ${styleSettings.subtitleColor}, 강조색 ${styleSettings.subtitleAccentColor}, 배경색 ${styleSettings.subtitleBackgroundColor}, 배경 투명도 ${styleSettings.subtitleBackgroundOpacity}, 외곽선색 ${styleSettings.subtitleOutlineColor}, 외곽선 두께 ${styleSettings.subtitleOutlineWidth}. 에이전트가 사용하는 렌더링 도구 차이로 흙캡과 100% 똑같이 나오지 않을 수 있지만, 이 시각 기준에 최대한 가깝게 자막을 만들어줘.`;
  return `흙캡 프로젝트 작업을 빠른 방식으로 이어서 해줘.\n\n프로젝트명: ${name}\n.heukcap 파일: ${path}\n음성 포함: ${hasAudio ? "예" : "아니요"}\n\n요청:\n${request}${subtitleRequest}\n${audioRequest}\n\n원본 .heukcap은 수정하지 말고 복사본에서 작업해줘. 외부 API나 클라우드에 업로드하지 말고 설치된 로컬 도구를 사용해줘. project.json, edit.json과 필요한 이벤트 파일만 확인해 요청한 산출물을 만들어줘. 여러 후보 생성, 전체 영상 반복 분석, 전후 비교, 해시 대조와 중복 검증은 하지 마. 개인정보 선별·삭제는 하지 말고 원본 화면을 그대로 사용해줘. 수정된 새 .heukcap을 패키징하고 최종 MP4를 한 번 렌더링해줘. 마지막에는 결과 파일이 생성되고 열리는지만 한 번 확인하면 충분해. 결과물은 agent-output 폴더에 저장해줘. heukcap-project 스킬이 설치되어 있으면 그 스킬의 빠른 기본 모드를 사용해줘.`;
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("클립보드에 복사하지 못했습니다.");
}

function CursorGlyph({ style }: { style: CursorStyle }) {
  if (style === "dot") return <span className="cursor-dot-glyph" />;
  const path = style === "clean"
    ? "M4 2.5v29.2l7.3-7.1 5.4 11.5 5.6-2.7-5.3-11.1h10.6z"
    : "M5 3.5c-1-.8-2.4-.1-2.4 1.2v26.2c0 1.4 1.7 2 2.6 1l6.6-7.2 5.2 11c.4.9 1.5 1.2 2.4.8l3.2-1.5c.9-.4 1.3-1.5.8-2.4l-5.1-10.7h9.4c1.4 0 2-1.8.9-2.6z";
  return <svg className="cursor-glyph" viewBox="0 0 32 40" aria-hidden="true"><path d={path} /></svg>;
}

function hydrateProject(loaded: LoadedProject): HydratedProject {
  const canvas = sourceCanvasSize(loaded.project.width, loaded.project.height);
  const duration = loaded.project.duration;
  const clipped = clipsFromLegacy(loaded.edit, duration)
    .map((clip) => ({ ...clip, sourceStart: Math.max(0, Math.min(duration, clip.sourceStart)), sourceEnd: Math.max(0, Math.min(duration, clip.sourceEnd)) }))
    .filter((clip) => clip.sourceEnd - clip.sourceStart > 0.02);
  const cropLeft = Math.max(0, Math.min(0.45, loaded.edit.cropLeft ?? 0));
  const cropRight = Math.max(0, Math.min(0.8 - cropLeft, loaded.edit.cropRight ?? 0));
  const cropTop = Math.max(0, Math.min(0.45, loaded.edit.cropTop ?? 0));
  const cropBottom = Math.max(0, Math.min(0.8 - cropTop, loaded.edit.cropBottom ?? 0));
  const exportSpeed = Math.max(1, Math.min(4, Number(loaded.edit.exportSpeed) || 1));
  const sourcePreset = (loaded.edit.canvasPreset ?? initialEdit.canvasPreset) === "source";
  const edit: EditState = {
    ...initialEdit,
    outputWidth: canvas.width,
    outputHeight: canvas.height,
    ...loaded.edit,
    ...(sourcePreset ? { outputWidth: canvas.width, outputHeight: canvas.height } : {}),
    trimEnd: Math.min(duration, loaded.edit.trimEnd || duration),
    cuts: loaded.edit.cuts ?? [], subtitles: (loaded.edit.subtitles ?? []).filter((subtitle) => subtitle.start < duration).map((subtitle, index) => ({ ...subtitle, start: Math.max(0, subtitle.start), end: Math.min(duration, subtitle.end), id: subtitle.id || id(`subtitle-${index}`) })), zooms: [],
    disabledZooms: [...new Set((loaded.edit.disabledZooms ?? []).filter((index) => Number.isInteger(index) && index >= 0))],
    cropLeft, cropRight, cropTop, cropBottom, exportSpeed,
    clips: clipped.length ? clipped : clipsFromLegacy({}, duration),
  };
  return { loaded, edit };
}

function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const timelineScrollRef = useRef<HTMLDivElement>(null);
  const playbackFrameRef = useRef<number | null>(null);
  const currentTimeRef = useRef(0);
  const stoppingRef = useRef(false);
  const countdownTokenRef = useRef(0);
  const playbackClipIndexRef = useRef(0);
  const playbackWantedRef = useRef(false);
  const allowCloseRef = useRef(false);
  const recordingErrorRef = useRef("");
  const draggedClipRef = useRef<string | null>(null);
  const clipTrimRef = useRef<{ clipId: string; edge: "start" | "end"; startX: number; sourceStart: number; sourceEnd: number; laneWidth: number; timelineDuration: number } | null>(null);
  const subtitleTrimRef = useRef<{ subtitleId: string; edge: "start" | "end"; startX: number; start: number; end: number; laneWidth: number; timelineDuration: number } | null>(null);
  const zoomSelectionRef = useRef<{ start: number; end: number; additive: boolean } | null>(null);
  const undoStackRef = useRef<EditState[]>([]);
  const redoStackRef = useRef<EditState[]>([]);
  const clipboardRef = useRef<EditClipboard | null>(null);
  const reverseTimerRef = useRef<number | null>(null);
  const reverseSpeedRef = useRef(1);
  const renderCancelRequestedRef = useRef(false);
  const transcriptionCancelRequestedRef = useRef(false);

  const [phase, setPhase] = useState<RecordingPhase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [projectName, setProjectName] = useState("새 흙캡 프로젝트");
  const [recordingProjectName, setRecordingProjectName] = useState(defaultRecordingName);
  const [packagePath, setPackagePath] = useState("");
  const [pointers, setPointers] = useState<PointerSample[]>([]);
  const [clickEvents, setClickEvents] = useState<ClickEvent[]>([]);
  const [currentTime, setCurrentTime] = useState(0);
  const [edit, setEdit] = useState<EditState>(initialEdit);
  const [dirty, setDirty] = useState(false);
  const [autosaveState, setAutosaveState] = useState("저장된 프로젝트 없음");
  const [status, setStatus] = useState("캡처 대상을 고르고 녹화를 시작하세요.");
  const [rendering, setRendering] = useState(false);
  const [renderProgress, setRenderProgress] = useState<RenderProgress | null>(null);
  const [transcriptionProgress, setTranscriptionProgress] = useState<TranscriptionProgress | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastOutput, setLastOutput] = useState("");
  const [activePanel, setActivePanel] = useState<ActivePanel>("style");
  const [captureMode, setCaptureMode] = useState<CaptureMode>("full");
  const [capturePickerOpen, setCapturePickerOpen] = useState(false);
  const [captureWindows, setCaptureWindows] = useState<CaptureWindow[]>([]);
  const [audioDevices, setAudioDevices] = useState<AudioDevice[]>([]);
  const [selectedAudioDevice, setSelectedAudioDevice] = useState(() => window.localStorage.getItem("heukcap-microphone") ?? "");
  const [selectedWindowHandle, setSelectedWindowHandle] = useState<number | null>(null);
  const [selectedScreen, setSelectedScreen] = useState<CaptureScreen | null>(null);
  const [region, setRegion] = useState<Region | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryProjects, setLibraryProjects] = useState<ProjectSummary[]>([]);
  const [libraryOpening, setLibraryOpening] = useState("");
  const [libraryError, setLibraryError] = useState("");
  const [exitPromptOpen, setExitPromptOpen] = useState(false);
  const [selectedClipId, setSelectedClipId] = useState("");
  const [selectedSubtitleId, setSelectedSubtitleId] = useState("");
  const [selectedZooms, setSelectedZooms] = useState<number[]>([]);
  const [zoomSelectionBox, setZoomSelectionBox] = useState<{ left: number; width: number } | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [reversePlaying, setReversePlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [editTool, setEditTool] = useState<EditTool>("selection");
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [shortcutPanelPinned, setShortcutPanelPinned] = useState(() => window.localStorage.getItem("heukcap-shortcuts-pinned") === "true");
  const [currentVersion, setCurrentVersion] = useState("");
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>("idle");
  const [updateOpen, setUpdateOpen] = useState(false);
  const [updateProgress, setUpdateProgress] = useState(0);
  const [updateError, setUpdateError] = useState("");
  const [agentHandoffOpen, setAgentHandoffOpen] = useState(false);
  const [agentHandoffKind, setAgentHandoffKind] = useState<AgentHandoffKind>("both");
  const [agentSubtitleStyle, setAgentSubtitleStyle] = useState<SubtitleStyle>("box");
  const [agentUseExistingCaptions, setAgentUseExistingCaptions] = useState(true);
  const [agentHandoffBusy, setAgentHandoffBusy] = useState(false);
  const [agentHandoffCopied, setAgentHandoffCopied] = useState(false);
  const [timelineZoomLevel, setTimelineZoomLevel] = useState(0);

  const recording = phase === "recording";
  const updating = updatePhase === "downloading" || updatePhase === "installing";
  const clips = edit.clips;
  const duration = sequenceDuration(clips);
  const finalDuration = duration / edit.exportSpeed;
  const effectivePlaybackRate = playbackRate * edit.exportSpeed;
  const sourcePosition = useMemo(() => locateSequenceTime(clips, currentTime), [clips, currentTime]);
  const sourceTime = sourcePosition?.sourceTime ?? 0;
  const cursorSourceTime = Math.max(0, sourceTime - edit.cursorTimeOffset);
  const mediaUrl = useMemo(() => project && isTauri() ? convertFileSrc(project.mediaPath) : "", [project]);
  const selectedWindow = captureWindows.find((item) => item.handle === selectedWindowHandle) ?? null;
  const currentPointer = useMemo(() => pointerAt(pointers, cursorSourceTime), [pointers, cursorSourceTime]);
  const activeZoomClicks = useMemo(() => clickEvents.filter((_, index) => !edit.disabledZooms.includes(index)), [clickEvents, edit.disabledZooms]);
  const zoomPreview = useMemo(() => previewZoom(activeZoomClicks, sourceTime, edit), [activeZoomClicks, sourceTime, edit]);
  const lastClick = useMemo(() => {
    let found: ClickEvent | null = null;
    for (const event of clickEvents) if (event.t <= sourceTime && sourceTime - event.t <= 0.72) found = event;
    return found;
  }, [clickEvents, sourceTime]);
  const clickMarkers = useMemo(() => clickEvents.flatMap((event, eventIndex) =>
    eventSequenceTimes(event.t, clips).map((time, occurrence) => ({ event, eventIndex, occurrence, time }))), [clickEvents, clips]);
  const zoomBlocks = useMemo(() => edit.autoZoom ? clickMarkers
    .filter((marker) => !edit.disabledZooms.includes(marker.eventIndex))
    .map((marker) => ({ ...marker, start: Math.max(0, marker.time - edit.zoomInDuration * 0.3), length: edit.zoomInDuration + edit.zoomHoldDuration + edit.zoomOutDuration })) : [], [clickMarkers, edit.autoZoom, edit.disabledZooms, edit.zoomInDuration, edit.zoomHoldDuration, edit.zoomOutDuration]);
  const activeSubtitle = useMemo(() => edit.subtitles.find((subtitle) => currentTime >= subtitle.start && currentTime <= subtitle.end) ?? null, [edit.subtitles, currentTime]);
  const previewPlaying = isPlaying || reversePlaying;
  const toolLabel = editTool === "razor" ? "자르기 도구 C" : editTool === "trim" ? "트림 도구 Shift+T" : "선택 도구 V";
  const timelineScale = Math.pow(1.4, timelineZoomLevel);

  function setTimelineZoom(nextLevel: number, anchorClientX?: number) {
    const scroll = timelineScrollRef.current;
    const level = Math.max(0, Math.min(10, Math.round(nextLevel)));
    if (level === timelineZoomLevel) return;
    const scrollBounds = scroll?.getBoundingClientRect();
    const anchorX = anchorClientX === undefined || !scrollBounds
      ? (scrollBounds?.left ?? 0) + (scroll?.clientWidth ?? 0) / 2
      : Math.max(scrollBounds.left, Math.min(scrollBounds.right, anchorClientX));
    const oldLane = scroll?.querySelector<HTMLElement>(".track-lane")?.getBoundingClientRect();
    const anchorRatio = oldLane ? Math.max(0, Math.min(1, (anchorX - oldLane.left) / Math.max(1, oldLane.width))) : 0;
    setTimelineZoomLevel(level);
    window.requestAnimationFrame(() => {
      const nextScroll = timelineScrollRef.current;
      if (!nextScroll) return;
      const nextLane = nextScroll.querySelector<HTMLElement>(".track-lane")?.getBoundingClientRect();
      if (!nextLane) return;
      nextScroll.scrollLeft += nextLane.left + anchorRatio * nextLane.width - anchorX;
    });
  }

  function handleTimelineWheel(event: React.WheelEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      setTimelineZoom(timelineZoomLevel + (event.deltaY < 0 ? 1 : -1), event.clientX);
      return;
    }
    if (event.shiftKey && timelineScrollRef.current) {
      event.preventDefault();
      timelineScrollRef.current.scrollLeft += event.deltaY || event.deltaX;
    }
  }

  function markEdit(updater: (previous: EditState) => EditState) {
    setEdit((previous) => {
      const next = updater(previous);
      if (next === previous) return previous;
      undoStackRef.current = [...undoStackRef.current.slice(-99), previous];
      redoStackRef.current = [];
      return next;
    });
    setDirty(true); setAutosaveState("저장하지 않은 변경");
  }
  const patchEdit = <K extends keyof EditState>(key: K, value: EditState[K]) => markEdit((previous) => ({ ...previous, [key]: value }));

  function applyHydrated({ loaded, edit: nextEdit }: HydratedProject, forceDirty?: boolean) {
    stopReverseShuttle();
    videoRef.current?.pause();
    setIsPlaying(false);
    setProject(loaded.project); setProjectName(loaded.name || "새 흙캡 프로젝트");
    setPackagePath(loaded.packagePath || ""); setPointers(smoothPointerSamples(loaded.pointers || [])); setClickEvents(loaded.clickEvents || []);
    setEdit(nextEdit); currentTimeRef.current = 0; setCurrentTime(0); playbackClipIndexRef.current = 0; setSelectedClipId(nextEdit.clips[0]?.id || ""); setSelectedSubtitleId(""); setSelectedZooms([]); setZoomSelectionBox(null);
    undoStackRef.current = []; redoStackRef.current = []; clipboardRef.current = null; setEditTool("selection");
    const isDirty = forceDirty ?? (!loaded.saved || loaded.recoveredAutosave);
    setDirty(isDirty);
    setAutosaveState(loaded.recoveredAutosave ? "자동 복구본을 열었습니다" : loaded.saved ? "프로젝트 저장됨" : "원본 보관됨 · 프로젝트 미저장");
  }

  async function refreshLibrary() {
    if (!isTauri()) return;
    try { setLibraryProjects(await invoke<ProjectSummary[]>("list_projects")); }
    catch (error) { setLibraryProjects([]); setLibraryError(`보관함을 불러오지 못했습니다: ${String(error)}`); }
  }
  function usableCaptureWindows(windows: CaptureWindow[]) {
    return windows.filter((item) => item.title !== "흙캡" && item.title !== "Focus Capture");
  }
  async function loadCaptureWindows() {
    const windows = usableCaptureWindows(await invoke<CaptureWindow[]>("list_capture_windows"));
    setCaptureWindows(windows);
    setSelectedWindowHandle((current) => current && windows.some((item) => item.handle === current) ? current : windows[0]?.handle ?? null);
    return windows;
  }
  async function refreshWindows() {
    if (!isTauri()) return;
    try { await loadCaptureWindows(); }
    catch (error) { setStatus(`창 목록을 가져오지 못했습니다: ${String(error)}`); }
  }
  async function refreshAudioDevices() {
    if (!isTauri()) return;
    try {
      const found = await invoke<AudioDevice[]>("list_audio_devices");
      const devices = Array.isArray(found) ? found : [];
      setAudioDevices(devices);
      setSelectedAudioDevice((current) => {
        const next = current && devices.some((device) => device.name === current) ? current : devices[0]?.name ?? "";
        window.localStorage.setItem("heukcap-microphone", next);
        return next;
      });
      if (!devices.length) setStatus("사용할 수 있는 마이크를 찾지 못했습니다. 영상은 음성 없이 녹화됩니다.");
    } catch (error) {
      setAudioDevices([]);
      setSelectedAudioDevice("");
      setStatus(`마이크 목록을 가져오지 못했습니다: ${String(error)}`);
    }
  }

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let timer: number | undefined;
    let attempts = 0;
    const recover = async () => {
      attempts += 1;
      try {
        const result = await invoke<RecoveryResult | null>("recover_incomplete_projects");
        if (cancelled || !result) return;
        await refreshLibrary();
        if (result.recovered) setStatus(`중단됐던 녹화 ${result.recovered}개를 완료된 조각에서 복구했습니다. 원본 조각도 보관했습니다.`);
        if (result.failed.length) setStatus(`중단 녹화 복구 확인 필요 · ${result.failed.join(" · ")}`);
        if (result.pending && attempts < 3) {
          setStatus(`중단된 녹화 ${result.pending}개의 파일 쓰기가 멈췄는지 확인한 뒤 자동 복구합니다.`);
          timer = window.setTimeout(() => void recover(), 3500);
        }
      } catch (error) {
        if (!cancelled) { setStatus(`중단 녹화 확인 실패 · ${String(error)}`); await refreshLibrary(); }
      }
    };
    void recover();
    return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    void getVersion().then(setCurrentVersion).catch(() => { /* updater check will surface manual errors */ });
    void refreshAudioDevices();
    const timer = window.setTimeout(() => void checkForAppUpdate(false), 4000);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => () => {
    if (playbackFrameRef.current !== null) cancelAnimationFrame(playbackFrameRef.current);
    if (reverseTimerRef.current !== null) window.clearInterval(reverseTimerRef.current);
  }, []);
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = effectivePlaybackRate;
  }, [effectivePlaybackRate, project]);
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = edit.audioMuted ? 0 : Math.max(0, Math.min(1, edit.audioGain));
  }, [edit.audioGain, edit.audioMuted, project]);
  useEffect(() => {
    window.localStorage.setItem("heukcap-shortcuts-pinned", String(shortcutPanelPinned));
  }, [shortcutPanelPinned]);
  useEffect(() => {
    if (selectedClipId || selectedSubtitleId) setSelectedZooms([]);
  }, [selectedClipId, selectedSubtitleId]);
  useEffect(() => {
    if (!project || !dirty || !isTauri()) return;
    const timer = window.setTimeout(async () => {
      try { await invoke("autosave_project", { projectDir: project.projectDir, edit }); setAutosaveState("복구본 자동 저장됨"); }
      catch (error) { setAutosaveState(`자동 저장 실패 · ${String(error)}`); }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [project, edit, dirty, projectName]);

  useEffect(() => {
    if (!project || !rendering || !isTauri()) return;
    let cancelled = false;
    const update = async () => {
      try {
        const next = await invoke<RenderProgress>("render_status", { projectDir: project.projectDir });
        if (!cancelled) setRenderProgress(next);
      } catch { /* render_project surfaces the final error */ }
    };
    void update();
    const timer = window.setInterval(() => void update(), 300);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [project, rendering]);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    const update = async () => {
      try {
        const next = await invoke<TranscriptionProgress>("transcription_status");
        if (!cancelled) setTranscriptionProgress(next);
      } catch { /* Installed builds surface transcription errors when the user starts it. */ }
    };
    void update();
    if (!transcribing) return () => { cancelled = true; };
    const timer = window.setInterval(() => void update(), 350);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [project, transcribing]);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested((event) => {
      if (allowCloseRef.current) return;
      if (rendering) { event.preventDefault(); setStatus("영상 렌더링이 끝날 때까지 종료를 막았습니다. 진행률이 100%가 되면 종료할 수 있습니다."); return; }
      if (updating) { event.preventDefault(); setStatus("업데이트 파일을 준비하고 있습니다. 설치 프로그램이 시작될 때까지 흙캡을 닫지 마세요."); return; }
      if (dirty || phase !== "idle") { event.preventDefault(); setExitPromptOpen(true); }
    }).then((value) => { unlisten = value; });
    return () => unlisten?.();
  }, [dirty, phase, rendering, updatePhase]);

  async function checkForAppUpdate(manual: boolean) {
    if (!isTauri() || updating || updatePhase === "checking") return;
    setUpdateError(""); setUpdateProgress(0); setUpdatePhase("checking");
    if (manual) setUpdateOpen(true);
    try {
      const version = await getVersion();
      setCurrentVersion(version);
      const found = await check({ timeout: 15000 });
      if (found) {
        setAvailableUpdate(found); setUpdatePhase("available");
        if (manual) setUpdateOpen(true);
      } else {
        setAvailableUpdate(null); setUpdatePhase("current");
        if (manual) setUpdateOpen(true);
      }
    } catch (error) {
      setUpdateError(`업데이트 정보를 확인하지 못했습니다: ${String(error)}`);
      setUpdatePhase("error");
      if (manual) setUpdateOpen(true);
    }
  }

  async function installAppUpdate() {
    if (!availableUpdate || updating) return;
    if (phase !== "idle" || rendering || saving) {
      setUpdateError(phase !== "idle" ? "녹화를 안전하게 종료한 뒤 업데이트해 주세요." : rendering ? "영상 렌더링이 끝난 뒤 업데이트해 주세요." : "프로젝트 저장이 끝난 뒤 업데이트해 주세요.");
      return;
    }
    if (dirty) {
      if (!project) { setUpdateError("저장하지 않은 작업을 확인할 수 없어 업데이트를 시작하지 않았습니다."); return; }
      if (!window.confirm("업데이트를 설치하면 흙캡이 종료됩니다. 현재 편집 내용을 저장하고 업데이트할까요?")) return;
      if (!await persistProject()) { setUpdateError("프로젝트 저장에 실패해 업데이트를 시작하지 않았습니다."); return; }
    }
    let downloaded = 0;
    let total = 0;
    setUpdateError(""); setUpdateProgress(0); setUpdatePhase("downloading");
    setStatus(`흙캡 ${availableUpdate.version} 업데이트를 다운로드하고 있습니다.`);
    try {
      await availableUpdate.download((event) => {
        if (event.event === "Started") { total = event.data.contentLength ?? 0; setUpdateProgress(0); }
        if (event.event === "Progress") { downloaded += event.data.chunkLength; setUpdateProgress(total > 0 ? Math.min(99, downloaded / total * 100) : 0); }
        if (event.event === "Finished") setUpdateProgress(100);
      }, { timeout: 120000 });
      setUpdatePhase("installing"); setStatus("업데이트 설치 프로그램을 시작합니다. 흙캡이 자동으로 다시 열립니다.");
      allowCloseRef.current = true;
      await availableUpdate.install();
    } catch (error) {
      allowCloseRef.current = false;
      setUpdateError(`업데이트 설치를 완료하지 못했습니다: ${String(error)}`);
      setUpdatePhase("error");
      setStatus("업데이트가 설치되지 않았습니다. 현재 버전은 그대로 유지됩니다.");
    }
  }

  function selectedTarget(): CaptureTarget | null {
    if (captureMode === "region") return region ? { mode: "region", ...region } : null;
    if (captureMode === "window") return selectedWindow ? { mode: "window", ...selectedWindow } : null;
    if (captureMode === "screen") return selectedScreen ? { mode: "screen", title: selectedScreen.title, x: selectedScreen.x, y: selectedScreen.y, width: selectedScreen.width, height: selectedScreen.height } : null;
    return { mode: "full" };
  }
  async function openCaptureSelector(initialMode: CaptureMode = captureMode) {
    if (!isTauri()) return;
    setCapturePickerOpen(false);
    setCaptureMode(initialMode);
    setStatus("실제 화면 위에 녹화 대상 선택기를 여는 중…");
    try {
      await invoke("prepare_capture_selector", { mode: initialMode });
      setStatus(`${captureLabel(initialMode)} · 화면 위에서 대상을 선택하세요.`);
    } catch (error) {
      setStatus(`녹화 대상 선택기를 열지 못했습니다: ${String(error)}`);
      setCapturePickerOpen(true);
    }
  }

  function acceptCaptureTarget(target: CaptureTarget) {
    setCaptureMode(target.mode);
    if (target.mode === "region" && target.x !== undefined && target.y !== undefined && target.width !== undefined && target.height !== undefined) {
      setRegion({ x: target.x, y: target.y, width: target.width, height: target.height });
      setStatus(`영역 선택됨 · ${target.width}×${target.height}`);
    } else if (target.mode === "window" && target.handle !== undefined) {
      const selected = { title: target.title ?? "이름 없는 창", handle: target.handle, x: target.x ?? 0, y: target.y ?? 0, width: target.width ?? 0, height: target.height ?? 0 };
      setCaptureWindows((current) => current.some((item) => item.handle === target.handle) ? current : [...current, selected]);
      setSelectedWindowHandle(target.handle);
      setStatus(`창 선택됨 · ${target.title ?? "이름 없는 창"} · ${target.width ?? 0}×${target.height ?? 0}`);
    } else if (target.mode === "screen" && target.x !== undefined && target.y !== undefined && target.width !== undefined && target.height !== undefined) {
      const screen = { title: target.title ?? "선택한 모니터", index: 0, x: target.x, y: target.y, width: target.width, height: target.height, primary: false };
      setSelectedScreen(screen);
      setStatus(`${screen.title} 선택됨 · ${screen.width}×${screen.height}`);
    } else {
      setStatus(`전체 화면 선택됨 · ${target.width ?? 0}×${target.height ?? 0}`);
    }
    setCapturePickerOpen(true);
  }

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const unlisten = listen<CaptureTarget | null>("capture-selector-result", (event) => {
      if (disposed) return;
      if (event.payload) acceptCaptureTarget(event.payload);
      else {
        setCapturePickerOpen(true);
        setStatus("녹화 대상 선택을 취소했습니다.");
      }
    });
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop());
    };
  });

  async function waitForRecordingActive() {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      const next = await invoke<RecordingStatus>("recording_status");
      setElapsed(next.elapsed);
      if (next.error) throw new Error(next.error);
      if (next.stopRequested) throw new Error("녹화기가 실제 영상 저장을 확인하기 전에 중단됐습니다.");
      if (next.active && next.verified && next.bytesWritten > 0) return next;
    }
    throw new Error("12초 안에 실제 영상 프레임 저장을 확인하지 못했습니다.");
  }

  async function startRecording() {
    if (rendering || saving) { setStatus(rendering ? "영상 렌더링이 끝난 뒤 녹화를 시작해 주세요." : "프로젝트 저장이 끝난 뒤 녹화를 시작해 주세요."); return; }
    if (project && dirty && !window.confirm("현재 프로젝트에 저장하지 않은 변경이 있습니다. 새 녹화를 시작할까요? 자동 복구본과 원본은 남습니다.")) return;
    if (!recordingProjectName.trim()) {
      setCapturePickerOpen(true); setStatus("새 녹화의 프로젝트명을 입력하세요."); return;
    }
    const target = selectedTarget();
    if (!target || phase !== "idle") {
      setCapturePickerOpen(true); setStatus(captureMode === "window" ? "녹화할 창을 먼저 선택하세요." : captureMode === "screen" ? "녹화할 모니터를 먼저 선택하세요." : "녹화할 영역을 먼저 선택하세요."); return;
    }
    const token = ++countdownTokenRef.current;
    setCapturePickerOpen(false); setLastOutput(""); recordingErrorRef.current = ""; setPhase("countdown"); setCountdown(3);
    setStatus(`${captureLabel(captureMode)} 녹화 준비 중 · 실제 영상 저장을 확인한 뒤 녹화 중으로 전환합니다.`);
    for (let value = 3; value >= 1; value -= 1) {
      if (countdownTokenRef.current !== token) return;
      setCountdown(value); await new Promise((resolve) => window.setTimeout(resolve, 900));
    }
    if (countdownTokenRef.current !== token) return;
    setCountdown(null); setPhase("starting"); setStatus("녹화 장치를 빠르게 준비하는 중…");
    let backendStarted = false;
    try {
      await invoke("start_recording", { target, projectName: recordingProjectName.trim(), microphoneDevice: selectedAudioDevice || null }); backendStarted = true;
      const verified = await waitForRecordingActive(); setPhase("recording"); setElapsed(verified.elapsed);
      setStatus(`녹화 중 · 저장 확인됨 · ${selectedAudioDevice ? "마이크 음성 포함" : "음성 없음"} · ${captureLabel(captureMode)} · 원본 조각 ${verified.segments}개 · F9로 종료`);
      await getCurrentWindow().minimize();
    } catch (error) {
      const message = String(error); recordingErrorRef.current = message;
      if (backendStarted) await finalizeRecording(true);
      else { setPhase("idle"); setStatus(message); }
    }
  }
  function cancelCountdown() { countdownTokenRef.current += 1; setCountdown(null); setPhase("idle"); setStatus("녹화 준비를 취소했습니다."); }

  async function finalizeRecording(force = false): Promise<HydratedProject | null> {
    if (stoppingRef.current || (!force && phase !== "starting" && phase !== "recording" && phase !== "stopping")) return null;
    stoppingRef.current = true; setPhase("stopping"); setStatus("녹화를 안전하게 닫고 원본을 정리하는 중…");
    try {
      const result = await invoke<StopRecordingResult>("stop_recording");
      const loaded = await invoke<LoadedProject>("load_project", { projectDir: result.projectDir });
      const hydrated = hydrateProject(loaded);
      const sourceSize = sourceCanvasSize(loaded.project.width, loaded.project.height);
      hydrated.edit = { ...hydrated.edit, canvasPreset: "source", outputWidth: sourceSize.width, outputHeight: sourceSize.height, videoFit: "contain", padding: 0, cornerRadius: 0, shadowBlur: 0, shadowOpacity: 0, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 };
      applyHydrated(hydrated, true); setElapsed(result.duration); setPhase("idle");
      setRecordingProjectName(defaultRecordingName());
      const warning = result.warning || recordingErrorRef.current;
      setStatus(warning ? `녹화 이상 감지 · ${warning} · 저장된 ${formatTime(result.duration)} 구간은 보관했습니다.` : `녹화 완료 · 원본 보관됨 · 커서 ${result.pointerSamples.toLocaleString()}개 · 클릭 ${result.clicks}개`);
      await refreshLibrary(); const appWindow = getCurrentWindow(); await appWindow.unminimize(); await appWindow.show(); await appWindow.setFocus();
      return hydrated;
    } catch (error) { setStatus(String(error)); setPhase("idle"); return null; }
    finally { stoppingRef.current = false; }
  }

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(async () => {
      try {
        const next = await invoke<RecordingStatus>("recording_status"); setElapsed(next.elapsed);
        if (next.error) { recordingErrorRef.current = next.error; setStatus(`녹화 이상 감지 · ${next.error}`); }
        else if (next.verified) setStatus(`녹화 중 · 저장 확인됨 · ${selectedAudioDevice ? "마이크 음성 포함" : "음성 없음"} · ${captureLabel(captureMode)} · 원본 조각 ${next.segments}개 · F9로 종료`);
        if (next.stopRequested) await finalizeRecording();
      }
      catch (error) { setStatus(String(error)); }
    }, 220);
    return () => window.clearInterval(timer);
  }, [recording]);

  async function persistProject(targetProject = project, targetEdit = edit, targetName = projectName) {
    if (!targetProject || saving) return "";
    setSaving(true); setStatus("원본·클릭·커서·편집 정보를 .heukcap에 저장하는 중…");
    try {
      const path = await invoke<string>("save_project", { request: { projectDir: targetProject.projectDir, name: targetName, edit: targetEdit } });
      setPackagePath(path); setDirty(false); setAutosaveState("프로젝트 저장됨"); setStatus(`프로젝트 저장 완료 · ${path}`); await refreshLibrary(); return path;
    } catch (error) { setStatus(String(error)); return ""; }
    finally { setSaving(false); }
  }

  async function copyAgentHandoff() {
    if (!project || agentHandoffBusy) return;
    setAgentHandoffBusy(true);
    setAgentHandoffCopied(false);
    try {
      const path = packagePath && !dirty ? packagePath : await persistProject();
      if (!path) return;
      await copyText(agentHandoffPrompt(agentHandoffKind, projectName, path, Boolean(project.hasAudio), agentSubtitleStyle, agentUseExistingCaptions, edit));
      setAgentHandoffCopied(true);
      setStatus("AI에게 맡길 요청문을 복사했습니다. 사용 중인 에이전트 대화창에 붙여넣으세요.");
    } catch (error) {
      setStatus(`AI 인계 요청문을 복사하지 못했습니다: ${String(error)}`);
    } finally {
      setAgentHandoffBusy(false);
    }
  }

  async function exitWithChoice(save: boolean) {
    let targetProject = project, targetEdit = edit, targetName = projectName;
    if (phase === "starting" || recording || phase === "stopping") {
      const hydrated = await finalizeRecording(); if (!hydrated) return;
      targetProject = hydrated.loaded.project; targetEdit = hydrated.edit; targetName = hydrated.loaded.name;
    }
    if (save && targetProject && !await persistProject(targetProject, targetEdit, targetName)) return;
    allowCloseRef.current = true; await getCurrentWindow().destroy();
  }

  async function openLibraryProject(summary: ProjectSummary) {
    if (summary.failed) { setLibraryError("이 항목은 첫 영상 프레임이 저장되기 전에 실패해 열 수 있는 원본이 없습니다. 오류 폴더에서 녹화 로그를 확인하세요."); return; }
    if (summary.inProgress) { setLibraryError("이 항목은 중단된 녹화를 복구하는 중입니다. 잠시 뒤 보관함을 다시 열어 주세요."); return; }
    if (dirty && !window.confirm("현재 프로젝트에 저장하지 않은 변경이 있습니다. 다른 프로젝트를 열까요?")) return;
    setLibraryOpening(summary.projectDir); setLibraryError(""); setStatus(`${summary.name} 프로젝트를 여는 중…`);
    try { const loaded = await invoke<LoadedProject>("load_project", { projectDir: summary.projectDir }); applyHydrated(hydrateProject(loaded)); setLibraryOpen(false); setStatus(`${loaded.name} 프로젝트를 열었습니다.`); }
    catch (error) { const message = String(error); setLibraryError(`프로젝트를 열지 못했습니다: ${message}`); setStatus(message); }
    finally { setLibraryOpening(""); }
  }

  function seekWithin(sequenceClips: Clip[], value: number) {
    const safeValue = Math.max(0, Math.min(sequenceDuration(sequenceClips), value));
    const location = locateSequenceTime(sequenceClips, safeValue); currentTimeRef.current = safeValue; setCurrentTime(safeValue);
    if (!location || !videoRef.current) return;
    playbackClipIndexRef.current = location.index; videoRef.current.currentTime = location.sourceTime;
  }
  function seek(value: number) { seekWithin(clips, value); }
  async function togglePlayback() {
    const video = videoRef.current; if (!video || !clips.length) return;
    if (reversePlaying) { stopReverseShuttle(); return; }
    if (video.paused) {
      const sequenceTime = currentTimeRef.current >= duration - 0.03 ? 0 : currentTimeRef.current;
      const location = locateSequenceTime(clips, sequenceTime); if (!location) return;
      currentTimeRef.current = sequenceTime; setCurrentTime(sequenceTime);
      playbackClipIndexRef.current = location.index; video.currentTime = location.sourceTime; video.playbackRate = effectivePlaybackRate;
      playbackWantedRef.current = true;
      try { await video.play(); } catch (error) { playbackWantedRef.current = false; setIsPlaying(false); setStatus(`미리보기를 재생하지 못했습니다: ${String(error)}`); }
    } else { playbackWantedRef.current = false; video.pause(); }
  }
  function movePlayhead(delta: number) {
    stopReverseShuttle();
    playbackWantedRef.current = false;
    videoRef.current?.pause();
    seek(currentTimeRef.current + delta);
  }
  function stopReverseShuttle() {
    if (reverseTimerRef.current !== null) window.clearInterval(reverseTimerRef.current);
    reverseTimerRef.current = null; reverseSpeedRef.current = 1; setReversePlaying(false);
  }
  function stopShuttle() {
    stopReverseShuttle(); playbackWantedRef.current = false; videoRef.current?.pause();
  }
  function startReverseShuttle() {
    if (!project || !clips.length) return;
    playbackWantedRef.current = false;
    videoRef.current?.pause();
    reverseSpeedRef.current = reversePlaying ? Math.min(4, reverseSpeedRef.current * 2) : 1;
    if (reverseTimerRef.current !== null) window.clearInterval(reverseTimerRef.current);
    setReversePlaying(true); setPlaybackRate(reverseSpeedRef.current);
    reverseTimerRef.current = window.setInterval(() => {
      const next = Math.max(0, currentTimeRef.current - reverseSpeedRef.current / 30);
      seek(next);
      if (next <= 0) stopReverseShuttle();
    }, 33);
  }
  async function startForwardShuttle() {
    const video = videoRef.current; if (!video || !clips.length) return;
    const wasReverse = reversePlaying; stopReverseShuttle();
    const nextRate = wasReverse || video.paused ? 1 : playbackRate >= 2 ? Math.min(4, playbackRate * 2) : 2;
    setPlaybackRate(nextRate); video.playbackRate = nextRate * edit.exportSpeed;
    if (video.paused) {
      const location = locateSequenceTime(clips, currentTime >= duration - 0.03 ? 0 : currentTime); if (!location) return;
      playbackClipIndexRef.current = location.index; video.currentTime = location.sourceTime;
      playbackWantedRef.current = true;
      try { await video.play(); } catch (error) { playbackWantedRef.current = false; setStatus(`미리보기를 재생하지 못했습니다: ${String(error)}`); }
    }
  }
  function syncPlaybackFrame(mediaEnded = false) {
    const video = videoRef.current, clip = clips[playbackClipIndexRef.current]; if (!video || !clip) return;
    const before = clips.slice(0, playbackClipIndexRef.current).reduce((sum, item) => sum + item.sourceEnd - item.sourceStart, 0);
    if (mediaEnded || video.currentTime >= clip.sourceEnd - 0.025) {
      const next = clips[playbackClipIndexRef.current + 1];
      if (next) { playbackClipIndexRef.current += 1; video.currentTime = next.sourceStart; }
      else {
        playbackWantedRef.current = false;
        video.pause();
        playbackClipIndexRef.current = 0;
        currentTimeRef.current = 0;
        setCurrentTime(0);
        const first = clips[0];
        if (first) video.currentTime = first.sourceStart;
      }
      return;
    }
    const sequenceTime = before + Math.max(0, video.currentTime - clip.sourceStart);
    currentTimeRef.current = sequenceTime; setCurrentTime(sequenceTime);
  }
  function stopPlaybackTicker() {
    if (playbackFrameRef.current !== null) cancelAnimationFrame(playbackFrameRef.current);
    playbackFrameRef.current = null;
  }
  function startPlaybackTicker() {
    stopPlaybackTicker();
    const tick = () => {
      const video = videoRef.current;
      if (!video || video.paused || video.ended) { playbackFrameRef.current = null; return; }
      syncPlaybackFrame();
      playbackFrameRef.current = requestAnimationFrame(tick);
    };
    playbackFrameRef.current = requestAnimationFrame(tick);
  }

  function recoverWantedPlayback() {
    const video = videoRef.current;
    if (!video || !playbackWantedRef.current || currentTimeRef.current >= duration - 0.03) {
      setIsPlaying(false);
      return;
    }
    window.requestAnimationFrame(() => {
      if (!playbackWantedRef.current || !video.paused) return;
      video.playbackRate = effectivePlaybackRate;
      void video.play().catch((error) => {
        playbackWantedRef.current = false;
        setIsPlaying(false);
        setStatus(`미리보기를 이어서 재생하지 못했습니다: ${String(error)}`);
      });
    });
  }

  function seekFromTimelinePointer(event: React.PointerEvent<HTMLDivElement>) {
    if (!project || !duration || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, button, .sequence-clip, .audio-block, .click-marker, .zoom-block, .caption-block, .clip-trim-handle")) return;
    const lane = target.closest<HTMLElement>(".track-lane");
    if (!lane) return;
    const bounds = lane.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    seek(ratio * duration);
    setStatus(`${formatTime(ratio * duration)} 위치로 이동했습니다.`);
  }

  function seekFromTimelineRuler(event: React.PointerEvent<HTMLDivElement>) {
    if (!project || !duration || event.button !== 0) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / Math.max(1, bounds.width)));
    event.currentTarget.setPointerCapture(event.pointerId);
    seek(ratio * duration);
  }

  function moveTimelineRuler(event: React.PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId) || !duration) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / Math.max(1, bounds.width)));
    seek(ratio * duration);
  }

  function finishTimelineRuler(event: React.PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const key = event.key.toLowerCase();
      if (event.key === "F9") {
        event.preventDefault();
        if (phase === "recording" || phase === "starting") void finalizeRecording();
        else if (phase === "countdown") cancelCountdown();
        else if (phase === "idle" && !rendering && !transcribing && !saving && !updating) void startRecording();
        return;
      }
      if (event.key === "Escape") {
        if (shortcutHelpOpen && !shortcutPanelPinned) { event.preventDefault(); setShortcutHelpOpen(false); return; }
        if (editTool !== "selection") { event.preventDefault(); setEditTool("selection"); return; }
      }
      if (event.ctrlKey && event.altKey && key === "k") { event.preventDefault(); setShortcutHelpOpen((value) => !value); return; }
      if (libraryOpen || updateOpen || exitPromptOpen || capturePickerOpen) return;
      if (event.ctrlKey && event.key === "Enter" && project && clips.length) { event.preventDefault(); addSubtitle(); return; }
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return;
      if (!project || !clips.length) return;
      const frameDuration = 1 / Math.max(1, project.fps || 30);
      if (event.ctrlKey && event.shiftKey && key === "x") { event.preventDefault(); clearMarks(); return; }
      if (event.ctrlKey && event.shiftKey && key === "i") { event.preventDefault(); patchEdit("markIn", null); return; }
      if (event.ctrlKey && event.shiftKey && key === "o") { event.preventDefault(); patchEdit("markOut", null); return; }
      if (event.ctrlKey && event.altKey && key === "c") { event.preventDefault(); addSubtitle(); return; }
      if (event.ctrlKey && key === "s") { event.preventDefault(); void persistProject(); return; }
      if (event.ctrlKey && key === "m") { event.preventDefault(); void render(); return; }
      if (event.ctrlKey && event.shiftKey && key === "z") { event.preventDefault(); redoEdit(); return; }
      if (event.ctrlKey && key === "z") { event.preventDefault(); undoEdit(); return; }
      if (event.ctrlKey && key === "c") { event.preventDefault(); copySelection(); return; }
      if (event.ctrlKey && key === "x") { event.preventDefault(); cutSelection(); return; }
      if (event.ctrlKey && key === "v") { event.preventDefault(); pasteSelection(); return; }
      if (event.ctrlKey && key === "t") { event.preventDefault(); addSubtitle(); return; }
      if (event.ctrlKey && key === "k") { event.preventDefault(); splitClip(); return; }
      if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); deleteSelection(); return; }
      if (event.key === " " || event.key === "Spacebar") {
        if (event.repeat) return;
        event.preventDefault(); void togglePlayback(); return;
      }
      if (key === "j") { event.preventDefault(); startReverseShuttle(); return; }
      if (key === "k") { event.preventDefault(); stopShuttle(); return; }
      if (key === "l") { event.preventDefault(); void startForwardShuttle(); return; }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const direction = event.key === "ArrowLeft" ? -1 : 1;
        movePlayhead(direction * frameDuration * (event.shiftKey ? 5 : 1));
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); seekEditPoint(event.key === "ArrowUp" ? -1 : 1); return; }
      if (event.key === "Home") { event.preventDefault(); playbackWantedRef.current = false; videoRef.current?.pause(); seek(0); }
      if (event.key === "End") { event.preventDefault(); playbackWantedRef.current = false; videoRef.current?.pause(); seek(duration); }
      if (key === "i") { event.preventDefault(); setMark("in"); return; }
      if (key === "o") { event.preventDefault(); setMark("out"); return; }
      if (key === "q") { event.preventDefault(); rippleTrimAtPlayhead("start"); return; }
      if (key === "w") { event.preventDefault(); rippleTrimAtPlayhead("end"); return; }
      if (key === "c") { event.preventDefault(); setEditTool("razor"); setActivePanel("cut"); return; }
      if (key === "v") { event.preventDefault(); setEditTool("selection"); return; }
      if (event.shiftKey && key === "t") { event.preventDefault(); setEditTool("trim"); setActivePanel("cut"); }
      else if (key === "t") { event.preventDefault(); setActivePanel("caption"); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [project, clips, currentTime, duration, playbackRate, reversePlaying, shortcutHelpOpen, shortcutPanelPinned, editTool, libraryOpen, updateOpen, exitPromptOpen, capturePickerOpen, selectedClipId, selectedSubtitleId, selectedZooms, zoomBlocks, edit, phase, rendering, transcribing, saving, updating]);

  function splitClipAt(sequenceTime: number) {
    const location = locateSequenceTime(clips, sequenceTime);
    if (!location || location.offset < 0.12 || location.clip.sourceEnd - location.sourceTime < 0.12) return;
    const left: Clip = { ...location.clip, sourceEnd: location.sourceTime, label: `${location.clip.label} A` };
    const right: Clip = { id: id("clip"), sourceStart: location.sourceTime, sourceEnd: location.clip.sourceEnd, label: `${location.clip.label} B` };
    const next = [...clips]; next.splice(location.index, 1, left, right); markEdit((previous) => ({ ...previous, clips: next, cuts: [] })); setSelectedClipId(right.id); setSelectedSubtitleId(""); setSelectedZooms([]);
    setStatus(`${formatTime(sequenceTime)}에서 클립을 분할했습니다.`);
  }
  function splitClip() { splitClipAt(currentTime); }
  function splitClipFromPointer(event: React.MouseEvent<HTMLDivElement>, clip: Clip) {
    if (editTool !== "razor") { setSelectedClipId(clip.id); setSelectedSubtitleId(""); setSelectedZooms([]); return; }
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / Math.max(1, bounds.width)));
    const source = clip.sourceStart + (clip.sourceEnd - clip.sourceStart) * ratio;
    const before = clips.slice(0, clips.findIndex((item) => item.id === clip.id)).reduce((sum, item) => sum + item.sourceEnd - item.sourceStart, 0);
    splitClipAt(before + source - clip.sourceStart);
  }
  function deleteSelectedClip() {
    if (clips.length <= 1) return;
    const next = clips.filter((clip) => clip.id !== selectedClipId); markEdit((previous) => ({ ...previous, clips: next })); setSelectedClipId(next[0]?.id || ""); seekWithin(next, Math.min(currentTime, sequenceDuration(next)));
  }
  function selectZoom(event: React.MouseEvent<HTMLButtonElement>, eventIndex: number, time: number) {
    event.preventDefault(); event.stopPropagation();
    setSelectedZooms((previous) => event.ctrlKey || event.metaKey || event.shiftKey
      ? previous.includes(eventIndex) ? previous.filter((index) => index !== eventIndex) : [...previous, eventIndex]
      : [eventIndex]);
    setSelectedClipId(""); setSelectedSubtitleId(""); seek(time);
  }
  function beginZoomSelection(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const position = Math.max(0, Math.min(1, (event.clientX - bounds.left) / Math.max(1, bounds.width)));
    zoomSelectionRef.current = { start: position, end: position, additive: event.ctrlKey || event.metaKey || event.shiftKey };
    setZoomSelectionBox({ left: position * 100, width: 0 });
    event.currentTarget.setPointerCapture(event.pointerId);
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setSelectedZooms([]);
    setSelectedClipId(""); setSelectedSubtitleId("");
  }
  function moveZoomSelection(event: React.PointerEvent<HTMLDivElement>) {
    const drag = zoomSelectionRef.current; if (!drag) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    drag.end = Math.max(0, Math.min(1, (event.clientX - bounds.left) / Math.max(1, bounds.width)));
    setZoomSelectionBox({ left: Math.min(drag.start, drag.end) * 100, width: Math.abs(drag.end - drag.start) * 100 });
  }
  function finishZoomSelection(event: React.PointerEvent<HTMLDivElement>) {
    const drag = zoomSelectionRef.current; if (!drag) return;
    const left = Math.min(drag.start, drag.end) * duration;
    const right = Math.max(drag.start, drag.end) * duration;
    const selected = [...new Set(zoomBlocks.filter((block) => block.start <= right && block.start + block.length >= left).map((block) => block.eventIndex))];
    setSelectedZooms((previous) => drag.additive ? [...new Set([...previous, ...selected])] : selected);
    zoomSelectionRef.current = null; setZoomSelectionBox(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (selected.length) setStatus(`줌 효과 ${selected.length}개를 선택했습니다. Delete 키로 한꺼번에 지울 수 있습니다.`);
  }
  function deleteSelectedZooms() {
    if (!selectedZooms.length) return false;
    const disabled = [...new Set([...edit.disabledZooms, ...selectedZooms])].sort((left, right) => left - right);
    patchEdit("disabledZooms", disabled); setStatus(`줌 효과 ${selectedZooms.length}개를 삭제했습니다.`); setSelectedZooms([]); return true;
  }
  function restoreDeletedZooms() {
    if (!edit.disabledZooms.length) return;
    patchEdit("disabledZooms", []); setSelectedZooms([]); setStatus("삭제한 자동 줌 효과를 모두 복원했습니다.");
  }
  function deleteSelection() {
    if (deleteSelectedZooms()) return;
    if (selectedSubtitleId && edit.subtitles.some((subtitle) => subtitle.id === selectedSubtitleId)) {
      patchEdit("subtitles", edit.subtitles.filter((subtitle) => subtitle.id !== selectedSubtitleId)); setSelectedSubtitleId(""); return;
    }
    deleteSelectedClip();
  }
  function copySelection() {
    const subtitle = edit.subtitles.find((item) => item.id === selectedSubtitleId);
    if (subtitle) { clipboardRef.current = { kind: "subtitle", value: { ...subtitle } }; setStatus("선택한 자막을 복사했습니다."); return; }
    const clip = clips.find((item) => item.id === selectedClipId);
    if (clip) { clipboardRef.current = { kind: "clip", value: { ...clip } }; setStatus("선택한 클립을 복사했습니다."); }
  }
  function cutSelection() { copySelection(); deleteSelection(); }
  function pasteSelection() {
    const copied = clipboardRef.current; if (!copied) return;
    if (copied.kind === "subtitle") {
      const length = Math.max(0.1, copied.value.end - copied.value.start);
      const subtitle: Subtitle = { ...copied.value, id: id("sub"), start: currentTime, end: Math.min(duration, currentTime + length) };
      patchEdit("subtitles", [...edit.subtitles, subtitle]); setSelectedSubtitleId(subtitle.id); setSelectedClipId(""); setSelectedZooms([]); setActivePanel("caption"); return;
    }
    const clip: Clip = { ...copied.value, id: id("clip"), label: `${copied.value.label} 복사본` };
    const selectedIndex = clips.findIndex((item) => item.id === selectedClipId);
    const next = [...clips]; next.splice(selectedIndex >= 0 ? selectedIndex + 1 : next.length, 0, clip);
    markEdit((previous) => ({ ...previous, clips: next })); setSelectedClipId(clip.id); setSelectedSubtitleId(""); setSelectedZooms([]);
  }
  function undoEdit() {
    const previous = undoStackRef.current.pop(); if (!previous) return;
    redoStackRef.current = [...redoStackRef.current.slice(-99), edit]; setEdit(previous); setDirty(true); setAutosaveState("실행 취소 · 저장하지 않은 변경"); seekWithin(previous.clips, Math.min(currentTime, sequenceDuration(previous.clips)));
  }
  function redoEdit() {
    const next = redoStackRef.current.pop(); if (!next) return;
    undoStackRef.current = [...undoStackRef.current.slice(-99), edit]; setEdit(next); setDirty(true); setAutosaveState("다시 실행 · 저장하지 않은 변경"); seekWithin(next.clips, Math.min(currentTime, sequenceDuration(next.clips)));
  }
  function setMark(which: "in" | "out") {
    markEdit((previous) => which === "in"
      ? { ...previous, markIn: currentTime, markOut: previous.markOut !== null && previous.markOut < currentTime ? null : previous.markOut }
      : { ...previous, markOut: currentTime, markIn: previous.markIn !== null && previous.markIn > currentTime ? null : previous.markIn });
  }
  function clearMarks() { markEdit((previous) => ({ ...previous, markIn: null, markOut: null })); }
  function seekEditPoint(direction: -1 | 1) {
    const points = [0]; let cursor = 0;
    clips.forEach((clip) => { cursor += clip.sourceEnd - clip.sourceStart; points.push(cursor); });
    const next = direction < 0 ? [...points].reverse().find((point) => point < currentTime - 0.001) : points.find((point) => point > currentTime + 0.001);
    if (next !== undefined) movePlayhead(next - currentTime);
  }
  function rippleTrimAtPlayhead(edge: "start" | "end") {
    const location = locateSequenceTime(clips, currentTime); if (!location) return;
    if (edge === "start" && location.offset < 0.12) return;
    if (edge === "end" && location.clip.sourceEnd - location.sourceTime < 0.12) return;
    const before = clips.slice(0, location.index).reduce((sum, clip) => sum + clip.sourceEnd - clip.sourceStart, 0);
    const next = clips.map((clip) => clip.id === location.clip.id ? { ...clip, sourceStart: edge === "start" ? location.sourceTime : clip.sourceStart, sourceEnd: edge === "end" ? location.sourceTime : clip.sourceEnd } : clip);
    markEdit((previous) => ({ ...previous, clips: next })); setSelectedClipId(location.clip.id); setSelectedSubtitleId(""); seekWithin(next, edge === "start" ? before : Math.min(currentTime, sequenceDuration(next)));
  }
  function trimSelected(edge: "start" | "end") {
    const location = locateSequenceTime(clips, currentTime);
    if (!location || location.clip.id !== selectedClipId) { setStatus("재생헤드가 선택한 클립 안에 있을 때 자를 수 있습니다."); return; }
    if (edge === "start" && location.sourceTime >= location.clip.sourceEnd - 0.12) return;
    if (edge === "end" && location.sourceTime <= location.clip.sourceStart + 0.12) return;
    const next = clips.map((clip) => clip.id === selectedClipId ? { ...clip, sourceStart: edge === "start" ? location.sourceTime : clip.sourceStart, sourceEnd: edge === "end" ? location.sourceTime : clip.sourceEnd } : clip);
    markEdit((previous) => ({ ...previous, clips: next })); seek(Math.min(currentTime, sequenceDuration(next)));
  }
  function reorderClip(targetId: string) {
    const draggedId = draggedClipRef.current; if (!draggedId || draggedId === targetId) return;
    const next = [...clips], from = next.findIndex((clip) => clip.id === draggedId), to = next.findIndex((clip) => clip.id === targetId); if (from < 0 || to < 0) return;
    const [moved] = next.splice(from, 1); next.splice(to, 0, moved); markEdit((previous) => ({ ...previous, clips: next })); draggedClipRef.current = null; seek(0);
  }

  function beginClipTrim(event: React.PointerEvent<HTMLSpanElement>, clip: Clip, edge: "start" | "end") {
    event.preventDefault(); event.stopPropagation();
    const lane = event.currentTarget.closest(".sequence-lane") as HTMLElement | null;
    clipTrimRef.current = { clipId: clip.id, edge, startX: event.clientX, sourceStart: clip.sourceStart, sourceEnd: clip.sourceEnd, laneWidth: Math.max(1, lane?.clientWidth ?? 1), timelineDuration: Math.max(0.01, duration) };
    event.currentTarget.setPointerCapture(event.pointerId); setSelectedClipId(clip.id);
  }
  function moveClipTrim(event: React.PointerEvent<HTMLSpanElement>) {
    const drag = clipTrimRef.current; if (!drag) return;
    event.preventDefault(); event.stopPropagation();
    const delta = (event.clientX - drag.startX) / drag.laneWidth * drag.timelineDuration;
    const sourceStart = drag.edge === "start" ? Math.max(0, Math.min(drag.sourceEnd - 0.12, drag.sourceStart + delta)) : drag.sourceStart;
    const sourceEnd = drag.edge === "end" ? Math.min(project?.duration ?? drag.sourceEnd, Math.max(drag.sourceStart + 0.12, drag.sourceEnd + delta)) : drag.sourceEnd;
    markEdit((previous) => ({ ...previous, clips: previous.clips.map((clip) => clip.id === drag.clipId ? { ...clip, sourceStart, sourceEnd } : clip) }));
  }
  function finishClipTrim(event: React.PointerEvent<HTMLSpanElement>) {
    if (!clipTrimRef.current) return;
    event.preventDefault(); event.stopPropagation(); clipTrimRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setCurrentTime((value) => Math.min(value, duration));
  }

  function beginSubtitleTrim(event: React.PointerEvent<HTMLSpanElement>, subtitle: Subtitle, edge: "start" | "end") {
    event.preventDefault(); event.stopPropagation();
    const lane = event.currentTarget.closest(".track-lane") as HTMLElement | null;
    subtitleTrimRef.current = { subtitleId: subtitle.id, edge, startX: event.clientX, start: subtitle.start, end: subtitle.end, laneWidth: Math.max(1, lane?.clientWidth ?? 1), timelineDuration: Math.max(0.01, duration) };
    event.currentTarget.setPointerCapture(event.pointerId);
    setSelectedSubtitleId(subtitle.id); setSelectedClipId(""); setSelectedZooms([]); setActivePanel("caption");
  }
  function moveSubtitleTrim(event: React.PointerEvent<HTMLSpanElement>) {
    const drag = subtitleTrimRef.current; if (!drag) return;
    event.preventDefault(); event.stopPropagation();
    const delta = (event.clientX - drag.startX) / drag.laneWidth * drag.timelineDuration;
    const start = drag.edge === "start" ? Math.max(0, Math.min(drag.end - 0.1, drag.start + delta)) : drag.start;
    const end = drag.edge === "end" ? Math.min(duration, Math.max(drag.start + 0.1, drag.end + delta)) : drag.end;
    markEdit((previous) => ({ ...previous, subtitles: previous.subtitles.map((subtitle) => subtitle.id === drag.subtitleId ? { ...subtitle, start, end } : subtitle) }));
  }
  function finishSubtitleTrim(event: React.PointerEvent<HTMLSpanElement>) {
    if (!subtitleTrimRef.current) return;
    event.preventDefault(); event.stopPropagation(); subtitleTrimRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function addSubtitle() {
    if (!duration) return;
    const subtitleId = id("sub");
    const start = Math.max(0, Math.min(currentTime, duration - 0.1));
    patchEdit("subtitles", [...edit.subtitles, { id: subtitleId, start, end: Math.min(duration, start + 3), text: "" }]); setSelectedSubtitleId(subtitleId); setSelectedClipId(""); setSelectedZooms([]); setActivePanel("caption");
    window.setTimeout(() => document.querySelector<HTMLTextAreaElement>(`[data-subtitle-id="${subtitleId}"] textarea`)?.focus(), 0);
  }
  async function createLocalCaptions() {
    if (!project || transcribing) return;
    if (!project.hasAudio) { setStatus("이 프로젝트에는 녹음된 음성이 없습니다."); return; }
    if (phase !== "idle" || rendering || saving || updating) { setStatus("녹화·저장·내보내기가 끝난 뒤 로컬 자막을 만들어 주세요."); return; }
    if (edit.subtitles.length && !window.confirm(`현재 자막 ${edit.subtitles.length}개를 새 로컬 자막으로 바꿀까요?`)) return;
    transcriptionCancelRequestedRef.current = false;
    setTranscribing(true);
    setActivePanel("caption");
    try {
      let progress = await invoke<TranscriptionProgress>("transcription_status");
      setTranscriptionProgress(progress);
      if (!progress.modelInstalled) {
        setStatus("한국어 자막 모델을 처음 한 번만 내려받는 중입니다.");
        await invoke("download_transcription_model");
        if (transcriptionCancelRequestedRef.current) return;
        progress = await invoke<TranscriptionProgress>("transcription_status");
        setTranscriptionProgress(progress);
      }
      setStatus("음성을 기기 안에서 한 번 전사하고 있습니다.");
      const result = await invoke<TranscriptionResult>("transcribe_project", { projectDir: project.projectDir });
      if (transcriptionCancelRequestedRef.current) return;
      const subtitles = transcriptForSequence(result.subtitles, clips);
      if (!subtitles.length) throw new Error("현재 편집 구간에 들어오는 자막이 없습니다.");
      markEdit((previous) => ({ ...previous, subtitles }));
      setSelectedSubtitleId(subtitles[0]?.id ?? "");
      setSelectedClipId(""); setSelectedZooms([]);
      setTranscriptionProgress((previous) => ({ ...(previous ?? { modelInstalled: true }), status: "complete", percent: 100, message: `자막 ${subtitles.length}개를 타임라인에 넣었습니다.`, modelInstalled: true }));
      setStatus(`로컬 자막 ${subtitles.length}개를 만들었습니다. 자막을 확인한 뒤 프로젝트를 저장해 주세요.`);
    } catch (error) {
      const cancelled = transcriptionCancelRequestedRef.current || String(error).includes("중지");
      setStatus(cancelled ? "로컬 자막 만들기를 중지했습니다." : `로컬 자막 만들기 실패 · ${String(error)}`);
    } finally {
      transcriptionCancelRequestedRef.current = false;
      setTranscribing(false);
    }
  }
  async function cancelTranscription() {
    if (!transcribing || transcriptionCancelRequestedRef.current) return;
    transcriptionCancelRequestedRef.current = true;
    setStatus("로컬 자막 작업을 중지하는 중입니다.");
    try { await invoke("cancel_transcription"); }
    catch (error) { transcriptionCancelRequestedRef.current = false; setStatus(`로컬 자막 중지 실패 · ${String(error)}`); }
  }
  async function render() {
    if (!project || rendering) return;
    if (phase !== "idle") { setStatus("녹화를 종료하고 원본 정리가 끝난 뒤 렌더링할 수 있습니다."); return; }
    if (saving) { setStatus("프로젝트 저장이 끝난 뒤 렌더링해 주세요."); return; }
    renderCancelRequestedRef.current = false; setRenderProgress({ status: "queued", percent: 0, currentFrame: 0, totalFrames: 0 }); setRendering(true); setStatus(`${edit.outputWidth}×${edit.outputHeight} · 최종 ${edit.exportSpeed}× 영상을 렌더링 중입니다. 편집 화면은 계속 사용할 수 있습니다.`);
    try { const output = await invoke<string>("render_project", { request: { projectDir: project.projectDir, edit: { ...edit, projectName } } }); setRenderProgress((previous) => ({ status: "complete", percent: 100, currentFrame: previous?.totalFrames ?? 0, totalFrames: previous?.totalFrames ?? 0, output })); setLastOutput(output); setStatus("MP4 내보내기 완료 · 프로젝트에는 아직 저장하지 않은 변경이 남아 있을 수 있습니다."); }
    catch (error) { const cancelled = renderCancelRequestedRef.current || String(error).includes("중지"); setRenderProgress((previous) => ({ status: cancelled ? "cancelled" : "error", percent: previous?.percent ?? 0, currentFrame: previous?.currentFrame ?? 0, totalFrames: previous?.totalFrames ?? 0, message: String(error) })); setStatus(cancelled ? "영상 내보내기를 중지했습니다. 완성되지 않은 임시 파일도 정리했습니다." : String(error)); } finally { renderCancelRequestedRef.current = false; setRendering(false); }
  }
  async function cancelRender() {
    if (!project || !rendering || renderCancelRequestedRef.current) return;
    renderCancelRequestedRef.current = true; setStatus("영상 내보내기를 중지하고 임시 파일을 정리하는 중입니다.");
    try { await invoke("cancel_render", { projectDir: project.projectDir }); }
    catch (error) { renderCancelRequestedRef.current = false; setStatus(`내보내기 중지 실패 · ${String(error)}`); }
  }
  async function reveal(path: string) { if (isTauri()) await invoke("reveal_path", { path }); }

  function applyCanvasPreset(preset: CanvasPreset) { const size = presetSize(preset, project); markEdit((previous) => ({ ...previous, canvasPreset: preset, outputWidth: size.width, outputHeight: size.height })); }
  function fitCanvasToSource() {
    if (!project) return; const size = sourceCanvasSize(project.width, project.height);
    markEdit((previous) => ({ ...previous, canvasPreset: "source", outputWidth: size.width, outputHeight: size.height, videoFit: "contain", padding: 0, cornerRadius: 0, shadowBlur: 0, shadowOpacity: 0, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 }));
  }
  function resetCrop() { markEdit((previous) => ({ ...previous, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 })); }
  function applySubtitlePreset(style: SubtitleStyle) {
    const preset = subtitleChoices.find((choice) => choice.value === style);
    if (!preset) return;
    markEdit((previous) => ({ ...previous, ...preset.settings, subtitleStyle: style }));
  }
  const cropWidth = Math.max(0.2, 1 - edit.cropLeft - edit.cropRight);
  const cropHeight = Math.max(0.2, 1 - edit.cropTop - edit.cropBottom);
  const sourceAspect = project ? project.width * cropWidth / (project.height * cropHeight) : 16 / 9;
  const canvasAspect = edit.outputWidth / edit.outputHeight;
  let videoFrame = { left: 0, top: 0, width: 100, height: 100 };
  if (edit.videoFit === "contain") {
    if (sourceAspect > canvasAspect) videoFrame = { left: 0, top: (100 - canvasAspect / sourceAspect * 100) / 2, width: 100, height: canvasAspect / sourceAspect * 100 };
    else videoFrame = { left: (100 - sourceAspect / canvasAspect * 100) / 2, top: 0, width: sourceAspect / canvasAspect * 100, height: 100 };
  } else if (sourceAspect > canvasAspect) videoFrame = { left: (100 - sourceAspect / canvasAspect * 100) / 2, top: 0, width: sourceAspect / canvasAspect * 100, height: 100 };
  else videoFrame = { left: 0, top: (100 - canvasAspect / sourceAspect * 100) / 2, width: 100, height: canvasAspect / sourceAspect * 100 };
  function mapPoint(x: number, y: number) {
    if (!project) return { left: 50, top: 50 };
    const normalizedX = (x / project.width - edit.cropLeft) / cropWidth;
    const normalizedY = (y / project.height - edit.cropTop) / cropHeight;
    return { left: videoFrame.left + normalizedX * videoFrame.width, top: videoFrame.top + normalizedY * videoFrame.height };
  }

  const pointerPoint = currentPointer ? mapPoint(currentPointer.x, currentPointer.y) : null;
  const focusPoint = zoomPreview.click ? mapPoint(zoomPreview.click.x, zoomPreview.click.y) : { left: 50, top: 50 };
  const clickPoint = lastClick ? mapPoint(lastClick.x, lastClick.y) : null;
  const clickProgress = lastClick ? Math.max(0, Math.min(1, (sourceTime - lastClick.t) / 0.72)) : 0;
  const previewStyle = { background: `linear-gradient(145deg, ${edit.backgroundA}, ${edit.backgroundB})`, padding: `${Math.round(edit.padding * 100)}%`, aspectRatio: `${edit.outputWidth} / ${edit.outputHeight}`, width: `min(100%, calc((100vh - 408px) * ${edit.outputWidth / edit.outputHeight}))` };
  const videoFrameStyle = { left: `${videoFrame.left}%`, top: `${videoFrame.top}%`, width: `${videoFrame.width}%`, height: `${videoFrame.height}%` };
  const videoCropStyle = { left: `${-edit.cropLeft / cropWidth * 100}%`, top: `${-edit.cropTop / cropHeight * 100}%`, width: `${100 / cropWidth}%`, height: `${100 / cropHeight}%`, objectFit: "fill" as const };
  const subtitleFontScale = edit.subtitleStyle === "youtube" ? 0.68 : edit.subtitleStyle === "lowerThird" ? 0.52 : 0.58;
  const subtitleFont = subtitleFontChoices.find((choice) => choice.value === edit.subtitleFont) ?? subtitleFontChoices[0];
  const subtitlePreviewStyle = {
    fontSize: `${Math.max(14, Math.min(42, edit.subtitleSize * subtitleFontScale))}px`,
    fontFamily: subtitleFont.family,
    fontWeight: subtitleFont.weight,
    textAlign: edit.subtitleAlignment,
    color: edit.subtitleColor,
    backgroundColor: hexRgba(edit.subtitleBackgroundColor, edit.subtitleBackgroundOpacity),
    WebkitTextStroke: `${Math.max(0, edit.subtitleOutlineWidth * 0.5)}px ${edit.subtitleOutlineColor}`,
    paintOrder: "stroke fill",
    "--subtitle-accent": edit.subtitleAccentColor,
  } as React.CSSProperties;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-block"><div className="brand-mark"><img src={appIcon} alt="" /></div><div><strong>흙캡 <small className="app-version">v{currentVersion || "0.4.6"}</small></strong><span>교육·시연 영상용 캡처기 · © 2026 onpremisehuman</span></div></div>
        <div className="project-head"><input value={projectName} disabled={!project} aria-label="프로젝트 이름" onChange={(event) => { setProjectName(event.target.value); setDirty(true); setAutosaveState("저장하지 않은 변경"); }} /><span className={dirty ? "save-state dirty" : "save-state"}>{autosaveState}</span></div>
        <div className="record-controls">
          <button className={`update-button ${availableUpdate ? "available" : ""}`} onClick={() => availableUpdate ? setUpdateOpen(true) : void checkForAppUpdate(true)} disabled={phase !== "idle" || rendering || transcribing || updating || updatePhase === "checking"}>{updatePhase === "checking" ? "확인 중…" : availableUpdate ? `업데이트 ${availableUpdate.version}` : "업데이트"}</button>
          <button className="library-button" onClick={() => { setLibraryError(""); setLibraryOpen(true); void refreshLibrary(); }} disabled={phase !== "idle" || rendering || transcribing}>보관함</button>
          <button className="save-button" onClick={() => void persistProject()} disabled={!project || saving || phase !== "idle" || rendering || transcribing || updating}>{saving ? "저장 중…" : dirty ? "프로젝트 저장" : "저장됨"}</button>
          <button className="agent-button" onClick={() => { setAgentHandoffCopied(false); setAgentSubtitleStyle(edit.subtitleStyle); setAgentUseExistingCaptions(edit.subtitles.length > 0); setAgentHandoffOpen(true); }} disabled={!project || saving || phase !== "idle" || rendering || transcribing || updating}>AI에게 맡기기</button>
          {recording ? <button className="record-button stop" onClick={() => void finalizeRecording()} title="F9"><i /> {formatTime(elapsed)} 종료 · F9</button> : <div className="record-split"><button className="record-button" onClick={() => void startRecording()} disabled={phase !== "idle" || rendering || transcribing || saving || updating} title="F9"><i /> {phase === "starting" ? "확인 중…" : "녹화 시작 · F9"}</button><button className="target-button" aria-label="녹화 대상 선택" disabled={phase !== "idle" || rendering || transcribing || saving || updating} onClick={() => { setCapturePickerOpen((value) => !value); if (captureMode === "window") void refreshWindows(); void refreshAudioDevices(); }}>{captureLabel(captureMode)} ▾</button></div>}
          <button className={`render-button ${rendering ? "stop" : ""}`} onClick={() => rendering ? void cancelRender() : void render()} disabled={!project || phase !== "idle" || saving || updating || transcribing || (rendering && renderCancelRequestedRef.current)}>{rendering ? renderCancelRequestedRef.current ? "중지 중…" : `내보내기 중지 ${Math.round(renderProgress?.percent ?? 0)}%` : "MP4 내보내기"}</button>
        </div>
        {rendering && <div className="render-progress" role="progressbar" aria-label="영상 렌더링 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(renderProgress?.percent ?? 0)}><i style={{ width: `${renderProgress?.percent ?? 0}%` }} /><span>{renderProgress?.status === "preparing" || renderProgress?.status === "queued" ? "렌더 준비 중" : `영상 렌더링 ${Math.round(renderProgress?.percent ?? 0)}%`}{renderProgress?.totalFrames ? ` · ${renderProgress.currentFrame.toLocaleString()} / ${renderProgress.totalFrames.toLocaleString()} 프레임` : ""}</span></div>}
        {capturePickerOpen && <CapturePicker projectName={recordingProjectName} setProjectName={setRecordingProjectName} mode={captureMode} setMode={setCaptureMode} region={region} windows={captureWindows} selectedWindowHandle={selectedWindowHandle} selectedScreen={selectedScreen} setSelectedWindowHandle={setSelectedWindowHandle} openSelector={openCaptureSelector} refreshWindows={refreshWindows} audioDevices={audioDevices} selectedAudioDevice={selectedAudioDevice} setSelectedAudioDevice={(value) => { setSelectedAudioDevice(value); window.localStorage.setItem("heukcap-microphone", value); }} refreshAudioDevices={refreshAudioDevices} />}
      </header>

      <section className={`workspace ${shortcutHelpOpen && shortcutPanelPinned ? "shortcut-pinned" : ""}`}>
        <nav className="toolrail" aria-label="편집 도구"><button className={activePanel === "style" ? "active" : ""} onClick={() => setActivePanel("style")}><b>◇</b><span>스타일</span></button><button className={activePanel === "motion" ? "active" : ""} onClick={() => setActivePanel("motion")}><b>⌁</b><span>움직임</span></button><button className={activePanel === "caption" ? "active" : ""} onClick={() => setActivePanel("caption")}><b>T</b><span>자막</span></button><button className={activePanel === "audio" ? "active" : ""} onClick={() => setActivePanel("audio")}><b>◉</b><span>음성</span></button><button className={activePanel === "cut" ? "active" : ""} onClick={() => setActivePanel("cut")}><b>✂</b><span>시퀀스</span></button></nav>
        <section className="stage-column">
          <div className="stage" style={previewStyle}>
            {mediaUrl ? <div className="preview-media" style={{ borderRadius: edit.cornerRadius, boxShadow: `0 ${Math.round(edit.shadowBlur / 2)}px ${edit.shadowBlur}px rgba(16,32,51,${edit.shadowOpacity})` }}><div className="preview-camera" style={{ transform: `scale(${zoomPreview.zoom})`, transformOrigin: `${focusPoint.left}% ${focusPoint.top}%` }}><div className="preview-video-frame" style={videoFrameStyle}><video ref={videoRef} src={mediaUrl} onPlay={() => { setIsPlaying(true); startPlaybackTicker(); }} onPause={() => { stopPlaybackTicker(); syncPlaybackFrame(); recoverWantedPlayback(); }} onEnded={() => { syncPlaybackFrame(true); recoverWantedPlayback(); }} onSeeked={() => syncPlaybackFrame()} style={videoCropStyle} /></div>{pointerPoint && currentPointer?.visible !== false && <span className={`preview-cursor ${edit.cursorStyle}`} style={{ left: `${pointerPoint.left}%`, top: `${pointerPoint.top}%`, color: edit.cursorColor, fontSize: `${28 * edit.cursorScale}px`, transform: `translate(-8%, -8%) scale(${1 / zoomPreview.zoom})` }}><CursorGlyph style={edit.cursorStyle} /></span>}{clickPoint && edit.clickStyle !== "none" && <span className={`preview-click ${edit.clickStyle}`} style={{ left: `${clickPoint.left}%`, top: `${clickPoint.top}%`, color: edit.clickColor, opacity: 1 - clickProgress, width: `${(24 + clickProgress * 58) * edit.clickSize}px`, height: `${(24 + clickProgress * 58) * edit.clickSize}px`, transform: `translate(-50%, -50%) scale(${1 / zoomPreview.zoom})` }} />}</div>{activeSubtitle?.text.trim() && <div className={`preview-subtitle ${edit.subtitleStyle} ${edit.subtitlePosition}`} style={subtitlePreviewStyle}>{subtitleParts(activeSubtitle.text)}</div>}</div> : <div className="empty-stage"><div className="cursor-demo accent"><CursorGlyph style="accent" /></div><button onClick={() => setCapturePickerOpen(true)}>녹화 대상 고르기</button></div>}
          </div>
          <div className="stage-meta"><span>{project ? `${project.width}×${project.height} 원본 → ${edit.outputWidth}×${edit.outputHeight} · 최종 ${edit.exportSpeed}× (${formatTime(finalDuration)}) · ${project.hasAudio ? "음성 포함" : "음성 없음"}` : `${captureLabel(captureMode)} · 30fps · ${selectedAudioDevice ? "마이크" : "음성 없음"}`}</span><span className="status-dot" /><p>{status}</p>{project && <button onClick={() => void reveal(project.projectDir)}>원본 위치</button>}{packagePath && <button onClick={() => void reveal(packagePath)}>.heukcap 보기</button>}{lastOutput && <button onClick={() => void reveal(lastOutput)}>MP4 보기</button>}</div>
        </section>
        <aside className="inspector"><Inspector activePanel={activePanel} edit={edit} project={project} currentTime={currentTime} duration={duration} clips={clips} selectedClipId={selectedClipId} selectedSubtitleId={selectedSubtitleId} selectedZoomCount={selectedZooms.length} patchEdit={patchEdit} applyCanvasPreset={applyCanvasPreset} applySubtitlePreset={applySubtitlePreset} fitCanvasToSource={fitCanvasToSource} resetCrop={resetCrop} restoreDeletedZooms={restoreDeletedZooms} deleteSelectedZooms={deleteSelectedZooms} addSubtitle={addSubtitle} splitClip={splitClip} trimSelected={trimSelected} deleteSelectedClip={deleteSelectedClip} setSelectedClipId={setSelectedClipId} setSelectedSubtitleId={setSelectedSubtitleId} seek={seek} audioDevices={audioDevices} selectedAudioDevice={selectedAudioDevice} setSelectedAudioDevice={(value) => { setSelectedAudioDevice(value); window.localStorage.setItem("heukcap-microphone", value); }} refreshAudioDevices={refreshAudioDevices} transcriptionProgress={transcriptionProgress} transcribing={transcribing} createLocalCaptions={createLocalCaptions} cancelTranscription={cancelTranscription} transcriptionBlocked={phase !== "idle" || rendering || saving || updating} /></aside>
        {shortcutHelpOpen && <ShortcutHelpPanel pinned={shortcutPanelPinned} setPinned={setShortcutPanelPinned} close={() => setShortcutHelpOpen(false)} />}
      </section>

      <section className="timeline"><div className="transport">
        <div className="transport-controls">
          <button aria-label="10초 뒤로" title="10초 뒤로" onClick={() => movePlayhead(-10)} disabled={!project}>−10</button>
          <button aria-label="이전 프레임" title="이전 프레임 (←)" onClick={() => movePlayhead(-1 / Math.max(1, project?.fps || 30))} disabled={!project}>‹|</button>
          <button className="play-toggle" aria-label={previewPlaying ? "일시정지" : "재생"} title="재생/일시정지 (Space)" onClick={() => void togglePlayback()} disabled={!project}>{previewPlaying ? "Ⅱ" : "▶"}</button>
          <button aria-label="다음 프레임" title="다음 프레임 (→)" onClick={() => movePlayhead(1 / Math.max(1, project?.fps || 30))} disabled={!project}>|›</button>
          <button aria-label="10초 앞으로" title="10초 앞으로" onClick={() => movePlayhead(10)} disabled={!project}>+10</button>
        </div>
        <div className="transport-time"><b>{formatTime(currentTime)}</b><span>/ {formatTime(duration)}</span></div>
        <label className="playback-rate"><span>추가 미리보기 속도</span><select aria-label="재생 속도" value={playbackRate} onChange={(event) => setPlaybackRate(Number(event.target.value))} disabled={!project}>{[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => <option key={rate} value={rate}>{rate}×</option>)}</select></label>
        <div className="timeline-tool-status"><span>{toolLabel}</span><button className={shortcutHelpOpen ? "active" : ""} aria-pressed={shortcutHelpOpen} onClick={() => setShortcutHelpOpen((value) => !value)}>단축키</button></div>
        <small>{clips.length}개 클립 · 줌 {zoomBlocks.length}개 · 클릭 {clickMarkers.length}개<br />Space 재생 · ←/→ 1프레임 · Shift+←/→ 5프레임<br />Ctrl+휠 확대·축소 · Shift+휠 횡스크롤</small>
      </div><div className="tracks">
        <div className="timeline-track-labels" aria-hidden="true"><span>VIDEO</span><span>AUDIO</span><span>CLICK</span><span>ZOOM</span><span>TEXT</span></div>
        <div className="timeline-zoom-controls" aria-label="타임라인 확대 및 축소">
          <button aria-label="타임라인 축소" title="타임라인 축소" onClick={() => setTimelineZoom(timelineZoomLevel - 1)} disabled={timelineZoomLevel === 0}>−</button>
          <input aria-label="타임라인 확대 배율" type="range" min="0" max="10" step="1" value={timelineZoomLevel} onChange={(event) => setTimelineZoom(Number(event.target.value))} />
          <button aria-label="타임라인 확대" title="타임라인 확대" onClick={() => setTimelineZoom(timelineZoomLevel + 1)} disabled={timelineZoomLevel === 10}>+</button>
          <button className="fit" onClick={() => setTimelineZoom(0)} disabled={timelineZoomLevel === 0}>전체</button>
        </div>
        <div className="timeline-scroll" ref={timelineScrollRef} onWheel={handleTimelineWheel} title="Ctrl+휠: 확대·축소 · Shift+휠: 좌우 이동">
          <div className="timeline-canvas" style={{ width: `${timelineScale * 100}%` }} onPointerDown={seekFromTimelinePointer}>
          <div className="timeline-ruler" aria-label="재생 위치" role="slider" aria-valuemin={0} aria-valuemax={Math.max(0.01, duration)} aria-valuenow={Math.min(currentTime, duration)} tabIndex={project ? 0 : -1} onPointerDown={seekFromTimelineRuler} onPointerMove={moveTimelineRuler} onPointerUp={finishTimelineRuler} onPointerCancel={finishTimelineRuler}><span>클릭하거나 드래그해 이동</span></div>
        <div className="timeline-marks" aria-hidden="true">
          <div className="timeline-playhead" style={{ left: `${currentTime / Math.max(0.01, duration) * 100}%` }} />
          {edit.markIn !== null && <i className="in" style={{ left: `${edit.markIn / Math.max(0.01, duration) * 100}%` }}><span>IN</span></i>}
          {edit.markOut !== null && <i className="out" style={{ left: `${edit.markOut / Math.max(0.01, duration) * 100}%` }}><span>OUT</span></i>}
        </div>
        <Track label="VIDEO"><div className={`sequence-lane ${editTool}`} data-edit-tool={editTool}>{clips.map((clip) => <div role="button" tabIndex={0} draggable={editTool === "selection"} key={clip.id} className={`sequence-clip ${selectedClipId === clip.id ? "selected" : ""}`} style={{ width: `${(clip.sourceEnd - clip.sourceStart) / Math.max(0.01, duration) * 100}%` }} onClick={(event) => splitClipFromPointer(event, clip)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { setSelectedClipId(clip.id); setSelectedSubtitleId(""); } }} onDragStart={() => { draggedClipRef.current = clip.id; }} onDragOver={(event) => event.preventDefault()} onDrop={() => reorderClip(clip.id)}><span draggable={false} className="clip-trim-handle left" role="slider" aria-label={`${clip.label} 시작점 조절`} onPointerDown={(event) => beginClipTrim(event, clip, "start")} onPointerMove={moveClipTrim} onPointerUp={finishClipTrim} onPointerCancel={finishClipTrim} /><b>{clip.label}</b><span className="clip-duration">{formatTime(clip.sourceEnd - clip.sourceStart)}</span><span draggable={false} className="clip-trim-handle right" role="slider" aria-label={`${clip.label} 끝점 조절`} onPointerDown={(event) => beginClipTrim(event, clip, "end")} onPointerMove={moveClipTrim} onPointerUp={finishClipTrim} onPointerCancel={finishClipTrim} /></div>)}</div></Track>
        <Track label="AUDIO">{project?.hasAudio ? <button className={`audio-block ${edit.audioMuted ? "muted" : ""}`} onClick={() => setActivePanel("audio")}><span className="audio-segments" aria-hidden="true">{clips.map((clip) => <span key={clip.id} className="audio-segment" style={{ width: `${(clip.sourceEnd - clip.sourceStart) / Math.max(0.01, duration) * 100}%` }}><span className="audio-wave">{audioWavePattern}</span></span>)}</span><b>{edit.audioMuted ? "음소거" : `마이크 ${Math.round(edit.audioGain * 100)}%`}</b></button> : <span className="audio-empty">녹음된 음성 없음</span>}</Track>
        <Track label="CLICK">{clickMarkers.map((marker) => <button key={`${marker.eventIndex}-${marker.occurrence}`} className="click-marker" style={{ left: `${marker.time / Math.max(0.01, duration) * 100}%` }} title={`${formatTime(marker.time)} 클릭`} onClick={() => seek(marker.time)} />)}</Track>
        <Track label="ZOOM"><div className="zoom-lane" aria-label="줌 효과 타임라인" onPointerDown={beginZoomSelection} onPointerMove={moveZoomSelection} onPointerUp={finishZoomSelection} onPointerCancel={finishZoomSelection}>{zoomBlocks.map((marker) => <button key={`${marker.eventIndex}-${marker.occurrence}`} aria-label={`${formatTime(marker.time)} 줌 효과`} aria-pressed={selectedZooms.includes(marker.eventIndex)} className={`zoom-block ${selectedZooms.includes(marker.eventIndex) ? "selected" : ""}`} style={{ left: `${marker.start / Math.max(0.01, duration) * 100}%`, width: `${marker.length / Math.max(0.01, duration) * 100}%` }} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => selectZoom(event, marker.eventIndex, marker.time)}>ZOOM</button>)}{zoomSelectionBox && <span className="zoom-selection-box" style={{ left: `${zoomSelectionBox.left}%`, width: `${zoomSelectionBox.width}%` }} />}{edit.autoZoom && !zoomBlocks.length && <span className="zoom-empty">적용된 줌 없음</span>}</div></Track>
        <Track label="TEXT">{edit.subtitles.map((subtitle) => <button key={subtitle.id} className={`caption-block ${selectedSubtitleId === subtitle.id ? "selected" : ""}`} style={{ left: `${subtitle.start / Math.max(0.01, duration) * 100}%`, width: `${(subtitle.end - subtitle.start) / Math.max(0.01, duration) * 100}%` }} onClick={() => { setSelectedSubtitleId(subtitle.id); setSelectedClipId(""); setSelectedZooms([]); setActivePanel("caption"); seek(subtitle.start); }}><span className="caption-trim-handle left" role="slider" aria-label={`${subtitle.text || "새 자막"} 시작점 조절`} onClick={(event) => event.stopPropagation()} onPointerDown={(event) => beginSubtitleTrim(event, subtitle, "start")} onPointerMove={moveSubtitleTrim} onPointerUp={finishSubtitleTrim} onPointerCancel={finishSubtitleTrim} /><b>{subtitle.text || "새 자막"}</b><span className="caption-trim-handle right" role="slider" aria-label={`${subtitle.text || "새 자막"} 끝점 조절`} onClick={(event) => event.stopPropagation()} onPointerDown={(event) => beginSubtitleTrim(event, subtitle, "end")} onPointerMove={moveSubtitleTrim} onPointerUp={finishSubtitleTrim} onPointerCancel={finishSubtitleTrim} /></button>)}</Track>
          </div>
        </div>
      </div></section>

      {(phase === "countdown" || phase === "starting") && <div className="countdown-overlay"><div className="countdown-card"><span className="countdown-kicker">{captureLabel(captureMode)} 녹화</span><b>{phase === "starting" ? "●" : countdown}</b><h2>{phase === "starting" ? "녹화 신호 확인 중" : "곧 녹화를 시작합니다"}</h2><p>{phase === "starting" ? "첫 화면이 실제로 저장되는 즉시 녹화를 시작합니다." : "카운트다운이 끝나면 녹화 장치를 엽니다."}</p>{phase === "countdown" && <button onClick={cancelCountdown}>취소</button>}</div></div>}
      {libraryOpen && <LibraryModal projects={libraryProjects} opening={libraryOpening} error={libraryError} close={() => setLibraryOpen(false)} openProject={openLibraryProject} reveal={reveal} />}
      {updateOpen && <UpdateModal currentVersion={currentVersion} update={availableUpdate} phase={updatePhase} progress={updateProgress} error={updateError} blocked={phase !== "idle" || rendering || saving} dirty={dirty} close={() => setUpdateOpen(false)} retry={() => void checkForAppUpdate(true)} install={() => void installAppUpdate()} />}
      {agentHandoffOpen && project && <div className="modal-backdrop"><section className="agent-handoff-modal" role="dialog" aria-modal="true" aria-labelledby="agent-handoff-title">
        <span>LOCAL AGENT HANDOFF</span><h2 id="agent-handoff-title">한 번 녹화한 작업을 AI에게 맡기기</h2>
        <p>흙캡 계정이나 API 키를 만들지 않습니다. 프로젝트를 저장한 뒤, 사용 중인 Codex·Claude·Gemini에 붙여넣을 요청문만 복사합니다.</p>
        <div className="agent-task-grid" role="radiogroup" aria-label="AI에게 맡길 작업">
          <button className={agentHandoffKind === "captions" ? "active" : ""} role="radio" aria-checked={agentHandoffKind === "captions"} onClick={() => { setAgentHandoffKind("captions"); setAgentHandoffCopied(false); }}><b>무료 자막</b><span>로컬 전사와 보수적인 음성 노이즈 정리</span></button>
          <button className={agentHandoffKind === "manual" ? "active" : ""} role="radio" aria-checked={agentHandoffKind === "manual"} onClick={() => { setAgentHandoffKind("manual"); setAgentHandoffCopied(false); }}><b>단계별 매뉴얼</b><span>클릭과 화면 변화로 설명서 만들기</span></button>
          <button className={agentHandoffKind === "both" ? "active" : ""} role="radio" aria-checked={agentHandoffKind === "both"} onClick={() => { setAgentHandoffKind("both"); setAgentHandoffCopied(false); }}><b>자막 + 매뉴얼</b><span>음성 정리부터 최종 영상까지 한 번에</span></button>
        </div>
        {agentHandoffKind !== "manual" && edit.subtitles.length > 0 && <section className="agent-caption-source" aria-labelledby="agent-caption-source-title">
          <div><h3 id="agent-caption-source-title">현재 자막 {edit.subtitles.length}개</h3><p>로컬 전사 후 손본 자막이 있으면 AI가 다시 물어보거나 재전사하지 않습니다.</p></div>
          <div className="agent-caption-source-options" role="radiogroup" aria-label="AI 자막 처리 방식">
            <button className={agentUseExistingCaptions ? "active" : ""} role="radio" aria-checked={agentUseExistingCaptions} onClick={() => { setAgentUseExistingCaptions(true); setAgentHandoffCopied(false); }}><b>현재 자막 그대로 사용 <em>추천</em></b><span>편집한 문구·타이밍·스타일을 유지하고 재전사하지 않음</span></button>
            <button className={!agentUseExistingCaptions ? "active" : ""} role="radio" aria-checked={!agentUseExistingCaptions} onClick={() => { setAgentUseExistingCaptions(false); setAgentHandoffCopied(false); }}><b>자막 다시 만들기</b><span>음성을 새로 전사해 현재 자막을 교체</span></button>
          </div>
        </section>}
        {agentHandoffKind !== "manual" && agentUseExistingCaptions && edit.subtitles.length > 0 && <section className="agent-current-caption-style" aria-label="현재 자막 스타일"><b>현재 스타일 사용</b><span>{subtitleChoices.find((choice) => choice.value === edit.subtitleStyle)?.label ?? "둥근 박스"} · {subtitleFontChoices.find((choice) => choice.value === edit.subtitleFont)?.label ?? "맑은 고딕 굵게"} · {edit.subtitleAlignment === "left" ? "왼쪽" : edit.subtitleAlignment === "right" ? "오른쪽" : "가운데"} 정렬</span></section>}
        {agentHandoffKind !== "manual" && (!agentUseExistingCaptions || edit.subtitles.length === 0) && <section className="agent-subtitle-selector" aria-labelledby="agent-subtitle-style-title">
          <div><h3 id="agent-subtitle-style-title">새 자막 스타일 선택</h3><p>새로 전사할 때 사용할 프리셋입니다. 기본 정렬은 가운데입니다.</p></div>
          <div className="preset-grid subtitle-presets agent-subtitle-presets" role="radiogroup" aria-label="에이전트 자막 스타일">
            {subtitleChoices.map((choice) => <button key={choice.value} aria-label={choice.label} className={`preset-option ${agentSubtitleStyle === choice.value ? "active" : ""}`} role="radio" aria-checked={agentSubtitleStyle === choice.value} onClick={() => { setAgentSubtitleStyle(choice.value); setAgentHandoffCopied(false); }}><i className={`subtitle-preset-sample ${choice.value}`}><em>가</em><b>나다</b></i><span>{choice.label}</span><small>{choice.hint}</small></button>)}
          </div>
        </section>}
        <div className="agent-privacy-note"><b>로컬 우선</b><span>원본은 그대로 보존하며 외부 업로드를 요청하지 않습니다.</span></div>
        {agentHandoffCopied && <p className="agent-copy-success" role="status">요청문을 복사했습니다. 에이전트 대화창에 붙여넣으세요.</p>}
        <div className="agent-handoff-actions"><button className="primary" onClick={() => void copyAgentHandoff()} disabled={agentHandoffBusy}>{agentHandoffBusy ? "프로젝트 저장 중…" : agentHandoffCopied ? "요청문 다시 복사" : "요청문 복사"}</button><button onClick={() => packagePath && void reveal(packagePath)} disabled={!packagePath}>.heukcap 위치</button><button onClick={() => setAgentHandoffOpen(false)} disabled={agentHandoffBusy}>닫기</button></div>
        <small>에이전트가 `heukcap-project` 스킬을 지원하면 프로젝트 구조와 처리 원칙을 자동으로 읽습니다.</small>
      </section></div>}
      {exitPromptOpen && <div className="modal-backdrop"><section className="exit-modal"><span>저장하지 않은 작업</span><h2>프로젝트를 저장하고 종료할까요?</h2><p>{recording ? "녹화를 먼저 안전하게 종료합니다. " : ""}원본 영상은 보관함에 남습니다. ‘저장 안 함’은 편집 내용과 .heukcap 패키지를 만들지 않습니다.</p><div><button className="primary" onClick={() => void exitWithChoice(true)}>저장 후 종료</button><button onClick={() => void exitWithChoice(false)}>저장 안 함</button><button onClick={() => setExitPromptOpen(false)}>취소</button></div></section></div>}
    </main>
  );
}

function CapturePicker({ projectName, setProjectName, mode, setMode, region, windows, selectedWindowHandle, selectedScreen, setSelectedWindowHandle, openSelector, refreshWindows, audioDevices, selectedAudioDevice, setSelectedAudioDevice, refreshAudioDevices }: {
  projectName: string;
  setProjectName: (name: string) => void;
  mode: CaptureMode;
  setMode: (mode: CaptureMode) => void;
  region: Region | null;
  windows: CaptureWindow[];
  selectedWindowHandle: number | null;
  selectedScreen: CaptureScreen | null;
  setSelectedWindowHandle: (value: number) => void;
  openSelector: (mode: CaptureMode) => Promise<void>;
  refreshWindows: () => Promise<void>;
  audioDevices: AudioDevice[];
  selectedAudioDevice: string;
  setSelectedAudioDevice: (value: string) => void;
  refreshAudioDevices: () => Promise<void>;
}) {
  const action = mode === "window" || mode === "screen"
    ? "창 또는 모니터 선택"
    : mode === "region"
      ? region ? `${region.width}×${region.height} 영역 다시 지정` : "녹화 영역 지정"
      : "모든 화면 사용";
  const modeButtons: Array<{ mode: CaptureMode; label: string; icon: string }> = [
    { mode: "full", label: "모든 화면", icon: "▣" },
    { mode: "region", label: "영역 지정", icon: "⌗" },
    { mode: "window", label: "특정 창 또는 스크린", icon: "▤" },
  ];
  return (
    <div className="capture-picker">
      <div className="capture-picker-head"><b>새 녹화 설정</b><span>다음 녹화에 적용</span></div>
      <label className="capture-name"><span>프로젝트명</span><input value={projectName} maxLength={80} autoFocus onChange={(event) => setProjectName(event.target.value)} onKeyDown={(event) => event.stopPropagation()} /></label>
      <div className="capture-mode-grid">
        {modeButtons.map((item) => <button key={item.mode} className={mode === item.mode || (item.mode === "window" && mode === "screen") ? "active" : ""} onClick={() => { setMode(item.mode); if (item.mode === "window") void refreshWindows(); }}><i>{item.icon}</i><span>{item.label}</span></button>)}
      </div>
      <button className="picker-action" onClick={() => void openSelector(mode)}>{action}</button>
      {mode === "window" && <div className="window-select-row"><select aria-label="녹화할 창" value={selectedWindowHandle ?? ""} onChange={(event) => setSelectedWindowHandle(Number(event.target.value))}><option value="">창을 선택하세요</option>{windows.map((item) => <option key={item.handle} value={item.handle}>{item.title} · {item.width}×{item.height}</option>)}</select><button className="picker-refresh" onClick={() => void refreshWindows()}>새로고침</button></div>}
      {mode === "screen" && selectedScreen && <div className="selected-screen-note"><b>{selectedScreen.title}</b><span>{selectedScreen.width}×{selectedScreen.height}</span></div>}
      <label className="capture-audio"><span><b>마이크 음성</b><em>{selectedAudioDevice ? "원본과 최종 MP4에 포함" : "음성 없이 녹화"}</em></span><div><select aria-label="녹음할 마이크" value={selectedAudioDevice} onChange={(event) => setSelectedAudioDevice(event.target.value)}><option value="">녹음 안 함</option>{audioDevices.map((device) => <option key={device.name} value={device.name}>{device.name}</option>)}</select><button type="button" className="picker-refresh" onClick={() => void refreshAudioDevices()}>새로고침</button></div></label>
      <div className="capture-storage-note"><b>원본 자동 보관</b><span>화면과 선택한 마이크 음성은 `Videos/흙캡/Projects`에 10초 MKV 조각과 원본으로 남습니다.</span></div>
    </div>
  );
}

type InspectorProps = { activePanel: ActivePanel; edit: EditState; project: ProjectInfo | null; currentTime: number; duration: number; clips: Clip[]; selectedClipId: string; selectedSubtitleId: string; selectedZoomCount: number; patchEdit: <K extends keyof EditState>(key: K, value: EditState[K]) => void; applyCanvasPreset: (preset: CanvasPreset) => void; applySubtitlePreset: (style: SubtitleStyle) => void; fitCanvasToSource: () => void; resetCrop: () => void; restoreDeletedZooms: () => void; deleteSelectedZooms: () => boolean; addSubtitle: () => void; splitClip: () => void; trimSelected: (edge: "start" | "end") => void; deleteSelectedClip: () => void; setSelectedClipId: (id: string) => void; setSelectedSubtitleId: (id: string) => void; seek: (time: number) => void; audioDevices: AudioDevice[]; selectedAudioDevice: string; setSelectedAudioDevice: (value: string) => void; refreshAudioDevices: () => Promise<void>; transcriptionProgress: TranscriptionProgress | null; transcribing: boolean; createLocalCaptions: () => Promise<void>; cancelTranscription: () => Promise<void>; transcriptionBlocked: boolean };
function Inspector(props: InspectorProps) {
  const { activePanel, edit, project, currentTime, clips, selectedClipId, patchEdit } = props;
  if (activePanel === "style") return <><PanelTitle eyebrow="FRAME" title="화면 스타일" description="출력 비율, 원본 크롭과 프레임을 조정합니다." /><label className="select-control"><span><b>출력 화면</b><em>{edit.outputWidth} × {edit.outputHeight}</em></span><select value={edit.canvasPreset} onChange={(event) => props.applyCanvasPreset(event.target.value as CanvasPreset)}><option value="source">원본 화면 비율</option><option value="wide">가로 16:9 · 1920×1080</option><option value="vertical">세로 9:16 · 1080×1920</option><option value="square">정사각형 · 1080×1080</option><option value="classic">클래식 4:3 · 1440×1080</option></select></label><div className="fit-control"><span><b>영상 맞춤</b><em>{edit.videoFit === "contain" ? "전체 표시" : "화면 채우기"}</em></span><div className="segmented"><button className={edit.videoFit === "contain" ? "active" : ""} onClick={() => patchEdit("videoFit", "contain")}>전체 표시</button><button className={edit.videoFit === "cover" ? "active" : ""} onClick={() => patchEdit("videoFit", "cover")}>화면 채우기</button></div></div><button className="wide-action subtle" onClick={props.fitCanvasToSource} disabled={!project}>원본 화면과 딱 맞추기</button><div className="section-label">영상 크롭</div><div className="crop-controls"><Control label="왼쪽" value={`${Math.round(edit.cropLeft * 100)}%`}><input aria-label="영상 왼쪽 크롭" type="range" min="0" max={Math.min(0.45, 0.8 - edit.cropRight)} step="0.01" value={edit.cropLeft} onChange={(event) => patchEdit("cropLeft", Number(event.target.value))} /></Control><Control label="오른쪽" value={`${Math.round(edit.cropRight * 100)}%`}><input aria-label="영상 오른쪽 크롭" type="range" min="0" max={Math.min(0.45, 0.8 - edit.cropLeft)} step="0.01" value={edit.cropRight} onChange={(event) => patchEdit("cropRight", Number(event.target.value))} /></Control><Control label="위쪽" value={`${Math.round(edit.cropTop * 100)}%`}><input aria-label="영상 위쪽 크롭" type="range" min="0" max={Math.min(0.45, 0.8 - edit.cropBottom)} step="0.01" value={edit.cropTop} onChange={(event) => patchEdit("cropTop", Number(event.target.value))} /></Control><Control label="아래쪽" value={`${Math.round(edit.cropBottom * 100)}%`}><input aria-label="영상 아래쪽 크롭" type="range" min="0" max={Math.min(0.45, 0.8 - edit.cropTop)} step="0.01" value={edit.cropBottom} onChange={(event) => patchEdit("cropBottom", Number(event.target.value))} /></Control></div><button className="wide-action subtle" onClick={props.resetCrop} disabled={!edit.cropLeft && !edit.cropRight && !edit.cropTop && !edit.cropBottom}>크롭 초기화</button><Control label="화면 여백" value={`${Math.round(edit.padding * 100)}%`}><input type="range" min="0" max="0.2" step="0.005" value={edit.padding} onChange={(event) => patchEdit("padding", Number(event.target.value))} /></Control><Control label="모서리 라운딩" value={`${edit.cornerRadius}px`}><input type="range" min="0" max="80" value={edit.cornerRadius} onChange={(event) => patchEdit("cornerRadius", Number(event.target.value))} /></Control><Control label="그림자 흐림" value={`${edit.shadowBlur}px`}><input type="range" min="0" max="100" value={edit.shadowBlur} onChange={(event) => patchEdit("shadowBlur", Number(event.target.value))} /></Control><Control label="그림자 농도" value={`${Math.round(edit.shadowOpacity * 100)}%`}><input type="range" min="0" max="0.8" step="0.01" value={edit.shadowOpacity} onChange={(event) => patchEdit("shadowOpacity", Number(event.target.value))} /></Control><div className="color-pair"><label>배경 시작<input type="color" value={edit.backgroundA} onChange={(event) => patchEdit("backgroundA", event.target.value)} /></label><label>배경 끝<input type="color" value={edit.backgroundB} onChange={(event) => patchEdit("backgroundB", event.target.value)} /></label></div></>;
  if (activePanel === "motion") return <>
    <PanelTitle eyebrow="MOTION" title="클릭과 커서" description="편집 미리보기와 결과물에 동일하게 적용됩니다." />
    <label className="toggle-row"><span><b>스마트 자동 줌</b><small>클릭 지점으로 카메라 이동</small></span><input type="checkbox" checked={edit.autoZoom} onChange={(event) => patchEdit("autoZoom", event.target.checked)} /></label>
    <div className="zoom-edit-actions"><button className="danger" onClick={() => props.deleteSelectedZooms()} disabled={!props.selectedZoomCount}>선택한 줌 {props.selectedZoomCount ? `${props.selectedZoomCount}개 ` : ""}삭제</button><button onClick={props.restoreDeletedZooms} disabled={!edit.disabledZooms.length}>삭제한 줌 {edit.disabledZooms.length ? `${edit.disabledZooms.length}개 ` : ""}복원</button></div>
    <div className="info-card">ZOOM 트랙의 빈 공간을 드래그하면 여러 효과를 선택할 수 있습니다. 선택 후 Delete 키로 한꺼번에 삭제합니다.</div>
    <Control label="확대 배율" value={`${edit.zoomLevel.toFixed(2)}×`}><input type="range" min="1.1" max="2.2" step="0.01" value={edit.zoomLevel} onChange={(event) => patchEdit("zoomLevel", Number(event.target.value))} /></Control>
    <div className="section-label">줌 타이밍</div>
    <Control label="진입 속도" value={`${edit.zoomInDuration.toFixed(2)}초`}><input type="range" min="0.15" max="1.2" step="0.05" value={edit.zoomInDuration} onChange={(event) => patchEdit("zoomInDuration", Number(event.target.value))} /></Control>
    <Control label="머무는 시간" value={`${edit.zoomHoldDuration.toFixed(2)}초`}><input type="range" min="0.3" max="3" step="0.05" value={edit.zoomHoldDuration} onChange={(event) => patchEdit("zoomHoldDuration", Number(event.target.value))} /></Control>
    <Control label="복귀 속도" value={`${edit.zoomOutDuration.toFixed(2)}초`}><input type="range" min="0.2" max="1.5" step="0.05" value={edit.zoomOutDuration} onChange={(event) => patchEdit("zoomOutDuration", Number(event.target.value))} /></Control>
    <div className="section-label">커서 스타일</div><div className="preset-grid cursor-presets">{cursorChoices.map((choice) => <button key={choice.value} className={`preset-option ${edit.cursorStyle === choice.value ? "active" : ""}`} onClick={() => patchEdit("cursorStyle", choice.value)}><i className={`cursor-swatch ${choice.value}`} style={choice.value === "accent" || choice.value === "dot" ? { color: edit.cursorColor } : undefined}>{choice.glyph}</i><span>{choice.label}</span></button>)}</div>
    <Control label="커서 크기" value={`${edit.cursorScale.toFixed(2)}×`}><input type="range" min="0.7" max="2" step="0.01" value={edit.cursorScale} onChange={(event) => patchEdit("cursorScale", Number(event.target.value))} /></Control><Control label="커서 시간 보정" value={`${Math.round(edit.cursorTimeOffset * 1000)}ms 늦춤`}><input aria-label="커서 시간 보정" type="range" min="0" max="0.3" step="0.01" value={edit.cursorTimeOffset} onChange={(event) => patchEdit("cursorTimeOffset", Number(event.target.value))} /></Control><label className="single-color">커서 강조색<input type="color" value={edit.cursorColor} onChange={(event) => patchEdit("cursorColor", event.target.value)} /></label>
    <div className="section-label">클릭 애니메이션</div><div className="preset-grid click-presets">{clickChoices.map((choice) => <button key={choice.value} className={`preset-option ${edit.clickStyle === choice.value ? "active" : ""}`} onClick={() => patchEdit("clickStyle", choice.value)}><i className={`click-swatch ${choice.value}`} style={{ color: edit.clickColor }}>{choice.glyph}</i><span>{choice.label}</span></button>)}</div>
    <Control label="클릭 효과 크기" value={`${edit.clickSize.toFixed(2)}×`}><input type="range" min="0.6" max="1.8" step="0.05" value={edit.clickSize} onChange={(event) => patchEdit("clickSize", Number(event.target.value))} /></Control><label className="single-color">클릭 효과색<input type="color" value={edit.clickColor} onChange={(event) => patchEdit("clickColor", event.target.value)} /></label>
  </>;
  if (activePanel === "audio") return <>
    <PanelTitle eyebrow="VOICE & AUDIO" title="마이크와 음성" description="다음 녹화의 마이크를 고르고 녹음된 설명 음성을 조절합니다." />
    <div className={`audio-source-card ${props.selectedAudioDevice ? "active" : "off"}`}><span><i />{props.selectedAudioDevice ? "다음 녹화에 음성 포함" : "다음 녹화는 음성 없음"}</span><b>{props.selectedAudioDevice || "마이크를 선택하지 않았습니다"}</b></div>
    <label className="audio-device-control"><span><b>녹음할 마이크</b><em>다음 녹화부터 적용</em></span><div><select aria-label="음성 패널 녹음할 마이크" value={props.selectedAudioDevice} onChange={(event) => props.setSelectedAudioDevice(event.target.value)}><option value="">녹음 안 함</option>{props.audioDevices.map((device) => <option key={device.name} value={device.name}>{device.name}</option>)}</select><button onClick={() => void props.refreshAudioDevices()}>새로고침</button></div></label>
    <div className="section-label">현재 프로젝트 음성</div>
    {project?.hasAudio ? <><label className="toggle-row"><span><b>음성 음소거</b><small>원본은 지우지 않고 미리보기와 최종 MP4에서만 끕니다.</small></span><input aria-label="음성 음소거" type="checkbox" checked={edit.audioMuted} onChange={(event) => patchEdit("audioMuted", event.target.checked)} /></label><Control label="음성 볼륨" value={edit.audioMuted ? "음소거" : `${Math.round(edit.audioGain * 100)}%`}><input aria-label="음성 볼륨" type="range" min="0" max="1" step="0.01" value={edit.audioGain} disabled={edit.audioMuted} onChange={(event) => patchEdit("audioGain", Number(event.target.value))} /></Control><button className="wide-action subtle" onClick={() => { patchEdit("audioGain", 1); patchEdit("audioMuted", false); }}>원본 볼륨 100%로 복원</button><div className="info-card">볼륨과 음소거는 프로젝트에 저장되며 미리보기와 MP4 내보내기에 동일하게 적용됩니다. 원본 녹음은 그대로 보존됩니다.</div></> : <div className="audio-empty-card"><b>녹음된 음성이 없습니다.</b><span>위에서 마이크를 선택하면 다음 녹화부터 화면과 함께 음성을 저장합니다.</span></div>}
  </>;
  if (activePanel === "caption") return <>
    <PanelTitle eyebrow="CAPTIONS" title="자막" description="스타일을 고른 뒤 색상과 위치를 원하는 만큼 조절할 수 있습니다." />
    <section className="local-caption-card">
      <div><b>로컬 한국어 자막</b><span>{!project?.hasAudio ? "녹음된 음성이 있어야 사용할 수 있습니다." : props.transcriptionProgress?.modelInstalled ? "인터넷 업로드 없이 이 PC에서 음성을 한 번 전사합니다." : "처음 한 번만 한국어 모델 181MB를 내려받습니다."}</span></div>
      {props.transcribing && <div className="local-caption-progress" role="progressbar" aria-label="로컬 자막 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(props.transcriptionProgress?.percent ?? 0)}><i style={{ width: `${props.transcriptionProgress?.percent ?? 0}%` }} /><span>{props.transcriptionProgress?.message || "로컬 자막 준비 중…"}</span></div>}
      <button className={props.transcribing ? "stop" : ""} onClick={() => props.transcribing ? void props.cancelTranscription() : void props.createLocalCaptions()} disabled={!project?.hasAudio || props.transcriptionBlocked}>{props.transcribing ? "자막 만들기 중지" : props.transcriptionProgress?.modelInstalled ? "로컬 자막 만들기" : "모델 내려받고 자막 만들기"}</button>
      <small>반복·짧은 말·추임새를 요약하지 않습니다. 인식이 어려운 구간은 직접 고칠 수 있습니다.</small>
    </section>
    <button className="wide-action" onClick={props.addSubtitle} disabled={!project}>+ {formatTime(currentTime)}에 자막 추가</button>
    <div className="section-label">자막 스타일</div>
    <div className="preset-grid subtitle-presets">{subtitleChoices.map((choice) => <button key={choice.value} aria-label={choice.label} className={`preset-option ${edit.subtitleStyle === choice.value ? "active" : ""}`} onClick={() => props.applySubtitlePreset(choice.value)}><i className={`subtitle-preset-sample ${choice.value}`}><em>가</em><b>나다</b></i><span>{choice.label}</span><small>{choice.hint}</small></button>)}</div>
    <label className="select-control subtitle-font-control"><span><b>자막 폰트</b><em>{subtitleFontChoices.find((choice) => choice.value === edit.subtitleFont)?.label ?? "맑은 고딕 굵게"}</em></span><select aria-label="자막 폰트" value={edit.subtitleFont} onChange={(event) => patchEdit("subtitleFont", event.target.value as SubtitleFont)}>{subtitleFontChoices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>
    <div className="section-label">가로 정렬</div>
    <div className="segmented subtitle-alignment">{(["left", "center", "right"] as SubtitleAlignment[]).map((alignment) => <button key={alignment} className={edit.subtitleAlignment === alignment ? "active" : ""} onClick={() => patchEdit("subtitleAlignment", alignment)}>{alignment === "left" ? "왼쪽" : alignment === "center" ? "가운데" : "오른쪽"}</button>)}</div>
    <div className="section-label">표시 위치</div>
    <div className="segmented subtitle-position">{(["top", "center", "bottom"] as SubtitlePosition[]).map((position) => <button key={position} className={edit.subtitlePosition === position ? "active" : ""} onClick={() => patchEdit("subtitlePosition", position)}>{position === "top" ? "위" : position === "center" ? "가운데" : "아래"}</button>)}</div>
    <Control label="자막 크기" value={`${edit.subtitleSize}px`}><input type="range" min="24" max="72" value={edit.subtitleSize} onChange={(event) => patchEdit("subtitleSize", Number(event.target.value))} /></Control>
    <Control label="배경 투명도" value={`${Math.round(edit.subtitleBackgroundOpacity * 100)}%`}><input type="range" min="0" max="1" step="0.01" value={edit.subtitleBackgroundOpacity} onChange={(event) => patchEdit("subtitleBackgroundOpacity", Number(event.target.value))} /></Control>
    <Control label="외곽선 두께" value={`${edit.subtitleOutlineWidth}px`}><input type="range" min="0" max="6" step="1" value={edit.subtitleOutlineWidth} onChange={(event) => patchEdit("subtitleOutlineWidth", Number(event.target.value))} /></Control>
    <div className="subtitle-color-grid"><label>글자<input aria-label="자막 글자색" type="color" value={edit.subtitleColor} onChange={(event) => patchEdit("subtitleColor", event.target.value)} /></label><label>강조<input aria-label="자막 강조색" type="color" value={edit.subtitleAccentColor} onChange={(event) => patchEdit("subtitleAccentColor", event.target.value)} /></label><label>배경<input aria-label="자막 배경색" type="color" value={edit.subtitleBackgroundColor} onChange={(event) => patchEdit("subtitleBackgroundColor", event.target.value)} /></label><label>외곽선<input aria-label="자막 외곽선색" type="color" value={edit.subtitleOutlineColor} onChange={(event) => patchEdit("subtitleOutlineColor", event.target.value)} /></label></div>
    <div className="caption-markup-hint"><b>부분 강조</b><span><code>**중요 단어**</code>처럼 감싸면 강조색으로 표시됩니다.</span></div>
    <div className="item-list">{edit.subtitles.map((subtitle) => <div data-subtitle-id={subtitle.id} className={`edit-item ${props.selectedSubtitleId === subtitle.id ? "selected" : ""}`} key={subtitle.id} onClick={() => { props.setSelectedSubtitleId(subtitle.id); props.setSelectedClipId(""); }}><textarea aria-label="자막 내용" autoFocus={props.selectedSubtitleId === subtitle.id} placeholder="자막을 입력하세요" value={subtitle.text} onFocus={() => { props.setSelectedSubtitleId(subtitle.id); props.setSelectedClipId(""); }} onChange={(event) => patchEdit("subtitles", edit.subtitles.map((item) => item.id === subtitle.id ? { ...item, text: event.target.value } : item))} /><div className="caption-quick-actions"><button onClick={() => { props.setSelectedSubtitleId(subtitle.id); props.seek(subtitle.start); }}>▶ 시작으로 이동</button><button onClick={() => patchEdit("subtitles", edit.subtitles.map((item) => item.id === subtitle.id ? { ...item, start: Math.max(0, Math.min(currentTime, item.end - 0.1)) } : item))}>시작 = 현재</button><button onClick={() => patchEdit("subtitles", edit.subtitles.map((item) => item.id === subtitle.id ? { ...item, end: Math.min(props.duration, Math.max(currentTime, item.start + 0.1)) } : item))}>끝 = 현재</button></div><TimeFields start={subtitle.start} end={subtitle.end} onChange={(start, end) => { const safeStart = Math.max(0, Math.min(start, props.duration - 0.1)); const safeEnd = Math.min(props.duration, Math.max(end, safeStart + 0.1)); patchEdit("subtitles", edit.subtitles.map((item) => item.id === subtitle.id ? { ...item, start: safeStart, end: safeEnd } : item)); }} /><button className="remove" onClick={() => { patchEdit("subtitles", edit.subtitles.filter((item) => item.id !== subtitle.id)); if (props.selectedSubtitleId === subtitle.id) props.setSelectedSubtitleId(""); }}>삭제</button></div>)}{!edit.subtitles.length && <div className="empty-list">아직 자막이 없습니다.</div>}</div>
  </>;
  return <>
    <PanelTitle eyebrow="SEQUENCE" title="클립 편집" description="재생헤드에서 자르거나 클립 양끝 손잡이를 직접 당겨 조절합니다." />
    <label className="select-control export-speed-control">
      <span><b>최종 영상 속도</b><em>{formatTime(props.duration / edit.exportSpeed)} 결과물</em></span>
      <select aria-label="최종 영상 속도" value={edit.exportSpeed} onChange={(event) => patchEdit("exportSpeed", Number(event.target.value))} disabled={!project}>
        {[1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4].map((rate) => <option key={rate} value={rate}>{rate}× · 영상·음성·자막 함께</option>)}
      </select>
      <small>미리보기와 MP4에 적용되며, 배속만큼 최종 영상 길이가 짧아집니다.</small>
    </label>
    <div className="sequence-actions"><button onClick={props.splitClip} disabled={!project}>재생헤드에서 분할</button><button onClick={() => props.trimSelected("start")} disabled={!selectedClipId}>앞부분을 여기까지 자르기</button><button onClick={() => props.trimSelected("end")} disabled={!selectedClipId}>뒷부분을 여기부터 자르기</button><button className="danger" onClick={props.deleteSelectedClip} disabled={clips.length <= 1}>선택 클립 삭제</button></div>
    <div className="info-card">클립 가운데를 드래그하면 순서를 바꾸고, 양끝의 연두색 손잡이를 당기면 시작점과 끝점을 바로 조절할 수 있습니다.</div>
    <div className="clip-list">{clips.map((clip, index) => <button key={clip.id} className={selectedClipId === clip.id ? "active" : ""} onClick={() => { props.setSelectedClipId(clip.id); props.setSelectedSubtitleId(""); props.seek(clips.slice(0, index).reduce((sum, item) => sum + item.sourceEnd - item.sourceStart, 0)); }}><b>{index + 1}. {clip.label}</b><span>{formatTime(clip.sourceEnd - clip.sourceStart)}</span></button>)}</div>
  </>;
}

function LibraryModal({ projects, opening, error, close, openProject, reveal }: { projects: ProjectSummary[]; opening: string; error: string; close: () => void; openProject: (item: ProjectSummary) => Promise<void>; reveal: (path: string) => Promise<void> }) {
  const sorted = [...projects].sort((left, right) => Number(Boolean(left.failed || left.inProgress)) - Number(Boolean(right.failed || right.inProgress)) || right.updatedAt.localeCompare(left.updatedAt));
  return <div className="modal-backdrop"><section className="library-modal"><header><div><span>LIBRARY</span><h2>흙캡 프로젝트 보관함</h2><p>열 수 있는 프로젝트를 먼저 표시합니다. 원본이 없는 실패 기록은 아래쪽에서 로그를 확인할 수 있습니다.</p></div><button onClick={close} disabled={Boolean(opening)}>닫기</button></header>
    {error && <div className="library-error" role="alert">{error}</div>}
    <div className="library-grid">{sorted.map((item) => {
      const unavailable = Boolean(item.failed || item.inProgress);
      return <article key={item.projectDir} className={unavailable ? "unavailable" : ""}><div className="library-thumb"><i>●</i><span>{item.width}×{item.height}</span></div><div><span className={item.saved ? "library-badge saved" : "library-badge"}>{item.failed ? "녹화 실패 · 원본 없음" : item.inProgress ? "중단 복구 대기" : item.recovered ? "중단 녹화 복구됨" : item.saved ? "프로젝트 저장됨" : "원본만 보관"}</span><h3>{item.name}</h3><p>{formatTime(item.duration)} · 클릭 {item.clicks}개 · {item.hasAudio ? "음성 포함" : "음성 없음"} · {captureLabel(item.captureMode)}</p><div className="library-actions">{unavailable
        ? <button onClick={() => void reveal(item.projectDir)}>{item.failed ? "오류 폴더" : "복구 폴더"}</button>
        : <button onClick={() => void openProject(item)} disabled={Boolean(opening)}>{opening === item.projectDir ? "여는 중…" : "열기"}</button>}
        {!unavailable && <button onClick={() => void reveal(item.projectDir)} disabled={Boolean(opening)}>폴더</button>}{item.packagePath && <button onClick={() => void reveal(item.packagePath!)} disabled={Boolean(opening)}>.heukcap</button>}</div></div></article>;
    })}{!projects.length && <div className="library-empty">아직 녹화 프로젝트가 없습니다.</div>}</div></section></div>;
}
function UpdateModal({ currentVersion, update, phase, progress, error, blocked, dirty, close, retry, install }: { currentVersion: string; update: Update | null; phase: UpdatePhase; progress: number; error: string; blocked: boolean; dirty: boolean; close: () => void; retry: () => void; install: () => void }) {
  const busy = phase === "checking" || phase === "downloading" || phase === "installing";
  return <div className="modal-backdrop"><section className="update-modal" role="dialog" aria-modal="true" aria-labelledby="update-title">
    <span>APP UPDATE</span>
    <h2 id="update-title">{phase === "current" ? "최신 버전입니다" : phase === "available" ? `흙캡 ${update?.version} 업데이트` : phase === "error" ? "업데이트 확인 필요" : phase === "installing" ? "설치 프로그램 시작 중" : phase === "downloading" ? "업데이트 다운로드 중" : "새 버전 확인 중"}</h2>
    <p className="update-version">현재 {currentVersion || "확인 중"}{update ? <><i>→</i>새 버전 {update.version}</> : null}</p>
    {phase === "checking" && <p className="update-message">GitHub 릴리스에서 서명된 최신 버전을 확인하고 있습니다.</p>}
    {phase === "current" && <p className="update-message">설치된 흙캡이 공개된 최신 버전과 같습니다.</p>}
    {update?.body && (phase === "available" || phase === "downloading" || phase === "installing") && <div className="update-notes"><b>업데이트 내용</b><p>{update.body}</p></div>}
    {error && <div className="update-error" role="alert">{error}</div>}
    {(phase === "downloading" || phase === "installing") && <div className="update-download" role="progressbar" aria-label="업데이트 다운로드 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}><div><i style={{ width: `${progress}%` }} /></div><span>{phase === "installing" ? "다운로드 완료 · 설치 프로그램 확인 중" : progress > 0 ? `${Math.round(progress)}% 내려받음` : "다운로드 준비 중"}</span></div>}
    {phase === "available" && blocked && <p className="update-warning">녹화·렌더링·저장이 끝난 뒤 설치할 수 있습니다.</p>}
    {phase === "available" && dirty && !blocked && <p className="update-warning">저장하지 않은 편집 내용은 먼저 프로젝트로 저장한 뒤 설치합니다.</p>}
    <div className="update-actions">
      {phase === "available" && <button className="primary" onClick={install} disabled={blocked}>{dirty ? "저장 후 업데이트" : "업데이트 설치"}</button>}
      {phase === "error" && <button className="primary" onClick={retry}>다시 확인</button>}
      <button onClick={close} disabled={busy}>{phase === "current" ? "확인" : "나중에"}</button>
    </div>
    <small>업데이트 파일은 Tauri 서명으로 검증한 뒤 설치합니다.</small>
  </section></div>;
}
function ShortcutHelpPanel({ pinned, setPinned, close }: { pinned: boolean; setPinned: (value: boolean) => void; close: () => void }) {
  const groups = [
    { title: "녹화", shortcuts: [["F9", "녹화 시작 / 종료"]] },
    { title: "재생과 이동", shortcuts: [["Space", "재생 / 정지"], ["J · K · L", "역재생 · 정지 · 정방향(반복 입력 시 가속)"], ["← / →", "1프레임 이동"], ["Shift + ← / →", "5프레임 이동"], ["↑ / ↓", "이전 / 다음 편집점"], ["Home / End", "시퀀스 처음 / 끝"]] },
    { title: "클립 편집", shortcuts: [["V", "선택 도구"], ["C", "자르기 도구"], ["Shift + T", "트림 도구"], ["Ctrl + K", "재생헤드에서 분할"], ["Q / W", "앞 / 뒤를 재생헤드까지 리플 트림"], ["Delete", "선택 클립·자막·줌 효과 삭제"], ["Ctrl + C / X / V", "복사 / 잘라내기 / 붙여넣기"]] },
    { title: "자막과 범위", shortcuts: [["T", "자막 패널 열기"], ["Ctrl + Enter", "입력 중에도 현재 위치에 새 자막"], ["Ctrl + T", "현재 위치에 새 자막"], ["Ctrl + Alt + C", "현재 위치에 새 자막"], ["I / O", "IN / OUT 지정"], ["Ctrl + Shift + I / O", "IN / OUT 각각 지우기"], ["Ctrl + Shift + X", "IN / OUT 모두 지우기"]] },
    { title: "프로젝트", shortcuts: [["Ctrl + S", "프로젝트 저장"], ["Ctrl + M", "MP4 내보내기"], ["Ctrl + Z", "실행 취소"], ["Ctrl + Shift + Z", "다시 실행"], ["Ctrl + Alt + K", "이 단축키 창 열기"]] },
  ];
  return <aside className={`shortcut-side-panel ${pinned ? "pinned" : "floating"}`} aria-label="Premiere 기본 단축키">
    <header><div><span>KEYBOARD SHORTCUTS</span><h2>Premiere 기본 단축키</h2><p>패널을 열어둔 채 편집할 수 있습니다.</p></div><div className="shortcut-panel-actions"><button className={pinned ? "active" : ""} aria-pressed={pinned} onClick={() => setPinned(!pinned)}>{pinned ? "고정됨" : "고정"}</button><button onClick={close}>닫기</button></div></header>
    <div className="shortcut-panel-scroll"><div className="shortcut-groups">{groups.map((group) => <section key={group.title}><h3>{group.title}</h3><div>{group.shortcuts.map(([keys, action]) => <p key={keys}><kbd>{keys}</kbd><span>{action}</span></p>)}</div></section>)}</div>
      <small>자막 입력 중에는 Ctrl + Enter만 새 자막 생성으로 작동합니다. 고정하지 않은 패널은 Esc로 닫을 수 있습니다.</small>
    </div>
  </aside>;
}
function PanelTitle({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) { return <div className="panel-title"><span>{eyebrow}</span><h2>{title}</h2><p>{description}</p></div>; }
function Control({ label, value, children }: { label: string; value: string; children: React.ReactNode }) { return <label className="control"><span><b>{label}</b><em>{value}</em></span>{children}</label>; }
function TimeFields({ start, end, onChange }: { start: number; end: number; onChange: (start: number, end: number) => void }) { return <div className="time-fields"><label>시작<input type="number" step="0.1" value={start.toFixed(1)} onChange={(event) => onChange(Number(event.target.value), end)} /></label><label>끝<input type="number" step="0.1" value={end.toFixed(1)} onChange={(event) => onChange(start, Number(event.target.value))} /></label></div>; }
function Track({ label, children }: { label: string; children: React.ReactNode }) { return <div className="track"><span>{label}</span><div className="track-lane">{children}</div></div>; }

export function RecorderIndicator() {
  const [elapsed, setElapsed] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [verified, setVerified] = useState(false);
  const [failed, setFailed] = useState(false);
  const hiddenForInactiveRef = useRef(false);
  const [microphoneDevice, setMicrophoneDevice] = useState(() => window.localStorage.getItem("heukcap-microphone") ?? "");
  useEffect(() => {
    const update = async () => {
      try {
        const next = await invoke<RecordingStatus>("recording_status");
        setMicrophoneDevice(window.localStorage.getItem("heukcap-microphone") ?? "");
        setElapsed(next.elapsed);
        setVerified(next.verified);
        setFailed(Boolean(next.error));
        if (!next.active) {
          setStopping(false);
          if (!hiddenForInactiveRef.current) {
            hiddenForInactiveRef.current = true;
            await getCurrentWindow().hide();
          }
          return;
        }
        hiddenForInactiveRef.current = false;
        if (next.stopRequested) setStopping(true);
      } catch { /* The main window reports recorder failures. */ }
    };
    void update();
    const timer = window.setInterval(() => void update(), 200);
    return () => window.clearInterval(timer);
  }, []);
  async function stop() {
    if (stopping) return;
    setStopping(true);
    try { await invoke("request_stop_recording"); } catch { setStopping(false); }
  }
  const label = failed ? "저장 중단 감지" : stopping ? "종료 중" : verified ? "녹화 · 저장 확인" : "저장 확인 중";
  return <main className={`recording-indicator ${verified ? "verified" : "checking"}`} aria-live="polite" onPointerDown={(event) => { if (!(event.target as Element).closest("button")) void getCurrentWindow().startDragging(); }}><span className="recording-state"><span className="recording-live"><i /> {label}</span><small title={microphoneDevice}>{microphoneDevice ? "● 음성 녹음 중" : "마이크 꺼짐"}</small></span><b>{formatTime(elapsed)}</b><button onClick={() => void stop()} disabled={stopping || failed}>{stopping ? "종료 중" : "종료"}</button></main>;
}

export default App;
