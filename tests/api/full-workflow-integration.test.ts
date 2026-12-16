import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { POST as generateRoute } from "@/app/api/grids/generate/route";
import { POST as reorderRoute } from "@/app/api/grids/[gridId]/reorder/route";
import { POST as restoreRoute } from "@/app/api/grids/[gridId]/history/[actionId]/restore/route";
import { POST as regenerateRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/regenerate/route";
import { POST as inpaintRoute } from "@/app/api/grids/[gridId]/frames/[frameIndex]/inpaint/route";
import { POST as upscaleRoute } from "@/app/api/frames/[frameId]/upscale/route";
import { POST as depthCutoutRoute } from "@/app/api/frames/[frameId]/depth-and-cutout/route";
import { POST as createSequenceRoute } from "@/app/api/videos/sequence/route";
import { GET as readSequenceRoute } from "@/app/api/videos/sequence/[sequenceId]/route";
import { POST as exportPdfRoute } from "@/app/api/grids/[gridId]/export/pdf/route";
import { POST as exportAnimaticRoute } from "@/app/api/grids/[gridId]/export/animatic/route";
import { GET as exportNleRoute } from "@/app/api/grids/[gridId]/export/nle/route";
import { POST as createShareRoute } from "@/app/api/grids/[gridId]/share/route";
import { POST as createStudioSessionRoute } from "@/app/api/studio/session/route";
import { GET as getReviewRoute } from "@/app/api/review/[token]/route";
import { POST as createCommentRoute } from "@/app/api/frames/[frameId]/comments/route";
import { PATCH as patchApprovalRoute } from "@/app/api/frames/[frameId]/approval/route";
import { MASK_STROKE_RGB } from "@/components/inpaint/mask-stroke";
import { createProject, getGridById, prisma } from "@/lib/db";
import { gridStreamManager } from "@/lib/grids";
import { readGrey16 } from "@/lib/media/derived-images";
import { probeVideo } from "@/lib/media/video-clip";
import { useProviderStub } from "../support/provider-env";
import {
  MEDIA_ROOT,
  fileOf,
  frameRows,
  post,
  readMedia,
  removeGridMedia,
  waitForTerminal,
} from "../support/grid-test-helpers";

const ALL_SEVEN_PRESETS = [
  "cinematic_default",
  "youtube_thumbnail",
  "narrative_storyboard",
  "product_commercial",
  "anime_animation",
  "game_environment",
  "architectural_viz",
] as const;

let projectId: string;
const createdFrameIds = new Set<string>();
const createdSequenceIds = new Set<string>();

async function makeAlphaRectMask(
  rect: { left: number; top: number; width: number; height: number },
  width: number,
  height: number
): Promise<string> {
  const data = Buffer.alloc(width * height * 4);
  for (let y = rect.top; y < rect.top + rect.height; y++) {
    for (let x = rect.left; x < rect.left + rect.width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = MASK_STROKE_RGB[0];
      data[idx + 1] = MASK_STROKE_RGB[1];
      data[idx + 2] = MASK_STROKE_RGB[2];
      data[idx + 3] = 255;
    }
  }
  const png = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

async function pollSequenceUntilTerminal(sequenceId: string, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await readSequenceRoute(new Request(`http://localhost:3000/api/videos/sequence/${sequenceId}`), {
      params: Promise.resolve({ sequenceId }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    if (json.sequence.status !== "generating") {
      return json.sequence as Record<string, unknown>;
    }
    if (Date.now() > deadline) {
      throw new Error(`Sequence ${sequenceId} did not finish within ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

describe("Full Studio V2 Integration & 7-Preset SSE Pipeline (Task 10.1)", { timeout: 240000 }, () => {
  useProviderStub();

  beforeAll(async () => {
    const project = await createProject({
      title: "Task 10.1 Full Integration Studio",
      studioBrand: "GRIDFORGE INTEGRATION",
    });
    projectId = project.id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    const grids = await prisma.gridGeneration.findMany({ where: { projectId }, select: { id: true } });
    await removeGridMedia(grids.map((g) => g.id));
    for (const frameId of createdFrameIds) {
      await fs.promises.rm(path.join(MEDIA_ROOT, "upscales", frameId), { recursive: true, force: true });
      await fs.promises.rm(path.join(MEDIA_ROOT, "derived", frameId), { recursive: true, force: true });
    }
    for (const sequenceId of createdSequenceIds) {
      await fs.promises.rm(path.join(MEDIA_ROOT, "sequences", sequenceId), { recursive: true, force: true });
    }
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("executes full SSE generation -> 9 tiles + WebP contact sheet for all 7 built-in presets", async () => {
    for (const preset of ALL_SEVEN_PRESETS) {
      const res = await generateRoute(
        post("http://localhost:3000/api/grids/generate", {
          projectId,
          userPrompt: `Full pipeline verification for preset ${preset}`,
          workflowPreset: preset,
          aspectRatio: "16:9",
          colorLut: "Natural",
        })
      );
      const json = await res.json();
      expect(res.status, `preset ${preset}: ${JSON.stringify(json)}`).toBe(201);

      const events = await waitForTerminal(json.gridId);
      expect(events.some((e) => e.type === "plan_ready")).toBe(true);
      expect(events.filter((e) => e.type === "tile_completed")).toHaveLength(9);
      expect(events.some((e) => e.type === "composite_ready")).toBe(true);
      expect(events.at(-1)?.type).toBe("grid_completed");

      const grid = await getGridById(json.gridId);
      expect(grid).not.toBeNull();
      expect(grid?.status).toBe("completed");
      expect(grid?.workflowPreset).toBe(preset);
      expect(grid?.frames).toHaveLength(9);
      grid?.frames.forEach((frame) => createdFrameIds.add(frame.id));

      expect(grid?.compositeGridUrl).toMatch(/^\/media\/grids\/.+\/composite\.webp$/);
      const compositeBytes = await readMedia(grid!.compositeGridUrl!);
      const compositeMeta = await sharp(compositeBytes).metadata();
      expect(compositeMeta.format).toBe("webp");
      expect(compositeMeta.width).toBeGreaterThan(1000);
    }
  });

  it("chains all 10 Studio V2 workflows end-to-end on a single grid", async () => {
    // 1. Progressive SSE generation
    const genRes = await generateRoute(
      post("http://localhost:3000/api/grids/generate", {
        projectId,
        userPrompt: "Detached storm lighthouse keeper with brass lantern in coastal fog",
        workflowPreset: "cinematic_default",
        aspectRatio: "16:9",
        colorLut: "Natural",
      })
    );
    expect(genRes.status).toBe(201);
    const { gridId } = (await genRes.json()) as { gridId: string };
    const terminalEvents = await waitForTerminal(gridId);
    expect(terminalEvents.at(-1)?.type).toBe("grid_completed");

    const initialGrid = (await getGridById(gridId))!;
    initialGrid.frames.forEach((f) => createdFrameIds.add(f.id));
    const originalFrameIds = initialGrid.frames.map((f) => f.id);

    // 2. Reorder + non-destructive restore
    const reorderRes = await reorderRoute(
      post(`http://localhost:3000/api/grids/${gridId}/reorder`, { fromIndex: 1, toIndex: 5 }),
      { params: Promise.resolve({ gridId }) }
    );
    expect(reorderRes.status).toBe(200);
    const reorderJson = await reorderRes.json();
    const afterSwap = await frameRows(gridId);
    expect(afterSwap[0].id).toBe(originalFrameIds[4]);
    expect(afterSwap[4].id).toBe(originalFrameIds[0]);

    const restoreRes = await restoreRoute(
      post(`http://localhost:3000/api/grids/${gridId}/history/${reorderJson.data.actionId}/restore`),
      { params: Promise.resolve({ gridId, actionId: reorderJson.data.actionId }) }
    );
    expect(restoreRes.status).toBe(200);
    const afterRestore = await frameRows(gridId);
    expect(afterRestore.map((f) => f.id)).toEqual(originalFrameIds);

    // 3. 3D camera rig regeneration on frame 2
    const frame2Before = afterRestore[1];
    const regenRes = await regenerateRoute(
      post(`http://localhost:3000/api/grids/${gridId}/frames/2/regenerate`, {
        cameraAdjustment: "low_angle",
        cameraAzimuthDeg: 35,
        cameraElevationDeg: 20,
        focalLengthMm: 85,
        aperture: "f/1.4",
        seed: 123456,
        expectedFrameId: frame2Before.id,
      }),
      { params: Promise.resolve({ gridId, frameIndex: "2" }) }
    );
    expect(regenRes.status).toBe(200);
    const afterRegen = await frameRows(gridId);
    const frame2After = afterRegen[1];
    expect(frame2After.version).toBe(2);
    expect(frame2After.cameraAzimuthDeg).toBe(35);
    expect(frame2After.cameraElevationDeg).toBe(20);
    expect(frame2After.focalLengthMm).toBe(85);
    expect(frame2After.aperture).toBe("f/1.4");
    expect(frame2After.previousImageUrl).toBe(frame2Before.imageUrl);

    // 4. Brush-masked regional inpainting on frame 3 (unmasked pixels preserved 100%)
    const frame3Before = afterRegen[2];
    const preInpaintPixels = await sharp(await fs.promises.readFile(fileOf(frame3Before.imageUrl)))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const maskRect = { left: 820, top: 180, width: 220, height: 220 };
    const maskDataUrl = await makeAlphaRectMask(maskRect, frame3Before.width, frame3Before.height);

    const inpaintRes = await inpaintRoute(
      post(`http://localhost:3000/api/grids/${gridId}/frames/3/inpaint`, {
        maskDataUrl,
        editPrompt: "Add glowing warm storm beacon flare",
        maskBlurPx: 4,
        expectedFrameId: frame3Before.id,
      }),
      { params: Promise.resolve({ gridId, frameIndex: "3" }) }
    );
    expect(inpaintRes.status).toBe(200);
    const afterInpaint = await frameRows(gridId);
    const frame3After = afterInpaint[2];
    expect(frame3After.version).toBe(2);
    expect(frame3After.previousImageUrl).toBe(frame3Before.imageUrl);

    const postInpaintPixels = await sharp(await fs.promises.readFile(fileOf(frame3After.imageUrl)))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(postInpaintPixels.data.length).toBe(preInpaintPixels.data.length);

    let changedOutsideMask = 0;
    let changedInsideMask = 0;
    for (let i = 0; i < preInpaintPixels.data.length / 3; i++) {
      const at = i * 3;
      const differs =
        preInpaintPixels.data[at] !== postInpaintPixels.data[at] ||
        preInpaintPixels.data[at + 1] !== postInpaintPixels.data[at + 1] ||
        preInpaintPixels.data[at + 2] !== postInpaintPixels.data[at + 2];
      if (!differs) continue;
      const x = i % frame3Before.width;
      const y = Math.floor(i / frame3Before.width);
      const inRect =
        x >= maskRect.left &&
        x < maskRect.left + maskRect.width &&
        y >= maskRect.top &&
        y < maskRect.top + maskRect.height;
      if (inRect) changedInsideMask += 1;
      else changedOutsideMask += 1;
    }
    expect(changedOutsideMask).toBe(0);
    expect(changedInsideMask).toBeGreaterThan(0);

    // 5. Selective 4K upscaling on frame 4
    const frame4 = afterInpaint[3];
    const upscaleRes = await upscaleRoute(
      post(`http://localhost:3000/api/frames/${frame4.id}/upscale`, {
        resolutionTier: "4K",
        format: "png",
        faceEnhance: true,
      }),
      { params: Promise.resolve({ frameId: frame4.id }) }
    );
    const upscaleJson = await upscaleRes.json();
    expect(upscaleRes.status, JSON.stringify(upscaleJson)).toBe(201);
    expect(upscaleJson.upscale.width).toBe(3840);
    const upscaledMeta = await sharp(await readMedia(upscaleJson.upscale.imageUrl)).metadata();
    expect(upscaledMeta.format).toBe("png");
    expect(upscaledMeta.width).toBe(3840);

    // 6. Monocular 16-bit depth map & transparent RGBA cutout on frame 4
    const derivedRes = await depthCutoutRoute(
      post(`http://localhost:3000/api/frames/${frame4.id}/depth-and-cutout`, {
        outputs: ["depth", "cutout"],
      }),
      { params: Promise.resolve({ frameId: frame4.id }) }
    );
    const derivedJson = await derivedRes.json();
    expect(derivedRes.status, JSON.stringify(derivedJson)).toBe(201);
    const depthBytes = await readMedia(derivedJson.depth.url);
    const grey16 = await readGrey16(depthBytes);
    expect(grey16.width).toBe(frame4.width);
    expect(grey16.height).toBe(frame4.height);
    const cutoutMeta = await sharp(await readMedia(derivedJson.cutout.url)).metadata();
    expect(cutoutMeta.format).toBe("png");
    expect(cutoutMeta.channels).toBe(4);

    // 7. Multi-clip video sequence + AI Foley audio
    const seqRes = await createSequenceRoute(
      post("http://localhost:3000/api/videos/sequence", {
        projectId,
        frameIds: [afterInpaint[0].id, afterInpaint[3].id, afterInpaint[4].id, afterInpaint[8].id],
        durationPerClip: 3,
        pacingStyle: "smooth_cinematic",
        generateFoleyAudio: true,
        foleyPrompt: "Ocean storm wind and distant lighthouse foghorn",
      })
    );
    const seqInit = await seqRes.json();
    expect(seqRes.status, JSON.stringify(seqInit)).toBe(202);
    createdSequenceIds.add(seqInit.sequence.id);
    const completedSeq = await pollSequenceUntilTerminal(seqInit.sequence.id);
    expect(completedSeq.status).toBe("completed");
    expect(typeof completedSeq.videoUrl).toBe("string");
    const seqProbe = await probeVideo(await readMedia(String(completedSeq.videoUrl)));
    expect(seqProbe.hasAudio).toBe(true);
    expect(seqProbe.durationSeconds).toBeGreaterThan(0);

    // 8. Studio exports: PDF shot-list, MP4 animatic, CMX 3600 .edl, FCPXML v1.10
    const pdfRes = await exportPdfRoute(
      post(`http://localhost:3000/api/grids/${gridId}/export/pdf`, {
        studioBrand: "GRIDFORGE INTEGRATION",
        projectTitle: "Storm Lighthouse",
      }),
      { params: Promise.resolve({ gridId }) }
    );
    expect(pdfRes.status).toBe(200);
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(Buffer.from(pdfBytes.subarray(0, 5)).toString("ascii")).toBe("%PDF-");
    const pdfDoc = await PDFDocument.load(pdfBytes);
    expect(pdfDoc.getPageCount()).toBe(4);

    const animaticRes = await exportAnimaticRoute(
      post(`http://localhost:3000/api/grids/${gridId}/export/animatic`, {
        frameIndexes: [1, 4, 9],
        durationPerFrame: 1,
      }),
      { params: Promise.resolve({ gridId }) }
    );
    expect(animaticRes.status).toBe(200);
    const animaticProbe = await probeVideo(Buffer.from(await animaticRes.arrayBuffer()));
    expect(animaticProbe).toMatchObject({ fps: 24, frames: 72 });

    const edlRes = await exportNleRoute(
      new Request(`http://localhost:3000/api/grids/${gridId}/export/nle?format=edl`),
      { params: Promise.resolve({ gridId }) }
    );
    expect(edlRes.status).toBe(200);
    expect(await edlRes.text()).toContain("FCM: NON-DROP FRAME");

    const fcpxmlRes = await exportNleRoute(
      new Request(`http://localhost:3000/api/grids/${gridId}/export/nle?format=fcpxml`),
      { params: Promise.resolve({ gridId }) }
    );
    expect(fcpxmlRes.status).toBe(200);
    expect(await fcpxmlRes.text()).toContain('<fcpxml version="1.10">');

    // 9. Client review share link, spatial pin-comments, and frame approval
    const studioSessionRes = await createStudioSessionRoute(
      new Request("http://localhost:3000/api/studio/session", { method: "POST" })
    );
    expect(studioSessionRes.status).toBe(200);
    const studioCookie = (studioSessionRes.headers.get("set-cookie") ?? "").split(";")[0];
    expect(studioCookie).toContain("gf_studio_session=");

    // Share-link management is Studio-only: refused without the session cookie
    const anonymousShareRes = await createShareRoute(
      post(`http://localhost:3000/api/grids/${gridId}/share`, { allowComment: true }),
      { params: Promise.resolve({ gridId }) }
    );
    expect(anonymousShareRes.status).toBe(401);

    const shareRes = await createShareRoute(
      new Request(`http://localhost:3000/api/grids/${gridId}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: studioCookie },
        body: JSON.stringify({ allowComment: true }),
      }),
      { params: Promise.resolve({ gridId }) }
    );
    expect(shareRes.status).toBe(201);
    const shareJson = await shareRes.json();
    const shareToken = shareJson.data.token as string;

    const frame1 = afterInpaint[0];
    const commentRes = await createCommentRoute(
      post(`http://localhost:3000/api/frames/${frame1.id}/comments`, {
        authorName: "Client Director",
        posX: 0.42,
        posY: 0.64,
        body: "Tighten horizon contrast slightly",
        shareToken,
      }),
      { params: Promise.resolve({ frameId: frame1.id }) }
    );
    expect(commentRes.status).toBe(201);

    const approvalRes = await patchApprovalRoute(
      new Request(`http://localhost:3000/api/frames/${frame1.id}/approval`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalStatus: "approved", shareToken }),
      }),
      { params: Promise.resolve({ frameId: frame1.id }) }
    );
    expect(approvalRes.status).toBe(200);

    const reviewRes = await getReviewRoute(new Request(`http://localhost:3000/api/review/${shareToken}`), {
      params: Promise.resolve({ token: shareToken }),
    });
    expect(reviewRes.status).toBe(200);
    const reviewJson = await reviewRes.json();
    expect(reviewJson.data.frames[0].approvalStatus).toBe("approved");
    expect(reviewJson.data.frames[0].comments).toHaveLength(1);
    expect(reviewJson.data.frames[0].comments[0]).toMatchObject({
      authorName: "Client Director",
      posX: 0.42,
      posY: 0.64,
      body: "Tighten horizon contrast slightly",
    });
  });
});
