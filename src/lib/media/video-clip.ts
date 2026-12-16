import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import ffmpeg from "fluent-ffmpeg";
import sharp from "sharp";
import type { ResolvedKenBurnsMotion } from "@/lib/grids/animatic-plan";

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

/** Frame rate of every clip the app stores. */
export const CLIP_FPS = 24;
/** Shortest source clip accepted. */
export const MIN_SOURCE_CLIP_SECONDS = 1;

const FFMPEG_TIMEOUT_MS = 180_000;
const MAX_LOG_BYTES = 16 * 1024 * 1024;

export class VideoClipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VideoClipError";
  }
}

export interface VideoProbe {
  width: number;
  height: number;
  /** Frames per second: decoded frames over the container duration. */
  fps: number;
  durationSeconds: number;
  /** Frames of the first video stream, counted by decoding it. */
  frames: number;
  hasAudio: boolean;
}

interface FfmpegRun {
  ok: boolean;
  log: string;
}

/** Runs the bundled ffmpeg; resolves also on a non-zero exit, with what it wrote to stderr. */
function runFfmpeg(args: string[]): Promise<FfmpegRun> {
  return new Promise((resolve, reject) => {
    execFile(
      ffmpegInstaller.path,
      ["-hide_banner", "-nostdin", ...args],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: MAX_LOG_BYTES, encoding: "utf8" },
      (error, _stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === "string") {
          // The binary could not be started (ENOENT, EACCES) or the log overflowed
          reject(new VideoClipError(`ffmpeg could not be run (${(error as NodeJS.ErrnoException).code})`));
          return;
        }
        if (error && error.killed) {
          reject(new VideoClipError(`ffmpeg did not finish within ${FFMPEG_TIMEOUT_MS / 1000} s`));
          return;
        }
        resolve({ ok: !error, log: stderr });
      }
    );
  });
}

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "gridforge-clip-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function lastLine(log: string): string {
  const lines = log.split(/\r?\n|\r/).map((line) => line.trim()).filter(Boolean);
  return (lines[lines.length - 1] ?? "no output").slice(0, 200);
}

async function probeFile(
  inputPath: string,
  minDurationSeconds = MIN_SOURCE_CLIP_SECONDS
): Promise<VideoProbe> {
  // There is no ffprobe in the installer package: decode the first video stream to a null output
  // and read ffmpeg's own report.
  const { ok, log } = await runFfmpeg(["-i", inputPath, "-map", "0:v:0", "-f", "null", "-"]);
  const inputPart = log.split(/^Output #0/m)[0];
  const format = inputPart.match(/^Input #0, ([^\s]+),/m)?.[1] ?? "";
  if (!format) {
    throw new VideoClipError("the file is not a video ffmpeg can read");
  }
  if (/(^|,)(png_pipe|jpeg_pipe|webp_pipe|bmp_pipe|gif|image2|tiff_pipe|svg_pipe)(,|$)/.test(format)) {
    throw new VideoClipError(`the file is a picture (${format.replace(/,$/, "")}), not a video`);
  }
  const videoLine = inputPart.match(/^\s*Stream #0:\d+.*: Video: .*$/m)?.[0];
  if (!videoLine) {
    throw new VideoClipError("the file has no video stream");
  }
  if (!ok) {
    throw new VideoClipError(`the video stream could not be decoded (${lastLine(log)})`);
  }
  const size = videoLine.match(/, (\d{2,5})x(\d{2,5})[\s,]/);
  const frames = Number([...log.matchAll(/frame=\s*(\d+)/g)].pop()?.[1] ?? 0);
  const durationMatch = inputPart.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!size || frames < 1 || !durationMatch) {
    throw new VideoClipError("the size, length or frame count of the video could not be read");
  }
  const durationSeconds = Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]);
  if (!(durationSeconds >= minDurationSeconds)) {
    throw new VideoClipError(`the video is shorter than ${minDurationSeconds} s (${durationSeconds.toFixed(2)} s)`);
  }
  // The container length includes the audio track, and an AAC track runs up to one audio frame
  // past the video (older ffmpeg builds report it in full), so frames / length understates the frame
  // rate of a clip with sound. Prefer the rate ffmpeg reports for the video stream itself.
  const declaredFps = Number(videoLine.match(/, (\d+(?:\.\d+)?) fps[,\s]/)?.[1] ?? 0);
  const measuredFps = Math.round((frames / durationSeconds) * 1000) / 1000;
  return {
    width: Number(size[1]),
    height: Number(size[2]),
    fps: declaredFps > 0 ? declaredFps : measuredFps,
    durationSeconds,
    frames,
    hasAudio: /^\s*Stream #0:\d+.*: Audio: /m.test(inputPart),
  };
}

