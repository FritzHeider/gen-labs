import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { GET as telemetryRoute } from "@/app/api/projects/[projectId]/telemetry/route";
import { POST as generateGridRoute } from "@/app/api/grids/generate/route";
import { GET as streamGridRoute } from "@/app/api/grids/[gridId]/stream/route";
import { POST as upscaleFrameRoute } from "@/app/api/frames/[frameId]/upscale/route";
import { prisma, createProject, createGrid, logProviderUsage } from "@/lib/db";
import { gridStreamManager } from "@/lib/grids";
import { useProviderStub } from "../support/provider-env";
import { makeCompletedGrid, post, removeGridMedia } from "../support/grid-test-helpers";

const callTelemetry = (projectId: string, query = "") =>
  telemetryRoute(new Request(`http://localhost:3000/api/projects/${projectId}/telemetry${query}`), {
    params: Promise.resolve({ projectId }),
  });

let projectId: string;
let otherProjectId: string;
const createdGridIds: string[] = [];

async function waitForGridCompletion(gridId: string, timeoutMs = 15000): Promise<void> {
  const res = await streamGridRoute(
    new Request(`http://localhost:3000/api/grids/${gridId}/stream`),
    { params: Promise.resolve({ gridId }) }
  );
  if (!res.body) throw new Error("Missing SSE body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const started = Date.now();
  let buffer = "";

  try {
    while (Date.now() - started < timeoutMs) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes("event: grid_completed") || buffer.includes("event: grid_failed")) {
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  throw new Error(`Timed out waiting for grid ${gridId} SSE completion`);
}

describe("GET /api/projects/[projectId]/telemetry", { timeout: 120000 }, () => {
  const getStub = useProviderStub();

  beforeAll(async () => {
    const project = await createProject({ title: "Telemetry Test Project", studioBrand: "Apex Studio" });
    projectId = project.id;
    const other = await createProject({ title: "Other Project" });
    otherProjectId = other.id;
  });

  afterEach(async () => {
    gridStreamManager.resetAll();
    await prisma.providerUsageLog.deleteMany({ where: { projectId } });
    await prisma.providerUsageLog.deleteMany({ where: { projectId: otherProjectId } });
    await prisma.videoTransition.deleteMany({ where: { projectId } });
    await prisma.videoSequence.deleteMany({ where: { projectId } });
    const ids = createdGridIds.splice(0);
    if (ids.length > 0) {
      await prisma.gridGeneration.deleteMany({ where: { id: { in: ids } } });
      await removeGridMedia(ids);
    }
  });

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: [projectId, otherProjectId] } } });
  });

  it("returns 200 with zeroed metrics for a project with no grids or usage logs", async () => {
    const res = await callTelemetry(projectId);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.project.id).toBe(projectId);
    expect(json.data.summary).toMatchObject({
      totalCalls: 0,
      successfulCalls: 0,
      failedCalls: 0,
      successRate: 0,
      totalEstimatedUsd: 0,
      totalCredits: 0,
      avgLatencyMs: 0,
      minLatencyMs: 0,
      maxLatencyMs: 0,
      p95LatencyMs: 0,
    });
    expect(json.data.grids).toEqual([]);
    expect(json.data.recentLogs).toEqual([]);
  });

  it("returns 404 for unknown projectId and 400 for invalid query parameters", async () => {
    const missingProject = await callTelemetry("nonexistent_proj_id");
    expect(missingProject.status).toBe(404);

    const emptyGridId = await callTelemetry(projectId, "?gridId=");
    expect(emptyGridId.status).toBe(400);

    for (const badLimit of ["0", "-2", "101", "abc", "4.5", ""]) {
      const res = await callTelemetry(projectId, `?limit=${encodeURIComponent(badLimit)}`);
      expect(res.status).toBe(400);
    }
  });

  it("returns 404 when ?gridId= does not exist or belongs to a different project", async () => {
    const otherGrid = await createGrid({
      projectId: otherProjectId,
      userPrompt: "Other project grid",
      globalStyleJson: "{}",
      frames: [],
    });
    createdGridIds.push(otherGrid.id);

    const unknownGridRes = await callTelemetry(projectId, "?gridId=missing_grid_id");
    expect(unknownGridRes.status).toBe(404);

    const crossProjectRes = await callTelemetry(projectId, `?gridId=${otherGrid.id}`);
    expect(crossProjectRes.status).toBe(404);
  });

  it("computes per-grid & project credits, latency percentiles, resolution breakdown, and scoped ?gridId= filtering", async () => {
    const gridA = await makeCompletedGrid(projectId, {
      aspectRatio: "16:9",
      userPrompt: "Grid A Mountain Shot",
    });
    const gridB = await makeCompletedGrid(projectId, {
      aspectRatio: "9:16",
      userPrompt: "Grid B Vertical Reel",
    });
    createdGridIds.push(gridA.id, gridB.id);
    // Clear logs emitted while setting up the two completed grids so our synthetic assertions are exact.
    await prisma.providerUsageLog.deleteMany({ where: { projectId } });

    const frameA1 = gridA.frames[0];
    const frameB1 = gridB.frames[0];

    await prisma.gridFrame.update({
      where: { id: frameA1.id },
      data: { depthMapUrl: "/media/derived/a1/depth.png", cutoutImageUrl: "/media/derived/a1/cutout.png" },
    });

    await prisma.upscaledAsset.createMany({
      data: [
        {
          frameId: frameA1.id,
          resolutionTier: "4K",
          format: "png",
          faceEnhance: true,
          width: 3840,
          height: 2160,
          imageUrl: "/media/upscales/a1_4k.png",
          upscaleConfigJson: "{}",
        },
        {
          frameId: frameB1.id,
          resolutionTier: "2K",
          format: "webp",
          faceEnhance: false,
          width: 1440,
          height: 2560,
          imageUrl: "/media/upscales/b1_2k.webp",
          upscaleConfigJson: "{}",
        },
      ],
    });

    await prisma.videoTransition.create({
      data: {
        projectId,
        startFrameId: frameA1.id,
        endFrameId: gridA.frames[1].id,
        directorJson: "{}",
        videoUrl: "/media/videos/t1.mp4",
        status: "completed",
      },
    });
    await prisma.videoSequence.create({
      data: {
        projectId,
        frameIdsJson: JSON.stringify([frameA1.id, gridA.frames[1].id]),
        totalDuration: 5,
        videoUrl: "/media/videos/seq1.mp4",
        status: "completed",
      },
    });

    await logProviderUsage({
      projectId,
      gridId: gridA.id,
      operation: "grid_director_plan",
      provider: "openai",
      latencyMs: 400,
      estimatedUsd: 0.02,
      success: true,
    });
    await logProviderUsage({
      projectId,
      gridId: gridA.id,
      operation: "tile_image",
      provider: "fal",
      latencyMs: 1000,
      estimatedUsd: 0.04,
      success: true,
    });
    await logProviderUsage({
      projectId,
      gridId: gridA.id,
      operation: "tile_image",
      provider: "fal",
      latencyMs: 2500,
      estimatedUsd: 0,
      success: false,
    });
    await logProviderUsage({
      projectId,
      gridId: gridB.id,
      operation: "tile_image",
      provider: "replicate",
      latencyMs: 800,
      estimatedUsd: 0.03,
      success: true,
    });
    await logProviderUsage({
      projectId,
      gridId: null,
      operation: "style_dna",
      provider: "anthropic",
      latencyMs: 600,
      estimatedUsd: 0.015,
      success: true,
    });

    const fullRes = await callTelemetry(projectId, "?limit=3");
    expect(fullRes.status).toBe(200);
    const fullJson = await fullRes.json();
    const full = fullJson.data;

    expect(full.filters).toEqual({ gridId: null, limit: 3 });
    expect(full.recentLogs).toHaveLength(3);
    expect(full.summary).toMatchObject({
      totalCalls: 5,
      successfulCalls: 4,
      failedCalls: 1,
      successRate: 80,
      totalEstimatedUsd: 0.105,
      totalCredits: 10.5,
      avgLatencyMs: 1060,
      minLatencyMs: 400,
      maxLatencyMs: 2500,
      p95LatencyMs: 2500,
      projectLevelCalls: 1,
      projectLevelCredits: 1.5,
    });

    expect(full.grids).toHaveLength(2);
    const rowA = full.grids.find((g: { gridId: string }) => g.gridId === gridA.id);
    const rowB = full.grids.find((g: { gridId: string }) => g.gridId === gridB.id);
    expect(rowA.credits).toBe(6);
    expect(rowB.credits).toBe(3);
    expect(rowA.upscaledCount).toBe(1);
    expect(rowA.derivedAssetsCount).toBe(2);
    expect(rowA.resolutionBreakdown.upscalesByTier["4K"]).toBe(1);
    expect(rowB.resolutionBreakdown.upscalesByTier["2K"]).toBe(1);

    expect(full.resolutionBreakdown.tiles.totalRenderedTiles).toBe(18);
    expect(full.resolutionBreakdown.upscales.totalUpscaledAssets).toBe(2);
    expect(full.resolutionBreakdown.upscales.byTier["4K"]).toEqual({ count: 1, faceEnhancedCount: 1 });
    expect(full.resolutionBreakdown.upscales.byTier["2K"]).toEqual({ count: 1, faceEnhancedCount: 0 });
    expect(full.resolutionBreakdown.upscales.byFormat).toEqual({ png: 1, jpg: 0, webp: 1 });
    expect(full.resolutionBreakdown.derived).toEqual({
      depthMapsCount: 1,
      cutoutsCount: 1,
      videoTransitionsCount: 1,
      videoSequencesCount: 1,
    });

    // Scoped ?gridId=gridA.id
    const scopedRes = await callTelemetry(projectId, `?gridId=${gridA.id}`);
    expect(scopedRes.status).toBe(200);
    const scoped = (await scopedRes.json()).data;
    expect(scoped.filters.gridId).toBe(gridA.id);
    expect(scoped.grids).toHaveLength(1);
    expect(scoped.summary.totalCalls).toBe(3);
    expect(scoped.summary.totalCredits).toBe(6);
    expect(scoped.summary.projectLevelCalls).toBe(0);
    expect(scoped.resolutionBreakdown.tiles.totalRenderedTiles).toBe(9);
    expect(scoped.resolutionBreakdown.upscales.totalUpscaledAssets).toBe(1);
    expect(scoped.resolutionBreakdown.derived.videoTransitionsCount).toBe(1);
    expect(scoped.resolutionBreakdown.derived.videoSequencesCount).toBe(1);
  });

  it("automatically attributes gridId on live grid generation and tile upscaling", async () => {
    getStub().reset();

    const genRes = await generateGridRoute(
      post("http://localhost:3000/api/grids/generate", {
        projectId,
        userPrompt: "Telemetry live attribution test",
        workflowPreset: "cinematic_default",
        aspectRatio: "16:9",
      })
    );
    expect(genRes.status).toBe(201);
    const genJson = await genRes.json();
    const gridId = genJson.gridId as string;
    createdGridIds.push(gridId);

    await waitForGridCompletion(gridId);

    const frames = await prisma.gridFrame.findMany({
      where: { gridId },
      orderBy: { frameIndex: "asc" },
    });
    expect(frames).toHaveLength(9);

    const upscaleRes = await upscaleFrameRoute(
      post(`http://localhost:3000/api/frames/${frames[0].id}/upscale`, {
        resolutionTier: "1K",
        format: "png",
        faceEnhance: true,
      }),
      { params: Promise.resolve({ frameId: frames[0].id }) }
    );
    expect(upscaleRes.status).toBe(201);

    const res = await callTelemetry(projectId, `?gridId=${gridId}&limit=50`);
    expect(res.status).toBe(200);
    const data = (await res.json()).data;

    // 1 grid_director_plan + 9 tile_image + 1 upscale_llm + 1 upscale_4k = 12 calls attributed to gridId
    expect(data.summary.totalCalls).toBe(12);
    expect(data.summary.successfulCalls).toBe(12);
    expect(data.summary.totalCredits).toBeGreaterThan(0);
    expect(data.grids[0].renderedTiles).toBe(9);
    expect(data.grids[0].upscaledCount).toBe(1);
    expect(data.resolutionBreakdown.upscales.byTier["1K"].count).toBe(1);
    expect(data.byOperation.map((o: { operation: string }) => o.operation)).toEqual(
      expect.arrayContaining(["grid_director_plan", "tile_image", "upscale_llm", "upscale_4k"])
    );
  });
});
