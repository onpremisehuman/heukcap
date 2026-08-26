import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

type Point = { x: number; y: number };
type Selection = { left: number; top: number; width: number; height: number };
export type RegionPreview = { x: number; y: number; width: number; height: number; imagePath: string };
export type SelectedRegion = { x: number; y: number; width: number; height: number };

export default function RegionSelector({ preview, onSelected, onCancel }: {
  preview: RegionPreview;
  onSelected: (region: SelectedRegion) => void;
  onCancel: () => void;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState<Point | null>(null);
  const [current, setCurrent] = useState<Point | null>(null);
  const selection: Selection | null = start && current ? {
    left: Math.min(start.x, current.x),
    top: Math.min(start.y, current.y),
    width: Math.abs(current.x - start.x),
    height: Math.abs(current.y - start.y),
  } : null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  function finish() {
    const canvas = canvasRef.current;
    if (!canvas || !selection || selection.width < 28 || selection.height < 22) {
      setStart(null); setCurrent(null); return;
    }
    const scaleX = preview.width / canvas.clientWidth;
    const scaleY = preview.height / canvas.clientHeight;
    const x = preview.x + Math.round(selection.left * scaleX);
    const y = preview.y + Math.round(selection.top * scaleY);
    const width = Math.max(80, Math.round(selection.width * scaleX / 2) * 2);
    const height = Math.max(60, Math.round(selection.height * scaleY / 2) * 2);
    onSelected({ x, y, width, height });
  }

  return (
    <div className="region-selector">
      <section className="region-dialog">
        <header><div><b>녹화할 영역을 드래그하세요</b><span>현재 화면 미리보기 · ESC 취소</span></div><button onClick={onCancel}>취소</button></header>
        <div
          ref={canvasRef}
          className="region-canvas"
          style={{ aspectRatio: `${preview.width} / ${preview.height}` }}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            const rect = event.currentTarget.getBoundingClientRect();
            const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
            setStart(point); setCurrent(point);
          }}
          onPointerMove={(event) => {
            if (!start) return;
            const rect = event.currentTarget.getBoundingClientRect();
            setCurrent({
              x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
              y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
            });
          }}
          onPointerUp={finish}
        >
          <img src={convertFileSrc(preview.imagePath)} alt="현재 화면 미리보기" draggable={false} />
          {selection && <div className="region-selection" style={{ left: selection.left, top: selection.top, width: selection.width, height: selection.height }}><span>{Math.round(selection.width * preview.width / (canvasRef.current?.clientWidth || preview.width))} × {Math.round(selection.height * preview.height / (canvasRef.current?.clientHeight || preview.height))}</span></div>}
        </div>
        <p>선택을 마치면 녹화 전에 크기를 한 번 더 확인할 수 있습니다.</p>
      </section>
    </div>
  );
}
