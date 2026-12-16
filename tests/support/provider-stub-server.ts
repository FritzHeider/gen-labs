import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http, { IncomingMessage, ServerResponse } from "node:http";
import { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  GRID_DIRECTOR_FIXTURE,
  BRANCH_REQUEST_MARKER,
  PINBOARD_REQUEST_MARKER,
  REGENERATION_REQUEST_MARKER,
  SCRIPT_SCENE_REQUEST_MARKER,
  STYLE_DNA_FIXTURE,
  buildBranchFixture,
  buildUpscaleDirectorFixture,
  buildVideoDirectorFixture,
  buildPinboardFixture,
  buildRegenerationFixture,
  buildScriptBreakdownFixture,
  buildScriptSceneGridFixture,
} from "./llm-fixtures";

/**
 * Test-only HTTP server that speaks the wire formats of the four AI providers the app calls
 * (OpenAI chat completions, Anthropic messages, Fal synchronous models and its queue API, Replicate
 * predictions).
 * The production adapters reach it through their base URL environment variables, so tests and
 * local `next start` checks run the real HTTP code paths without provider keys.
 *
 * Images are real PNGs returned as `data:` URLs (the app's SSRF guard refuses loopback URLs).
 * It reflects our reading of the provider formats; it proves nothing about the providers themselves.
 */

export type StubProvider = "openai" | "anthropic" | "fal" | "replicate";

export const STUB_API_KEY = "stub-key";

export interface StubRequestRecord {
  provider: StubProvider | "control" | "unknown";
  method: string;
  path: string;
  /** Model named in the URL (Fal, Replicate) or in the body (OpenAI, Anthropic). */
  model: string | null;
  authorized: boolean;
  status: number;
  body: unknown;
  /** OpenAI and Anthropic requests: the full text of the user message (`body` is shortened). */
  userMessage?: string;
  /** OpenAI and Anthropic requests: the picture sent with the user message, when there is one. */
  userImage?: StubUserImage;
  /** When the request arrived and when its response was complete, in ms on the stub's own monotonic clock. */
  receivedAtMs: number;
  finishedAtMs: number | null;
  /** True when the client dropped the connection before the response was complete (e.g. an aborted request). */
  closedByClient: boolean;
}

/** The picture of an LLM request: an inline one is decoded, a remote one is named by its URL. */
export interface StubUserImage {
  kind: "data" | "url";
  /** The URL of a remote picture (never fetched by the stub). */
  url?: string;
  mediaType?: string;
  bytes?: number;
  width?: number;
  height?: number;
}

export interface StubFailureRule {
  provider: StubProvider;
  /** Only requests whose raw body contains this text fail. Omit to fail any request. */
  bodyIncludes?: string;
  /** HTTP status of the forced failure. Default 500. */
  status?: number;
  /** How many matching requests fail. Default 1; `Infinity` (or `"all"` over HTTP) for every one. */
  times?: number;
}

export interface StubDelayRule {
  provider: StubProvider;
  /** How long matching requests are held before they are answered (or failed). */
  ms: number;
  /** How many matching requests are held. Default 1. */
  times?: number;
}

/** What a fill / inpaint model was sent, in full (`requests[].body` is shortened). */
export interface StubInpaintCall {
  provider: StubProvider;
  model: string;
  prompt: string;
  seed: unknown;
  outputFormat: unknown;
  /** The picture and the mask as sent, when they came as data URLs. */
  image: Buffer | null;
  mask: Buffer | null;
}

/** What a video model was sent, in full (`requests[].body` is shortened). */
export interface StubVideoCall {
  provider: StubProvider;
  model: string;
  prompt: string;
  negativePrompt: unknown;
  /** As sent: Fal takes a string ("5"), Replicate a number. */
  duration: unknown;
  cfgScale: unknown;
  /** Replicate Kling `mode`. */
  mode: unknown;
  hasEndImage: boolean;
  /** The media types and bytes of the two pictures, when they came as data URLs. */
  startMediaType: string | null;
  endMediaType: string | null;
  startImage: Buffer | null;
  endImage: Buffer | null;
}

export interface StubSettings {
  /** The fill model repaints the whole picture, as a provider that ignores the mask would. */
  inpaintIgnoresMask?: boolean;
  /** The depth model answers with a colour-mapped picture instead of a grey depth map. */
  depthAsColour?: boolean;
  /** The background-removal model answers with a picture that has no transparent pixel. */
  cutoutOpaque?: boolean;
  /** The video model answers with a PNG picture instead of an MP4. */
  videoNotVideo?: boolean;
  /** A Fal queue request ends `COMPLETED` with an `error` and its result answers 500. */
  videoQueueError?: boolean;
  /** A Fal queue request stays `IN_PROGRESS` for this long after it was submitted. */
  videoQueueHoldMs?: number;
}

