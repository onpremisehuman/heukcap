import { chromium } from "@playwright/test";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const mediaPath = path.resolve("design/cursor-review-v1.svg");
const projectDir = "C:\\HeukCapQa\\fixture-project";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
const consoleErrors = [];
const failedRequests = [];

page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
page.on("requestfailed", (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText}`));

await page.addInitScript(({ mediaPath, projectDir }) => {
  let callbackId = 1;
  const callbacks = new Map();
  const project = {
    projectDir,
    mediaPath,
    duration: 12,
    width: 1920,
    height: 1080,
    fps: 30,
    pointerSamples: 0,
    clicks: 0,
    captureMode: "full",
  };
  const summary = {
    projectDir,
    name: "단축키 QA 프로젝트",
    createdAt: "2026-08-29T00:00:00Z",
    updatedAt: "2026-08-29T00:00:00Z",
    duration: 12,
    width: 1920,
    height: 1080,
    captureMode: "full",
    clicks: 0,
    saved: true,
  };
  window.__shortcutQa = { commands: [] };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback) { const id = callbackId++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command) {
      window.__shortcutQa.commands.push(command);
      if (command === "recover_incomplete_projects") return { recovered: 0, pending: 0, failed: [] };
      if (command === "list_projects") return [summary];
      if (command === "load_project") return {
        project,
        name: summary.name,
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        saved: true,
        recoveredAutosave: false,
        edit: {},
        pointers: [],
        clickEvents: [],
      };
      if (command === "autosave_project") return null;
      if (command === "plugin:app|version") return "0.3.4";
      if (command === "plugin:event|listen") return 1;
      if (command === "plugin:event|unlisten") return null;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { mediaPath, projectDir });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("button", { name: "열기" }).click();
await page.locator(".sequence-clip").waitFor();
await page.locator(".timeline-playhead").waitFor();
await page.locator(".stage").click();

async function seekTo(seconds) {
  const ruler = page.getByLabel("재생 위치");
  const box = await ruler.boundingBox();
  if (!box) throw new Error("timeline ruler is missing");
  await page.mouse.click(box.x + box.width * seconds / 12, box.y + box.height / 2);
}

await seekTo(5);
await page.waitForFunction(() => Math.abs(Number(document.querySelector('[aria-label="재생 위치"]')?.getAttribute("aria-valuenow")) - 5) < 0.03);
const playheadAtFive = await page.locator(".timeline-playhead").boundingBox();
if (!playheadAtFive || playheadAtFive.x <= 100) throw new Error("visible timeline playhead did not move to 5 seconds");
await page.locator(".stage").click();
await page.keyboard.press("Control+k");
if (await page.locator(".sequence-clip").count() !== 2) throw new Error("Ctrl+K did not split the clip");

await page.keyboard.press("Control+z");
if (await page.locator(".sequence-clip").count() !== 1) throw new Error("Ctrl+Z did not undo the split");
await page.keyboard.press("Control+Shift+z");
if (await page.locator(".sequence-clip").count() !== 2) throw new Error("Ctrl+Shift+Z did not redo the split");

await page.keyboard.press("c");
await page.getByText("자르기 도구 C", { exact: true }).waitFor();
await page.locator(".sequence-clip").first().click({ position: { x: 100, y: 15 } });
if (await page.locator(".sequence-clip").count() !== 3) throw new Error("C razor click did not split the clip");
await page.keyboard.press("v");
await page.getByText("선택 도구 V", { exact: true }).waitFor();

await page.keyboard.press("Control+t");
const caption = page.getByLabel("자막 내용");
await caption.waitFor();
if (!(await caption.evaluate((element) => element === document.activeElement))) throw new Error("Ctrl+T did not focus the new caption");
await caption.fill("프리미어 단축키 자막");
await page.keyboard.press("Control+Enter");
if (await page.getByLabel("자막 내용").count() !== 2) throw new Error("Ctrl+Enter did not create a caption while typing");
if (!(await page.getByLabel("자막 내용").nth(1).evaluate((element) => element === document.activeElement))) throw new Error("Ctrl+Enter did not focus the next caption");
await page.locator(".stage").click();

await seekTo(4);
await page.locator(".stage").click();
await page.keyboard.press("i");
await seekTo(8);
await page.locator(".stage").click();
await page.keyboard.press("o");
if (await page.locator(".timeline-marks .in").count() !== 1 || await page.locator(".timeline-marks .out").count() !== 1) throw new Error("I/O markers were not created");

await page.keyboard.press("Control+Alt+k");
await page.getByRole("heading", { name: "Premiere 기본 단축키" }).waitFor();
const shortcutScreenshot = path.resolve("tests/premiere-shortcuts.png");
await page.screenshot({ path: shortcutScreenshot, fullPage: true });
await page.getByRole("button", { name: "고정", exact: true }).click();
if (!(await page.locator(".workspace").evaluate((element) => element.classList.contains("shortcut-pinned")))) throw new Error("shortcut panel was not pinned to the workspace");
const pinnedScreenshot = path.resolve("tests/premiere-shortcuts-pinned.png");
await page.screenshot({ path: pinnedScreenshot, fullPage: true });
await page.locator(".stage").click();
const playheadBeforeKey = await page.locator(".timeline-playhead").boundingBox();
await page.keyboard.press("ArrowLeft");
const playheadAfterKey = await page.locator(".timeline-playhead").boundingBox();
if (!playheadBeforeKey || !playheadAfterKey || playheadAfterKey.x >= playheadBeforeKey.x) throw new Error("editing shortcut was blocked by the pinned panel");
await page.keyboard.press("Escape");
if (!(await page.getByRole("heading", { name: "Premiere 기본 단축키" }).count())) throw new Error("pinned shortcut panel closed while editing");
await page.getByRole("button", { name: "닫기", exact: true }).click();
if (await page.getByRole("heading", { name: "Premiere 기본 단축키" }).count()) throw new Error("shortcut panel close button did not work");

const qa = await page.evaluate(() => window.__shortcutQa);
await browser.close();
if (consoleErrors.length || failedRequests.length) throw new Error(`shortcut console/network error: ${JSON.stringify({ consoleErrors, failedRequests })}`);
console.log(JSON.stringify({ qa, shortcutScreenshot, pinnedScreenshot, consoleErrors, failedRequests }, null, 2));
