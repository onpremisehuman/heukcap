import { chromium } from "@playwright/test";
import path from "node:path";

const baseUrl = process.argv[2] || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const results = [];

for (const target of [
  { name: "desktop", width: 1440, height: 940 },
  { name: "compact", width: 1120, height: 760 },
]) {
  const page = await browser.newPage({ viewport: { width: target.width, height: target.height } });
  const consoleErrors = [];
  const failedRequests = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("requestfailed", (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText}`));
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "녹화 대상 선택" }).click();
  await page.getByRole("button", { name: "영역 지정" }).click();
  await page.getByRole("button", { name: "녹화 대상 선택" }).click();
  await page.getByLabel("출력 화면").selectOption("vertical");
  await page.getByRole("button", { name: "화면 채우기" }).click();
  await page.getByRole("button", { name: /움직임/ }).click();
  await page.getByRole("button", { name: /라임 포인트/ }).click();
  await page.getByRole("button", { name: /스파크/ }).click();
  await page.getByLabel("진입 속도").fill("0.75");
  const motionScreenshot = path.resolve(`tests/ui-${target.name}-motion.png`);
  await page.screenshot({ path: motionScreenshot, fullPage: true });
  await page.getByRole("button", { name: /자막/ }).click();
  await page.getByRole("button", { name: /시퀀스/ }).click();
  await page.getByRole("button", { name: /스타일/ }).click();
  const selectorGeometry = await page.evaluate(async () => {
    const { regionFromSelection, windowOverlayRect } = await import("/src/RegionSelector.tsx");
    const preview = { x: -1920, y: 0, width: 3840, height: 1080, imagePath: "unused" };
    return {
      clampedRegion: regionFromSelection(
        { x: 0, y: 0, width: 1920, height: 1080, imagePath: "unused" },
        { left: 6, top: 5, width: 1920, height: 1022 },
        1920,
        1080,
      ),
      leftMonitor: windowOverlayRect(preview, { title: "왼쪽 창", handle: 1, x: -1920, y: 0, width: 1920, height: 1080 }),
      clippedWindow: windowOverlayRect(preview, { title: "경계 창", handle: 2, x: 1800, y: 900, width: 400, height: 400 }),
      outsideWindow: windowOverlayRect(preview, { title: "화면 밖", handle: 3, x: 5000, y: 0, width: 400, height: 400 }),
    };
  });
  const metrics = await page.evaluate(() => ({
    title: document.title,
    bodyWidth: document.body.scrollWidth,
    viewportWidth: window.innerWidth,
    bodyHeight: document.body.scrollHeight,
    viewportHeight: window.innerHeight,
    selectedCanvas: document.querySelector("select")?.value,
    stageAspect: getComputedStyle(document.querySelector(".stage")).aspectRatio,
    appName: document.querySelector(".brand-block strong")?.textContent,
    overflowX: document.body.scrollWidth > window.innerWidth,
    overflowY: document.body.scrollHeight > window.innerHeight,
  }));
  const screenshot = path.resolve(`tests/ui-${target.name}.png`);
  await page.screenshot({ path: screenshot, fullPage: true });
  results.push({ target, metrics, selectorGeometry, consoleErrors, failedRequests, screenshot, motionScreenshot });
  await page.close();
}

await browser.close();
console.log(JSON.stringify(results, null, 2));
for (const result of results) {
  if (result.consoleErrors.length || result.failedRequests.length) throw new Error(`${result.target.name}: console/network error`);
  if (result.metrics.overflowX || result.metrics.overflowY) throw new Error(`${result.target.name}: viewport overflow`);
  if (!result.metrics.appName?.startsWith("흙캡 v0.4.6") || !result.metrics.title.startsWith("흙캡")) throw new Error(`${result.target.name}: product name/version mismatch`);
  const { clampedRegion, leftMonitor, clippedWindow, outsideWindow } = result.selectorGeometry;
  if (clampedRegion.x + clampedRegion.width > 1920 || clampedRegion.y + clampedRegion.height > 1080) throw new Error(`${result.target.name}: selected region overflow`);
  if (!leftMonitor || leftMonitor.left !== 0 || leftMonitor.width !== 50) throw new Error(`${result.target.name}: negative monitor overlay mismatch`);
  if (!clippedWindow || clippedWindow.left < 0 || clippedWindow.top < 0 || clippedWindow.left + clippedWindow.width > 100 || clippedWindow.top + clippedWindow.height > 100) throw new Error(`${result.target.name}: clipped window overlay overflow`);
  if (outsideWindow !== null) throw new Error(`${result.target.name}: offscreen window should be ignored`);
}