/** Version ids of Replicate community models the app names by version (POST /v1/predictions). */
export const STUB_REPLICATE_VERSIONS: Record<string, string> = {
  b239ea33cff32bb7abb5db39ffe9a09c14cbc2894331d1ef66fe096eed88ebd4: "chenxwh/depth-anything-v2",
};

export interface ProviderStubOptions {
  port?: number;
  /** Key the stub accepts. Default `stub-key`. */
  apiKey?: string;
}

export interface ProviderStub {
  /** Origin, e.g. `http://127.0.0.1:4010`. */
  url: string;
  port: number;
  requests: StubRequestRecord[];
  /** Every fill / inpaint model call so far, with the full picture and mask. */
  inpaintCalls: StubInpaintCall[];
  /** Every video model call so far, with both pictures. */
  videoCalls: StubVideoCall[];
  /** Changes how the stub's models behave until the next reset. */
  set(settings: StubSettings): void;
  /** Makes upcoming matching provider requests fail. */
  fail(rule: StubFailureRule): void;
  /** Holds upcoming requests to a provider for a while before answering them. */
  delay(rule: StubDelayRule): void;
  /** Forgets recorded requests and pending failure and delay rules. */
  reset(): void;
  /** Environment variables that point the app at this stub. */
  env(): Record<string, string>;
  close(): Promise<void>;
}

interface PendingFailure extends StubFailureRule {
  remaining: number;
}

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

function pngDataUrl(bytes: Buffer): string {
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

function clampSize(value: unknown, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(4096, Math.max(16, n));
}

/** A colour derived from the text, so nine different tile prompts give nine visibly different tiles. */
function colourFor(text: string): { r: number; g: number; b: number } {
  const digest = createHash("sha256").update(text).digest();
  return { r: digest[0], g: digest[1], b: digest[2] };
}

/** A solid tile with a darker inner block, so it is a real picture with more than one colour. */
async function renderTile(prompt: string, width: number, height: number, seed?: unknown): Promise<Buffer> {
  // A seed, when the caller sends one, changes the picture; the same prompt and seed repeat it
  const colour = colourFor(typeof seed === "number" ? `${prompt}#seed=${seed}` : prompt);
  const inner = await sharp({
    create: {
      width: Math.max(1, Math.round(width / 4)),
      height: Math.max(1, Math.round(height / 4)),
      channels: 3,
      background: { r: colour.r >> 1, g: colour.g >> 1, b: colour.b >> 1 },
    },
  })
    .png()
    .toBuffer();
  return sharp({ create: { width, height, channels: 3, background: colour } })
    .composite([{ input: inner, gravity: "center" }])
    .png()
    .toBuffer();
}

function decodeDataUrl(value: unknown): Buffer | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^data:[^;,]+;base64,(.+)$/s);
  return match ? Buffer.from(match[1], "base64") : null;
}

/** The input picture (when sent inline) or a generated one when the caller sent a remote URL. */
async function sourceImage(value: unknown, fallbackSeed: string): Promise<Buffer> {
  return decodeDataUrl(value) ?? renderTile(fallbackSeed, 512, 512);
}

/** Keeps the centre of the picture and makes a border of a quarter of each side fully transparent. */
async function renderCutout(input: Buffer): Promise<Buffer> {
  const meta = await sharp(input).metadata();
  const width = meta.width ?? 512;
  const height = meta.height ?? 512;
  const left = Math.max(1, Math.floor(width / 4));
  const top = Math.max(1, Math.floor(height / 4));
  const innerWidth = Math.max(1, width - 2 * left);
  const innerHeight = Math.max(1, height - 2 * top);
  return sharp(input)
    .ensureAlpha()
    .extract({ left, top, width: innerWidth, height: innerHeight })
    .extend({
      left,
      top,
      right: width - left - innerWidth,
      bottom: height - top - innerHeight,
      background: TRANSPARENT,
    })
    .png()
    .toBuffer();
}

