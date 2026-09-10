import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const root = path.resolve("tests/fixture_project");
const edit = JSON.parse(fs.readFileSync(path.join(root, "edit.json"), "utf8"));
const pointers = JSON.parse(fs.readFileSync(path.join(root, "events/pointer.json"), "utf8"));
const clickEvents = JSON.parse(fs.readFileSync(path.join(root, "events/clicks.json"), "utf8"));
const projectDir = root.replaceAll("\\", "/");
const loaded = {
  project: { projectDir, mediaPath: `${projectDir}/media/screen.mp4`, duration: 4, width: 1280, height: 720, fps: 30, pointerSamples: pointers.length, clicks: clickEvents.length, captureMode: "full", hasAudio: true },
  name: "줌·크롭·중지 QA", createdAt: "2026-08-30T12:00:00+09:00", updatedAt: "2026-08-30T12:00:00+09:00", packagePath: "", saved: true, recoveredAutosave: false, edit, pointers, clickEvents,
};
const projects = [{ projectDir, name: loaded.name, createdAt: loaded.createdAt, updatedAt: loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", hasAudio: true, clicks: clickEvents.length, saved: true }];

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
const consoleErrors = [];
const failedRequests = [];
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("requestfailed", (request) => {
  const failure = `${request.url()} ${request.failure()?.errorText}`;
  if (!(request.url().includes("/media/screen.mp4") && failure.includes("ERR_ABORTED"))) failedRequests.push(failure);
});

await page.addInitScript(({ loaded, projects }) => {
  let callbackId = 1;
  let rejectRender;
  window.__zoomCropQa = { commands: [], cancelCalls: 0 };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback() { return callbackId++; }, unregisterCallback() {}, convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command) {
      window.__zoomCropQa.commands.push(command);
      if (command === "list_projects") return projects;
      if (command === "load_project") return loaded;
      if (command === "recover_incomplete_projects") return { recovered: 0, pending: 0, failed: [] };
      if (command === "autosave_project") return null;
      if (command === "render_status") return { status: "rendering", percent: 37, currentFrame: 37, totalFrames: 100 };
      if (command === "render_project") return new Promise((_, reject) => { rejectRender = reject; });
      if (command === "cancel_render") { window.__zoomCropQa.cancelCalls += 1; rejectRender?.("영상 내보내기를 중지했습니다."); return null; }
      if (command === "plugin:event|listen") return 1;
      if (command === "plugin:app|version") return "0.3.6";
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { loaded, projects });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("button", { name: "열기" }).click();

const zoomBlocks = page.locator(".zoom-block");
if (await zoomBlocks.count() !== 3) throw new Error("automatic zoom blocks were not shown");
const lane = page.locator(".zoom-lane");
const bounds = await lane.boundingBox();
if (!bounds) throw new Error("zoom lane has no bounds");
await page.mouse.move(bounds.x + 2, bounds.y + bounds.height / 2);
await page.mouse.down();
await page.mouse.move(bounds.x + bounds.width - 2, bounds.y + bounds.height / 2, { steps: 8 });
await page.mouse.up();
if (await page.locator(".zoom-block.selected").count() !== 3) throw new Error("drag selection did not select every zoom");
await page.keyboard.press("Delete");
if (await zoomBlocks.count() !== 0) throw new Error("batch Delete did not remove selected zooms");
await page.getByRole("button", { name: "움직임" }).click();
await page.getByRole("button", { name: /삭제한 줌 3개 복원/ }).click();
if (await zoomBlocks.count() !== 3) throw new Error("deleted zoom restore did not work");

await page.getByRole("button", { name: "스타일" }).click();
const crop = page.getByLabel("영상 왼쪽 크롭");
await crop.evaluate((input) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, "0.2");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.getByText("20%", { exact: true }).waitFor();
const cropStyle = await page.locator(".preview-video-frame video").getAttribute("style");
if (!cropStyle?.includes("width: 125%") || !cropStyle.includes("left: -25%")) throw new Error(`crop preview style was not applied: ${cropStyle}`);
await page.getByRole("button", { name: "크롭 초기화" }).click();
await page.getByText("0%", { exact: true }).first().waitFor();

await page.getByRole("button", { name: "MP4 내보내기" }).click();
await page.getByRole("button", { name: /내보내기 중지/ }).waitFor();
await page.getByRole("button", { name: /내보내기 중지/ }).click();
await page.getByText("영상 내보내기를 중지했습니다. 완성되지 않은 임시 파일도 정리했습니다.").waitFor();
await page.getByRole("button", { name: "MP4 내보내기" }).waitFor();
const qa = await page.evaluate(() => window.__zoomCropQa);
await browser.close();
if (qa.cancelCalls !== 1) throw new Error(`cancel_render was called ${qa.cancelCalls} times`);
if (consoleErrors.length || failedRequests.length) throw new Error(`console/network error: ${JSON.stringify({ consoleErrors, failedRequests })}`);
console.log(JSON.stringify({ zooms: 3, crop: "20% then reset", cancelCalls: qa.cancelCalls }, null, 2));
