import { APIRequestContext, Locator, Page, expect, test } from "@playwright/test";
import sharp from "sharp";
import * as THREE from "three";
import {
  attachErrorTracker,
  clickTileToolbarAction,
  generateGridAndWait,
  resetProviderStub,
} from "./helpers/studio-helpers";
import {
  aspectCssToRatio,
  clampElevationDeg,
  getFrustumColor,
  normalizeAzimuthDeg,
  slotOrbitRadius,
  sphericalToCartesian,
} from "@/lib/grids/spatial-camera";

/** Where the stage's observer camera starts, and returns to on "Reset Stage View". */
const DEFAULT_OBSERVER = { azimuthDeg: 32, elevationDeg: 24, distance: 7.4 };
const STAGE_BACKGROUND = [0x09, 0x0d, 0x16];
const SUBJECT_PLACEHOLDER = [0x1e, 0x29, 0x3b];

interface Observer {
  azimuthDeg: number;
  elevationDeg: number;
  distance: number;
}

interface FrameCamera {
  frameIndex: number;
  cameraAzimuthDeg: number;
  cameraElevationDeg: number;
  imageUrl: string;
}

interface ViewportPoint {
  x: number;
  y: number;
}

interface StageShot {
  width: number;
  height: number;
  scale: number;
  data: Buffer;
}

/** Projects a point of the 3D stage to viewport pixels, as the stage's own observer camera does. */
function projectToViewport(
  point: { x: number; y: number; z: number },
  observer: Observer,
  size: { width: number; height: number }
): ViewportPoint {
  const camera = new THREE.PerspectiveCamera(45, size.width / size.height, 0.1, 100);
  const eye = sphericalToCartesian(observer.azimuthDeg, observer.elevationDeg, observer.distance);
  camera.position.set(eye.x, eye.y, eye.z);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const ndc = new THREE.Vector3(point.x, point.y, point.z).project(camera);
  return { x: ((ndc.x + 1) / 2) * size.width, y: ((1 - ndc.y) / 2) * size.height };
}

/** Where the rig of a slot is drawn for the given camera angles. */
function projectSlotCamera(
  frameIndex: number,
  azimuthDeg: number,
  elevationDeg: number,
  observer: Observer,
  size: { width: number; height: number }
): ViewportPoint {
  return projectToViewport(
    sphericalToCartesian(azimuthDeg, elevationDeg, slotOrbitRadius(frameIndex, 3.2)),
    observer,
    size
  );
}

async function captureStage(viewport: Locator): Promise<StageShot> {
  const box = await viewport.boundingBox();
  if (!box) throw new Error("3D stage viewport has no bounding box");
  const png = await viewport.screenshot();
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, scale: info.width / box.width, data };
}

function pixelOf(shot: StageShot, point: ViewportPoint): number[] | null {
  const px = Math.round(point.x * shot.scale);
  const py = Math.round(point.y * shot.scale);
  if (px < 0 || py < 0 || px >= shot.width || py >= shot.height) return null;
  const offset = (py * shot.width + px) * 3;
  return [shot.data[offset], shot.data[offset + 1], shot.data[offset + 2]];
}