async function renderUpscale(input: Buffer, scale: number): Promise<{ bytes: Buffer; width: number; height: number }> {
  const meta = await sharp(input).metadata();
  // Source size × factor on both sides, as the upscale models answer (capped at 8192 per side)
  const width = Math.min(8192, Math.round((meta.width ?? 512) * scale));
  const height = Math.min(8192, Math.round((meta.height ?? 512) * scale));
  const bytes = await sharp(input).resize(width, height, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
  return { bytes, width, height };
}

/** Repaints the masked (white) area of the picture with a colour derived from the prompt. */
async function renderInpaint(input: Buffer, mask: Buffer | null, prompt: string): Promise<Buffer> {
  const meta = await sharp(input).metadata();
  const width = meta.width ?? 512;
  const height = meta.height ?? 512;
  const fill = sharp({ create: { width, height, channels: 3, background: colourFor(prompt) } });
  if (!mask) {
    return fill.png().toBuffer();
  }
  const alpha = await sharp(mask).resize(width, height, { fit: "fill" }).greyscale().extractChannel(0).toBuffer();
  const patch = await fill.joinChannel(alpha).png().toBuffer();
  return sharp(input).composite([{ input: patch }]).png().toBuffer();
}

async function renderDepth(input: Buffer): Promise<Buffer> {
  return sharp(input).greyscale().blur(4).png().toBuffer();
}

/** The depth picture as a colour map (what a "colour depth" output looks like): grey → red/blue ramp. */
async function renderColourDepth(input: Buffer): Promise<Buffer> {
  const grey = await sharp(input).greyscale().blur(4).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  const rgb = Buffer.alloc(grey.info.width * grey.info.height * 3);
  for (let i = 0; i < grey.data.length; i++) {
    rgb[i * 3] = grey.data[i];
    rgb[i * 3 + 1] = 40;
    rgb[i * 3 + 2] = 255 - grey.data[i];
  }
  return sharp(rgb, { raw: { width: grey.info.width, height: grey.info.height, channels: 3 } }).png().toBuffer();
}

/** A real PCM WAV file: a quiet 220 Hz tone of the requested length. */
function renderWav(durationSeconds: number): Buffer {
  const sampleRate = 8000;
  const samples = Math.max(1, Math.round(sampleRate * Math.min(30, Math.max(0.1, durationSeconds))));
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 6000), i * 2);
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

/**
 * A real H.264 MP4, rendered with the project's ffmpeg binary: 5 s (or 10 s) at 12 fps, 320 px
 * wide. The first half shows the start image; the second half shows the end image when one was
 * sent, so a caller can be tested for passing its end frame on.
 */
