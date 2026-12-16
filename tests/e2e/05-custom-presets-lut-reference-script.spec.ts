import { APIRequestContext, Page, expect, test } from "@playwright/test";
import sharp from "sharp";
import {
  attachErrorTracker,
  E2E_STUB_URL,
  resetProviderStub,
} from "./helpers/studio-helpers";
import {
  BUILT_IN_WORKFLOW_PRESETS,
  CUSTOM_PRESET_PREFIX,
  PROMPT_STARTERS,
  cloneBuiltInPresetSlots,
} from "@/lib/grids/preset-catalog";

interface PresetDto {
  id: string;
  name: string;
  description: string;
  slots: Array<{ frame_index: number; shot_type: string; focal_length_mm?: number; camera_azimuth_deg?: number }>;
}

/** A complete 2x2x2 identity .cube 3D LUT with a title. */
const VALID_CUBE_LUT = [
  'TITLE "E2E Warm Grade"',
  "LUT_3D_SIZE 2",
  "0.0 0.0 0.0",
  "1.0 0.0 0.0",
  "0.0 1.0 0.0",
  "1.0 1.0 0.0",
  "0.0 0.0 1.0",
  "1.0 0.0 1.0",
  "0.0 1.0 1.0",
  "1.0 1.0 1.0",
  "",
].join("\n");

/** Declares 2^3 = 8 entries but carries only 3. */
const TRUNCATED_CUBE_LUT = ["LUT_3D_SIZE 2", "0.0 0.0 0.0", "1.0 0.0 0.0", "0.0 1.0 0.0", ""].join("\n");

function decodeDataUrlText(dataUrl: string): string {
  const match = dataUrl.match(/^data:[^,]*;base64,(.*)$/);
  if (!match) throw new Error(`not a base64 data URL: ${dataUrl.slice(0, 40)}`);
  return Buffer.from(match[1], "base64").toString("utf8");
}

async function listPresets(request: APIRequestContext): Promise<PresetDto[]> {
  const res = await request.get("/api/presets");
  expect(res.ok()).toBe(true);
  return (await res.json()).data as PresetDto[];
}

/** Requests the page sends to the custom preset API with a body-changing method. */
function trackPresetWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/presets") && req.method() !== "GET") {
      writes.push(`${req.method()} ${new URL(req.url()).pathname}`);
    }
  });
  return writes;
}

