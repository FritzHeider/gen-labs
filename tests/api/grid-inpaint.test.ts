import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { POST as generateRoute } from "@/app/api/grids/generate/route";
import { POST as inpaintRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/inpaint/route";
import { POST as reorderRoute } from "@/app/api/grids/[gridId]/reorder/route";
import { POST as restoreRoute } from "@/app/api/grids/[gridId]/history/[actionId]/restore/route";
import { GET as historyRoute } from "@/app/api/grids/[gridId]/history/route";
import { prisma, createProject, getGridById } from "@/lib/db";
import { GridStreamEvent, gridStreamManager, isTerminalGridEvent } from "@/lib/grids";
import { MASK_STROKE_RGB } from "@/components/inpaint/mask-stroke";
import { useProviderStub } from "../support/provider-env";

const MEDIA_ROOT = path.join(process.cwd(), "public", "media");
const TILE_W = 1280;
const TILE_H = 720;

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Away from the darker centre block the stub draws, and over the contact sheet probe of `sheetPixel`. */
const RECT: Rect = { left: 900, top: 200, width: 300, height: 300 };

let projectId: string;
const gridIds = new Set<string>();

async function waitForTerminal(gridId: string, timeoutMs = 20000): Promise<GridStreamEvent[]> {
  if (!gridStreamManager.getHistory(gridId).some(isTerminalGridEvent)) {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        unsubscribe();
        reject(new Error(`Timeout waiting for grid ${gridId} to finish`));
      }, timeoutMs);
      const unsubscribe = gridStreamManager.subscribe(gridId, (event) => {
        if (isTerminalGridEvent(event)) {
          clearTimeout(timeout);
          unsubscribe();
          resolve();
        }
      });
    });
  }
  return gridStreamManager.getHistory(gridId);
}

function post(url: string, body?: unknown, raw?: string) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

async function startGrid(extra: Record<string, unknown> = {}): Promise<string> {
  const res = await generateRoute(
    post("http://localhost:3000/api/grids/generate", {
      projectId,
      userPrompt: "Lighthouse keeper watching a storm roll in",
      ...extra,
    })
  );
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(201);
  gridIds.add(json.gridId);
  return json.gridId as string;
}

/** A completed 9-tile grid made by the real generate route against the provider stub. */
async function makeGrid(extra: Record<string, unknown> = {}) {
  const gridId = await startGrid(extra);
  const events = await waitForTerminal(gridId);
  expect(events.at(-1)?.type).toBe("grid_completed");
  return (await getGridById(gridId))!;
}

const inpaint = (gridId: string, frameIndex: string | number, body?: unknown, raw?: string) =>
  inpaintRoute(post(`http://localhost:3000/api/grids/${gridId}/frames/${frameIndex}/inpaint`, body, raw), {
    params: Promise.resolve({ gridId, frameIndex: String(frameIndex) }),
  });

const dataUrl = (bytes: Buffer, mime = "image/png") => `data:${mime};base64,${bytes.toString("base64")}`;

/** A brush mask as the canvas exports it: transparent, with one opaque rectangle in the panel's stroke colour. */
async function alphaMask(rect: Rect, width = TILE_W, height = TILE_H): Promise<string> {
  const data = Buffer.alloc(width * height * 4);
  for (let y = rect.top; y < rect.top + rect.height; y++) {
    for (let x = rect.left; x < rect.left + rect.width; x++) {
      const at = (y * width + x) * 4;
      data[at] = MASK_STROKE_RGB[0];
      data[at + 1] = MASK_STROKE_RGB[1];
      data[at + 2] = MASK_STROKE_RGB[2];
      data[at + 3] = 255;
    }
  }
  return dataUrl(await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer());
}

/** An opaque black PNG with one white rectangle. */
async function luminanceMask(rect: Rect | null, width = TILE_W, height = TILE_H): Promise<string> {
  const data = Buffer.alloc(width * height * 3);
  if (rect) {
    for (let y = rect.top; y < rect.top + rect.height; y++) {
      data.fill(255, (y * width + rect.left) * 3, (y * width + rect.left + rect.width) * 3);
    }
  }
  return dataUrl(await sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer());
}

