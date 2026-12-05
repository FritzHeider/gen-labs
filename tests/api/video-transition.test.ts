import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { GET as listRoute, POST as createRoute } from "@/app/api/videos/transition/route";
import { DELETE as deleteRoute, GET as readRoute } from "@/app/api/videos/transition/[transitionId]/route";
import { GET as mediaRoute } from "@/app/media/[...path]/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { FalProviderAdapter } from "@/lib/ai/providers/fal-adapter";
import { aiRegistry } from "@/lib/ai/providers/registry";
import { prisma, createProject } from "@/lib/db";
import * as videoRepository from "@/lib/db/repositories/video-repository";
import { gridStreamManager } from "@/lib/grids";
import { extractFrame, probeVideo } from "@/lib/media/video-clip";
import { MOTION_PRESETS, waitForTransitionJob } from "@/lib/videos";
import { useProviderStub } from "../support/provider-env";
import { MEDIA_ROOT, makeCompletedGrid, post, readMedia, removeGridMedia } from "../support/grid-test-helpers";

const URL_BASE = "http://localhost:3000/api/videos/transition";

let projectId: string;
let otherProjectId: string;
type Grid = Awaited<ReturnType<typeof makeCompletedGrid>>;
let grid: Grid;

const create = (body?: unknown, raw?: string) => createRoute(post(URL_BASE, body, raw));

const read = async (id: string) => {
  const res = await readRoute(new Request(`${URL_BASE}/${id}`), { params: Promise.resolve({ transitionId: id }) });
  return { status: res.status, json: await res.json() };
};

const remove = async (id: string) => {
  const res = await deleteRoute(new Request(`${URL_BASE}/${id}`, { method: "DELETE" }), {
    params: Promise.resolve({ transitionId: id }),
  });
  return { status: res.status, json: await res.json() };
};

const list = async (query: string) => {
  const res = await listRoute(new Request(`${URL_BASE}${query}`));
  return { status: res.status, json: await res.json() };
};

/** Starts a transition and expects it to be accepted. */
async function start(body: Record<string, unknown>, expectedStatus = 202) {
  const res = await create(body);
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(expectedStatus);
  return json as { success: boolean; reused: boolean; transition: Record<string, any> };
}

