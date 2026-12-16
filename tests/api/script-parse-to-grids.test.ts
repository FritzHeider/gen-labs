import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { GET as listScriptsRoute, POST as parseScriptsRoute } from "@/app/api/scripts/parse-to-grids/route";
import { GET as streamGridRoute } from "@/app/api/grids/[gridId]/stream/route";
import {
  prisma,
  createProject,
  createCustomPreset,
  createAssetLockerItem,
  getGridById,
} from "@/lib/db";
import { GridStreamEvent, gridStreamManager, isTerminalGridEvent } from "@/lib/grids";
import { SCRIPT_BREAKDOWN_REQUEST_MARKER } from "@/lib/ai/prompts";
import { toPreviewedBreakdown } from "@/lib/scripts/previewed-breakdown";
import { useProviderStub } from "../support/provider-env";
import { MEDIA_ROOT, post, readMedia, removeGridMedia } from "../support/grid-test-helpers";

const URL_BASE = "http://localhost:3000/api/scripts/parse-to-grids";

const TWO_SCENE_SCREENPLAY = `INT. OBSERVATORY LAB - NIGHT
Rain hammers tall arched glass. ELENA (30s, hazard parka) studies a pulsing star map.
ELENA: "Forty seconds until orbital lock."

EXT. OBSIDIAN RIDGE - DAWN
Elena steps into violet mist beneath an ancient humming monolith.
ELENA: "Signal acquired."`;

const YOUTUBE_SCRIPT = `[HOOK]
Most storyboards lose subject consistency on shot two. Watch this three-step rig.

[CHAPTER 1]
Lock your subject DNA first, then step from a 24mm wide into an 85mm close-up.

[CTA]
Download the 9-beat storyboard pack below.`;

let projectId: string;
let customPresetId: string;
let assetId: string;
const createdBreakdownIds: string[] = [];
const createdGridIds: string[] = [];

const postParse = (body?: unknown, raw?: string) => parseScriptsRoute(post(URL_BASE, body, raw));

const getList = async (query = "") => {
  const res = await listScriptsRoute(new Request(`${URL_BASE}${query}`));
  return { status: res.status, json: await res.json() };
};