/**
 * Size, length and frame count of a video file. Throws `VideoClipError` when the bytes are not a
 * video, have no video stream, cannot be decoded, or run for less than 1 s.
 */
export function probeVideo(bytes: Buffer): Promise<VideoProbe> {
  if (bytes.byteLength === 0) {
    return Promise.reject(new VideoClipError("the file is empty"));
  }
  return withTempDir(async (dir) => {
    const inputPath = path.join(dir, "input.bin");
    await writeFile(inputPath, bytes);
    return probeFile(inputPath);
  });
}

export interface NormalisedClip {
  bytes: Buffer;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frames: number;
  /** What the source clip was, before it was retimed and re-encoded. */
  source: VideoProbe;
}

/**
 * Re-encodes a clip to the one form the app stores: MP4, H.264 yuv420p, 24 fps, even dimensions,
 * no audio, `moov` atom first, and exactly `durationSeconds` long.
 *
 * The clip is retimed, not cut: its first frame stays the first and its last frame becomes the
 * last, so a 5 s provider clip stored as a 3 s transition still ends on the end keyframe.
 */
export function normaliseClip(bytes: Buffer, options: { durationSeconds: number }): Promise<NormalisedClip> {
  const targetFrames = Math.round(options.durationSeconds * CLIP_FPS);
  if (!Number.isFinite(targetFrames) || targetFrames < 2) {
    return Promise.reject(new VideoClipError("the clip length asked for is too short"));
  }
  return withTempDir(async (dir) => {
    const inputPath = path.join(dir, "input.bin");
    const outputPath = path.join(dir, "clip.mp4");
    await writeFile(inputPath, bytes);
    const source = await probeFile(inputPath);
    if (source.frames < 2) {
      throw new VideoClipError("the video has a single frame");
    }

    // Place source frame i at i × step, so the first frame is at 0 and the last exactly on the
    // last output frame; the fps filter then fills the 24 fps grid in between. The frame count
    // comes from decoding, so this does not depend on the container's stated rate or length
    // (frames of a variable-rate source are spaced evenly).
    // The last frame is repeated behind the end and `-frames:v` cuts at the exact count, because
    // the fps filter of the bundled ffmpeg may drop the final frame of its input.
    const step = (targetFrames - 1) / CLIP_FPS / (source.frames - 1);
    const filter = [
      `loop=loop=${CLIP_FPS}:size=1:start=${source.frames - 1}`,
      `setpts=N*${step.toFixed(9)}/TB`,
      `fps=${CLIP_FPS}`,
      "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "format=yuv420p",
    ].join(",");

    const run = await runFfmpeg([
      "-y",
      "-i", inputPath,
      "-map", "0:v:0",
      "-vf", filter,
      "-an",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "18",
      "-r", String(CLIP_FPS),
      "-frames:v", String(targetFrames),
      "-movflags", "+faststart",
      outputPath,
    ]);
    if (!run.ok) {
      throw new VideoClipError(`the clip could not be re-encoded (${lastLine(run.log)})`);
    }

    const result = await probeFile(outputPath);
    if (result.frames !== targetFrames) {
      throw new VideoClipError(
        `the re-encoded clip has ${result.frames} frames instead of ${targetFrames}`
      );
    }
    return {
      bytes: await readFile(outputPath),
      width: result.width,
      height: result.height,
      fps: CLIP_FPS,
      durationSeconds: targetFrames / CLIP_FPS,
      frames: result.frames,
      source,
    };
  });
}

