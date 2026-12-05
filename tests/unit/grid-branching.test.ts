import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import sharp from "sharp";
import { prisma, createProject, createGrid, getGridById } from "@/lib/db";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import {
  BranchFrameRequestSchema,
  GridRequestError,
  PinboardGridRequestSchema,
  gridStreamManager,
  prepareDirectorImage,
  startGridTileGeneration,
} from "@/lib/grids";
import { clearProviderEnv } from "../support/provider-env";
import { removeGridMedia } from "../support/grid-test-helpers";

function memoryStore(files: Record<string, Buffer>): MediaStore {
  return {
    save: async (key: string, bytes: Buffer) => {
      files[key] = bytes;
      return { key, url: `/media/${key}`, size: bytes.length, contentType: "image/webp" };
    },
    get: async (key: string) => {
      const bytes = files[key];
      if (!bytes) throw new Error(`no such key ${key}`);
      return bytes;
    },
    delete: async (key: string) => delete files[key],
    exists: async (key: string) => key in files,
  } as unknown as MediaStore;
}

describe("prepareDirectorImage", () => {
  it("turns a stored /media picture into a JPEG data URL that fits 1024 px", async () => {
    const big = await sharp({ create: { width: 2560, height: 1440, channels: 3, background: "#336699" } })
      .webp()
      .toBuffer();
    const small = await sharp({ create: { width: 320, height: 200, channels: 4, background: "#33669980" } })
      .png()
      .toBuffer();
    const store = memoryStore({ "grids/g/big.webp": big, "grids/g/small.png": small });

    const bigUrl = await prepareDirectorImage("/media/grids/g/big.webp", { mediaStore: store });
    expect(bigUrl).toMatch(/^data:image\/jpeg;base64,/);
    const bigMeta = await sharp(Buffer.from(bigUrl!.split(",")[1], "base64")).metadata();
    expect([bigMeta.format, bigMeta.width, bigMeta.height]).toEqual(["jpeg", 1024, 576]);

    // A smaller picture is not enlarged
    const smallUrl = await prepareDirectorImage("  /media/grids/g/small.png ", { mediaStore: store });
    const smallMeta = await sharp(Buffer.from(smallUrl!.split(",")[1], "base64")).metadata();
    expect([smallMeta.format, smallMeta.width, smallMeta.height]).toEqual(["jpeg", 320, 200]);
  });

  it("passes data: and https: references on unchanged, and nothing for no reference", async () => {
    const store = memoryStore({});
    expect(await prepareDirectorImage("data:image/png;base64,AAAA", { mediaStore: store })).toBe(
      "data:image/png;base64,AAAA"
    );
    expect(await prepareDirectorImage("https://example.com/a.png", { mediaStore: store })).toBe(
      "https://example.com/a.png"
    );
    expect(await prepareDirectorImage(undefined)).toBeUndefined();
    expect(await prepareDirectorImage("   ")).toBeUndefined();
  });

  it("refuses a stored picture that is missing or not an image with a 422 request error", async () => {
    const store = memoryStore({ "notes.webp": Buffer.from("not a picture") });
    for (const url of ["/media/missing.webp", "/media/notes.webp"]) {
      const error = await prepareDirectorImage(url, { mediaStore: store }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GridRequestError);
      expect((error as GridRequestError).status).toBe(422);
    }
  });
});

describe("branch and pinboard request schemas", () => {
  it("fills the branch defaults and trims the prompt", () => {
    expect(BranchFrameRequestSchema.parse({})).toEqual({ anchorSlot: 5 });
    expect(BranchFrameRequestSchema.parse({ userPrompt: "  closer  ", anchorSlot: 9 })).toEqual({
      userPrompt: "closer",
      anchorSlot: 9,
    });
    expect(BranchFrameRequestSchema.safeParse({ workflowPreset: "custom" }).success).toBe(false);
    expect(BranchFrameRequestSchema.safeParse({ userPrompt: "x".repeat(2000) }).success).toBe(true);
  });

  it("accepts 1 to 9 distinct frame ids for a pinboard", () => {
    const ids = Array.from({ length: 9 }, (_, idx) => `frame-${idx}`);
    expect(PinboardGridRequestSchema.safeParse({ sourceFrameIds: ids }).success).toBe(true);
    expect(PinboardGridRequestSchema.safeParse({ sourceFrameIds: [...ids, "one-more"] }).success).toBe(false);
    expect(PinboardGridRequestSchema.safeParse({ sourceFrameIds: ["a", "a"] }).success).toBe(false);
    expect(PinboardGridRequestSchema.parse({ sourceFrameIds: ["a"], title: " Best " }).title).toBe("Best");
  });
});

