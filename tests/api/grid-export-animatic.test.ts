import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import sharp from "sharp";
import { POST as exportAnimaticRoute } from "@/app/api/grids/[gridId]/export/animatic/route";
import { GET as exportNleRoute } from "@/app/api/grids/[gridId]/export/nle/route";
import { GET as zipRoute } from "@/app/api/grids/[gridId]/download-zip/route";
import { prisma, createProject } from "@/lib/db";
import { gridStreamManager } from "@/lib/grids";
import { probeVideo } from "@/lib/media/video-clip";
import { getCircuitBreaker } from "@/lib/ai/providers/registry";
import { useProviderStub } from "../support/provider-env";
import { makeCompletedGrid, post, removeGridMedia, fileOf } from "../support/grid-test-helpers";
import { firstAndLastFrameMeans, makeKenBurnsProbeImage } from "../support/ken-burns-fixture";
import { readZip } from "../support/zip-reader";

let projectId: string;

const callAnimatic = (gridId: string, body?: unknown, raw?: string) =>
  exportAnimaticRoute(post(`http://localhost:3000/api/grids/${gridId}/export/animatic`, body, raw), {
    params: Promise.resolve({ gridId }),
  });

const callNle = (gridId: string, query = "") =>
  exportNleRoute(new Request(`http://localhost:3000/api/grids/${gridId}/export/nle${query}`), {
    params: Promise.resolve({ gridId }),
  });

/** Names of the pictures in the grid's ZIP download for one include mode. */
async function zipPictureNames(gridId: string, include: "tiles" | "best"): Promise<string[]> {
  const res = await zipRoute(
    new Request(`http://localhost:3000/api/grids/${gridId}/download-zip?include=${include}`),
    { params: Promise.resolve({ gridId }) }
  );
  expect(res.status).toBe(200);
  return readZip(Buffer.from(await res.arrayBuffer())).map((entry) => entry.name);
}