/** The first or the last frame of a clip as a JPEG. */
export function extractFrame(bytes: Buffer, which: "first" | "last"): Promise<Buffer> {
  return withTempDir(async (dir) => {
    const inputPath = path.join(dir, "input.bin");
    const outputPath = path.join(dir, "frame.jpg");
    await writeFile(inputPath, bytes);
    const args =
      which === "first"
        ? ["-y", "-i", inputPath, "-map", "0:v:0", "-frames:v", "1", "-q:v", "2", outputPath]
        : // Decode the last half second and keep overwriting the picture: the last frame remains
          ["-y", "-sseof", "-0.5", "-i", inputPath, "-map", "0:v:0", "-q:v", "2", "-update", "1", outputPath];
    const run = await runFfmpeg(args);
    if (!run.ok) {
      throw new VideoClipError(`the ${which} frame could not be read (${lastLine(run.log)})`);
    }
    try {
      return await readFile(outputPath);
    } catch {
      throw new VideoClipError(`the ${which} frame could not be read (ffmpeg wrote no picture)`);
    }
  });
}

export interface StitchedSequence {
  bytes: Buffer;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frames: number;
  hasAudio: boolean;
}

async function validateAudioFile(dir: string, audioBytes: Buffer, label: string): Promise<string> {
  if (audioBytes.byteLength === 0) {
    throw new VideoClipError(`the ${label} is empty`);
  }
  const candidatePath = path.join(dir, "audio.bin");
  await writeFile(candidatePath, audioBytes);
  const audioProbe = await runFfmpeg(["-i", candidatePath, "-map", "0:a:0", "-f", "null", "-"]);
  const inputPart = audioProbe.log.split(/^Output #0/m)[0];
  const hasAudioStream = /^\s*Stream #0:\d+.*: Audio: /m.test(inputPart);
  if (!hasAudioStream || !audioProbe.ok) {
    throw new VideoClipError(
      `the ${label} stream could not be decoded (${lastLine(audioProbe.log)})`
    );
  }
  return candidatePath;
}

/** Validates that a Buffer holds a decodable audio stream. Throws `VideoClipError` otherwise. */
export async function probeAudio(bytes: Buffer, label = "audio file"): Promise<void> {
  if (!Buffer.isBuffer(bytes) || bytes.byteLength === 0) {
    throw new VideoClipError(`the ${label} is empty`);
  }
  await withTempDir(async (dir) => {
    await validateAudioFile(dir, bytes, label);
  });
}

function executeFluentFfmpeg(
  configure: (command: ffmpeg.FfmpegCommand) => void,
  errorVerb: string
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const command = ffmpeg();
    configure(command);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        command.kill("SIGKILL");
      } catch {
        // Ignore kill errors after timeout
      }
      reject(new VideoClipError(`ffmpeg did not finish within ${FFMPEG_TIMEOUT_MS / 1000} s`));
    }, FFMPEG_TIMEOUT_MS);

    command
      .on("end", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      })
      .on("error", (err, _stdout, stderr) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const detail = stderr ? lastLine(stderr) : err.message;
        reject(new VideoClipError(`${errorVerb} (${detail})`));
      })
      .run();
  });
}

/**
 * Concatenates multiple video clips into one unified H.264 `yuv420p` 24 fps MP4 via `fluent-ffmpeg`,
 * normalizing mixed input dimensions to the first clip's even `(width, height)`, and optionally
 * muxing an ambient Foley/SFX audio track trimmed/padded to the exact sequence duration.
 */
