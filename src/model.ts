export type Cut = { id: string; start: number; end: number };
export type Subtitle = { id: string; start: number; end: number; text: string };
export type Clip = { id: string; sourceStart: number; sourceEnd: number; label: string };
export type CanvasPreset = "source" | "wide" | "vertical" | "square" | "classic";
export type VideoFit = "contain" | "cover";
export type CursorStyle = "clean" | "dark" | "accent" | "dot";
export type ClickStyle = "ripple" | "glow" | "dot" | "spark" | "none";
export type SubtitleStyle = "outline" | "box" | "highlight" | "youtube" | "lowerThird" | "bubble";
export type SubtitlePosition = "top" | "center" | "bottom";
export type SubtitleAlignment = "left" | "center" | "right";
export type SubtitleFont = "malgunBold" | "malgun" | "gulim" | "batang" | "gungsuh";
export type CaptureMode = "full" | "region" | "window" | "screen";

export type PointerSample = { t: number; x: number; y: number; visible: boolean };
export type ClickEvent = { t: number; x: number; y: number; button: string };

export type ProjectInfo = {
  projectDir: string;
  mediaPath: string;
  duration: number;
  width: number;
  height: number;
  fps?: number;
  pointerSamples: number;
  clicks: number;
  captureMode?: CaptureMode;
  hasAudio?: boolean;
};

export type LoadedProject = {
  project: ProjectInfo;
  name: string;
  createdAt: string;
  updatedAt: string;
  packagePath?: string;
  saved: boolean;
  recoveredAutosave: boolean;
  edit: Partial<EditState>;
  pointers: PointerSample[];
  clickEvents: ClickEvent[];
};

export type ProjectSummary = {
  projectDir: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  duration: number;
  width: number;
  height: number;
  captureMode: CaptureMode;
  hasAudio?: boolean;
  clicks: number;
  saved: boolean;
  inProgress?: boolean;
  recovered?: boolean;
  failed?: boolean;
  packagePath?: string;
};

