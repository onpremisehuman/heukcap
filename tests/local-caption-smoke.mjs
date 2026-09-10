import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const root = path.resolve("tests/fixture_project");
const screenshots = path.resolve("docs/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const edit = JSON.parse(fs.readFileSync(path.join(root, "edit.json"), "utf8"));
edit.clips = [
  { id: "clip-a", sourceStart: 0, sourceEnd: 1.5, label: "앞" },
  { id: "clip-b", sourceStart: 2, sourceEnd: 4, label: "뒤" },
];
edit.subtitles = [];
const pointers = JSON.parse(fs.readFileSync(path.join(root, "events/pointer.json"), "utf8"));
const clickEvents = JSON.parse(fs.readFileSync(path.join(root, "events/clicks.json"), "utf8"));
const projectDir = root.replaceAll("\\", "/");
const loaded = {
  project: { projectDir, mediaPath: `${projectDir}/media/screen.mp4`, duration: 4, width: 1280, height: 720, fps: 30, pointerSamples: pointers.length, clicks: clickEvents.length, captureMode: "full", hasAudio: true },
  name: "로컬 자막 QA", createdAt: "2026-08-30T10:00:00+09:00", updatedAt: "2026-08-30T10:01:00+09:00", packagePath: "", saved: true, recoveredAutosave: false, edit, pointers, clickEvents,
};
const projects = [{ projectDir, name: loaded.name, createdAt: loaded.createdAt, updatedAt: loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", hasAudio: true, clicks: 0, saved: true }];

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
await page.addInitScript(({ loaded, projects }) => {
  let callbackId = 1;
  window.__captionCommands = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback() { return callbackId++; }, unregisterCallback() {}, convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command) {
      if (command === "list_projects") return projects;
      if (command === "load_project") return loaded;
      if (command === "list_audio_devices") return [];
      if (command === "recover_incomplete_projects") return { recovered: 0, pending: 0, failed: [] };
      if (command === "transcription_status") return { status: "ready", percent: 100, message: "준비됨", modelInstalled: true };
      if (command === "transcribe_project") {
        window.__captionCommands.push(command);
        return { subtitles: [
          { start: 0.1, end: 0.9, text: "어, 어, 잠깐만요" },
          { start: 1.6, end: 1.9, text: "잘린 앞부분" },
          { start: 2.4, end: 3.2, text: "네 네" },
          { start: 3.4, end: 3.9, text: "[불명확]" },
        ], srtPath: "local-captions.srt", transcriptPath: "local-transcript.json", count: 4 };
      }
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { loaded, projects });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("button", { name: "열기" }).click();
await page.getByRole("button", { name: /자막/ }).first().click();
await page.locator(".inspector").evaluate((element) => { element.scrollTop = 0; });
await page.screenshot({ path: path.join(screenshots, "local-caption-editor.png"), fullPage: true });
await page.getByRole("button", { name: "로컬 자막 만들기" }).click();
await page.getByRole("button", { name: "어, 어, 잠깐만요", exact: true }).waitFor();
await page.getByRole("button", { name: "네 네", exact: true }).waitFor();
await page.getByRole("button", { name: "[불명확]", exact: true }).waitFor();
if (await page.getByText("잘린 앞부분", { exact: true }).count()) throw new Error("trimmed-out speech leaked into the sequence captions");
await page.getByLabel("자막 폰트").selectOption("batang");
await page.locator(".subtitle-alignment").getByRole("button", { name: "가운데", exact: true }).click();
await page.getByRole("button", { name: "어, 어, 잠깐만요", exact: true }).click();
const previewStyle = await page.locator(".preview-subtitle").evaluate((node) => {
  const style = getComputedStyle(node);
  return { fontFamily: style.fontFamily, textAlign: style.textAlign, textShadow: style.textShadow };
});
if (!previewStyle.fontFamily.includes("Batang") || previewStyle.textAlign !== "center" || previewStyle.textShadow !== "none") throw new Error(`unexpected subtitle preview style: ${JSON.stringify(previewStyle)}`);
const result = await page.evaluate((previewStyle) => ({ commands: window.__captionCommands, captions: [...document.querySelectorAll(".caption-block")].map((node) => node.textContent), previewStyle }), previewStyle);
if (result.commands.length !== 1) throw new Error(`transcription ran ${result.commands.length} times`);
if (result.captions.join("|") !== "어, 어, 잠깐만요|네 네|[불명확]") throw new Error(`unexpected captions: ${JSON.stringify(result.captions)}`);
await browser.close();
console.log(JSON.stringify(result, null, 2));
