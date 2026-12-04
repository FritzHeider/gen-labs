import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { POST as reorderRoute } from "@/app/api/grids/[gridId]/reorder/route";
import { POST as restoreRoute } from "@/app/api/grids/[gridId]/history/[actionId]/restore/route";
import { GET as historyRoute } from "@/app/api/grids/[gridId]/history/route";
import { GET as streamRoute } from "@/app/api/grids/[gridId]/stream/route";
import { prisma, createProject, createGrid, getGridById, recordActionSnapshot } from "@/lib/db";
import * as historyRepository from "@/lib/db/repositories/history-repository";
import {
  gridStreamManager,
  reorderGridTiles,
  restoreGridHistory,
  parseGridSnapshot,
  remapAssetPresence,
  permutationFromRequest,
  withGridLock,
  GridRequestError,
} from "@/lib/grids";
import { LocalMediaStore, MediaStore, getMediaStore } from "@/lib/storage/media-store";

const TILE_W = 240;
const TILE_H = 160;

// Nine clearly different solid colours; colour i belongs to the frame created in slot i + 1
const COLORS = [
  { r: 220, g: 30, b: 30 },
  { r: 30, g: 200, b: 30 },
  { r: 30, g: 30, b: 220 },
  { r: 230, g: 230, b: 30 },
  { r: 30, g: 220, b: 220 },
  { r: 220, g: 30, b: 220 },
  { r: 240, g: 240, b: 240 },
  { r: 120, g: 60, b: 10 },
  { r: 250, g: 140, b: 20 },
];

// The generator labels slots "row_R_col_C"; a reorder must keep each slot's own label
const SLOT_LABELS = Array.from({ length: 9 }, (_, idx) => `row_${Math.floor(idx / 3) + 1}_col_${(idx % 3) + 1}`);

let tempRoot: string;
let tempStore: LocalMediaStore;
let projectId: string;
const defaultStoreGridIds: string[] = [];

type Store = MediaStore;

async function makeGrid(
  store: Store,
  extra?: { status?: string; assetPresence?: Array<{ assetId: string; frames: number[] }>; anchorSlot?: number }
) {
  const grid = await createGrid({
    projectId,
    userPrompt: "reorder test",
    globalStyleJson: "{}",
    anchorSlot: extra?.anchorSlot ?? 5,
    assetPresence: extra?.assetPresence,
    status: "generating",
    frames: COLORS.map((_, idx) => ({
      frameIndex: idx + 1,
      gridCoordinate: SLOT_LABELS[idx],
      isAnchorReference: idx + 1 === (extra?.anchorSlot ?? 5),
      shotType: `Shot ${idx + 1}`,
      lensAndCamera: "50mm",
      safeZoneNotes: "",
      animaticMotionCue: "",
      directorNote: `note ${idx + 1}`,
      generationPrompt: `prompt ${idx + 1}`,
      imageUrl: "pending",
      width: TILE_W,
      height: TILE_H,
    })),
  });

  for (let idx = 0; idx < COLORS.length; idx++) {
    const tile = await sharp({
      create: { width: TILE_W, height: TILE_H, channels: 3, background: COLORS[idx] },
    })
      .webp({ lossless: true })
      .toBuffer();
    const upload = await store.save(`grids/${grid.id}/frame_${idx + 1}.webp`, tile, "image/webp");
    await prisma.gridFrame.update({
      where: { gridId_frameIndex: { gridId: grid.id, frameIndex: idx + 1 } },
      data: { imageUrl: upload.url },
    });
  }
  const composite = await store.save(`grids/${grid.id}/composite.webp`, Buffer.from("old sheet"), "image/webp");
  await prisma.gridGeneration.update({
    where: { id: grid.id },
    data: { status: extra?.status ?? "completed", compositeGridUrl: composite.url },
  });
  if (store !== tempStore) defaultStoreGridIds.push(grid.id);

  const stored = await getGridById(grid.id);
  return stored!;
}

