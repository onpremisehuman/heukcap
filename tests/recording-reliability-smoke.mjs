import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const root = path.resolve("tests/fixture_project");
const projectDir = root.replaceAll("\\", "/");
const loaded = {
  project: { projectDir, mediaPath: `${projectDir}/media/screen.mp4`, duration: 4, width: 1280, height: 800, pointerSamples: 0, clicks: 0, captureMode: "full" },
  name: "녹화 복구 QA",
  createdAt: "2026-08-28T00:00:00+09:00",
  updatedAt: "2026-08-28T00:00:00+09:00",
  packagePath: "",
  saved: false,
  recoveredAutosave: false,
  edit: {},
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
  let statusCalls = 0;
  let failed = false;
  const callbacks = new Map();
  window.__setRecorderFailure = () => { failed = true; };
  window.__recordingStartArgs = null;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command, args) {
      if (command === "recover_incomplete_projects") return { recovered: 0, pending: 0, failed: [] };
      if (command === "list_projects") return [];
      if (command === "list_audio_devices") return [{ name: "QA 마이크" }];
      if (command === "start_recording") { window.__recordingStartArgs = args; return { projectDir: payload.loaded.project.projectDir, captureMode: "full", width: 1280, height: 720, originX: 0, originY: 0 }; }
      if (command === "recording_status") {
        statusCalls += 1;
        if (failed) return { active: false, verified: true, stopRequested: true, elapsed: 1.8, segments: 1, bytesWritten: 24000, health: "failed", error: "합성 QA 저장 중단" };
        if (statusCalls < 5) return { active: true, verified: false, stopRequested: false, elapsed: 0, segments: 1, bytesWritten: 800, health: "starting" };
        return { active: true, verified: true, stopRequested: false, elapsed: 1.2, segments: 1, bytesWritten: 24000, health: "recording" };
      }
      if (command === "stop_recording") return { ...payload.loaded.project, warning: failed ? "합성 QA 저장 중단" : undefined };
      if (command === "load_project") return payload.loaded;
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { loaded });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.waitForFunction(() => window.localStorage.getItem("heukcap-microphone") === "QA 마이크");
await page.getByRole("button", { name: "녹화 대상 선택" }).click();
await page.getByLabel("녹음할 마이크").selectOption("QA 마이크");
const audioPickerScreenshot = path.resolve("docs/screenshots/audio-capture-picker.png");
await page.screenshot({ path: audioPickerScreenshot, fullPage: true });
await page.getByRole("button", { name: "녹화 대상 선택" }).click();
await page.getByRole("button", { name: "녹화 시작" }).click();
await page.getByText("녹화 신호 확인 중").waitFor({ timeout: 5000 });
if (await page.getByText(/녹화 중 · 저장 확인됨/).count()) throw new Error("unverified recorder was presented as recording");
await page.getByRole("button", { name: /종료/ }).waitFor({ timeout: 5000 });
await page.getByText(/녹화 중 · 저장 확인됨/).waitFor();
if (await page.evaluate(() => window.__recordingStartArgs?.microphoneDevice) !== "QA 마이크") throw new Error("selected microphone was not passed to recorder");

await page.evaluate(() => window.__setRecorderFailure());
await page.getByText(/녹화 이상 감지 · 합성 QA 저장 중단/).waitFor({ timeout: 5000 });
await page.getByRole("button", { name: "녹화 시작" }).waitFor();
if (await page.getByLabel("출력 화면").inputValue() !== "source") throw new Error("fresh recording did not use the source canvas preset");
await page.getByText("1728 × 1080").waitFor();
const sourceFit = await page.locator(".stage").evaluate((stage) => ({ padding: stage.style.padding, radius: stage.querySelector(".preview-media")?.style.borderRadius, shadow: stage.querySelector(".preview-media")?.style.boxShadow }));
if (sourceFit.padding !== "0%" || sourceFit.radius !== "0px" || !sourceFit.shadow?.startsWith("rgba(16, 32, 51, 0)")) throw new Error(`fresh recording did not open in exact source fit: ${JSON.stringify(sourceFit)}`);
const screenshot = path.resolve("tests/recording-reliability-smoke.png");
await page.screenshot({ path: screenshot, fullPage: true });

const indicatorPage = await browser.newPage({ viewport: { width: 238, height: 56 } });
await indicatorPage.addInitScript(() => {
  let callbackId = 1;
  let statusCalls = 0;
  const callbacks = new Map();
  window.__indicatorHidden = false;
  window.localStorage.setItem("heukcap-microphone", "QA 마이크");
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "recording-indicator" }, currentWebview: { label: "recording-indicator", windowLabel: "recording-indicator" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    async invoke(command) {
      if (command === "recording_status") {
        statusCalls += 1;
        if (statusCalls < 8) return { active: true, verified: false, stopRequested: false, elapsed: 0, segments: 1, bytesWritten: 500, health: "starting" };
        if (statusCalls >= 14) return { active: false, verified: true, stopRequested: true, elapsed: 1.4, segments: 1, bytesWritten: 24000, health: "finished" };
        return { active: true, verified: true, stopRequested: false, elapsed: 1.1, segments: 1, bytesWritten: 20000, health: "recording" };
      }
      if (command === "plugin:window|hide") window.__indicatorHidden = true;
      return null;
    },
  };
});
await indicatorPage.goto(`${baseUrl}/?recordingIndicator=1`, { waitUntil: "networkidle" });
await indicatorPage.getByText("저장 확인 중").waitFor();
if (!await indicatorPage.locator(".recording-indicator").evaluate((element) => element.classList.contains("checking"))) throw new Error("unverified indicator used the recording state");
await indicatorPage.getByText("녹화 · 저장 확인").waitFor({ timeout: 3000 });
await indicatorPage.getByText("● 음성 녹음 중").waitFor();
const indicatorOverflow = await indicatorPage.evaluate(() => document.body.scrollWidth > window.innerWidth || document.body.scrollHeight > window.innerHeight);
if (indicatorOverflow) throw new Error("recording indicator overflowed its real window size");
const indicatorScreenshot = path.resolve("tests/recording-indicator-reliability.png");
await indicatorPage.screenshot({ path: indicatorScreenshot });
await indicatorPage.waitForFunction(() => window.__indicatorHidden === true, null, { timeout: 3000 });

await browser.close();
console.log(JSON.stringify({ consoleErrors, failedRequests, screenshot, indicatorScreenshot, audioPickerScreenshot }, null, 2));
if (consoleErrors.length || failedRequests.length) throw new Error("console/network error");
