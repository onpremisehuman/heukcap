import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CaptureMode, CaptureScreen, CaptureTarget, CaptureWindow } from "./model";

type Point = { x: number; y: number };
type Selection = { left: number; top: number; width: number; height: number };
type OverlayRect = Selection;
export type RegionPreview = { x: number; y: number; width: number; height: number; imagePath: string };
export type SelectedRegion = { x: number; y: number; width: number; height: number };

export function regionFromSelection(
  preview: RegionPreview,
  selection: Selection,
  canvasWidth: number,
  canvasHeight: number,
): SelectedRegion {
  const scaleX = preview.width / Math.max(1, canvasWidth);
  const scaleY = preview.height / Math.max(1, canvasHeight);
  const maxWidth = Math.max(2, preview.width - preview.width % 2);
  const maxHeight = Math.max(2, preview.height - preview.height % 2);
  const width = Math.min(maxWidth, Math.max(80, Math.round(selection.width * scaleX / 2) * 2));
  const height = Math.min(maxHeight, Math.max(60, Math.round(selection.height * scaleY / 2) * 2));
  const requestedX = preview.x + Math.round(selection.left * scaleX);
  const requestedY = preview.y + Math.round(selection.top * scaleY);
  const x = Math.max(preview.x, Math.min(preview.x + preview.width - width, requestedX));
  const y = Math.max(preview.y, Math.min(preview.y + preview.height - height, requestedY));
  return { x, y, width, height };
}

function targetOverlayRect(preview: RegionPreview, target: { x: number; y: number; width: number; height: number }): OverlayRect | null {
  const left = Math.max(preview.x, target.x);
  const top = Math.max(preview.y, target.y);
  const right = Math.min(preview.x + preview.width, target.x + target.width);
  const bottom = Math.min(preview.y + preview.height, target.y + target.height);
  if (right <= left || bottom <= top) return null;
  return {
    left: (left - preview.x) / preview.width * 100,
    top: (top - preview.y) / preview.height * 100,
    width: (right - left) / preview.width * 100,
    height: (bottom - top) / preview.height * 100,
  };
}

export function windowOverlayRect(preview: RegionPreview, target: CaptureWindow): OverlayRect | null {
  return targetOverlayRect(preview, target);
}

function captureModeLabel(mode: CaptureMode) {
  if (mode === "window") return "창";
  if (mode === "screen") return "모니터";
  if (mode === "region") return "영역";
  return "모든 화면";
}

function instruction(mode: CaptureMode) {
  if (mode === "window") return "녹화할 창을 가리킨 뒤 클릭하세요.";
  if (mode === "screen") return "녹화할 모니터를 가리킨 뒤 클릭하세요.";
  if (mode === "region") return "녹화할 부분을 드래그하세요.";
  return "모든 모니터를 한 화면으로 녹화합니다.";
}