function hueAndSaturation(rgb: number[]): { hue: number; saturation: number } {
  const [r, g, b] = rgb.map((channel) => channel / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return { hue: 0, saturation: 0 };
  let hue: number;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return { hue: (hue * 60 + 360) % 360, saturation: delta / max };
}

function hexToRgb(hex: string): number[] {
  const value = parseInt(hex.replace("#", ""), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function maxChannelDistance(a: number[], b: number[]): number {
  return Math.max(...a.map((value, idx) => Math.abs(value - b[idx])));
}

/**
 * Whether the lit, solid camera body of a slot is drawn at the given point: a saturated pixel in the
 * slot's own frustum hue within a few pixels of it (shading changes brightness, not hue).
 */
function showsRigOf(shot: StageShot, frameIndex: number, point: ViewportPoint): boolean {
  const wanted = hueAndSaturation(hexToRgb(getFrustumColor(frameIndex))).hue;
  for (let dy = -5; dy <= 5; dy++) {
    for (let dx = -5; dx <= 5; dx++) {
      const pixel = pixelOf(shot, { x: point.x + dx, y: point.y + dy });
      if (!pixel) continue;
      const { hue, saturation } = hueAndSaturation(pixel);
      const hueDistance = Math.min(Math.abs(hue - wanted), 360 - Math.abs(hue - wanted));
      if (saturation >= 0.4 && Math.max(...pixel) >= 60 && hueDistance <= 9) return true;
    }
  }
  return false;
}

/** A point on the subject plane, outside the tile's darker inner block and clear of every frustum. */
function subjectSamplePoint(observer: Observer, size: { width: number; height: number }): ViewportPoint {
  const ratio = aspectCssToRatio("16 / 9");
  const planeHeight = 1.5;
  const planeWidth = Math.min(2.6, planeHeight * ratio);
  return projectToViewport({ x: (0.9 - 0.5) * planeWidth, y: (0.5 - 0.5) * planeHeight, z: 0 }, observer, size);
}

async function tileBaseColour(request: APIRequestContext, imageUrl: string): Promise<number[]> {
  const res = await request.get(imageUrl);
  expect(res.ok(), `tile ${imageUrl} should be served`).toBe(true);
  const image = sharp(await res.body());
  const meta = await image.metadata();
  const { data } = await image
    .extract({ left: Math.round((meta.width ?? 0) * 0.9), top: Math.round((meta.height ?? 0) * 0.5), width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
}

async function openStageOnGeneratedGrid(
  page: Page,
  request: APIRequestContext,
  frameIndex: number
): Promise<{ gridId: string; frames: FrameCamera[] }> {
  const generated = page.waitForResponse(
    (res) => res.url().includes("/api/grids/generate") && res.request().method() === "POST"
  );
  await generateGridAndWait(page, "Solar archaeologist inspecting an ancient monolithic compass in golden desert dunes");
  const gridId = String((await (await generated).json()).gridId);
  const gridRes = await request.get(`/api/grids/${gridId}`);
  expect(gridRes.ok()).toBe(true);
  const frames = ((await gridRes.json()).data.frames as FrameCamera[]).sort((a, b) => a.frameIndex - b.frameIndex);
  expect(frames).toHaveLength(9);

  await clickTileToolbarAction(page, frameIndex, `grid-stage3d-${frameIndex}`);
  await expect(page.getByTestId("spatial-camera-modal")).toBeVisible();
  return { gridId, frames };
}

async function expectAngles(page: Page, azimuthDeg: number, elevationDeg: number): Promise<void> {
  await expect(page.getByTestId("spatial-azimuth-input")).toHaveValue(String(azimuthDeg));
  await expect(page.getByTestId("spatial-elevation-input")).toHaveValue(String(elevationDeg));
  await expect(page.getByTestId("spatial-azimuth-slider")).toHaveValue(String(azimuthDeg));
  await expect(page.getByTestId("spatial-elevation-slider")).toHaveValue(String(elevationDeg));
}

test.describe("GridForge Studio V2 — 3D Spatial Camera Stage: WebGL scene, gimbal drag & frustum selection", () => {
  test.beforeEach(async ({ request }) => {
    await resetProviderStub(request);
  });

  test("draws the subject and 9 frustums in WebGL, drags the active gimbal live, and selects slots by clicking a frustum", async ({
    page,
    request,
  }) => {
    const errors = attachErrorTracker(page);
    await page.goto("/");
    const { gridId, frames } = await openStageOnGeneratedGrid(page, request, 2);
    const frame = (slot: number) => frames[slot - 1];

    // The stage is the real WebGL scene, not the 2D fallback
    const viewport = page.getByTestId("spatial-stage-viewport");
    const canvas = page.getByTestId("spatial-stage-canvas");
    await expect(canvas).toBeVisible();
    await expect(page.getByTestId("spatial-stage-fallback")).toHaveCount(0);
    expect(
      await canvas.evaluate((el) => {
        const gl = (el as HTMLCanvasElement).getContext("webgl2") ?? (el as HTMLCanvasElement).getContext("webgl");
        return gl !== null && !gl.isContextLost() && (el as HTMLCanvasElement).width > 0;
      })
    ).toBe(true);

    const box = await viewport.boundingBox();
    expect(box).not.toBeNull();
    const size = { width: box!.width, height: box!.height };
    const toPage = (point: ViewportPoint) => ({ x: box!.x + point.x, y: box!.y + point.y });
    const storedRig = (slot: number, observer: Observer = DEFAULT_OBSERVER) =>
      projectSlotCamera(slot, frame(slot).cameraAzimuthDeg, frame(slot).cameraElevationDeg, observer, size);

    // The modal opens on slot 2 with that slot's stored camera angles
    const startAz = frame(2).cameraAzimuthDeg;
    const startEl = frame(2).cameraElevationDeg;
    await expect(page.getByTestId("spatial-camera-modal")).toContainText("Slot #2");
    await expectAngles(page, startAz, startEl);

    // The active tile is the textured subject plane at the origin (not the untextured placeholder)
    const samplePoint = subjectSamplePoint(DEFAULT_OBSERVER, size);
    const slot2Colour = await tileBaseColour(request, frame(2).imageUrl);
    await expect
      .poll(async () => maxChannelDistance(pixelOf(await captureStage(viewport), samplePoint)!, slot2Colour), {
        message: "subject plane should show the slot 2 tile",
      })
      .toBeLessThanOrEqual(40);
    expect(maxChannelDistance(slot2Colour, SUBJECT_PLACEHOLDER)).toBeGreaterThan(40);
    expect(maxChannelDistance(slot2Colour, STAGE_BACKGROUND)).toBeGreaterThan(40);

    // Every frustum that is in view from the default observer sits where its slot's angles put it
    const initialShot = await captureStage(viewport);
    const inClearView = (point: ViewportPoint) =>
      point.x > 15 && point.x < size.width - 15 && point.y > 60 && point.y < size.height - 85;
    const visibleSlots = frames.map((f) => f.frameIndex).filter((slot) => inClearView(storedRig(slot)));
    expect(visibleSlots.length).toBeGreaterThanOrEqual(6);
    for (const slot of visibleSlots) {
      expect(showsRigOf(initialShot, slot, storedRig(slot)), `frustum of slot ${slot} should be drawn`).toBe(true);
    }

    // Zoomed all the way out (wheel), all 9 frustums are in view at once
    await viewport.hover({ position: { x: size.width * 0.7, y: size.height * 0.8 } });
    await page.mouse.wheel(0, 1200);
    const zoomedOut: Observer = { ...DEFAULT_OBSERVER, distance: 13 };
    await expect
      .poll(async () => {
        const shot = await captureStage(viewport);
        return frames.map((f) => f.frameIndex).filter((slot) => showsRigOf(shot, slot, storedRig(slot, zoomedOut)));
      })
      .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await page.getByTestId("spatial-reset-view").click();
    await expect
      .poll(async () => showsRigOf(await captureStage(viewport), 2, storedRig(2)))
      .toBe(true);

    // Drag the gimbal: azimuth and elevation follow the pointer live, before the button is released
    const dragStart = toPage({ x: Math.round(size.width * 0.7), y: Math.round(size.height * 0.8) });
    const dx = 120;
    const dy = -60;
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragStart.x + dx / 2, dragStart.y + dy / 2, { steps: 4 });
    await expectAngles(page, normalizeAzimuthDeg(startAz + (dx / 2) * 0.65), clampElevationDeg(startEl - (dy / 2) * 0.5));
    await page.mouse.move(dragStart.x + dx, dragStart.y + dy, { steps: 4 });
    const draggedAz = normalizeAzimuthDeg(startAz + dx * 0.65);
    const draggedEl = clampElevationDeg(startEl - dy * 0.5);
    expect([draggedAz, draggedEl]).not.toEqual([startAz, startEl]);
    await expectAngles(page, draggedAz, draggedEl);
    await expect(page.getByTestId("spatial-hud-readout")).toContainText(`Az +${draggedAz}°`);
    await expect(page.getByTestId("spatial-hud-readout")).toContainText(`El +${draggedEl}°`);
    await page.mouse.up();
    await expectAngles(page, draggedAz, draggedEl);
    await expect(page.getByTestId("spatial-camera-modal")).toContainText("Slot #2");

    // The active frustum moved with the drag: it is drawn at the new angles, no longer at the stored ones
    const draggedRig = projectSlotCamera(2, draggedAz, draggedEl, DEFAULT_OBSERVER, size);
    await expect
      .poll(async () => {
        const shot = await captureStage(viewport);
        return [showsRigOf(shot, 2, draggedRig), showsRigOf(shot, 2, storedRig(2))];
      })
      .toEqual([true, false]);

    // Dragging past the limits clamps elevation and wraps azimuth
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragStart.x + 10, dragStart.y + 400, { steps: 6 });
    await expectAngles(page, normalizeAzimuthDeg(draggedAz + 10 * 0.65), -45);
    await page.mouse.up();

    // Clicking another slot's frustum (no drag) selects that slot and loads its stored angles
    const target = toPage(storedRig(6));
    await page.mouse.click(target.x, target.y);
    await expect(page.getByTestId("spatial-camera-modal")).toContainText("Slot #6");
    await expect(page.getByTestId("spatial-camera-modal")).not.toContainText("Slot #2");
    await expectAngles(page, frame(6).cameraAzimuthDeg, frame(6).cameraElevationDeg);
    const slot6Colour = await tileBaseColour(request, frame(6).imageUrl);
    expect(maxChannelDistance(slot6Colour, slot2Colour)).toBeGreaterThan(40);
    await expect
      .poll(async () => {
        const shot = await captureStage(viewport);
        return [
          maxChannelDistance(pixelOf(shot, samplePoint)!, slot6Colour) <= 40,
          // Slot 2 was never rendered, so its frustum is back at its stored angles
          showsRigOf(shot, 2, storedRig(2)),
        ];
      })
      .toEqual([true, true]);

    // A click on empty stage floor keeps the selection and the angles
    await page.mouse.click(dragStart.x, dragStart.y);
    await expect(page.getByTestId("spatial-camera-modal")).toContainText("Slot #6");
    await expectAngles(page, frame(6).cameraAzimuthDeg, frame(6).cameraElevationDeg);

    // Arrow keys nudge the focused gimbal in 5-degree steps
    await viewport.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowUp");
    await expectAngles(page, frame(6).cameraAzimuthDeg + 5, frame(6).cameraElevationDeg + 5);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const keyedAz = frame(6).cameraAzimuthDeg - 5;
    const keyedEl = frame(6).cameraElevationDeg - 5;
    await expectAngles(page, keyedAz, keyedEl);

    // Orbit mode turns the stage view only: the rig angles stay, every frustum is redrawn from the new side
    await page.getByTestId("spatial-mode-orbit").click();
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragStart.x + 80, dragStart.y - 20, { steps: 5 });
    await page.mouse.up();
    await expectAngles(page, keyedAz, keyedEl);
    const orbited: Observer = {
      azimuthDeg: normalizeAzimuthDeg(DEFAULT_OBSERVER.azimuthDeg - 80 * 0.55),
      elevationDeg: clampElevationDeg(DEFAULT_OBSERVER.elevationDeg + -20 * 0.45),
      distance: DEFAULT_OBSERVER.distance,
    };
    const keyedRig = (observer: Observer) => projectSlotCamera(6, keyedAz, keyedEl, observer, size);
    expect(Math.hypot(keyedRig(orbited).x - keyedRig(DEFAULT_OBSERVER).x, keyedRig(orbited).y - keyedRig(DEFAULT_OBSERVER).y)).toBeGreaterThan(40);
    await expect
      .poll(async () => {
        const shot = await captureStage(viewport);
        return [showsRigOf(shot, 6, keyedRig(orbited)), showsRigOf(shot, 6, keyedRig(DEFAULT_OBSERVER))];
      })
      .toEqual([true, false]);
    await page.getByTestId("spatial-mode-gimbal").click();

    // Rendering sends the gimbal's angles for the selected slot, and they are stored on that frame
    const regenRequest = page.waitForRequest(
      (req) => req.url().includes(`/api/grids/${gridId}/frames/6/regenerate`) && req.method() === "POST"
    );
    const regenResponse = page.waitForResponse(
      (res) => res.url().includes(`/api/grids/${gridId}/frames/6/regenerate`) && res.request().method() === "POST"
    );
    await page.getByTestId("spatial-render-btn").click();
    expect((await regenRequest).postDataJSON()).toMatchObject({
      cameraAzimuthDeg: keyedAz,
      cameraElevationDeg: keyedEl,
    });
    expect((await regenResponse).status()).toBe(200);
    await expect(page.getByTestId("spatial-stage-success")).toBeVisible();

    const after = (await (await request.get(`/api/grids/${gridId}`)).json()).data.frames as FrameCamera[];
    const stored6 = after.find((f) => f.frameIndex === 6)!;
    expect([stored6.cameraAzimuthDeg, stored6.cameraElevationDeg]).toEqual([keyedAz, keyedEl]);
    const stored2 = after.find((f) => f.frameIndex === 2)!;
    expect([stored2.cameraAzimuthDeg, stored2.cameraElevationDeg]).toEqual([startAz, startEl]);

    errors.assertNoErrors();
  });

  test("falls back to the 2D gimbal when WebGL is unavailable and still drags azimuth and elevation live", async ({
    page,
    request,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        contextId: string,
        ...rest: unknown[]
      ) {
        if (String(contextId).startsWith("webgl") || contextId === "experimental-webgl") return null;
        return (original as (...args: unknown[]) => unknown).call(this, contextId, ...rest);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });
    await page.goto("/");
    const { gridId, frames } = await openStageOnGeneratedGrid(page, request, 4);
    const startAz = frames[3].cameraAzimuthDeg;
    const startEl = frames[3].cameraElevationDeg;

    const fallback = page.getByTestId("spatial-stage-fallback");
    await expect(fallback).toBeVisible();
    await expect(page.getByTestId("spatial-stage-canvas")).toHaveCount(0);
    await expect(fallback.locator("svg circle[fill]:not([fill='none'])")).toHaveCount(9);
    await expectAngles(page, startAz, startEl);

    // The selected slot's marker is the only one with a sightline to the subject
    const activeMarker = fallback.locator("svg g", { has: page.locator("line") });
    await expect(activeMarker).toHaveCount(1);
    const markerBefore = await activeMarker.getAttribute("transform");
    const expectedMarker = (azimuthDeg: number, elevationDeg: number) => {
      const pt = sphericalToCartesian(azimuthDeg, elevationDeg, 108);
      return `translate(${pt.x}, ${-pt.y * 0.45 + pt.z * 0.72})`;
    };
    expect(markerBefore).toBe(expectedMarker(startAz, startEl));

    const box = await page.getByTestId("spatial-stage-viewport").boundingBox();
    expect(box).not.toBeNull();
    const start = { x: Math.round(box!.x + box!.width * 0.75), y: Math.round(box!.y + box!.height * 0.75) };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 100, start.y - 40, { steps: 5 });
    const draggedAz = normalizeAzimuthDeg(startAz + 100 * 0.65);
    const draggedEl = clampElevationDeg(startEl + 40 * 0.5);
    await expectAngles(page, draggedAz, draggedEl);
    await expect(activeMarker).toHaveAttribute("transform", expectedMarker(draggedAz, draggedEl));
    await page.mouse.up();
    await expectAngles(page, draggedAz, draggedEl);
    await expect(page.getByTestId("spatial-camera-modal")).toContainText("Slot #4");

    const regenRequest = page.waitForRequest(
      (req) => req.url().includes(`/api/grids/${gridId}/frames/4/regenerate`) && req.method() === "POST"
    );
    const regenResponse = page.waitForResponse(
      (res) => res.url().includes(`/api/grids/${gridId}/frames/4/regenerate`) && res.request().method() === "POST"
    );
    await page.getByTestId("spatial-render-btn").click();
    expect((await regenRequest).postDataJSON()).toMatchObject({
      cameraAzimuthDeg: draggedAz,
      cameraElevationDeg: draggedEl,
    });
    expect((await regenResponse).status()).toBe(200);
    await expect(page.getByTestId("spatial-stage-success")).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
