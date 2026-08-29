import { chromium } from "@playwright/test";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const previewImage = path.resolve("design/cursor-review-v1.svg");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });
const consoleErrors = [];
const failedRequests = [];
const completions = [];
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("requestfailed", (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText}`));

await page.addInitScript(({ previewImage }) => {
  let callbackId = 1;
  const callbacks = new Map();
  window.__captureQa = { commands: [], completions: [] };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "capture-selector" }, currentWebview: { label: "capture-selector", windowLabel: "capture-selector" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command, args) {
      window.__captureQa.commands.push(command);
      if (command === "get_capture_selector_payload") {
        const mode = new URLSearchParams(location.search).get("testMode") || "screen";
        return {
          mode,
          preview: { x: -2560, y: 0, width: 5120, height: 1440, imagePath: previewImage },
          screens: [
            { title: "스크린 1", index: 0, x: -2560, y: 0, width: 2560, height: 1440, primary: false },
            { title: "스크린 2 · 주 모니터", index: 1, x: 0, y: 0, width: 2560, height: 1440, primary: true },
          ],
          windows: [
            { title: "교육 자료", handle: 202, x: 320, y: 260, width: 1000, height: 760 },
            { title: "브라우저 시연", handle: 303, x: -2200, y: 180, width: 900, height: 720 },
          ],
        };
      }
      if (command === "complete_capture_selector") {
        window.__captureQa.completions.push(args?.target ?? null);
        return null;
      }
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { previewImage });

async function openMode(mode) {
  await page.goto(`${baseUrl}/?captureSelector=1&testMode=${mode}`, { waitUntil: "networkidle" });
  await page.getByLabel("녹화 대상 화면 선택").waitFor();
}

await openMode("screen");
const header = await page.locator(".region-dialog header").boundingBox();
if (!header || header.x < 720 || header.x + header.width > 1440) throw new Error(`toolbar is not inside the primary screen: ${JSON.stringify(header)}`);
const leftScreen = page.getByRole("button", { name: "스크린 1 선택" });
await leftScreen.hover();
if (!(await leftScreen.evaluate((element) => element.classList.contains("hovered")))) throw new Error("left monitor hover graphic did not activate");
const screenScreenshot = path.resolve("tests/capture-selector-screen.png");
await page.screenshot({ path: screenScreenshot, fullPage: true });
await page.getByRole("button", { name: "스크린 2 · 주 모니터 선택" }).click();
completions.push(await page.evaluate(() => window.__captureQa.completions.at(-1)));

await openMode("window");
await page.mouse.move(900, 420);
const windowHighlight = page.locator(".window-highlight");
await windowHighlight.waitFor();
if (!(await windowHighlight.textContent())?.includes("교육 자료")) throw new Error("window hover did not select the topmost matching window");
const hoverScreenshot = path.resolve("tests/capture-selector-hover.png");
await page.screenshot({ path: hoverScreenshot, fullPage: true });
await page.mouse.click(900, 420);
completions.push(await page.evaluate(() => window.__captureQa.completions.at(-1)));

await openMode("region");
const canvas = page.locator(".region-canvas");
const box = await canvas.boundingBox();
if (!box) throw new Error("selector canvas missing");
await page.mouse.move(box.x + box.width * 0.18, box.y + box.height * 0.25);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.65, { steps: 6 });
await page.mouse.up();
completions.push(await page.evaluate(() => window.__captureQa.completions.at(-1)));

const qa = await page.evaluate(() => window.__captureQa);
await browser.close();

if (!qa.commands.includes("get_capture_selector_payload")) throw new Error("selector payload was not loaded");
const modes = completions.filter(Boolean).map((target) => target.mode);
for (const mode of ["screen", "window", "region"]) if (!modes.includes(mode)) throw new Error(`missing ${mode} completion: ${JSON.stringify(completions)}`);
if (consoleErrors.length || failedRequests.length) throw new Error(`selector console/network error: ${JSON.stringify({ consoleErrors, failedRequests })}`);
console.log(JSON.stringify({ qa, completions, screenScreenshot, hoverScreenshot, consoleErrors, failedRequests }, null, 2));