async function waitForNineTiles(page: Page): Promise<void> {
  for (let slot = 1; slot <= 9; slot++) {
    const img = page.getByTestId(`grid-tile-image-${slot}`);
    await expect(img).toBeVisible({ timeout: 45_000 });
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
}

test.describe("GridForge Studio V2 — Prompt Starters, Custom Preset Builder, .cube LUT, Reference Anchor, SSE Progress & Script Importer", () => {
  test.beforeEach(async ({ request }) => {
    await resetProviderStub(request);
  });

  test("builds, edits, generates with and deletes a custom preset, with a .cube LUT, a reference anchor and live SSE progress", async ({
    page,
    request,
  }) => {
    const errors = attachErrorTracker(page);
    const presetWrites = trackPresetWrites(page);
    const presetName = `E2E Orbit Preset ${Date.now()}`;
    await page.goto("/");

    // Prompt starters fill the prompt and switch preset and aspect ratio together
    const starter = PROMPT_STARTERS.find((entry) => entry.id === "espresso-ad")!;
    await page.getByTestId("prompt-starter-espresso-ad").click();
    await expect(page.getByTestId("director-prompt-input")).toHaveValue(starter.prompt);
    await expect(page.getByTestId("director-preset-select")).toHaveValue(starter.preset);
    await expect(page.getByTestId("director-aspect-select")).toHaveValue(starter.aspectRatio);
    await expect(page.getByTestId(`preset-chip-${starter.preset}`)).toHaveAttribute("aria-pressed", "true");

    // --- Custom preset builder: invalid drafts are rejected in the modal and never reach the API ---
    await page.getByTestId("open-custom-preset-builder").click();
    const builder = page.getByTestId("custom-preset-builder-modal");
    await expect(builder).toBeVisible();
    await expect(page.getByTestId("custom-preset-name")).toHaveValue("");
    for (let slot = 1; slot <= 9; slot++) {
      await expect(page.getByTestId(`custom-preset-slot-${slot}`)).toBeVisible();
    }
    await page.getByTestId("custom-preset-save").click();
    await expect(page.getByTestId("custom-preset-error")).toContainText("Preset name is required");

    await page.getByTestId("custom-preset-name").fill(presetName);
    await page.getByTestId("custom-preset-description").fill("Orbit-heavy coverage for E2E");

    // Seeding from a template replaces all 9 slots
    const animeSlots = cloneBuiltInPresetSlots("anime_animation");
    await page.getByTestId("custom-preset-template-select").selectOption("anime_animation");
    await page.getByTestId("custom-preset-apply-template").click();
    await expect(page.getByTestId("custom-preset-slot-1-shot-type")).toHaveValue(animeSlots[0].shot_type);
    await expect(page.getByTestId("custom-preset-slot-9-lens")).toHaveValue(animeSlots[8].lens_and_camera);

    await page.getByTestId("custom-preset-slot-3-shot-type").fill("");
    await page.getByTestId("custom-preset-save").click();
    await expect(page.getByTestId("custom-preset-error")).toContainText("Slot 3: shot_type must be 1 to 200 characters");
    await page.getByTestId("custom-preset-slot-3-shot-type").fill("E2E Signature Orbit Shot");
    await expect(page.getByTestId("custom-preset-error")).toHaveCount(0);
    await page.getByTestId("custom-preset-slot-8-lens").fill("   ");
    await page.getByTestId("custom-preset-save").click();
    await expect(page.getByTestId("custom-preset-error")).toContainText(
      "Slot 8: lens_and_camera must be 1 to 200 characters"
    );
    await page.getByTestId("custom-preset-slot-8-lens").fill("40mm anamorphic, f/2.8, slow orbit");
    await expect(builder).toBeVisible();
    expect(presetWrites).toEqual([]);

    // --- Create ---
    await page.getByTestId("custom-preset-slot-3-focal").fill("85");
    await page.getByTestId("custom-preset-slot-3-azimuth").fill("40");
    const createRequest = page.waitForRequest(
      (req) => new URL(req.url()).pathname === "/api/presets" && req.method() === "POST"
    );
    const createResponse = page.waitForResponse(
      (res) => new URL(res.url()).pathname === "/api/presets" && res.request().method() === "POST"
    );
    await page.getByTestId("custom-preset-save").click();
    const createBody = (await createRequest).postDataJSON() as PresetDto;
    expect(createBody.name).toBe(presetName);
    expect(createBody.slots).toHaveLength(9);
    expect(createBody.slots[2]).toMatchObject({
      frame_index: 3,
      shot_type: "E2E Signature Orbit Shot",
      focal_length_mm: 85,
      camera_azimuth_deg: 40,
    });
    expect(createBody.slots[0].shot_type).toBe(animeSlots[0].shot_type);
    const created = await createResponse;
    expect(created.status()).toBe(201);
    const presetId = String((await created.json()).data.id);
    const presetValue = `${CUSTOM_PRESET_PREFIX}${presetId}`;

    // The saved preset becomes the active one in the command bar and in the director select
    await expect(builder).toBeHidden();
    const customChip = page.getByTestId(`preset-chip-custom-${presetId}`);
    await expect(customChip).toContainText(presetName);
    await expect(customChip).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("director-preset-select")).toHaveValue(presetValue);
    await expect(page.getByTestId(`preset-chip-${starter.preset}`)).toHaveAttribute("aria-pressed", "false");
    const storedAfterCreate = (await listPresets(request)).find((preset) => preset.id === presetId);
    expect(storedAfterCreate?.name).toBe(presetName);
    expect(storedAfterCreate?.slots.find((slot) => slot.frame_index === 3)?.shot_type).toBe("E2E Signature Orbit Shot");

    // --- Edit ---
    await page.getByTestId(`edit-custom-preset-${presetId}`).click();
    await expect(builder).toBeVisible();
    await expect(page.getByTestId("custom-preset-name")).toHaveValue(presetName);
    await expect(page.getByTestId("custom-preset-slot-3-shot-type")).toHaveValue("E2E Signature Orbit Shot");
    await expect(page.getByTestId("custom-preset-slot-3-focal")).toHaveValue("85");
    const renamed = `${presetName} v2`;
    await page.getByTestId("custom-preset-name").fill(renamed);
    await page.getByTestId("custom-preset-slot-7-shot-type").fill("E2E Macro Insert");
    const patchRequest = page.waitForRequest(
      (req) => new URL(req.url()).pathname === `/api/presets/${presetId}` && req.method() === "PATCH"
    );
    const patchResponse = page.waitForResponse(
      (res) => new URL(res.url()).pathname === `/api/presets/${presetId}` && res.request().method() === "PATCH"
    );
    await page.getByTestId("custom-preset-save").click();
    const patchBody = (await patchRequest).postDataJSON() as PresetDto;
    expect(patchBody.name).toBe(renamed);
    expect(patchBody.slots[6].shot_type).toBe("E2E Macro Insert");
    expect((await patchResponse).status()).toBe(200);
    await expect(builder).toBeHidden();
    await expect(customChip).toContainText(renamed);
    await expect(page.getByTestId("director-preset-select")).toHaveValue(presetValue);
    const storedAfterEdit = (await listPresets(request)).find((preset) => preset.id === presetId);
    expect(storedAfterEdit?.name).toBe(renamed);
    expect(storedAfterEdit?.slots.find((slot) => slot.frame_index === 7)?.shot_type).toBe("E2E Macro Insert");
    expect(presetWrites).toEqual(["POST /api/presets", `PATCH /api/presets/${presetId}`]);

    // --- .cube LUT selector: malformed file and unsafe URLs are rejected, a valid file is accepted ---
    await page.getByTestId("cube-lut-file-input").setInputFiles({
      name: "truncated.cube",
      mimeType: "text/plain",
      buffer: Buffer.from(TRUNCATED_CUBE_LUT),
    });
    await expect(page.getByTestId("cube-lut-error")).toContainText(
      "Incomplete .cube data: expected 8 RGB entries for size 2^3, found 3"
    );
    await expect(page.getByTestId("cube-lut-pill")).toHaveCount(0);

    await page.getByTestId("cube-lut-url-input").fill("http://127.0.0.1/internal.cube");
    await expect(page.getByTestId("cube-lut-error")).toContainText('Unsupported URL scheme "http:"');
    await expect(page.getByTestId("cube-lut-pill")).toHaveCount(0);
    await page.getByTestId("cube-lut-url-input").fill("https://localhost/grade.cube");
    await expect(page.getByTestId("cube-lut-error")).toContainText('Host "localhost" is not a public host');
    await expect(page.getByTestId("cube-lut-pill")).toHaveCount(0);
    await page.getByTestId("cube-lut-url-input").fill("");
    await expect(page.getByTestId("cube-lut-error")).toHaveCount(0);

    await page.getByTestId("cube-lut-file-input").setInputFiles({
      name: "warm-grade.cube",
      mimeType: "text/plain",
      buffer: Buffer.from(VALID_CUBE_LUT),
    });
    await expect(page.getByTestId("cube-lut-pill")).toContainText("E2E Warm Grade • 2³ (8 pts)");
    await expect(page.getByTestId("cube-lut-error")).toHaveCount(0);
    await page.getByTestId("lut-select").selectOption("cinematic_teal_orange");

    // --- Reference anchor: a non-image is refused, an uploaded image exposes the anchor slot ---
    await expect(page.getByTestId("anchor-slot-select")).toHaveCount(0);
    await page.getByTestId("reference-image-file-input").setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not an image"),
    });
    await expect(page.getByText("Please select an image file (PNG, JPEG, or WebP).")).toBeVisible();
    await expect(page.getByTestId("anchor-slot-select")).toHaveCount(0);

    const referencePng = await sharp({
      create: { width: 96, height: 54, channels: 3, background: { r: 200, g: 40, b: 40 } },
    })
      .png()
      .toBuffer();
    await page.getByTestId("reference-image-file-input").setInputFiles({
      name: "hero-reference.png",
      mimeType: "image/png",
      buffer: referencePng,
    });
    const referenceDataUrl = `data:image/png;base64,${referencePng.toString("base64")}`;
    await expect(page.getByTestId("reference-image-url-input")).toHaveValue(referenceDataUrl);
    await expect(page.getByText("Please select an image file (PNG, JPEG, or WebP).")).toHaveCount(0);
    await expect(page.getByTestId("anchor-slot-select")).toHaveValue("5");
    await page.getByTestId("anchor-slot-select").selectOption("3");

    // --- Generate: hold some tile renders so the SSE progress is seen moving, not just finished ---
    await expect(page.getByTestId("sse-progress-bar")).toHaveCount(0);
    const delayRes = await request.post(`${E2E_STUB_URL}/__stub/delay`, {
      data: { provider: "fal", ms: 2500, times: 4 },
    });
    expect(delayRes.ok()).toBe(true);

    const generateRequest = page.waitForRequest(
      (req) => req.url().includes("/api/grids/generate") && req.method() === "POST"
    );
    const generateResponse = page.waitForResponse(
      (res) => res.url().includes("/api/grids/generate") && res.request().method() === "POST"
    );
    await page.getByTestId("generate-grid-btn").click();

    const payload = (await generateRequest).postDataJSON() as Record<string, unknown>;
    expect(payload).toMatchObject({
      userPrompt: starter.prompt,
      workflowPreset: "custom",
      customPresetId: presetId,
      aspectRatio: starter.aspectRatio,
      colorLut: "cinematic_teal_orange",
      referenceImageUrl: referenceDataUrl,
      anchorSlot: 3,
    });
    expect(decodeDataUrlText(String(payload.customLutUrl))).toBe(VALID_CUBE_LUT);
    const generated = await generateResponse;
    expect(generated.status()).toBe(201);
    const gridId = String((await generated.json()).gridId);

    // While tiles stream in there is exactly one progress bar and its count climbs to 9
    const progressBar = page.getByTestId("sse-progress-bar");
    const progressCount = page.getByTestId("sse-progress-count");
    await expect(progressBar).toHaveCount(1);
    await expect(progressBar).toBeVisible();
    await expect(page.getByTestId("sse-status-pill")).toContainText("SSE:");
    const seenCounts: number[] = [];
    await expect
      .poll(
        async () => {
          const text = (await progressCount.textContent()) ?? "";
          const match = text.match(/^(\d) \/ 9 rendered$/);
          expect(match, `unexpected progress text "${text}"`).not.toBeNull();
          const count = Number(match![1]);
          if (seenCounts.at(-1) !== count) seenCounts.push(count);
          return count;
        },
        { timeout: 45_000, intervals: [50] }
      )
      .toBe(9);
    expect(seenCounts[0]).toBeLessThan(9);
    expect(seenCounts.some((count) => count > 0 && count < 9)).toBe(true);
    expect([...seenCounts].sort((a, b) => a - b)).toEqual(seenCounts);

    await waitForNineTiles(page);
    await expect(page.getByTestId("sse-status-pill")).toContainText("Real-time SSE Active");
    await expect(progressBar).toHaveCount(1);
    await expect(progressCount).toHaveText("9 / 9 rendered");

    // The grid was planned with the custom preset, the uploaded LUT and the reference anchored on slot 3
    const gridRes = await request.get(`/api/grids/${gridId}`);
    expect(gridRes.ok()).toBe(true);
    const grid = (await gridRes.json()).data as {
      workflowPreset: string;
      customPresetId: string | null;
      customLutUrl: string | null;
      colorLut: string;
      anchorSlot: number;
      referenceImageUrl: string | null;
      aspectRatio: string;
      frames: Array<{ frameIndex: number; isAnchorReference: boolean }>;
    };
    expect(grid.workflowPreset).toBe("custom");
    expect(grid.customPresetId).toBe(presetId);
    expect(decodeDataUrlText(String(grid.customLutUrl))).toBe(VALID_CUBE_LUT);
    expect(grid.referenceImageUrl).toBe(referenceDataUrl);
    expect(grid.colorLut).toBe("cinematic_teal_orange");
    expect(grid.aspectRatio).toBe(starter.aspectRatio);
    expect(grid.anchorSlot).toBe(3);
    expect(grid.frames.filter((frame) => frame.isAnchorReference).map((frame) => frame.frameIndex)).toEqual([3]);

    // ...and the director LLM was briefed with the edited custom slots, not a built-in template
    const stubRes = await request.get(`${E2E_STUB_URL}/__stub/requests`);
    expect(stubRes.ok()).toBe(true);
    const directorBriefs = ((await stubRes.json()).requests as Array<{ provider: string; userMessage?: string }>)
      .filter((entry) => entry.provider === "openai" && typeof entry.userMessage === "string")
      .map((entry) => entry.userMessage as string);
    const customBrief = directorBriefs.find((brief) => brief.includes("Custom Preset Slot Definitions:"));
    expect(customBrief, "the director request should list the custom preset slots").toBeDefined();
    expect(customBrief).toContain("Workflow Preset: custom");
    expect(customBrief).toMatch(/- Frame 3: E2E Signature Orbit Shot \([^\n]*\), 85mm, [^\n]*Azimuth: 40°/);
    expect(customBrief).toContain("- Frame 7: E2E Macro Insert (");
    expect(customBrief).toContain(`- Frame 1: ${animeSlots[0].shot_type} (`);
    expect(customBrief).toContain("Anchor Slot: Frame 3");

    // --- Delete ---
    await page.getByTestId(`edit-custom-preset-${presetId}`).click();
    await expect(builder).toBeVisible();
    const deleteResponse = page.waitForResponse(
      (res) => new URL(res.url()).pathname === `/api/presets/${presetId}` && res.request().method() === "DELETE"
    );
    await page.getByTestId("custom-preset-delete").click();
    expect((await deleteResponse).status()).toBe(200);
    await expect(builder).toBeHidden();
    await expect(customChip).toHaveCount(0);
    await expect(page.getByTestId("director-preset-select")).toHaveValue("cinematic_default");
    await expect(page.getByTestId("director-preset-select").locator(`option[value="${presetValue}"]`)).toHaveCount(0);
    expect((await listPresets(request)).some((preset) => preset.id === presetId)).toBe(false);
    expect(presetWrites).toEqual([
      "POST /api/presets",
      `PATCH /api/presets/${presetId}`,
      `DELETE /api/presets/${presetId}`,
    ]);

    errors.assertNoErrors();
  });

  test("script importer previews and generates scene grids with a custom preset and an uploaded .cube LUT", async ({
    page,
    request,
  }) => {
    const errors = attachErrorTracker(page);
    const presetName = `E2E Script Preset ${Date.now()}`;
    const createRes = await request.post("/api/presets", {
      data: {
        name: presetName,
        description: "Custom coverage for script scenes",
        slots: cloneBuiltInPresetSlots("narrative_storyboard"),
      },
    });
    expect(createRes.status()).toBe(201);
    const presetId = String((await createRes.json()).data.id);
    const presetValue = `${CUSTOM_PRESET_PREFIX}${presetId}`;

    try {
      await page.goto("/");
      await expect(page.getByTestId(`preset-chip-custom-${presetId}`)).toBeVisible();

      await page.getByTestId("open-script-importer").click();
      const modal = page.getByTestId("script-importer-modal");
      await expect(modal).toBeVisible();
      await expect(page.getByTestId("script-preview-btn")).toBeDisabled();
      await expect(page.getByTestId("script-generate-btn")).toBeDisabled();

      await page.getByTestId("script-sample-screenplay").click();
      const scriptText = await page.getByTestId("script-text-input").inputValue();
      expect(scriptText.trim().length).toBeGreaterThan(200);
      await expect(page.getByTestId("script-preview-btn")).toBeEnabled();

      // The modal offers the saved custom preset next to the 7 built-in ones
      const presetSelect = page.getByTestId("script-preset-select");
      await expect(presetSelect.locator("option")).toHaveCount(BUILT_IN_WORKFLOW_PRESETS.length + (await listPresets(request)).length);
      await presetSelect.selectOption(presetValue);
      await expect(presetSelect).toHaveValue(presetValue);

      // Its own .cube selector validates and accepts files independently of the Studio one
      await page.getByTestId("script-cube-lut-file-input").setInputFiles({
        name: "truncated.cube",
        mimeType: "text/plain",
        buffer: Buffer.from(TRUNCATED_CUBE_LUT),
      });
      await expect(page.getByTestId("script-cube-lut-error")).toContainText("Incomplete .cube data");
      await page.getByTestId("script-cube-lut-file-input").setInputFiles({
        name: "warm-grade.cube",
        mimeType: "text/plain",
        buffer: Buffer.from(VALID_CUBE_LUT),
      });
      await expect(page.getByTestId("script-cube-lut-pill")).toContainText("E2E Warm Grade • 2³ (8 pts)");
      await expect(page.getByTestId("script-cube-lut-error")).toHaveCount(0);
      await expect(page.getByTestId("cube-lut-pill")).toHaveCount(0);

      // --- Preview ---
      const previewRequest = page.waitForRequest(
        (req) => req.url().includes("/api/scripts/parse-to-grids") && req.method() === "POST"
      );
      const previewResponse = page.waitForResponse(
        (res) => res.url().includes("/api/scripts/parse-to-grids") && res.request().method() === "POST"
      );
      await page.getByTestId("script-preview-btn").click();
      const previewBody = (await previewRequest).postDataJSON() as Record<string, unknown>;
      expect(previewBody).toMatchObject({
        planOnly: true,
        scriptText,
        workflowPreset: "custom",
        customPresetId: presetId,
      });
      expect(decodeDataUrlText(String(previewBody.customLutUrl))).toBe(VALID_CUBE_LUT);
      const previewRes = await previewResponse;
      expect(previewRes.status()).toBe(200);
      const previewJson = (await previewRes.json()) as {
        scriptTitle: string;
        detectedFormat: string;
        globalContinuity: Record<string, string>;
        scenes: Array<{ scene_index: number; scene_title: string; beats: unknown[] }>;
      };
      expect(previewJson.scenes.length).toBeGreaterThanOrEqual(2);

      await expect(page.getByTestId("script-preview-results")).toBeVisible();
      for (const scene of previewJson.scenes) {
        await expect(page.getByTestId(`script-preview-scene-${scene.scene_index}`)).toContainText(
          `Scene ${scene.scene_index}: ${scene.scene_title}`
        );
        await expect(page.getByTestId(`script-scene-checkbox-${scene.scene_index}`)).toBeChecked();
      }
      await expect(page.getByTestId("script-generate-btn")).toContainText(
        `Generate Sequential Grids (${previewJson.scenes.length})`
      );

      // Drop the first scene; only the remaining ones are generated
      const dropped = previewJson.scenes[0];
      const kept = previewJson.scenes.slice(1);
      await page.getByTestId(`script-scene-checkbox-${dropped.scene_index}`).uncheck();
      await expect(page.getByTestId("script-generate-btn")).toContainText(`Generate Sequential Grids (${kept.length})`);

      // The breakdown was built for 16:9; under another aspect ratio the preview is withdrawn, and
      // it returns with its scene selection once the previewed settings are restored
      await expect(page.getByTestId("script-preview-stale")).toHaveCount(0);
      await page.getByTestId("script-aspect-select").selectOption("9:16");
      await expect(page.getByTestId("script-preview-results")).toHaveCount(0);
      await expect(page.getByTestId("script-preview-stale")).toBeVisible();
      await expect(page.getByTestId("script-generate-btn")).toHaveText("Generate Sequential Grids");
      await page.getByTestId("script-aspect-select").selectOption("16:9");
      await expect(page.getByTestId("script-preview-stale")).toHaveCount(0);
      await expect(page.getByTestId("script-preview-results")).toBeVisible();
      await expect(page.getByTestId(`script-scene-checkbox-${dropped.scene_index}`)).not.toBeChecked();
      await expect(page.getByTestId("script-generate-btn")).toContainText(`Generate Sequential Grids (${kept.length})`);

      // --- Generate ---
      const generateRequest = page.waitForRequest(
        (req) => req.url().includes("/api/scripts/parse-to-grids") && req.method() === "POST"
      );
      const generateResponse = page.waitForResponse(
        (res) => res.url().includes("/api/scripts/parse-to-grids") && res.request().method() === "POST"
      );
      await page.getByTestId("script-generate-btn").click();
      const generateBody = (await generateRequest).postDataJSON() as Record<string, unknown>;
      expect(generateBody).toMatchObject({
        planOnly: false,
        workflowPreset: "custom",
        customPresetId: presetId,
        selectedSceneIndexes: kept.map((scene) => scene.scene_index),
      });
      // The previewed breakdown travels back, so the server does not run a second, independent one
      expect(generateBody.previewedBreakdown).toEqual({
        script_title: previewJson.scriptTitle,
        detected_format: previewJson.detectedFormat,
        global_continuity: previewJson.globalContinuity,
        scenes: previewJson.scenes,
      });
      expect(decodeDataUrlText(String(generateBody.customLutUrl))).toBe(VALID_CUBE_LUT);
      const generateRes = await generateResponse;
      expect(generateRes.status()).toBe(201);
      const generateJson = (await generateRes.json()) as {
        grids: Array<{ gridId: string; sceneIndex: number; sceneTitle: string }>;
      };
      expect(generateJson.grids.map((grid) => grid.sceneIndex)).toEqual(kept.map((scene) => scene.scene_index));
      expect(generateJson.grids.map((grid) => grid.sceneTitle)).toEqual(kept.map((scene) => scene.scene_title));

      // The modal closes and the studio follows the first generated scene
      await expect(modal).toBeHidden();
      const strip = page.getByTestId("script-sequence-strip");
      await expect(strip).toBeVisible();
      for (const scene of kept) {
        await expect(page.getByTestId(`script-scene-tab-${scene.scene_index}`)).toContainText(scene.scene_title);
      }
      await expect(page.getByTestId(`script-scene-tab-${dropped.scene_index}`)).toHaveCount(0);
      await waitForNineTiles(page);
      await expect(page.getByTestId("sse-progress-count")).toHaveText("9 / 9 rendered");

      // Every generated scene grid carries the custom preset and the uploaded LUT
      for (const created of generateJson.grids) {
        const gridRes = await request.get(`/api/grids/${created.gridId}`);
        expect(gridRes.ok()).toBe(true);
        const grid = (await gridRes.json()).data as {
          workflowPreset: string;
          customPresetId: string | null;
          customLutUrl: string | null;
        };
        expect(grid.workflowPreset).toBe("custom");
        expect(grid.customPresetId).toBe(presetId);
        expect(decodeDataUrlText(String(grid.customLutUrl))).toBe(VALID_CUBE_LUT);
      }

      // Let the remaining scene grids finish streaming before the preset they use is removed
      for (const created of generateJson.grids) {
        await expect
          .poll(async () => (await (await request.get(`/api/grids/${created.gridId}`)).json()).data.status, {
            timeout: 60_000,
          })
          .toBe("completed");
      }
      errors.assertNoErrors();
    } finally {
      await request.delete(`/api/presets/${presetId}`);
    }
  });
});
