import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const root = path.resolve("tests/fixture_project");
const screenshots = path.resolve("docs/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const edit = JSON.parse(fs.readFileSync(path.join(root, "edit.json"), "utf8"));
const pointers = JSON.parse(fs.readFileSync(path.join(root, "events/pointer.json"), "utf8"));
const clickEvents = JSON.parse(fs.readFileSync(path.join(root, "events/clicks.json"), "utf8"));
const projectDir = root.replaceAll("\\", "/");
const loaded = {
  project: { projectDir, mediaPath: `${projectDir}/media/screen.mp4`, duration: 4, width: 1280, height: 720, fps: 30, pointerSamples: pointers.length, clicks: clickEvents.length, captureMode: "full", hasAudio: true },
  name: "음성 편집 테스트", createdAt: "2026-08-29T19:00:00+09:00", updatedAt: "2026-08-29T19:01:00+09:00", packagePath: "", saved: true, recoveredAutosave: false, edit, pointers, clickEvents,
};
const projects = [{ projectDir, name: loaded.name, createdAt: loaded.createdAt, updatedAt: loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", hasAudio: true, clicks: clickEvents.length, saved: true }];

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
await page.addInitScript(({ loaded, projects }) => {
  let callbackId = 1;
  window.__savedAudioEdit = null;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback() { return callbackId++; }, unregisterCallback() {}, convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command, args) {
      if (command === "list_projects") return projects;
      if (command === "load_project") return loaded;
      if (command === "list_audio_devices") return [{ name: "QA 설명용 마이크" }, { name: "노트북 마이크" }];
      if (command === "save_project") { window.__savedAudioEdit = args.request.edit; return `${loaded.project.projectDir}/음성_편집.heukcap`; }
      if (command === "autosave_project") return null;
      if (command === "recover_incomplete_projects") return { recovered: 0, pending: 0, failed: [] };
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { loaded, projects });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("button", { name: "열기" }).click();
await page.getByRole("button", { name: /음성/ }).click();
await page.getByRole("heading", { name: "마이크와 음성" }).waitFor();
await page.getByLabel("음성 패널 녹음할 마이크").selectOption("노트북 마이크");
await page.getByLabel("음성 볼륨").evaluate((input) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, "0.42");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.getByLabel("음성 음소거").check();
await page.getByText("음소거", { exact: true }).first().waitFor();
const timelineAlignment = await page.evaluate(() => {
  const boxes = (selector) => [...document.querySelectorAll(selector)].map((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right };
  });
  return { video: boxes(".sequence-clip"), audio: boxes(".audio-segment") };
});
if (timelineAlignment.video.length !== timelineAlignment.audio.length) throw new Error(`audio segment count did not match video clips: ${JSON.stringify(timelineAlignment)}`);
for (let index = 0; index < timelineAlignment.video.length; index += 1) {
  const videoBox = timelineAlignment.video[index];
  const audioBox = timelineAlignment.audio[index];
  if (Math.abs(videoBox.left - audioBox.left) > 4 || Math.abs(videoBox.right - audioBox.right) > 4) throw new Error(`audio segment ${index} did not align with its video clip: ${JSON.stringify(timelineAlignment)}`);
}
await page.screenshot({ path: path.join(screenshots, "audio-editor.png"), fullPage: true });
await page.getByRole("button", { name: "프로젝트 저장" }).click();
await page.waitForFunction(() => Boolean(window.__savedAudioEdit));
const result = await page.evaluate(() => ({ edit: window.__savedAudioEdit, microphone: window.localStorage.getItem("heukcap-microphone"), previewVolume: document.querySelector("video")?.volume }));
if (Math.abs(result.edit.audioGain - 0.42) > 0.001 || result.edit.audioMuted !== true) throw new Error(`audio edit was not saved: ${JSON.stringify(result)}`);
if (result.microphone !== "노트북 마이크") throw new Error(`microphone was not persisted: ${result.microphone}`);
if (result.previewVolume !== 0) throw new Error(`muted preview volume was ${result.previewVolume}`);
await browser.close();
console.log(JSON.stringify({ ...result, timelineAlignment }, null, 2));
