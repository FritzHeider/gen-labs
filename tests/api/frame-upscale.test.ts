import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { GET as listRoute, POST as upscaleRoute } from "@/app/api/frames/[frameId]/upscale/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { POST as reorderRoute } from "@/app/api/grids/[gridId]/reorder/route";
import { POST as restoreRoute } from "@/app/api/grids/[gridId]/history/[actionId]/restore/route";
import { GET as gridRoute } from "@/app/api/grids/[gridId]/route";
import { prisma, createProject } from "@/lib/db";
import * as upscaleRepository from "@/lib/db/repositories/upscale-repository";
import { gridStreamManager } from "@/lib/grids";
import { useProviderStub } from "../support/provider-env";
import {
  MEDIA_ROOT,
  distance,
  fileOf,
  frameRows,
  makeCompletedGrid,
  post,
  readMedia,
  removeGridMedia,
  stateOf,
  tilePixel,
} from "../support/grid-test-helpers";

let projectId: string;
const frameIds = new Set<string>();

const upscale = (frameId: string, body?: unknown, raw?: string) =>
  upscaleRoute(post(`http://localhost:3000/api/frames/${frameId}/upscale`, body, raw), {
    params: Promise.resolve({ frameId }),
  });

const list = async (frameId: string) => {
  const res = await listRoute(new Request(`http://localhost:3000/api/frames/${frameId}/upscale`), {
    params: Promise.resolve({ frameId }),
  });
  return { status: res.status, json: await res.json() };
};

const upscaleDir = (frameId: string) => path.join(MEDIA_ROOT, "upscales", frameId);

async function filesUnder(dir: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function projectGridIds(): Promise<string[]> {
  const grids = await prisma.gridGeneration.findMany({ where: { projectId }, select: { id: true } });
  return grids.map((grid) => grid.id);
}

/** A completed grid; its frame ids are remembered so their exports are removed after the file. */
async function makeGrid(extra: Record<string, unknown> = {}) {
  const grid = await makeCompletedGrid(projectId, extra);
  grid.frames.forEach((frame) => frameIds.add(frame.id));
  return grid;
}

/** One pixel of a stored picture at a relative position (0..1 on both axes). */
async function pixelAt(url: string, fx: number, fy: number): Promise<number[]> {
  const image = sharp(await readMedia(url));
  const meta = await image.metadata();
  const { data } = await image
    .extract({ left: Math.floor((meta.width ?? 1) * fx), top: Math.floor((meta.height ?? 1) * fy), width: 1, height: 1 })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data].slice(0, 3);
}

