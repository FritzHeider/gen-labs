import { describe, it, expect } from "vitest";
import sharp from "sharp";
import {
  computeAnimaticSize,
  escapeXml,
  fcpxmlRelativeMediaSrc,
  formatFcpxmlTime,
  formatTimecode24,
  nleFrameClipName,
  quantizeDurationToFrames,
  resolveKenBurnsMotion,
  sanitizeEdlText,
} from "@/lib/grids/animatic-plan";
import {
  AnimaticExportRequestSchema,
  NleExportQuerySchema,
  buildEdlDocument,
  buildFcpxmlDocument,
} from "@/lib/grids/export-animatic";
import { VideoClipError, probeVideo, renderKenBurnsAnimatic } from "@/lib/media/video-clip";
import { exportFileName } from "@/lib/grids/upscale-plan";
import { firstAndLastFrameMeans, makeKenBurnsProbeImage } from "../support/ken-burns-fixture";

function makeWav(durationSeconds: number): Buffer {
  const sampleRate = 8000;
  const samples = Math.max(1, Math.round(sampleRate * durationSeconds));
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 6000), i * 2);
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
  return Buffer.concat([header, data]);
}

describe("Animatic planning, NLE formatters & FFmpeg Ken Burns (task 7.3)", { timeout: 60000 }, () => {
  it("quantizes 24fps frame counts and formats CMX 3600 timecodes and FCPXML rational times", () => {
    expect(quantizeDurationToFrames(0.5)).toBe(12);
    expect(quantizeDurationToFrames(2.5)).toBe(60);
    expect(quantizeDurationToFrames(15)).toBe(360);
    expect(quantizeDurationToFrames(Number.NaN)).toBe(60);

    expect(formatTimecode24(0)).toBe("00:00:00:00");
    expect(formatTimecode24(60)).toBe("00:00:02:12");
    expect(formatTimecode24(540)).toBe("00:00:22:12");
    expect(formatTimecode24(86400)).toBe("01:00:00:00");

    expect(formatFcpxmlTime(0)).toBe("0s");
    expect(formatFcpxmlTime(60)).toBe("6000/2400s");
    expect(formatFcpxmlTime(540)).toBe("54000/2400s");
  });

  it("maps auto motion cues and computes even animatic dimensions", () => {
    expect(resolveKenBurnsMotion("pan_left", "slow push in")).toBe("pan_left");
    expect(resolveKenBurnsMotion("auto", "Slow pull back reveal")).toBe("pull_back");
    expect(resolveKenBurnsMotion("auto", "Track left along facade")).toBe("pan_left");
    expect(resolveKenBurnsMotion("auto", "Whip pan right")).toBe("pan_right");
    expect(resolveKenBurnsMotion("auto", "Crane up above trees")).toBe("tilt_up");
    expect(resolveKenBurnsMotion("auto", "Pedestal down into alley")).toBe("tilt_down");
    expect(resolveKenBurnsMotion("auto", "Locked tripod hold")).toBe("static");
    expect(resolveKenBurnsMotion("auto", "Gentle push forward")).toBe("push_in");

    expect(computeAnimaticSize("16:9", "720p")).toEqual({ width: 1280, height: 720 });
    expect(computeAnimaticSize("16:9", "1080p")).toEqual({ width: 1920, height: 1080 });
    expect(computeAnimaticSize("9:16", "720p")).toEqual({ width: 720, height: 1280 });
    expect(computeAnimaticSize("1:1", "1080p")).toEqual({ width: 1080, height: 1080 });
    expect(computeAnimaticSize("4:3", "720p")).toEqual({ width: 960, height: 720 });

    const ultrawide = computeAnimaticSize("21:9", "720p");
    expect(ultrawide.width % 2).toBe(0);
    expect(ultrawide.height % 2).toBe(0);
    expect(ultrawide.width).toBe(1280);
  });

  it("names NLE clips exactly as the grid ZIP names the files and sanitizes XML and EDL strings", () => {
    // Tile clips carry the ZIP's tile name (planGridZip -> exportFileName), not a name no export writes
    const tileName = nleFrameClipName({
      frameIndex: 1,
      shotType: "Establishing Wide",
      imageUrl: "/media/grids/g1/frame_1.webp",
    });
    expect(tileName).toBe("01_establishing-wide_tile.webp");
    expect(tileName).toBe(exportFileName({ slot: 1, shotType: "Establishing Wide", tier: "tile", ext: "webp" }));

    // The extension follows the stored picture, as in the ZIP: query strings ignored, webp when absent
    expect(
      nleFrameClipName({ frameIndex: 7, shotType: "Über Close-Up", imageUrl: "/media/grids/g1/frame_7.PNG?v=3" })
    ).toBe("07_uber-close-up_tile.png");
    expect(nleFrameClipName({ frameIndex: 2, shotType: "Insert", imageUrl: "/media/grids/g.1/frame_2.jpeg" })).toBe(
      "02_insert_tile.jpeg"
    );
    expect(nleFrameClipName({ frameIndex: 3, shotType: "", imageUrl: "/media/grids/g.1/frame_3" })).toBe(
      "03_frame_tile.webp"
    );

    expect(
      nleFrameClipName(
        {
          frameIndex: 5,
          shotType: "Hero Close Up",
          imageUrl: "/media/grids/g1/frame_5.webp",
        },
        {
          resolutionTier: "4K",
          format: "png",
          faceEnhance: true,
          upscaleConfigJson: "{}",
          createdAt: new Date(),
        }
      )
    ).toBe("05_hero-close-up_4K_face.png");

    // FCPXML media sources are relative to the timeline file, never the filesystem root
    expect(fcpxmlRelativeMediaSrc("01_establishing-wide_tile.webp")).toBe("./01_establishing-wide_tile.webp");
    expect(fcpxmlRelativeMediaSrc("01 wide #1?.webp")).toBe("./01%20wide%20%231%3F.webp");

    expect(escapeXml(`AT&T <"Shot"> '1'\u0000`)).toBe("AT&amp;T &lt;&quot;Shot&quot;&gt; &apos;1&apos;");
    expect(sanitizeEdlText("Line 1\r\nLine\t2\u0007")).toBe("Line 1 Line 2");
  });

  it("validates AnimaticExportRequestSchema and NleExportQuerySchema strictly", () => {
    const def = AnimaticExportRequestSchema.safeParse({});
    expect(def.success).toBe(true);
    if (def.success) {
      expect(def.data.durationPerFrame).toBe(2.5);
      expect(def.data.defaultMotion).toBe("auto");
      expect(def.data.resolution).toBe("720p");
      expect(def.data.generateFoleyAudio).toBe(false);
    }

    expect(AnimaticExportRequestSchema.safeParse({ extraField: true }).success).toBe(false);
    expect(AnimaticExportRequestSchema.safeParse({ durationPerFrame: 0.2 }).success).toBe(false);
    expect(AnimaticExportRequestSchema.safeParse({ durationPerFrame: 20 }).success).toBe(false);
    expect(AnimaticExportRequestSchema.safeParse({ frameIndexes: [1, 1] }).success).toBe(false);
    expect(
      AnimaticExportRequestSchema.safeParse({
        frameOverrides: [{ frameIndex: 2 }, { frameIndex: 2 }],
      }).success
    ).toBe(false);
    expect(
      AnimaticExportRequestSchema.safeParse({
        generateFoleyAudio: true,
        audioUrl: "data:audio/wav;base64,UklGRg==",
      }).success
    ).toBe(false);
    expect(
      AnimaticExportRequestSchema.safeParse({
        audioUrl: "http://127.0.0.1:8080/secret.wav",
      }).success
    ).toBe(false);

    const nleDef = NleExportQuerySchema.safeParse({});
    expect(nleDef.success).toBe(true);
    if (nleDef.success) {
      expect(nleDef.data.format).toBe("edl");
      expect(nleDef.data.durationPerFrame).toBe(2.5);
      expect(nleDef.data.mediaSource).toBe("tiles");
    }

    const nleSubset = NleExportQuerySchema.safeParse({
      format: "fcpxml",
      durationPerFrame: "1.5",
      mediaSource: "best",
      frameIndexes: "1,4,9",
      title: "Act 1",
    });
    expect(nleSubset.success).toBe(true);
    if (nleSubset.success) {
      expect(nleSubset.data.frameIndexes).toEqual([1, 4, 9]);
      expect(nleSubset.data.durationPerFrame).toBe(1.5);
    }

    expect(NleExportQuerySchema.safeParse({ format: "aaf" }).success).toBe(false);
    expect(NleExportQuerySchema.safeParse({ frameIndexes: "1,1" }).success).toBe(false);
    expect(NleExportQuerySchema.safeParse({ frameIndexes: "1,abc" }).success).toBe(false);
    expect(NleExportQuerySchema.safeParse({ unknown: "1" }).success).toBe(false);
  });

  it("renders a 24fps H.264 Ken Burns animatic and muxes WAV audio via FFmpeg", async () => {
    const img1 = await sharp({
      create: { width: 480, height: 270, channels: 3, background: { r: 210, g: 50, b: 40 } },
    })
      .webp()
      .toBuffer();
    const img2 = await sharp({
      create: { width: 640, height: 360, channels: 4, background: { r: 30, g: 140, b: 220, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const silent = await renderKenBurnsAnimatic(
      [
        { imageBytes: img1, frameCount: 24, motion: "push_in" },
        { imageBytes: img2, frameCount: 36, motion: "pan_right" },
      ],
      { width: 320, height: 180 }
    );
    expect(silent).toMatchObject({
      width: 320,
      height: 180,
      fps: 24,
      frames: 60,
      hasAudio: false,
    });
    expect(silent.durationSeconds).toBeCloseTo(2.5, 2);
    expect(silent.bytes.indexOf("moov")).toBeGreaterThan(0);
    expect(silent.bytes.indexOf("moov")).toBeLessThan(silent.bytes.indexOf("mdat"));

    const probedSilent = await probeVideo(silent.bytes);
    expect(probedSilent).toMatchObject({
      width: 320,
      height: 180,
      fps: 24,
      frames: 60,
      hasAudio: false,
    });

    const withAudio = await renderKenBurnsAnimatic(
      [
        { imageBytes: img1, frameCount: 24, motion: "pull_back" },
        { imageBytes: img2, frameCount: 24, motion: "tilt_up" },
      ],
      { width: 320, height: 180, audioBytes: makeWav(0.8) }
    );
    expect(withAudio.hasAudio).toBe(true);
    expect(withAudio.frames).toBe(48);

    const probedAudio = await probeVideo(withAudio.bytes);
    expect(probedAudio.hasAudio).toBe(true);
    expect(probedAudio.frames).toBe(48);

    await expect(
      renderKenBurnsAnimatic([{ imageBytes: img1, frameCount: 24, motion: "static" }], {
        width: 320,
        height: 180,
        audioBytes: img1,
      })
    ).rejects.toBeInstanceOf(VideoClipError);

    await expect(
      renderKenBurnsAnimatic([], { width: 320, height: 180 })
    ).rejects.toBeInstanceOf(VideoClipError);
  });

  it("applies each Ken Burns move to the decoded pixels of the rendered animatic", async () => {
    const probe = await makeKenBurnsProbeImage(640, 360);
    const render = async (motion: Parameters<typeof renderKenBurnsAnimatic>[0][number]["motion"]) => {
      const animatic = await renderKenBurnsAnimatic([{ imageBytes: probe, frameCount: 24, motion }], {
        width: 320,
        height: 180,
      });
      expect(animatic.frames).toBe(24);
      const { first, last } = await firstAndLastFrameMeans(animatic.bytes);
      return { first, last, dr: last.r - first.r, dg: last.g - first.g, db: last.b - first.b };
    };

    // Static hold: the first and the last frame are the same picture, shown whole
    const still = await render("static");
    expect(Math.abs(still.dr)).toBeLessThan(3);
    expect(Math.abs(still.dg)).toBeLessThan(3);
    expect(Math.abs(still.db)).toBeLessThan(3);

    // Zooms: the centre block fills more (push in) or less (pull back) of the frame; no sideways drift
    const pushIn = await render("push_in");
    expect(pushIn.db).toBeGreaterThan(8);
    expect(Math.abs(pushIn.dr)).toBeLessThan(5);
    expect(Math.abs(pushIn.dg)).toBeLessThan(5);
    expect(Math.abs(pushIn.first.b - still.first.b)).toBeLessThan(4);

    const pullBack = await render("pull_back");
    expect(pullBack.db).toBeLessThan(-8);
    expect(Math.abs(pullBack.dr)).toBeLessThan(5);
    expect(Math.abs(pullBack.last.b - still.last.b)).toBeLessThan(4);

    // Pans travel along the red ramp, tilts along the green ramp, each in its own direction
    const panRight = await render("pan_right");
    expect(panRight.dr).toBeGreaterThan(15);
    expect(Math.abs(panRight.dg)).toBeLessThan(5);

    const panLeft = await render("pan_left");
    expect(panLeft.dr).toBeLessThan(-15);
    expect(Math.abs(panLeft.dg)).toBeLessThan(5);

    const tiltDown = await render("tilt_down");
    expect(tiltDown.dg).toBeGreaterThan(15);
    expect(Math.abs(tiltDown.dr)).toBeLessThan(5);

    const tiltUp = await render("tilt_up");
    expect(tiltUp.dg).toBeLessThan(-15);
    expect(Math.abs(tiltUp.dr)).toBeLessThan(5);

    // Each segment of one render keeps its own move: a pan right then a tilt up starts on the left
    // of the first picture and ends at the top of the second
    const twoMoves = await renderKenBurnsAnimatic(
      [
        { imageBytes: probe, frameCount: 12, motion: "pan_right" },
        { imageBytes: probe, frameCount: 12, motion: "tilt_up" },
      ],
      { width: 320, height: 180 }
    );
    const ends = await firstAndLastFrameMeans(twoMoves.bytes);
    expect(Math.abs(ends.first.r - panRight.first.r)).toBeLessThan(4);
    expect(Math.abs(ends.last.g - tiltUp.last.g)).toBeLessThan(4);
    expect(ends.last.g).toBeLessThan(ends.first.g - 8);
  });

  it("builds valid CMX 3600 EDL and escaped FCPXML v1.10 documents", () => {
    const entries = [
      {
        slot: 1,
        clipName: "01_establishing-wide_tile.webp",
        frameCount: 60,
        shotType: "Establishing & Wide",
        focalLengthMm: 24,
        aperture: "f/2.8",
        animaticMotionCue: "Slow push in\nwith mist",
      },
      {
        slot: 2,
        clipName: "02_hero-close_tile.webp",
        frameCount: 60,
        shotType: 'Hero <"Close">',
        focalLengthMm: 85,
        aperture: "f/1.4",
        animaticMotionCue: "Hold steady",
      },
    ];

    const edl = buildEdlDocument({ title: "Storm & Keeper\nReel", entries });
    expect(edl).toContain("TITLE: Storm & Keeper Reel");
    expect(edl).toContain("FCM: NON-DROP FRAME");
    expect(edl).toContain("001  AX       V     C        00:00:00:00 00:00:02:12 00:00:00:00 00:00:02:12");
    expect(edl).toContain("002  AX       V     C        00:00:00:00 00:00:02:12 00:00:02:12 00:00:05:00");
    expect(edl).toContain("* FROM CLIP NAME: 01_establishing-wide_tile.webp");
    expect(edl).toContain("* COMMENT: Shot: Establishing & Wide | Lens: 24mm f/2.8 | Cue: Slow push in with mist");

    const xml = buildFcpxmlDocument({
      eventName: "A&B Studio",
      projectTitle: 'Storm <Keeper> "Cut"',
      gridId: "grid_12345678",
      width: 1920,
      height: 1080,
      entries,
    });
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain("<!DOCTYPE fcpxml>");
    expect(xml).toContain('<fcpxml version="1.10">');
    expect(xml).toContain('frameDuration="100/2400s" width="1920" height="1080"');
    expect(xml).toContain('event name="A&amp;B Studio"');
    expect(xml).toContain('project name="Storm &lt;Keeper&gt; &quot;Cut&quot;"');
    expect(xml).toContain('duration="12000/2400s"');
    expect(xml).toContain('offset="6000/2400s" name="02_hero-close_tile.webp" duration="6000/2400s"');
    expect(xml).toContain('<media-rep kind="original-media" src="./01_establishing-wide_tile.webp"/>');
    expect(xml).toContain('<media-rep kind="original-media" src="./02_hero-close_tile.webp"/>');
    expect(xml).not.toContain("file:///");
    expect(xml).toContain("<note>Shot: Hero &lt;&quot;Close&quot;&gt; | Lens: 85mm f/1.4 | Cue: Hold steady</note>");
  });
});