async function renderMp4(startImage: Buffer, endImage: Buffer | null, durationSeconds: number): Promise<Buffer> {
  const { path: ffmpegPath } = (await import("@ffmpeg-installer/ffmpeg")).default as { path: string };
  const dir = await mkdtemp(path.join(tmpdir(), "provider-stub-"));
  try {
    const startPath = path.join(dir, "start.png");
    const endPath = path.join(dir, "end.png");
    const outPath = path.join(dir, "out.mp4");
    const meta = await sharp(startImage).metadata();
    const width = 320;
    const height = Math.max(2, Math.round((width * (meta.height ?? 180)) / (meta.width ?? 320) / 2) * 2);
    await sharp(startImage).resize(width, height, { fit: "cover" }).png().toFile(startPath);
    await sharp(endImage ?? startImage).resize(width, height, { fit: "cover" }).png().toFile(endPath);
    const half = String(Math.min(10, Math.max(1, Math.round(durationSeconds))) / 2);
    await new Promise<void>((resolve, reject) => {
      execFile(
        ffmpegPath,
        [
          "-y",
          "-framerate", "12", "-loop", "1", "-t", half, "-i", startPath,
          "-framerate", "12", "-loop", "1", "-t", half, "-i", endPath,
          "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]",
          "-map", "[v]", "-r", "12", "-pix_fmt", "yuv420p", "-c:v", "libx264", outPath,
        ],
        (error) => (error ? reject(error) : resolve())
      );
    });
    return await readFile(outPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type ModelKind = "image" | "upscale" | "inpaint" | "depth" | "rmbg" | "video" | "audio";

function kindOfModel(model: string): ModelKind {
  const name = model.toLowerCase();
  if (/rmbg|remove-bg|background/.test(name)) return "rmbg";
  if (/depth/.test(name)) return "depth";
  if (/upscal|esrgan/.test(name)) return "upscale";
  if (/fill|inpaint/.test(name)) return "inpaint";
  if (/audio|foley/.test(name)) return "audio";
  if (/video|kling|runway|veo/.test(name)) return "video";
  return "image";
}

const ASPECT_SIZES: Record<string, [number, number]> = {
  "16:9": [1280, 720],
  "9:16": [720, 1280],
  "1:1": [1024, 1024],
  "4:3": [1024, 768],
  "3:4": [768, 1024],
  "21:9": [1344, 576],
};

class StubHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Runs one media model. `input` uses Fal field names; Replicate inputs are mapped by the caller. */
async function runMediaModel(
  model: string,
  input: Record<string, unknown>,
  settings: StubSettings = {}
): Promise<{ kind: ModelKind; url: string; colourUrl?: string; width?: number; height?: number }> {
  const kind = kindOfModel(model);
  const prompt = str(input.prompt, model);
  switch (kind) {
    case "image": {
      const size = (input.image_size ?? {}) as { width?: unknown; height?: unknown };
      const width = clampSize(size.width, 1280);
      const height = clampSize(size.height, 720);
      return { kind, url: pngDataUrl(await renderTile(prompt, width, height, input.seed)), width, height };
    }
    case "upscale": {
      const up = await renderUpscale(await sourceImage(input.image_url, prompt), Math.min(4, Math.max(1, num(input.upscale_factor, 2))));
      return { kind, url: pngDataUrl(up.bytes), width: up.width, height: up.height };
    }
    case "inpaint": {
      const bytes = await renderInpaint(
        await sourceImage(input.image_url, prompt),
        settings.inpaintIgnoresMask ? null : decodeDataUrl(input.mask_url),
        prompt
      );
      return { kind, url: pngDataUrl(bytes) };
    }
    case "depth": {
      const source = await sourceImage(input.image_url, model);
      const colourUrl = pngDataUrl(await renderColourDepth(source));
      return { kind, url: settings.depthAsColour ? colourUrl : pngDataUrl(await renderDepth(source)), colourUrl };
    }
    case "rmbg": {
      const source = await sourceImage(input.image_url, model);
      const bytes = settings.cutoutOpaque ? await sharp(source).ensureAlpha().png().toBuffer() : await renderCutout(source);
      return { kind, url: pngDataUrl(bytes) };
    }
    case "video": {
      const start = await sourceImage(input.image_url, prompt);
      if (settings.videoNotVideo) {
        return { kind, url: pngDataUrl(await sharp(start).png().toBuffer()) };
      }
      const seconds = Number(input.duration);
      const bytes = await renderMp4(start, decodeDataUrl(input.tail_image_url), Number.isFinite(seconds) ? seconds : 5);
      return { kind, url: `data:video/mp4;base64,${bytes.toString("base64")}` };
    }
    case "audio":
      return { kind, url: `data:audio/wav;base64,${renderWav(num(input.duration, 5)).toString("base64")}` };
  }
}

function falResponse(result: Awaited<ReturnType<typeof runMediaModel>>, seed: unknown): unknown {
  const image = { url: result.url, width: result.width, height: result.height, content_type: "image/png" };
  switch (result.kind) {
    case "image":
      return { images: [image], seed: num(seed, 424242), has_nsfw_concepts: [false] };
    case "inpaint":
      return { images: [image] };
    case "upscale":
    case "rmbg":
    case "depth":
      return { image };
    case "video":
      return { video: { url: result.url, content_type: "video/mp4" } };
    case "audio":
      return { audio: { url: result.url, content_type: "audio/wav" } };
  }
}

/** Translates a Replicate `input` object to the field names `runMediaModel` reads. */
function replicateInput(input: Record<string, unknown>): Record<string, unknown> {
  const [width, height] = ASPECT_SIZES[str(input.aspect_ratio, "16:9")] ?? ASPECT_SIZES["16:9"];
  return {
    prompt: input.prompt,
    image_size: { width, height },
    seed: input.seed,
    image_url: input.image ?? input.start_image ?? input.image_url,
    mask_url: input.mask,
    // real-esrgan calls its factor `scale`; Fal's clarity-upscaler calls it `upscale_factor`
    upscale_factor: input.scale,
    duration: input.duration,
    output_format: input.output_format,
    tail_image_url: input.end_image,
    negative_prompt: input.negative_prompt,
    mode: input.mode,
  };
}

/** The text of a chat message whose content is a string or a list of parts (text and images). */
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) =>
      part && typeof part === "object" && "text" in part && typeof part.text === "string" ? part.text : ""
    )
    .join("\n");
}

