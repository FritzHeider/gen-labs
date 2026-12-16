import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { GET as listRoute, POST as createRoute } from "@/app/api/videos/sequence/route";
import { DELETE as deleteRoute, GET as readRoute } from "@/app/api/videos/sequence/[sequenceId]/route";
import { GET as mediaRoute } from "@/app/media/[...path]/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { FalProviderAdapter } from "@/lib/ai/providers/fal-adapter";
import { aiRegistry } from "@/lib/ai/providers/registry";
import { prisma, createProject } from "@/lib/db";
import * as videoRepository from "@/lib/db/repositories/video-repository";
import { gridStreamManager } from "@/lib/grids";
import { extractFrame, probeVideo } from "@/lib/media/video-clip";
import { waitForSequenceJob, waitForTransitionJob } from "@/lib/videos";
import { MAX_FOLEY_PROMPT_CHARS } from "@/lib/videos/motion-plan";
import { sequenceRerenderFoleyPrompt } from "@/lib/videos/sequence-timeline";
import { useProviderStub } from "../support/provider-env";
import { MEDIA_ROOT, makeCompletedGrid, post, readMedia, removeGridMedia } from "../support/grid-test-helpers";

const URL_BASE = "http://localhost:3000/api/videos/sequence";

let projectId: string;
let otherProjectId: string;
type Grid = Awaited<ReturnType<typeof makeCompletedGrid>>;
let grid: Grid;

const create = (body?: unknown, raw?: string) => createRoute(post(URL_BASE, body, raw));

const read = async (id: string) => {
  const res = await readRoute(new Request(`${URL_BASE}/${id}`), {
    params: Promise.resolve({ sequenceId: id }),
  });
  return { status: res.status, json: await res.json() };
};

const remove = async (id: string) => {
  const res = await deleteRoute(new Request(`${URL_BASE}/${id}`, { method: "DELETE" }), {
    params: Promise.resolve({ sequenceId: id }),
  });
  return { status: res.status, json: await res.json() };
};

const list = async (query: string) => {
  const res = await listRoute(new Request(`${URL_BASE}${query}`));
  return { status: res.status, json: await res.json() };
};

async function start(body: Record<string, unknown>, expectedStatus = 202) {
  const res = await create(body);
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(expectedStatus);
  return json as { success: boolean; reused: boolean; sequence: Record<string, any> };
}