export async function stitchSequenceClips(
  clips: Buffer[],
  options?: { foleyAudioBytes?: Buffer }
): Promise<StitchedSequence> {
  if (!Array.isArray(clips) || clips.length === 0) {
    throw new VideoClipError("at least one clip is required to stitch a sequence");
  }
  for (let i = 0; i < clips.length; i++) {
    if (!Buffer.isBuffer(clips[i]) || clips[i].byteLength === 0) {
      throw new VideoClipError(`clip ${i + 1} is empty`);
    }
  }
  if (options?.foleyAudioBytes !== undefined && options.foleyAudioBytes.byteLength === 0) {
    throw new VideoClipError("the Foley audio file is empty");
  }

  return withTempDir(async (dir) => {
    const clipPaths: string[] = [];
    const probes: VideoProbe[] = [];

    for (let i = 0; i < clips.length; i++) {
      const clipPath = path.join(dir, `clip_${i}.mp4`);
      await writeFile(clipPath, clips[i]);
      const probe = await probeFile(clipPath);
      clipPaths.push(clipPath);
      probes.push(probe);
    }

    const audioPath = options?.foleyAudioBytes
      ? await validateAudioFile(dir, options.foleyAudioBytes, "Foley audio")
      : null;

    const targetWidth = Math.max(2, Math.floor(probes[0].width / 2) * 2);
    const targetHeight = Math.max(2, Math.floor(probes[0].height / 2) * 2);
    const totalDuration = Math.max(
      MIN_SOURCE_CLIP_SECONDS,
      Math.round(probes.reduce((sum, p) => sum + p.durationSeconds, 0) * 1000) / 1000
    );
    const durationStr = totalDuration.toFixed(3);

    const filterParts: string[] = [];
    const videoLabels: string[] = [];
    for (let i = 0; i < clipPaths.length; i++) {
      const label = `v${i}`;
      filterParts.push(
        `[${i}:v]scale=${targetWidth}:${targetHeight}:force_original_aspect_ratio=decrease,` +
          `pad=${targetWidth}:${targetHeight}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${CLIP_FPS},format=yuv420p[${label}]`
      );
      videoLabels.push(`[${label}]`);
    }
    filterParts.push(`${videoLabels.join("")}concat=n=${clipPaths.length}:v=1:a=0[vout]`);

    if (audioPath) {
      const audioIdx = clipPaths.length;
      filterParts.push(
        `[${audioIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,` +
          `apad,atrim=0:${durationStr},asetpts=PTS-STARTPTS[aout]`
      );
    }

    const outputPath = path.join(dir, "sequence.mp4");
    const outputOptions = [
      "-map",
      "[vout]",
      ...(audioPath
        ? ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2"]
        : ["-an"]),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-r",
      String(CLIP_FPS),
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
    ];

    await executeFluentFfmpeg((command) => {
      for (const clipPath of clipPaths) {
        command.input(clipPath);
      }
      if (audioPath) {
        command.input(audioPath);
      }
      command.complexFilter(filterParts).outputOptions(outputOptions).output(outputPath);
    }, "the sequence could not be stitched");

    const result = await probeFile(outputPath);
    if (audioPath && !result.hasAudio) {
      throw new VideoClipError("the stitched sequence lost its Foley audio stream");
    }

    return {
      bytes: await readFile(outputPath),
      width: result.width,
      height: result.height,
      fps: CLIP_FPS,
      durationSeconds: result.durationSeconds,
      frames: result.frames,
      hasAudio: result.hasAudio,
    };
  });
}

export interface AnimaticFrameInput {
  imageBytes: Buffer;
  frameCount: number;
  motion: ResolvedKenBurnsMotion;
}

export interface RenderKenBurnsAnimaticOptions {
  width: number;
  height: number;
  audioBytes?: Buffer;
}

export interface RenderedAnimatic {
  bytes: Buffer;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frames: number;
  hasAudio: boolean;
}

function buildZoompanClause(
  motion: ResolvedKenBurnsMotion,
  frameCount: number,
  width: number,
  height: number
): string {
  const denom = Math.max(1, frameCount - 1);
  let expr: string;
  switch (motion) {
    case "push_in":
      expr = `z='1+0.12*on/${denom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
      break;
    case "pull_back":
      expr = `z='1.12-0.12*on/${denom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
      break;
    case "pan_right":
      expr = `z='1.12':x='(iw-iw/zoom)*(on/${denom})':y='ih/2-(ih/zoom/2)'`;
      break;
    case "pan_left":
      expr = `z='1.12':x='(iw-iw/zoom)*(1-on/${denom})':y='ih/2-(ih/zoom/2)'`;
      break;
    case "tilt_down":
      expr = `z='1.12':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(on/${denom})'`;
      break;
    case "tilt_up":
      expr = `z='1.12':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(1-on/${denom})'`;
      break;
    case "static":
    default:
      expr = "z='1':x='0':y='0'";
      break;
  }
  return `zoompan=${expr}:d=${frameCount}:s=${width}x${height}:fps=${CLIP_FPS},setsar=1,format=yuv420p`;
}

/**
 * Renders a 24fps H.264 `yuv420p` MP4 animatic from ordered storyboard frame images with
 * per-frame Ken Burns zoom/pan motion and optional AAC stereo audio muxing.
 */
