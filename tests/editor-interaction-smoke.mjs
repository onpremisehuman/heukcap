import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const root = path.resolve("tests/fixture_project");
const edit = JSON.parse(fs.readFileSync(path.join(root, "edit.json"), "utf8"));
const projectDir = root.replaceAll("\\", "/");
const loaded = {
  project: { projectDir, mediaPath: `${projectDir}/media/screen.mp4`, duration: 4, width: 1280, height: 720, fps: 30, pointerSamples: 0, clicks: 0, captureMode: "full" },
  name: "편집 QA",
  createdAt: "2026-08-27T00:00:00+09:00",
  updatedAt: "2026-08-27T00:00:00+09:00",
  packagePath: "",
  saved: true,
  recoveredAutosave: false,
  edit,
  pointers: [],
  clickEvents: [],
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
  let progressIndex = 0;
  const callbacks = new Map();
  const progressValues = [8, 34, 67, 91];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command) {
      if (command === "list_projects") return [{ projectDir: payload.loaded.project.projectDir, name: payload.loaded.name, createdAt: payload.loaded.createdAt, updatedAt: payload.loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", clicks: 0, saved: true }];
      if (command === "load_project") return payload.loaded;
      if (command === "autosave_project") return null;
      if (command === "render_status") {
        const percent = progressValues[Math.min(progressIndex++, progressValues.length - 1)];
        return { status: "rendering", percent, currentFrame: percent, totalFrames: 100 };
      }
      if (command === "render_project") {
        await new Promise((resolve) => setTimeout(resolve, 1400));
        return `${payload.loaded.project.projectDir}/exports/qa.mp4`;
      }
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { loaded });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("button", { name: "열기" }).click();
await page.waitForTimeout(250);

await page.getByRole("button", { name: "T 자막" }).click();
if (await page.locator(".subtitle-presets .preset-option").count() !== 6) throw new Error("six subtitle presets are not visible");
await page.getByRole("button", { name: /에 자막 추가/ }).click();
const newCaption = page.getByLabel("자막 내용").last();
if (!await newCaption.evaluate((element) => element === document.activeElement)) throw new Error("new caption did not receive focus");
await newCaption.fill("바로 입력되는 **자막**");
await page.getByText("바로 입력되는 자막", { exact: true }).first().waitFor();
if (!await page.locator(".preview-subtitle").isVisible()) throw new Error("caption preview is not visible");
if (await page.locator(".preview-subtitle .subtitle-accent").textContent() !== "자막") throw new Error("emphasized subtitle text is not styled separately");
for (const [label, style] of [["기본 외곽선", "outline"], ["둥근 박스", "box"], ["강조형", "highlight"], ["유튜브형", "youtube"], ["하단바형", "lowerThird"], ["말풍선형", "bubble"]]) {
  await page.getByRole("button", { name: label, exact: true }).click();
  if (!await page.locator(".preview-subtitle").evaluate((element, className) => element.classList.contains(className), style)) throw new Error(`${label} preset did not apply`);
}
await page.getByRole("button", { name: "강조형", exact: true }).click();
await page.locator(".subtitle-position").getByRole("button", { name: "위", exact: true }).click();
if (!await page.locator(".preview-subtitle").evaluate((element) => element.classList.contains("top"))) throw new Error("subtitle position did not change");
const captionStyleScreenshot = path.resolve("tests/caption-style-smoke.png");
await page.screenshot({ path: captionStyleScreenshot, fullPage: true });

await page.getByRole("button", { name: /시퀀스/ }).click();
const durationBefore = await page.locator(".sequence-clip .clip-duration").first().textContent();
const rightHandle = page.getByRole("slider", { name: /끝점 조절/ }).first();
const handleBox = await rightHandle.boundingBox();
if (!handleBox) throw new Error("clip trim handle is missing");
await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
await page.mouse.down();
await page.mouse.move(handleBox.x - 90, handleBox.y + handleBox.height / 2, { steps: 8 });
await page.mouse.up();
const durationAfter = await page.locator(".sequence-clip .clip-duration").first().textContent();
if (durationBefore === durationAfter) throw new Error("dragging the clip handle did not change its duration");

await page.getByRole("button", { name: "MP4 내보내기" }).click();
await page.getByRole("progressbar", { name: "영상 렌더링 진행률" }).waitFor();
if (!await page.getByRole("button", { name: "녹화 시작" }).isDisabled()) throw new Error("recording was not blocked during render");
if (!await page.getByRole("button", { name: "보관함" }).isDisabled()) throw new Error("project switching was not blocked during render");
await page.waitForFunction(() => Number(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") || 0) > 0);
const progressDuringRender = await page.getByRole("progressbar").getAttribute("aria-valuenow");
const progressScreenshot = path.resolve("tests/render-progress-smoke.png");
await page.screenshot({ path: progressScreenshot, fullPage: true });
await page.getByRole("button", { name: "T 자막" }).click();
await page.getByRole("button", { name: "MP4 내보내기" }).waitFor({ state: "visible" });

const screenshot = path.resolve("tests/editor-interaction-smoke.png");
await page.screenshot({ path: screenshot, fullPage: true });
await browser.close();
console.log(JSON.stringify({ durationBefore, durationAfter, progressDuringRender, consoleErrors, failedRequests, screenshot, progressScreenshot, captionStyleScreenshot }, null, 2));
if (consoleErrors.length || failedRequests.length) throw new Error("console/network error");