export default function RegionSelector({ preview, mode, windows, screens, onModeChange, onSelected, onCancel, standalone = false }: {
  preview: RegionPreview;
  mode: CaptureMode;
  windows: CaptureWindow[];
  screens: CaptureScreen[];
  onModeChange: (mode: CaptureMode) => void;
  onSelected: (target: CaptureTarget) => void;
  onCancel: () => void;
  standalone?: boolean;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState<Point | null>(null);
  const [current, setCurrent] = useState<Point | null>(null);
  const [hoveredWindow, setHoveredWindow] = useState<number | null>(null);
  const [hoveredScreen, setHoveredScreen] = useState<number | null>(null);
  const selection: Selection | null = start && current ? {
    left: Math.min(start.x, current.x),
    top: Math.min(start.y, current.y),
    width: Math.abs(current.x - start.x),
    height: Math.abs(current.y - start.y),
  } : null;
  const visibleWindows = useMemo(() => windows.flatMap((target) => {
    const rect = windowOverlayRect(preview, target);
    return rect ? [{ target, rect }] : [];
  }), [preview, windows]);
  const hoveredEntry = visibleWindows.find(({ target }) => target.handle === hoveredWindow) ?? null;
  const visibleScreens = useMemo(() => screens.flatMap((target) => {
    const rect = targetOverlayRect(preview, target);
    return rect ? [{ target, rect }] : [];
  }), [preview, screens]);
  const primaryScreen = screens.find((screen) => screen.primary) ?? screens[0];
  const toolbarLeft = primaryScreen ? (primaryScreen.x - preview.x + primaryScreen.width / 2) / preview.width * 100 : 50;
  const toolbarTop = primaryScreen ? (primaryScreen.y - preview.y) / preview.height * 100 : 0;
  const toolbarStyle = standalone ? { left: `${toolbarLeft}%`, top: `calc(${toolbarTop}% + 18px)` } : undefined;
  const tabsStyle = standalone ? { left: `${toolbarLeft}%`, top: `calc(${toolbarTop}% + 88px)` } : undefined;
  const footerTop = primaryScreen ? (primaryScreen.y - preview.y + primaryScreen.height) / preview.height * 100 : 100;
  const footerStyle = standalone ? { left: `${toolbarLeft}%`, top: `calc(${footerTop}% - 48px)`, bottom: "auto" } : undefined;

  useEffect(() => {
    setStart(null);
    setCurrent(null);
    setHoveredWindow(null);
    setHoveredScreen(null);
  }, [mode]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
      if (event.key === "Enter" && mode === "full") onSelected({ mode: "full", x: preview.x, y: preview.y, width: preview.width, height: preview.height });
      if (event.key === "Enter" && mode === "window" && hoveredWindow !== null) {
        const selected = windows.find((target) => target.handle === hoveredWindow);
        if (selected) onSelected({ mode: "window", ...selected });
      }
      if (event.key === "Enter" && mode === "screen" && hoveredScreen !== null) {
        const selected = screens.find((target) => target.index === hoveredScreen);
        if (selected) onSelected({ mode: "screen", title: selected.title, x: selected.x, y: selected.y, width: selected.width, height: selected.height });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hoveredScreen, hoveredWindow, mode, onCancel, onSelected, preview, screens, windows]);

  function pointFromEvent(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
    };
  }

  function windowFromEvent(event: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>) {
    const canvas = event.currentTarget.getBoundingClientRect();
    const screenX = preview.x + (event.clientX - canvas.left) / Math.max(1, canvas.width) * preview.width;
    const screenY = preview.y + (event.clientY - canvas.top) / Math.max(1, canvas.height) * preview.height;
    return windows.find((target) => screenX >= target.x && screenX < target.x + target.width && screenY >= target.y && screenY < target.y + target.height) ?? null;
  }

  function screenFromEvent(event: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>) {
    const canvas = event.currentTarget.getBoundingClientRect();
    const screenX = preview.x + (event.clientX - canvas.left) / Math.max(1, canvas.width) * preview.width;
    const screenY = preview.y + (event.clientY - canvas.top) / Math.max(1, canvas.height) * preview.height;
    return screens.find((target) => screenX >= target.x && screenX < target.x + target.width && screenY >= target.y && screenY < target.y + target.height) ?? null;
  }

  function finish(end: Point) {
    const canvas = canvasRef.current;
    if (!canvas || !start) return;
    const finished = {
      left: Math.min(start.x, end.x),
      top: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };
    if (finished.width < 28 || finished.height < 22) {
      setStart(null);
      setCurrent(null);
      return;
    }
    onSelected({ mode: "region", ...regionFromSelection(preview, finished, canvas.clientWidth, canvas.clientHeight) });
  }

  return (
    <div className={`region-selector ${standalone ? "standalone" : ""}`}>
      <section className="region-dialog" aria-label="녹화 대상 화면 선택">
        <header style={toolbarStyle}>
          <div><b>녹화할 화면 선택</b><span>{instruction(mode)} · ESC로 취소</span></div>
          <button onClick={onCancel}>취소</button>
        </header>
        <nav className="selector-mode-tabs" aria-label="캡처 방식" style={tabsStyle}>
          {(["full", "screen", "window", "region"] as CaptureMode[]).map((item) => (
            <button key={item} className={mode === item ? "active" : ""} onClick={() => onModeChange(item)}>
              <i>{item === "full" ? "▣" : item === "screen" ? "▥" : item === "window" ? "▤" : "⌗"}</i>
              <span>{captureModeLabel(item)}</span>
            </button>
          ))}
        </nav>
        <div
          ref={canvasRef}
          className={`region-canvas selector-${mode}`}
          style={{ aspectRatio: `${preview.width} / ${preview.height}` }}
          onPointerDown={(event) => {
            if (mode !== "region") return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const point = pointFromEvent(event);
            setStart(point);
            setCurrent(point);
          }}
          onPointerMove={(event) => {
            if (mode === "window") {
              setHoveredWindow(windowFromEvent(event)?.handle ?? null);
              return;
            }
            if (mode === "screen") {
              setHoveredScreen(screenFromEvent(event)?.index ?? null);
              return;
            }
            if (mode === "region" && start) setCurrent(pointFromEvent(event));
          }}
          onPointerUp={(event) => {
            if (mode !== "region" || !start) return;
            const end = pointFromEvent(event);
            setCurrent(end);
            finish(end);
          }}
          onPointerCancel={() => { setStart(null); setCurrent(null); }}
          onPointerLeave={() => { if (mode === "window") setHoveredWindow(null); if (mode === "screen") setHoveredScreen(null); }}
          onClick={(event) => {
            if (mode === "window") {
              const target = windowFromEvent(event);
              if (target) onSelected({ mode: "window", ...target });
            }
            if (mode === "screen") {
              const target = screenFromEvent(event);
              if (target) onSelected({ mode: "screen", title: target.title, x: target.x, y: target.y, width: target.width, height: target.height });
            }
          }}
        >
          <img src={convertFileSrc(preview.imagePath)} alt="현재 데스크톱 미리보기" draggable={false} />
          {mode === "full" && <button className="capture-full-hit" aria-label="모든 화면 선택" onClick={() => onSelected({ mode: "full", x: preview.x, y: preview.y, width: preview.width, height: preview.height })}><span>모든 화면 · {preview.width}×{preview.height}</span></button>}
          {mode === "window" && hoveredEntry && <div className="window-highlight" style={{ left: `${hoveredEntry.rect.left}%`, top: `${hoveredEntry.rect.top}%`, width: `${hoveredEntry.rect.width}%`, height: `${hoveredEntry.rect.height}%` }}><span>{hoveredEntry.target.title}<small>{hoveredEntry.target.width}×{hoveredEntry.target.height}</small></span></div>}
          {mode === "window" && !visibleWindows.length && <div className="selector-empty">선택할 수 있는 창이 없습니다.</div>}
          {mode === "screen" && visibleScreens.map(({ target, rect }) => <button key={target.index} className={`screen-hit ${hoveredScreen === target.index ? "hovered" : ""}`} style={{ left: `${rect.left}%`, top: `${rect.top}%`, width: `${rect.width}%`, height: `${rect.height}%` }} aria-label={`${target.title} 선택`} onPointerEnter={() => setHoveredScreen(target.index)} onPointerLeave={() => setHoveredScreen((current) => current === target.index ? null : current)} onClick={(event) => { event.stopPropagation(); onSelected({ mode: "screen", title: target.title, x: target.x, y: target.y, width: target.width, height: target.height }); }}><span><b>{target.title}</b><small>{target.width}×{target.height}</small></span></button>)}
          {mode === "screen" && !visibleScreens.length && <div className="selector-empty">선택할 수 있는 모니터가 없습니다.</div>}
          {mode === "region" && selection && <div className="region-selection" style={{ left: selection.left, top: selection.top, width: selection.width, height: selection.height }}><span>{Math.round(selection.width * preview.width / (canvasRef.current?.clientWidth || preview.width))} × {Math.round(selection.height * preview.height / (canvasRef.current?.clientHeight || preview.height))}</span></div>}
        </div>
        <p style={footerStyle}><b>{captureModeLabel(mode)}</b> · 선택 전에는 녹화가 시작되지 않습니다.</p>
      </section>
    </div>
  );
}