/** Polls the GET route until the transition has left `generating`. */
async function waitForTransition(id: string, timeoutMs = 30000): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { status, json } = await read(id);
    expect(status).toBe(200);
    if (json.transition.status !== "generating") return json.transition;
    if (Date.now() > deadline) throw new Error(`Transition ${id} is still generating after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const videoDir = (id: string) => path.join(MEDIA_ROOT, "videos", id);
const dirExists = (dir: string) => fs.promises.access(dir).then(() => true, () => false);

async function meanColour(bytes: Buffer): Promise<number[]> {
  const stats = await sharp(bytes).removeAlpha().stats();
  return stats.channels.slice(0, 3).map((channel) => channel.mean);
}

const colourDistance = (a: number[], b: number[]) => Math.max(...a.map((value, idx) => Math.abs(value - b[idx])));

const transitionCount = () => prisma.videoTransition.count({ where: { projectId: { in: [projectId, otherProjectId] } } });

describe("Start-to-End keyframe video transition API (task 6.1)", { timeout: 180000 }, () => {
  const stub = useProviderStub();
  const llmCalls = () => stub().requests.filter((r) => r.provider === "openai" || r.provider === "anthropic");
  const fal = aiRegistry.getAdapter("fal") as FalProviderAdapter;
  let savedPoll: number;

  beforeAll(async () => {
    savedPoll = fal.pollIntervalMs;
    fal.pollIntervalMs = 20;
    projectId = (await createProject({ title: "Video Transition Test Project", studioBrand: "VIDEO TEST" })).id;
    otherProjectId = (await createProject({ title: "Video Transition Other Project", studioBrand: "VIDEO TEST" })).id;
  });

  // The stub is configured per test (beforeEach), so the shared grid is made inside the first test that needs it
  async function sharedGrid(): Promise<Grid> {
    if (!grid) grid = await makeCompletedGrid(projectId);
    stub().requests.length = 0;
    return grid;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    gridStreamManager.resetAll();
    // No render job may outlive its test: it would call the next test's stub
    const rows = await prisma.videoTransition.findMany({ where: { status: "generating" }, select: { id: true } });
    await Promise.all(rows.map((row) => waitForTransitionJob(row.id)));
    delete process.env.AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN;
  });

  afterAll(async () => {
    fal.pollIntervalMs = savedPoll;
    const projects = [projectId, otherProjectId];
    const rows = await prisma.videoTransition.findMany({ where: { projectId: { in: projects } }, select: { id: true } });
    for (const row of rows) {
      await fs.promises.rm(videoDir(row.id), { recursive: true, force: true });
    }
    const grids = await prisma.gridGeneration.findMany({ where: { projectId: { in: projects } }, select: { id: true } });
    await removeGridMedia(grids.map((entry) => entry.id));
    await prisma.project.deleteMany({ where: { id: { in: projects } } });
  });

  it("renders frame 1 → frame 5 as a 5 s, 24 fps MP4 that starts on A and ends on B, and records the plan", async () => {
    const g = await sharedGrid();
    const [a, b] = [g.frames[0], g.frames[4]];

    const accepted = await start({ startFrameId: a.id, endFrameId: b.id });
    expect(accepted).toMatchObject({
      success: true,
      reused: false,
      transition: {
        status: "generating",
        projectId,
        startFrameId: a.id,
        endFrameId: b.id,
        startFrameIndex: 1,
        endFrameIndex: 5,
        durationSeconds: 5,
        pacingStyle: "smooth_cinematic",
        videoUrl: null,
        posterUrl: null,
        error: null,
        stale: false,
      },
    });
    const id = accepted.transition.id as string;

    const done = await waitForTransition(id);
    expect(done).toMatchObject({
      status: "completed",
      videoUrl: `/media/videos/${id}/transition.mp4`,
      posterUrl: `/media/videos/${id}/poster.jpg`,
      fps: 24,
      motionCurve: "ease_in_out",
      // The director's fixture says 9; the preset allows 3 to 5
      motionIntensity: 5,
      cameraTrajectory: { pan: "none", tilt: "up", zoom: "in", truck: "none", pedestal: "none", roll_deg: 0 },
      cameraSentence: "Camera tilts up and zooms in, easing in and easing out, moderate, steady motion.",
      stale: false,
      error: null,
      meta: { provider: "fal", model: "fal-ai/kling-video/v1/standard/image-to-video", estimatedUsd: 0.225 },
    });
    expect(done.transitionNarrative).toContain("frame 1");
    expect(done.videoPrompt).toContain("keyframe 5");
    expect(done.foleyPrompt).toContain("from frame 1 to frame 5");

    // The file as the media route serves it
    const served = await mediaRoute(new Request(`http://localhost:3000${done.videoUrl}`), {
      params: Promise.resolve({ path: ["videos", id, "transition.mp4"] }),
    });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("video/mp4");
    const clip = Buffer.from(await served.arrayBuffer());
    const probe = await probeVideo(clip);
    expect(probe).toMatchObject({ fps: 24, frames: 120, hasAudio: false });
    expect(probe.durationSeconds).toBeGreaterThan(4.9);
    expect(probe.durationSeconds).toBeLessThan(5.1);
    expect([probe.width % 2, probe.height % 2]).toEqual([0, 0]);
    expect([done.width, done.height]).toEqual([probe.width, probe.height]);
    // moov before mdat: the clip can start playing before it is fully loaded
    expect(clip.indexOf("moov")).toBeLessThan(clip.indexOf("mdat"));

    const [tileA, tileB] = await Promise.all([meanColour(await readMedia(a.imageUrl)), meanColour(await readMedia(b.imageUrl))]);
    expect(colourDistance(tileA, tileB)).toBeGreaterThan(40);
    const first = await meanColour(await extractFrame(clip, "first"));
    const last = await meanColour(await extractFrame(clip, "last"));
    expect(colourDistance(first, tileA)).toBeLessThan(15);
    expect(colourDistance(last, tileB)).toBeLessThan(15);
    expect(colourDistance(last, tileA)).toBeGreaterThan(25);

    const poster = await readMedia(done.posterUrl);
    expect((await sharp(poster).metadata()).format).toBe("jpeg");
    expect(colourDistance(await meanColour(poster), tileA)).toBeLessThan(15);

    const row = (await prisma.videoTransition.findUnique({ where: { id } }))!;
    expect(row).toMatchObject({ status: "completed", videoUrl: done.videoUrl, includeFoley: false, pacingStyle: "smooth_cinematic" });
    expect(row.foleyPrompt).toBe(done.foleyPrompt);
    expect(JSON.parse(row.directorJson)).toMatchObject({ start_frame_index: 1, end_frame_index: 5, motion_intensity: 9 });
    const render = JSON.parse(row.renderJson);
    expect(render).toMatchObject({
      sourceStartImageUrl: a.imageUrl,
      sourceEndImageUrl: b.imageUrl,
      preset: "smooth_cinematic",
      provider: "fal",
      providerDurationSeconds: 5,
      estimatedUsd: 0.225,
      fps: 24,
      durationSeconds: 5,
      bytes: clip.byteLength,
    });
    expect(render.requestKey).toMatch(/^[0-9a-f]{32}$/);
    expect(render.error).toBeUndefined();

    // One director call that was told about both frames and the preset
    expect(llmCalls()).toHaveLength(1);
    const told = llmCalls()[0].userMessage ?? "";
    expect(told).toContain(`[Start Frame A] Frame 1 (${a.shotType})`);
    expect(told).toContain(`[End Frame B] Frame 5 (${b.shotType})`);
    expect(told).toContain(a.generationPrompt);
    expect(told).toContain("Target Clip Duration: 5 seconds");
    expect(told).toContain(`Pacing & Kinetic Style: smooth_cinematic — ${MOTION_PRESETS.smooth_cinematic.pacing}`);

    // One video call that carried both pictures
    expect(stub().videoCalls).toHaveLength(1);
    const call = stub().videoCalls[0];
    expect(call).toMatchObject({
      provider: "fal",
      hasEndImage: true,
      duration: "5",
      cfgScale: 0.5,
      startMediaType: "image/jpeg",
      endMediaType: "image/jpeg",
      negativePrompt: "jump cut, stutter, sudden morphing, glitch, frame flicker",
    });
    expect(call.prompt).toBe(render.providerPrompt);
    expect(call.prompt).toContain(done.cameraSentence);
    expect(colourDistance(await meanColour(call.startImage!), tileA)).toBeLessThan(6);
    expect(colourDistance(await meanColour(call.endImage!), tileB)).toBeLessThan(6);
    // Through the queue API: submit, status, result
    const queuePaths = stub().requests.filter((r) => r.path.startsWith("/fal-queue/")).map((r) => [r.method, r.status]);
    expect(queuePaths).toEqual([["POST", 200], ["GET", 202], ["GET", 200], ["GET", 200]]);

    const usage = await prisma.providerUsageLog.findMany({ where: { projectId, operation: { in: ["video_llm", "video_gen"] } } });
    expect(usage.map((u) => [u.operation, u.provider, u.success]).sort()).toEqual([
      ["video_gen", "fal", true],
      ["video_llm", "openai", true],
    ]);
  });

  it("stores a 3 s transition as a retimed 5 s provider clip that still ends on the end frame", async () => {
    const g = await sharedGrid();
    const [a, b] = [g.frames[1], g.frames[6]];
    const { transition } = await start({ startFrameId: a.id, endFrameId: b.id, durationSeconds: 3 });
    const done = await waitForTransition(transition.id);
    expect(done).toMatchObject({ status: "completed", durationSeconds: 3 });

    const clip = await readMedia(done.videoUrl);
    const probe = await probeVideo(clip);
    expect(probe).toMatchObject({ fps: 24, frames: 72 });
    expect(Math.abs(probe.durationSeconds - 3)).toBeLessThan(0.1);
    const [tileA, tileB] = await Promise.all([meanColour(await readMedia(a.imageUrl)), meanColour(await readMedia(b.imageUrl))]);
    expect(colourDistance(await meanColour(await extractFrame(clip, "first")), tileA)).toBeLessThan(15);
    expect(colourDistance(await meanColour(await extractFrame(clip, "last")), tileB)).toBeLessThan(15);

    // The provider has no 3 s clips: 5 s were asked for and paid
    expect(stub().videoCalls[0].duration).toBe("5");
    expect(done.meta.estimatedUsd).toBe(0.225);
    expect(llmCalls()[0].userMessage).toContain("Target Clip Duration: 3 seconds");
  });

  it("fits the director's motion to the preset and applies curve and camera overrides", async () => {
    const g = await sharedGrid();
    const [a, b] = [g.frames[2], g.frames[3]];

    const slow = await waitForTransition((await start({ startFrameId: a.id, endFrameId: b.id, pacingStyle: "slow_burn" })).transition.id);
    expect(slow).toMatchObject({
      status: "completed",
      pacingStyle: "slow_burn",
      motionCurve: "linear",
      motionIntensity: 3,
      cameraSentence: "Camera tilts up and zooms in, at constant speed, subtle, slow motion.",
    });
    expect(stub().videoCalls[0].prompt).toContain(slow.cameraSentence);
    expect(stub().videoCalls[0].cfgScale).toBe(0.6);
    expect(llmCalls()[0].userMessage).toContain(MOTION_PRESETS.slow_burn.pacing);

    const overridden = await waitForTransition(
      (
        await start({
          startFrameId: a.id,
          endFrameId: b.id,
          pacingStyle: "dynamic_action",
          motionCurve: "ease_out",
          camera: { pan: "left", zoom: "none", roll_deg: -10 },
          notes: "  keep the horizon visible  ",
        })
      ).transition.id
    );
    expect(overridden).toMatchObject({
      motionCurve: "ease_out",
      motionIntensity: 9,
      cameraTrajectory: { pan: "left", tilt: "up", zoom: "none", truck: "none", pedestal: "none", roll_deg: -10 },
      cameraSentence:
        "Camera pans left, tilts up and rolls 10 degrees counter-clockwise, starting fast and settling gently, fast, high-velocity motion.",
    });
    expect(stub().videoCalls[1].prompt).toContain(overridden.cameraSentence);
    const told = llmCalls()[1].userMessage ?? "";
    expect(told).toContain(
      "Director Notes: keep the horizon visible Camera override (use exactly these values): pan left, zoom none, roll -10 degrees. Motion smoothness override: ease_out."
    );
  });

  it("answers the same request with the transition that is generating or completed, and renders again with force", async () => {
    const g = await sharedGrid();
    const body = { startFrameId: g.frames[7].id, endFrameId: g.frames[8].id };

    stub().delay({ provider: "fal", ms: 600 });
    const first = await start(body);
    const again = await start(body, 200);
    expect(again).toMatchObject({ reused: true, transition: { id: first.transition.id, status: "generating" } });
    // A different request for the same pair is its own transition
    const other = await start({ ...body, durationSeconds: 3 });
    expect(other.transition.id).not.toBe(first.transition.id);

    await waitForTransition(first.transition.id);
    await waitForTransition(other.transition.id);
    expect(stub().videoCalls).toHaveLength(2);
    expect(llmCalls()).toHaveLength(2);

    const afterwards = await start(body, 200);
    expect(afterwards).toMatchObject({
      reused: true,
      transition: { id: first.transition.id, status: "completed", videoUrl: `/media/videos/${first.transition.id}/transition.mp4` },
    });
    expect(stub().videoCalls).toHaveLength(2);

    const forced = await start({ ...body, force: true });
    expect(forced.reused).toBe(false);
    expect(forced.transition.id).not.toBe(first.transition.id);
    expect((await waitForTransition(forced.transition.id)).status).toBe("completed");
    expect(stub().videoCalls).toHaveLength(3);

    // A completed row whose file is gone is not reused
    await fs.promises.rm(videoDir(forced.transition.id), { recursive: true, force: true });
    await fs.promises.rm(videoDir(first.transition.id), { recursive: true, force: true });
    const rerendered = await start(body);
    expect(rerendered.reused).toBe(false);
    await waitForTransition(rerendered.transition.id);
  });

  it("fails over to Replicate (kling-v2.1, pro mode, both pictures) when the Fal submit fails or its queue reports an error", async () => {
    const g = await sharedGrid();
    const body = { startFrameId: g.frames[0].id, endFrameId: g.frames[8].id };

    stub().fail({ provider: "fal" });
    const done = await waitForTransition((await start(body)).transition.id);
    expect(done).toMatchObject({ status: "completed", meta: { provider: "replicate", model: "kwaivgi/kling-v2.1", estimatedUsd: 0.45 } });
    const replicateCall = stub().videoCalls.find((call) => call.provider === "replicate")!;
    expect(replicateCall).toMatchObject({
      model: "kwaivgi/kling-v2.1",
      hasEndImage: true,
      mode: "pro",
      duration: 5,
      startMediaType: "image/jpeg",
      endMediaType: "image/jpeg",
    });
    const clip = await readMedia(done.videoUrl);
    const tileB = await meanColour(await readMedia(g.frames[8].imageUrl));
    expect(colourDistance(await meanColour(await extractFrame(clip, "last")), tileB)).toBeLessThan(15);

    stub().reset();
    stub().set({ videoQueueError: true });
    const viaQueueError = await waitForTransition((await start({ ...body, force: true })).transition.id);
    expect(viaQueueError).toMatchObject({ status: "completed", meta: { provider: "replicate" } });
    expect(stub().videoCalls.map((call) => call.provider)).toEqual(["fal", "replicate"]);
  });

  it("marks the transition failed, with an error and no files, when both providers fail or return something that is not a video", async () => {
    const g = await sharedGrid();
    const body = { startFrameId: g.frames[3].id, endFrameId: g.frames[5].id };

    stub().fail({ provider: "fal", times: Infinity });
    stub().fail({ provider: "replicate", times: Infinity });
    const failed = await waitForTransition((await start(body)).transition.id);
    expect(failed).toMatchObject({ status: "failed", videoUrl: null, posterUrl: null, meta: null });
    expect(failed.error).toContain("All AI providers failed for operation 'video_gen'");
    expect(failed.error.length).toBeLessThanOrEqual(301);
    expect(await dirExists(videoDir(failed.id))).toBe(false);
    expect((await prisma.videoTransition.findUnique({ where: { id: failed.id } }))!.videoUrl).toBe("");

    // A failed transition is not reused: the same request renders again
    stub().reset();
    stub().set({ videoNotVideo: true });
    const notVideo = await waitForTransition((await start(body)).transition.id);
    expect(notVideo.id).not.toBe(failed.id);
    expect(notVideo.status).toBe("failed");
    expect(notVideo.error).toContain("The clip returned by fal");
    expect(notVideo.error).toContain("not a video");
    expect(await dirExists(videoDir(notVideo.id))).toBe(false);
  });

  it("removes the files and marks the transition failed when the result cannot be recorded", async () => {
    const g = await sharedGrid();
    const spy = vi.spyOn(videoRepository, "updateVideoTransition").mockRejectedValueOnce(new Error("database is locked"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = await waitForTransition((await start({ startFrameId: g.frames[5].id, endFrameId: g.frames[6].id })).transition.id);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(quiet).toHaveBeenCalled();
    expect(failed).toMatchObject({ status: "failed", videoUrl: null, error: "The render failed because of a server error" });
    expect(await dirExists(videoDir(failed.id))).toBe(false);
  });

  it("answers 502 and writes no row when the director fails on both LLM providers", async () => {
    const g = await sharedGrid();
    const before = await transitionCount();
    stub().fail({ provider: "openai" });
    stub().fail({ provider: "anthropic" });
    const res = await create({ startFrameId: g.frames[0].id, endFrameId: g.frames[1].id, notes: "director down" });
    const json = await res.json();
    expect(res.status).toBe(502);
    expect(json.error).toContain("Video Director failed");
    expect(await transitionCount()).toBe(before);
    expect(stub().videoCalls).toHaveLength(0);
  });

  it("answers 503 when no LLM or no image provider is configured", async () => {
    const g = await sharedGrid();
    const body = { startFrameId: g.frames[0].id, endFrameId: g.frames[1].id, notes: "no keys" };
    const before = await transitionCount();

    const saved = { fal: process.env.FAL_KEY, replicate: process.env.REPLICATE_API_TOKEN };
    delete process.env.FAL_KEY;
    delete process.env.REPLICATE_API_TOKEN;
    expect((await create(body)).status).toBe(503);
    process.env.FAL_KEY = saved.fal;
    process.env.REPLICATE_API_TOKEN = saved.replicate;

    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    expect((await create(body)).status).toBe(503);

    expect(await transitionCount()).toBe(before);
    expect(stub().requests).toHaveLength(0);
  });

  it("refuses bad requests without calling a provider or writing a row", async () => {
    const g = await sharedGrid();
    const [a, b] = [g.frames[0].id, g.frames[1].id];
    const before = await transitionCount();

    const badBodies: Array<[unknown, string]> = [
      [{ startFrameId: a }, "endFrameId is required"],
      [{ endFrameId: b }, "startFrameId is required"],
      [{ startFrameId: a, endFrameId: b, durationSeconds: 4 }, "durationSeconds must be 3 or 5"],
      [{ startFrameId: a, endFrameId: b, durationSeconds: "5" }, "durationSeconds must be 3 or 5"],
      [{ startFrameId: a, endFrameId: b, pacingStyle: "warp_speed" }, "pacingStyle must be one of"],
      [{ startFrameId: a, endFrameId: b, motionCurve: "bounce" }, "motionCurve must be one of"],
      [{ startFrameId: a, endFrameId: b, camera: { roll_deg: 90 } }, "camera.roll_deg must be -45 to 45"],
      [{ startFrameId: a, endFrameId: b, camera: { dolly: "in" } }, "unknown field: camera.dolly"],
      [{ startFrameId: a, endFrameId: b, projectId }, "unknown field: projectId"],
      [{ startFrameId: a, endFrameId: b, notes: "x".repeat(501) }, "notes must be at most 500 characters"],
      [{ startFrameId: a, endFrameId: b, force: "yes" }, "force"],
      [[a, b], "Invalid video transition request"],
    ];
    for (const [body, message] of badBodies) {
      const res = await create(body);
      const json = await res.json();
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(json.error, JSON.stringify(body)).toContain(message);
    }
    expect((await create(undefined, "{not json")).status).toBe(400);
    expect((await create(undefined, "")).status).toBe(400);

    const same = await create({ startFrameId: a, endFrameId: a });
    expect(same.status).toBe(400);
    expect((await same.json()).error).toContain("two different frames");

    for (const body of [
      { startFrameId: "missing-frame", endFrameId: b },
      { startFrameId: a, endFrameId: "missing-frame" },
    ]) {
      const res = await create(body);
      expect(res.status).toBe(404);
      expect((await res.json()).error).toContain('"missing-frame" not found');
    }

    expect(await transitionCount()).toBe(before);
    expect(stub().requests).toHaveLength(0);
  });

  it("refuses frames that cannot be joined: no picture, a generating grid, another project, another aspect ratio (409)", async () => {
    const g = await sharedGrid();
    const a = g.frames[0];
    const before = await transitionCount();

    const tall = await makeCompletedGrid(projectId, { aspectRatio: "9:16" });
    const foreign = await makeCompletedGrid(otherProjectId);
    stub().requests.length = 0;

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ startFrameId: a.id, endFrameId: tall.frames[0].id }, "same aspect ratio"],
      [{ startFrameId: foreign.frames[0].id, endFrameId: a.id }, "different projects"],
    ];
    for (const [body, message] of cases) {
      const res = await create(body);
      expect(res.status, message).toBe(409);
      expect((await res.json()).error).toContain(message);
    }

    const empty = tall.frames[1];
    await prisma.gridFrame.update({ where: { id: empty.id }, data: { imageUrl: "" } });
    const noPicture = await create({ startFrameId: tall.frames[0].id, endFrameId: empty.id });
    expect(noPicture.status).toBe(409);
    expect((await noPicture.json()).error).toContain("has no picture yet");

    await prisma.gridGeneration.update({ where: { id: tall.id }, data: { status: "generating" } });
    const generating = await create({ startFrameId: tall.frames[2].id, endFrameId: tall.frames[3].id });
    expect(generating.status).toBe(409);
    expect((await generating.json()).error).toContain("is generating");
    await prisma.gridGeneration.update({ where: { id: tall.id }, data: { status: "completed" } });

    expect(await transitionCount()).toBe(before);
    expect(stub().requests).toHaveLength(0);
  });

  it("joins frames of two grids of one project, and shows a clip as stale once a tile was regenerated", async () => {
    const g = await sharedGrid();
    const second = await makeCompletedGrid(projectId, { userPrompt: "Harbour at dawn, fishing boats leaving" });
    stub().requests.length = 0;
    const [a, b] = [g.frames[8], second.frames[2]];

    const body = { startFrameId: a.id, endFrameId: b.id };
    const done = await waitForTransition((await start(body)).transition.id);
    expect(done).toMatchObject({ status: "completed", startFrameIndex: 9, endFrameIndex: 3, stale: false });

    const regen = await regenerateRoute(post(`http://localhost:3000/api/grids/${second.id}/frames/3/regenerate`, { seed: 31 }), {
      params: Promise.resolve({ gridId: second.id, frameIndex: "3" }),
    });
    expect(regen.status).toBe(200);
    const newUrl = (await prisma.gridFrame.findUnique({ where: { id: b.id } }))!.imageUrl;
    expect(newUrl).not.toBe(b.imageUrl);

    const afterRegen = await read(done.id);
    expect(afterRegen.json.transition).toMatchObject({ status: "completed", stale: true, videoUrl: done.videoUrl });

    // The same request now names a new picture: it renders again, from the new tile
    const fresh = await start(body);
    expect(fresh.reused).toBe(false);
    const freshDone = await waitForTransition(fresh.transition.id);
    expect(freshDone).toMatchObject({ status: "completed", stale: false });
    const last = await meanColour(await extractFrame(await readMedia(freshDone.videoUrl), "last"));
    expect(colourDistance(last, await meanColour(await readMedia(newUrl)))).toBeLessThan(15);

    const listed = await list(`?frameId=${a.id}`);
    expect(listed.status).toBe(200);
    expect(listed.json.transitions.slice(0, 2).map((t: { id: string; stale: boolean }) => [t.id, t.stale])).toEqual([
      [freshDone.id, false],
      [done.id, true],
    ]);
  });

  it("reads, lists and deletes transitions", async () => {
    const g = await sharedGrid();
    const a = g.frames[4];

    expect((await read("missing-transition")).status).toBe(404);
    expect((await remove("missing-transition")).status).toBe(404);
    expect((await list("")).status).toBe(400);
    expect((await list(`?frameId=${a.id}&projectId=${projectId}`)).status).toBe(400);
    expect((await list("?frameId=missing-frame")).status).toBe(404);
    expect((await list("?projectId=missing-project")).status).toBe(404);

    stub().delay({ provider: "fal", ms: 500 });
    const { transition } = await start({ startFrameId: a.id, endFrameId: g.frames[0].id, pacingStyle: "dreamy_float" });

    const whileGenerating = await remove(transition.id);
    expect(whileGenerating.status).toBe(409);
    expect(whileGenerating.json.error).toContain("is generating");

    const done = await waitForTransition(transition.id);
    expect(done.status).toBe("completed");

    const byFrame = await list(`?frameId=${a.id}`);
    expect(byFrame.json.transitions.map((t: { id: string }) => t.id)).toEqual([transition.id]);
    const byProject = await list(`?projectId=${projectId}`);
    expect(byProject.json.transitions[0].id).toBe(transition.id);
    expect(byProject.json.transitions.length).toBeGreaterThan(3);
    expect((await list(`?projectId=${otherProjectId}`)).json.transitions).toEqual([]);

    expect(await dirExists(videoDir(transition.id))).toBe(true);
    const removed = await remove(transition.id);
    expect(removed).toMatchObject({ status: 200, json: { success: true, deleted: transition.id } });
    expect(await dirExists(videoDir(transition.id))).toBe(false);
    expect((await read(transition.id)).status).toBe(404);
    expect((await list(`?frameId=${a.id}`)).json.transitions).toEqual([]);
  });

  it("reports a generating transition that no job renders any more as interrupted", async () => {
    const g = await sharedGrid();
    const make = (createdAt: Date) =>
      prisma.videoTransition.create({
        data: {
          projectId,
          startFrameId: g.frames[6].id,
          endFrameId: g.frames[7].id,
          directorJson: "{}",
          renderJson: JSON.stringify({ requestKey: "lost" }),
          videoUrl: "",
          status: "generating",
          createdAt,
        },
      });

    process.env.AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN = "1000";
    // Deadline 1 s for each of two providers, plus a minute: 62 s
    const recent = await make(new Date(Date.now() - 30_000));
    const lost = await make(new Date(Date.now() - 63_000));

    expect((await read(recent.id)).json.transition.status).toBe("generating");
    const answer = await read(lost.id);
    expect(answer.json.transition).toMatchObject({ status: "failed", videoUrl: null });
    expect(answer.json.transition.error).toContain("interrupted");
    expect((await prisma.videoTransition.findUnique({ where: { id: lost.id } }))!.status).toBe("failed");
    // Once failed it can be deleted
    expect((await remove(lost.id)).status).toBe(200);
    await prisma.videoTransition.delete({ where: { id: recent.id } });
  });
});
