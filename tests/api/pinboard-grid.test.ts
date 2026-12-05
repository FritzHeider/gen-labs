import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import sharp from "sharp";
import { POST as generateRoute } from "@/app/api/grids/generate/route";
import { POST as branchRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/branch/route";
import { POST as pinboardRoute } from "@/app/api/projects/[projectId]/pinboard-grid/route";
import { GET as listRoute } from "@/app/api/projects/[projectId]/grids/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { POST as inpaintRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/inpaint/route";
import { POST as reorderRoute } from "@/app/api/grids/[gridId]/reorder/route";
import { prisma, createProject, getGridById } from "@/lib/db";
import { gridStreamManager } from "@/lib/grids";
import { useProviderStub } from "../support/provider-env";
import {
  distance,
  frameRows,
  makeCompletedGrid,
  post,
  readMedia,
  removeGridMedia,
  stateOf,
  tilePixel,
  waitForTerminal,
} from "../support/grid-test-helpers";

let projectId: string;
let otherProjectId: string;

const pinboard = (forProject: string, body?: unknown, raw?: string) =>
  pinboardRoute(post(`http://localhost:3000/api/projects/${forProject}/pinboard-grid`, body, raw), {
    params: Promise.resolve({ projectId: forProject }),
  });

async function gridIdsOf(ids: string[]): Promise<string[]> {
  const grids = await prisma.gridGeneration.findMany({ where: { projectId: { in: ids } }, select: { id: true } });
  return grids.map((grid) => grid.id).sort();
}

async function pinToEnd(body: unknown) {
  const res = await pinboard(projectId, body);
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(201);
  const events = await waitForTerminal(json.gridId);
  return { json, events };
}

describe("Multi-grid pinboard API (task 4.3)", { timeout: 120000 }, () => {
  const stub = useProviderStub();
  const llmRequests = () => stub().requests.filter((r) => r.provider === "openai" || r.provider === "anthropic");
  const imageRequests = () => stub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");

  beforeAll(async () => {
    projectId = (await createProject({ title: "Pinboard Test Project", studioBrand: "PIN TEST" })).id;
    otherProjectId = (await createProject({ title: "Other Pinboard Project", studioBrand: "PIN OTHER" })).id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    await removeGridMedia(await gridIdsOf([projectId, otherProjectId]));
    await prisma.project.deleteMany({ where: { id: { in: [projectId, otherProjectId] } } });
  });

  it("builds a grid from 9 frames of 3 grids (one a branch child) without calling any provider", async () => {
    const gridA = await makeCompletedGrid(projectId, { userPrompt: "Grid A: harbour at night" });
    const gridB = await makeCompletedGrid(projectId, { userPrompt: "Grid B: lamp room" });
    const branchRes = await branchRoute(post(`http://localhost:3000/api/grids/${gridA.id}/frames/2/branch`, {}), {
      params: Promise.resolve({ gridId: gridA.id, frameIndex: "2" }),
    });
    const branchJson = await branchRes.json();
    expect(branchRes.status, JSON.stringify(branchJson)).toBe(201);
    await waitForTerminal(branchJson.gridId);
    const gridC = (await getGridById(branchJson.gridId))!;
    const sourcesBefore = await Promise.all([gridA, gridB, gridC].map((grid) => stateOf(grid.id)));

    const picks = [
      gridB.frames[8], gridA.frames[0], gridC.frames[3],
      gridA.frames[4], gridC.frames[4], gridB.frames[1],
      gridC.frames[8], gridA.frames[6], gridB.frames[2],
    ];
    stub().requests.length = 0;
    const { json, events } = await pinToEnd({ sourceFrameIds: picks.map((frame) => frame.id), title: "  Best of the storm  " });

    expect(stub().requests).toHaveLength(0);
    expect(json).toMatchObject({
      success: true,
      status: "generating",
      streamUrl: `/api/grids/${json.gridId}/stream`,
      title: "Best of the storm",
      aspectRatio: "16:9",
      filledSlots: [],
    });
    expect(json.meta).toBeUndefined();
    expect(json.pinned).toEqual(
      picks.map((frame, idx) => ({ slot: idx + 1, sourceFrameId: frame.id, sourceGridId: frame.gridId, resized: false }))
    );
    expect(events[0].type).toBe("plan_ready");
    expect(events.filter((event) => event.type === "tile_completed")).toHaveLength(9);
    expect(events.at(-1)?.type).toBe("grid_completed");

    const grid = (await getGridById(json.gridId))!;
    expect(grid.status).toBe("completed");
    expect(grid.userPrompt).toBe("Best of the storm");
    expect(grid.parentGridId).toBeNull();
    expect(grid.referenceImageUrl).toBeNull();
    expect(grid.globalStyleJson).toBe(gridB.globalStyleJson);
    expect(grid.frames).toHaveLength(9);
    for (const [idx, frame] of grid.frames.entries()) {
      const source = picks[idx];
      expect(frame.id).not.toBe(source.id);
      expect(frame.imageUrl).toBe(`/media/grids/${grid.id}/frame_${idx + 1}.webp`);
      expect((await readMedia(frame.imageUrl)).equals(await readMedia(source.imageUrl))).toBe(true);
      expect(frame).toMatchObject({
        frameIndex: idx + 1,
        gridCoordinate: `row_${Math.floor(idx / 3) + 1}_col_${(idx % 3) + 1}`,
        isAnchorReference: false,
        approvalStatus: "pending",
        version: 1,
        previousImageUrl: null,
        shotType: source.shotType,
        lensAndCamera: source.lensAndCamera,
        focalLengthMm: source.focalLengthMm,
        aperture: source.aperture,
        cameraAzimuthDeg: source.cameraAzimuthDeg,
        cameraElevationDeg: source.cameraElevationDeg,
        seed: source.seed,
        safeZoneNotes: source.safeZoneNotes,
        animaticMotionCue: source.animaticMotionCue,
        videoHandoffTags: source.videoHandoffTags,
        directorNote: source.directorNote,
        generationPrompt: source.generationPrompt,
      });
    }
    // A stitched contact sheet exists
    const sheet = await sharp(await readMedia(grid.compositeGridUrl!)).metadata();
    expect(sheet.format).toBe("webp");
    expect(sheet.width).toBeGreaterThan(3 * 1280);

    // The new grid is an ordinary grid: reorder, regenerate and inpaint work, and never touch the sources
    const reorder = await reorderRoute(post(`http://localhost:3000/api/grids/${grid.id}/reorder`, { fromIndex: 1, toIndex: 2 }), {
      params: Promise.resolve({ gridId: grid.id }),
    });
    expect(reorder.status).toBe(200);
    const regen = await regenerateRoute(post(`http://localhost:3000/api/grids/${grid.id}/frames/5/regenerate`, { seed: 5 }), {
      params: Promise.resolve({ gridId: grid.id, frameIndex: "5" }),
    });
    expect(regen.status, JSON.stringify(await regen.clone().json())).toBe(200);
    const mask = await sharp({ create: { width: 64, height: 36, channels: 3, background: "#ffffff" } }).png().toBuffer();
    const inpaint = await inpaintRoute(
      post(`http://localhost:3000/api/grids/${grid.id}/frames/9/inpaint`, {
        maskDataUrl: `data:image/png;base64,${mask.toString("base64")}`,
        editPrompt: "fog",
      }),
      { params: Promise.resolve({ gridId: grid.id, frameIndex: "9" }) }
    );
    expect(inpaint.status, JSON.stringify(await inpaint.clone().json())).toBe(200);
    const after = await Promise.all([gridA, gridB, gridC].map((source) => stateOf(source.id)));
    expect(after).toEqual(sourcesBefore);
  });

  it("plans and renders the open slots around 4 pinned frames, and around a single one", async () => {
    const gridA = await makeCompletedGrid(projectId, { userPrompt: "Grid A: cliff path" });
    const gridB = await makeCompletedGrid(projectId, { userPrompt: "Grid B: boat shed" });
    const picks = [gridA.frames[2], gridB.frames[5], gridA.frames[7], gridB.frames[0]];
    stub().requests.length = 0;
    const { json, events } = await pinToEnd({ sourceFrameIds: picks.map((frame) => frame.id) });

    expect(json.title).toBe("Best-Of Pinboard (4 frames)");
    expect(json.filledSlots).toEqual([5, 6, 7, 8, 9]);
    expect(json.meta.provider).toBe("openai");
    expect(events.filter((event) => event.type === "tile_completed")).toHaveLength(9);
    expect(events.at(-1)?.type).toBe("grid_completed");

    expect(llmRequests()).toHaveLength(1);
    const message = llmRequests()[0].userMessage ?? "";
    expect(message).toContain("*** SPECIAL MODE: PINBOARD BEST-OF GRID ***");
    expect(message).toContain("Pinned frames: 4.");
    for (const [idx, frame] of picks.entries()) {
      expect(message).toContain(`- Frame ${idx + 1} (fixed): ${frame.shotType}`);
      expect(message).toContain(frame.generationPrompt);
    }
    expect(message).toContain('"Grid A: cliff path"');
    expect(message).toContain('"Grid B: boat shed"');
    expect(message).toContain("Frames 5, 6, 7, 8, 9 are new shots");
    expect(llmRequests()[0].userImage).toMatchObject({ kind: "data", mediaType: "image/jpeg" });
    expect(imageRequests()).toHaveLength(5);

    const grid = (await getGridById(json.gridId))!;
    expect(grid.status).toBe("completed");
    expect(JSON.parse(grid.globalStyleJson).subject_dna).toContain("Unified pinboard subject");
    for (const [idx, frame] of grid.frames.entries()) {
      if (idx < 4) {
        expect((await readMedia(frame.imageUrl)).equals(await readMedia(picks[idx].imageUrl))).toBe(true);
        expect(frame.generationPrompt).toBe(picks[idx].generationPrompt);
      } else {
        expect(frame.generationPrompt).toContain(`Pinboard fill frame ${idx + 1}`);
        expect(frame.isAnchorReference).toBe(false);
        const meta = await sharp(await readMedia(frame.imageUrl)).metadata();
        expect([meta.width, meta.height, meta.format]).toEqual([1280, 720, "webp"]);
      }
    }

    // One pick: 8 open slots
    stub().requests.length = 0;
    const single = await pinToEnd({ sourceFrameIds: [gridB.frames[4].id] });
    expect(single.json.title).toBe("Best-Of Pinboard (1 frame)");
    expect(single.json.filledSlots).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(imageRequests()).toHaveLength(8);
    expect(single.events.at(-1)?.type).toBe("grid_completed");
  });

  it("fits pictures of another aspect ratio, takes an aspectRatio from the body, and inherits only a shared LUT", async () => {
    const wide = await makeCompletedGrid(projectId, { colorLut: "noir_monochrome" });
    const square = await makeCompletedGrid(projectId, { aspectRatio: "1:1", colorLut: "noir_monochrome" });
    const natural = await makeCompletedGrid(projectId);
    const nine = (grid: typeof wide) => grid.frames.map((frame) => frame.id);

    // Mixed sizes: the first pick's grid sets the target; the square pictures are cover-fitted
    const mixedIds = [...nine(wide).slice(0, 5), ...nine(square).slice(0, 4)];
    const mixed = await pinToEnd({ sourceFrameIds: mixedIds });
    expect(mixed.json.aspectRatio).toBe("16:9");
    expect(mixed.json.pinned.map((pin: { resized: boolean }) => pin.resized)).toEqual([
      false, false, false, false, false, true, true, true, true,
    ]);
    const mixedGrid = (await getGridById(mixed.json.gridId))!;
    expect(mixedGrid.colorLut).toBe("noir_monochrome");
    for (const frame of mixedGrid.frames) {
      const meta = await sharp(await readMedia(frame.imageUrl)).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([1280, 720, "webp"]);
      expect([frame.width, frame.height]).toEqual([1280, 720]);
    }
    expect(distance(await tilePixel(mixedGrid.frames[5].imageUrl), await tilePixel(square.frames[0].imageUrl))).toBeLessThan(6);

    // aspectRatio from the body: every 16:9 picture is fitted to 9:16
    const tall = await pinToEnd({ sourceFrameIds: nine(wide), aspectRatio: "9:16" });
    expect(tall.json.aspectRatio).toBe("9:16");
    expect(tall.json.pinned.every((pin: { resized: boolean }) => pin.resized)).toBe(true);
    const tallGrid = (await getGridById(tall.json.gridId))!;
    expect(tallGrid.aspectRatio).toBe("9:16");
    const tallMeta = await sharp(await readMedia(tallGrid.frames[0].imageUrl)).metadata();
    expect([tallMeta.width, tallMeta.height]).toEqual([720, 1280]);

    // Sources with different LUTs: the new grid is Natural
    const lutMix = await pinToEnd({ sourceFrameIds: [...nine(wide).slice(0, 4), ...nine(natural).slice(0, 5)] });
    expect((await getGridById(lutMix.json.gridId))!.colorLut).toBe("Natural");
  });

  it("refuses bad requests and creates nothing", async () => {
    const grid = await makeCompletedGrid(projectId);
    const foreign = await makeCompletedGrid(otherProjectId);
    const ids = grid.frames.map((frame) => frame.id);
    const before = await gridIdsOf([projectId, otherProjectId]);
    stub().requests.length = 0;

    const badBodies: unknown[] = [
      {},
      { sourceFrameIds: [] },
      { sourceFrameIds: [...ids, foreign.frames[0].id] },
      { sourceFrameIds: [ids[0], ids[0]] },
      { sourceFrameIds: [ids[0], 7] },
      { sourceFrameIds: [""] },
      { sourceFrameIds: ["x".repeat(65)] },
      { sourceFrameIds: "all" },
      { sourceFrameIds: ids, title: "t".repeat(121) },
      { sourceFrameIds: ids, title: "   " },
      { sourceFrameIds: ids, aspectRatio: "4:3" },
      { sourceFrameIds: ids, colour: "red" },
      null,
    ];
    for (const body of badBodies) {
      const res = await pinboard(projectId, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await pinboard(projectId, undefined, "{nope")).status).toBe(400);

    // Unknown project; unknown frame and a frame of another project get the same answer
    expect((await pinboard("no-such-project", { sourceFrameIds: ids })).status).toBe(404);
    const unknownFrame = await pinboard(projectId, { sourceFrameIds: [ids[0], "no-such-frame"] });
    expect(unknownFrame.status).toBe(404);
    expect((await unknownFrame.json()).error).toBe(`Frame "no-such-frame" not found in project "${projectId}"`);
    const foreignFrame = await pinboard(projectId, { sourceFrameIds: [ids[0], foreign.frames[0].id] });
    expect(foreignFrame.status).toBe(404);
    expect((await foreignFrame.json()).error).toBe(
      `Frame "${foreign.frames[0].id}" not found in project "${projectId}"`
    );

    expect(await gridIdsOf([projectId, otherProjectId])).toEqual(before);
    expect(stub().requests).toHaveLength(0);
  });

  it("refuses frames of a grid that is generating or failed, and a failing director leaves nothing behind", async () => {
    const good = await makeCompletedGrid(projectId);

    stub().delay({ provider: "fal", ms: 600, times: 9 });
    const slowRes = await generateRoute(post("http://localhost:3000/api/grids/generate", { projectId, userPrompt: "Slow" }));
    const slowId = (await slowRes.json()).gridId;
    // Its anchor-free frames have no picture yet; ask while it generates
    const slowFrames = await frameRows(slowId);
    const busy = await pinboard(projectId, { sourceFrameIds: [good.frames[0].id, slowFrames[0].id] });
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toMatch(/generating/);
    await waitForTerminal(slowId);

    stub().fail({ provider: "fal", times: Infinity });
    stub().fail({ provider: "replicate", times: Infinity });
    const failedRes = await generateRoute(post("http://localhost:3000/api/grids/generate", { projectId, userPrompt: "Fails" }));
    const failedId = (await failedRes.json()).gridId;
    await waitForTerminal(failedId);
    const failedFrames = await frameRows(failedId);
    const failed = await pinboard(projectId, { sourceFrameIds: [failedFrames[0].id] });
    expect(failed.status).toBe(409);
    expect((await failed.json()).error).toMatch(/failed/);

    stub().reset();
    const { resetCircuitBreaker } = await import("@/lib/ai/providers/registry");
    resetCircuitBreaker();
    const before = await gridIdsOf([projectId]);
    stub().fail({ provider: "openai", times: Infinity });
    stub().fail({ provider: "anthropic", times: Infinity });
    const noPlan = await pinboard(projectId, { sourceFrameIds: [good.frames[0].id, good.frames[1].id] });
    expect(noPlan.status).toBe(502);
    expect((await noPlan.json()).error).toMatch(/Grid Director pinboard planning failed/);
    expect(imageRequests()).toHaveLength(0);
    expect(await gridIdsOf([projectId])).toEqual(before);
  });

  it("ends with grid_failed and keeps the pinned tiles when a fill tile fails at the image provider", async () => {
    const good = await makeCompletedGrid(projectId);
    stub().fail({ provider: "fal", bodyIncludes: "Pinboard fill frame 8", times: Infinity });
    stub().fail({ provider: "replicate", bodyIncludes: "Pinboard fill frame 8", times: Infinity });
    const res = await pinboard(projectId, { sourceFrameIds: good.frames.slice(0, 3).map((frame) => frame.id) });
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(201);
    const events = await waitForTerminal(json.gridId);
    const last = events.at(-1)!;
    expect(last.type).toBe("grid_failed");
    expect(last.type === "grid_failed" && last.failedFrameIndexes).toEqual([8]);
    const grid = (await getGridById(json.gridId))!;
    expect(grid.status).toBe("failed");
    for (const [idx, frame] of grid.frames.slice(0, 3).entries()) {
      expect((await readMedia(frame.imageUrl)).equals(await readMedia(good.frames[idx].imageUrl))).toBe(true);
    }
    expect(grid.frames[7].imageUrl).toBe("");
  });

  it("lists the project's grids newest first with their tiles and branch links", async () => {
    const listProject = (await createProject({ title: "List Project", studioBrand: "LIST" })).id;
    try {
      const empty = await listRoute(new Request(`http://localhost:3000/api/projects/${listProject}/grids`), {
        params: Promise.resolve({ projectId: listProject }),
      });
      expect(await empty.json()).toEqual({ success: true, data: [] });

      const parent = await makeCompletedGrid(listProject, { userPrompt: "List parent" });
      const branchRes = await branchRoute(post(`http://localhost:3000/api/grids/${parent.id}/frames/6/branch`, {}), {
        params: Promise.resolve({ gridId: parent.id, frameIndex: "6" }),
      });
      const childId = (await branchRes.json()).gridId;
      await waitForTerminal(childId);
      const child = (await getGridById(childId))!;

      const res = await listRoute(new Request(`http://localhost:3000/api/projects/${listProject}/grids`), {
        params: Promise.resolve({ projectId: listProject }),
      });
      expect(res.status).toBe(200);
      const { data } = await res.json();
      expect(data.map((grid: { id: string }) => grid.id)).toEqual([child.id, parent.id]);
      expect(data[0]).toEqual({
        id: child.id,
        userPrompt: "List parent",
        status: "completed",
        aspectRatio: "16:9",
        parentGridId: parent.id,
        branchedFromSlot: 6,
        compositeGridUrl: child.compositeGridUrl,
        createdAt: child.createdAt.toISOString(),
        childCount: 0,
        frames: child.frames.map((frame) => ({
          id: frame.id,
          frameIndex: frame.frameIndex,
          imageUrl: frame.imageUrl,
          shotType: frame.shotType,
        })),
      });
      expect(data[1]).toMatchObject({ id: parent.id, parentGridId: null, branchedFromSlot: null, childCount: 1 });

      const missing = await listRoute(new Request("http://localhost:3000/api/projects/nope/grids"), {
        params: Promise.resolve({ projectId: "nope" }),
      });
      expect(missing.status).toBe(404);
    } finally {
      await removeGridMedia(await gridIdsOf([listProject]));
      await prisma.project.deleteMany({ where: { id: listProject } });
    }
  });
});
