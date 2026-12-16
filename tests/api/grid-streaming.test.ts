import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { POST as generateGridPost } from "@/app/api/grids/generate/route";
import { GET as streamGridGet } from "@/app/api/grids/[gridId]/stream/route";
import { GET as getGridRoute } from "@/app/api/grids/[gridId]/route";
import { GET as listPresetsRoute, POST as createPresetRoute } from "@/app/api/presets/route";
import {
  GET as getPresetRoute,
  PATCH as patchPresetRoute,
  DELETE as deletePresetRoute,
} from "@/app/api/presets/[presetId]/route";
import {
  prisma,
  createProject,
  createCustomPreset,
  createAssetLockerItem,
  createGrid,
  getGridById,
} from "@/lib/db";
import {
  gridStreamManager,
  startGridTileGeneration,
  generateStructuredGridPlan,
  GridStreamEvent,
  isTerminalGridEvent,
  getDimensionsForAspectRatio,
  loadAssetBytes,
  describeUnsafeAssetUrl,
  isPrivateAddress,
} from "@/lib/grids";
import { aiRegistry } from "@/lib/ai/providers/registry";
import { LlmProvidersFailedError } from "@/lib/ai/errors";
import { useProviderStub } from "../support/provider-env";
import * as llmClient from "@/lib/ai/llm-client";
import { getMediaStore } from "@/lib/storage/media-store";
import type { GenerateImageOptions } from "@/lib/ai/providers/types";

const MEDIA_ROOT = path.join(process.cwd(), "public", "media");
const createdGridIds = new Set<string>();
const testProjectIds: string[] = [];

