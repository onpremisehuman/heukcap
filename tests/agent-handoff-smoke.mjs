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
const packagePath = `${projectDir}/제품_소개.heukcap`;
const loaded = {
  project: { projectDir, mediaPath: `${projectDir}/media/screen.mp4`, duration: 4, width: 1280, height: 720, fps: 30, pointerSamples: pointers.length, clicks: clickEvents.length, captureMode: "full", hasAudio: true },
  name: "제품 소개 시연 프로젝트", createdAt: "2026-08-29T10:00:00+09:00", updatedAt: "2026-08-29T10:10:00+09:00", packagePath: "", saved: true, recoveredAutosave: false, edit, pointers, clickEvents,
};
const projects = [{ projectDir, name: loaded.name, createdAt: loaded.createdAt, updatedAt: loaded.updatedAt, duration: 4, width: 1280, height: 720, captureMode: "full", hasAudio: true, clicks: clickEvents.length, saved: true }];

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
await page.addInitScript(({ loaded, projects, packagePath }) => {
  let callbackId = 1;
  window.__copiedAgentPrompt = "";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__copiedAgentPrompt = text; } } });
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback() { return callbackId++; }, unregisterCallback() {}, convertFileSrc(filePath) { return `/@fs/${String(filePath).replaceAll("\\", "/")}`; },
    async invoke(command, args) {
      if (command === "list_projects") return projects;
      if (command === "load_project") return loaded;
      if (command === "save_project") return packagePath;
      if (command === "recover_incomplete_projects") return { recovered: 0, pending: 0, failed: [] };
      if (command === "list_audio_devices") return [];
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}, { loaded, projects, packagePath });

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.getByRole("button", { name: "보관함" }).click();
await page.getByRole("button", { name: "열기" }).click();
await page.getByRole("button", { name: "AI에게 맡기기" }).click();
await page.getByRole("heading", { name: "한 번 녹화한 작업을 AI에게 맡기기" }).waitFor();
await page.getByRole("radio", { name: /자막 \+ 매뉴얼/ }).click();
const handoff = page.getByRole("dialog");
await handoff.getByRole("heading", { name: "현재 자막 1개" }).waitFor();
const reuse = handoff.getByRole("radio", { name: /현재 자막 그대로 사용/ });
if (await reuse.getAttribute("aria-checked") !== "true") throw new Error("existing captions must be reused by default");
await handoff.getByText(/현재 스타일 사용/).waitFor();
await page.screenshot({ path: path.join(screenshots, "agent-handoff.png"), fullPage: true });
await page.getByRole("button", { name: "요청문 복사" }).click();
await page.getByText("요청문을 복사했습니다. 에이전트 대화창에 붙여넣으세요.").waitFor();
const prompt = await page.evaluate(() => window.__copiedAgentPrompt);
if (!prompt.includes(packagePath) || !prompt.includes("외부 API나 클라우드에 업로드하지 말고") || !prompt.includes("현재 자막 1개를 그대로 사용") || !prompt.includes("다시 전사하지 말고") || !prompt.includes("요약·생략·재작성하지 마") || !prompt.includes("자막 누락 여부를 다시 판단하지 마") || !prompt.includes("매뉴얼") || !prompt.includes("빠른 방식") || !prompt.includes("음량을 보수적으로 한 번 보정") || !prompt.includes("중복 검증은 하지 마") || !prompt.includes("개인정보 선별·삭제는 하지 말고") || !prompt.includes("최종 MP4를 한 번 렌더링") || !prompt.includes("현재 자막 스타일:") || !prompt.includes("가로 정렬 가운데") || !prompt.includes("100% 똑같이 나오지 않을 수 있지만") || prompt.includes("음성을 무료 로컬 방식으로 한 번 전사해")) throw new Error(`invalid existing-caption handoff prompt: ${prompt}`);

await handoff.getByRole("radio", { name: /자막 다시 만들기/ }).click();
await handoff.getByRole("radio", { name: "유튜브형", exact: true }).click();
await page.getByRole("button", { name: /요청문 (다시 )?복사/ }).click();
const retranscriptionPrompt = await page.evaluate(() => window.__copiedAgentPrompt);
if (!retranscriptionPrompt.includes("음성을 무료 로컬 방식으로 한 번 전사해") || !retranscriptionPrompt.includes("반복, 짧은 말과 추임새도 삭제하지 말고") || !retranscriptionPrompt.includes("[불명확]") || !retranscriptionPrompt.includes("선택 자막 스타일: 유튜브형")) throw new Error(`invalid retranscription handoff prompt: ${retranscriptionPrompt}`);
await browser.close();
console.log(JSON.stringify({ copied: true, packagePath, promptLength: prompt.length, retranscriptionPromptLength: retranscriptionPrompt.length }, null, 2));
