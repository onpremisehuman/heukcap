import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const fixtureRoot = path.resolve("tests/fixture_project");
const screenshots = path.resolve("docs/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const edit = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "edit.json"), "utf8"));
const pointers = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "events/pointer.json"), "utf8"));
const clickEvents = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "events/clicks.json"), "utf8"));
const projectDir = fixtureRoot.replaceAll("\\", "/");

const loaded = {
  project: {
    projectDir: `${projectDir}/recent`,
    mediaPath: `${projectDir}/media/screen.mp4`,
    duration: 4,
    width: 1280,
    height: 720,
    fps: 30,
    pointerSamples: pointers.length,
    clicks: clickEvents.length,
    captureMode: "full",
  },
  name: "제품 소개 시연 프로젝트",
  createdAt: "2026-08-28T10:00:00+09:00",
  updatedAt: "2026-08-28T10:10:00+09:00",
  packagePath: "",
  saved: true,
  recoveredAutosave: false,
  edit,
  pointers,
  clickEvents,
};
const projects = [
  { projectDir: `${projectDir}/failed`, name: "원본 없는 실패 기록", createdAt: "2026-08-28T11:00:00+09:00", updatedAt: "2026-08-28T11:00:00+09:00", duration: 0, width: 1920, height: 1080, captureMode: "region", clicks: 0, saved: false, failed: true },
  { projectDir: `${projectDir}/older`, name: "교육 영상 초안", createdAt: "2026-08-27T09:00:00+09:00", updatedAt: "2026-08-27T09:30:00+09:00", duration: 38.4, width: 1920, height: 1080, captureMode: "window", clicks: 18, saved: true },
  { projectDir: loaded.project.projectDir, name: loaded.name, createdAt: loaded.createdAt, updatedAt: loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", clicks: clickEvents.length, saved: true },
];

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
const consoleErrors = [];
const failedRequests = [];
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("requestfailed", (request) => {
  if (request.resourceType() !== "media" || request.failure()?.errorText !== "net::ERR_ABORTED") failedRequests.push(`${request.url()} ${request.failure()?.errorText}`);
});
await page.addInitScript(({ projects, loaded }) => {
  let callbackId = 1;
  const callbacks = new Map();
  window.__loadedProjectPaths = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command, args) {
      if (command === "list_projects") return projects;
      if (command === "load_project") { window.__loadedProjectPaths.push(args.projectDir); return { ...loaded, project: { ...loaded.project, projectDir: args.projectDir } }; }
      if (command === "recover_incomplete_projects") return { recovered: 0, pending: 0, failed: [] };
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { projects, loaded });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("heading", { name: "흙캡 프로젝트 보관함" }).waitFor();
const projectNames = await page.locator(".library-grid article h3").allTextContents();
const failedCard = page.locator(".library-grid article", { hasText: "원본 없는 실패 기록" });
if (projectNames[0] !== "제품 소개 시연 프로젝트" || projectNames.at(-1) !== "원본 없는 실패 기록") throw new Error(`openable projects were not sorted first: ${projectNames.join(", ")}`);
if (await failedCard.getByRole("button", { name: "오류 폴더" }).count() !== 1) throw new Error("failed recording did not expose an error-folder action");
await page.screenshot({ path: path.join(screenshots, "project-library.png"), fullPage: true });

const recentCard = page.locator(".library-grid article", { hasText: "제품 소개 시연 프로젝트" });
await recentCard.getByRole("button", { name: "열기" }).click();
await page.locator(".library-modal").waitFor({ state: "detached" });
if (await page.getByLabel("프로젝트 이름").inputValue() !== loaded.name) throw new Error("selected project did not open");
const loadedPaths = await page.evaluate(() => window.__loadedProjectPaths);
if (loadedPaths.at(-1) !== loaded.project.projectDir) throw new Error(`wrong project path opened: ${loadedPaths.join(", ")}`);
await page.screenshot({ path: path.join(screenshots, "editor-overview.png"), fullPage: true });

await page.getByRole("button", { name: "T 자막", exact: true }).click();
await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector(".side-panel")?.scrollTo(0, 0); });
await page.screenshot({ path: path.join(screenshots, "subtitle-editor.png"), fullPage: true });

await browser.close();
console.log(JSON.stringify({ projectNames, loadedPaths, consoleErrors, failedRequests, screenshots }, null, 2));
if (consoleErrors.length || failedRequests.length) throw new Error("console/network error");