describe("grid worker with frames that already have a picture", { timeout: 30000 }, () => {
  let projectId: string;
  const gridIds: string[] = [];
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    projectId = (await createProject({ title: "Worker Keep Project", studioBrand: "KEEP" })).id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
    process.env = { ...savedEnv };
  });

  afterAll(async () => {
    await removeGridMedia(gridIds);
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("keeps all 9 stored tiles as they are: no provider, no LUT grading, no row update", async () => {
    // No provider is configured at all: any provider call would fail the grid
    clearProviderEnv();
    const store = getMediaStore();
    const grid = await createGrid({
      projectId,
      userPrompt: "Kept tiles",
      colorLut: "noir_monochrome",
      globalStyleJson: "{}",
      status: "generating",
      frames: Array.from({ length: 9 }, (_, idx) => ({
        frameIndex: idx + 1,
        gridCoordinate: `row_${Math.floor(idx / 3) + 1}_col_${(idx % 3) + 1}`,
        isAnchorReference: false,
        shotType: `Shot ${idx + 1}`,
        lensAndCamera: "50mm",
        safeZoneNotes: "",
        animaticMotionCue: "",
        directorNote: "",
        generationPrompt: `Prompt ${idx + 1}`,
        imageUrl: "",
        width: 1280,
        height: 720,
      })),
    });
    gridIds.push(grid.id);
    const tiles: Buffer[] = [];
    for (let slot = 1; slot <= 9; slot++) {
      const bytes = await sharp({
        create: { width: 1280, height: 720, channels: 3, background: { r: 200, g: slot * 20, b: 30 } },
      })
        .webp({ quality: 92 })
        .toBuffer();
      tiles.push(bytes);
      const upload = await store.save(`grids/${grid.id}/frame_${slot}.webp`, bytes, "image/webp");
      await prisma.gridFrame.update({
        where: { gridId_frameIndex: { gridId: grid.id, frameIndex: slot } },
        data: { imageUrl: upload.url },
      });
    }
    const rowsBefore = await prisma.gridFrame.findMany({ where: { gridId: grid.id }, orderBy: { frameIndex: "asc" } });

    const outcome = await startGridTileGeneration(grid.id);
    expect(outcome.status, outcome.message).toBe("completed");

    const events = gridStreamManager.getHistory(grid.id);
    const completed = events.filter((event) => event.type === "tile_completed");
    expect(completed).toHaveLength(9);
    expect(completed.every((event) => event.type === "tile_completed" && event.latencyMs === 0 && event.estimatedUsd === 0)).toBe(true);
    expect(events.filter((event) => event.type === "tile_started")).toHaveLength(9);
    expect(events.at(-1)?.type).toBe("grid_completed");

    // Coloured tiles stay coloured under a monochrome LUT, byte for byte, and the rows are untouched
    for (let slot = 1; slot <= 9; slot++) {
      expect((await store.get(`grids/${grid.id}/frame_${slot}.webp`)).equals(tiles[slot - 1])).toBe(true);
    }
    expect(await prisma.gridFrame.findMany({ where: { gridId: grid.id }, orderBy: { frameIndex: "asc" } })).toEqual(rowsBefore);
    const stored = (await getGridById(grid.id))!;
    expect(stored.status).toBe("completed");
    expect(stored.compositeGridUrl).toBe(`/media/grids/${grid.id}/composite.webp`);
  });

  it("fails the tile when its stored picture cannot be read", async () => {
    clearProviderEnv();
    const grid = await createGrid({
      projectId,
      userPrompt: "Broken kept tile",
      globalStyleJson: "{}",
      status: "generating",
      frames: Array.from({ length: 9 }, (_, idx) => ({
        frameIndex: idx + 1,
        gridCoordinate: `row_${Math.floor(idx / 3) + 1}_col_${(idx % 3) + 1}`,
        isAnchorReference: false,
        shotType: "Shot",
        lensAndCamera: "50mm",
        safeZoneNotes: "",
        animaticMotionCue: "",
        directorNote: "",
        generationPrompt: "Prompt",
        imageUrl: `/media/grids/missing-grid/frame_${idx + 1}.webp`,
        width: 1280,
        height: 720,
      })),
    });
    gridIds.push(grid.id);
    const outcome = await startGridTileGeneration(grid.id);
    expect(outcome.status).toBe("failed");
    expect(outcome.failedFrameIndexes).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(outcome.message).toMatch(/Stored picture of slot 1 could not be read/);
  });
});
