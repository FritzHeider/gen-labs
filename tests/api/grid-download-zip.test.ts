import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { POST as depthCutoutRoute } from "@/app/api/frames/[frameId]/depth-and-cutout/route";
import { POST as upscaleRoute } from "@/app/api/frames/[frameId]/upscale/route";
import { GET as zipRoute } from "@/app/api/grids/[gridId]/download-zip/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { prisma, createProject, getGridById } from "@/lib/db";
import { gridStreamManager } from "@/lib/grids";
import { useProviderStub } from "../support/provider-env";
import { MEDIA_ROOT, fileOf, makeCompletedGrid, post, readMedia, removeGridMedia } from "../support/grid-test-helpers";
import { readZip } from "../support/zip-reader";

let projectId: string;
const frameIds = new Set<string>();

const zip = (gridId: string, query = "") =>
  zipRoute(new Request(`http://localhost:3000/api/grids/${gridId}/download-zip${query}`), {
    params: Promise.resolve({ gridId }),
  });

async function upscale(frameId: string, body: unknown) {
  const res = await upscaleRoute(post(`http://localhost:3000/api/frames/${frameId}/upscale`, body), {
    params: Promise.resolve({ frameId }),
  });
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(201);
  return json.upscale as { id: string; imageUrl: string };
}

async function makeGrid() {
  const grid = await makeCompletedGrid(projectId);
  grid.frames.forEach((frame) => frameIds.add(frame.id));
  return grid;
}

