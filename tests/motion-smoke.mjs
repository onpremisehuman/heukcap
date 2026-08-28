import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const root = path.resolve("tests/fixture_project");
const edit = JSON.parse(fs.readFileSync(path.join(root, "edit.json"), "utf8"));
const pointers = Array.from({ length: 481 }, (_, index) => {
  const t = index / 120;
  return {
    t,
    x: 110 + t * 245 + Math.sin(t * 7) * 18,
    y: 120 + t * 112 + Math.cos(t * 5) * 13,
    cursorHandle: 1,
    visible: true,
  };
});
const clickEvents = [
  { t: 0.75, x: 305, y: 225, button: "left" },
  { t: 2.25, x: 690, y: 380, button: "left" },
];
const projectDir = root.replaceAll("\\", "/");
const loaded = {
  project: {
    projectDir,
    mediaPath: `${projectDir}/media/screen.mp4`,
    duration: 4,
    width: 1280,
    height: 720,
    fps: 30,
    pointerSamples: pointers.length,
    clicks: clickEvents.length,
    captureMode: "full",
  },
  name: "모션 QA",
  createdAt: "2026-08-27T00:00:00+09:00",
  updatedAt: "2026-08-27T00:00:00+09:00",
  packagePath: "",
  saved: true,
  recoveredAutosave: false,
  edit,
  pointers,
  clickEvents,
};

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
const consoleErrors = [];
const failedRequests = [];
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("requestfailed", (request) => {
  if (request.resourceType() !== "media" || request.failure()?.errorText !== "net::ERR_ABORTED") failedRequests.push(`${request.url()} ${request.failure()?.errorText}`);
});
await page.addInitScript((payload) => {
  let callbackId = 1;
  const callbacks = new Map();
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command) {
      if (command === "list_projects") return [{ projectDir: payload.loaded.project.projectDir, name: payload.loaded.name, createdAt: payload.loaded.createdAt, updatedAt: payload.loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", clicks: 2, saved: true }];
      if (command === "load_project") return payload.loaded;
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { loaded });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("button", { name: "열기" }).click();
await page.waitForTimeout(500);
const pointerTracking = await page.evaluate(async () => {
  const { pointerAt, smoothPointerSamples } = await import("/src/model.ts");
  const recorded = [
    { t: 0, x: 0, y: 0, visible: true },
    { t: 0.1, x: 120, y: 40, visible: true },
    { t: 0.2, x: 360, y: 100, visible: true },
  ];
  const prepared = smoothPointerSamples(recorded);
  const atSample = pointerAt(prepared, 0.1);
  const betweenSamples = pointerAt(prepared, 0.15);
  return {
    atSampleError: Math.hypot((atSample?.x || 0) - 120, (atSample?.y || 0) - 40),
    interpolationError: Math.hypot((betweenSamples?.x || 0) - 240, (betweenSamples?.y || 0) - 70),
  };
});
await page.getByRole("button", { name: "재생" }).click();
const metrics = await page.evaluate(() => new Promise((resolve) => {
  const samples = [];
  let count = 0;
  const read = () => {
    const frame = document.querySelector(".preview-media")?.getBoundingClientRect();
    const camera = document.querySelector(".preview-camera");
    const cursor = document.querySelector(".preview-cursor");
    const matrix = camera ? new DOMMatrixReadOnly(getComputedStyle(camera).transform) : null;
    samples.push({ width: frame?.width || 0, height: frame?.height || 0, scale: matrix?.a || 1, cursor: cursor ? `${cursor.style.left}/${cursor.style.top}` : "" });
    count += 1;
    if (count < 110) requestAnimationFrame(read);
    else {
      const widths = samples.map((item) => item.width);
      const heights = samples.map((item) => item.height);
      const scales = samples.map((item) => item.scale);
      resolve({
        frameWidthRange: Math.max(...widths) - Math.min(...widths),
        frameHeightRange: Math.max(...heights) - Math.min(...heights),
        cameraScaleRange: Math.max(...scales) - Math.min(...scales),
        cursorPositions: new Set(samples.map((item) => item.cursor).filter(Boolean)).size,
        frames: samples.length,
      });
    }
  };
  requestAnimationFrame(read);
}));

await page.screenshot({ path: path.resolve("tests/motion-fixed.png"), fullPage: true });
await browser.close();
console.log(JSON.stringify({ metrics, pointerTracking, consoleErrors, failedRequests }, null, 2));
if (consoleErrors.length || failedRequests.length) throw new Error("console/network error");
if (pointerTracking.atSampleError > 0.001 || pointerTracking.interpolationError > 0.001) throw new Error("cursor positions lag behind recorded movement");
if (metrics.frameWidthRange > 0.5 || metrics.frameHeightRange > 0.5) throw new Error("preview frame changed size while zooming");
if (metrics.cameraScaleRange < 0.1) throw new Error("camera zoom did not run");
if (metrics.cursorPositions < 30) throw new Error("cursor did not update smoothly");