/** The first picture among the parts of a chat message (OpenAI `image_url` or Anthropic `image`). */
async function messageImage(content: unknown): Promise<StubUserImage | undefined> {
  if (!Array.isArray(content)) return undefined;
  for (const part of content as Array<Record<string, unknown>>) {
    let url: string | undefined;
    if (part?.type === "image_url") {
      url = str((part.image_url as { url?: unknown } | undefined)?.url) || undefined;
    } else if (part?.type === "image") {
      const source = (part.source ?? {}) as { type?: unknown; url?: unknown; media_type?: unknown; data?: unknown };
      url =
        source.type === "base64"
          ? `data:${str(source.media_type)};base64,${str(source.data)}`
          : str(source.url) || undefined;
    }
    if (!url) continue;
    const inline = url.match(/^data:([^;,]+);base64,(.+)$/s);
    if (!inline) return { kind: "url", url };
    const bytes = Buffer.from(inline[2], "base64");
    try {
      const meta = await sharp(bytes).metadata();
      return { kind: "data", mediaType: inline[1], bytes: bytes.length, width: meta.width, height: meta.height };
    } catch {
      return { kind: "data", mediaType: inline[1], bytes: bytes.length };
    }
  }
  return undefined;
}

function llmFixtureFor(systemPrompt: string, userMessage: string): unknown {
  if (/Core Visual Director/.test(systemPrompt)) {
    if (userMessage.includes(REGENERATION_REQUEST_MARKER)) return buildRegenerationFixture(userMessage);
    if (userMessage.includes(BRANCH_REQUEST_MARKER)) return buildBranchFixture(userMessage);
    if (userMessage.includes(PINBOARD_REQUEST_MARKER)) return buildPinboardFixture(userMessage);
    if (userMessage.includes(SCRIPT_SCENE_REQUEST_MARKER)) return buildScriptSceneGridFixture(userMessage);
    return GRID_DIRECTOR_FIXTURE;
  }
  if (/Script Supervisor/.test(systemPrompt)) return buildScriptBreakdownFixture(userMessage);
  if (/Specialist Visual Stylist/.test(systemPrompt)) return STYLE_DNA_FIXTURE;
  if (/Upscale Director/.test(systemPrompt)) return buildUpscaleDirectorFixture(userMessage);
  if (/Image-to-Video Transition Orchestrator/.test(systemPrompt)) return buildVideoDirectorFixture(userMessage);
  throw new StubHttpError(400, "provider stub: no fixture for this system prompt (add one in tests/support/llm-fixtures.ts)");
}