async function waitForGridTerminal(gridId: string, timeoutMs = 15000): Promise<GridStreamEvent[]> {
  if (!createdGridIds.includes(gridId)) createdGridIds.push(gridId);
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

describe("Task 7.1: AI Script-to-Grid Breakdown API (POST /api/scripts/parse-to-grids)", { timeout: 60000 }, () => {
  const stub = useProviderStub();

  beforeAll(async () => {
    projectId = (await createProject({ title: "Script Breakdown Test Project", studioBrand: "SCRIPT LAB" })).id;
    const preset = await createCustomPreset({
      name: "Script Custom 9-Slot",
      description: "Custom 9-slot test matrix",
      slotsJson: JSON.stringify(
        Array.from({ length: 9 }, (_, i) => ({
          frame_index: i + 1,
          shot_type: `Custom Script Slot ${i + 1}`,
          lens_and_camera: "35mm prime, f/2.8",
          focal_length_mm: 35,
          aperture: "f/2.8",
        }))
      ),
    });
    customPresetId = preset.id;

    const asset = await createAssetLockerItem({
      name: "Elena Vance",
      category: "character",
      referenceImageUrl: "/media/assets/elena/reference.webp",
      lockedVisualDna: "Navy hazard parka, brass wrist compass, short dark hair",
    });
    assetId = asset.id;
  });

  afterEach(async () => {
    for (const gridId of createdGridIds.splice(0, createdGridIds.length)) {
      gridStreamManager.clear(gridId);
      await removeGridMedia(gridId);
      await prisma.gridGeneration.deleteMany({ where: { id: gridId } });
    }
    for (const breakdownId of createdBreakdownIds.splice(0, createdBreakdownIds.length)) {
      await prisma.scriptBreakdown.deleteMany({ where: { id: breakdownId } });
    }
    await prisma.providerUsageLog.deleteMany({ where: { projectId } });
  });

  afterAll(async () => {
    await prisma.assetLockerItem.deleteMany({ where: { id: assetId } });
    await prisma.customWorkflowPreset.deleteMany({ where: { id: customPresetId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    // Ensure any stray empty media dir is untouched
    await fs.promises.access(MEDIA_ROOT).catch(() => undefined);
  });

  it("supports planOnly: true preview without creating DB rows or requiring image provider keys", async () => {
    const savedFal = process.env.FAL_KEY;
    const savedRep = process.env.REPLICATE_API_TOKEN;
    delete process.env.FAL_KEY;
    delete process.env.REPLICATE_API_TOKEN;

    try {
      const res = await postParse({
        projectId,
        scriptText: TWO_SCENE_SCREENPLAY,
        scriptFormat: "auto",
        maxGrids: 2,
        planOnly: true,
      });
      const json = await res.json();

      expect(res.status, JSON.stringify(json)).toBe(200);
      expect(json.success).toBe(true);
      expect(json.planOnly).toBe(true);
      expect(json.detectedFormat).toBe("screenplay");
      expect(json.scenes).toHaveLength(2);
      expect(json.scenes[0].beats).toHaveLength(9);
      expect(json.scenes[1].beats).toHaveLength(9);

      expect(await prisma.scriptBreakdown.count({ where: { projectId } })).toBe(0);
      expect(await prisma.gridGeneration.count({ where: { projectId } })).toBe(0);
    } finally {
      if (savedFal !== undefined) process.env.FAL_KEY = savedFal;
      if (savedRep !== undefined) process.env.REPLICATE_API_TOKEN = savedRep;
    }
  });

  it("generates sequential 9-beat grids atomically, streams both scenes to completion, and lists breakdowns via GET", async () => {
    const res = await postParse({
      projectId,
      scriptText: TWO_SCENE_SCREENPLAY,
      scriptFormat: "screenplay",
      maxGrids: 2,
      workflowPreset: "narrative_storyboard",
      aspectRatio: "16:9",
      colorLut: "Natural",
    });
    const json = await res.json();

    expect(res.status, JSON.stringify(json)).toBe(201);
    expect(json.success).toBe(true);
    expect(json.planOnly).toBe(false);
    expect(json.totalGrids).toBe(2);
    expect(json.grids).toHaveLength(2);
    expect(json.breakdownId).toBeTruthy();
    createdBreakdownIds.push(json.breakdownId);

    const grid1Id = json.grids[0].gridId as string;
    const grid2Id = json.grids[1].gridId as string;
    expect(json.grids[0].sceneIndex).toBe(1);
    expect(json.grids[1].sceneIndex).toBe(2);
    expect(json.grids[0].streamUrl).toBe(`/api/grids/${grid1Id}/stream`);
    expect(json.grids[1].streamUrl).toBe(`/api/grids/${grid2Id}/stream`);

    // Both grids must be active with plan_ready before the 201 response returns
    expect(gridStreamManager.getHistory(grid1Id)[0]?.type).toBe("plan_ready");
    expect(gridStreamManager.getHistory(grid2Id)[0]?.type).toBe("plan_ready");

    const [events1, events2] = await Promise.all([
      waitForGridTerminal(grid1Id),
      waitForGridTerminal(grid2Id),
    ]);

    expect(events1.at(-1)?.type).toBe("grid_completed");
    expect(events2.at(-1)?.type).toBe("grid_completed");

    // Verify SSE HTTP route replays completed events cleanly
    const sseRes = await streamGridRoute(new Request(`http://localhost:3000/api/grids/${grid2Id}/stream`), {
      params: Promise.resolve({ gridId: grid2Id }),
    });
    expect(sseRes.status).toBe(200);
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: plan_ready");
    expect(sseText).toContain("event: grid_completed");

    // Verify persisted grids, beat/dialogue notes, and visibly distinct tile outputs across scenes
    const stored1 = await getGridById(grid1Id);
    const stored2 = await getGridById(grid2Id);
    expect(stored1?.status).toBe("completed");
    expect(stored2?.status).toBe("completed");
    expect(stored1?.scriptBreakdownId).toBe(json.breakdownId);
    expect(stored1?.scriptSceneIndex).toBe(1);
    expect(stored2?.scriptSceneIndex).toBe(2);
    expect(stored1?.frames).toHaveLength(9);
    expect(stored2?.frames).toHaveLength(9);
    expect(stored1?.frames[0].directorNote).toContain("Beat 1");
    expect(stored1?.frames[0].directorNote).toContain("Cue:");

    const tile1Bytes = await readMedia(stored1!.frames[0].imageUrl);
    const tile2Bytes = await readMedia(stored2!.frames[0].imageUrl);
    expect(Buffer.compare(tile1Bytes, tile2Bytes)).not.toBe(0);

    // Verify usage logs include script_breakdown and script_scene_plan
    const usageLogs = await prisma.providerUsageLog.findMany({ where: { projectId } });
    expect(usageLogs.some((log) => log.operation === "script_breakdown" && log.success)).toBe(true);
    expect(usageLogs.filter((log) => log.operation === "script_scene_plan" && log.success)).toHaveLength(2);

    // Verify GET /api/scripts/parse-to-grids?projectId=...
    const listRes = await getList(`?projectId=${encodeURIComponent(projectId)}`);
    expect(listRes.status).toBe(200);
    expect(listRes.json.data).toHaveLength(1);
    expect(listRes.json.data[0].id).toBe(json.breakdownId);
    expect(listRes.json.data[0].grids).toHaveLength(2);
  });

  it("supports selectedSceneIndexes subset, customPresetId, and assetLockerTokens forwarding", async () => {
    const res = await postParse({
      projectId,
      scriptText: YOUTUBE_SCRIPT,
      scriptFormat: "youtube",
      maxGrids: 3,
      selectedSceneIndexes: [2],
      workflowPreset: "custom",
      customPresetId,
      assetLockerTokens: [{ assetId, frames: [1, 5, 9] }],
    });
    const json = await res.json();

    expect(res.status, JSON.stringify(json)).toBe(201);
    createdBreakdownIds.push(json.breakdownId);
    expect(json.detectedFormat).toBe("youtube");
    expect(json.totalGrids).toBe(1);
    expect(json.grids[0].sceneIndex).toBe(2);
    expect(json.grids[0].workflowPreset).toBe("custom");

    const gridId = json.grids[0].gridId as string;
    const events = await waitForGridTerminal(gridId);
    expect(events.at(-1)?.type).toBe("grid_completed");

    const llmRequests = stub().requests.filter((r) => r.provider === "openai");
    const stage1Prompt = llmRequests[0]?.userMessage ?? "";
    const stage2Prompt = llmRequests[1]?.userMessage ?? "";
    expect(stage1Prompt).toContain("Elena Vance");
    expect(stage2Prompt).toContain("Custom Script Slot 1");
    expect(stage2Prompt).toContain("Present in frames: 1, 5, 9");
  });

  it("generates from the previewed breakdown without a second breakdown LLM call", async () => {
    const previewRes = await postParse({
      projectId,
      scriptText: YOUTUBE_SCRIPT,
      scriptFormat: "youtube",
      maxGrids: 3,
      planOnly: true,
    });
    const preview = await previewRes.json();
    expect(previewRes.status, JSON.stringify(preview)).toBe(200);
    expect(preview.scenes).toHaveLength(2);

    // A second, independent breakdown would not contain these edits: only the previewed scenes do.
    preview.scriptTitle = "Previewed Title Only";
    preview.scenes[1].scene_title = "Previewed Closing Scene";
    preview.scenes[1].scene_summary = "Summary that exists only in the previewed breakdown.";
    preview.scenes[1].beats[0].beat_title = "Previewed Opening Beat";

    // Any further breakdown call fails, so generation succeeds only if Stage 1 is not run again.
    stub().reset();
    stub().fail({ provider: "openai", bodyIncludes: SCRIPT_BREAKDOWN_REQUEST_MARKER, status: 500, times: Infinity });
    stub().fail({ provider: "anthropic", bodyIncludes: SCRIPT_BREAKDOWN_REQUEST_MARKER, status: 500, times: Infinity });

    const res = await postParse({
      projectId,
      scriptText: YOUTUBE_SCRIPT,
      scriptFormat: "youtube",
      maxGrids: 3,
      selectedSceneIndexes: [2],
      previewedBreakdown: toPreviewedBreakdown(preview),
    });
    const json = await res.json();

    expect(res.status, JSON.stringify(json)).toBe(201);
    createdBreakdownIds.push(json.breakdownId);
    for (const grid of json.grids) createdGridIds.push(grid.gridId);

    expect(json.scriptTitle).toBe("Previewed Title Only");
    expect(json.totalGrids).toBe(1);
    expect(json.grids.map((g: { sceneIndex: number }) => g.sceneIndex)).toEqual([2]);
    expect(json.grids[0].sceneTitle).toBe("Previewed Closing Scene");
    expect(json.grids[0].sceneSummary).toBe("Summary that exists only in the previewed breakdown.");
    expect(json.grids[0].beats).toEqual(preview.scenes[1].beats);
    expect(json.meta.provider).toBe("openai");

    const llmRequests = stub().requests.filter((r) => r.provider === "openai" || r.provider === "anthropic");
    expect(llmRequests).toHaveLength(1);
    expect(llmRequests.some((r) => (r.userMessage ?? "").includes(SCRIPT_BREAKDOWN_REQUEST_MARKER))).toBe(false);
    expect(llmRequests[0].userMessage).toContain("Previewed Closing Scene");
    expect(llmRequests[0].userMessage).toContain("Previewed Opening Beat");

    const stored = await prisma.scriptBreakdown.findUniqueOrThrow({ where: { id: json.breakdownId } });
    expect(stored.title).toBe("Previewed Title Only");
    const storedScenes = JSON.parse(stored.breakdownJson).scenes as Array<{ scene_index: number; scene_title: string }>;
    expect(storedScenes.map((scene) => scene.scene_index)).toEqual([2]);
    expect(storedScenes[0].scene_title).toBe("Previewed Closing Scene");

    for (const grid of json.grids) {
      const events = await waitForGridTerminal(grid.gridId);
      expect(events.at(-1)?.type).toBe("grid_completed");
    }
  });

  it("rejects a previewedBreakdown that is malformed, oversized for maxGrids, or sent with planOnly", async () => {
    const previewRes = await postParse({
      projectId,
      scriptText: TWO_SCENE_SCREENPLAY,
      maxGrids: 2,
      planOnly: true,
    });
    const previewedBreakdown = toPreviewedBreakdown(await previewRes.json());
    stub().reset();
    const base = { projectId, scriptText: TWO_SCENE_SCREENPLAY, maxGrids: 2 };

    const withPlanOnly = await postParse({ ...base, planOnly: true, previewedBreakdown });
    expect(withPlanOnly.status).toBe(400);
    expect((await withPlanOnly.json()).error).toContain("previewedBreakdown cannot be combined with planOnly");

    const tooManyScenes = await postParse({ ...base, maxGrids: 1, previewedBreakdown });
    expect(tooManyScenes.status).toBe(400);
    expect((await tooManyScenes.json()).error).toContain("maxGrids is 1");

    const eightBeats = await postParse({
      ...base,
      previewedBreakdown: {
        ...previewedBreakdown,
        scenes: previewedBreakdown.scenes.map((scene) => ({ ...scene, beats: scene.beats.slice(0, 8) })),
      },
    });
    expect(eightBeats.status).toBe(400);

    const gapInIndexes = await postParse({
      ...base,
      previewedBreakdown: {
        ...previewedBreakdown,
        scenes: [previewedBreakdown.scenes[0], { ...previewedBreakdown.scenes[1], scene_index: 4 }],
      },
    });
    expect(gapInIndexes.status).toBe(400);

    const missingScene = await postParse({ ...base, selectedSceneIndexes: [3], previewedBreakdown });
    expect(missingScene.status).toBe(400);
    expect((await missingScene.json()).error).toContain("not present in breakdown: 3");

    expect(stub().requests).toHaveLength(0);
    expect(await prisma.scriptBreakdown.count({ where: { projectId } })).toBe(0);
    expect(await prisma.gridGeneration.count({ where: { projectId } })).toBe(0);
  });

  it("fails over from OpenAI to Anthropic when OpenAI returns 500", async () => {
    stub().fail({ provider: "openai", status: 500, times: Infinity });

    const res = await postParse({
      projectId,
      scriptText: TWO_SCENE_SCREENPLAY,
      maxGrids: 1,
      planOnly: true,
    });
    const json = await res.json();

    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(json.meta.provider).toBe("anthropic");
    expect(json.scenes).toHaveLength(1);
  });

  it("returns 400, 404, 502, and 503 properly and leaves zero orphan DB rows on failures", async () => {
    // 400 invalid JSON
    const badJson = await postParse(undefined, "{not json");
    expect(badJson.status).toBe(400);

    // 400 short scriptText
    const shortRes = await postParse({ projectId, scriptText: "too short" });
    expect(shortRes.status).toBe(400);

    // 400 custom preset without ID
    const missingPresetId = await postParse({
      projectId,
      scriptText: TWO_SCENE_SCREENPLAY,
      workflowPreset: "custom",
    });
    expect(missingPresetId.status).toBe(400);

    // 400 selectedSceneIndexes absent from breakdown
    const badSceneIdx = await postParse({
      projectId,
      scriptText: TWO_SCENE_SCREENPLAY,
      maxGrids: 2,
      selectedSceneIndexes: [5],
      planOnly: true,
    });
    expect(badSceneIdx.status).toBe(400);

    // 404 unknown project / preset / asset
    expect((await postParse({ projectId: "missing-proj", scriptText: TWO_SCENE_SCREENPLAY })).status).toBe(404);
    expect(
      (
        await postParse({
          projectId,
          scriptText: TWO_SCENE_SCREENPLAY,
          workflowPreset: "custom",
          customPresetId: "missing-preset",
        })
      ).status
    ).toBe(404);
    expect(
      (
        await postParse({
          projectId,
          scriptText: TWO_SCENE_SCREENPLAY,
          assetLockerTokenIds: ["missing-asset"],
        })
      ).status
    ).toBe(404);

    // GET 400 / 404
    expect((await getList("")).status).toBe(400);
    expect((await getList("?projectId=missing-proj")).status).toBe(404);

    // 503 missing LLM key
    const savedOpenAi = process.env.OPENAI_API_KEY;
    const savedAnthropic = process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const noLlm = await postParse({
        projectId,
        scriptText: TWO_SCENE_SCREENPLAY,
        planOnly: true,
      });
      expect(noLlm.status).toBe(503);
    } finally {
      if (savedOpenAi !== undefined) process.env.OPENAI_API_KEY = savedOpenAi;
      if (savedAnthropic !== undefined) process.env.ANTHROPIC_API_KEY = savedAnthropic;
    }

    // 503 missing image key when planOnly: false
    const savedFal = process.env.FAL_KEY;
    const savedRep = process.env.REPLICATE_API_TOKEN;
    delete process.env.FAL_KEY;
    delete process.env.REPLICATE_API_TOKEN;
    try {
      const noImg = await postParse({
        projectId,
        scriptText: TWO_SCENE_SCREENPLAY,
        planOnly: false,
      });
      expect(noImg.status).toBe(503);
    } finally {
      if (savedFal !== undefined) process.env.FAL_KEY = savedFal;
      if (savedRep !== undefined) process.env.REPLICATE_API_TOKEN = savedRep;
    }

    // 502 when Stage 2 LLM fails on Scene 2 -> ZERO orphan ScriptBreakdown or GridGeneration rows
    stub().fail({ provider: "openai", bodyIncludes: "Scene 2 of 2", status: 500, times: Infinity });
    stub().fail({ provider: "anthropic", bodyIncludes: "Scene 2 of 2", status: 500, times: Infinity });
    const stage2Fail = await postParse({
      projectId,
      scriptText: TWO_SCENE_SCREENPLAY,
      maxGrids: 2,
      planOnly: false,
    });
    expect(stage2Fail.status).toBe(502);
    expect(await prisma.scriptBreakdown.count({ where: { projectId } })).toBe(0);
    expect(await prisma.gridGeneration.count({ where: { projectId } })).toBe(0);
  });
});