function makeWavDataUrl(durationSeconds: number): string {
  const sampleRate = 8000;
  const samples = Math.max(1, Math.round(sampleRate * durationSeconds));
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 330 * i) / sampleRate) * 6000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, data]).toString("base64")}`;
}

describe("Ken Burns Animatic & NLE Timecode Export API (task 7.3)", { timeout: 120000 }, () => {
  const stub = useProviderStub();

  beforeAll(async () => {
    const project = await createProject({
      title: "Animatic & NLE Studio Project",
      studioBrand: "APEX MOTION PICTURES",
    });
    projectId = project.id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
    getCircuitBreaker().reset();
  });

  afterAll(async () => {
    const grids = await prisma.gridGeneration.findMany({ where: { projectId }, select: { id: true } });
    await removeGridMedia(grids.map((g) => g.id));
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("renders a silent 24fps MP4 animatic with default settings and verifies probeVideo metadata", async () => {
    const grid = await makeCompletedGrid(projectId);

    const res = await callAnimatic(grid.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("content-disposition")).toContain(`gridforge_${grid.id.slice(-8)}_animatic.mp4`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-animatic-fps")).toBe("24");
    expect(res.headers.get("x-animatic-frames")).toBe("540");
    expect(res.headers.get("x-animatic-duration-seconds")).toBe("22.5");
    expect(res.headers.get("x-animatic-has-audio")).toBe("false");

    const mp4Bytes = Buffer.from(await res.arrayBuffer());
    const probe = await probeVideo(mp4Bytes);
    expect(probe).toMatchObject({
      width: 1280,
      height: 720,
      fps: 24,
      frames: 540,
      hasAudio: false,
    });
  });

  it("supports subset frameIndexes, per-frame overrides, 1080p resolution, AI Foley, and custom audio", async () => {
    const grid = await makeCompletedGrid(projectId);

    // 1) Subset + per-frame overrides + 1080p + AI Foley via provider stub
    stub().requests.length = 0;
    const foleyRes = await callAnimatic(grid.id, {
      frameIndexes: [9, 1, 5],
      durationPerFrame: 1,
      defaultMotion: "pan_right",
      frameOverrides: [{ frameIndex: 5, durationSeconds: 2, motion: "pull_back" }],
      resolution: "1080p",
      generateFoleyAudio: true,
    });
    expect(foleyRes.status).toBe(200);
    expect(foleyRes.headers.get("x-animatic-frames")).toBe("96"); // (1 + 1 + 2) * 24 = 96
    expect(foleyRes.headers.get("x-animatic-duration-seconds")).toBe("4");
    expect(foleyRes.headers.get("x-animatic-has-audio")).toBe("true");

    const foleyProbe = await probeVideo(Buffer.from(await foleyRes.arrayBuffer()));
    expect(foleyProbe).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 24,
      frames: 96,
      hasAudio: true,
    });
    expect(stub().requests.some((r) => r.method === "POST" && /mmaudio/i.test(r.path))).toBe(true);

    // 2) Custom data:audio/wav track without calling Foley provider
    stub().requests.length = 0;
    const customRes = await callAnimatic(grid.id, {
      frameIndexes: [1, 2],
      durationPerFrame: 1,
      audioUrl: makeWavDataUrl(1.2),
    });
    expect(customRes.status).toBe(200);
    expect(customRes.headers.get("x-animatic-frames")).toBe("48");
    expect(customRes.headers.get("x-animatic-has-audio")).toBe("true");
    const customProbe = await probeVideo(Buffer.from(await customRes.arrayBuffer()));
    expect(customProbe).toMatchObject({ fps: 24, frames: 48, hasAudio: true });
    expect(stub().requests.filter((r) => /mmaudio/i.test(r.path))).toHaveLength(0);
  });

  it("renders the default move, per-frame overrides and auto motion cues into the MP4 pixels", async () => {
    const grid = await makeCompletedGrid(projectId);
    const frame1 = grid.frames.find((frame) => frame.frameIndex === 1)!;
    // A picture whose channel means show pans (red), tilts (green) and zooms (blue)
    await fs.promises.writeFile(fileOf(frame1.imageUrl), await makeKenBurnsProbeImage(640, 360, "webp"));

    const renderFrame1 = async (body: Record<string, unknown>) => {
      const res = await callAnimatic(grid.id, { frameIndexes: [1], durationPerFrame: 1, ...body });
      expect(res.status).toBe(200);
      expect(res.headers.get("x-animatic-frames")).toBe("24");
      const { first, last } = await firstAndLastFrameMeans(Buffer.from(await res.arrayBuffer()));
      return { dr: last.r - first.r, dg: last.g - first.g, db: last.b - first.b };
    };

    // defaultMotion reaches the renderer
    const still = await renderFrame1({ defaultMotion: "static" });
    expect(Math.abs(still.dr)).toBeLessThan(3);
    expect(Math.abs(still.dg)).toBeLessThan(3);
    expect(Math.abs(still.db)).toBeLessThan(3);

    const panRight = await renderFrame1({ defaultMotion: "pan_right" });
    expect(panRight.dr).toBeGreaterThan(15);
    expect(Math.abs(panRight.dg)).toBeLessThan(5);

    // A per-frame override wins over the default
    const tiltOverride = await renderFrame1({
      defaultMotion: "pan_right",
      frameOverrides: [{ frameIndex: 1, motion: "tilt_down" }],
    });
    expect(tiltOverride.dg).toBeGreaterThan(15);
    expect(Math.abs(tiltOverride.dr)).toBeLessThan(5);

    // "auto" follows the frame's motion cue
    await prisma.gridFrame.update({ where: { id: frame1.id }, data: { animaticMotionCue: "Slow pull back reveal" } });
    const autoPullBack = await renderFrame1({ defaultMotion: "auto" });
    expect(autoPullBack.db).toBeLessThan(-8);

    await prisma.gridFrame.update({ where: { id: frame1.id }, data: { animaticMotionCue: "Track left along facade" } });
    const autoPanLeft = await renderFrame1({});
    expect(autoPanLeft.dr).toBeLessThan(-15);
  });

  it("exports CMX 3600 .edl and FCPXML v1.10 timelines with 24fps timecodes and mediaSource=best", async () => {
    const grid = await makeCompletedGrid(projectId);
    const frame1 = grid.frames[0];
    await prisma.upscaledAsset.create({
      data: {
        frameId: frame1.id,
        resolutionTier: "4K",
        format: "png",
        faceEnhance: false,
        width: 3840,
        height: 2160,
        imageUrl: frame1.imageUrl,
        upscaleConfigJson: JSON.stringify({
          renderId: "r-test",
          masterKey: "upscales/master.webp",
          fileKey: "upscales/file.png",
          sourceImageUrl: frame1.imageUrl,
        }),
      },
    });

    const edlRes = await callNle(grid.id, "?format=edl&title=Storm%20Reel");
    expect(edlRes.status).toBe(200);
    expect(edlRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(edlRes.headers.get("content-disposition")).toContain(`gridforge_${grid.id.slice(-8)}_timeline.edl`);
    const edlText = await edlRes.text();
    expect(edlText).toContain("TITLE: Storm Reel");
    expect(edlText).toContain("FCM: NON-DROP FRAME");
    expect(edlText).toContain("001  AX       V     C        00:00:00:00 00:00:02:12 00:00:00:00 00:00:02:12");
    expect(edlText).toContain("009  AX       V     C        00:00:00:00 00:00:02:12 00:00:20:00 00:00:22:12");

    // Every EDL event names a file the tiles ZIP really contains, so the clips relink without renaming
    const edlClipNames = [...edlText.matchAll(/^\* FROM CLIP NAME: (.+)$/gm)].map((match) => match[1]);
    const tileZipNames = await zipPictureNames(grid.id, "tiles");
    expect(edlClipNames).toHaveLength(9);
    expect(edlClipNames[0]).toMatch(/^01_[a-z0-9-]+_tile\.webp$/);
    for (const clipName of edlClipNames) {
      expect(tileZipNames).toContain(clipName);
    }

    const xmlRes = await callNle(
      grid.id,
      "?format=fcpxml&durationPerFrame=2.5&mediaSource=best&frameIndexes=1,5,9"
    );
    expect(xmlRes.status).toBe(200);
    expect(xmlRes.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(xmlRes.headers.get("content-disposition")).toContain(
      `gridforge_${grid.id.slice(-8)}_timeline.fcpxml`
    );
    const xmlText = await xmlRes.text();
    expect(xmlText).toContain('<!DOCTYPE fcpxml>');
    expect(xmlText).toContain('<fcpxml version="1.10">');
    expect(xmlText).toContain('frameDuration="100/2400s" width="1920" height="1080"');
    expect(xmlText).toContain('duration="18000/2400s"'); // 3 * 60 = 180 frames -> 18000/2400s
    expect(xmlText).toContain("_4K.png"); // frame 1 picked best upscale

    // mediaSource=best: every asset is a file of the "best" ZIP (upscale where one exists, else the
    // tile), referenced relative to the timeline file rather than at the filesystem root
    const assetNames = [...xmlText.matchAll(/<asset id="[^"]+" name="([^"]+)"/g)].map((match) => match[1]);
    const assetSources = [...xmlText.matchAll(/<media-rep kind="original-media" src="([^"]+)"\/>/g)].map(
      (match) => match[1]
    );
    const bestZipNames = await zipPictureNames(grid.id, "best");
    expect(assetNames).toHaveLength(3);
    expect(assetNames[0]).toMatch(/^01_[a-z0-9-]+_4K\.png$/);
    expect(assetNames[1]).toMatch(/^05_[a-z0-9-]+_tile\.webp$/);
    expect(assetNames[2]).toMatch(/^09_[a-z0-9-]+_tile\.webp$/);
    for (const assetName of assetNames) {
      expect(bestZipNames).toContain(assetName);
    }
    expect(assetSources).toEqual(assetNames.map((name) => `./${name}`));
    expect(xmlText).not.toContain("file:///");
    expect(xmlText).not.toContain("Frame_");
  });

  it("returns 400, 404, 409, 422, 502, and 503 on invalid requests and error paths", async () => {
    const grid = await makeCompletedGrid(projectId);

    // 400 malformed JSON
    expect((await callAnimatic(grid.id, undefined, "{bad")).status).toBe(400);

    // 400 unknown field & conflicting audio options
    expect((await callAnimatic(grid.id, { unknown: true })).status).toBe(400);
    expect(
      (
        await callAnimatic(grid.id, {
          generateFoleyAudio: true,
          audioUrl: makeWavDataUrl(1),
        })
      ).status
    ).toBe(400);

    // 400 SSRF audioUrl
    expect((await callAnimatic(grid.id, { audioUrl: "http://127.0.0.1/audio.wav" })).status).toBe(400);
    expect((await callAnimatic(grid.id, { audioUrl: "file:///etc/passwd" })).status).toBe(400);

    // 400 invalid NLE query
    expect((await callNle(grid.id, "?format=premiere")).status).toBe(400);
    expect((await callNle(grid.id, "?frameIndexes=1,1")).status).toBe(400);

    // 404 unknown grid
    expect((await callAnimatic("missing-grid-id", {})).status).toBe(404);
    expect((await callNle("missing-grid-id", "?format=edl")).status).toBe(404);

    // 409 generating / failed grid
    const genGrid = await prisma.gridGeneration.create({
      data: {
        projectId,
        userPrompt: "In progress",
        globalStyleJson: "{}",
        status: "generating",
      },
    });
    expect((await callAnimatic(genGrid.id, {})).status).toBe(409);
    expect((await callNle(genGrid.id, "?format=edl")).status).toBe(409);

    // 422 non-audio data URL passed as audioUrl
    const pngBuf = await sharp({
      create: { width: 16, height: 16, channels: 3, background: "#224466" },
    })
      .png()
      .toBuffer();
    const badAudioRes = await callAnimatic(grid.id, {
      frameIndexes: [1],
      audioUrl: `data:image/png;base64,${pngBuf.toString("base64")}`,
    });
    expect(badAudioRes.status).toBe(422);

    // 503 when generateFoleyAudio: true and no provider keys are configured
    const savedFalKey = process.env.FAL_KEY;
    const savedRepToken = process.env.REPLICATE_API_TOKEN;
    delete process.env.FAL_KEY;
    delete process.env.REPLICATE_API_TOKEN;
    try {
      const noKeysRes = await callAnimatic(grid.id, {
        frameIndexes: [1],
        generateFoleyAudio: true,
      });
      expect(noKeysRes.status).toBe(503);
    } finally {
      if (savedFalKey !== undefined) process.env.FAL_KEY = savedFalKey;
      if (savedRepToken !== undefined) process.env.REPLICATE_API_TOKEN = savedRepToken;
    }

    // 502 when both Foley providers fail
    stub().fail({ provider: "fal", status: 500, times: 1 });
    stub().fail({ provider: "replicate", status: 500, times: 1 });
    const foleyDownRes = await callAnimatic(grid.id, {
      frameIndexes: [1],
      durationPerFrame: 1,
      generateFoleyAudio: true,
    });
    expect(foleyDownRes.status).toBe(502);

    // 422 missing tile file on disk
    await fs.promises.unlink(fileOf(grid.frames[0].imageUrl));
    const missingTileRes = await callAnimatic(grid.id, { frameIndexes: [1] });
    expect(missingTileRes.status).toBe(422);
  });
});