export async function renderKenBurnsAnimatic(
  frames: readonly AnimaticFrameInput[],
  options: RenderKenBurnsAnimaticOptions
): Promise<RenderedAnimatic> {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new VideoClipError("at least one frame is required to render an animatic");
  }
  const targetWidth = Math.floor(options.width);
  const targetHeight = Math.floor(options.height);
  if (
    !Number.isFinite(targetWidth) ||
    !Number.isFinite(targetHeight) ||
    targetWidth < 64 ||
    targetHeight < 64 ||
    targetWidth % 2 !== 0 ||
    targetHeight % 2 !== 0
  ) {
    throw new VideoClipError("animatic width and height must be even integers >= 64");
  }

  let totalExpectedFrames = 0;
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (!Buffer.isBuffer(frame.imageBytes) || frame.imageBytes.byteLength === 0) {
      throw new VideoClipError(`animatic frame ${i + 1} image is empty`);
    }
    if (!Number.isInteger(frame.frameCount) || frame.frameCount < 1) {
      throw new VideoClipError(`animatic frame ${i + 1} has invalid frameCount`);
    }
    totalExpectedFrames += frame.frameCount;
  }

  if (options.audioBytes !== undefined && options.audioBytes.byteLength === 0) {
    throw new VideoClipError("the animatic audio file is empty");
  }

  return withTempDir(async (dir) => {
    const framePaths: string[] = [];
    for (let i = 0; i < frames.length; i++) {
      let prepared: Buffer;
      try {
        // Pre-scaling to 2x target dimensions eliminates FFmpeg 4.4 zoompan integer-crop jitter
        // and handles mixed input tile dimensions uniformly.
        prepared = await sharp(frames[i].imageBytes)
          .flatten({ background: "#0b0d13" })
          .resize(targetWidth * 2, targetHeight * 2, { fit: "cover", position: "centre" })
          .png()
          .toBuffer();
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new VideoClipError(`animatic frame ${i + 1} could not be decoded (${reason})`);
      }
      const framePath = path.join(dir, `frame_${i}.png`);
      await writeFile(framePath, prepared);
      framePaths.push(framePath);
    }

    const audioPath = options.audioBytes
      ? await validateAudioFile(dir, options.audioBytes, "animatic audio")
      : null;

    const totalDurationSeconds = totalExpectedFrames / CLIP_FPS;
    const durationStr = totalDurationSeconds.toFixed(3);

    const filterParts: string[] = [];
    const videoLabels: string[] = [];
    for (let i = 0; i < frames.length; i++) {
      const label = `v${i}`;
      const zoompan = buildZoompanClause(frames[i].motion, frames[i].frameCount, targetWidth, targetHeight);
      filterParts.push(`[${i}:v]${zoompan}[${label}]`);
      videoLabels.push(`[${label}]`);
    }
    filterParts.push(`${videoLabels.join("")}concat=n=${frames.length}:v=1:a=0[vout]`);

    if (audioPath) {
      const audioIdx = frames.length;
      filterParts.push(
        `[${audioIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,` +
          `apad,atrim=0:${durationStr},asetpts=PTS-STARTPTS[aout]`
      );
    }

    const outputPath = path.join(dir, "animatic.mp4");
    const outputOptions = [
      "-map",
      "[vout]",
      ...(audioPath
        ? ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2"]
        : ["-an"]),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-r",
      String(CLIP_FPS),
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
    ];

    await executeFluentFfmpeg((command) => {
      for (const framePath of framePaths) {
        command.input(framePath);
      }
      if (audioPath) {
        command.input(audioPath);
      }
      command.complexFilter(filterParts).outputOptions(outputOptions).output(outputPath);
    }, "the Ken Burns animatic could not be rendered");

    const result = await probeFile(outputPath, 0.1);
    if (result.frames !== totalExpectedFrames) {
      throw new VideoClipError(
        `the rendered animatic has ${result.frames} frames instead of ${totalExpectedFrames}`
      );
    }
    if (audioPath && !result.hasAudio) {
      throw new VideoClipError("the rendered animatic lost its audio stream");
    }
    if (!audioPath && result.hasAudio) {
      throw new VideoClipError("the rendered animatic unexpectedly contains an audio stream");
    }

    return {
      bytes: await readFile(outputPath),
      width: result.width,
      height: result.height,
      fps: CLIP_FPS,
      durationSeconds: totalDurationSeconds,
      frames: result.frames,
      hasAudio: result.hasAudio,
    };
  });
}
