import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import RegionSelector, { type RegionPreview } from "./RegionSelector";
import type { CaptureMode, CaptureScreen, CaptureTarget, CaptureWindow } from "./model";

type CaptureSelectorPayload = {
  mode: CaptureMode;
  preview: RegionPreview;
  windows: CaptureWindow[];
  screens: CaptureScreen[];
};

export default function CaptureSelectorWindow() {
  const [payload, setPayload] = useState<CaptureSelectorPayload | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    document.documentElement.classList.add("capture-selector-page");
    let disposed = false;
    const unlisten = listen<CaptureSelectorPayload>("capture-selector-open", (event) => {
      if (!disposed) {
        setError("");
        setPayload(event.payload);
      }
    });
    void invoke<CaptureSelectorPayload | null>("get_capture_selector_payload")
      .then((current) => { if (!disposed && current) setPayload(current); })
      .catch((reason) => { if (!disposed) setError(String(reason)); });
    return () => {
      disposed = true;
      document.documentElement.classList.remove("capture-selector-page");
      void unlisten.then((stop) => stop());
    };
  }, []);

  async function complete(target: CaptureTarget | null) {
    try {
      await invoke("complete_capture_selector", { target });
      setPayload(null);
      setError("");
    } catch (reason) {
      setError(`선택을 적용하지 못했습니다: ${String(reason)}`);
    }
  }

  if (!payload) {
    return <main className="capture-selector-loading">{error || "화면 선택기를 준비하고 있습니다…"}</main>;
  }

  return (
    <main className="capture-selector-shell">
      <RegionSelector
        standalone
        preview={payload.preview}
        mode={payload.mode}
        windows={payload.windows}
        screens={payload.screens}
        onModeChange={(mode) => setPayload((current) => current ? { ...current, mode } : current)}
        onSelected={(target) => void complete(target)}
        onCancel={() => void complete(null)}
      />
      {error && <div className="capture-selector-error">{error}</div>}
    </main>
  );
}