describe("Frame upscale API (task 5.1)", { timeout: 120000 }, () => {
  const stub = useProviderStub();
  const llmRequests = () => stub().requests.filter((r) => r.provider === "openai" || r.provider === "anthropic");
  const imageRequests = () => stub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");
  const upscaleRows = (frameId: string) => prisma.upscaledAsset.findMany({ where: { frameId } });

  beforeAll(async () => {
    const project = await createProject({ title: "Upscale Test Project", studioBrand: "UPSCALE TEST" });
    projectId = project.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    await removeGridMedia(await projectGridIds());
    for (const frameId of frameIds) {
      await fs.promises.rm(upscaleDir(frameId), { recursive: true, force: true });
    }
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("makes a 16-bit 4K PNG of one tile with metadata and leaves the grid as it was", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[4];
    const before = await stateOf(grid.id);
    stub().requests.length = 0;

    const res = await upscale(frame.id, { resolutionTier: "4K" });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(201);
    expect(json).toMatchObject({
      success: true,
      reused: false,
      upscale: {
        frameId: frame.id,
        resolutionTier: "4K",
        format: "png",
        faceEnhance: false,
        width: 3840,
        height: 2160,
        stale: false,
        fileName: "05_signature-hero-close-up_4K.png",
      },
      meta: { provider: "fal", model: "fal-ai/clarity-upscaler", scaleFactor: 3 },
    });
    expect(json.upscale.imageUrl).toMatch(new RegExp(`^/media/upscales/${frame.id}/[0-9a-f]{12}/4K\\.png$`));

    // The stored file is what the response says it is
    const fileMeta = await sharp(await readMedia(json.upscale.imageUrl)).metadata();
    expect([fileMeta.format, fileMeta.width, fileMeta.height, fileMeta.depth]).toEqual(["png", 3840, 2160, "ushort"]);
    expect(fileMeta.exif?.toString("latin1")).toContain(frame.generationPrompt.slice(0, 60));
    const xmp = fileMeta.xmp?.toString("utf8") ?? "";
    expect(xmp).toContain("<gridforge:ResolutionTier>4K</gridforge:ResolutionTier>");
    expect(xmp).toContain(`<gridforge:ShotType>${frame.shotType}</gridforge:ShotType>`);
    expect(xmp).toContain("<gridforge:UpscaleProvider>fal</gridforge:UpscaleProvider>");

    // The picture came from the tile: same colours at the same relative places (edge and centre block)
    for (const [fx, fy] of [
      [0.05, 0.05],
      [0.5, 0.5],
    ]) {
      expect(distance(await pixelAt(json.upscale.imageUrl, fx, fy), await pixelAt(frame.imageUrl, fx, fy))).toBeLessThanOrEqual(6);
    }
    expect(distance(await pixelAt(json.upscale.imageUrl, 0.05, 0.05), await pixelAt(json.upscale.imageUrl, 0.5, 0.5))).toBeGreaterThan(6);

    // One Upscale Director call that saw the picture, one upscale call with the model's own field names
    expect(llmRequests()).toHaveLength(1);
    const director = llmRequests()[0];
    expect(director.userMessage).toContain("Target Resolution Tier: 4K");
    expect(director.userMessage).toContain("Face Enhancement Mode: DISABLED");
    expect(director.userMessage).toContain(frame.generationPrompt);
    expect(director.userImage).toMatchObject({ kind: "data", width: 1024, height: 576 });
    expect(imageRequests()).toHaveLength(1);
    const call = imageRequests()[0];
    expect(call.model).toBe("fal-ai/clarity-upscaler");
    const body = call.body as Record<string, unknown>;
    expect(body.upscale_factor).toBe(3);
    expect(body.creativity).toBe(0.32);
    expect(body.resemblance).toBe(0.95);
    expect(body.prompt).toContain("Ultra-detailed 4K render");
    expect(String(body.image_url)).toMatch(/^data:image\/png;base64,/);
    expect(body).not.toHaveProperty("scale");
    expect(body).not.toHaveProperty("face_enhance");

    // Row
    const rows = await upscaleRows(frame.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: json.upscale.id, resolutionTier: "4K", format: "png", faceEnhance: false, width: 3840, height: 2160 });
    const config = JSON.parse(rows[0].upscaleConfigJson);
    expect(config).toMatchObject({
      sourceImageUrl: frame.imageUrl,
      sourceVersion: frame.version,
      scaleFactor: 3,
      provider: "fal",
      model: "fal-ai/clarity-upscaler",
      creativity: 0.32,
      resemblance: 0.95,
    });
    expect(await filesUnder(upscaleDir(frame.id))).toEqual(["4K.png", "master.webp"]);

    // The grid, its frames, history and files are untouched
    expect(await stateOf(grid.id)).toEqual(before);

    // The grid endpoint lists the export with its frame
    const gridJson = await (await gridRoute(new Request(`http://localhost:3000/api/grids/${grid.id}`), { params: Promise.resolve({ gridId: grid.id }) })).json();
    expect(gridJson.data.frames[4].upscales.map((u: { id: string }) => u.id)).toEqual([json.upscale.id]);
  });

  it("returns a stored export again, encodes other formats from the master, and renders other tiers anew", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[0];

    const first = await upscale(frame.id, { resolutionTier: "1K", format: "jpg" });
    const firstJson = await first.json();
    expect(first.status, JSON.stringify(firstJson)).toBe(201);
    expect(firstJson.meta.scaleFactor).toBe(2);
    const jpg = await sharp(await readMedia(firstJson.upscale.imageUrl)).metadata();
    expect([jpg.format, jpg.width, jpg.height, jpg.chromaSubsampling]).toEqual(["jpeg", 1920, 1080, "4:4:4"]);
    expect(jpg.exif?.toString("latin1")).toContain(frame.generationPrompt.slice(0, 60));
    expect(jpg.xmp?.toString("utf8")).toContain("<gridforge:ResolutionTier>1K</gridforge:ResolutionTier>");
    stub().requests.length = 0;

    // Same request again: the stored export, nothing called
    const again = await upscale(frame.id, { resolutionTier: "1K", format: "jpg", faceEnhance: false });
    const againJson = await again.json();
    expect(again.status).toBe(200);
    expect(againJson).toMatchObject({ success: true, reused: true, upscale: { id: firstJson.upscale.id } });
    expect(againJson.meta).toBeUndefined();
    expect(stub().requests).toHaveLength(0);

    // Another format of the same render: encoded from the master, nothing called
    const webp = await upscale(frame.id, { resolutionTier: "1K", format: "webp" });
    const webpJson = await webp.json();
    expect(webp.status, JSON.stringify(webpJson)).toBe(201);
    expect(webpJson.reused).toBe(false);
    expect(webpJson.meta).toBeUndefined();
    expect(stub().requests).toHaveLength(0);
    const webpMeta = await sharp(await readMedia(webpJson.upscale.imageUrl)).metadata();
    expect([webpMeta.format, webpMeta.width, webpMeta.height]).toEqual(["webp", 1920, 1080]);
    expect(webpMeta.xmp?.toString("utf8")).toContain("<gridforge:UpscaleProvider>fal</gridforge:UpscaleProvider>");
    expect(path.dirname(webpJson.upscale.imageUrl)).toBe(path.dirname(firstJson.upscale.imageUrl));

    // Another tier is another render
    const twoK = await upscale(frame.id, { resolutionTier: "2K", format: "webp" });
    const twoKJson = await twoK.json();
    expect(twoK.status, JSON.stringify(twoKJson)).toBe(201);
    expect([twoKJson.upscale.width, twoKJson.upscale.height]).toEqual([2560, 1440]);
    expect(llmRequests()).toHaveLength(1);
    expect(imageRequests()).toHaveLength(1);
    expect((imageRequests()[0].body as Record<string, unknown>).upscale_factor).toBe(2);

    const listed = await list(frame.id);
    expect(listed.status).toBe(200);
    expect(listed.json.data.map((u: { resolutionTier: string; format: string; stale: boolean }) => [u.resolutionTier, u.format, u.stale])).toEqual([
      ["2K", "webp", false],
      ["1K", "webp", false],
      ["1K", "jpg", false],
    ]);
  });

  it("sizes a 9:16 tile by its own aspect ratio", async () => {
    const grid = await makeGrid({ aspectRatio: "9:16" });
    const frame = grid.frames[1];
    const res = await upscale(frame.id, { resolutionTier: "4K", format: "webp" });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(201);
    const meta = await sharp(await readMedia(json.upscale.imageUrl)).metadata();
    expect([meta.width, meta.height]).toEqual([2160, 3840]);
    expect([json.upscale.width, json.upscale.height]).toEqual([2160, 3840]);
  });

  it("runs two identical requests one after the other: one render, one reuse", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[2];
    stub().requests.length = 0;

    const [a, b] = await Promise.all([
      upscale(frame.id, { resolutionTier: "1K", format: "webp" }),
      upscale(frame.id, { resolutionTier: "1K", format: "webp" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const [aJson, bJson] = [await a.json(), await b.json()];
    expect(aJson.upscale.id).toBe(bJson.upscale.id);
    expect(llmRequests()).toHaveLength(1);
    expect(imageRequests()).toHaveLength(1);
    expect(await upscaleRows(frame.id)).toHaveLength(1);
  });

  it("passes face enhancement to the director, clamps its answer, and sends face_enhance to Replicate", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[4];
    stub().requests.length = 0;

    // Fal: no face input; the flag acts through the director's prompt and the clamped denoise
    const viaFal = await upscale(frame.id, { resolutionTier: "1K", format: "webp", faceEnhance: true });
    const falJson = await viaFal.json();
    expect(viaFal.status, JSON.stringify(falJson)).toBe(201);
    expect(falJson.upscale).toMatchObject({ faceEnhance: true, fileName: "05_signature-hero-close-up_1K_face.webp" });
    expect(llmRequests()[0].userMessage).toContain("Face Enhancement Mode: ENABLED");
    const falBody = imageRequests()[0].body as Record<string, unknown>;
    expect(falBody.creativity).toBe(0.2); // the stub director answered 0.15
    expect(falBody.prompt).toContain("lifelike eye catchlights");
    expect(falBody).not.toHaveProperty("face_enhance");
    expect((await upscaleRows(frame.id))[0].faceEnhance).toBe(true);

    // The face setting is part of the render: without it the provider is called again
    const plain = await upscale(frame.id, { resolutionTier: "1K", format: "webp" });
    expect(plain.status).toBe(201);
    expect(imageRequests()).toHaveLength(2);

    // Replicate (Fal down) has the input
    stub().requests.length = 0;
    stub().fail({ provider: "fal", times: Infinity });
    const viaReplicate = await upscale(frame.id, { resolutionTier: "2K", format: "jpg", faceEnhance: true });
    const replicateJson = await viaReplicate.json();
    expect(viaReplicate.status, JSON.stringify(replicateJson)).toBe(201);
    expect(replicateJson.meta).toMatchObject({ provider: "replicate", model: "nightmareai/real-esrgan", scaleFactor: 2 });
    const replicateCall = stub().requests.find((r) => r.provider === "replicate" && r.method === "POST");
    expect((replicateCall?.body as { input: Record<string, unknown> }).input).toMatchObject({ scale: 2, face_enhance: true });
    const meta = await sharp(await readMedia(replicateJson.upscale.imageUrl)).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 2560, 1440]);
  });

  it("marks an export stale once its tile is regenerated, follows the frame through a reorder, and is current again after a restore", async () => {
    const grid = await makeGrid();
    const frame = grid.frames[2];
    const made = await (await upscale(frame.id, { resolutionTier: "1K", format: "webp" })).json();

    // Reorder: the export stays with its frame, which now sits in slot 7
    const reorder = await reorderRoute(post(`http://localhost:3000/api/grids/${grid.id}/reorder`, { fromIndex: 3, toIndex: 7 }), {
      params: Promise.resolve({ gridId: grid.id }),
    });
    expect(reorder.status).toBe(200);
    let listed = await list(frame.id);
    expect(listed.json.data).toHaveLength(1);
    expect(listed.json.data[0]).toMatchObject({ id: made.upscale.id, stale: false, fileName: "07_dynamic-low-angle-shot_1K.webp" });

    // Regenerate the tile: the export no longer shows the tile's picture
    const regen = await regenerateRoute(post(`http://localhost:3000/api/grids/${grid.id}/frames/7/regenerate`, { seed: 77 }), {
      params: Promise.resolve({ gridId: grid.id, frameIndex: "7" }),
    });
    const regenJson = await regen.json();
    expect(regen.status, JSON.stringify(regenJson)).toBe(200);
    listed = await list(frame.id);
    expect(listed.json.data.map((u: { id: string; stale: boolean }) => [u.id, u.stale])).toEqual([[made.upscale.id, true]]);

    // The same request now renders the new picture
    stub().requests.length = 0;
    const fresh = await upscale(frame.id, { resolutionTier: "1K", format: "webp" });
    const freshJson = await fresh.json();
    expect(fresh.status, JSON.stringify(freshJson)).toBe(201);
    expect(freshJson.upscale.id).not.toBe(made.upscale.id);
    expect(imageRequests()).toHaveLength(1);
    const newTileUrl = (await frameRows(grid.id)).find((row) => row.id === frame.id)!.imageUrl;
    expect(distance(await pixelAt(freshJson.upscale.imageUrl, 0.05, 0.05), await tilePixel(newTileUrl))).toBeLessThanOrEqual(6);
    listed = await list(frame.id);
    expect(listed.json.data.map((u: { id: string; stale: boolean }) => [u.id, u.stale])).toEqual([
      [freshJson.upscale.id, false],
      [made.upscale.id, true],
    ]);

    // Restore the picture from before the regeneration: the first export is current, the second stale
    const restored = await restoreRoute(post(`http://localhost:3000/api/grids/${grid.id}/history/${regenJson.data.actionId}/restore`), {
      params: Promise.resolve({ gridId: grid.id, actionId: regenJson.data.actionId }),
    });
    expect(restored.status).toBe(200);
    listed = await list(frame.id);
    expect(listed.json.data.map((u: { id: string; stale: boolean }) => [u.id, u.stale])).toEqual([
      [freshJson.upscale.id, true],
      [made.upscale.id, false],
    ]);
    stub().requests.length = 0;
    const reused = await upscale(frame.id, { resolutionTier: "1K", format: "webp" });
    expect(reused.status).toBe(200);
    expect((await reused.json()).upscale.id).toBe(made.upscale.id);
    expect(stub().requests).toHaveLength(0);
  });

  describe("refusals store nothing and call no image provider", () => {
    let frameId: string;
    let gridId: string;

    // Made by the first test that needs it: the stub is only configured inside tests
    beforeEach(async () => {
      if (frameId) return;
      const grid = await makeGrid();
      gridId = grid.id;
      frameId = grid.frames[5].id;
      stub().requests.length = 0;
    });

    const expectNothingStored = async () => {
      expect(await upscaleRows(frameId)).toHaveLength(0);
      expect(await filesUnder(upscaleDir(frameId))).toEqual([]);
    };

    it("answers 400 for a bad body", async () => {
      const cases: Array<[unknown, string | undefined, RegExp]> = [
        [{}, undefined, /resolutionTier/],
        [{ resolutionTier: "8K" }, undefined, /resolutionTier must be "1K", "2K" or "4K"/],
        [{ resolutionTier: "4k" }, undefined, /resolutionTier/],
        [{ resolutionTier: "4K", format: "gif" }, undefined, /format must be "png", "jpg" or "webp"/],
        [{ resolutionTier: "4K", faceEnhance: "yes" }, undefined, /faceEnhance/],
        [{ resolutionTier: "4K", scale: 8 }, undefined, /Unrecognized key/],
        [undefined, "{not json", /Invalid JSON/],
        [[], undefined, /Invalid upscale request/],
      ];
      for (const [body, raw, message] of cases) {
        const res = await upscale(frameId, body, raw);
        const json = await res.json();
        expect(res.status, JSON.stringify(body ?? raw)).toBe(400);
        expect(json.error).toMatch(message);
      }
      expect(stub().requests).toHaveLength(0);
      await expectNothingStored();
    });

    it("answers 404 for an unknown frame, on POST and GET", async () => {
      const res = await upscale("no-such-frame", { resolutionTier: "1K" });
      expect(res.status).toBe(404);
      expect((await res.json()).error).toContain('"no-such-frame" not found');
      expect((await list("no-such-frame")).status).toBe(404);
      expect(stub().requests).toHaveLength(0);
    });

    it("answers 409 while the grid is generating and for a frame without a picture", async () => {
      await prisma.gridGeneration.update({ where: { id: gridId }, data: { status: "generating" } });
      try {
        const res = await upscale(frameId, { resolutionTier: "1K" });
        expect(res.status).toBe(409);
        expect((await res.json()).error).toMatch(/is generating/);
      } finally {
        await prisma.gridGeneration.update({ where: { id: gridId }, data: { status: "completed" } });
      }

      const row = await prisma.gridFrame.findUniqueOrThrow({ where: { id: frameId } });
      await prisma.gridFrame.update({ where: { id: frameId }, data: { imageUrl: "" } });
      try {
        const res = await upscale(frameId, { resolutionTier: "1K" });
        expect(res.status).toBe(409);
        expect((await res.json()).error).toMatch(/has no picture/);
      } finally {
        await prisma.gridFrame.update({ where: { id: frameId }, data: { imageUrl: row.imageUrl } });
      }
      expect(stub().requests).toHaveLength(0);
      await expectNothingStored();
    });

    it("upscales a finished tile of a failed grid", async () => {
      const grid = await makeGrid();
      await prisma.gridGeneration.update({ where: { id: grid.id }, data: { status: "failed" } });
      const res = await upscale(grid.frames[0].id, { resolutionTier: "1K", format: "webp" });
      expect(res.status).toBe(201);
    });

    it("answers 502 when both LLMs fail, without calling an image provider", async () => {
      stub().fail({ provider: "openai", times: Infinity });
      stub().fail({ provider: "anthropic", times: Infinity });
      const res = await upscale(frameId, { resolutionTier: "2K" });
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(502);
      expect(json.error).toMatch(/^Upscale Director failed/);
      expect(imageRequests()).toHaveLength(0);
      await expectNothingStored();
    });

    it("answers 502 when both image providers fail, leaving no master behind", async () => {
      stub().fail({ provider: "fal", times: Infinity });
      stub().fail({ provider: "replicate", times: Infinity });
      const res = await upscale(frameId, { resolutionTier: "2K" });
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(502);
      expect(json.error).toMatch(/^Tile upscaling failed/);
      await expectNothingStored();
    });

    it("answers 503 when no provider is configured", async () => {
      delete process.env.FAL_KEY;
      delete process.env.REPLICATE_API_TOKEN;
      const res = await upscale(frameId, { resolutionTier: "2K" });
      expect(res.status).toBe(503);
      expect(stub().requests).toHaveLength(0);
      await expectNothingStored();
    });

    it("removes the files it wrote when the row cannot be written", async () => {
      vi.spyOn(upscaleRepository, "createUpscaledAsset").mockRejectedValueOnce(new Error("database is down"));
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const res = await upscale(frameId, { resolutionTier: "1K", format: "jpg" });
      const json = await res.json();
      expect(res.status).toBe(500);
      expect(json.error).toBe("Tile upscaling failed because of a server error");
      expect(JSON.stringify(json)).not.toContain("database is down");
      expect(logged).toHaveBeenCalled();
      expect(imageRequests()).toHaveLength(1);
      await expectNothingStored();

      // And the request works once the database does
      const retry = await upscale(frameId, { resolutionTier: "1K", format: "jpg" });
      expect(retry.status).toBe(201);
      expect(fs.existsSync(fileOf((await retry.json()).upscale.imageUrl))).toBe(true);
    });
  });
});
