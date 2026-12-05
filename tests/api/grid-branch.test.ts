import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import sharp from "sharp";
import { POST as generateRoute } from "@/app/api/grids/generate/route";
import { POST as branchRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/branch/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { POST as inpaintRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/inpaint/route";
import { POST as reorderRoute } from "@/app/api/grids/[gridId]/reorder/route";
import { GET as gridRoute } from "@/app/api/grids/[gridId]/route";
import { prisma, createProject, getGridById } from "@/lib/db";
import { getMediaStore } from "@/lib/storage/media-store";
import { gridStreamManager } from "@/lib/grids";
import { clearProviderEnv, useProviderStub } from "../support/provider-env";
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

const branch = (gridId: string, frameIndex: string | number, body?: unknown, raw?: string) =>
  branchRoute(post(`http://localhost:3000/api/grids/${gridId}/frames/${frameIndex}/branch`, body, raw), {
    params: Promise.resolve({ gridId, frameIndex: String(frameIndex) }),
  });

async function projectGridIds(): Promise<string[]> {
  const grids = await prisma.gridGeneration.findMany({ where: { projectId }, select: { id: true } });
  return grids.map((grid) => grid.id);
}

/** Branches and waits for the child grid to finish; returns the response body and the stream events. */
async function branchToEnd(gridId: string, frameIndex: number, body?: unknown) {
  const res = await branch(gridId, frameIndex, body);
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(201);
  const events = await waitForTerminal(json.gridId);
  return { json, events };
}

describe("Frame branching API (task 4.3)", { timeout: 90000 }, () => {
  const stub = useProviderStub();
  const llmRequests = () => stub().requests.filter((r) => r.provider === "openai" || r.provider === "anthropic");
  const imageRequests = () => stub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");

  beforeAll(async () => {
    const project = await createProject({ title: "Branch Test Project", studioBrand: "BRANCH TEST" });
    projectId = project.id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    await removeGridMedia(await projectGridIds());
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("starts a child grid whose anchor is a byte copy of the source tile and renders 8 new tiles", async () => {
    const parent = await makeCompletedGrid(projectId, { colorLut: "cinematic_teal_orange", aspectRatio: "1:1" });
    const parentBefore = await stateOf(parent.id);
    const source = parentBefore.frames[2];
    const sourceBytes = await readMedia(source.imageUrl);
    stub().requests.length = 0;

    const { json, events } = await branchToEnd(parent.id, 3);
    expect(json).toMatchObject({
      success: true,
      status: "generating",
      streamUrl: `/api/grids/${json.gridId}/stream`,
      parentGridId: parent.id,
      branchedFromSlot: 3,
      sourceFrameId: source.id,
      anchorSlot: 5,
      workflowPreset: "cinematic_default",
      aspectRatio: "1:1",
    });
    expect(json.plan.frames).toHaveLength(9);
    expect(json.meta.provider).toBe("openai");

    // Stream: plan, 9 tiles, composite, completed
    expect(events[0].type).toBe("plan_ready");
    expect(events.filter((event) => event.type === "tile_completed")).toHaveLength(9);
    expect(events.filter((event) => event.type === "tile_started")).toHaveLength(9);
    expect(events.at(-1)?.type).toBe("grid_completed");

    const child = (await getGridById(json.gridId))!;
    expect(child.parentGridId).toBe(parent.id);
    expect(child.branchedFromSlot).toBe(3);
    expect(child.projectId).toBe(projectId);
    expect(child.aspectRatio).toBe("1:1");
    expect(child.colorLut).toBe("cinematic_teal_orange");
    expect(child.workflowPreset).toBe("cinematic_default");
    expect(child.userPrompt).toBe(parent.userPrompt);
    expect(child.status).toBe("completed");
    expect(child.compositeGridUrl).toMatch(new RegExp(`/grids/${child.id}/composite\\.webp$`));
    expect(child.frames).toHaveLength(9);

    // Anchor: the same bytes as the parent tile, under the child's own key, and the child's reference
    const anchor = child.frames[4];
    expect(anchor.isAnchorReference).toBe(true);
    expect(anchor.imageUrl).toBe(`/media/grids/${child.id}/frame_5.webp`);
    expect(child.referenceImageUrl).toBe(anchor.imageUrl);
    expect((await readMedia(anchor.imageUrl)).equals(sourceBytes)).toBe(true);
    expect(anchor.shotType).toBe(source.shotType);
    expect(anchor.generationPrompt).toBe(source.generationPrompt);
    expect(child.frames.filter((frame) => frame.isAnchorReference)).toHaveLength(1);

    // The other 8 are new pictures of the tile size, written for the branch
    for (const frame of child.frames.filter((candidate) => candidate.frameIndex !== 5)) {
      expect(frame.generationPrompt).toContain("Branched ideation from frame 3");
      const meta = await sharp(await readMedia(frame.imageUrl)).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([1024, 1024, "webp"]);
      const twin = parentBefore.frames[frame.frameIndex - 1];
      expect(distance(await tilePixel(frame.imageUrl), await tilePixel(twin.imageUrl))).toBeGreaterThan(8);
    }

    // 8 image calls, one director call that was told about the branch and shown the tile inline
    expect(imageRequests()).toHaveLength(8);
    expect(llmRequests()).toHaveLength(1);
    const message = llmRequests()[0].userMessage ?? "";
    expect(message).toContain("*** SPECIAL MODE: BRANCHED IDEATION ***");
    expect(message).toContain("This grid expands Frame 3");
    expect(message).toContain("Anchor Slot: Frame 5");
    expect(message).toContain(source.shotType);
    expect(message).toContain(source.generationPrompt);
    expect(message).toContain(JSON.parse(parent.globalStyleJson).subject_dna);
    expect(message).toContain(parent.userPrompt);
    expect(llmRequests()[0].userImage).toMatchObject({ kind: "data", mediaType: "image/jpeg", width: 1024, height: 1024 });

    // The parent was only read
    expect(await stateOf(parent.id)).toEqual(parentBefore);

    // GET parent lists the child; GET child names the parent
    const parentJson = await (
      await gridRoute(new Request(`http://localhost:3000/api/grids/${parent.id}`), {
        params: Promise.resolve({ gridId: parent.id }),
      })
    ).json();
    expect(parentJson.data.childGrids.map((grid: { id: string }) => grid.id)).toEqual([child.id]);
    const childJson = await (
      await gridRoute(new Request(`http://localhost:3000/api/grids/${child.id}`), {
        params: Promise.resolve({ gridId: child.id }),
      })
    ).json();
    expect(childJson.data.parentGrid.id).toBe(parent.id);
  });

  it("does not grade the anchor tile a second time, and grades the 8 new tiles", async () => {
    const parent = await makeCompletedGrid(projectId, { colorLut: "noir_monochrome" });
    const { json } = await branchToEnd(parent.id, 2, { anchorSlot: 1 });
    const child = (await getGridById(json.gridId))!;
    expect(child.anchorSlot).toBe(1);
    expect(child.frames[0].isAnchorReference).toBe(true);
    expect((await readMedia(child.frames[0].imageUrl)).equals(await readMedia(parent.frames[1].imageUrl))).toBe(true);
    // Noir monochrome: every rendered tile is grey
    for (const frame of child.frames.slice(1)) {
      const [r, g, b] = await tilePixel(frame.imageUrl);
      expect(Math.max(r, g, b) - Math.min(r, g, b), `slot ${frame.frameIndex}`).toBeLessThanOrEqual(6);
    }
  });

  it("takes a prompt and a preset from the body, and branches a branch", async () => {
    const parent = await makeCompletedGrid(projectId);
    stub().requests.length = 0;
    const first = await branchToEnd(parent.id, 7, {
      userPrompt: "  The keeper's hands on the brass railing  ",
      workflowPreset: "product_commercial",
    });
    const child = (await getGridById(first.json.gridId))!;
    expect(child.userPrompt).toBe("The keeper's hands on the brass railing");
    expect(child.workflowPreset).toBe("product_commercial");
    expect(first.json.workflowPreset).toBe("product_commercial");
    const message = llmRequests()[0].userMessage ?? "";
    expect(message).toContain('User Concept / Prompt: "The keeper\'s hands on the brass railing"');
    expect(message).toContain("Workflow Preset: product_commercial");
    expect(message).toContain(`Concept of the earlier grid: "${parent.userPrompt}"`);

    // Branch of the branch, from a rendered tile and from the child's own anchor tile
    const second = await branchToEnd(child.id, 2);
    const grandchild = (await getGridById(second.json.gridId))!;
    expect(grandchild.parentGridId).toBe(child.id);
    expect(grandchild.status).toBe("completed");
    expect((await readMedia(grandchild.frames[4].imageUrl)).equals(await readMedia(child.frames[1].imageUrl))).toBe(true);
    const third = await branchToEnd(child.id, 5);
    const fromAnchor = (await getGridById(third.json.gridId))!;
    expect((await readMedia(fromAnchor.frames[4].imageUrl)).equals(await readMedia(parent.frames[6].imageUrl))).toBe(true);
    expect((await getGridById(child.id))!.childGrids).toHaveLength(2);
  });

  it("branches the frame that is in the slot now, copies an inpainted tile, and is independent of the parent afterwards", async () => {
    const parent = await makeCompletedGrid(projectId);
    const original = await frameRows(parent.id);

    // After a reorder slot 1 holds the frame that was in slot 9
    const reorder = await reorderRoute(
      post(`http://localhost:3000/api/grids/${parent.id}/reorder`, { fromIndex: 1, toIndex: 9 }),
      { params: Promise.resolve({ gridId: parent.id }) }
    );
    expect(reorder.status).toBe(200);
    const stale = await branch(parent.id, 1, { expectedFrameId: original[0].id });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toMatch(/now holds another frame/);
    const moved = await branchToEnd(parent.id, 1, { expectedFrameId: original[8].id });
    expect(moved.json.sourceFrameId).toBe(original[8].id);
    expect(moved.json.branchedFromSlot).toBe(1);
    const movedChild = (await getGridById(moved.json.gridId))!;
    expect((await readMedia(movedChild.frames[4].imageUrl)).equals(await readMedia(original[8].imageUrl))).toBe(true);

    // An inpainted (lossless) tile is copied as it is
    const mask = await sharp({ create: { width: 64, height: 36, channels: 3, background: "#000000" } })
      .composite([
        { input: await sharp({ create: { width: 20, height: 12, channels: 3, background: "#ffffff" } }).png().toBuffer(), left: 4, top: 4 },
      ])
      .png()
      .toBuffer();
    const inpaint = await inpaintRoute(
      post(`http://localhost:3000/api/grids/${parent.id}/frames/4/inpaint`, {
        maskDataUrl: `data:image/png;base64,${mask.toString("base64")}`,
        editPrompt: "a red signal lamp",
      }),
      { params: Promise.resolve({ gridId: parent.id, frameIndex: "4" }) }
    );
    expect(inpaint.status, JSON.stringify(await inpaint.clone().json())).toBe(200);
    const inpainted = (await frameRows(parent.id))[3];
    const inpaintedBytes = await readMedia(inpainted.imageUrl);
    const fromInpaint = await branchToEnd(parent.id, 4);
    const inpaintChild = (await getGridById(fromInpaint.json.gridId))!;
    expect((await readMedia(inpaintChild.frames[4].imageUrl)).equals(inpaintedBytes)).toBe(true);

    // Regenerating the parent's source tile afterwards does not touch the child
    const regen = await regenerateRoute(
      post(`http://localhost:3000/api/grids/${parent.id}/frames/4/regenerate`, { seed: 77 }),
      { params: Promise.resolve({ gridId: parent.id, frameIndex: "4" }) }
    );
    expect(regen.status).toBe(200);
    expect((await frameRows(parent.id))[3].imageUrl).not.toBe(inpainted.imageUrl);
    expect((await readMedia(inpaintChild.frames[4].imageUrl)).equals(inpaintedBytes)).toBe(true);
    expect((await getGridById(inpaintChild.id))!.frames[4].imageUrl).toBe(inpaintChild.frames[4].imageUrl);

    // The child's anchor shows its reference picture and cannot be regenerated
    const anchorRegen = await regenerateRoute(
      post(`http://localhost:3000/api/grids/${inpaintChild.id}/frames/5/regenerate`, {}),
      { params: Promise.resolve({ gridId: inpaintChild.id, frameIndex: "5" }) }
    );
    expect(anchorRegen.status).toBe(409);
  });

  it("refuses bad requests without creating a grid or calling a provider", async () => {
    const parent = await makeCompletedGrid(projectId);
    const before = await projectGridIds();
    stub().requests.length = 0;

    for (const slot of ["0", "10", "abc", "1.5"]) {
      expect((await branch(parent.id, slot, {})).status, slot).toBe(400);
    }
    const badBodies: unknown[] = [
      { colour: "red" },
      { userPrompt: "x".repeat(2001) },
      { userPrompt: "   " },
      { workflowPreset: "custom" },
      { workflowPreset: "nope" },
      { anchorSlot: 0 },
      { anchorSlot: 10 },
      { anchorSlot: 2.5 },
      { expectedFrameId: "" },
      [],
    ];
    for (const body of badBodies) {
      const res = await branch(parent.id, 3, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await res.json()).error).toMatch(/Invalid branch request/);
    }
    expect((await branch(parent.id, 3, undefined, "{not json")).status).toBe(400);

    const unknown = await branch("no-such-grid", 3, {});
    expect(unknown.status).toBe(404);

    expect(await projectGridIds()).toEqual(before);
    expect(stub().requests).toHaveLength(0);
  });

  it("refuses a parent that is generating or failed", async () => {
    stub().delay({ provider: "fal", ms: 400, times: 9 });
    const res = await generateRoute(
      post("http://localhost:3000/api/grids/generate", { projectId, userPrompt: "Slow grid" })
    );
    const { gridId } = await res.json();
    const busy = await branch(gridId, 3, {});
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toMatch(/generating/);
    await waitForTerminal(gridId);

    stub().fail({ provider: "fal", times: Infinity });
    stub().fail({ provider: "replicate", times: Infinity });
    const failedRes = await generateRoute(
      post("http://localhost:3000/api/grids/generate", { projectId, userPrompt: "Failing grid" })
    );
    const failedId = (await failedRes.json()).gridId;
    await waitForTerminal(failedId);
    const failed = await branch(failedId, 3, {});
    expect(failed.status).toBe(409);
    expect((await failed.json()).error).toMatch(/failed/);
  });

  it("answers 502 and creates nothing when both directors fail, and 503 without provider keys", async () => {
    const parent = await makeCompletedGrid(projectId);
    const parentBefore = await stateOf(parent.id);
    const before = await projectGridIds();

    stub().requests.length = 0;
    stub().fail({ provider: "openai", times: Infinity });
    stub().fail({ provider: "anthropic", times: Infinity });
    const failed = await branch(parent.id, 3, {});
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toMatch(/Grid Director branch planning failed/);
    expect(imageRequests()).toHaveLength(0);
    expect(await projectGridIds()).toEqual(before);

    clearProviderEnv();
    const unconfigured = await branch(parent.id, 3, {});
    expect(unconfigured.status).toBe(503);
    expect(await projectGridIds()).toEqual(before);
    expect(await stateOf(parent.id)).toEqual(parentBefore);
  });

  it("removes the child grid and its files when storing the anchor tile fails", async () => {
    const parent = await makeCompletedGrid(projectId);
    const before = await projectGridIds();
    const { branchGridFromFrame } = await import("@/lib/grids");
    const real = getMediaStore();
    const saved: string[] = [];
    const failingStore = {
      save: async (key: string) => {
        saved.push(key);
        throw new Error("disk full");
      },
      get: real.get.bind(real),
      delete: real.delete.bind(real),
      exists: real.exists.bind(real),
    } as unknown as ReturnType<typeof getMediaStore>;
    await expect(
      branchGridFromFrame(parent.id, 3, { anchorSlot: 5 }, { mediaStore: failingStore })
    ).rejects.toThrow("disk full");
    expect(saved).toHaveLength(1);
    expect(await projectGridIds()).toEqual(before);
  });

  it("sends a stored /media reference picture to the director as an inline JPEG (generate route)", async () => {
    const parent = await makeCompletedGrid(projectId);
    stub().requests.length = 0;
    const res = await generateRoute(
      post("http://localhost:3000/api/grids/generate", {
        projectId,
        userPrompt: "Same scene at dawn",
        referenceImageUrl: parent.frames[0].imageUrl,
      })
    );
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(201);
    await waitForTerminal(json.gridId);
    expect(llmRequests()).toHaveLength(1);
    expect(llmRequests()[0].userImage).toMatchObject({ kind: "data", mediaType: "image/jpeg", width: 1024, height: 576 });

    // A stored reference that does not exist is refused with 422 and the grid is marked failed
    const missing = await generateRoute(
      post("http://localhost:3000/api/grids/generate", {
        projectId,
        userPrompt: "Missing reference",
        referenceImageUrl: "/media/grids/none/frame_1.webp",
      })
    );
    expect(missing.status).toBe(422);
  });
});
