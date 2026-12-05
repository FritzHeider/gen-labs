import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { GET as readRoute, POST as extractRoute } from "@/app/api/frames/[frameId]/depth-and-cutout/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { POST as reorderRoute } from "@/app/api/grids/[gridId]/reorder/route";
import { POST as restoreRoute } from "@/app/api/grids/[gridId]/history/[actionId]/restore/route";
import { prisma, createProject } from "@/lib/db";
import * as frameRepository from "@/lib/db/repositories/frame-repository";
import { derivedSourceKey, extractDepthAndCutout, gridStreamManager, GridRequestError } from "@/lib/grids";
import { readGrey16 } from "@/lib/media/derived-images";
import { useProviderStub } from "../support/provider-env";
import {
  MEDIA_ROOT,
  distance,
  frameRows,
  makeCompletedGrid,
  post,
  readMedia,
  removeGridMedia,
  stateOf,
} from "../support/grid-test-helpers";

let projectId: string;
const frameIds = new Set<string>();

const extract = (frameId: string, body?: unknown, raw?: string) =>
  extractRoute(post(`http://localhost:3000/api/frames/${frameId}/depth-and-cutout`, body, raw), {
    params: Promise.resolve({ frameId }),
  });

const read = async (frameId: string) => {
  const res = await readRoute(new Request(`http://localhost:3000/api/frames/${frameId}/depth-and-cutout`), {
    params: Promise.resolve({ frameId }),
  });
  return { status: res.status, json: await res.json() };
};

const derivedDir = (frameId: string) => path.join(MEDIA_ROOT, "derived", frameId);

