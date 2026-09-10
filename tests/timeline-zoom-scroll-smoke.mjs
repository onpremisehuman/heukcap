import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const root = path.resolve("tests/fixture_project");
const edit = JSON.parse(fs.readFileSync(path.join(root, "edit.json"), "utf8"));
edit.trimStart = 0;
edit.trimEnd = 600;
edit.cuts = [];
edit.clips = [{ id: "long-clip", sourceStart: 0, sourceEnd: 600, label: "긴 영상" }];
edit.subtitles = [
  { id: "early", start: 20, end: 28, text: "앞부분" },
  { id: "late", start: 540, end: 550, text: "뒷부분" },
];
const projectDir = root.replaceAll("\\", "/");
const loaded = {
  project: { projectDir, mediaPath: `${projectDir}/media/screen.mp4`, duration: 600, width: 1920, height: 1080, fps: 30, pointerSamples: 0, clicks: 0, captureMode: "full" },
  name: "긴 타임라인 QA",
  createdAt: "2026-08-31T00:00:00+09:00",
  updatedAt: "2026-08-31T00:00:00+09:00",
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
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
await page.addInitScript((payload) => {
  let callbackId = 1;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback() { return callbackId++; },
    unregisterCallback() {},
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command) {
      if (command === "list_projects") return [{ projectDir: payload.loaded.project.projectDir, name: payload.loaded.name, createdAt: payload.loaded.createdAt, updatedAt: payload.loaded.updatedAt, duration: 600, width: 1920, height: 1080, captureMode: "full", clicks: 0, saved: true }];
      if (command === "load_project") return payload.loaded;
      if (command === "autosave_project") return null;
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { loaded });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("button", { name: "열기" }).click();
await page.waitForTimeout(200);

const scroll = page.locator(".timeline-scroll");
const initial = await scroll.evaluate((element) => {
  const canvas = element.querySelector(".timeline-canvas");
  const style = getComputedStyle(element);
  const origin = element.getBoundingClientRect().left + element.scrollLeft;
  const widest = [...element.querySelectorAll("*")].map((child) => ({ className: child.className, right: child.getBoundingClientRect().right + element.scrollLeft - origin })).sort((a, b) => b.right - a.right).slice(0, 3);
  return { clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, canvasWidth: canvas?.getBoundingClientRect().width, paddingLeft: style.paddingLeft, paddingRight: style.paddingRight, boxSizing: style.boxSizing, widest };
});
if (initial.scrollWidth > initial.clientWidth + 32) throw new Error(`fit view unexpectedly starts horizontally scrolled: ${JSON.stringify(initial)}`);

await page.getByLabel("타임라인 확대 배율").fill("7");
await page.waitForTimeout(100);
const expanded = await scroll.evaluate((element) => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }));
if (expanded.scrollWidth <= expanded.clientWidth * 4) throw new Error("timeline zoom did not create a wide scrollable canvas");

await scroll.evaluate((element) => { element.scrollLeft = element.scrollWidth - element.clientWidth; });
const scrolled = await scroll.evaluate((element) => ({ left: element.scrollLeft, max: element.scrollWidth - element.clientWidth }));
if (scrolled.left < scrolled.max - 20) throw new Error(`horizontal scrolling did not reach the end of the timeline: ${JSON.stringify(scrolled)}`);
if (!await page.getByText("뒷부분", { exact: true }).isVisible()) throw new Error("late subtitle is not visible after horizontal scrolling");
const labelMetrics = await page.locator(".timeline-track-labels > span").first().evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return { text: element.textContent, left: rect.left, right: rect.right, width: rect.width };
});
if (labelMetrics.text !== "VIDEO" || labelMetrics.width < 50) throw new Error(`fixed track labels are not intact: ${JSON.stringify(labelMetrics)}`);

const clickLane = page.locator(".track-lane").nth(2);
const laneBox = await clickLane.boundingBox();
const scrollBox = await scroll.boundingBox();
if (!laneBox || !scrollBox) throw new Error("click lane is missing");
await page.mouse.click(scrollBox.x + scrollBox.width - 45, laneBox.y + laneBox.height / 2);
const timeText = await page.locator(".transport-time b").textContent();
if (!timeText?.startsWith("09:")) throw new Error(`timeline seek used the wrong scrolled coordinate: ${timeText}`);
const playhead = await page.locator(".timeline-playhead").boundingBox();
const clickedX = scrollBox.x + scrollBox.width - 45;
if (!playhead || Math.abs(playhead.x - clickedX) > 3) throw new Error(`playhead is not aligned with the shared timeline coordinate: ${JSON.stringify({ playhead, clickedX })}`);

const lateCaption = page.locator(".caption-block").filter({ hasText: "뒷부분" });
const beforeTrim = await lateCaption.boundingBox();
const beforeTrimStyle = await lateCaption.getAttribute("style");
const rightHandle = lateCaption.locator(".caption-trim-handle.right");
const handleBox = await rightHandle.boundingBox();
if (!beforeTrim || !handleBox) throw new Error("caption trim handle is missing");
await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
await page.mouse.down();
await page.mouse.move(handleBox.x + handleBox.width / 2 - 24, handleBox.y + handleBox.height / 2);
await page.mouse.up();
const afterTrim = await lateCaption.boundingBox();
const afterTrimStyle = await lateCaption.getAttribute("style");
if (!afterTrim || Math.abs(afterTrim.x - beforeTrim.x) > 3 || afterTrim.width >= beforeTrim.width - 15) throw new Error(`caption did not resize from its right edge: ${JSON.stringify({ beforeTrim, afterTrim, beforeTrimStyle, afterTrimStyle })}`);

const expandedScreenshot = path.resolve("tests/timeline-zoom-scroll-expanded.png");
await page.screenshot({ path: expandedScreenshot, fullPage: true });

await page.getByRole("button", { name: "전체", exact: true }).click();
await page.waitForTimeout(100);
const fitted = await scroll.evaluate((element) => ({ left: element.scrollLeft, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }));
if (fitted.scrollWidth > fitted.clientWidth + 32) throw new Error(`fit button did not restore the full timeline view: ${JSON.stringify(fitted)}`);

const screenshot = path.resolve("tests/timeline-zoom-scroll-smoke.png");
await page.screenshot({ path: screenshot, fullPage: true });
await browser.close();
console.log(JSON.stringify({ initial, expanded, scrolled, labelMetrics, fitted, timeText, playhead, beforeTrim, afterTrim, consoleErrors, expandedScreenshot, screenshot }, null, 2));
if (consoleErrors.length) throw new Error("console error");
