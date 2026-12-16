import { APIRequestContext, Download, Page, expect } from "@playwright/test";
import fs from "node:fs/promises";

export const E2E_STUB_URL = process.env.E2E_STUB_URL || "http://127.0.0.1:4019";

export const ALL_BUILTIN_PRESETS = [
  "cinematic_default",
  "youtube_thumbnail",
  "narrative_storyboard",
  "product_commercial",
  "anime_animation",
  "game_environment",
  "architectural_viz",
] as const;

export interface ErrorTracker {
  pageErrors: string[];
  consoleErrors: string[];
  httpErrors: string[];
  assertNoErrors(): void;
}

export function attachErrorTracker(page: Page): ErrorTracker {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const httpErrors: string[] = [];
  let ignoredFaviconConsoleErrors = 0;

  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  page.on("response", (res) => {
    if (res.status() >= 400) {
      if (res.url().endsWith("/favicon.ico")) {
        ignoredFaviconConsoleErrors += 1;
        return;
      }
      httpErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`);
    }
  });

  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    const locUrl = msg.location()?.url ?? "";
    if (text.includes("favicon.ico") || locUrl.endsWith("/favicon.ico")) return;
    if (text.includes("404 (Not Found)") && ignoredFaviconConsoleErrors > 0) {
      ignoredFaviconConsoleErrors -= 1;
      return;
    }
    consoleErrors.push(locUrl ? `${text} (${locUrl})` : text);
  });

  return {
    pageErrors,
    consoleErrors,
    httpErrors,
    assertNoErrors() {
      expect(pageErrors, `Page errors: ${pageErrors.join("; ")}`).toEqual([]);
      expect(consoleErrors, `Console errors: ${consoleErrors.join("; ")}`).toEqual([]);
      expect(httpErrors, `HTTP >= 400 responses: ${httpErrors.join("; ")}`).toEqual([]);
    },
  };
}

export async function resetProviderStub(request: APIRequestContext): Promise<void> {
  const res = await request.post(`${E2E_STUB_URL}/__stub/reset`);
  expect(res.ok(), `Failed to reset provider stub at ${E2E_STUB_URL}`).toBe(true);
}

export async function generateGridAndWait(page: Page, prompt: string): Promise<void> {
  await page.getByTestId("director-prompt-input").fill(prompt);

  const generateResponsePromise = page.waitForResponse(
    (res) => res.url().includes("/api/grids/generate") && res.request().method() === "POST"
  );
  await page.getByTestId("generate-grid-btn").click();
  const genRes = await generateResponsePromise;
  expect(genRes.status()).toBe(201);

  await expect(page.getByTestId("grid-undo")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("sse-status-pill")).toContainText("Real-time SSE Active", {
    timeout: 45_000,
  });

  for (let slot = 1; slot <= 9; slot++) {
    const img = page.getByTestId(`grid-tile-image-${slot}`);
    await expect(img).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  }
}

export async function clickTileToolbarAction(
  page: Page,
  frameIndex: number,
  actionTestId: string
): Promise<void> {
  const tile = page.getByTestId(`grid-tile-${frameIndex}`);
  await tile.scrollIntoViewIfNeeded();
  await tile.hover();
  const btn = page.getByTestId(actionTestId);
  await expect(btn).toBeVisible();
  await btn.click();
}

export async function readDownloadBuffer(download: Download): Promise<Buffer> {
  const filePath = await download.path();
  if (filePath) {
    return fs.readFile(filePath);
  }
  const stream = await download.createReadStream();
  if (!stream) {
    throw new Error(`Download ${download.suggestedFilename()} produced no file path or stream`);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
