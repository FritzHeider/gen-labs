import { describe, it, expect, beforeAll } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import sharp from "sharp";
import { VideoClipError, extractFrame, probeVideo, stitchSequenceClips } from "@/lib/media/video-clip";
import { isSequenceStale, sequenceRequestKey } from "@/lib/videos/motion-plan";

async function makeSolidClip(options: {
  seconds: number;
  fps: number;
  width: number;
  height: number;
  startColour: string;
  endColour: string;
}): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "seq-clip-test-"));
  try {
    const half = String(options.seconds / 2);
    const size = { width: options.width, height: options.height, channels: 3 as const };
    await sharp({ create: { ...size, background: options.startColour } }).png().toFile(path.join(dir, "a.png"));
    await sharp({ create: { ...size, background: options.endColour } }).png().toFile(path.join(dir, "b.png"));
    const rate = String(options.fps);
    const args = [
      "-y",
      "-framerate", rate, "-loop", "1", "-t", half, "-i", path.join(dir, "a.png"),
      "-framerate", rate, "-loop", "1", "-t", half, "-i", path.join(dir, "b.png"),
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]",
      "-map", "[v]", "-r", rate, "-pix_fmt", "yuv420p", "-c:v", "libx264", path.join(dir, "out.mp4"),
    ];
    await new Promise<void>((resolve, reject) =>
      execFile(ffmpegInstaller.path, args, (error) => (error ? reject(error) : resolve()))
    );
    return await readFile(path.join(dir, "out.mp4"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeWav(durationSeconds: number): Buffer {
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
  return Buffer.concat([header, data]);
}

async function meanRgb(bytes: Buffer): Promise<number[]> {
  return (await sharp(bytes).stats()).channels.slice(0, 3).map((channel) => Math.round(channel.mean));
}

describe("Sequence stitching & helpers (task 6.2)", { timeout: 60000 }, () => {
  let clipRedToGreen: Buffer;
  let clipGreenToBlueMixed: Buffer;

  beforeAll(async () => {
    clipRedToGreen = await makeSolidClip({
      seconds: 2,
      fps: 24,
      width: 320,
      height: 180,
      startColour: "#e01010",
      endColour: "#10e010",
    });
    // Different resolution and fps to verify normalization before concat
    clipGreenToBlueMixed = await makeSolidClip({
      seconds: 3,
      fps: 12,
      width: 640,
      height: 360,
      startColour: "#10e010",
      endColour: "#1010e0",
    });
  });

  it("concatenates mixed-dimension clips silently into a 24 fps H.264 MP4 with faststart", async () => {
    const stitched = await stitchSequenceClips([clipRedToGreen, clipGreenToBlueMixed]);
    expect(stitched).toMatchObject({
      width: 320,
      height: 180,
      fps: 24,
      hasAudio: false,
    });
    expect(stitched.durationSeconds).toBeCloseTo(5, 1);

    const probe = await probeVideo(stitched.bytes);
    expect(probe).toMatchObject({
      width: 320,
      height: 180,
      fps: 24,
      hasAudio: false,
    });
    expect(probe.durationSeconds).toBeCloseTo(5, 1);
    expect(stitched.bytes.indexOf("moov")).toBeGreaterThan(0);
    expect(stitched.bytes.indexOf("moov")).toBeLessThan(stitched.bytes.indexOf("mdat"));

    const first = await meanRgb(await extractFrame(stitched.bytes, "first"));
    const last = await meanRgb(await extractFrame(stitched.bytes, "last"));
    expect(first[0]).toBeGreaterThan(180);
    expect(first[2]).toBeLessThan(60);
    expect(last[2]).toBeGreaterThan(180);
    expect(last[0]).toBeLessThan(60);
  });

  it("muxes shorter Foley WAV audio padded to exact sequence duration", async () => {
    const shortWav = makeWav(1.5);
    const stitched = await stitchSequenceClips([clipRedToGreen, clipGreenToBlueMixed], {
      foleyAudioBytes: shortWav,
    });
    expect(stitched.hasAudio).toBe(true);
    expect(stitched.durationSeconds).toBeCloseTo(5, 1);

    const probe = await probeVideo(stitched.bytes);
    expect(probe.hasAudio).toBe(true);
    expect(probe.durationSeconds).toBeCloseTo(5, 1);
  });

  it("muxes longer Foley WAV audio trimmed to exact sequence duration", async () => {
    const longWav = makeWav(9);
    const stitched = await stitchSequenceClips([clipRedToGreen, clipGreenToBlueMixed], {
      foleyAudioBytes: longWav,
    });
    expect(stitched.hasAudio).toBe(true);
    expect(stitched.durationSeconds).toBeCloseTo(5, 1);

    const probe = await probeVideo(stitched.bytes);
    expect(probe.hasAudio).toBe(true);
    expect(probe.durationSeconds).toBeLessThan(5.3);
  });

  it("rejects empty clips, empty audio, and non-audio Foley payloads", async () => {
    await expect(stitchSequenceClips([])).rejects.toThrow("at least one clip");
    await expect(stitchSequenceClips([Buffer.alloc(0)])).rejects.toThrow("empty");
    await expect(
      stitchSequenceClips([clipRedToGreen], { foleyAudioBytes: Buffer.alloc(0) })
    ).rejects.toThrow("Foley audio file is empty");

    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#336699" },
    })
      .png()
      .toBuffer();
    await expect(
      stitchSequenceClips([clipRedToGreen], { foleyAudioBytes: png })
    ).rejects.toBeInstanceOf(VideoClipError);
  });

  it("computes deterministic sequenceRequestKey and live staleness", () => {
    const k1 = sequenceRequestKey({
      frameImageUrls: ["/media/a.webp", "/media/b.webp"],
      durationPerClip: 5,
      preset: "smooth_cinematic",
      generateFoleyAudio: false,
      foleyPrompt: "ignored when foley is false",
    });
    const k2 = sequenceRequestKey({
      frameImageUrls: ["/media/a.webp", "/media/b.webp"],
      durationPerClip: 5,
      preset: "smooth_cinematic",
      generateFoleyAudio: false,
      foleyPrompt: "different ignored prompt",
    });
    const k3 = sequenceRequestKey({
      frameImageUrls: ["/media/a.webp", "/media/b.webp"],
      durationPerClip: 5,
      preset: "smooth_cinematic",
      generateFoleyAudio: true,
      foleyPrompt: "wind and footsteps",
    });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);

    expect(
      isSequenceStale(
        { sourceFrameImageUrls: ["/media/a.webp", "/media/b.webp"] },
        ["/media/a.webp", "/media/b.webp"]
      )
    ).toBe(false);
    expect(
      isSequenceStale(
        { sourceFrameImageUrls: ["/media/a.webp", "/media/b.webp"] },
        ["/media/a.webp", "/media/b_v2.webp"]
      )
    ).toBe(true);
    expect(
      isSequenceStale(
        { sourceFrameImageUrls: ["/media/a.webp", "/media/b.webp"] },
        ["/media/a.webp", null]
      )
    ).toBe(true);
  });
});