/** Waits for a grid's terminal event and returns its full ordered event history. */
async function waitForTerminal(gridId: string, timeoutMs = 12000): Promise<GridStreamEvent[]> {
  createdGridIds.add(gridId);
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

function postGenerate(body: Record<string, unknown>) {
  return generateGridPost(
    new Request("http://localhost:3000/api/grids/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

function jsonRequest(url: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

interface SseMessage {
  event: string;
  data: Record<string, unknown>;
}

/** Reads an SSE response to its end and parses every named event. */
async function readSse(res: Response): Promise<SseMessage[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
  }
  return raw
    .split("\n\n")
    .map((block) => {
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      return event && data ? { event, data: JSON.parse(data) as Record<string, unknown> } : null;
    })
    .filter((message): message is SseMessage => message !== null);
}

function nineSlots() {
  return Array.from({ length: 9 }, (_, i) => ({
    frame_index: i + 1,
    shot_type: `Custom Shot ${i + 1}`,
    lens_and_camera: "35mm prime on gimbal",
    focal_length_mm: 35,
    aperture: "f/2.8",
  }));
}

async function redPngDataUrl(width = 640, height = 480): Promise<string> {
  const png = await sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

/** Creates a planned grid (record + 9 frame plans, status "generating") without starting generation. */
async function createPlannedGrid(
  projectId: string,
  overrides: { referenceImageUrl?: string; anchorSlot?: number; aspectRatio?: string; colorLut?: string } = {}
) {
  const aspectRatio = overrides.aspectRatio ?? "16:9";
  const anchorSlot = overrides.anchorSlot ?? 5;
  const { plan } = await generateStructuredGridPlan({
    projectId,
    userPrompt: "Lighthouse keeper watching a storm roll in",
    referenceImageUrl: overrides.referenceImageUrl,
    anchorSlot,
  });
  const dims = getDimensionsForAspectRatio(aspectRatio);
  const grid = await createGrid({
    projectId,
    userPrompt: "Lighthouse keeper watching a storm roll in",
    referenceImageUrl: overrides.referenceImageUrl,
    anchorSlot,
    aspectRatio,
    colorLut: overrides.colorLut ?? "Natural",
    globalStyleJson: JSON.stringify(plan.global_style_anchor),
    status: "generating",
    frames: plan.frames.map((frame) => ({
      frameIndex: frame.frame_index,
      gridCoordinate: frame.grid_coordinate,
      isAnchorReference: frame.is_anchor_reference,
      shotType: frame.shot_type,
      lensAndCamera: frame.lens_and_camera,
      safeZoneNotes: frame.safe_zone_notes,
      animaticMotionCue: frame.animatic_motion_cue,
      videoHandoffTags: frame.video_handoff_tags,
      directorNote: frame.director_note,
      generationPrompt: frame.generation_prompt,
      imageUrl: "",
      width: dims.width,
      height: dims.height,
    })),
  });
  createdGridIds.add(grid.id);
  return grid;
}

describe("Phase 3: Progressive SSE Grid Generation (Task 3.1)", { timeout: 30000 }, () => {
  let testProjectId: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env = { ...originalEnv };
    gridStreamManager.resetAll();

    // Create a fresh test project
    const proj = await createProject({
      title: "Test Studio Project",
      studioBrand: "GRIDFORGE TEST",
    });
    testProjectId = proj.id;
    testProjectIds.push(proj.id);
  });

  const providerStub = useProviderStub();
  /** True for a request the code under test sends to the provider stub (not to an asset host). */
  const isStubCall = (input: Parameters<typeof fetch>[0]): boolean =>
    String(input instanceof Request ? input.url : input).startsWith(providerStub().url);

  afterAll(async () => {
    // Let background generations started by POSTs settle, then remove the media they wrote
    const grids = await prisma.gridGeneration.findMany({
      where: { projectId: { in: testProjectIds } },
      select: { id: true, status: true },
    });
    for (const grid of grids) {
      if (grid.status === "generating" && !gridStreamManager.isActive(grid.id)) continue;
      createdGridIds.add(grid.id);
    }
    await Promise.all(
      [...createdGridIds].map((gridId) => waitForTerminal(gridId, 8000).catch(() => undefined))
    );
    for (const gridId of [...createdGridIds, ...grids.map((grid) => grid.id)]) {
      await fs.promises.rm(path.join(MEDIA_ROOT, "grids", gridId), { recursive: true, force: true });
    }
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    gridStreamManager.resetAll();
    vi.restoreAllMocks();
  });

  describe("POST /api/grids/generate", () => {
    it("returns 400 when body is invalid JSON", async () => {
      const req = new Request("http://localhost:3000/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-valid-json",
      });

      const res = await generateGridPost(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("Invalid JSON request body");
    });

    it("returns 400 when both userPrompt and referenceImageUrl are missing", async () => {
      const req = new Request("http://localhost:3000/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: testProjectId,
        }),
      });

      const res = await generateGridPost(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("Validation failed");
    });

    it("returns 404 when projectId does not exist", async () => {
      const req = new Request("http://localhost:3000/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "nonexistent-project-id",
          userPrompt: "A cyberpunk city in neon rain",
        }),
      });

      const res = await generateGridPost(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error).toContain("not found");
    });

    it("creates grid and 9 frames with status 'generating', returning 201 with streamUrl", async () => {
      const req = new Request("http://localhost:3000/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: testProjectId,
          userPrompt: "A dramatic samurai duel in an autumn forest",
          workflowPreset: "cinematic_default",
          aspectRatio: "16:9",
          colorLut: "cinematic_teal_orange",
        }),
      });

      const res = await generateGridPost(req);
      expect(res.status).toBe(201);
      const json = await res.json();

      expect(json.success).toBe(true);
      expect(json.gridId).toBeDefined();
      expect(json.streamUrl).toBe(`/api/grids/${json.gridId}/stream`);
      expect(json.status).toBe("generating");
      expect(json.plan).toBeDefined();
      expect(json.plan.frames).toHaveLength(9);

      // Verify DB persistence
      const dbGrid = await getGridById(json.gridId);
      expect(dbGrid).not.toBeNull();
      expect(dbGrid?.status).toBe("generating");
      expect(dbGrid?.frames).toHaveLength(9);
      expect(dbGrid?.workflowPreset).toBe("cinematic_default");
      expect(dbGrid?.colorLut).toBe("cinematic_teal_orange");
    });

    it("supports all 7 built-in workflow presets", async () => {
      const presets = [
        "cinematic_default",
        "youtube_thumbnail",
        "narrative_storyboard",
        "product_commercial",
        "anime_animation",
        "game_environment",
        "architectural_viz",
      ] as const;

      for (const preset of presets) {
        const result = await generateStructuredGridPlan({
          projectId: testProjectId,
          userPrompt: `Testing preset: ${preset}`,
          workflowPreset: preset,
        });

        expect(result.plan).toBeDefined();
        expect(result.plan.frames).toHaveLength(9);
        expect(result.plan.global_style_anchor).toBeDefined();
      }
    });

    it("resolves CustomWorkflowPreset slots from database and forces the custom workflow", async () => {
      const preset = await createCustomPreset({
        name: "Aerial to Close-up",
        description: "Specialized drone and macro workflow",
        slotsJson: JSON.stringify(nineSlots()),
      });

      const completionSpy = vi.spyOn(llmClient, "generateStructuredCompletion");
      const result = await generateStructuredGridPlan({
        projectId: testProjectId,
        userPrompt: "Commercial shot list",
        workflowPreset: "cinematic_default",
        customPresetId: preset.id,
      });

      expect(result.plan.frames).toHaveLength(9);
      const directorPrompt = completionSpy.mock.calls[0][0].userPrompt;
      expect(directorPrompt).toContain("custom");
      expect(directorPrompt).toContain("Custom Shot 7");
      expect(directorPrompt).not.toContain("cinematic_default");
    });

    it("rejects workflowPreset 'custom' without customPresetId with 400", async () => {
      const res = await postGenerate({
        projectId: testProjectId,
        userPrompt: "A quiet harbor at dawn",
        workflowPreset: "custom",
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.details.customPresetId[0]).toContain("requires customPresetId");
    });

    it("returns 404 for an unknown customPresetId and creates no grid", async () => {
      const before = await prisma.gridGeneration.count({ where: { projectId: testProjectId } });
      const res = await postGenerate({
        projectId: testProjectId,
        userPrompt: "A quiet harbor at dawn",
        workflowPreset: "custom",
        customPresetId: "does-not-exist",
      });
      expect(res.status).toBe(404);
      expect((await res.json()).error).toContain("does-not-exist");
      expect(await prisma.gridGeneration.count({ where: { projectId: testProjectId } })).toBe(before);
    });

    it("returns 422 when the stored preset does not hold 9 valid slots", async () => {
      const preset = await createCustomPreset({
        name: "Broken legacy preset",
        description: "Only two slots",
        slotsJson: JSON.stringify(nineSlots().slice(0, 2)),
      });
      const res = await postGenerate({
        projectId: testProjectId,
        userPrompt: "A quiet harbor at dawn",
        customPresetId: preset.id,
      });
      expect(res.status).toBe(422);
      expect((await res.json()).error).toContain("exactly 9 slots");
    });

    it("stores workflowPreset 'custom' on the grid when a customPresetId is supplied", async () => {
      const preset = await createCustomPreset({
        name: "Nine beats",
        description: "",
        slotsJson: nineSlots(),
      });
      const res = await postGenerate({
        projectId: testProjectId,
        userPrompt: "A quiet harbor at dawn",
        customPresetId: preset.id,
      });
      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.workflowPreset).toBe("custom");
      const dbGrid = await getGridById(json.gridId);
      expect(dbGrid?.workflowPreset).toBe("custom");
      expect(dbGrid?.customPresetId).toBe(preset.id);
      await waitForTerminal(json.gridId);
    });

    it("returns 404 for an unknown asset locker token", async () => {
      const res = await postGenerate({
        projectId: testProjectId,
        userPrompt: "A quiet harbor at dawn",
        assetLockerTokenIds: ["missing-asset"],
      });
      expect(res.status).toBe(404);
      expect((await res.json()).error).toContain("missing-asset");
    });

    it("rejects reference image URLs that point at non-public targets", async () => {
      for (const referenceImageUrl of [
        "http://example.com/ref.png",
        "https://127.0.0.1/ref.png",
        "https://169.254.169.254/latest/meta-data/",
        "https://localhost/ref.png",
        "https://[::1]/ref.png",
        "file:///etc/passwd",
        "/etc/passwd",
      ]) {
        const res = await postGenerate({ projectId: testProjectId, referenceImageUrl });
        expect(res.status, referenceImageUrl).toBe(400);
        const json = await res.json();
        expect(json.details.referenceImageUrl[0]).toContain("referenceImageUrl");
      }
    });

    it("keeps a failed grid record when the Grid Director call fails", async () => {
      vi.spyOn(llmClient, "generateStructuredCompletion").mockRejectedValueOnce(
        new LlmProvidersFailedError(["OpenAI: Upstream LLM provider unavailable"])
      );
      const res = await postGenerate({
        projectId: testProjectId,
        userPrompt: "A quiet harbor at dawn",
      });
      expect(res.status).toBe(502);
      const json = await res.json();
      expect(json.error).toContain("Upstream LLM provider unavailable");
      expect(json.gridId).toBeDefined();

      const dbGrid = await getGridById(json.gridId);
      expect(dbGrid?.status).toBe("failed");
      expect(dbGrid?.frames).toHaveLength(0);

      const streamRes = await streamGridGet(
        new Request(`http://localhost:3000/api/grids/${json.gridId}/stream`),
        { params: Promise.resolve({ gridId: json.gridId }) }
      );
      const messages = await readSse(streamRes);
      expect(messages.map((m) => m.event)).toEqual(["grid_failed"]);
      expect(String(messages[0].data.message)).toContain("Grid Director planning failed");
    });

    it("resolves AssetLockerItem tokens and injects into plan", async () => {
      const asset = await createAssetLockerItem({
        name: "Cyberpunk Hero",
        category: "character",
        referenceImageUrl: "https://example.com/hero.png",
        lockedVisualDna: JSON.stringify({ hair: "neon green", jacket: "weathered leather" }),
      });

      const result = await generateStructuredGridPlan({
        projectId: testProjectId,
        userPrompt: "Hero exploring the dark alley",
        assetLockerTokenIds: [asset.id],
      });

      expect(result.plan.frames).toHaveLength(9);
    });

    it("preserves anchorSlot reference flag when referenceImageUrl is provided", async () => {
      const req = new Request("http://localhost:3000/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: testProjectId,
          referenceImageUrl: await redPngDataUrl(),
          anchorSlot: 3,
        }),
      });

      const res = await generateGridPost(req);
      expect(res.status).toBe(201);
      const json = await res.json();

      const anchorFrame = json.plan.frames.find((f: { frame_index: number }) => f.frame_index === 3);
      expect(anchorFrame?.is_anchor_reference).toBe(true);

      const otherFrame = json.plan.frames.find((f: { frame_index: number }) => f.frame_index === 1);
      expect(otherFrame?.is_anchor_reference).toBe(false);

      // The anchor slot holds the reference image itself, cover-fitted to the tile size
      const events = await waitForTerminal(json.gridId);
      expect(events.at(-1)?.type).toBe("grid_completed");
      const anchorTile = await getMediaStore().get(`grids/${json.gridId}/frame_3.webp`);
      const { data: pixels, info } = await sharp(anchorTile).raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([1280, 720]);
      const center = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
      expect(pixels[center]).toBeGreaterThan(170);
      expect(pixels[center + 1]).toBeLessThan(70);
    });
  });

  describe("Tile Generation & Progressive SSE Streaming Engine", () => {
    it("startGridTileGeneration generates all 9 tiles, stitches contact sheet, and emits events", async () => {
      // 1. Create grid record
      const req = new Request("http://localhost:3000/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: testProjectId,
          userPrompt: "Sci-fi research base in the Antarctic",
          workflowPreset: "cinematic_default",
          colorLut: "noir_monochrome",
        }),
      });

      const res = await generateGridPost(req);
      const json = await res.json();
      const gridId = json.gridId;

      // 2. Wait for the terminal event and inspect the full event history
      const events = await waitForTerminal(gridId);

      // 3. Verify emitted events
      const startedEvents = events.filter((e) => e.type === "tile_started");
      const completedEvents = events.filter((e) => e.type === "tile_completed");
      const compositeEvents = events.filter((e) => e.type === "composite_ready");
      const gridCompletedEvents = events.filter((e) => e.type === "grid_completed");

      expect(startedEvents).toHaveLength(9);
      expect(completedEvents).toHaveLength(9);
      expect(compositeEvents).toHaveLength(1);
      expect(gridCompletedEvents).toHaveLength(1);

      // Verify DB state
      const dbGrid = await getGridById(gridId);
      expect(dbGrid?.status).toBe("completed");
      expect(dbGrid?.compositeGridUrl).toBeTruthy();
      expect(dbGrid?.frames.every((f) => f.imageUrl && f.imageUrl.length > 0)).toBe(true);
    }, 15000);

    it("GET /api/grids/[gridId]/stream returns 404 for nonexistent grid", async () => {
      const req = new Request("http://localhost:3000/api/grids/nonexistent-grid/stream");
      const res = await streamGridGet(req, {
        params: Promise.resolve({ gridId: "nonexistent-grid" }),
      });

      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error).toContain("not found");
    });

    it("GET /api/grids/[gridId]/stream replays completed tiles and closes for finished grids", async () => {
      // Create and complete a grid
      const req = new Request("http://localhost:3000/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: testProjectId,
          userPrompt: "Neon-lit rainy alleyway with reflection",
        }),
      });

      const res = await generateGridPost(req);
      const json = await res.json();
      const gridId = json.gridId;

      await waitForTerminal(gridId);

      // Connect to stream endpoint
      const streamReq = new Request(`http://localhost:3000/api/grids/${gridId}/stream`);
      const streamRes = await streamGridGet(streamReq, {
        params: Promise.resolve({ gridId }),
      });

      expect(streamRes.status).toBe(200);
      expect(streamRes.headers.get("Content-Type")).toContain("text/event-stream");

      const messages = await readSse(streamRes);
      const names = messages.map((m) => m.event);
      expect(names.filter((n) => n === "tile_completed")).toHaveLength(9);
      expect(names.filter((n) => n === "composite_ready")).toHaveLength(1);
      expect(names.at(-1)).toBe("grid_completed");

      // After the in-memory history is gone the same state is replayed from the database,
      // with the composite's real pixel dimensions
      const liveComposite = messages.find((m) => m.event === "composite_ready")!.data;
      gridStreamManager.resetAll();
      const replayRes = await streamGridGet(
        new Request(`http://localhost:3000/api/grids/${gridId}/stream`),
        { params: Promise.resolve({ gridId }) }
      );
      const replayed = await readSse(replayRes);
      expect(replayed.filter((m) => m.event === "tile_completed")).toHaveLength(9);
      expect(replayed.at(-1)?.event).toBe("grid_completed");
      const replayedComposite = replayed.find((m) => m.event === "composite_ready")!.data;
      expect(replayedComposite.width).toBe(liveComposite.width);
      expect(replayedComposite.height).toBe(liveComposite.height);
      const compositeMeta = await sharp(
        await getMediaStore().get(`grids/${gridId}/composite.webp`)
      ).metadata();
      expect(replayedComposite.width).toBe(compositeMeta.width);
      expect(replayedComposite.height).toBe(compositeMeta.height);
    });

    it("GET /api/grids/[gridId] returns full grid data with frames", async () => {
      const req = new Request("http://localhost:3000/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: testProjectId,
          userPrompt: "Steampunk airship docking at Victorian skyport",
        }),
      });

      const res = await generateGridPost(req);
      const json = await res.json();
      const gridId = json.gridId;

      const getReq = new Request(`http://localhost:3000/api/grids/${gridId}`);
      const getRes = await getGridRoute(getReq, {
        params: Promise.resolve({ gridId }),
      });

      expect(getRes.status).toBe(200);
      const getJson = await getRes.json();
      expect(getJson.success).toBe(true);
      expect(getJson.data.id).toBe(gridId);
      expect(getJson.data.frames).toHaveLength(9);
    });
  });
  describe("Tile failure handling, storage format and stream replay", () => {
    it("stores every tile as real WebP at the aspect ratio's tile dimensions", async () => {
      const grid = await createPlannedGrid(testProjectId, { aspectRatio: "9:16", colorLut: "bleach_bypass" });
      const outcome = await startGridTileGeneration(grid.id);
      expect(outcome.status).toBe("completed");

      for (let frameIndex = 1; frameIndex <= 9; frameIndex++) {
        const bytes = await getMediaStore().get(`grids/${grid.id}/frame_${frameIndex}.webp`);
        const meta = await sharp(bytes).metadata();
        expect(meta.format).toBe("webp");
        expect([meta.width, meta.height]).toEqual([720, 1280]);
      }
      const dbGrid = await getGridById(grid.id);
      expect(dbGrid?.frames.every((f) => f.width === 720 && f.height === 1280)).toBe(true);
      const composite = await sharp(await getMediaStore().get(`grids/${grid.id}/composite.webp`)).metadata();
      expect(composite.format).toBe("webp");
    });

    it("reports tile_failed + grid_failed when the provider fails for one tile and never reports completed", async () => {
      const grid = await createPlannedGrid(testProjectId);
      const failingPrompt = grid.frames.find((f) => f.frameIndex === 4)!.generationPrompt;
      // Both image providers refuse this one prompt, so failover cannot rescue the tile
      providerStub().fail({ provider: "fal", bodyIncludes: JSON.stringify(failingPrompt), status: 500 });
      providerStub().fail({ provider: "replicate", bodyIncludes: JSON.stringify(failingPrompt), status: 500 });

      const outcome = await startGridTileGeneration(grid.id);
      expect(outcome.status).toBe("failed");
      expect(outcome.failedFrameIndexes).toEqual([4]);

      const events = gridStreamManager.getHistory(grid.id);
      expect(events.filter((e) => e.type === "tile_completed")).toHaveLength(8);
      const tileFailed = events.filter((e) => e.type === "tile_failed");
      expect(tileFailed).toHaveLength(1);
      expect(tileFailed[0]).toMatchObject({ frameIndex: 4 });
      const failureMessage = (tileFailed[0] as { message: string }).message;
      expect(failureMessage).toContain("All AI providers failed for operation 'tile_image'");
      expect(failureMessage).toContain("[Fal.ai] Image generation failed (500)");
      expect(failureMessage).toContain("[Replicate] Prediction creation failed (500)");
      expect(events.filter((e) => e.type === "grid_completed")).toHaveLength(0);
      expect(events.filter((e) => e.type === "composite_ready")).toHaveLength(0);
      expect(events.filter(isTerminalGridEvent)).toHaveLength(1);
      const terminal = events.at(-1)!;
      expect(terminal).toMatchObject({ type: "grid_failed", failedFrameIndexes: [4] });

      const dbGrid = await getGridById(grid.id);
      expect(dbGrid?.status).toBe("failed");
      expect(dbGrid?.compositeGridUrl).toBeNull();
      expect(dbGrid?.frames.filter((f) => f.imageUrl.length > 0)).toHaveLength(8);
      expect(dbGrid?.frames.find((f) => f.frameIndex === 4)?.imageUrl).toBe("");

      // A client connecting afterwards sees the failure, not a completion
      gridStreamManager.resetAll();
      const messages = await readSse(
        await streamGridGet(new Request(`http://localhost:3000/api/grids/${grid.id}/stream`), {
          params: Promise.resolve({ gridId: grid.id }),
        })
      );
      expect(messages.filter((m) => m.event === "tile_completed")).toHaveLength(8);
      expect(messages.at(-1)).toMatchObject({ event: "grid_failed", data: { failedFrameIndexes: [4] } });
    });

    it("fails the anchor tile with a real error when the reference image is unreachable (no stand-in tile)", async () => {
      const grid = await createPlannedGrid(testProjectId, {
        referenceImageUrl: "https://images.example.com/missing-reference.png",
        anchorSlot: 2,
      });
      const fetchFn = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
        isStubCall(input) ? fetch(input, init) : new Response("gone", { status: 404 })
      );

      const outcome = await startGridTileGeneration(grid.id, {
        fetchFn: fetchFn as unknown as typeof fetch,
        resolveHost: async () => ["93.184.216.34"],
      });

      // One fetch for the reference image; the other 8 tiles went to the image provider
      const referenceCalls = fetchFn.mock.calls.filter(([input]) => !isStubCall(input));
      expect(referenceCalls).toHaveLength(1);
      expect(String(referenceCalls[0][0])).toBe("https://images.example.com/missing-reference.png");
      expect(outcome.status).toBe("failed");
      expect(outcome.failedFrameIndexes).toEqual([2]);
      expect(outcome.message).toContain("HTTP 404");

      expect(await getMediaStore().exists(`grids/${grid.id}/frame_2.webp`)).toBe(false);
      expect(await getMediaStore().exists(`grids/${grid.id}/composite.webp`)).toBe(false);
      const dbGrid = await getGridById(grid.id);
      expect(dbGrid?.status).toBe("failed");
      expect(dbGrid?.frames.find((f) => f.frameIndex === 2)?.imageUrl).toBe("");
    });

    it("refuses a reference image whose host resolves to a private address without fetching it", async () => {
      const grid = await createPlannedGrid(testProjectId, {
        referenceImageUrl: "https://rebind.example.com/ref.png",
      });
      const fetchFn = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (isStubCall(input)) return fetch(input, init);
        throw new Error(`unexpected fetch of ${String(input)}`);
      });
      const outcome = await startGridTileGeneration(grid.id, {
        fetchFn: fetchFn as unknown as typeof fetch,
        resolveHost: async () => ["10.0.0.7"],
      });
      expect(fetchFn.mock.calls.filter(([input]) => !isStubCall(input))).toHaveLength(0);
      expect(outcome.status).toBe("failed");
      expect(outcome.message).toContain("non-public address 10.0.0.7");
    });

    it("delivers all 9 tile_completed events exactly once to a client that connects mid-generation", async () => {
      const falAdapter = aiRegistry.getAdapter("fal");
      const realGenerate = falAdapter.generateImage.bind(falAdapter);
      let call = 0;
      vi.spyOn(falAdapter, "generateImage").mockImplementation(async (opts: GenerateImageOptions) => {
        const delay = 40 * ++call;
        await new Promise((resolve) => setTimeout(resolve, delay));
        return realGenerate(opts);
      });

      const res = await postGenerate({
        projectId: testProjectId,
        userPrompt: "Balloon festival over a desert at sunrise",
      });
      expect(res.status).toBe(201);
      const { gridId } = await res.json();
      createdGridIds.add(gridId);

      // First client connects immediately; second one after some tiles already finished
      const earlyStream = streamGridGet(new Request(`http://localhost:3000/api/grids/${gridId}/stream`), {
        params: Promise.resolve({ gridId }),
      }).then(readSse);

      await vi.waitFor(
        () => {
          const done = gridStreamManager.getHistory(gridId).filter((e) => e.type === "tile_completed").length;
          expect(done).toBeGreaterThanOrEqual(3);
          expect(done).toBeLessThan(9);
        },
        { timeout: 8000, interval: 5 }
      );

      const lateMessages = await readSse(
        await streamGridGet(new Request(`http://localhost:3000/api/grids/${gridId}/stream`), {
          params: Promise.resolve({ gridId }),
        })
      );
      const earlyMessages = await earlyStream;

      for (const messages of [earlyMessages, lateMessages]) {
        const completed = messages.filter((m) => m.event === "tile_completed").map((m) => m.data.frameIndex);
        expect(completed).toHaveLength(9);
        expect([...completed].sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(messages.filter((m) => m.event === "composite_ready")).toHaveLength(1);
        expect(messages.filter((m) => m.event === "grid_completed")).toHaveLength(1);
        expect(messages.at(-1)?.event).toBe("grid_completed");
      }
    }, 15000);

    it("fails an orphaned 'generating' grid instead of streaming forever", async () => {
      const grid = await createPlannedGrid(testProjectId);
      const messages = await readSse(
        await streamGridGet(new Request(`http://localhost:3000/api/grids/${grid.id}/stream`), {
          params: Promise.resolve({ gridId: grid.id }),
        })
      );
      expect(messages).toHaveLength(1);
      expect(messages[0].event).toBe("grid_failed");
      expect(String(messages[0].data.message)).toContain("interrupted");
      expect((await getGridById(grid.id))?.status).toBe("failed");
    });

    it("stops delivering and unsubscribes when the client aborts", async () => {
      const grid = await createPlannedGrid(testProjectId);
      gridStreamManager.markActive(grid.id);
      const abort = new AbortController();
      const res = await streamGridGet(
        new Request(`http://localhost:3000/api/grids/${grid.id}/stream`, { signal: abort.signal }),
        { params: Promise.resolve({ gridId: grid.id }) }
      );
      const pending = readSse(res);
      abort.abort();
      expect(await pending).toEqual([]);
      // Publishing after the abort must not throw or reach the closed stream
      gridStreamManager.publish(grid.id, {
        type: "tile_started",
        gridId: grid.id,
        frameIndex: 1,
        gridCoordinate: "row_1_col_1",
        timestamp: Date.now(),
      });
    });
  });

  describe("First grid after a provider outage (fix:circuit-half-open-concurrency)", () => {
    const COOLDOWN_PLUS_ONE_S = 31_000;

    /** Runs one grid while both image providers answer 500, which opens both circuits. */
    async function runGridDuringOutage() {
      providerStub().fail({ provider: "fal", status: 500, times: Infinity });
      providerStub().fail({ provider: "replicate", status: 500, times: Infinity });
      const grid = await createPlannedGrid(testProjectId);
      const outcome = await startGridTileGeneration(grid.id);
      expect(outcome.status).toBe("failed");
      expect(gridStreamManager.getHistory(grid.id).at(-1)).toMatchObject({ type: "grid_failed" });
      expect(aiRegistry.getCircuitBreaker().getStats("fal").state).toBe("open");
      expect(aiRegistry.getCircuitBreaker().getStats("replicate").state).toBe("open");
    }

    /** Moves the wall clock past the circuit cooldown without sleeping; timers and I/O stay real. */
    function passCooldown() {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + COOLDOWN_PLUS_ONE_S);
      expect(aiRegistry.getCircuitBreaker().getState("fal")).toBe("half-open");
      expect(aiRegistry.getCircuitBreaker().getState("replicate")).toBe("half-open");
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("completes all 9 tiles once the providers are back: one trial call, then the other eight", async () => {
      await runGridDuringOutage();
      passCooldown();
      providerStub().reset();

      const grid = await createPlannedGrid(testProjectId);
      const outcome = await startGridTileGeneration(grid.id);

      expect(outcome.status).toBe("completed");
      const events = gridStreamManager.getHistory(grid.id);
      expect(events.filter((e) => e.type === "tile_completed")).toHaveLength(9);
      expect(events.filter((e) => e.type === "tile_failed")).toHaveLength(0);
      expect(events.at(-1)).toMatchObject({ type: "grid_completed" });

      const imageCalls = providerStub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");
      expect(imageCalls.map((r) => [r.provider, r.status])).toEqual(Array.from({ length: 9 }, () => ["fal", 200]));
      // The trial call had its answer before any of the other eight was sent
      const [probe, ...rest] = imageCalls;
      expect(probe.finishedAtMs).not.toBeNull();
      expect(Math.min(...rest.map((r) => r.receivedAtMs))).toBeGreaterThanOrEqual(probe.finishedAtMs!);
      expect(aiRegistry.getCircuitBreaker().getState("fal")).toBe("closed");

      const dbGrid = await getGridById(grid.id);
      expect(dbGrid?.status).toBe("completed");
      expect(dbGrid?.frames.filter((f) => f.imageUrl.length > 0)).toHaveLength(9);
    });

    it("holds the eight other tiles while a slow trial call is in flight instead of failing them", async () => {
      await runGridDuringOutage();
      passCooldown();
      providerStub().reset();
      providerStub().delay({ provider: "fal", ms: 300 });

      const grid = await createPlannedGrid(testProjectId);
      const outcome = await startGridTileGeneration(grid.id);

      expect(outcome.status).toBe("completed");
      const imageCalls = providerStub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");
      expect(imageCalls.map((r) => [r.provider, r.status])).toEqual(Array.from({ length: 9 }, () => ["fal", 200]));
      expect(imageCalls[0].finishedAtMs! - imageCalls[0].receivedAtMs).toBeGreaterThanOrEqual(290);
      expect(imageCalls[1].receivedAtMs).toBeGreaterThanOrEqual(imageCalls[0].finishedAtMs!);
    });

    it("completes on the fallback when only the primary is still down after the cooldown", async () => {
      await runGridDuringOutage();
      passCooldown();
      providerStub().reset();
      providerStub().fail({ provider: "fal", status: 500, times: Infinity });

      const grid = await createPlannedGrid(testProjectId);
      const outcome = await startGridTileGeneration(grid.id);

      expect(outcome.status).toBe("completed");
      const imageCalls = providerStub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");
      expect(imageCalls.filter((r) => r.provider === "fal").map((r) => r.status)).toEqual([500]);
      expect(imageCalls.filter((r) => r.provider === "replicate").map((r) => r.status)).toEqual(
        Array.from({ length: 9 }, () => 201)
      );
      expect(aiRegistry.getCircuitBreaker().getStats("fal").state).toBe("open");
      expect(aiRegistry.getCircuitBreaker().getState("replicate")).toBe("closed");
    });

    it("fails the grid after one call per provider when the outage outlasts the cooldown", async () => {
      await runGridDuringOutage();
      passCooldown();
      providerStub().requests.length = 0;

      const grid = await createPlannedGrid(testProjectId);
      const started = performance.now();
      const outcome = await startGridTileGeneration(grid.id);
      expect(performance.now() - started).toBeLessThan(10_000);

      expect(outcome.status).toBe("failed");
      expect(outcome.failedFrameIndexes).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      const events = gridStreamManager.getHistory(grid.id);
      expect(events.filter((e) => e.type === "tile_failed")).toHaveLength(9);
      expect(events.at(-1)).toMatchObject({ type: "grid_failed" });

      const imageCalls = providerStub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");
      expect(imageCalls.map((r) => [r.provider, r.status]).sort()).toEqual([
        ["fal", 500],
        ["replicate", 500],
      ]);
      expect(aiRegistry.getCircuitBreaker().getStats("fal").state).toBe("open");
      expect(aiRegistry.getCircuitBreaker().getStats("replicate").state).toBe("open");
    });
  });

  describe("Provider that stops answering (fix:image-provider-request-timeout)", () => {
    const imageCalls = () => providerStub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");

    it("completes the grid on Replicate when every Fal request hangs past the deadline", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "300";
      providerStub().delay({ provider: "fal", ms: 20_000, times: 9 });

      const grid = await createPlannedGrid(testProjectId);
      const started = performance.now();
      const outcome = await startGridTileGeneration(grid.id);
      expect(performance.now() - started).toBeLessThan(10_000);

      expect(outcome.status).toBe("completed");
      const events = gridStreamManager.getHistory(grid.id);
      expect(events.filter((e) => e.type === "tile_completed")).toHaveLength(9);
      expect(events.filter((e) => e.type === "tile_failed")).toHaveLength(0);
      expect(events.at(-1)).toMatchObject({ type: "grid_completed" });

      expect(imageCalls().filter((r) => r.provider === "replicate").map((r) => r.status)).toEqual(
        Array.from({ length: 9 }, () => 201)
      );
      // Every Fal request that was sent was dropped by the app; none was answered
      const falCalls = imageCalls().filter((r) => r.provider === "fal");
      expect(falCalls.length).toBeGreaterThanOrEqual(1);
      expect(falCalls.length).toBeLessThanOrEqual(9);
      await vi.waitFor(() => expect(falCalls.every((r) => r.closedByClient)).toBe(true), { timeout: 2000 });
      expect(falCalls.every((r) => r.status === 0)).toBe(true);

      const dbGrid = await getGridById(grid.id);
      expect(dbGrid?.status).toBe("completed");
      expect(dbGrid?.frames.filter((f) => f.imageUrl.length > 0)).toHaveLength(9);
    });

    it("fails the grid with the timeout text, promptly, when both providers hang", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "300";
      providerStub().delay({ provider: "fal", ms: 20_000, times: 9 });
      providerStub().delay({ provider: "replicate", ms: 20_000, times: 9 });

      const grid = await createPlannedGrid(testProjectId);
      const started = performance.now();
      const outcome = await startGridTileGeneration(grid.id);
      expect(performance.now() - started).toBeLessThan(10_000);

      expect(outcome.status).toBe("failed");
      const events = gridStreamManager.getHistory(grid.id);
      expect(events.at(-1)).toMatchObject({ type: "grid_failed" });
      const failures = events.filter((e) => e.type === "tile_failed");
      expect(failures).toHaveLength(9);
      const text = JSON.stringify(failures);
      expect(text).toContain("[Fal.ai] tile_image timed out after 300 ms");
      expect(text).toContain("[Replicate] tile_image timed out after 300 ms");
      await vi.waitFor(() => expect(imageCalls().every((r) => r.closedByClient)).toBe(true), { timeout: 2000 });
    });

    it("leaves a slow answer under the deadline alone: the grid completes on Fal", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "5000";
      providerStub().delay({ provider: "fal", ms: 300, times: 9 });

      const grid = await createPlannedGrid(testProjectId);
      const outcome = await startGridTileGeneration(grid.id);

      expect(outcome.status).toBe("completed");
      expect(imageCalls().map((r) => [r.provider, r.status])).toEqual(Array.from({ length: 9 }, () => ["fal", 200]));
    });
  });

  describe("LLM provider that stops answering (fix:llm-request-timeout)", () => {
    const llmCalls = () => providerStub().requests.filter((r) => r.provider === "openai" || r.provider === "anthropic");

    it("plans the grid on Anthropic when the OpenAI request hangs past the deadline", async () => {
      process.env.LLM_TIMEOUT_MS = "300";
      providerStub().delay({ provider: "openai", ms: 20_000 });

      const started = performance.now();
      const res = await postGenerate({ projectId: testProjectId, userPrompt: "A quiet harbor at dawn" });
      expect(performance.now() - started).toBeLessThan(5000);
      expect(res.status).toBe(201);
      const { gridId } = await res.json();
      createdGridIds.add(gridId);

      expect(llmCalls().map((r) => r.provider)).toEqual(["openai", "anthropic"]);
      expect(llmCalls()[1].status).toBe(200);
      // The held OpenAI request was dropped by the app, not answered
      await vi.waitFor(() => expect(llmCalls()[0].closedByClient).toBe(true), { timeout: 2000 });
      expect(llmCalls()[0].status).toBe(0);

      const events = await waitForTerminal(gridId);
      expect(events.at(-1)).toMatchObject({ type: "grid_completed" });
    });

    it("answers 502 with both timeout texts, promptly, when both LLM providers hang", async () => {
      process.env.LLM_TIMEOUT_MS = "300";
      providerStub().delay({ provider: "openai", ms: 20_000 });
      providerStub().delay({ provider: "anthropic", ms: 20_000 });

      const started = performance.now();
      const res = await postGenerate({ projectId: testProjectId, userPrompt: "A quiet harbor at dawn" });
      const elapsed = performance.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(590);
      expect(elapsed).toBeLessThan(5000);

      expect(res.status).toBe(502);
      const json = await res.json();
      expect(json.error).toContain("OpenAI: request timed out after 300 ms");
      expect(json.error).toContain("Anthropic: request timed out after 300 ms");
      expect((await getGridById(json.gridId))?.status).toBe("failed");
      await vi.waitFor(() => expect(llmCalls().every((r) => r.closedByClient)).toBe(true), { timeout: 2000 });
      expect(llmCalls()).toHaveLength(2);
    });
  });

  describe("Remote asset loading guard", () => {
    it("classifies private, loopback and link-local addresses", () => {
      for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:7f00:1"]) {
        expect(isPrivateAddress(address), address).toBe(true);
      }
      for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"]) {
        expect(isPrivateAddress(address), address).toBe(false);
      }
    });

    it("accepts only data:, /media/ and public https URLs", () => {
      expect(describeUnsafeAssetUrl("https://cdn.example.com/a.png")).toBeNull();
      expect(describeUnsafeAssetUrl("/media/grids/x/frame_1.webp")).toBeNull();
      expect(describeUnsafeAssetUrl("data:image/png;base64,AAAA")).toBeNull();
      expect(describeUnsafeAssetUrl("/media/../../etc/passwd")).not.toBeNull();
      expect(describeUnsafeAssetUrl("https://user:pw@cdn.example.com/a.png")).not.toBeNull();
      expect(describeUnsafeAssetUrl("https://db.internal/a.png")).not.toBeNull();
      expect(describeUnsafeAssetUrl("ftp://cdn.example.com/a.png")).not.toBeNull();
      expect(describeUnsafeAssetUrl("data:text/html,<script>")).not.toBeNull();
    });

    it("rejects responses larger than the size cap", async () => {
      const big = new Uint8Array(2048);
      const fetchFn = (async () => new Response(big, { status: 200 })) as unknown as typeof fetch;
      await expect(
        loadAssetBytes("https://cdn.example.com/huge.png", {
          fetchFn,
          resolveHost: async () => ["93.184.216.34"],
          maxBytes: 1024,
        })
      ).rejects.toThrow(/too large/);
    });
  });

  describe("Custom workflow preset CRUD (/api/presets)", () => {
    it("creates, lists, reads, updates and deletes a preset", async () => {
      const shuffled = [...nineSlots()].reverse();
      const createRes = await createPresetRoute(
        jsonRequest("http://localhost:3000/api/presets", "POST", {
          name: "  Music Video Beats  ",
          description: "Nine beat performance coverage",
          slots: shuffled,
        })
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()).data;
      expect(created.name).toBe("Music Video Beats");
      expect(created.slots.map((s: { frame_index: number }) => s.frame_index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

      const listJson = await (await listPresetsRoute()).json();
      expect(listJson.data.some((p: { id: string }) => p.id === created.id)).toBe(true);

      const props = { params: Promise.resolve({ presetId: created.id }) };
      const getRes = await getPresetRoute(new Request(`http://localhost:3000/api/presets/${created.id}`), props);
      expect(getRes.status).toBe(200);
      expect((await getRes.json()).data.slots).toHaveLength(9);

      const patchRes = await patchPresetRoute(
        jsonRequest(`http://localhost:3000/api/presets/${created.id}`, "PATCH", { name: "Renamed Beats" }),
        props
      );
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()).data;
      expect(patched.name).toBe("Renamed Beats");
      expect(patched.description).toBe("Nine beat performance coverage");
      expect(patched.slots).toHaveLength(9);

      const deleteRes = await deletePresetRoute(
        new Request(`http://localhost:3000/api/presets/${created.id}`, { method: "DELETE" }),
        props
      );
      expect(deleteRes.status).toBe(200);
      const goneRes = await getPresetRoute(new Request(`http://localhost:3000/api/presets/${created.id}`), props);
      expect(goneRes.status).toBe(404);
      const deleteAgain = await deletePresetRoute(
        new Request(`http://localhost:3000/api/presets/${created.id}`, { method: "DELETE" }),
        props
      );
      expect(deleteAgain.status).toBe(404);
    });

    it("rejects invalid preset payloads", async () => {
      const cases: Array<[string, unknown]> = [
        ["8 slots", { name: "Short", description: "", slots: nineSlots().slice(0, 8) }],
        ["duplicate frame_index", { name: "Dup", description: "", slots: nineSlots().map((s, i) => (i === 8 ? { ...s, frame_index: 1 } : s)) }],
        ["frame_index out of range", { name: "Range", description: "", slots: nineSlots().map((s, i) => (i === 0 ? { ...s, frame_index: 10 } : s)) }],
        ["empty shot_type", { name: "Blank", description: "", slots: nineSlots().map((s, i) => (i === 0 ? { ...s, shot_type: "  " } : s)) }],
        ["missing name", { description: "", slots: nineSlots() }],
        ["no slots", { name: "None" }],
      ];
      for (const [label, body] of cases) {
        const res = await createPresetRoute(jsonRequest("http://localhost:3000/api/presets", "POST", body));
        expect(res.status, label).toBe(400);
      }

      const badJson = await createPresetRoute(
        new Request("http://localhost:3000/api/presets", { method: "POST", body: "{nope" })
      );
      expect(badJson.status).toBe(400);

      const patchMissing = await patchPresetRoute(
        jsonRequest("http://localhost:3000/api/presets/nope", "PATCH", { name: "x" }),
        { params: Promise.resolve({ presetId: "nope" }) }
      );
      expect(patchMissing.status).toBe(404);

      const emptyPatch = await patchPresetRoute(
        jsonRequest("http://localhost:3000/api/presets/nope", "PATCH", {}),
        { params: Promise.resolve({ presetId: "nope" }) }
      );
      expect(emptyPatch.status).toBe(400);
    });
  });
});