function summarise(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 200 ? `${value.slice(0, 200)}… (${value.length} chars)` : value;
  if (Array.isArray(value)) return depth > 6 ? "[…]" : value.map((item) => summarise(item, depth + 1));
  if (value && typeof value === "object") {
    if (depth > 6) return "{…}";
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, summarise(item, depth + 1)]));
  }
  return value;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024 * 1024) throw new StubHttpError(413, "provider stub: request body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

export async function startProviderStub(options?: ProviderStubOptions): Promise<ProviderStub> {
  const apiKey = options?.apiKey ?? STUB_API_KEY;
  const requests: StubRequestRecord[] = [];
  let failures: PendingFailure[] = [];
  let delays: Array<StubDelayRule & { remaining: number }> = [];
  const predictions = new Map<string, Record<string, unknown>>();
  const inpaintCalls: StubInpaintCall[] = [];
  const videoCalls: StubVideoCall[] = [];
  let settings: StubSettings = {};
  /** Fal queue requests by id. */
  const queued = new Map<
    string,
    { result: unknown; failed: boolean; submittedAtMs: number; statusChecks: number; cancelled: boolean }
  >();

  const mediaTypeOf = (value: unknown): string | null =>
    typeof value === "string" ? (value.match(/^data:([^;,]+)[;,]/)?.[1] ?? null) : null;

  /** `input` uses Fal field names. */
  function noteVideo(provider: StubProvider, model: string, input: Record<string, unknown>): void {
    if (kindOfModel(model) !== "video") return;
    videoCalls.push({
      provider,
      model,
      prompt: str(input.prompt),
      negativePrompt: input.negative_prompt,
      duration: input.duration,
      cfgScale: input.cfg_scale,
      mode: input.mode,
      hasEndImage: typeof input.tail_image_url === "string" && input.tail_image_url.length > 0,
      startMediaType: mediaTypeOf(input.image_url),
      endMediaType: mediaTypeOf(input.tail_image_url),
      startImage: decodeDataUrl(input.image_url),
      endImage: decodeDataUrl(input.tail_image_url),
    });
  }

  function noteInpaint(provider: StubProvider, model: string, input: Record<string, unknown>): void {
    if (kindOfModel(model) !== "inpaint") return;
    inpaintCalls.push({
      provider,
      model,
      prompt: str(input.prompt),
      seed: input.seed,
      outputFormat: input.output_format,
      image: decodeDataUrl(input.image_url),
      mask: decodeDataUrl(input.mask_url),
    });
  }

  function takeFailure(provider: StubProvider, rawBody: string): PendingFailure | null {
    const hit = failures.find(
      (rule) => rule.provider === provider && rule.remaining > 0 && (!rule.bodyIncludes || rawBody.includes(rule.bodyIncludes))
    );
    if (!hit) return null;
    hit.remaining -= 1;
    return hit;
  }

  function addFailure(rule: StubFailureRule): void {
    failures.push({ ...rule, remaining: rule.times ?? 1 });
  }

  function addDelay(rule: StubDelayRule): void {
    delays.push({ ...rule, remaining: rule.times ?? 1 });
  }

  function isAuthorized(provider: StubProvider, req: IncomingMessage): boolean {
    const authorization = req.headers.authorization ?? "";
    switch (provider) {
      case "openai":
      case "replicate":
        return authorization === `Bearer ${apiKey}`;
      case "fal":
        return authorization === `Key ${apiKey}`;
      case "anthropic":
        return req.headers["x-api-key"] === apiKey && typeof req.headers["anthropic-version"] === "string";
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse, record: StubRequestRecord): Promise<void> {
    const method = req.method ?? "GET";
    const pathname = new URL(req.url ?? "/", "http://stub").pathname;
    const rawBody = method === "POST" ? await readBody(req) : "";
    let body: Record<string, unknown> = {};
    if (rawBody) {
      try {
        body = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        throw new StubHttpError(400, "provider stub: request body is not JSON");
      }
    }
    record.body = summarise(body);

    // Control endpoints, for a stub running as its own process next to `next start`.
    if (pathname.startsWith("/__stub/")) {
      record.provider = "control";
      if (method === "GET" && pathname === "/__stub/requests") {
        return send(res, 200, { requests: requests.filter((entry) => entry.provider !== "control") });
      }
      if (method === "POST" && pathname === "/__stub/reset") {
        requests.length = 0;
        inpaintCalls.length = 0;
        videoCalls.length = 0;
        failures = [];
        delays = [];
        settings = {};
        return send(res, 200, { ok: true });
      }
      if (method === "POST" && pathname === "/__stub/set") {
        for (const name of ["inpaintIgnoresMask", "depthAsColour", "cutoutOpaque", "videoNotVideo", "videoQueueError"] as const) {
          if (name in body) settings = { ...settings, [name]: body[name] === true };
        }
        if ("videoQueueHoldMs" in body) settings = { ...settings, videoQueueHoldMs: num(body.videoQueueHoldMs, 0) };
        return send(res, 200, { ok: true, settings });
      }
      if (method === "POST" && pathname === "/__stub/delay") {
        const provider = str(body.provider);
        if (!["openai", "anthropic", "fal", "replicate"].includes(provider)) {
          throw new StubHttpError(400, "provider stub: 'provider' must be openai, anthropic, fal or replicate");
        }
        addDelay({ provider: provider as StubProvider, ms: num(body.ms, 1000), times: num(body.times, 1) });
        return send(res, 200, { ok: true });
      }
      if (method === "POST" && pathname === "/__stub/fail") {
        const provider = str(body.provider);
        if (!["openai", "anthropic", "fal", "replicate"].includes(provider)) {
          throw new StubHttpError(400, "provider stub: 'provider' must be openai, anthropic, fal or replicate");
        }
        addFailure({
          provider: provider as StubProvider,
          bodyIncludes: typeof body.bodyIncludes === "string" ? body.bodyIncludes : undefined,
          status: num(body.status, 500),
          times: body.times === "all" ? Infinity : num(body.times, 1),
        });
        return send(res, 200, { ok: true });
      }
      throw new StubHttpError(404, "provider stub: unknown control endpoint");
    }

    // Fal's queue API lives under its own base URL (/fal-queue), with the same key
    const isFalQueue = pathname.startsWith("/fal-queue/");
    const provider = isFalQueue
      ? "fal"
      : (["openai", "anthropic", "fal", "replicate"] as const).find((name) => pathname.startsWith(`/${name}/`));
    if (!provider) {
      throw new StubHttpError(404, `provider stub: no route for ${method} ${pathname}`);
    }
    record.provider = provider;
    record.authorized = isAuthorized(provider, req);
    if (!record.authorized) {
      throw new StubHttpError(401, "provider stub: missing or wrong API key");
    }
    const rest = pathname.slice(isFalQueue ? "/fal-queue".length : provider.length + 1);

    if (isFalQueue) {
      const followUp = rest.match(/^\/(.+)\/requests\/([a-z0-9]+)(\/status|\/cancel)?$/);
      if (followUp) {
        // Status, result and cancel: never held or failed by the delay and failure rules
        const entry = queued.get(followUp[2]);
        if (!entry) throw new StubHttpError(404, "provider stub: unknown queue request");
        record.model = followUp[1];
        if (followUp[3] === "/cancel" && method === "PUT") {
          entry.cancelled = true;
          return send(res, 202, { status: "CANCELLATION_REQUESTED" });
        }
        if (followUp[3] === "/status" && method === "GET") {
          entry.statusChecks += 1;
          const holdMs = settings.videoQueueHoldMs ?? 0;
          const running = entry.statusChecks === 1 || performance.now() - entry.submittedAtMs < holdMs;
          if (running) return send(res, 202, { status: "IN_PROGRESS", request_id: followUp[2] });
          return send(res, 200, {
            status: "COMPLETED",
            request_id: followUp[2],
            ...(entry.failed ? { error: "provider stub: the queued request failed", error_type: "internal_error" } : {}),
          });
        }
        if (!followUp[3] && method === "GET") {
          if (entry.failed) throw new StubHttpError(500, "provider stub: the queued request failed");
          return send(res, 200, entry.result);
        }
        throw new StubHttpError(405, `provider stub: no route for ${method} ${pathname}`);
      }
    }

    const held = delays.find((rule) => rule.provider === provider && rule.remaining > 0);
    if (held) {
      held.remaining -= 1;
      // The hold ends early when the client goes away or the stub closes, so no timer outlives it.
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          res.off("close", done);
          resolve();
        };
        const timer = setTimeout(done, held.ms);
        res.on("close", done);
      });
      if (res.destroyed) return;
    }

    const forced = takeFailure(provider, rawBody);
    if (forced) {
      throw new StubHttpError(forced.status ?? 500, "provider stub: forced failure");
    }

    if (provider === "openai" && method === "POST" && rest === "/v1/chat/completions") {
      record.model = str(body.model) || null;
      const messages = Array.isArray(body.messages) ? (body.messages as Array<{ role?: string; content?: unknown }>) : [];
      const system = messages.find((message) => message.role === "system");
      const user = [...messages].reverse().find((message) => message.role === "user");
      record.userMessage = messageText(user?.content);
      record.userImage = await messageImage(user?.content);
      const fixture = llmFixtureFor(str(system?.content), record.userMessage);
      return send(res, 200, {
        id: `chatcmpl-${randomUUID()}`,
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(fixture) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1200, completion_tokens: 900, total_tokens: 2100 },
      });
    }

    if (provider === "anthropic" && method === "POST" && rest === "/v1/messages") {
      record.model = str(body.model) || null;
      const anthropicMessages = Array.isArray(body.messages) ? (body.messages as Array<{ role?: string; content?: unknown }>) : [];
      const lastUser = [...anthropicMessages].reverse().find((message) => message.role === "user");
      record.userMessage = messageText(lastUser?.content);
      record.userImage = await messageImage(lastUser?.content);
      const fixture = llmFixtureFor(str(body.system), record.userMessage);
      return send(res, 200, {
        id: `msg_${randomUUID()}`,
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "text", text: JSON.stringify(fixture) }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1200, output_tokens: 900 },
      });
    }

    if (isFalQueue && method === "POST" && rest.length > 1) {
      const model = rest.slice(1);
      record.model = model;
      noteVideo("fal", model, body);
      const failed = settings.videoQueueError === true;
      const result = failed ? null : falResponse(await runMediaModel(model, body, settings), body.seed);
      const id = randomUUID().replace(/-/g, "");
      queued.set(id, { result, failed, submittedAtMs: performance.now(), statusChecks: 0, cancelled: false });
      // Like the real API, the follow-up URLs name the app (two path segments), not the full model path
      const base = `${origin}/fal-queue/${model.split("/").slice(0, 2).join("/")}/requests/${id}`;
      return send(res, 200, {
        status: "IN_QUEUE",
        request_id: id,
        response_url: base,
        status_url: `${base}/status`,
        cancel_url: `${base}/cancel`,
      });
    }

    if (provider === "fal" && method === "POST" && rest.length > 1) {
      const model = rest.slice(1);
      record.model = model;
      noteInpaint(provider, model, body);
      noteVideo(provider, model, body);
      return send(res, 200, falResponse(await runMediaModel(model, body, settings), body.seed));
    }

    if (provider === "replicate") {
      const create = rest.match(/^\/v1\/models\/(.+)\/predictions$/);
      // Community models are created through /v1/predictions with a version id
      const byVersion = method === "POST" && rest === "/v1/predictions";
      if (byVersion && !STUB_REPLICATE_VERSIONS[str(body.version)]) {
        throw new StubHttpError(422, "provider stub: unknown or missing model version");
      }
      if (method === "POST" && (create || byVersion)) {
        const model = create ? create[1] : STUB_REPLICATE_VERSIONS[str(body.version)];
        record.model = model;
        const input = (body.input ?? {}) as Record<string, unknown>;
        noteInpaint(provider, model, replicateInput(input));
        noteVideo(provider, model, replicateInput(input));
        const result = await runMediaModel(model, replicateInput(input), settings);
        const id = randomUUID().replace(/-/g, "");
        const done = {
          id,
          model,
          status: "succeeded",
          input: summarise(input),
          // Depth Anything V2 answers with two pictures; every other model with one URL
          output:
            result.kind === "depth" && /depth-anything-v2/.test(model)
              ? { color_depth: result.colourUrl, grey_depth: result.url }
              : result.url,
          error: null,
          urls: {
            get: `${origin}/replicate/v1/predictions/${id}`,
            cancel: `${origin}/replicate/v1/predictions/${id}/cancel`,
          },
        };
        predictions.set(id, done);
        // Like the real API: without "Prefer: wait" the answer comes back unfinished and is polled.
        const waits = typeof req.headers.prefer === "string" && req.headers.prefer.startsWith("wait");
        return send(res, 201, waits ? done : { ...done, status: "starting", output: null });
      }
      const poll = rest.match(/^\/v1\/predictions\/([a-z0-9]+)$/);
      if (method === "GET" && poll) {
        const found = predictions.get(poll[1]);
        if (!found) throw new StubHttpError(404, "provider stub: unknown prediction");
        return send(res, 200, found);
      }
      const cancel = rest.match(/^\/v1\/predictions\/([a-z0-9]+)\/cancel$/);
      if (method === "POST" && cancel) {
        const found = predictions.get(cancel[1]);
        if (!found) throw new StubHttpError(404, "provider stub: unknown prediction");
        const canceled = { ...found, status: "canceled", output: null };
        predictions.set(cancel[1], canceled);
        return send(res, 200, canceled);
      }
    }

    throw new StubHttpError(404, `provider stub: no route for ${method} ${pathname}`);
  }

  const server = http.createServer((req, res) => {
    const record: StubRequestRecord = {
      provider: "unknown",
      method: req.method ?? "GET",
      path: new URL(req.url ?? "/", "http://stub").pathname,
      model: null,
      authorized: false,
      status: 0,
      body: null,
      receivedAtMs: performance.now(),
      finishedAtMs: null,
      closedByClient: false,
    };
    requests.push(record);
    res.on("finish", () => {
      record.status = res.statusCode;
      record.finishedAtMs = performance.now();
    });
    res.on("close", () => {
      if (!res.writableFinished) record.closedByClient = true;
    });
    handle(req, res, record).catch((error: unknown) => {
      const status = error instanceof StubHttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        send(res, status, { error: { message }, detail: message });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options?.port ?? 0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;

  return {
    url: origin,
    port,
    requests,
    inpaintCalls,
    videoCalls,
    set(next) {
      settings = { ...settings, ...next };
    },
    fail: addFailure,
    delay: addDelay,
    reset() {
      requests.length = 0;
      inpaintCalls.length = 0;
      videoCalls.length = 0;
      failures = [];
      delays = [];
      settings = {};
    },
    env() {
      return {
        OPENAI_API_KEY: apiKey,
        OPENAI_BASE_URL: `${origin}/openai/v1`,
        ANTHROPIC_API_KEY: apiKey,
        ANTHROPIC_BASE_URL: `${origin}/anthropic/v1`,
        FAL_KEY: apiKey,
        FAL_BASE_URL: `${origin}/fal`,
        FAL_QUEUE_BASE_URL: `${origin}/fal-queue`,
        REPLICATE_API_TOKEN: apiKey,
        REPLICATE_BASE_URL: `${origin}/replicate/v1`,
      };
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
