import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { POST as generateRoute } from "@/app/api/grids/generate/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { POST as reorderRoute } from "@/app/api/grids/[gridId]/reorder/route";
import { POST as restoreRoute } from "@/app/api/grids/[gridId]/history/[actionId]/restore/route";
import { GET as historyRoute } from "@/app/api/grids/[gridId]/history/route";
import { prisma, createProject, createAssetLockerItem, getGridById } from "@/lib/db";
import { ASSET_PRESENCE_MARKER } from "@/lib/assets/presence";
import {
  CAMERA_RIG_MARKER,
  GridStreamEvent,
  gridStreamManager,
  isTerminalGridEvent,
  splitPromptClauses,
} from "@/lib/grids";
import { useProviderStub } from "../support/provider-env";

const MEDIA_ROOT = path.join(process.cwd(), "public", "media");
const TILE_W = 1280;
const TILE_H = 720;

let projectId: string;
const gridIds = new Set<string>();
const assetIds: string[] = [];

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

/** Starts a grid through the real generate route; resolves with its id without waiting for the tiles. */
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
  const grid = await getGridById(gridId);
  return grid!;
}

const regenerate = (gridId: string, frameIndex: string | number, body?: unknown, raw?: string) =>
  regenerateRoute(
    post(`http://localhost:3000/api/grids/${gridId}/frames/${frameIndex}/regenerate`, body, raw),
    { params: Promise.resolve({ gridId, frameIndex: String(frameIndex) }) }
  );

