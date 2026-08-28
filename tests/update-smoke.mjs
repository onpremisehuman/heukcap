import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const fixtureRoot = path.resolve("tests/fixture_project");
const projectDir = fixtureRoot.replaceAll("\\", "/");
const edit = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "edit.json"), "utf8"));
const loaded = {
  project: { projectDir, mediaPath: `${projectDir}/media/screen.mp4`, duration: 4, width: 1280, height: 720, fps: 30, pointerSamples: 0, clicks: 0, captureMode: "full" },
  name: "업데이트 저장 안전성 QA",
  createdAt: "2026-08-28T12:00:00+09:00",
  updatedAt: "2026-08-28T12:01:00+09:00",
  packagePath: "",
  saved: true,
  recoveredAutosave: false,
  edit,
  pointers: [],
  clickEvents: [],
};
const summary = { projectDir, name: loaded.name, createdAt: loaded.createdAt, updatedAt: loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", clicks: 0, saved: true };

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
const consoleErrors = [];
const failedRequests = [];
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("requestfailed", (request) => {
  if (request.resourceType() !== "media" || request.failure()?.errorText !== "net::ERR_ABORTED") failedRequests.push(`${request.url()} ${request.failure()?.errorText}`);
});
await page.addInitScript(({ summary, loaded }) => {
  let callbackId = 1;
  const callbacks = new Map();
  window.__updateQa = { checks: 0, saves: 0, downloads: 0, installs: 0 };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command, args) {
      if (command === "plugin:app|version") return "0.3.2";
      if (command === "plugin:updater|check") {
        window.__updateQa.checks += 1;
        return { rid: 41, currentVersion: "0.3.2", version: "0.3.3", date: "2026-08-28T12:10:00Z", body: "보관함과 커서 개선\n앱 안에서 안전하게 업데이트", rawJson: {} };
      }
      if (command === "plugin:updater|download") {
        window.__updateQa.downloads += 1;
        const callback = callbacks.get(args.onEvent.id);
        callback({ index: 0, message: { event: "Started", data: { contentLength: 1000 } } });
        callback({ index: 1, message: { event: "Progress", data: { chunkLength: 400 } } });
        await new Promise((resolve) => setTimeout(resolve, 180));
        callback({ index: 2, message: { event: "Progress", data: { chunkLength: 600 } } });
        callback({ index: 3, message: { event: "Finished" } });
        return 42;
      }
      if (command === "plugin:updater|install") { window.__updateQa.installs += 1; return null; }
      if (command === "plugin:resources|close") return null;
      if (command === "recover_incomplete_projects") return { recovered: 0, pending: 0, failed: [] };
      if (command === "list_projects") return [summary];
      if (command === "load_project") return loaded;
      if (command === "save_project") { window.__updateQa.saves += 1; return `${loaded.project.projectDir}/업데이트_안전성.heukcap`; }
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { summary, loaded });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.locator(".library-grid article").getByRole("button", { name: "열기" }).click();
await page.locator(".library-modal").waitFor({ state: "detached" });
await page.getByLabel("프로젝트 이름").fill("업데이트 직전 저장 QA");

await page.getByRole("button", { name: "업데이트", exact: true }).click();
await page.getByRole("heading", { name: "흙캡 0.3.3 업데이트" }).waitFor();
await page.getByText("현재 0.3.2").waitFor();
await page.getByText("앱 안에서 안전하게 업데이트").waitFor();
page.once("dialog", (dialog) => dialog.accept());
await page.getByRole("button", { name: "저장 후 업데이트" }).click();
await page.getByText(/40% 내려받음|다운로드 완료/).waitFor();
if (await page.getByRole("button", { name: /녹화 시작/ }).isEnabled()) throw new Error("recording remained enabled during update download");
await page.getByRole("heading", { name: "설치 프로그램 시작 중" }).waitFor();

const qa = await page.evaluate(() => window.__updateQa);
if (qa.checks !== 1 || qa.saves !== 1 || qa.downloads !== 1 || qa.installs !== 1) throw new Error(`unexpected updater flow: ${JSON.stringify(qa)}`);
const screenshot = path.resolve("tests/update-smoke.png");
await page.screenshot({ path: screenshot, fullPage: true });
await browser.close();

console.log(JSON.stringify({ qa, consoleErrors, failedRequests, screenshot }, null, 2));
if (consoleErrors.length || failedRequests.length) throw new Error("console/network error");