async function waitForSequence(id: string, timeoutMs = 45000): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { status, json } = await read(id);
    expect(status).toBe(200);
    if (json.sequence.status !== "generating") return json.sequence;
    if (Date.now() > deadline) {
      throw new Error(`Sequence ${id} is still generating after ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const sequenceDir = (id: string) => path.join(MEDIA_ROOT, "sequences", id);
const transitionDir = (id: string) => path.join(MEDIA_ROOT, "videos", id);
const dirExists = (dir: string) => fs.promises.access(dir).then(() => true, () => false);

const sequenceCount = () =>
  prisma.videoSequence.count({ where: { projectId: { in: [projectId, otherProjectId] } } });

describe("Multi-Clip Sequence Stitcher & AI Foley API (task 6.2)", { timeout: 240000 }, () => {
  const stub = useProviderStub();
  const fal = aiRegistry.getAdapter("fal") as FalProviderAdapter;
  let savedPoll: number;

  beforeAll(async () => {
    savedPoll = fal.pollIntervalMs;
    fal.pollIntervalMs = 20;
    projectId = (await createProject({ title: "Sequence Test Project", studioBrand: "SEQ TEST" })).id;
    otherProjectId = (await createProject({ title: "Sequence Other Project", studioBrand: "SEQ TEST" })).id;
  });

  async function sharedGrid(): Promise<Grid> {
    if (!grid) grid = await makeCompletedGrid(projectId);
    stub().requests.length = 0;
    stub().videoCalls.length = 0;
    return grid;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    gridStreamManager.resetAll();
    const seqRows = await prisma.videoSequence.findMany({
      where: { status: "generating" },
      select: { id: true },
    });
    await Promise.all(seqRows.map((row) => waitForSequenceJob(row.id)));
    const transRows = await prisma.videoTransition.findMany({
      where: { status: "generating" },
      select: { id: true },
    });
    await Promise.all(transRows.map((row) => waitForTransitionJob(row.id)));
    delete process.env.AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN;
    delete process.env.AI_PROVIDER_TIMEOUT_MS_FOLEY_AUDIO;
  });

  afterAll(async () => {
    fal.pollIntervalMs = savedPoll;
    const projects = [projectId, otherProjectId];
    const seqs = await prisma.videoSequence.findMany({
      where: { projectId: { in: projects } },
      select: { id: true },
    });
    for (const row of seqs) {
      await fs.promises.rm(sequenceDir(row.id), { recursive: true, force: true });
    }
    const transitions = await prisma.videoTransition.findMany({
      where: { projectId: { in: projects } },
      select: { id: true },
    });
    for (const row of transitions) {
      await fs.promises.rm(transitionDir(row.id), { recursive: true, force: true });
    }
    const grids = await prisma.gridGeneration.findMany({
      where: { projectId: { in: projects } },
      select: { id: true },
    });
    await removeGridMedia(grids.map((entry) => entry.id));
    await prisma.project.deleteMany({ where: { id: { in: projects } } });
  });

  it("stitches a 3-frame silent sequence (3s/clip -> 6s MP4) and serves it with poster", async () => {
    const g = await sharedGrid();
    const [f1, f4, f5] = [g.frames[0], g.frames[3], g.frames[4]];

    const accepted = await start({
      projectId,
      frameIds: [f1.id, f4.id, f5.id],
      durationPerClip: 3,
      pacingStyle: "smooth_cinematic",
      generateFoleyAudio: false,
    });
    expect(accepted).toMatchObject({
      success: true,
      reused: false,
      sequence: {
        status: "generating",
        projectId,
        frameIds: [f1.id, f4.id, f5.id],
        durationPerClip: 3,
        totalDuration: 6,
        generateFoleyAudio: false,
        videoUrl: null,
        posterUrl: null,
        hasAudio: false,
        stale: false,
      },
    });
    const seqId = accepted.sequence.id as string;

    const done = await waitForSequence(seqId);
    expect(done).toMatchObject({
      status: "completed",
      videoUrl: `/media/sequences/${seqId}/sequence.mp4`,
      posterUrl: `/media/sequences/${seqId}/poster.jpg`,
      totalDuration: 6,
      fps: 24,
      hasAudio: false,
      stale: false,
      error: null,
    });
    expect(done.transitionIds).toHaveLength(2);

    const mp4Res = await mediaRoute(new Request(`http://localhost:3000${done.videoUrl}`), {
      params: Promise.resolve({ path: ["sequences", seqId, "sequence.mp4"] }),
    });
    expect(mp4Res.status).toBe(200);
    expect(mp4Res.headers.get("content-type")).toBe("video/mp4");
    const mp4Bytes = Buffer.from(await mp4Res.arrayBuffer());

    const probe = await probeVideo(mp4Bytes);
    expect(probe).toMatchObject({ fps: 24, hasAudio: false });
    expect(probe.durationSeconds).toBeCloseTo(6, 1);

    const posterBytes = await readMedia(done.posterUrl);
    expect(posterBytes.subarray(0, 2).toString("hex")).toBe("ffd8");
    const firstFrame = await extractFrame(mp4Bytes, "first");
    expect(firstFrame.byteLength).toBeGreaterThan(500);

    // No foley_audio call when generateFoleyAudio is false
    expect(stub().requests.filter((r) => /mmaudio|foley/i.test(r.model ?? ""))).toHaveLength(0);
  });

  it("reuses completed transitions and deduplicates repeated pairs within [A, B, A, B]", async () => {
    const g = await sharedGrid();
    const [f1, f4] = [g.frames[0], g.frames[3]];

    // f1 -> f4 was already completed in the previous test!
    stub().requests.length = 0;
    const accepted = await start({
      projectId,
      frameIds: [f1.id, f4.id, f1.id, f4.id],
      durationPerClip: 3,
      pacingStyle: "smooth_cinematic",
      generateFoleyAudio: false,
    });
    const done = await waitForSequence(accepted.sequence.id);
    expect(done.status).toBe("completed");
    expect(done.totalDuration).toBe(9);
    // [f1->f4, f4->f1, f1->f4]: only f4->f1 should have been rendered once!
    expect(done.transitionIds).toHaveLength(3);
    expect(done.transitionIds[0]).toBe(done.transitionIds[2]);
    expect(done.transitionIds[0]).not.toBe(done.transitionIds[1]);

    const videoQueuePosts = stub().requests.filter(
      (r) => r.method === "POST" && /kling/.test(r.path)
    );
    expect(videoQueuePosts).toHaveLength(1);
  });

  it("generates AI Foley audio, muxes it into a 15s sequence, logs telemetry, and handles failover", async () => {
    const g = await sharedGrid();
    const [f1, f4, f5, f9] = [g.frames[0], g.frames[3], g.frames[4], g.frames[8]];

    // Force Fal foley call to fail 500 so Replicate fallback serves the audio
    stub().fail({ provider: "fal", bodyIncludes: "15", status: 500, times: 1 });

    const accepted = await start({
      projectId,
      frameIds: [f1.id, f4.id, f5.id, f9.id],
      durationPerClip: 5,
      pacingStyle: "snap_reveal",
      motionCurve: "ease_out",
      generateFoleyAudio: true,
    });
    const seqId = accepted.sequence.id as string;

    const done = await waitForSequence(seqId);
    expect(done).toMatchObject({
      status: "completed",
      totalDuration: 15,
      hasAudio: true,
      fps: 24,
      generateFoleyAudio: true,
      foleyMeta: {
        provider: "replicate",
      },
    });
    expect(done.foleyPrompt).toContain("[0s-5s]");
    expect(done.foleyPrompt).toContain("[5s-10s]");
    expect(done.foleyPrompt).toContain("[10s-15s]");
    // The synthesized cues are reported as such, so a re-render never posts them back as an override
    expect(done.foleyPromptOverride).toBeNull();
    expect(accepted.sequence.foleyPromptOverride).toBeNull();
    expect(sequenceRerenderFoleyPrompt(done as { generateFoleyAudio: boolean })).toBe("");

    const mp4Bytes = await readMedia(done.videoUrl);
    const probe = await probeVideo(mp4Bytes);
    expect(probe.hasAudio).toBe(true);
    expect(probe.durationSeconds).toBeCloseTo(15, 1);

    const foleyLogs = await prisma.providerUsageLog.findMany({
      where: { projectId, operation: "foley_audio" },
      orderBy: { createdAt: "desc" },
    });
    expect(foleyLogs.some((l) => l.provider === "fal" && l.success === false)).toBe(true);
    expect(foleyLogs.some((l) => l.provider === "replicate" && l.success === true)).toBe(true);

    // Identical request returns 200 reused: true
    const reused = await start(
      {
        projectId,
        frameIds: [f1.id, f4.id, f5.id, f9.id],
        durationPerClip: 5,
        pacingStyle: "snap_reveal",
        motionCurve: "ease_out",
        generateFoleyAudio: true,
      },
      200
    );
    expect(reused.reused).toBe(true);
    expect(reused.sequence.id).toBe(seqId);

    // Custom foleyPrompt + force: true creates a new sequence with the exact override prompt
    const forced = await start(
      {
        projectId,
        frameIds: [f1.id, f4.id, f5.id, f9.id],
        durationPerClip: 5,
        pacingStyle: "snap_reveal",
        motionCurve: "ease_out",
        generateFoleyAudio: true,
        foleyPrompt: "Deep desert wind howling across obsidian stone with sub-bass drone",
        force: true,
      },
      202
    );
    expect(forced.reused).toBe(false);
    expect(forced.sequence.id).not.toBe(seqId);
    const forcedDone = await waitForSequence(forced.sequence.id);
    expect(forcedDone.status).toBe("completed");
    expect(forcedDone.hasAudio).toBe(true);
    expect(forcedDone.foleyPrompt).toBe(
      "Deep desert wind howling across obsidian stone with sub-bass drone"
    );
    expect(forced.sequence.foleyPromptOverride).toBe(
      "Deep desert wind howling across obsidian stone with sub-bass drone"
    );
    expect(forcedDone.foleyPromptOverride).toBe(
      "Deep desert wind howling across obsidian stone with sub-bass drone"
    );

    // Re-render of the auto-Foley sequence, as the panel posts it: the synthesized cues stay out of
    // the request even when they are longer than the request limit, and are synthesized again.
    const longCues = `[0s-5s] ${"layered desert wind, ".repeat(40)}`.trim();
    expect(longCues.length).toBeGreaterThan(MAX_FOLEY_PROMPT_CHARS);
    await prisma.videoSequence.update({ where: { id: seqId }, data: { foleyPrompt: longCues } });
    const stored = (await read(seqId)).json.sequence;
    expect(stored.foleyPrompt).toBe(longCues);
    expect(stored.foleyPromptOverride).toBeNull();
    const rerenderPrompt = sequenceRerenderFoleyPrompt(stored);
    const rerendered = await start(
      {
        projectId,
        frameIds: stored.frameIds,
        durationPerClip: stored.durationPerClip,
        pacingStyle: stored.pacingStyle,
        motionCurve: stored.motionCurve,
        generateFoleyAudio: stored.generateFoleyAudio,
        ...(rerenderPrompt ? { foleyPrompt: rerenderPrompt } : {}),
        force: true,
      },
      202
    );
    const rerenderedDone = await waitForSequence(rerendered.sequence.id);
    expect(rerenderedDone.status).toBe("completed");
    expect(rerenderedDone.foleyPromptOverride).toBeNull();
    expect(rerenderedDone.foleyPrompt).toContain("[10s-15s]");
    expect(rerenderedDone.foleyPrompt).not.toBe(longCues);

    // Sequences rendered before the override was recorded are told apart by their request key
    const stripOverride = async (id: string) => {
      const row = await prisma.videoSequence.findUniqueOrThrow({ where: { id } });
      const render = JSON.parse(row.renderJson) as Record<string, unknown>;
      expect(render).toHaveProperty("foleyPromptOverride");
      delete render.foleyPromptOverride;
      await prisma.videoSequence.update({ where: { id }, data: { renderJson: JSON.stringify(render) } });
    };
    await stripOverride(rerendered.sequence.id);
    await stripOverride(forced.sequence.id);
    expect((await read(rerendered.sequence.id)).json.sequence.foleyPromptOverride).toBeNull();
    expect((await read(forced.sequence.id)).json.sequence.foleyPromptOverride).toBe(
      "Deep desert wind howling across obsidian stone with sub-bass drone"
    );
  });

  it("fails the sequence cleanly and removes partial files if Foley audio fails on all providers", async () => {
    const g = await sharedGrid();
    const [f1, f4] = [g.frames[0], g.frames[3]];

    stub().fail({ provider: "fal", bodyIncludes: "custom-fail-foley", status: 500, times: 2 });
    stub().fail({ provider: "replicate", bodyIncludes: "custom-fail-foley", status: 502, times: 2 });

    const accepted = await start({
      projectId,
      frameIds: [f1.id, f4.id],
      durationPerClip: 3,
      generateFoleyAudio: true,
      foleyPrompt: "custom-fail-foley test prompt",
    });
    const seqId = accepted.sequence.id as string;
    const failed = await waitForSequence(seqId);
    expect(failed.status).toBe("failed");
    expect(failed.videoUrl).toBeNull();
    expect(failed.error).toMatch(/foley_audio|failed/i);
    expect(await dirExists(sequenceDir(seqId))).toBe(false);
  });

  it("marks sequence stale when a source tile is regenerated, allows DELETE 409/200, and keeps transitions", async () => {
    const localGrid = await makeCompletedGrid(projectId);
    const [f1, f2] = [localGrid.frames[0], localGrid.frames[1]];

    const accepted = await start({
      projectId,
      frameIds: [f1.id, f2.id],
      durationPerClip: 3,
      generateFoleyAudio: false,
    });
    const seqId = accepted.sequence.id as string;

    // 409 on DELETE while still generating
    const busyDelete = await remove(seqId);
    expect(busyDelete.status).toBe(409);

    const done = await waitForSequence(seqId);
    expect(done.status).toBe("completed");
    expect(done.stale).toBe(false);
    const transitionId = done.transitionIds[0] as string;

    // Regenerate tile 1 -> sequence becomes stale
    const regenRes = await regenerateRoute(
      post(`http://localhost:3000/api/grids/${localGrid.id}/frames/1/regenerate`, {}),
      { params: Promise.resolve({ gridId: localGrid.id, frameIndex: "1" }) }
    );
    expect(regenRes.status).toBe(200);

    const afterRegen = await read(seqId);
    expect(afterRegen.status).toBe(200);
    expect(afterRegen.json.sequence.stale).toBe(true);

    const listed = await list(`?projectId=${projectId}`);
    expect(listed.status).toBe(200);
    const entry = (listed.json.sequences as Array<Record<string, any>>).find((s) => s.id === seqId);
    expect(entry?.stale).toBe(true);

    // Delete sequence: files removed, row deleted, underlying transition preserved
    const deleted = await remove(seqId);
    expect(deleted.status).toBe(200);
    expect(await dirExists(sequenceDir(seqId))).toBe(false);
    expect((await read(seqId)).status).toBe(404);
    expect(await videoRepository.getVideoTransitionById(transitionId)).not.toBeNull();
  });

  it("enforces 400, 404, 409, and 503 validation and configuration gates", async () => {
    const g = await sharedGrid();
    const otherGrid = await makeCompletedGrid(otherProjectId);
    const [f1, f2] = [g.frames[0], g.frames[1]];
    const before = await sequenceCount();

    // 400 checks
    expect((await create(undefined, "{not-json")).status).toBe(400);
    expect((await create({ projectId, frameIds: [f1.id] })).status).toBe(400);
    expect(
      (await create({ projectId, frameIds: Array.from({ length: 17 }, (_, i) => (i % 2 === 0 ? f1.id : f2.id)) }))
        .status
    ).toBe(400);
    const adjDup = await create({ projectId, frameIds: [f1.id, f1.id] });
    expect(adjDup.status).toBe(400);
    expect((await adjDup.json()).error).toContain("Consecutive frames");
    expect((await create({ projectId, frameIds: [f1.id, f2.id], extraField: true })).status).toBe(400);
    expect((await create({ projectId, frameIds: [f1.id, f2.id], durationPerClip: 4 })).status).toBe(400);
    expect((await list("")).status).toBe(400);

    // 404 checks
    expect((await create({ projectId: "missing-proj", frameIds: [f1.id, f2.id] })).status).toBe(404);
    expect((await create({ projectId, frameIds: [f1.id, "missing-frame"] })).status).toBe(404);
    expect((await list("?projectId=missing-proj")).status).toBe(404);
    expect((await read("missing-seq")).status).toBe(404);
    expect((await remove("missing-seq")).status).toBe(404);

    // 409 cross-project
    expect((await create({ projectId, frameIds: [f1.id, otherGrid.frames[0].id] })).status).toBe(409);

    // 409 mismatched aspect ratio
    const verticalGrid = await makeCompletedGrid(projectId, { aspectRatio: "9:16" });
    expect((await create({ projectId, frameIds: [f1.id, verticalGrid.frames[0].id] })).status).toBe(409);

    // 409 generating grid
    await prisma.gridGeneration.update({ where: { id: g.id }, data: { status: "generating" } });
    expect((await create({ projectId, frameIds: [f1.id, f2.id] })).status).toBe(409);
    await prisma.gridGeneration.update({ where: { id: g.id }, data: { status: "completed" } });

    // 409 empty imageUrl
    await prisma.gridFrame.update({ where: { id: f2.id }, data: { imageUrl: "" } });
    expect((await create({ projectId, frameIds: [f1.id, f2.id] })).status).toBe(409);
    await prisma.gridFrame.update({ where: { id: f2.id }, data: { imageUrl: f2.imageUrl } });

    // 503 missing keys without creating a row
    const savedOpenAi = process.env.OPENAI_API_KEY;
    const savedAnthropic = process.env.ANTHROPIC_API_KEY;
    const savedFal = process.env.FAL_KEY;
    const savedRep = process.env.REPLICATE_API_TOKEN;
    try {
      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      const noLlm = await create({ projectId, frameIds: [f1.id, f2.id], force: true });
      expect(noLlm.status).toBe(503);

      process.env.OPENAI_API_KEY = savedOpenAi;
      process.env.ANTHROPIC_API_KEY = savedAnthropic;
      delete process.env.FAL_KEY;
      delete process.env.REPLICATE_API_TOKEN;
      const noImg = await create({ projectId, frameIds: [f1.id, f2.id], force: true });
      expect(noImg.status).toBe(503);
    } finally {
      process.env.OPENAI_API_KEY = savedOpenAi;
      process.env.ANTHROPIC_API_KEY = savedAnthropic;
      process.env.FAL_KEY = savedFal;
      process.env.REPLICATE_API_TOKEN = savedRep;
    }

    expect(await sequenceCount()).toBe(before);
  });

  it("settles an old interrupted generating sequence to failed on GET", async () => {
    const g = await sharedGrid();
    const [f1, f2] = [g.frames[0], g.frames[1]];
    const row = await videoRepository.createVideoSequence({
      projectId,
      frameIds: [f1.id, f2.id],
      durationPerClip: 3,
      totalDuration: 3,
      status: "generating",
      renderJson: {},
    });
    // Backdate beyond interruptedAfterMs
    await prisma.videoSequence.update({
      where: { id: row.id },
      data: { createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    });

    const res = await read(row.id);
    expect(res.status).toBe(200);
    expect(res.json.sequence.status).toBe("failed");
    expect(res.json.sequence.error).toContain("interrupted");
  });

  it("returns 200 reused for a completed sequence even when keys are missing, and fails sequence if a transition fails", async () => {
    const g = await sharedGrid();
    const [f3, f6, f7] = [g.frames[2], g.frames[5], g.frames[6]];

    // Complete a sequence first
    const ok = await start({
      projectId,
      frameIds: [f3.id, f6.id],
      durationPerClip: 3,
      generateFoleyAudio: false,
    });
    const okDone = await waitForSequence(ok.sequence.id);
    expect(okDone.status).toBe("completed");

    // Remove keys -> identical !force request STILL reuses 200
    const savedOpenAi = process.env.OPENAI_API_KEY;
    const savedAnthropic = process.env.ANTHROPIC_API_KEY;
    const savedFal = process.env.FAL_KEY;
    const savedRep = process.env.REPLICATE_API_TOKEN;
    try {
      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.FAL_KEY;
      delete process.env.REPLICATE_API_TOKEN;
      const reusedNoKeys = await start(
        {
          projectId,
          frameIds: [f3.id, f6.id],
          durationPerClip: 3,
          generateFoleyAudio: false,
        },
        200
      );
      expect(reusedNoKeys.reused).toBe(true);
      expect(reusedNoKeys.sequence.id).toBe(ok.sequence.id);
    } finally {
      process.env.OPENAI_API_KEY = savedOpenAi;
      process.env.ANTHROPIC_API_KEY = savedAnthropic;
      process.env.FAL_KEY = savedFal;
      process.env.REPLICATE_API_TOKEN = savedRep;
    }

    // Fail video_gen on both providers for f6 -> f7 -> sequence fails cleanly
    stub().fail({ provider: "fal", status: 500, times: 4 });
    stub().fail({ provider: "replicate", status: 502, times: 4 });
    const failing = await start({
      projectId,
      frameIds: [f6.id, f7.id],
      durationPerClip: 3,
      generateFoleyAudio: false,
    });
    const failedDone = await waitForSequence(failing.sequence.id);
    expect(failedDone.status).toBe("failed");
    expect(failedDone.error).toMatch(/Clip 1.*failed/i);
  });
});