describe("Grid ZIP download API (task 5.1)", { timeout: 120000 }, () => {
  const stub = useProviderStub();

  beforeAll(async () => {
    const project = await createProject({ title: "ZIP Test Project", studioBrand: "ZIP TEST" });
    projectId = project.id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    const grids = await prisma.gridGeneration.findMany({ where: { projectId }, select: { id: true } });
    await removeGridMedia(grids.map((grid) => grid.id));
    for (const frameId of frameIds) {
      await fs.promises.rm(path.join(MEDIA_ROOT, "upscales", frameId), { recursive: true, force: true });
      await fs.promises.rm(path.join(MEDIA_ROOT, "derived", frameId), { recursive: true, force: true });
    }
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("adds the current depth map and cutout of a tile to the best archive, and to no other mode", async () => {
    const grid = await makeGrid();
    const [f1, f2] = grid.frames;
    const extract = async (frameId: string, body?: unknown) => {
      const res = await depthCutoutRoute(post(`http://localhost:3000/api/frames/${frameId}/depth-and-cutout`, body), {
        params: Promise.resolve({ frameId }),
      });
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(201);
      return json as { depth: { url: string } | null; cutout: { url: string } | null };
    };
    const both = await extract(f1.id);
    const depthOnly = await extract(f2.id, { outputs: ["depth"] });
    stub().requests.length = 0;

    const res = await zip(grid.id, "?include=best");
    expect(res.status).toBe(200);
    const entries = readZip(Buffer.from(await res.arrayBuffer()));
    expect(entries.map((entry) => entry.name).slice(0, 6)).toEqual([
      "01_establishing-wide-shot_tile.webp",
      "01_establishing-wide-shot_depth.png",
      "01_establishing-wide-shot_cutout.png",
      "02_medium-hero-shot_tile.webp",
      "02_medium-hero-shot_depth.png",
      "03_dynamic-low-angle-shot_tile.webp",
    ]);
    expect(entries).toHaveLength(9 + 3 + 2);
    const byName = new Map(entries.map((entry) => [entry.name, entry.data]));
    expect(byName.get("01_establishing-wide-shot_depth.png")!.equals(await readMedia(both.depth!.url))).toBe(true);
    expect(byName.get("01_establishing-wide-shot_cutout.png")!.equals(await readMedia(both.cutout!.url))).toBe(true);
    expect(byName.get("02_medium-hero-shot_depth.png")!.equals(await readMedia(depthOnly.depth!.url))).toBe(true);
    const depthMeta = await sharp(byName.get("01_establishing-wide-shot_depth.png")!).metadata();
    expect([depthMeta.format, depthMeta.channels, depthMeta.depth]).toEqual(["png", 1, "ushort"]);

    const manifest = JSON.parse(byName.get("manifest.json")!.toString("utf8"));
    expect(
      manifest.files
        .filter((file: { slot: number }) => file.slot <= 2)
        .map((file: { name: string; source: string; format: string }) => [file.name, file.source, file.format])
    ).toEqual([
      ["01_establishing-wide-shot_tile.webp", "tile", "webp"],
      ["01_establishing-wide-shot_depth.png", "depth", "png"],
      ["01_establishing-wide-shot_cutout.png", "cutout", "png"],
      ["02_medium-hero-shot_tile.webp", "tile", "webp"],
      ["02_medium-hero-shot_depth.png", "depth", "png"],
    ]);

    const tiles = readZip(Buffer.from(await (await zip(grid.id, "?include=tiles")).arrayBuffer()));
    expect(tiles.some((entry) => /_(depth|cutout)\.png$/.test(entry.name))).toBe(false);

    // A regenerated tile no longer has them
    const regen = await regenerateRoute(post(`http://localhost:3000/api/grids/${grid.id}/frames/1/regenerate`, { seed: 5 }), {
      params: Promise.resolve({ gridId: grid.id, frameIndex: "1" }),
    });
    expect(regen.status).toBe(200);
    const after = readZip(Buffer.from(await (await zip(grid.id)).arrayBuffer()));
    expect(after.map((entry) => entry.name).filter((name) => /_(depth|cutout)\.png$/.test(name))).toEqual([
      "02_medium-hero-shot_depth.png",
    ]);

    // A depth file that vanished from storage is an error answer, not a cut-off archive
    await fs.promises.rm(fileOf(depthOnly.depth!.url));
    const broken = await zip(grid.id);
    expect(broken.status).toBe(500);
    expect(typeof (await broken.json()).error).toBe("string");
    expect(stub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate")).toHaveLength(1);
  });

  it("packs the best picture of every slot, the contact sheet and a manifest; other modes pick other files", async () => {
    const grid = await makeGrid();
    const [f1, , f3, , f5] = grid.frames;
    const up1k = await upscale(f1.id, { resolutionTier: "1K", format: "jpg" });
    const up2kJpg = await upscale(f1.id, { resolutionTier: "2K", format: "jpg" });
    const up2kPng = await upscale(f1.id, { resolutionTier: "2K", format: "png" });
    const up5 = await upscale(f5.id, { resolutionTier: "1K", format: "webp", faceEnhance: true });
    // Slot 3 gets an upscale that goes stale: its tile is regenerated afterwards
    const staleUp = await upscale(f3.id, { resolutionTier: "1K", format: "webp" });
    const regen = await regenerateRoute(post(`http://localhost:3000/api/grids/${grid.id}/frames/3/regenerate`, { seed: 5 }), {
      params: Promise.resolve({ gridId: grid.id, frameIndex: "3" }),
    });
    expect(regen.status).toBe(200);
    const now = (await getGridById(grid.id))!;
    stub().requests.length = 0;

    // best (the default)
    const res = await zip(grid.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    expect(res.headers.get("Content-Disposition")).toBe(`attachment; filename="gridforge_${grid.id.slice(-8)}_best.zip"`);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const entries = readZip(Buffer.from(await res.arrayBuffer()));
    expect(entries.map((entry) => entry.name)).toEqual([
      "01_establishing-wide-shot_2K.png",
      "02_medium-hero-shot_tile.webp",
      "03_dynamic-low-angle-shot_tile.webp",
      "04_over-the-shoulder-pov-perspective_tile.webp",
      "05_signature-hero-close-up_1K_face.webp",
      "06_high-angle-45-elevated-view_tile.webp",
      "07_extreme-macro-texture-detail_tile.webp",
      "08_dynamic-motion-dutch-angle_tile.webp",
      "09_atmospheric-wide-silhouette-outro_tile.webp",
      "contact_sheet.webp",
      "manifest.json",
    ]);
    expect(entries.every((entry) => entry.method === 0)).toBe(true);
    const byName = new Map(entries.map((entry) => [entry.name, entry.data]));
    expect(byName.get("01_establishing-wide-shot_2K.png")!.equals(await readMedia(up2kPng.imageUrl))).toBe(true);
    expect(byName.get("05_signature-hero-close-up_1K_face.webp")!.equals(await readMedia(up5.imageUrl))).toBe(true);
    expect(byName.get("02_medium-hero-shot_tile.webp")!.equals(await readMedia(now.frames[1].imageUrl))).toBe(true);
    // Slot 3: the regenerated tile, not the stale upscale
    expect(byName.get("03_dynamic-low-angle-shot_tile.webp")!.equals(await readMedia(now.frames[2].imageUrl))).toBe(true);
    expect(byName.get("contact_sheet.webp")!.equals(await readMedia(now.compositeGridUrl!))).toBe(true);
    const unpacked = await sharp(byName.get("01_establishing-wide-shot_2K.png")!).metadata();
    expect([unpacked.format, unpacked.width, unpacked.height]).toEqual(["png", 2560, 1440]);

    const manifest = JSON.parse(byName.get("manifest.json")!.toString("utf8"));
    expect(manifest).toMatchObject({
      gridId: grid.id,
      include: "best",
      userPrompt: grid.userPrompt,
      aspectRatio: "16:9",
      contactSheet: "contact_sheet.webp",
    });
    expect(manifest.files).toHaveLength(9);
    expect(manifest.files[0]).toMatchObject({
      name: "01_establishing-wide-shot_2K.png",
      slot: 1,
      frameId: f1.id,
      source: "upscale",
      resolutionTier: "2K",
      format: "png",
      width: 2560,
      height: 1440,
      faceEnhance: false,
      prompt: f1.generationPrompt,
    });
    expect(manifest.files[1]).toMatchObject({ source: "tile", resolutionTier: null, format: "webp", width: 1280, height: 720 });
    expect(manifest.files[4]).toMatchObject({ source: "upscale", resolutionTier: "1K", faceEnhance: true });

    // tiles: the nine tile files only
    const tiles = readZip(Buffer.from(await (await zip(grid.id, "?include=tiles")).arrayBuffer()));
    expect(tiles.map((entry) => entry.name).filter((name) => /_tile\.webp$/.test(name))).toHaveLength(9);
    expect(tiles).toHaveLength(11);
    expect(tiles[0].data.equals(await readMedia(now.frames[0].imageUrl))).toBe(true);

    // upscales: every current upscale, none of the stale ones, no tiles
    const ups = readZip(Buffer.from(await (await zip(grid.id, "?include=upscales")).arrayBuffer()));
    expect(ups.map((entry) => entry.name)).toEqual([
      "01_establishing-wide-shot_1K.jpg",
      "01_establishing-wide-shot_2K.jpg",
      "01_establishing-wide-shot_2K.png",
      "05_signature-hero-close-up_1K_face.webp",
      "contact_sheet.webp",
      "manifest.json",
    ]);
    expect(ups[0].data.equals(await readMedia(up1k.imageUrl))).toBe(true);
    expect(ups[1].data.equals(await readMedia(up2kJpg.imageUrl))).toBe(true);
    expect(fs.existsSync(fileOf(staleUp.imageUrl))).toBe(true);

    // A download calls no provider
    expect(stub().requests).toHaveLength(0);
  });

  it("refuses what it cannot pack", async () => {
    const grid = await makeGrid();

    let res = await zip(grid.id, "?include=everything");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("include must be one of: best, tiles, upscales");

    res = await zip("no-such-grid");
    expect(res.status).toBe(404);

    res = await zip(grid.id, "?include=upscales");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/has no current upscale/);

    await prisma.gridGeneration.update({ where: { id: grid.id }, data: { status: "generating" } });
    res = await zip(grid.id);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/is generating/);
    await prisma.gridGeneration.update({ where: { id: grid.id }, data: { status: "completed" } });

    // A tile file that is gone is an error answer, not a cut-off archive
    await fs.promises.rm(fileOf(grid.frames[6].imageUrl));
    res = await zip(grid.id);
    expect(res.status).toBe(500);
    expect(res.headers.get("Content-Type")).toMatch(/application\/json/);
    expect(await res.json()).toEqual({ error: "Grid download failed because of a server error" });
  });
});
