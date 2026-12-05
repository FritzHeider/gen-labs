import { describe, it, expect, beforeAll } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import sharp from "sharp";
import { VideoClipError, extractFrame, normaliseClip, probeVideo } from "@/lib/media/video-clip";

/** A clip whose first half is red and second half blue, optionally with a tone as audio track. */
async function makeClip(options: { seconds: number; fps: number; width: number; height: number; audio?: boolean }): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "video-clip-test-"));
  try {
    const half = String(options.seconds / 2);
    const size = { width: options.width, height: options.height, channels: 3 as const };
    await sharp({ create: { ...size, background: "#e01010" } }).png().toFile(path.join(dir, "a.png"));
    await sharp({ create: { ...size, background: "#1010e0" } }).png().toFile(path.join(dir, "b.png"));
    const rate = String(options.fps);
    const args = [
      "-y",
      "-framerate", rate, "-loop", "1", "-t", half, "-i", path.join(dir, "a.png"),
      "-framerate", rate, "-loop", "1", "-t", half, "-i", path.join(dir, "b.png"),
      ...(options.audio ? ["-f", "lavfi", "-t", String(options.seconds), "-i", "sine=frequency=440"] : []),
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]",
      "-map", "[v]", ...(options.audio ? ["-map", "2:a", "-c:a", "aac"] : []),
      "-r", rate, "-pix_fmt", "yuv444p", "-c:v", "libx264", path.join(dir, "out.mp4"),
    ];
    await new Promise<void>((resolve, reject) =>
      execFile(ffmpegInstaller.path, args, (error) => (error ? reject(error) : resolve()))
    );
    return await readFile(path.join(dir, "out.mp4"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function mean(bytes: Buffer): Promise<number[]> {
  return (await sharp(bytes).stats()).channels.slice(0, 3).map((channel) => Math.round(channel.mean));
}

describe("Video clip processing (task 6.1)", { timeout: 60000 }, () => {
  let source: Buffer;

  beforeAll(async () => {
    // Odd width, 12 fps, 4:4:4 and an audio track: everything the stored form must not have
    source = await makeClip({ seconds: 5, fps: 12, width: 321, height: 180, audio: true });
  });

  it("probes size, length, frame count and audio of a clip", async () => {
    const probe = await probeVideo(source);
    expect(probe).toMatchObject({ width: 321, height: 180, frames: 60, hasAudio: true });
    expect(probe.fps).toBeCloseTo(12, 0);
    expect(probe.durationSeconds).toBeGreaterThan(4.9);
    expect(probe.durationSeconds).toBeLessThan(5.2);
  });

  it("normalises a clip to H.264 yuv420p, 24 fps, even size, no audio, moov first, at the same length", async () => {
    const clip = await normaliseClip(source, { durationSeconds: 5 });
    expect(clip).toMatchObject({ width: 320, height: 180, fps: 24, durationSeconds: 5, frames: 120 });
    expect(clip.source).toMatchObject({ width: 321, frames: 60, hasAudio: true });

    const probe = await probeVideo(clip.bytes);
    expect(probe).toMatchObject({ width: 320, height: 180, fps: 24, frames: 120, hasAudio: false });
    expect(probe.durationSeconds).toBeCloseTo(5, 1);
    expect(clip.bytes.subarray(4, 8).toString("latin1")).toBe("ftyp");
    expect(clip.bytes.indexOf("moov")).toBeGreaterThan(0);
    expect(clip.bytes.indexOf("moov")).toBeLessThan(clip.bytes.indexOf("mdat"));
    expect(clip.bytes.includes(Buffer.from("avc1"))).toBe(true);

    const first = await mean(await extractFrame(clip.bytes, "first"));
    const last = await mean(await extractFrame(clip.bytes, "last"));
    expect(first[0]).toBeGreaterThan(180);
    expect(first[2]).toBeLessThan(60);
    expect(last[2]).toBeGreaterThan(180);
    expect(last[0]).toBeLessThan(60);
  });

  it("retimes a 5 s clip to 3 s instead of cutting it: the last frame is still the source's last frame", async () => {
    const clip = await normaliseClip(source, { durationSeconds: 3 });
    expect(clip).toMatchObject({ fps: 24, durationSeconds: 3, frames: 72 });
    const probe = await probeVideo(clip.bytes);
    expect(probe.frames).toBe(72);
    expect(probe.durationSeconds).toBeCloseTo(3, 1);
    const first = await mean(await extractFrame(clip.bytes, "first"));
    const last = await mean(await extractFrame(clip.bytes, "last"));
    expect(first[0]).toBeGreaterThan(180);
    expect(last[2]).toBeGreaterThan(180);
    expect(last[0]).toBeLessThan(60);
  });

  it("stretches a clip that is shorter than asked and keeps both end frames", async () => {
    const short = await makeClip({ seconds: 2, fps: 30, width: 160, height: 90 });
    const clip = await normaliseClip(short, { durationSeconds: 5 });
    expect(clip).toMatchObject({ width: 160, height: 90, frames: 120 });
    expect((await mean(await extractFrame(clip.bytes, "last")))[2]).toBeGreaterThan(180);
    expect((await mean(await extractFrame(clip.bytes, "first")))[0]).toBeGreaterThan(180);
  });

  it("rejects bytes that are not a video, a picture, an empty file and a clip under 1 s", async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#336699" } }).png().toBuffer();
    await expect(probeVideo(Buffer.from("this is not a video file at all"))).rejects.toThrow("not a video ffmpeg can read");
    await expect(probeVideo(png)).rejects.toThrow("is a picture");
    await expect(probeVideo(Buffer.alloc(0))).rejects.toThrow("the file is empty");
    await expect(normaliseClip(png, { durationSeconds: 5 })).rejects.toBeInstanceOf(VideoClipError);
    await expect(normaliseClip(source, { durationSeconds: 0 })).rejects.toThrow("too short");

    const blip = await makeClip({ seconds: 0.5, fps: 12, width: 160, height: 90 });
    await expect(probeVideo(blip)).rejects.toThrow("shorter than 1 s");
    // A truncated MP4: the header is there, the frames are not
    await expect(probeVideo(source.subarray(0, 400))).rejects.toBeInstanceOf(VideoClipError);
  });
});