function fileOf(url: string) {
  return path.join(MEDIA_ROOT, url.replace(/^\/media\//, "").split("?")[0]);
}

async function frameRows(gridId: string) {
  return prisma.gridFrame.findMany({ where: { gridId }, orderBy: { frameIndex: "asc" } });
}

/** One pixel of a tile file, away from the darker centre block the stub draws. */
async function tilePixel(url: string): Promise<number[]> {
  const { data } = await sharp(await fs.promises.readFile(fileOf(url)))
    .extract({ left: 40, top: 40, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
}

/** One pixel of the contact sheet inside the tile of `slot` (near its right edge, mid height). */
async function sheetPixel(sheet: Buffer, slot: number): Promise<number[]> {
  const col = (slot - 1) % 3;
  const row = Math.floor((slot - 1) / 3);
  const left = 24 + col * (TILE_W + 16) + Math.round(TILE_W * 0.9);
  const top = 24 + 110 + 20 + row * (TILE_H + 16) + Math.round(TILE_H * 0.5);
  const { data } = await sharp(sheet)
    .extract({ left, top, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
}

function distance(a: number[], b: number[]): number {
  return Math.max(...a.map((value, idx) => Math.abs(value - b[idx])));
}

/** Everything a failed regenerate must leave untouched. */
async function stateOf(gridId: string) {
  const grid = await prisma.gridGeneration.findUnique({ where: { id: gridId } });
  const frames = await frameRows(gridId);
  const history = await prisma.gridActionHistory.findMany({ where: { gridId }, orderBy: { id: "asc" } });
  const files = (await fs.promises.readdir(path.join(MEDIA_ROOT, "grids", gridId))).sort();
  return { grid, frames, history, files };
}

describe("Single-tile camera rig regenerate API (task 4.1)", { timeout: 60000 }, () => {
  const stub = useProviderStub();
  const llmRequests = () => stub().requests.filter((r) => r.provider === "openai" || r.provider === "anthropic");
  const imageRequests = () => stub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");

  beforeAll(async () => {
    const project = await createProject({ title: "Regenerate Test Project", studioBrand: "REGEN TEST" });
    projectId = project.id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    for (const gridId of gridIds) {
      await fs.promises.rm(path.join(MEDIA_ROOT, "grids", gridId), { recursive: true, force: true });
    }
    await prisma.assetLockerItem.deleteMany({ where: { id: { in: assetIds } } });
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("re-directs and re-renders one tile with the requested rig, and restore brings the old tile back", async () => {
    const grid = await makeGrid();
    const before = await frameRows(grid.id);
    const old = before[2];
    const oldSheet = await fs.promises.readFile(fileOf(grid.compositeGridUrl!));
    const oldTileBytes = await fs.promises.readFile(fileOf(old.imageUrl));
    stub().requests.length = 0;

    const res = await regenerate(grid.id, 3, {
      cameraAdjustment: "low_angle",
      focalLengthMm: 85,
      aperture: "f/1.4",
      cameraAzimuthDeg: 30,
      cameraElevationDeg: 10,
    });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    const data = json.data;

    const after = await frameRows(grid.id);
    const row = after[2];
    expect(row.id).toBe(old.id);
    expect(row.focalLengthMm).toBe(85);
    expect(row.aperture).toBe("f/1.4");
    expect(row.cameraAzimuthDeg).toBe(30);
    expect(row.cameraElevationDeg).toBe(10);
    expect(row.version).toBe(2);
    expect(row.previousImageUrl).toBe(old.imageUrl);
    expect(row.imageUrl).not.toBe(old.imageUrl);
    expect(row.imageUrl).toMatch(new RegExp(`/grids/${grid.id}/frame_${old.id}_[0-9a-f]{12}\\.webp$`));
    expect(row.generationPrompt).toContain(`${CAMERA_RIG_MARKER} 85mm, f/1.4, azimuth 30°, elevation 10°, low angle`);
    expect(row.shotType).toContain("low angle");
    expect(data.frame.id).toBe(old.id);
    expect(data.frame.imageUrl).toBe(row.imageUrl);
    expect(data.seed).toBe(row.seed);
    expect(data.meta.llm.provider).toBe("openai");
    expect(data.meta.image.provider).toBe("fal");

    // The new tile is a real picture of the tile size and differs from the old one, which is kept
    const meta = await sharp(await fs.promises.readFile(fileOf(row.imageUrl))).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([TILE_W, TILE_H, "webp"]);
    expect(distance(await tilePixel(row.imageUrl), await tilePixel(old.imageUrl))).toBeGreaterThan(8);
    expect((await fs.promises.readFile(fileOf(old.imageUrl))).equals(oldTileBytes)).toBe(true);

    // The other 8 rows hold exactly the values they had (the layout commit rewrites every row,
    // so only updatedAt moves)
    for (const idx of [0, 1, 3, 4, 5, 6, 7, 8]) {
      expect({ ...after[idx], updatedAt: null }).toEqual({ ...before[idx], updatedAt: null });
    }

    // New contact sheet: slot 3 changed, slot 1 did not; the old sheet file is gone
    const stored = await getGridById(grid.id);
    expect(stored!.compositeGridUrl).toBe(data.grid.compositeGridUrl);
    expect(stored!.compositeGridUrl).not.toBe(grid.compositeGridUrl);
    const newSheet = await fs.promises.readFile(fileOf(stored!.compositeGridUrl!));
    expect(distance(await sheetPixel(newSheet, 3), await sheetPixel(oldSheet, 3))).toBeGreaterThan(8);
    expect(distance(await sheetPixel(newSheet, 1), await sheetPixel(oldSheet, 1))).toBeLessThan(6);
    expect(fs.existsSync(fileOf(grid.compositeGridUrl!))).toBe(false);

    // One history entry, listed by the history route
    const history = await prisma.gridActionHistory.findMany({ where: { gridId: grid.id } });
    expect(history).toHaveLength(1);
    expect(history[0].actionType).toBe("regenerate_tile");
    expect(history[0].id).toBe(data.actionId);
    const listed = await (
      await historyRoute(new Request(`http://localhost:3000/api/grids/${grid.id}/history`), {
        params: Promise.resolve({ gridId: grid.id }),
      })
    ).json();
    expect(listed.data.map((entry: { actionType: string }) => entry.actionType)).toEqual(["regenerate_tile"]);

    // One director call carrying the regeneration block, the locked anchor and the numbers
    expect(llmRequests()).toHaveLength(1);
    const message = llmRequests()[0].userMessage ?? "";
    expect(message).toContain("SINGLE-TILE REGENERATION REQUEST");
    expect(message).toContain("Target Frame to Regenerate: Frame 3");
    expect(message).toContain("Camera Adjustment Cue: low_angle");
    expect(message).toContain("Specific Focal Length: 85mm");
    expect(message).toContain("Specific Aperture: f/1.4");
    expect(message).toContain("Specific Camera Azimuth: 30°");
    expect(message).toContain("Specific Camera Elevation: 10°");
    expect(message).toContain("Locked global_style_anchor");
    expect(message).toContain(JSON.parse(grid.globalStyleJson).subject_dna);
    expect(message).toContain("Current Definition of Frame 3");
    expect(message).toContain(old.shotType);
    // One image call with the stored seed and the stored prompt
    expect(imageRequests()).toHaveLength(1);
    const imageBody = imageRequests()[0].body as { seed: number; image_size: { width: number; height: number } };
    expect(imageBody.seed).toBe(row.seed);
    expect(imageBody.image_size).toEqual({ width: TILE_W, height: TILE_H });

    // Restore of that entry: the frame is back as it was
    const restored = await restoreRoute(
      post(`http://localhost:3000/api/grids/${grid.id}/history/${data.actionId}/restore`),
      { params: Promise.resolve({ gridId: grid.id, actionId: data.actionId }) }
    );
    expect(restored.status).toBe(200);
    const back = (await frameRows(grid.id))[2];
    expect({ ...back, updatedAt: null }).toEqual({ ...old, updatedAt: null });
    expect(back.previousImageUrl).toBeNull();
    expect(back.version).toBe(1);
  });

  it("chooses, sends and stores the seed: explicit, locked, re-rolled, and refuses a no-op", async () => {
    const grid = await makeGrid();
    const before = await frameRows(grid.id);
    stub().requests.length = 0;

    // Explicit seed: no director call, same prompt, the seed reaches the provider and the row
    let res = await regenerate(grid.id, 2, { seed: 1234 });
    let json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.data.seed).toBe(1234);
    expect(json.data.meta.llm).toBeUndefined();
    expect(llmRequests()).toHaveLength(0);
    expect(imageRequests()).toHaveLength(1);
    expect((imageRequests()[0].body as { seed: number }).seed).toBe(1234);
    let row = (await frameRows(grid.id))[1];
    expect(row.seed).toBe(1234);
    expect(row.generationPrompt).toBe(before[1].generationPrompt);
    expect(row.version).toBe(2);
    expect(distance(await tilePixel(row.imageUrl), await tilePixel(before[1].imageUrl))).toBeGreaterThan(8);

    // The same seed again with no camera change is a no-op: refused before any provider call
    stub().requests.length = 0;
    res = await regenerate(grid.id, 2, { seed: 1234 });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/nothing to change/);
    res = await regenerate(grid.id, 2, { lockSeed: true });
    expect(res.status).toBe(400);
    expect(stub().requests).toHaveLength(0);

    // Locked seed with a camera change: the frame's seed is sent again
    res = await regenerate(grid.id, 2, { lockSeed: true, cameraAdjustment: "zoom_in" });
    json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.data.seed).toBe(1234);
    expect(llmRequests()).toHaveLength(1);
    expect((imageRequests()[0].body as { seed: number }).seed).toBe(1234);
    row = (await frameRows(grid.id))[1];
    expect(row.seed).toBe(1234);
    expect(row.version).toBe(3);
    // Values the request did not give come from the director's answer
    expect(row.focalLengthMm).toBe(50);
    expect(row.generationPrompt).toContain(`${CAMERA_RIG_MARKER} 50mm, f/2.8, azimuth -15°, elevation 0°, zoom in`);

    // Empty body: a new seed, no director call
    stub().requests.length = 0;
    res = await regenerate(grid.id, 2, {});
    json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.data.seed).not.toBe(1234);
    expect(Number.isInteger(json.data.seed) && json.data.seed >= 0 && json.data.seed <= 2147483647).toBe(true);
    expect(llmRequests()).toHaveLength(0);
    expect((imageRequests()[0].body as { seed: number }).seed).toBe(json.data.seed);
    row = (await frameRows(grid.id))[1];
    expect(row.seed).toBe(json.data.seed);
    expect(row.version).toBe(4);
    expect(row.generationPrompt.split(CAMERA_RIG_MARKER)).toHaveLength(2);
  });

  it("keeps the frame's asset presence clause, once, through repeated regenerations and a deleted asset", async () => {
    const asset = await createAssetLockerItem({
      name: "Brass Lantern",
      category: "product",
      referenceImageUrl: "https://example.com/lantern.png",
      lockedVisualDna: "dented brass storm lantern with green glass",
    });
    assetIds.push(asset.id);
    const grid = await makeGrid({ assetLockerTokens: [{ assetId: asset.id, frames: [3, 4] }] });
    const before = await frameRows(grid.id);
    const clause3 = splitPromptClauses(before[2].generationPrompt).assetClause;
    const clause6 = splitPromptClauses(before[5].generationPrompt).assetClause;
    expect(clause3).toContain("Present in this frame: Brass Lantern");
    expect(clause6).toContain("Must NOT appear in this frame: Brass Lantern");
    stub().requests.length = 0;

    for (const body of [{ cameraAdjustment: "orbit_left" }, { focalLengthMm: 100 }]) {
      const res = await regenerate(grid.id, 3, body);
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    }
    let prompt = (await frameRows(grid.id))[2].generationPrompt;
    expect(prompt.endsWith(clause3)).toBe(true);
    expect(prompt.split(CAMERA_RIG_MARKER)).toHaveLength(2);
    expect(prompt.split(ASSET_PRESENCE_MARKER)).toHaveLength(2);
    expect(prompt.indexOf(CAMERA_RIG_MARKER)).toBeLessThan(prompt.indexOf(ASSET_PRESENCE_MARKER));
    expect(prompt).toContain(`${CAMERA_RIG_MARKER} 100mm`);
    // The director was told about the asset, and its current-frame text carried no clause
    const message = llmRequests()[1].userMessage ?? "";
    expect(message).toContain('Name: "Brass Lantern"');
    expect(message).not.toContain(CAMERA_RIG_MARKER.trim());
    expect(message).not.toContain(ASSET_PRESENCE_MARKER.trim());
    // The image provider received the clause
    expect(JSON.stringify(imageRequests().at(-1)!.body)).toContain("Camera Rig");

    // The asset is deleted afterwards: the regenerate still works and keeps the clause word for word
    await prisma.assetLockerItem.delete({ where: { id: asset.id } });
    const res = await regenerate(grid.id, 6, { cameraAdjustment: "high_angle" });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    prompt = (await frameRows(grid.id))[5].generationPrompt;
    expect(prompt.endsWith(clause6)).toBe(true);
    expect(prompt.split(ASSET_PRESENCE_MARKER)).toHaveLength(2);
  });

  it("after a reorder regenerates the frame that now sits in the slot, and checks expectedFrameId", async () => {
    const grid = await makeGrid();
    const before = await frameRows(grid.id);
    const moved = await reorderRoute(
      post(`http://localhost:3000/api/grids/${grid.id}/reorder`, { fromIndex: 1, toIndex: 2 }),
      { params: Promise.resolve({ gridId: grid.id }) }
    );
    expect(moved.status).toBe(200);
    const awayBytes = await fs.promises.readFile(fileOf(before[0].imageUrl));

    let res = await regenerate(grid.id, 1, { expectedFrameId: before[0].id });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/another frame/);

    res = await regenerate(grid.id, 1, { expectedFrameId: before[1].id, cameraAdjustment: "dutch_tilt" });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.data.frame.id).toBe(before[1].id);
    const after = await frameRows(grid.id);
    expect(after[0].id).toBe(before[1].id);
    expect(after[0].version).toBe(2);
    expect(after[0].gridCoordinate).toBe("row_1_col_1");
    expect(after[1].id).toBe(before[0].id);
    expect(after[1].imageUrl).toBe(before[0].imageUrl);
    expect(after[1].version).toBe(1);
    expect((await fs.promises.readFile(fileOf(before[0].imageUrl))).equals(awayBytes)).toBe(true);
    // The director was asked about slot 1, where the frame is now
    const message = llmRequests().at(-1)!.userMessage ?? "";
    expect(message).toContain("Target Frame to Regenerate: Frame 1");
  });

  it("runs two regenerations of the same slot one after the other", async () => {
    const grid = await makeGrid();
    const [a, b] = await Promise.all([
      regenerate(grid.id, 4, { cameraAdjustment: "golden_hour" }),
      regenerate(grid.id, 4, { seed: 77 }),
    ]);
    const first = (await a.json()).data;
    const second = (await b.json()).data;
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(first.frame.version).toBe(2);
    expect(second.frame.version).toBe(3);
    expect(second.frame.previousImageUrl).toBe(first.frame.imageUrl);
    // The second request re-rolled the prompt the first one wrote
    expect(second.frame.generationPrompt).toBe(first.frame.generationPrompt);
    const row = (await frameRows(grid.id))[3];
    expect(row.version).toBe(3);
    expect(row.seed).toBe(77);
    const history = await prisma.gridActionHistory.findMany({ where: { gridId: grid.id } });
    expect(history.map((entry) => entry.actionType)).toEqual(["regenerate_tile", "regenerate_tile"]);
    expect(fs.existsSync(fileOf(first.frame.imageUrl))).toBe(true);
  });

  describe("refusals", () => {
    it("answers 400 for a bad slot or body without calling a provider or reading the grid", async () => {
      const bad: Array<[string | number, unknown, string?]> = [
        [0, {}],
        [10, {}],
        ["abc", {}],
        ["1.5", {}],
        ["-1", {}],
        [3, { focalLengthMm: 13 }],
        [3, { focalLengthMm: 136 }],
        [3, { focalLengthMm: 50.5 }],
        [3, { focalLengthMm: "50" }],
        [3, { aperture: "f/1.0" }],
        [3, { aperture: "f/22" }],
        [3, { aperture: "2.8" }],
        [3, { aperture: "f/abc" }],
        [3, { cameraAzimuthDeg: 181 }],
        [3, { cameraAzimuthDeg: -181 }],
        [3, { cameraElevationDeg: 86 }],
        [3, { cameraElevationDeg: -46 }],
        [3, { seed: -1 }],
        [3, { seed: 2147483648 }],
        [3, { seed: 1.5 }],
        [3, { lockSeed: "yes" }],
        [3, { cameraAdjustment: "spin_around" }],
        [3, { customPromptOverride: "   " }],
        [3, { customPromptOverride: "x".repeat(2001) }],
        [3, { unknownKey: 1 }],
        [3, null],
        [3, [1, 2]],
        [3, undefined, "{not json"],
      ];
      for (const [slot, body, raw] of bad) {
        const res = await regenerate("grid_that_does_not_exist", slot, body, raw);
        expect(res.status, `slot ${slot} body ${raw ?? JSON.stringify(body)}`).toBe(400);
        expect(typeof (await res.json()).error).toBe("string");
      }
      expect(stub().requests).toHaveLength(0);
    });

    it("accepts the edges of every range", async () => {
      const grid = await makeGrid();
      for (const body of [
        { focalLengthMm: 14, aperture: "f/1.2", cameraAzimuthDeg: -180, cameraElevationDeg: -45, seed: 0 },
        { focalLengthMm: 135, aperture: "f/16", cameraAzimuthDeg: 180, cameraElevationDeg: 85, seed: 2147483647 },
      ]) {
        const res = await regenerate(grid.id, 7, body);
        const json = await res.json();
        expect(res.status, JSON.stringify(json)).toBe(200);
        expect(json.data.frame.focalLengthMm).toBe(body.focalLengthMm);
        expect(json.data.frame.aperture).toBe(body.aperture);
        expect(json.data.frame.cameraAzimuthDeg).toBe(body.cameraAzimuthDeg);
        expect(json.data.frame.cameraElevationDeg).toBe(body.cameraElevationDeg);
        expect(json.data.frame.seed).toBe(body.seed);
      }
    });

    it("answers 404 for an unknown grid", async () => {
      const res = await regenerate("grid_that_does_not_exist", 3, {});
      expect(res.status).toBe(404);
      expect(stub().requests).toHaveLength(0);
    });

    it("answers 409 while the grid is still generating", async () => {
      stub().delay({ provider: "fal", ms: 1500, times: 9 });
      const gridId = await startGrid();
      const res = await regenerate(gridId, 3, { cameraAdjustment: "zoom_in" });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/generating/);
      const events = await waitForTerminal(gridId);
      expect(events.at(-1)?.type).toBe("grid_completed");
      // Nine tile calls and the one plan call: the refused regenerate called nobody
      expect(imageRequests()).toHaveLength(9);
      expect(llmRequests()).toHaveLength(1);
      expect((await frameRows(gridId)).every((frame) => frame.version === 1)).toBe(true);
    });

    it("answers 409 for the slot that shows the reference image", async () => {
      const reference = await sharp({
        create: { width: 640, height: 480, channels: 3, background: { r: 200, g: 30, b: 30 } },
      })
        .png()
        .toBuffer();
      const grid = await makeGrid({
        referenceImageUrl: `data:image/png;base64,${reference.toString("base64")}`,
        anchorSlot: 5,
      });
      const before = await stateOf(grid.id);
      stub().requests.length = 0;
      const res = await regenerate(grid.id, 5, { cameraAdjustment: "zoom_in" });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/reference image/);
      expect(stub().requests).toHaveLength(0);
      expect(await stateOf(grid.id)).toEqual(before);
      // Another slot of the same grid can be regenerated
      expect((await regenerate(grid.id, 4, { cameraAdjustment: "zoom_in" })).status).toBe(200);
    });

    it("answers 502 and changes nothing when both LLM providers fail", async () => {
      const grid = await makeGrid();
      const before = await stateOf(grid.id);
      stub().requests.length = 0;
      stub().fail({ provider: "openai", times: Infinity });
      stub().fail({ provider: "anthropic", times: Infinity });

      const res = await regenerate(grid.id, 3, { cameraAdjustment: "macro_shift" });
      expect(res.status).toBe(502);
      const error = (await res.json()).error as string;
      expect(error).toMatch(/OpenAI/);
      expect(error).toMatch(/Anthropic/);
      expect(imageRequests()).toHaveLength(0);
      expect(await stateOf(grid.id)).toEqual(before);
    });

    it("falls over to Anthropic when OpenAI fails", async () => {
      const grid = await makeGrid();
      stub().fail({ provider: "openai", times: Infinity });
      const res = await regenerate(grid.id, 3, { cameraAdjustment: "macro_shift" });
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(200);
      expect(json.data.meta.llm.provider).toBe("anthropic");
      expect(json.data.frame.shotType).toContain("macro shift");
    });

    it("answers 502 and changes nothing when both image providers fail", async () => {
      const grid = await makeGrid();
      const before = await stateOf(grid.id);
      stub().requests.length = 0;
      stub().fail({ provider: "fal", times: Infinity });
      stub().fail({ provider: "replicate", times: Infinity });

      const res = await regenerate(grid.id, 3, { cameraAdjustment: "dramatic_rim", seed: 5 });
      expect(res.status).toBe(502);
      expect(llmRequests()).toHaveLength(1);
      expect(imageRequests().length).toBeGreaterThanOrEqual(2);
      expect(await stateOf(grid.id)).toEqual(before);
    });

    it("answers 503 when no provider is configured", async () => {
      const grid = await makeGrid();
      delete process.env.FAL_KEY;
      delete process.env.REPLICATE_API_TOKEN;
      let res = await regenerate(grid.id, 3, {});
      expect(res.status).toBe(503);
      Object.assign(process.env, stub().env());
      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      res = await regenerate(grid.id, 3, { cameraAdjustment: "zoom_out" });
      expect(res.status).toBe(503);
      // A plain re-roll needs no LLM
      res = await regenerate(grid.id, 3, {});
      expect(res.status).toBe(200);
    });
  });
});