function fileOf(url: string) {
  return path.join(MEDIA_ROOT, url.replace(/^\/media\//, "").split("?")[0]);
}

async function frameRows(gridId: string) {
  return prisma.gridFrame.findMany({ where: { gridId }, orderBy: { frameIndex: "asc" } });
}

/** Every decoded RGB value of a stored tile. */
async function tilePixels(url: string): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(await fs.promises.readFile(fileOf(url)))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  expect(info.channels).toBe(3);
  return { data, width: info.width, height: info.height };
}

const inside = (rect: Rect, x: number, y: number) =>
  x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;

/** How many pixels differ between two decoded tiles, split by whether `isInside` says the pixel may change. */
function countChanges(a: Buffer, b: Buffer, width: number, isInside: (x: number, y: number) => boolean) {
  expect(a.length).toBe(b.length);
  let changedInside = 0;
  let changedOutside = 0;
  let insideTotal = 0;
  for (let i = 0; i < a.length / 3; i++) {
    const at = i * 3;
    const changed = a[at] !== b[at] || a[at + 1] !== b[at + 1] || a[at + 2] !== b[at + 2];
    const within = isInside(i % width, Math.floor(i / width));
    if (within) insideTotal += 1;
    if (changed) {
      if (within) changedInside += 1;
      else changedOutside += 1;
    }
  }
  return { changedInside, changedOutside, insideTotal };
}

async function greyPixels(png: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(png).greyscale().extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** One pixel of the contact sheet inside the tile of `slot` (near its right edge, mid height). */
async function sheetPixel(sheet: Buffer, slot: number): Promise<number[]> {
  const col = (slot - 1) % 3;
  const row = Math.floor((slot - 1) / 3);
  const left = 24 + col * (TILE_W + 16) + Math.round(TILE_W * 0.9);
  const top = 24 + 110 + 20 + row * (TILE_H + 16) + Math.round(TILE_H * 0.5);
  const { data } = await sharp(sheet).extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return [...data];
}

function distance(a: number[], b: number[]): number {
  return Math.max(...a.map((value, idx) => Math.abs(value - b[idx])));
}

/** Everything a refused inpaint must leave untouched. */
async function stateOf(gridId: string) {
  const grid = await prisma.gridGeneration.findUnique({ where: { id: gridId } });
  const frames = await frameRows(gridId);
  const history = await prisma.gridActionHistory.findMany({ where: { gridId }, orderBy: { id: "asc" } });
  const files = (await fs.promises.readdir(path.join(MEDIA_ROOT, "grids", gridId))).sort();
  return { grid, frames, history, files };
}

describe("Brush-masked regional inpaint API (task 4.2)", { timeout: 60000 }, () => {
  const stub = useProviderStub();
  const imageRequests = () => stub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");

  beforeAll(async () => {
    const project = await createProject({ title: "Inpaint Test Project", studioBrand: "INPAINT TEST" });
    projectId = project.id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    for (const gridId of gridIds) {
      await fs.promises.rm(path.join(MEDIA_ROOT, "grids", gridId), { recursive: true, force: true });
    }
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("repaints only the masked region of one tile, and restore brings the old tile back", async () => {
    const grid = await makeGrid();
    const before = await frameRows(grid.id);
    const old = before[2];
    const oldSheet = await fs.promises.readFile(fileOf(grid.compositeGridUrl!));
    const oldTileBytes = await fs.promises.readFile(fileOf(old.imageUrl));
    const oldPixels = await tilePixels(old.imageUrl);
    expect([oldPixels.width, oldPixels.height]).toEqual([TILE_W, TILE_H]);
    stub().requests.length = 0;

    const res = await inpaint(grid.id, 3, {
      maskDataUrl: await alphaMask(RECT),
      editPrompt: "a red signal lantern",
      seed: 4242,
      expectedFrameId: old.id,
    });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    const data = json.data;

    // Only image, previous image and version change on the row; its definition still describes the base render
    const after = await frameRows(grid.id);
    const row = after[2];
    expect(row.imageUrl).not.toBe(old.imageUrl);
    expect(row.imageUrl).toMatch(new RegExp(`/grids/${grid.id}/frame_${old.id}_[0-9a-f]{12}\\.webp$`));
    expect({ ...row, updatedAt: null }).toEqual({
      ...old,
      updatedAt: null,
      imageUrl: row.imageUrl,
      previousImageUrl: old.imageUrl,
      version: 2,
    });
    for (const idx of [0, 1, 3, 4, 5, 6, 7, 8]) {
      expect({ ...after[idx], updatedAt: null }).toEqual({ ...before[idx], updatedAt: null });
    }
    expect(data.frame.id).toBe(old.id);
    expect(data.frame.imageUrl).toBe(row.imageUrl);
    expect(data.mask).toEqual({
      width: TILE_W,
      height: TILE_H,
      editedPixels: RECT.width * RECT.height,
      coverage: (RECT.width * RECT.height) / (TILE_W * TILE_H),
    });
    expect(data.meta.image).toMatchObject({ provider: "fal", model: "fal-ai/flux-pro/v1/fill", seed: 4242 });

    // The old file is untouched. In the new tile every pixel outside the mask decodes to the value
    // it had, and the pixels inside were repainted.
    expect((await fs.promises.readFile(fileOf(old.imageUrl))).equals(oldTileBytes)).toBe(true);
    const meta = await sharp(await fs.promises.readFile(fileOf(row.imageUrl))).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([TILE_W, TILE_H, "webp"]);
    const newPixels = await tilePixels(row.imageUrl);
    const changes = countChanges(oldPixels.data, newPixels.data, TILE_W, (x, y) => inside(RECT, x, y));
    expect(changes.changedOutside).toBe(0);
    expect(changes.insideTotal).toBe(RECT.width * RECT.height);
    expect(changes.changedInside).toBeGreaterThan(changes.insideTotal * 0.99);

    // New contact sheet: slot 3 changed where it was painted, slot 1 did not; the old sheet file is gone
    const stored = await getGridById(grid.id);
    expect(stored!.compositeGridUrl).toBe(data.grid.compositeGridUrl);
    expect(stored!.compositeGridUrl).not.toBe(grid.compositeGridUrl);
    const newSheet = await fs.promises.readFile(fileOf(stored!.compositeGridUrl!));
    expect(distance(await sheetPixel(newSheet, 3), await sheetPixel(oldSheet, 3))).toBeGreaterThan(8);
    expect(distance(await sheetPixel(newSheet, 1), await sheetPixel(oldSheet, 1))).toBeLessThan(6);
    expect(fs.existsSync(fileOf(grid.compositeGridUrl!))).toBe(false);

    // One history entry, listed by the history route
    const history = await prisma.gridActionHistory.findMany({ where: { gridId: grid.id } });
    expect(history.map((entry) => [entry.id, entry.actionType])).toEqual([[data.actionId, "inpaint_tile"]]);
    const listed = await (
      await historyRoute(new Request(`http://localhost:3000/api/grids/${grid.id}/history`), {
        params: Promise.resolve({ gridId: grid.id }),
      })
    ).json();
    expect(listed.data.map((entry: { actionType: string }) => entry.actionType)).toEqual(["inpaint_tile"]);

    // One provider call, no LLM call: the stored tile and the mask at tile size, white where painted
    expect(stub().requests).toHaveLength(1);
    expect(stub().inpaintCalls).toHaveLength(1);
    const call = stub().inpaintCalls[0];
    expect(call).toMatchObject({ provider: "fal", model: "fal-ai/flux-pro/v1/fill", seed: 4242, outputFormat: "png" });
    expect(call.prompt).toContain("a red signal lantern");
    expect(call.prompt).toContain(JSON.parse(grid.globalStyleJson).subject_dna);
    const sentImage = await sharp(call.image!).metadata();
    expect([sentImage.format, sentImage.width, sentImage.height]).toEqual(["png", TILE_W, TILE_H]);
    const sentTile = await sharp(call.image!).removeAlpha().raw().toBuffer();
    expect(sentTile.equals(oldPixels.data)).toBe(true);
    const sentMask = await greyPixels(call.mask!);
    expect([sentMask.width, sentMask.height]).toEqual([TILE_W, TILE_H]);
    expect((await sharp(call.mask!).metadata()).hasAlpha).toBe(false);
    expect(sentMask.data[(RECT.top + 150) * TILE_W + RECT.left + 150]).toBe(255);
    expect(sentMask.data[40 * TILE_W + 40]).toBe(0);

    // Restore of that entry: the frame is back as it was
    const restored = await restoreRoute(
      post(`http://localhost:3000/api/grids/${grid.id}/history/${data.actionId}/restore`),
      { params: Promise.resolve({ gridId: grid.id, actionId: data.actionId }) }
    );
    expect(restored.status).toBe(200);
    const back = (await frameRows(grid.id))[2];
    expect({ ...back, updatedAt: null }).toEqual({ ...old, updatedAt: null });
    expect(back.version).toBe(1);
  });

  it("keeps unmasked pixels even when the provider repaints the whole picture", async () => {
    const grid = await makeGrid();
    const old = (await frameRows(grid.id))[6];
    const oldPixels = await tilePixels(old.imageUrl);
    stub().set({ inpaintIgnoresMask: true });

    const res = await inpaint(grid.id, 7, { maskDataUrl: await alphaMask(RECT), editPrompt: "storm clouds", maskBlurPx: 0 });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);

    // What the provider answered differs from the tile everywhere (checked far from the mask)
    const call = stub().inpaintCalls[0];
    const answered = await sharp(Buffer.from((await inpaintAnswer(call.prompt)).data)).raw().toBuffer();
    expect(distance([...answered.subarray(0, 3)], [...oldPixels.data.subarray(0, 3)])).toBeGreaterThan(8);

    const newPixels = await tilePixels(json.data.frame.imageUrl);
    const changes = countChanges(oldPixels.data, newPixels.data, TILE_W, (x, y) => inside(RECT, x, y));
    expect(changes.changedOutside).toBe(0);
    expect(changes.changedInside).toBeGreaterThan(changes.insideTotal * 0.99);
  });

  /** The flat picture the stub's fill model returns when it ignores the mask: its colour comes from the prompt. */
  async function inpaintAnswer(prompt: string): Promise<{ data: Buffer }> {
    const { createHash } = await import("node:crypto");
    const digest = createHash("sha256").update(prompt).digest();
    return {
      data: await sharp({ create: { width: 1, height: 1, channels: 3, background: { r: digest[0], g: digest[1], b: digest[2] } } })
        .png()
        .toBuffer(),
    };
  }

  it("runs two inpaints of one slot one after the other; pixels outside both masks never change", async () => {
    const grid = await makeGrid();
    const old = (await frameRows(grid.id))[3];
    const oldPixels = await tilePixels(old.imageUrl);
    const second: Rect = { left: 60, top: 60, width: 200, height: 120 };

    const [a, b] = await Promise.all([
      inpaint(grid.id, 4, { maskDataUrl: await alphaMask(RECT), editPrompt: "a gull on the railing" }),
      inpaint(grid.id, 4, { maskDataUrl: await alphaMask(second), editPrompt: "a coiled rope" }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const results = [(await a.json()).data, (await b.json()).data].sort((x, y) => x.frame.version - y.frame.version);
    expect(results.map((result) => result.frame.version)).toEqual([2, 3]);
    expect(results[0].frame.previousImageUrl).toBe(old.imageUrl);
    expect(results[1].frame.previousImageUrl).toBe(results[0].frame.imageUrl);

    const row = (await frameRows(grid.id))[3];
    expect(row.version).toBe(3);
    expect(row.imageUrl).toBe(results[1].frame.imageUrl);
    for (const url of [old.imageUrl, results[0].frame.imageUrl, results[1].frame.imageUrl]) {
      expect(fs.existsSync(fileOf(url))).toBe(true);
    }
    const history = await prisma.gridActionHistory.findMany({ where: { gridId: grid.id } });
    expect(history.map((entry) => entry.actionType)).toEqual(["inpaint_tile", "inpaint_tile"]);

    const finalPixels = await tilePixels(row.imageUrl);
    const changes = countChanges(oldPixels.data, finalPixels.data, TILE_W, (x, y) => inside(RECT, x, y) || inside(second, x, y));
    expect(changes.changedOutside).toBe(0);
    expect(changes.changedInside).toBeGreaterThan(changes.insideTotal * 0.99);
    // The second request was given the first one's result, not the original tile
    const sentSecond = await sharp(stub().inpaintCalls[1].image!).removeAlpha().raw().toBuffer();
    expect(sentSecond.equals((await tilePixels(results[0].frame.imageUrl)).data)).toBe(true);
  });

  it("accepts an opaque black-and-white mask, a mask of another size, and softens only the provider's mask", async () => {
    const grid = await makeGrid();
    const old = (await frameRows(grid.id))[0];
    const oldPixels = await tilePixels(old.imageUrl);

    // Opaque PNG: white = edit
    let res = await inpaint(grid.id, 1, { maskDataUrl: await luminanceMask(RECT), editPrompt: "a brass bell", maskBlurPx: 0 });
    let json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.data.mask.editedPixels).toBe(RECT.width * RECT.height);
    let changes = countChanges(oldPixels.data, (await tilePixels(json.data.frame.imageUrl)).data, TILE_W, (x, y) => inside(RECT, x, y));
    expect(changes.changedOutside).toBe(0);
    expect(changes.changedInside).toBeGreaterThan(changes.insideTotal * 0.99);
    const hardMask = await greyPixels(stub().inpaintCalls[0].mask!);
    expect(new Set(hardMask.data)).toEqual(new Set([0, 255]));

    // Half-size mask, stretched to the tile; a wide blur reaches the provider's mask only
    const half: Rect = { left: 40, top: 40, width: 100, height: 60 };
    const full: Rect = { left: 80, top: 80, width: 200, height: 120 };
    const grown: Rect = { left: full.left - 3, top: full.top - 3, width: full.width + 6, height: full.height + 6 };
    const slot2 = (await frameRows(grid.id))[1];
    const slot2Pixels = await tilePixels(slot2.imageUrl);
    res = await inpaint(grid.id, 2, {
      maskDataUrl: await alphaMask(half, TILE_W / 2, TILE_H / 2),
      editPrompt: "a weathered sign",
      maskBlurPx: 32,
    });
    json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.data.mask.width).toBe(TILE_W);
    expect(Math.abs(json.data.mask.editedPixels - full.width * full.height)).toBeLessThan(full.width * full.height * 0.03);
    changes = countChanges(slot2Pixels.data, (await tilePixels(json.data.frame.imageUrl)).data, TILE_W, (x, y) => inside(grown, x, y));
    expect(changes.changedOutside).toBe(0);
    expect(changes.changedInside).toBeGreaterThan(full.width * full.height * 0.9);
    // The provider's mask spreads past the stroke (the stub therefore repainted pixels out there,
    // which the server did not take)
    const softMask = await greyPixels(stub().inpaintCalls[1].mask!);
    const outsideEdge = softMask.data[(full.top + 60) * TILE_W + full.left + full.width + 10];
    expect(outsideEdge).toBeGreaterThan(0);
    expect(outsideEdge).toBeLessThan(255);
    expect(softMask.data[700 * TILE_W + 1200]).toBe(0);
  });

  it("accepts a mask painted over the whole tile, as the brush panel exports it", async () => {
    const grid = await makeGrid();
    const old = (await frameRows(grid.id))[5];
    const oldPixels = await tilePixels(old.imageUrl);
    // Every pixel opaque in the panel's stroke colour: no transparency is left, so the server
    // reads the mask by luminance
    const maskDataUrl = await alphaMask({ left: 0, top: 0, width: TILE_W, height: TILE_H });
    const res = await inpaint(grid.id, 6, { maskDataUrl, editPrompt: "a calm sea", maskBlurPx: 0 });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.data.mask.editedPixels).toBe(TILE_W * TILE_H);
    expect(json.data.mask.coverage).toBe(1);
    const changes = countChanges(oldPixels.data, (await tilePixels(json.data.frame.imageUrl)).data, TILE_W, () => true);
    expect(changes.changedInside).toBeGreaterThan(TILE_W * TILE_H * 0.99);
    expect(new Set((await greyPixels(stub().inpaintCalls[0].mask!)).data)).toEqual(new Set([255]));
  });

  it("inpaints the slot that shows the grid's reference image", async () => {
    const reference = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 200, g: 30, b: 30 } } })
      .png()
      .toBuffer();
    const grid = await makeGrid({ referenceImageUrl: dataUrl(reference), anchorSlot: 5 });
    const old = (await frameRows(grid.id))[4];
    expect(old.isAnchorReference).toBe(true);
    const oldPixels = await tilePixels(old.imageUrl);
    const res = await inpaint(grid.id, 5, { maskDataUrl: await alphaMask(RECT, oldPixels.width, oldPixels.height), editPrompt: "a window" });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    const changes = countChanges(oldPixels.data, (await tilePixels(json.data.frame.imageUrl)).data, oldPixels.width, (x, y) => inside(RECT, x, y));
    expect(changes.changedOutside).toBe(0);
    expect(changes.changedInside).toBeGreaterThan(0);
    expect((await frameRows(grid.id))[4].isAnchorReference).toBe(true);
  });

  it("after a reorder edits the frame that now sits in the slot, and checks expectedFrameId", async () => {
    const grid = await makeGrid();
    const before = await frameRows(grid.id);
    const moved = await reorderRoute(post(`http://localhost:3000/api/grids/${grid.id}/reorder`, { fromIndex: 1, toIndex: 2 }), {
      params: Promise.resolve({ gridId: grid.id }),
    });
    expect(moved.status).toBe(200);
    const maskDataUrl = await alphaMask(RECT);

    let res = await inpaint(grid.id, 1, { maskDataUrl, editPrompt: "a kettle", expectedFrameId: before[0].id });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/another frame/);
    expect(stub().inpaintCalls).toHaveLength(0);

    res = await inpaint(grid.id, 1, { maskDataUrl, editPrompt: "a kettle", expectedFrameId: before[1].id });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    const after = await frameRows(grid.id);
    expect([after[0].id, after[0].version, after[0].previousImageUrl]).toEqual([before[1].id, 2, before[1].imageUrl]);
    expect([after[1].id, after[1].version, after[1].imageUrl]).toEqual([before[0].id, 1, before[0].imageUrl]);
  });

  describe("refusals", () => {
    it("answers 400 for a bad slot, body or mask without calling a provider", async () => {
      const grid = await makeGrid();
      const before = await stateOf(grid.id);
      stub().requests.length = 0;
      const good = await alphaMask(RECT);
      const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
      const whitePng = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ffffff" } }).png().toBuffer();
      const transparent = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } })
        .png()
        .toBuffer();
      const wide = await sharp({ create: { width: 5000, height: 8, channels: 3, background: "#ffffff" } }).png().toBuffer();
      const prompt = { editPrompt: "fix the hand" };

      const cases: Array<[string, unknown, RegExp]> = [
        ["missing prompt", { maskDataUrl: good }, /Invalid inpaint request/],
        ["empty prompt", { maskDataUrl: good, editPrompt: "   " }, /editPrompt must not be empty/],
        ["long prompt", { maskDataUrl: good, editPrompt: "x".repeat(1001) }, /at most 1000/],
        ["missing mask", prompt, /Invalid inpaint request/],
        ["mask is a URL", { ...prompt, maskDataUrl: "https://example.com/mask.png" }, /PNG data URL/],
        ["JPEG labelled as JPEG", { ...prompt, maskDataUrl: dataUrl(jpeg, "image/jpeg") }, /PNG data URL/],
        ["JPEG labelled as PNG", { ...prompt, maskDataUrl: dataUrl(jpeg) }, /must be a PNG image, not jpeg/],
        ["truncated base64", { ...prompt, maskDataUrl: good.slice(0, -2) }, /complete base64 payload/],
        ["half a PNG", { ...prompt, maskDataUrl: dataUrl(whitePng.subarray(0, Math.floor(whitePng.length / 2))) }, /could not be read as a PNG/],
        ["fully transparent mask", { ...prompt, maskDataUrl: dataUrl(transparent) }, /selects nothing/],
        ["all-black opaque mask", { ...prompt, maskDataUrl: await luminanceMask(null, 64, 64) }, /selects nothing/],
        ["5000 px wide mask", { ...prompt, maskDataUrl: dataUrl(wide) }, /5000×8/],
        ["oversized mask", { ...prompt, maskDataUrl: `data:image/png;base64,${"A".repeat(11_200_000)}` }, /too large/],
        ["blur -1", { ...prompt, maskDataUrl: good, maskBlurPx: -1 }, /between 0 and 64/],
        ["blur 65", { ...prompt, maskDataUrl: good, maskBlurPx: 65 }, /between 0 and 64/],
        ["blur 1.5", { ...prompt, maskDataUrl: good, maskBlurPx: 1.5 }, /whole number/],
        ["seed -1", { ...prompt, maskDataUrl: good, seed: -1 }, /seed must be between/],
        ["unknown key", { ...prompt, maskDataUrl: good, negativePrompt: "x" }, /Unrecognized key/],
        ["null body", null, /Invalid inpaint request/],
        ["array body", [], /Invalid inpaint request/],
      ];
      for (const [name, body, message] of cases) {
        const res = await inpaint(grid.id, 3, body);
        const json = await res.json();
        expect(res.status, name).toBe(400);
        expect(json.error, name).toMatch(message);
      }
      expect((await inpaint(grid.id, 3, undefined, "{not json")).status).toBe(400);
      expect((await inpaint(grid.id, 3, undefined, "")).status).toBe(400);
      for (const slot of ["0", "10", "1.5", "-1", "abc"]) {
        expect((await inpaint(grid.id, slot, { ...prompt, maskDataUrl: good })).status, slot).toBe(400);
      }
      expect(stub().requests).toHaveLength(0);
      expect(await stateOf(grid.id)).toEqual(before);
    });

    it("answers 404 for an unknown grid", async () => {
      const res = await inpaint("no-such-grid", 3, { maskDataUrl: await alphaMask(RECT), editPrompt: "x" });
      expect(res.status).toBe(404);
      expect(stub().requests).toHaveLength(0);
    });

    it("answers 409 while the grid is still generating", async () => {
      stub().delay({ provider: "fal", ms: 1500, times: 9 });
      const gridId = await startGrid();
      const res = await inpaint(gridId, 3, { maskDataUrl: await alphaMask(RECT), editPrompt: "x" });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/generating/);
      const events = await waitForTerminal(gridId);
      expect(events.at(-1)?.type).toBe("grid_completed");
      expect(stub().inpaintCalls).toHaveLength(0);
      expect((await frameRows(gridId)).every((frame) => frame.version === 1)).toBe(true);
    });

    it("answers 502 and changes nothing when both image providers fail, and falls over when only Fal does", async () => {
      const grid = await makeGrid();
      const before = await stateOf(grid.id);
      stub().requests.length = 0;
      stub().fail({ provider: "fal", times: Infinity });
      stub().fail({ provider: "replicate", times: Infinity });
      const body = { maskDataUrl: await alphaMask(RECT), editPrompt: "a red lantern" };

      let res = await inpaint(grid.id, 3, body);
      expect(res.status).toBe(502);
      expect((await res.json()).error).toMatch(/Tile inpainting failed/);
      expect(imageRequests().length).toBeGreaterThanOrEqual(2);
      expect(await stateOf(grid.id)).toEqual(before);

      // Fal alone failing: Replicate's fill model does the edit
      stub().reset();
      (await import("@/lib/ai/providers/registry")).resetCircuitBreaker();
      stub().fail({ provider: "fal", times: Infinity });
      res = await inpaint(grid.id, 3, body);
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(200);
      expect(json.data.meta.image).toMatchObject({ provider: "replicate", model: "black-forest-labs/flux-fill-pro" });
      expect(stub().inpaintCalls.at(-1)).toMatchObject({ provider: "replicate", outputFormat: "png" });
    });

    it("answers 502 and changes nothing when the provider's picture cannot be decoded", async () => {
      const grid = await makeGrid();
      const before = await stateOf(grid.id);
      const fetchFn: typeof fetch = async () =>
        new Response(JSON.stringify({ images: [{ url: "data:image/png;base64,bm90IGEgcGljdHVyZQ==" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      const { inpaintGridFrame } = await import("@/lib/grids/frame-inpaint");
      const outcome = await inpaintGridFrame(
        grid.id,
        3,
        { maskDataUrl: await alphaMask(RECT), editPrompt: "a red lantern" },
        { fetchFn }
      ).then(
        () => null,
        (error: unknown) => error as { status?: number; message?: string }
      );
      expect(outcome?.status).toBe(502);
      expect(outcome?.message).toMatch(/could not be used/);
      expect(await stateOf(grid.id)).toEqual(before);
    });

    it("answers 503 when no image provider is configured", async () => {
      const grid = await makeGrid();
      delete process.env.FAL_KEY;
      delete process.env.REPLICATE_API_TOKEN;
      const res = await inpaint(grid.id, 3, { maskDataUrl: await alphaMask(RECT), editPrompt: "x" });
      expect(res.status).toBe(503);
    });
  });
});