export type CaptureWindow = {
  title: string;
  handle: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CaptureScreen = {
  title: string;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
};

export type AudioDevice = {
  name: string;
};

export type CaptureTarget = {
  mode: CaptureMode;
  title?: string;
  handle?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

export type EditState = {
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
  cursorTimeOffset: number;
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
  disabledZooms: number[];
  cropLeft: number;
  cropRight: number;
  cropTop: number;
  cropBottom: number;
  trimStart: number;
  trimEnd: number;
  cuts: Cut[];
  clips: Clip[];
  subtitles: Subtitle[];
  markIn: number | null;
  markOut: number | null;
  subtitleSize: number;
  subtitleFont: SubtitleFont;
  subtitleAlignment: SubtitleAlignment;
  subtitleStyle: SubtitleStyle;
  subtitlePosition: SubtitlePosition;
  subtitleColor: string;
  subtitleAccentColor: string;
  subtitleBackgroundColor: string;
  subtitleBackgroundOpacity: number;
  subtitleOutlineColor: string;
  subtitleOutlineWidth: number;
  audioGain: number;
  audioMuted: boolean;
  exportSpeed: number;
  zooms: never[];
};

export const initialEdit: EditState = {
  canvasPreset: "source",
  outputWidth: 1920,
  outputHeight: 1080,
  videoFit: "contain",
  padding: 0.075,
  cornerRadius: 28,
  shadowBlur: 42,
  shadowOpacity: 0.42,
  backgroundA: "#102033",
  backgroundB: "#3770bf",
  cursorScale: 1.15,
  cursorTimeOffset: 0,
  cursorStyle: "accent",
  cursorColor: "#cef26d",
  clickStyle: "ripple",
  clickColor: "#8dc2ff",
  clickSize: 1,
  zoomLevel: 1.5,
  zoomInDuration: 0.38,
  zoomHoldDuration: 1.25,
  zoomOutDuration: 0.62,
  autoZoom: true,
  disabledZooms: [],
  cropLeft: 0,
  cropRight: 0,
  cropTop: 0,
  cropBottom: 0,
  trimStart: 0,
  trimEnd: 0,
  cuts: [],
  clips: [],
  subtitles: [],
  markIn: null,
  markOut: null,
  subtitleSize: 42,
  subtitleFont: "malgunBold",
  subtitleAlignment: "center",
  subtitleStyle: "box",
  subtitlePosition: "bottom",
  subtitleColor: "#ffffff",
  subtitleAccentColor: "#cef26d",
  subtitleBackgroundColor: "#102033",
  subtitleBackgroundOpacity: 0.8,
  subtitleOutlineColor: "#000000",
  subtitleOutlineWidth: 0,
  audioGain: 1,
  audioMuted: false,
  exportSpeed: 1,
  zooms: [],
};

export function formatTime(value: number) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

export function id(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function even(value: number) {
  const rounded = Math.max(2, Math.round(value));
  return rounded - (rounded % 2);
}

export function sourceCanvasSize(width: number, height: number) {
  if (!width || !height) return { width: 1920, height: 1080 };
  return width >= height
    ? { width: even(1080 * width / height), height: 1080 }
    : { width: 1080, height: even(1080 * height / width) };
}

export function presetSize(preset: CanvasPreset, project: ProjectInfo | null) {
  if (preset === "source" && project) return sourceCanvasSize(project.width, project.height);
  if (preset === "vertical") return { width: 1080, height: 1920 };
  if (preset === "square") return { width: 1080, height: 1080 };
  if (preset === "classic") return { width: 1440, height: 1080 };
  return { width: 1920, height: 1080 };
}

export function normalizeClips(edit: EditState, duration: number): Clip[] {
  if (edit.clips.length) {
    return edit.clips.filter((clip) => clip.sourceEnd - clip.sourceStart > 0.02);
  }
  if (!duration) return [];
  return [{ id: id("clip"), sourceStart: 0, sourceEnd: duration, label: "녹화 1" }];
}

export function clipsFromLegacy(edit: Partial<EditState>, duration: number): Clip[] {
  if (edit.clips?.length) return edit.clips;
  const start = Math.max(0, Math.min(duration, edit.trimStart ?? 0));
  const end = Math.max(start, Math.min(duration, edit.trimEnd || duration));
  let intervals: Array<[number, number]> = [[start, end]];
  for (const cut of [...(edit.cuts ?? [])].sort((left, right) => left.start - right.start)) {
    const next: Array<[number, number]> = [];
    for (const [left, right] of intervals) {
      if (cut.end <= left || cut.start >= right) next.push([left, right]);
      else {
        if (cut.start > left) next.push([left, Math.min(cut.start, right)]);
        if (cut.end < right) next.push([Math.max(cut.end, left), right]);
      }
    }
    intervals = next;
  }
  return intervals
    .filter(([left, right]) => right - left > 0.02)
    .map(([sourceStart, sourceEnd], index) => ({ id: id("clip"), sourceStart, sourceEnd, label: `클립 ${index + 1}` }));
}

export function sequenceDuration(clips: Clip[]) {
  return clips.reduce((total, clip) => total + Math.max(0, clip.sourceEnd - clip.sourceStart), 0);
}

export function locateSequenceTime(clips: Clip[], sequenceTime: number) {
  let cursor = 0;
  for (let index = 0; index < clips.length; index += 1) {
    const clip = clips[index];
    const length = clip.sourceEnd - clip.sourceStart;
    if (sequenceTime <= cursor + length || index === clips.length - 1) {
      const offset = Math.max(0, Math.min(length, sequenceTime - cursor));
      return { clip, index, sequenceStart: cursor, offset, sourceTime: clip.sourceStart + offset };
    }
    cursor += length;
  }
  return null;
}

export function eventSequenceTimes(sourceTime: number, clips: Clip[]) {
  const result: number[] = [];
  let cursor = 0;
  for (const clip of clips) {
    if (sourceTime >= clip.sourceStart && sourceTime <= clip.sourceEnd) {
      result.push(cursor + sourceTime - clip.sourceStart);
    }
    cursor += clip.sourceEnd - clip.sourceStart;
  }
  return result;
}

export function pointerAt(samples: PointerSample[], time: number): PointerSample | null {
  if (!samples.length) return null;
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (samples[middle].t <= time) low = middle;
    else high = middle - 1;
  }
  const current = samples[low];
  const next = samples[Math.min(samples.length - 1, low + 1)];
  const span = Math.max(0.0001, next.t - current.t);
  const amount = Math.max(0, Math.min(1, (time - current.t) / span));
  return {
    ...current,
    x: current.x + (next.x - current.x) * amount,
    y: current.y + (next.y - current.y) * amount,
  };
}

export function smoothPointerSamples(samples: PointerSample[]) {
  // 녹화기는 약 125Hz로 좌표를 남기므로 재생 시 선형 보간만으로 충분히 부드럽다.
  // 과거의 인과형 저역통과 필터는 좌표 자체를 뒤로 끌어 실제 커서보다 늦게 보이게 했다.
  return samples
    .filter((sample) => Number.isFinite(sample.t) && Number.isFinite(sample.x) && Number.isFinite(sample.y))
    .map((sample) => ({ ...sample }));
}

function smoothstep(value: number) {
  const safe = Math.max(0, Math.min(1, value));
  return safe * safe * (3 - 2 * safe);
}

export function previewZoom(clicks: ClickEvent[], time: number, edit: EditState) {
  if (!edit.autoZoom) return { amount: 0, zoom: 1, x: 0.5, y: 0.5, click: null as ClickEvent | null };
  let best = { amount: 0, zoom: 1, x: 0.5, y: 0.5, click: null as ClickEvent | null };
  for (const click of clicks) {
    if (click.button !== "left") continue;
    const start = click.t - Math.min(0.16, edit.zoomInDuration * 0.3);
    const end = click.t + edit.zoomHoldDuration + edit.zoomOutDuration;
    if (time < start || time > end) continue;
    const enter = smoothstep((time - start) / edit.zoomInDuration);
    const leave = smoothstep((end - time) / edit.zoomOutDuration);
    const amount = Math.min(enter, leave);
    if (amount >= best.amount) {
      best = { amount, zoom: 1 + (edit.zoomLevel - 1) * amount, x: click.x, y: click.y, click };
    }
  }
  return best;
}
