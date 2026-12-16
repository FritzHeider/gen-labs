import { expect, test } from "@playwright/test";
import {
  ALL_BUILTIN_PRESETS,
  attachErrorTracker,
  generateGridAndWait,
  resetProviderStub,
} from "./helpers/studio-helpers";

test.describe("GridForge Studio V2 — Presets, SSE Streaming, Drag-Reorder & Undo/Redo", () => {
  test.beforeEach(async ({ request }) => {
    await resetProviderStub(request);
  });

  test("selects all 7 workflow presets, streams 9 SSE tiles, drag-reorders, and undoes/redoes via keyboard and buttons", async ({
    page,
  }) => {
    const errors = attachErrorTracker(page);
    await page.goto("/");

    await expect(page.getByTestId("preset-command-bar")).toBeVisible();
    const presetSelect = page.getByTestId("director-preset-select");

    for (const presetId of ALL_BUILTIN_PRESETS) {
      const chip = page.getByTestId(`preset-chip-${presetId}`);
      await expect(chip).toBeVisible();
      await chip.click();
      await expect(presetSelect).toHaveValue(presetId);
    }

    // Generate with cinematic_default and observe real-time SSE completion
    await page.getByTestId("preset-chip-cinematic_default").click();
    await generateGridAndWait(
      page,
      "Cyberpunk courier waiting on a rain-slicked rooftop under neon billboards"
    );

    const tile1 = page.getByTestId("grid-tile-1");
    const tile5 = page.getByTestId("grid-tile-5");
    const frame1Id = await tile1.getAttribute("data-frame-id");
    const frame5Id = await tile5.getAttribute("data-frame-id");
    expect(frame1Id).toBeTruthy();
    expect(frame5Id).toBeTruthy();
    expect(frame1Id).not.toBe(frame5Id);

    // Drag-and-drop swap slot 1 <-> slot 5
    const reorderPromise = page.waitForResponse(
      (res) => res.url().includes("/reorder") && res.request().method() === "POST"
    );
    await tile1.dragTo(tile5);
    const reorderRes = await reorderPromise;
    expect(reorderRes.status()).toBe(200);

    await expect(page.getByTestId("grid-tile-1")).toHaveAttribute("data-frame-id", frame5Id!);
    await expect(page.getByTestId("grid-tile-5")).toHaveAttribute("data-frame-id", frame1Id!);
    await expect(page.getByTestId("grid-history")).toBeVisible();

    // Keyboard Undo (Cmd/Ctrl+Z)
    const undoPromise = page.waitForResponse(
      (res) => res.url().includes("/restore") && res.request().method() === "POST"
    );
    await page.keyboard.press("ControlOrMeta+z");
    expect((await undoPromise).status()).toBe(200);

    await expect(page.getByTestId("grid-tile-1")).toHaveAttribute("data-frame-id", frame1Id!);
    await expect(page.getByTestId("grid-tile-5")).toHaveAttribute("data-frame-id", frame5Id!);

    // Keyboard Redo (Cmd/Ctrl+Shift+Z)
    const redoPromise = page.waitForResponse(
      (res) => res.url().includes("/restore") && res.request().method() === "POST"
    );
    await page.keyboard.press("ControlOrMeta+Shift+z");
    expect((await redoPromise).status()).toBe(200);

    await expect(page.getByTestId("grid-tile-1")).toHaveAttribute("data-frame-id", frame5Id!);
    await expect(page.getByTestId("grid-tile-5")).toHaveAttribute("data-frame-id", frame1Id!);

    // Toolbar Undo button restores original order cleanly
    const btnUndoPromise = page.waitForResponse(
      (res) => res.url().includes("/restore") && res.request().method() === "POST"
    );
    await page.getByTestId("grid-undo").click();
    expect((await btnUndoPromise).status()).toBe(200);

    await expect(page.getByTestId("grid-tile-1")).toHaveAttribute("data-frame-id", frame1Id!);
    await expect(page.getByTestId("grid-tile-5")).toHaveAttribute("data-frame-id", frame5Id!);

    errors.assertNoErrors();
  });
});