function keyOf(url: string) {
  return url.replace(/^\/media\//, "").split("?")[0];
}

/** Index (0..8) of the test colour at the centre of each slot of a stitched sheet. */
async function sheetColors(store: Store, compositeUrl: string): Promise<number[]> {
  const sheet = await store.get(keyOf(compositeUrl));
  const found: number[] = [];
  for (let slot = 0; slot < 9; slot++) {
    const left = 24 + (slot % 3) * (TILE_W + 16) + TILE_W / 2;
    const top = 24 + 110 + 20 + Math.floor(slot / 3) * (TILE_H + 16) + TILE_H / 2;
    const { data } = await sharp(sheet)
      .extract({ left, top, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const match = COLORS.findIndex(
      (c) => Math.abs(c.r - data[0]) < 25 && Math.abs(c.g - data[1]) < 25 && Math.abs(c.b - data[2]) < 25
    );
    found.push(match);
  }
  return found;
}

async function slotOrderOfFrames(gridId: string, originalIds: string[]): Promise<number[]> {
  const frames = await prisma.gridFrame.findMany({ where: { gridId }, orderBy: { frameIndex: "asc" } });
  expect(frames.map((f) => f.frameIndex)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  return frames.map((f) => originalIds.indexOf(f.id));
}

function post(url: string, body?: unknown, raw?: string) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

const reorderVia = (gridId: string, body?: unknown, raw?: string) =>
  reorderRoute(post(`http://localhost:3000/api/grids/${gridId}/reorder`, body, raw), {
    params: Promise.resolve({ gridId }),
  });

const restoreVia = (gridId: string, actionId: string) =>
  restoreRoute(post(`http://localhost:3000/api/grids/${gridId}/history/${actionId}/restore`), {
    params: Promise.resolve({ gridId, actionId }),
  });

describe("Grid reorder, history restore and undo/redo API (task 3.3)", () => {
  beforeAll(async () => {
    tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "gridforge-reorder-"));
    tempStore = new LocalMediaStore({ rootDir: tempRoot });
    const project = await createProject({ title: "Reorder Test Project", studioBrand: "REORDER TEST" });
    projectId = project.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    const store = getMediaStore("local");
    for (const gridId of defaultStoreGridIds) {
      const dir = path.join(process.cwd(), "public", "media", "grids", gridId);
      const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
      for (const name of names) await store.delete(`grids/${gridId}/${name}`);
    }
    await prisma.project.deleteMany({ where: { id: projectId } });
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  describe("reorderGridTiles", () => {
    it("swaps two tiles: rows move with their ids, the sheet is re-stitched and history holds the state before", async () => {
      const grid = await makeGrid(tempStore);
      const ids = grid.frames.map((f) => f.id);

      const result = await reorderGridTiles(grid.id, permutationFromRequest({ fromIndex: 1, toIndex: 9 }), {
        mediaStore: tempStore,
      });

      expect(await slotOrderOfFrames(grid.id, ids)).toEqual([8, 1, 2, 3, 4, 5, 6, 7, 0]);
      expect(result.frames.map((f) => f.id)).toEqual([ids[8], ...ids.slice(1, 8), ids[0]]);
      expect(result.frames.map((f) => f.gridCoordinate)).toEqual(SLOT_LABELS);
      // The picture, prompt and note travel with the frame
      expect(result.frames[0].imageUrl).toBe(grid.frames[8].imageUrl);
      expect(result.frames[0].generationPrompt).toBe("prompt 9");
      expect(result.frames[8].directorNote).toBe("note 1");

      // Pixels of the new sheet: colours 1 and 9 exchanged, the rest in place
      expect(result.grid.compositeGridUrl).toMatch(/\/grids\/.+\/composite_[0-9a-f]{12}\.webp$/);
      expect(await sheetColors(tempStore, result.grid.compositeGridUrl)).toEqual([8, 1, 2, 3, 4, 5, 6, 7, 0]);
      const stored = await getGridById(grid.id);
      expect(stored!.compositeGridUrl).toBe(result.grid.compositeGridUrl);

      // The replaced sheet is gone, the tiles are untouched
      const files = (await fs.promises.readdir(path.join(tempRoot, "grids", grid.id))).sort();
      expect(files.filter((name) => name.startsWith("composite"))).toEqual([
        path.basename(result.grid.compositeGridUrl),
      ]);
      expect(files.filter((name) => name.startsWith("frame_"))).toHaveLength(9);

      const history = await prisma.gridActionHistory.findMany({ where: { gridId: grid.id } });
      expect(history).toHaveLength(1);
      expect(history[0].id).toBe(result.actionId);
      expect(history[0].actionType).toBe("reorder_tiles");
      const snapshot = parseGridSnapshot(history[0].snapshotJson);
      expect(snapshot!.frames.map((f) => f.id)).toEqual(ids);
      expect(snapshot!.grid).toEqual({ anchorSlot: 5, assetPresenceJson: "[]" });
    });

    it("applies a full order permutation", async () => {
      const grid = await makeGrid(tempStore);
      const ids = grid.frames.map((f) => f.id);
      const order = [9, 8, 7, 6, 5, 4, 3, 2, 1];

      const result = await reorderGridTiles(grid.id, order, { mediaStore: tempStore });

      expect(await slotOrderOfFrames(grid.id, ids)).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0]);
      expect(await sheetColors(tempStore, result.grid.compositeGridUrl)).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0]);
    });

    it("moves the anchor slot and the asset presence numbers with their frames", async () => {
      const grid = await makeGrid(tempStore, {
        anchorSlot: 5,
        assetPresence: [
          { assetId: "asset_a", frames: [1, 2, 5] },
          { assetId: "asset_b", frames: [9] },
        ],
      });

      // Slot 5 <-> slot 9
      const moved = await reorderGridTiles(grid.id, permutationFromRequest({ fromIndex: 5, toIndex: 9 }), {
        mediaStore: tempStore,
      });
      expect(moved.grid.anchorSlot).toBe(9);
      expect(moved.grid.assetPresence).toEqual([
        { assetId: "asset_a", frames: [1, 2, 9] },
        { assetId: "asset_b", frames: [5] },
      ]);
      expect(moved.frames[8].isAnchorReference).toBe(true);
      const stored = await getGridById(grid.id);
      expect(stored!.anchorSlot).toBe(9);
      expect(JSON.parse(stored!.assetPresenceJson)).toEqual(moved.grid.assetPresence);

      const back = await restoreGridHistory(grid.id, moved.actionId, { mediaStore: tempStore });
      expect(back.grid.anchorSlot).toBe(5);
      expect(back.grid.assetPresence).toEqual([
        { assetId: "asset_a", frames: [1, 2, 5] },
        { assetId: "asset_b", frames: [9] },
      ]);
    });

    it("rejects a permutation that is not 1..9 once each, and the identity", async () => {
      const grid = await makeGrid(tempStore);
      for (const bad of [[1, 2, 3], [1, 1, 3, 4, 5, 6, 7, 8, 9], [0, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 5, 6, 7, 8, 9]]) {
        await expect(reorderGridTiles(grid.id, bad, { mediaStore: tempStore })).rejects.toMatchObject({
          status: 400,
        });
      }
      expect(await prisma.gridActionHistory.count({ where: { gridId: grid.id } })).toBe(0);
    });

    it("runs two reorders fired together one after the other", async () => {
      const grid = await makeGrid(tempStore);
      const ids = grid.frames.map((f) => f.id);

      const [first, second] = await Promise.all([
        reorderGridTiles(grid.id, permutationFromRequest({ fromIndex: 1, toIndex: 2 }), { mediaStore: tempStore }),
        reorderGridTiles(grid.id, permutationFromRequest({ fromIndex: 2, toIndex: 3 }), { mediaStore: tempStore }),
      ]);

      // swap(1,2) then swap(2,3): colours 2, 3, 1 in slots 1, 2, 3
      expect(await slotOrderOfFrames(grid.id, ids)).toEqual([1, 2, 0, 3, 4, 5, 6, 7, 8]);
      const stored = await getGridById(grid.id);
      expect(stored!.compositeGridUrl).toBe(second.grid.compositeGridUrl);
      expect(first.grid.compositeGridUrl).not.toBe(second.grid.compositeGridUrl);
      expect(await sheetColors(tempStore, stored!.compositeGridUrl!)).toEqual([1, 2, 0, 3, 4, 5, 6, 7, 8]);
      const sheets = (await fs.promises.readdir(path.join(tempRoot, "grids", grid.id))).filter((name) =>
        name.startsWith("composite")
      );
      expect(sheets).toEqual([path.basename(second.grid.compositeGridUrl)]);
      expect(await prisma.gridActionHistory.count({ where: { gridId: grid.id } })).toBe(2);
    });

    it("keeps the old sheet and removes the new one when the database write fails", async () => {
      const grid = await makeGrid(tempStore);
      const ids = grid.frames.map((f) => f.id);
      vi.spyOn(historyRepository, "commitGridLayoutChange").mockRejectedValueOnce(new Error("db is down"));

      await expect(
        reorderGridTiles(grid.id, permutationFromRequest({ fromIndex: 1, toIndex: 2 }), { mediaStore: tempStore })
      ).rejects.toThrow("db is down");

      const stored = await getGridById(grid.id);
      expect(stored!.compositeGridUrl).toBe(grid.compositeGridUrl);
      expect(await slotOrderOfFrames(grid.id, ids)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      const sheets = (await fs.promises.readdir(path.join(tempRoot, "grids", grid.id))).filter((name) =>
        name.startsWith("composite")
      );
      expect(sheets).toEqual(["composite.webp"]);
      expect(await prisma.gridActionHistory.count({ where: { gridId: grid.id } })).toBe(0);
    });

    it("answers 409 when the frames moved between the read and the write", async () => {
      const grid = await makeGrid(tempStore);
      const realCommit = historyRepository.commitGridLayoutChange;
      vi.spyOn(historyRepository, "commitGridLayoutChange").mockImplementationOnce(async (input) => {
        // Another server instance swaps two frames in between
        await prisma.gridFrame.update({ where: { id: grid.frames[0].id }, data: { frameIndex: 99 } });
        return realCommit(input);
      });

      await expect(
        reorderGridTiles(grid.id, permutationFromRequest({ fromIndex: 3, toIndex: 4 }), { mediaStore: tempStore })
      ).rejects.toMatchObject({ status: 409 });
      expect(await prisma.gridActionHistory.count({ where: { gridId: grid.id } })).toBe(0);
      const sheets = (await fs.promises.readdir(path.join(tempRoot, "grids", grid.id))).filter((name) =>
        name.startsWith("composite")
      );
      expect(sheets).toEqual(["composite.webp"]);
    });

    it("refuses a grid that is generating, failed, active in this process or missing a tile file", async () => {
      const generating = await makeGrid(tempStore, { status: "generating" });
      await expect(reorderGridTiles(generating.id, [2, 1, 3, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore })).rejects.toMatchObject({ status: 409 });

      const failed = await makeGrid(tempStore, { status: "failed" });
      await expect(reorderGridTiles(failed.id, [2, 1, 3, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore })).rejects.toMatchObject({ status: 409 });

      const active = await makeGrid(tempStore);
      gridStreamManager.markActive(active.id);
      await expect(reorderGridTiles(active.id, [2, 1, 3, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore })).rejects.toMatchObject({ status: 409 });

      const broken = await makeGrid(tempStore);
      await tempStore.delete(`grids/${broken.id}/frame_4.webp`);
      const error = await reorderGridTiles(broken.id, [2, 1, 3, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(GridRequestError);
      expect((error as GridRequestError).status).toBe(409);
      expect((await getGridById(broken.id))!.compositeGridUrl).toBe(broken.compositeGridUrl);
    });

    it("drops the finished grid's SSE history so the stream replays the new positions", async () => {
      const grid = await makeGrid(tempStore);
      gridStreamManager.publish(grid.id, {
        type: "grid_completed",
        gridId: grid.id,
        status: "completed",
        compositeGridUrl: grid.compositeGridUrl!,
        completedAt: new Date().toISOString(),
      });
      expect(gridStreamManager.getHistory(grid.id)).toHaveLength(1);

      await reorderGridTiles(grid.id, [2, 1, 3, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore });
      expect(gridStreamManager.getHistory(grid.id)).toHaveLength(0);
    });
  });

  describe("restoreGridHistory", () => {
    it("returns to the state before the action, keeps history, and the returned id redoes it", async () => {
      const grid = await makeGrid(tempStore);
      const ids = grid.frames.map((f) => f.id);
      const moved = await reorderGridTiles(grid.id, permutationFromRequest({ fromIndex: 1, toIndex: 9 }), {
        mediaStore: tempStore,
      });

      const undone = await restoreGridHistory(grid.id, moved.actionId, { mediaStore: tempStore });
      expect(await slotOrderOfFrames(grid.id, ids)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(undone.frames.map((f) => f.id)).toEqual(ids);
      expect(await sheetColors(tempStore, undone.grid.compositeGridUrl)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(undone.actionId).not.toBe(moved.actionId);

      const history = await prisma.gridActionHistory.findMany({ where: { gridId: grid.id } });
      expect(history.map((h) => h.actionType).sort()).toEqual(["reorder_tiles", "restore_history"]);

      const redone = await restoreGridHistory(grid.id, undone.actionId, { mediaStore: tempStore });
      expect(await slotOrderOfFrames(grid.id, ids)).toEqual([8, 1, 2, 3, 4, 5, 6, 7, 0]);
      expect(await sheetColors(tempStore, redone.grid.compositeGridUrl)).toEqual([8, 1, 2, 3, 4, 5, 6, 7, 0]);
      expect(await prisma.gridActionHistory.count({ where: { gridId: grid.id } })).toBe(3);

      const sheets = (await fs.promises.readdir(path.join(tempRoot, "grids", grid.id))).filter((name) =>
        name.startsWith("composite")
      );
      expect(sheets).toEqual([path.basename(redone.grid.compositeGridUrl)]);
    });

    it("restores every frame column stored in the snapshot, not only the position", async () => {
      const grid = await makeGrid(tempStore);
      const moved = await reorderGridTiles(grid.id, [2, 1, 3, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore });
      await prisma.gridFrame.update({
        where: { id: grid.frames[2].id },
        data: { directorNote: "edited later", approvalStatus: "approved", version: 4 },
      });

      const back = await restoreGridHistory(grid.id, moved.actionId, { mediaStore: tempStore });
      expect(back.frames[2]).toMatchObject({ id: grid.frames[2].id, directorNote: "note 3", approvalStatus: "pending", version: 1 });

      // ...and the edit is not lost: restoring the new entry brings it back
      const again = await restoreGridHistory(grid.id, back.actionId, { mediaStore: tempStore });
      expect(again.frames[2]).toMatchObject({ directorNote: "edited later", approvalStatus: "approved", version: 4 });
    });

    it("accepts a snapshot stored as a bare array of 9 frames", async () => {
      const grid = await makeGrid(tempStore);
      const ids = grid.frames.map((f) => f.id);
      const moved = await reorderGridTiles(grid.id, [3, 2, 1, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore });
      const bare = parseGridSnapshot(
        (await prisma.gridActionHistory.findUnique({ where: { id: moved.actionId } }))!.snapshotJson
      )!.frames;
      const entry = await recordActionSnapshot({ gridId: grid.id, actionType: "reorder_tiles", snapshot: bare });

      await restoreGridHistory(grid.id, entry.id, { mediaStore: tempStore });
      expect(await slotOrderOfFrames(grid.id, ids)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it("answers 404 for an unknown entry and for an entry of another grid, 422 for an unreadable snapshot", async () => {
      const grid = await makeGrid(tempStore);
      const other = await makeGrid(tempStore);
      const otherAction = await reorderGridTiles(other.id, [2, 1, 3, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore });

      await expect(restoreGridHistory(grid.id, "nope", { mediaStore: tempStore })).rejects.toMatchObject({ status: 404 });
      await expect(restoreGridHistory(grid.id, otherAction.actionId, { mediaStore: tempStore })).rejects.toMatchObject({ status: 404 });
      await expect(restoreGridHistory("no-such-grid", otherAction.actionId, { mediaStore: tempStore })).rejects.toMatchObject({ status: 404 });

      for (const snapshot of ["not json", { version: 1, frames: [] }, [{ id: "x" }]]) {
        const junk = await recordActionSnapshot({ gridId: grid.id, actionType: "update_notes", snapshot });
        await expect(restoreGridHistory(grid.id, junk.id, { mediaStore: tempStore })).rejects.toMatchObject({ status: 422 });
      }
      expect((await getGridById(grid.id))!.compositeGridUrl).toBe(grid.compositeGridUrl);
    });

    it("answers 409 when the snapshot names a frame that no longer exists or an image that is gone", async () => {
      const grid = await makeGrid(tempStore);
      const moved = await reorderGridTiles(grid.id, [2, 1, 3, 4, 5, 6, 7, 8, 9], { mediaStore: tempStore });
      const row = (await prisma.gridActionHistory.findUnique({ where: { id: moved.actionId } }))!;

      const foreign = JSON.parse(row.snapshotJson);
      foreign.frames[0].id = "frame-of-nobody";
      const foreignEntry = await recordActionSnapshot({ gridId: grid.id, actionType: "reorder_tiles", snapshot: foreign });
      await expect(restoreGridHistory(grid.id, foreignEntry.id, { mediaStore: tempStore })).rejects.toMatchObject({ status: 409 });

      const gone = JSON.parse(row.snapshotJson);
      gone.frames[0].imageUrl = `/media/grids/${grid.id}/deleted.webp`;
      const goneEntry = await recordActionSnapshot({ gridId: grid.id, actionType: "reorder_tiles", snapshot: gone });
      await expect(restoreGridHistory(grid.id, goneEntry.id, { mediaStore: tempStore })).rejects.toMatchObject({ status: 409 });

      expect((await getGridById(grid.id))!.compositeGridUrl).toBe(moved.grid.compositeGridUrl);
    });
  });

  describe("routes", () => {
    it("POST /reorder swaps tiles and POST /restore undoes it (default media store)", async () => {
      const store = getMediaStore("local");
      const grid = await makeGrid(store);
      const ids = grid.frames.map((f) => f.id);

      const res = await reorderVia(grid.id, { fromIndex: 2, toIndex: 6 });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.frames).toHaveLength(9);
      expect(json.data.frames[1].id).toBe(ids[5]);
      expect(json.data.frames[5].id).toBe(ids[1]);
      expect(await sheetColors(store, json.data.grid.compositeGridUrl)).toEqual([0, 5, 2, 3, 4, 1, 6, 7, 8]);

      const orderRes = await reorderVia(grid.id, { order: [1, 2, 3, 4, 5, 6, 7, 9, 8] });
      expect(orderRes.status).toBe(200);

      const historyRes = await historyRoute(new Request(`http://localhost:3000/api/grids/${grid.id}/history`), {
        params: Promise.resolve({ gridId: grid.id }),
      });
      expect(historyRes.status).toBe(200);
      const historyJson = await historyRes.json();
      expect(historyJson.data).toHaveLength(2);
      expect(Object.keys(historyJson.data[0]).sort()).toEqual(["actionType", "createdAt", "id"]);
      expect(historyJson.data.map((h: { id: string }) => h.id)).toContain(json.data.actionId);

      const restoreRes = await restoreVia(grid.id, json.data.actionId);
      expect(restoreRes.status).toBe(200);
      const restored = await restoreRes.json();
      expect(restored.data.frames.map((f: { id: string }) => f.id)).toEqual(ids);
      expect(await sheetColors(store, restored.data.grid.compositeGridUrl)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);

      // The stream of the finished grid shows the restored layout
      const streamRes = await streamRoute(new Request(`http://localhost:3000/api/grids/${grid.id}/stream`), {
        params: Promise.resolve({ gridId: grid.id }),
      });
      const text = await streamRes.text();
      expect(text).toContain(restored.data.grid.compositeGridUrl);
      expect(text).toContain(`"frameIndex":1,"gridCoordinate":"row_1_col_1","imageUrl":"${grid.frames[0].imageUrl}"`);
    });

    it("POST /reorder answers 400 for every malformed body and changes nothing", async () => {
      const grid = await makeGrid(tempStore);
      const bodies: unknown[] = [
        {},
        { fromIndex: 0, toIndex: 2 },
        { fromIndex: 1, toIndex: 10 },
        { fromIndex: 1.5, toIndex: 2 },
        { fromIndex: "1", toIndex: 2 },
        { fromIndex: 3, toIndex: 3 },
        { fromIndex: 1 },
        { fromIndex: 1, toIndex: 2, order: [2, 1, 3, 4, 5, 6, 7, 8, 9] },
        { order: [1, 1, 3, 4, 5, 6, 7, 8, 9] },
        { order: [1, 2, 3, 4, 5, 6, 7, 8] },
        { order: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
        { order: [1, 2, 3, 4, 5, 6, 7, 8, 10] },
        { order: "987654321" },
        [1, 2],
        null,
        "swap",
      ];
      for (const body of bodies) {
        const res = await reorderVia(grid.id, body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        const json = await res.json();
        expect(typeof json.error).toBe("string");
      }
      const badJson = await reorderVia(grid.id, undefined, "{not json");
      expect(badJson.status).toBe(400);
      expect(await prisma.gridActionHistory.count({ where: { gridId: grid.id } })).toBe(0);
    });

    it("answers 404 for unknown grids and actions, 409 for a generating grid", async () => {
      expect((await reorderVia("missing-grid", { fromIndex: 1, toIndex: 2 })).status).toBe(404);
      expect((await restoreVia("missing-grid", "missing-action")).status).toBe(404);
      const historyRes = await historyRoute(new Request("http://localhost:3000/api/grids/missing-grid/history"), {
        params: Promise.resolve({ gridId: "missing-grid" }),
      });
      expect(historyRes.status).toBe(404);

      const generating = await makeGrid(tempStore, { status: "generating" });
      expect((await reorderVia(generating.id, { fromIndex: 1, toIndex: 2 })).status).toBe(409);

      const store = getMediaStore("local");
      const grid = await makeGrid(store);
      expect((await restoreVia(grid.id, "missing-action")).status).toBe(404);
    });

    it("answers 500 without database text when the write fails", async () => {
      const store = getMediaStore("local");
      const grid = await makeGrid(store);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(historyRepository, "commitGridLayoutChange").mockRejectedValueOnce(
        new Error("SQLITE_BUSY: prisma.gridFrame.updateMany() failed")
      );

      const res = await reorderVia(grid.id, { fromIndex: 1, toIndex: 2 });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toMatch(/prisma|SQLITE/i);
    });
  });

  describe("helpers", () => {
    it("remapAssetPresence follows the frames", () => {
      const map = new Map([[1, 3], [3, 1]]);
      expect(remapAssetPresence([{ assetId: "a", frames: [1, 2] }, { assetId: "b", frames: [3, 1] }], map)).toEqual([
        { assetId: "a", frames: [2, 3] },
        { assetId: "b", frames: [1, 3] },
      ]);
    });

    it("withGridLock runs same-grid work in arrival order, releases after a failure, and does not block other grids", async () => {
      const log: string[] = [];
      const slow = withGridLock("g1", async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        log.push("g1-first");
        throw new Error("boom");
      });
      const next = withGridLock("g1", async () => {
        log.push("g1-second");
      });
      const other = withGridLock("g2", async () => {
        log.push("g2");
      });

      await expect(slow).rejects.toThrow("boom");
      await next;
      await other;
      expect(log).toEqual(["g2", "g1-first", "g1-second"]);
    });
  });
});