async function filesUnder(dir: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function makeGrid(extra: Record<string, unknown> = {}) {
  const grid = await makeCompletedGrid(projectId, extra);
  grid.frames.forEach((frame) => frameIds.add(frame.id));
  return grid;
}

const rowOf = async (frameId: string) => (await prisma.gridFrame.findUnique({ where: { id: frameId } }))!;

/** RGBA of one pixel of a picture at a relative position (0..1 on both axes). */
async function rgbaAt(bytes: Buffer, fx: number, fy: number): Promise<number[]> {
  const image = sharp(bytes);
  const meta = await image.metadata();
  const { data } = await image
    .extract({ left: Math.floor((meta.width ?? 1) * fx), top: Math.floor((meta.height ?? 1) * fy), width: 1, height: 1 })
    .ensureAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
}

describe("Frame depth map and cutout API (task 5.2)", { timeout: 120000 }, () => {
  const stub = useProviderStub();
  const modelCalls = () => stub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");
  const callsOf = (pattern: RegExp) => modelCalls().filter((r) => pattern.test(r.model ?? ""));

  beforeAll(async () => {
    const project = await createProject({ title: "Depth Cutout Test Project", studioBrand: "DEPTH TEST" });
    projectId = project.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    const grids = await prisma.gridGeneration.findMany({ where: { projectId }, select: { id: true } });
    await removeGridMedia(grids.map((grid) => grid.id));
    for (const frameId of frameIds) {
      await fs.promises.rm(derivedDir(frameId), { recursive: true, force: true });
    }
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("makes a 16-bit depth map and an RGBA cutout at tile size, records both, and leaves the grid as it was", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[4];
    const before = await stateOf(grid.id);
    stub().requests.length = 0;

    const res = await extract(frame.id);
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(201);
    const folder = `/media/derived/${frame.id}/${derivedSourceKey(frame.imageUrl)}`;
    expect(json).toMatchObject({
      success: true,
      reused: false,
      frameId: frame.id,
      sourceImageUrl: frame.imageUrl,
      depth: {
        url: `${folder}/depth.png`,
        width: frame.width,
        height: frame.height,
        bitDepth: 16,
        sourceBitDepth: 8,
        fileName: "05_signature-hero-close-up_depth.png",
      },
      cutout: {
        url: `${folder}/cutout.png`,
        width: frame.width,
        height: frame.height,
        fileName: "05_signature-hero-close-up_cutout.png",
      },
      meta: {
        depth: { provider: "fal", model: "fal-ai/image-preprocessors/depth-anything/v2" },
        cutout: { provider: "fal", model: "fal-ai/bria/background/remove", estimatedUsd: 0.018 },
      },
    });

    // Depth file: PNG, one channel, 16 bits, tile size, full range
    const depthBytes = await readMedia(json.depth.url);
    const depthMeta = await sharp(depthBytes).metadata();
    expect([depthMeta.format, depthMeta.channels, depthMeta.depth, depthMeta.width, depthMeta.height]).toEqual([
      "png",
      1,
      "ushort",
      frame.width,
      frame.height,
    ]);
    const depth = await readGrey16(depthBytes);
    let min = 65535;
    let max = 0;
    for (const value of depth.samples) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    expect([min, max]).toEqual([0, 65535]);
    // The stub's depth is the blurred grey tile: bright outside, darker in the tile's centre block
    const at = (fx: number, fy: number) =>
      depth.samples[Math.floor(depth.height * fy) * depth.width + Math.floor(depth.width * fx)];
    expect(at(0.05, 0.05)).toBeGreaterThan(60000);
    expect(at(0.5, 0.5)).toBeLessThan(5000);

    // Cutout file: RGBA PNG at tile size, transparent border, opaque centre showing the tile
    const cutoutBytes = await readMedia(json.cutout.url);
    const cutoutMeta = await sharp(cutoutBytes).metadata();
    expect([cutoutMeta.format, cutoutMeta.channels, cutoutMeta.hasAlpha, cutoutMeta.width, cutoutMeta.height]).toEqual([
      "png",
      4,
      true,
      frame.width,
      frame.height,
    ]);
    expect((await rgbaAt(cutoutBytes, 0.02, 0.02))[3]).toBe(0);
    expect((await rgbaAt(cutoutBytes, 0.98, 0.98))[3]).toBe(0);
    const centre = await rgbaAt(cutoutBytes, 0.5, 0.5);
    expect(centre[3]).toBe(255);
    const tileCentre = await rgbaAt(await readMedia(frame.imageUrl), 0.5, 0.5);
    expect(distance(centre.slice(0, 3), tileCentre.slice(0, 3))).toBeLessThanOrEqual(2);

    // Each model was called once, with the tile sent inline
    expect(modelCalls()).toHaveLength(2);
    for (const pattern of [/depth-anything/, /bria/]) {
      const calls = callsOf(pattern);
      expect(calls).toHaveLength(1);
      expect(String((calls[0].body as { image_url?: unknown }).image_url)).toMatch(/^data:image\/png;base64,/);
    }

    // The frame has both columns; nothing else of the grid changed
    const after = await stateOf(grid.id);
    const changed = after.frames.find((row) => row.id === frame.id)!;
    expect(changed.depthMapUrl).toBe(json.depth.url);
    expect(changed.cutoutImageUrl).toBe(json.cutout.url);
    expect(changed.version).toBe(frame.version);
    expect(after.history).toEqual(before.history);
    expect(after.files).toEqual(before.files);
    expect(after.grid?.compositeGridUrl).toBe(before.grid?.compositeGridUrl);
    const strip = (rows: typeof after.frames) =>
      rows.map((row) => ({ ...row, depthMapUrl: null, cutoutImageUrl: null, updatedAt: null }));
    expect(strip(after.frames)).toEqual(strip(before.frames));

    // GET answers the same
    const got = await read(frame.id);
    expect(got.status).toBe(200);
    expect(got.json).toMatchObject({ success: true, frameId: frame.id, depth: json.depth, cutout: json.cutout });

    // The same request again uses the stored files
    stub().requests.length = 0;
    const again = await extract(frame.id, {});
    const againJson = await again.json();
    expect(again.status).toBe(200);
    expect(againJson).toMatchObject({ reused: true, depth: json.depth, cutout: json.cutout });
    expect(againJson.meta).toBeUndefined();
    expect(stub().requests).toHaveLength(0);
  });

  it("makes only the requested output, and the other one later without repeating the first", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[1];
    stub().requests.length = 0;

    const depthOnly = await extract(frame.id, { outputs: ["depth"] });
    const depthJson = await depthOnly.json();
    expect(depthOnly.status, JSON.stringify(depthJson)).toBe(201);
    expect(depthJson.depth).not.toBeNull();
    expect(depthJson.cutout).toBeNull();
    expect(modelCalls()).toHaveLength(1);
    expect(callsOf(/depth-anything/)).toHaveLength(1);
    expect((await rowOf(frame.id)).cutoutImageUrl).toBeNull();

    const cutoutOnly = await extract(frame.id, { outputs: ["cutout"] });
    const cutoutJson = await cutoutOnly.json();
    expect(cutoutOnly.status, JSON.stringify(cutoutJson)).toBe(201);
    expect(cutoutJson.depth).toEqual(depthJson.depth);
    expect(cutoutJson.cutout).not.toBeNull();
    expect(Object.keys(cutoutJson.meta)).toEqual(["cutout"]);
    expect(modelCalls()).toHaveLength(2);
    expect(callsOf(/bria/)).toHaveLength(1);
  });

  it("runs two concurrent requests for one frame with a single call per model", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[6];
    stub().requests.length = 0;

    const [a, b] = await Promise.all([extract(frame.id), extract(frame.id)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(callsOf(/depth-anything/)).toHaveLength(1);
    expect(callsOf(/bria/)).toHaveLength(1);
  });

  it("falls back to Replicate: the depth model is created by version id and read from grey_depth", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[3];
    stub().requests.length = 0;
    stub().fail({ provider: "fal", times: Infinity });

    const res = await extract(frame.id);
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(201);
    expect(json.meta.depth).toMatchObject({ provider: "replicate" });
    expect(json.meta.depth.model).toMatch(/^chenxwh\/depth-anything-v2:[0-9a-f]{64}$/);
    expect(json.meta.cutout).toMatchObject({ provider: "replicate", model: "bria/remove-background" });

    const replicatePosts = stub().requests.filter((r) => r.provider === "replicate" && r.method === "POST");
    const depthCall = replicatePosts.find((r) => r.path === "/replicate/v1/predictions");
    expect(depthCall, JSON.stringify(replicatePosts.map((r) => r.path))).toBeDefined();
    expect((depthCall!.body as { version: string }).version).toBe(json.meta.depth.model.split(":")[1]);
    expect(String((depthCall!.body as { input: { image: unknown } }).input.image)).toMatch(/^data:image\/png/);
    expect(replicatePosts.some((r) => r.path === "/replicate/v1/models/bria/remove-background/predictions")).toBe(true);

    // grey_depth, not color_depth: the stored map is a real single-channel 16-bit picture
    const depthMeta = await sharp(await readMedia(json.depth.url)).metadata();
    expect([depthMeta.channels, depthMeta.depth]).toEqual([1, "ushort"]);
  });

  it("clears both columns when the tile is regenerated, finds the files again on restore, and keeps them through a reorder", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[2];
    const first = await (await extract(frame.id)).json();

    // Reorder: the files stay with the frame, which now sits in slot 7
    const reorder = await reorderRoute(post(`http://localhost:3000/api/grids/${grid.id}/reorder`, { fromIndex: 3, toIndex: 7 }), {
      params: Promise.resolve({ gridId: grid.id }),
    });
    const reorderJson = await reorder.json();
    expect(reorder.status, JSON.stringify(reorderJson)).toBe(200);
    const moved = reorderJson.data.frames.find((f: { id: string }) => f.id === frame.id);
    expect(moved).toMatchObject({ frameIndex: 7, depthMapUrl: first.depth.url, cutoutImageUrl: first.cutout.url });
    expect((await read(frame.id)).json.depth).toMatchObject({ url: first.depth.url, fileName: "07_dynamic-low-angle-shot_depth.png" });

    // Regenerate: another picture, so no depth map or cutout
    const regen = await regenerateRoute(post(`http://localhost:3000/api/grids/${grid.id}/frames/7/regenerate`, { seed: 77 }), {
      params: Promise.resolve({ gridId: grid.id, frameIndex: "7" }),
    });
    const regenJson = await regen.json();
    expect(regen.status, JSON.stringify(regenJson)).toBe(200);
    const regenerated = regenJson.data.frames.find((f: { id: string }) => f.id === frame.id);
    expect(regenerated.imageUrl).not.toBe(frame.imageUrl);
    expect([regenerated.depthMapUrl, regenerated.cutoutImageUrl]).toEqual([null, null]);
    const row = await rowOf(frame.id);
    expect([row.depthMapUrl, row.cutoutImageUrl]).toEqual([null, null]);
    const emptied = await read(frame.id);
    expect([emptied.json.depth, emptied.json.cutout]).toEqual([null, null]);
    expect(emptied.json.sourceImageUrl).toBe(regenerated.imageUrl);

    // A new request works on the new picture and calls the providers again
    stub().requests.length = 0;
    const fresh = await extract(frame.id);
    const freshJson = await fresh.json();
    expect(fresh.status, JSON.stringify(freshJson)).toBe(201);
    expect(modelCalls()).toHaveLength(2);
    expect(freshJson.depth.url).not.toBe(first.depth.url);
    expect(freshJson.sourceImageUrl).toBe(regenerated.imageUrl);

    // Restore the picture from before the regeneration: its files are found again, no provider call
    stub().requests.length = 0;
    const restored = await restoreRoute(post(`http://localhost:3000/api/grids/${grid.id}/history/${regenJson.data.actionId}/restore`), {
      params: Promise.resolve({ gridId: grid.id, actionId: regenJson.data.actionId }),
    });
    const restoredJson = await restored.json();
    expect(restored.status, JSON.stringify(restoredJson)).toBe(200);
    const back = restoredJson.data.frames.find((f: { id: string }) => f.id === frame.id);
    expect(back).toMatchObject({ imageUrl: frame.imageUrl, depthMapUrl: first.depth.url, cutoutImageUrl: first.cutout.url });
    expect((await read(frame.id)).json).toMatchObject({
      depth: { url: first.depth.url, sourceBitDepth: 8 },
      cutout: { url: first.cutout.url },
    });
    const reused = await extract(frame.id);
    expect(reused.status).toBe(200);
    expect(stub().requests).toHaveLength(0);

    // Restoring the "before restore" entry returns to the regenerated picture and ITS files
    const forward = await restoreRoute(post(`http://localhost:3000/api/grids/${grid.id}/history/${restoredJson.data.actionId}/restore`), {
      params: Promise.resolve({ gridId: grid.id, actionId: restoredJson.data.actionId }),
    });
    const forwardFrame = (await forward.json()).data.frames.find((f: { id: string }) => f.id === frame.id);
    expect(forwardFrame).toMatchObject({ depthMapUrl: freshJson.depth.url, cutoutImageUrl: freshJson.cutout.url });
  });

  it("refuses a colour-mapped depth picture: 502, no depth file, column null", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[0];
    stub().set({ depthAsColour: true });

    const res = await extract(frame.id, { outputs: ["depth"] });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(502);
    expect(json.error).toMatch(/Depth estimation failed.*colour-mapped/);
    expect(await filesUnder(derivedDir(frame.id))).toEqual([]);
    expect((await rowOf(frame.id)).depthMapUrl).toBeNull();
  });

  it("keeps the depth map when the cutout is unusable (502 naming the cutout); the retry only makes the cutout", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[5];
    stub().requests.length = 0;
    stub().set({ cutoutOpaque: true });

    const res = await extract(frame.id);
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(502);
    expect(json).toMatchObject({ success: false, failedOutput: "cutout", cutout: null });
    expect(json.error).toMatch(/Background removal failed.*no transparent pixels/);
    expect(json.depth.url).toMatch(/depth\.png$/);
    const row = await rowOf(frame.id);
    expect(row.depthMapUrl).toBe(json.depth.url);
    expect(row.cutoutImageUrl).toBeNull();
    expect(await filesUnder(derivedDir(frame.id))).toEqual(["depth.json", "depth.png"]);

    stub().set({ cutoutOpaque: false });
    stub().requests.length = 0;
    const retry = await extract(frame.id);
    const retryJson = await retry.json();
    expect(retry.status, JSON.stringify(retryJson)).toBe(201);
    expect(modelCalls()).toHaveLength(1);
    expect(callsOf(/bria/)).toHaveLength(1);
    expect(retryJson.depth).toEqual(json.depth);
    expect(retryJson.cutout.url).toMatch(/cutout\.png$/);
  });

  describe("refusals store nothing and call no provider", () => {
    it("400 for a bad body", async () => {
      const grid = await makeGrid();
      const frame = grid.frames[0];
      stub().requests.length = 0;
      const bad: Array<[unknown, string | undefined]> = [
        [{ outputs: [] }, undefined],
        [{ outputs: ["x"] }, undefined],
        [{ outputs: ["depth", "depth"] }, undefined],
        [{ outputs: "depth" }, undefined],
        [{ outputs: ["depth"], force: true }, undefined],
        [undefined, "{not json"],
        [undefined, "[]"],
      ];
      for (const [body, raw] of bad) {
        const res = await extract(frame.id, body, raw);
        const json = await res.json();
        expect(res.status, JSON.stringify([body, raw, json])).toBe(400);
        expect(typeof json.error).toBe("string");
      }
      expect(stub().requests).toHaveLength(0);
      expect(await filesUnder(derivedDir(frame.id))).toEqual([]);
    });

    it("404 for an unknown frame (POST and GET)", async () => {
      const res = await extract("no-such-frame");
      expect(res.status).toBe(404);
      expect((await read("no-such-frame")).status).toBe(404);
      expect(stub().requests).toHaveLength(0);
    });

    it("409 while the grid is generating and for a tile without a picture", async () => {
      const grid = await makeGrid();
      const frame = grid.frames[0];
      stub().requests.length = 0;

      await prisma.gridGeneration.update({ where: { id: grid.id }, data: { status: "generating" } });
      const generating = await extract(frame.id);
      expect(generating.status).toBe(409);
      expect((await generating.json()).error).toMatch(/generating/);
      await prisma.gridGeneration.update({ where: { id: grid.id }, data: { status: "completed" } });

      await prisma.gridFrame.update({ where: { id: frame.id }, data: { imageUrl: "" } });
      const empty = await extract(frame.id);
      expect(empty.status).toBe(409);
      expect((await empty.json()).error).toMatch(/no picture/);
      await prisma.gridFrame.update({ where: { id: frame.id }, data: { imageUrl: frame.imageUrl } });

      expect(stub().requests).toHaveLength(0);
      expect(await filesUnder(derivedDir(frame.id))).toEqual([]);
    });

    it("502 when both providers fail, 503 when none is configured", async () => {
      const grid = await makeGrid();
      const frame = grid.frames[0];
      stub().fail({ provider: "fal", times: Infinity });
      stub().fail({ provider: "replicate", times: Infinity });
      const res = await extract(frame.id);
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(502);
      expect(json.error).toMatch(/failed/);
      expect(json.depth).toBeUndefined();
      expect(await filesUnder(derivedDir(frame.id))).toEqual([]);
      const row = await rowOf(frame.id);
      expect([row.depthMapUrl, row.cutoutImageUrl]).toEqual([null, null]);

      delete process.env.FAL_KEY;
      delete process.env.REPLICATE_API_TOKEN;
      const unconfigured = await extract(frame.id);
      expect(unconfigured.status).toBe(503);
    });
  });

  it("removes the files it wrote when the frame row cannot be written", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[7];
    vi.spyOn(frameRepository, "updateFrame").mockRejectedValueOnce(new Error("database is gone"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const res = await extract(frame.id);
    const json = await res.json();
    expect(res.status).toBe(500);
    expect(json.error).not.toMatch(/database is gone/);
    expect(await filesUnder(derivedDir(frame.id))).toEqual([]);
    const row = await rowOf(frame.id);
    expect([row.depthMapUrl, row.cutoutImageUrl]).toEqual([null, null]);
  });

  it("answers 409 and leaves the columns empty when the tile's picture changes while the providers work", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[8];

    const attempt = extractDepthAndCutout(
      frame.id,
      {},
      {
        beforeColumnWrite: async () => {
          const regen = await regenerateRoute(
            post(`http://localhost:3000/api/grids/${grid.id}/frames/9/regenerate`, { seed: 9 }),
            { params: Promise.resolve({ gridId: grid.id, frameIndex: "9" }) }
          );
          expect(regen.status).toBe(200);
        },
      }
    );
    await expect(attempt).rejects.toBeInstanceOf(GridRequestError);
    await expect(attempt).rejects.toMatchObject({ status: 409 });

    const row = await rowOf(frame.id);
    expect(row.imageUrl).not.toBe(frame.imageUrl);
    expect([row.depthMapUrl, row.cutoutImageUrl]).toEqual([null, null]);
    const got = await read(frame.id);
    expect([got.json.depth, got.json.cutout]).toEqual([null, null]);
    // The files of the earlier picture stay, under that picture's key
    const oldFolder = path.join(derivedDir(frame.id), derivedSourceKey(frame.imageUrl));
    expect(await filesUnder(oldFolder)).toEqual(["cutout.json", "cutout.png", "depth.json", "depth.png"]);

    // Restoring the earlier picture brings them back without a provider call
    const rows = await frameRows(grid.id);
    expect(rows.find((r) => r.id === frame.id)!.previousImageUrl).toBe(frame.imageUrl);
    const history = await prisma.gridActionHistory.findMany({ where: { gridId: grid.id }, orderBy: { createdAt: "desc" } });
    stub().requests.length = 0;
    const restored = await restoreRoute(post(`http://localhost:3000/api/grids/${grid.id}/history/${history[0].id}/restore`), {
      params: Promise.resolve({ gridId: grid.id, actionId: history[0].id }),
    });
    expect(restored.status).toBe(200);
    const after = await rowOf(frame.id);
    expect(after.depthMapUrl).toMatch(/depth\.png$/);
    expect(after.cutoutImageUrl).toMatch(/cutout\.png$/);
    expect(stub().requests).toHaveLength(0);
  });
});
