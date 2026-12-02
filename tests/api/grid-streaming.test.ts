import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { POST as generateGridPost } from "@/app/api/grids/generate/route";
import { GET as streamGridGet } from "@/app/api/grids/[gridId]/stream/route";
import { GET as getGridRoute } from "@/app/api/grids/[gridId]/route";
import {
  prisma,
  createProject,
  createCustomPreset,
  createAssetLockerItem,
  getGridById,
} from "@/lib/db";
import {
  gridStreamManager,
  startGridTileGeneration,
  generateStructuredGridPlan,
  GridStreamEvent,
} from "@/lib/grids";
import { aiRegistry } from "@/lib/ai/providers/registry";

describe("Phase 3: Progressive SSE Grid Generation (Task 3.1)", () => {
  let testProjectId: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env.MOCK_LLM = "true";
    process.env.MOCK_AI_PROVIDERS = "true";
    aiRegistry.setMockMode(true);
    gridStreamManager.resetAll();

    // Create a fresh test project
    const proj = await createProject({
      title: "Test Studio Project",
      studioBrand: "GRIDFORGE TEST",
    });
    testProjectId = proj.id;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    aiRegistry.setMockMode(null);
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

    it("resolves CustomWorkflowPreset slots from database", async () => {
      const customSlots = [
        { slot: 1, role: "Establishing Aerial", lens: "18mm", lighting: "Overcast", motion_cue: "Dolly in" },
        { slot: 2, role: "Character Reveal", lens: "50mm", lighting: "Key light", motion_cue: "Static" },
      ];

      const preset = await createCustomPreset({
        name: "Aerial to Close-up",
        description: "Specialized drone and macro workflow",
        slotsJson: JSON.stringify(customSlots),
      });

      const result = await generateStructuredGridPlan({
        projectId: testProjectId,
        userPrompt: "Commercial shot list",
        customPresetId: preset.id,
      });

      expect(result.plan.frames).toHaveLength(9);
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
          referenceImageUrl: "https://example.com/reference-hero.png",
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

      // 2. Track events from gridStreamManager and wait for completion
      const events: GridStreamEvent[] = [];
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          unsubscribe();
          reject(new Error("Timeout waiting for grid generation"));
        }, 12000);

        const unsubscribe = gridStreamManager.subscribe(gridId, (event) => {
          events.push(event);
          if (event.type === "grid_completed") {
            clearTimeout(timeout);
            unsubscribe();
            resolve();
          } else if (event.type === "error") {
            clearTimeout(timeout);
            unsubscribe();
            reject(new Error(event.message));
          }
        });
      });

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

      // Wait for background generation to complete
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          unsubscribe();
          reject(new Error("Timeout waiting for grid completion"));
        }, 12000);

        const unsubscribe = gridStreamManager.subscribe(gridId, (event) => {
          if (event.type === "grid_completed") {
            clearTimeout(timeout);
            unsubscribe();
            resolve();
          } else if (event.type === "error") {
            clearTimeout(timeout);
            unsubscribe();
            reject(new Error(event.message));
          }
        });
      });

      // Connect to stream endpoint
      const streamReq = new Request(`http://localhost:3000/api/grids/${gridId}/stream`);
      const streamRes = await streamGridGet(streamReq, {
        params: Promise.resolve({ gridId }),
      });

      expect(streamRes.status).toBe(200);
      expect(streamRes.headers.get("Content-Type")).toContain("text/event-stream");

      // Read stream content
      const reader = streamRes.body?.getReader();
      expect(reader).toBeDefined();

      const decoder = new TextDecoder();
      let streamOutput = "";
      let done = false;

      while (!done) {
        const chunk = await reader?.read();
        if (chunk) {
          done = chunk.done;
          if (chunk.value) {
            streamOutput += decoder.decode(chunk.value);
          }
        } else {
          break;
        }
      }

      expect(streamOutput).toContain("event: tile_completed");
      expect(streamOutput).toContain("event: composite_ready");
      expect(streamOutput).toContain("event: grid_completed");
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
});
