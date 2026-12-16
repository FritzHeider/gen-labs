import { expect, test } from "@playwright/test";
import {
  attachErrorTracker,
  clickTileToolbarAction,
  generateGridAndWait,
  resetProviderStub,
} from "./helpers/studio-helpers";

test.describe("GridForge Studio V2 — 3D Camera Stage, Brush Inpainting, 4K Upscale & Depth/Cutout", () => {
  test.beforeEach(async ({ request }) => {
    await resetProviderStub(request);
  });

  test("executes 3D camera rig regeneration, brush-mask inpainting, 4K upscaling, and depth/cutout extraction", async ({
    page,
  }) => {
    const errors = attachErrorTracker(page);
    await page.goto("/");

    await generateGridAndWait(
      page,
      "Solar archaeologist inspecting an ancient monolithic compass in golden desert dunes"
    );

    // 1. 3D Spatial Camera Stage on slot 2
    await clickTileToolbarAction(page, 2, "grid-stage3d-2");
    await expect(page.getByTestId("spatial-camera-modal")).toBeVisible();

    const canvasCount = await page.getByTestId("spatial-stage-canvas").count();
    if (canvasCount > 0) {
      await expect(page.getByTestId("spatial-stage-canvas")).toBeVisible();
    } else {
      await expect(page.getByTestId("spatial-stage-fallback")).toBeVisible();
    }
    for (let slot = 1; slot <= 9; slot++) {
      await expect(page.getByTestId(`spatial-slot-${slot}`)).toBeVisible();
    }

    await page.getByTestId("spatial-azimuth-input").fill("35");
    await page.getByTestId("spatial-elevation-input").fill("20");
    await page.getByTestId("spatial-focal-slider").fill("85");
    await page.getByTestId("spatial-aperture-select").selectOption("f/1.4");

    const regenPromise = page.waitForResponse(
      (res) => res.url().includes("/frames/2/regenerate") && res.request().method() === "POST"
    );
    await page.getByTestId("spatial-render-btn").click();
    expect((await regenPromise).status()).toBe(200);
    await expect(page.getByTestId("spatial-stage-success")).toBeVisible();
    await page.getByTestId("spatial-close").click();
    await expect(page.getByTestId("spatial-camera-modal")).toBeHidden();
    await expect(page.getByTestId("grid-before-after-2")).toBeAttached();

    // 2. Brush-Mask Inpainting on slot 3 (verify empty-mask guard then paint + apply)
    await clickTileToolbarAction(page, 3, "grid-inpaint-3");
    await expect(page.getByTestId("inpaint-modal")).toBeVisible();

    const canvas = page.getByTestId("inpaint-canvas");
    await expect(canvas).toBeVisible();
    await expect(page.getByTestId("inpaint-apply")).toBeDisabled();

    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const startX = box!.x + box!.width * 0.35;
    const startY = box!.y + box!.height * 0.4;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + box!.width * 0.25, startY + box!.height * 0.15, { steps: 8 });
    await page.mouse.up();

    await expect(page.getByTestId("inpaint-coverage")).toContainText(/masked (?!0\.0%)\d+\.\d+%/);
    await page.getByTestId("inpaint-prompt").fill("Add glowing brass astrolabe details");
    await expect(page.getByTestId("inpaint-apply")).toBeEnabled();

    const inpaintPromise = page.waitForResponse(
      (res) => res.url().includes("/frames/3/inpaint") && res.request().method() === "POST"
    );
    await page.getByTestId("inpaint-apply").click();
    expect((await inpaintPromise).status()).toBe(200);
    await page.getByTestId("inpaint-close").click();
    await expect(page.getByTestId("inpaint-modal")).toBeHidden();
    await expect(page.getByTestId("grid-before-after-3")).toBeAttached();

    // 3. 4K Upscaling & Depth/Cutout Extraction on slot 4
    await clickTileToolbarAction(page, 4, "grid-upscale-4");
    await expect(page.getByTestId("upscale-panel")).toBeVisible();

    await page.getByTestId("upscale-tier-4K").click();
    const faceEnhance = page.getByTestId("upscale-face-enhance");
    if (!(await faceEnhance.isChecked())) {
      await faceEnhance.check();
    }

    const upscalePromise = page.waitForResponse(
      (res) => res.url().includes("/upscale") && res.request().method() === "POST"
    );
    await page.getByTestId("upscale-apply").click();
    expect((await upscalePromise).status()).toBe(201);

    await expect(page.locator('[data-testid^="upscale-item-"]').first()).toBeVisible();
    await expect(page.getByTestId("grid-upscale-badge-4")).toHaveText("4K");

    // A/B wipe between the tile and its 4K upscale (the tile was never regenerated)
    await expect(page.getByTestId("grid-before-after-4")).toHaveAttribute("data-comparison-kind", "none");
    await clickTileToolbarAction(page, 4, "grid-before-after-4");
    await expect(page.getByTestId("grid-before-after-4")).toHaveAttribute("data-comparison-kind", "upscale");
    await expect(page.getByTestId("grid-ab-4-slider")).toBeVisible();
    await expect(page.getByTestId("grid-ab-4-before-label")).toHaveText("Original");
    await expect(page.getByTestId("grid-ab-4-after-label")).toHaveText("4K");
    const upscaleImg = page.getByTestId("grid-tile-upscale-image-4");
    await expect
      .poll(() => upscaleImg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.getByTestId("grid-tile-image-4")).toBeAttached();
    await clickTileToolbarAction(page, 4, "grid-before-after-4");
    await expect(page.getByTestId("grid-ab-4-slider")).toHaveCount(0);

    const derivedPromise = page.waitForResponse(
      (res) => res.url().includes("/depth-and-cutout") && res.request().method() === "POST"
    );
    await page.getByTestId("depth-cutout-apply").click();
    expect((await derivedPromise).status()).toBe(201);

    const depthImg = page.getByTestId("depth-preview");
    const cutoutImg = page.getByTestId("cutout-preview");
    await expect(depthImg).toBeVisible();
    await expect(cutoutImg).toBeVisible();
    await expect
      .poll(() => depthImg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    await expect
      .poll(() => cutoutImg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.getByTestId("grid-derived-badge-4")).toHaveText("D+C");

    // The tile inspector offers the same tile-vs-4K wipe
    await clickTileToolbarAction(page, 4, "grid-inspect-4");
    await expect(page.getByTestId("tile-inspector-panel")).toBeVisible();
    await expect(page.getByTestId("inspector-ab-slider")).toBeVisible();
    await expect(page.getByTestId("inspector-ab-before-label")).toHaveText("Original");
    await expect(page.getByTestId("inspector-ab-after-label")).toHaveText("4K");
    await expect(page.getByTestId("inspector-ab-kind")).toHaveCount(0);

    errors.assertNoErrors();
  });
});
