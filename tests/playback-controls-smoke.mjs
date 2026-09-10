import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const root = path.resolve("tests/fixture_project");
const edit = JSON.parse(fs.readFileSync(path.join(root, "edit.json"), "utf8"));
const projectDir = root.replaceAll("\\", "/");
const loaded = {
  project: {
    projectDir,
    mediaPath: `${projectDir}/media/screen.mp4`,
    duration: 4,
    width: 1280,
    height: 720,
    fps: 25,
    pointerSamples: 0,
    clicks: 0,
    captureMode: "full",
  },
  name: "재생 조작 QA",
  createdAt: "2026-08-28T00:00:00+09:00",
  updatedAt: "2026-08-28T00:00:00+09:00",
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
  const callbacks = new Map();
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command, args) {
      if (command === "list_projects") return [{ projectDir: payload.loaded.project.projectDir, name: payload.loaded.name, createdAt: payload.loaded.createdAt, updatedAt: payload.loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", clicks: 0, saved: true }];
      if (command === "load_project") return payload.loaded;
      if (command === "render_project") { window.__LAST_RENDER_EDIT__ = args.request.edit; return `${payload.loaded.project.projectDir}/exports/speed-test.mp4`; }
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

const scrubber = page.getByLabel("재생 위치");
const time = async () => Number(await scrubber.getAttribute("aria-valuenow"));
const timelineDuration = Number(await scrubber.getAttribute("aria-valuemax"));
const seekTo = async (seconds) => {
  const box = await scrubber.boundingBox();
  if (!box) throw new Error("timeline ruler is missing");
  await page.mouse.click(box.x + box.width * seconds / timelineDuration, box.y + box.height / 2);
};
const formatTimelineTime = (value) => `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.floor(value % 60)).padStart(2, "0")}.${Math.floor((value % 1) * 10)}`;
const expectTime = async (expected, tolerance = 0.015) => {
  const actual = await time();
  if (Math.abs(actual - expected) > tolerance) throw new Error(`expected playhead ${expected}, got ${actual}`);
};

await page.getByLabel("재생 속도").selectOption("1.5");
const videoRate = await page.locator("video").evaluate((video) => video.playbackRate);
if (videoRate !== 1.5) throw new Error(`preview playback rate is ${videoRate}, expected 1.5`);

await page.getByRole("button", { name: "시퀀스" }).click();
await page.getByLabel("최종 영상 속도").selectOption("4");
const finalPreviewRate = await page.locator("video").evaluate((video) => video.playbackRate);
if (finalPreviewRate !== 6) throw new Error(`combined preview playback rate is ${finalPreviewRate}, expected 6`);
const expectedFinalDuration = `${formatTimelineTime(timelineDuration / 4)} 결과물`;
if (!await page.getByText(expectedFinalDuration).isVisible()) throw new Error(`shortened final duration is not shown: ${expectedFinalDuration}`);
await page.getByRole("button", { name: "MP4 내보내기" }).click();
await page.waitForFunction(() => window.__LAST_RENDER_EDIT__?.exportSpeed === 4);

await seekTo(2);
await page.getByRole("button", { name: "이전 프레임" }).click();
await expectTime(1.96);
await page.getByRole("button", { name: "다음 프레임" }).click();
await expectTime(2);
await page.getByRole("button", { name: "10초 앞으로" }).click();
await expectTime(timelineDuration);
await page.getByRole("button", { name: "10초 뒤로" }).click();
await expectTime(0);
await page.keyboard.press("ArrowRight");
await expectTime(0.04);

const textLane = page.locator(".track-lane").nth(4);
const textLaneBox = await textLane.boundingBox();
if (!textLaneBox) throw new Error("text timeline lane is missing");
await textLane.click({ position: { x: textLaneBox.width * 0.75, y: textLaneBox.height / 2 } });
await expectTime(timelineDuration * 0.75, 0.04);

await seekTo(2);
await page.locator(".stage").click({ position: { x: 8, y: 8 } });
await page.keyboard.press("ArrowRight");
await expectTime(2.04);
await page.evaluate(() => {
  for (let index = 0; index < 5; index += 1) document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", repeat: true, bubbles: true }));
});
await expectTime(2.24);
await page.keyboard.press("Shift+ArrowRight");
await expectTime(2.44);
await page.keyboard.press("Home");
await expectTime(0);
await page.keyboard.press("End");
await expectTime(timelineDuration);

await seekTo(2);
await page.locator(".project-head input").focus();
await page.keyboard.press("ArrowRight");
await expectTime(2);

await page.locator(".stage").click({ position: { x: 8, y: 8 } });
await page.keyboard.press("Home");
await page.getByRole("button", { name: "재생", exact: true }).click();
await page.getByRole("button", { name: "일시정지", exact: true }).waitFor();
await page.locator("video").evaluate((video) => video.pause());
await page.waitForFunction(() => {
  const video = document.querySelector("video");
  return video && !video.paused;
});
await page.getByRole("button", { name: "일시정지", exact: true }).click();
await page.getByRole("button", { name: "재생", exact: true }).waitFor();

await seekTo(Math.max(0, timelineDuration - 0.12));
await page.getByRole("button", { name: "재생", exact: true }).click();
await page.waitForFunction(() => Number(document.querySelector('[aria-label="재생 위치"]')?.getAttribute("aria-valuenow") ?? -1) < 0.04, null, { timeout: 3000 });
await page.getByRole("button", { name: "재생", exact: true }).waitFor({ timeout: 3000 });
await expectTime(0, 0.04);

const screenshot = path.resolve("tests/playback-controls-smoke.png");
await page.screenshot({ path: screenshot, fullPage: true });
await browser.close();
console.log(JSON.stringify({ videoRate, consoleErrors, failedRequests, screenshot }, null, 2));
if (consoleErrors.length || failedRequests.length) throw new Error("console/network error");
