import {
  AIOperation,
  AIProviderAdapter,
  AIProviderName,
  GenerateImageOptions,
  GenerateImageResult,
  UpscaleTileOptions,
  UpscaleTileResult,
  InpaintTileOptions,
  InpaintTileResult,
  EstimateDepthOptions,
  EstimateDepthResult,
  RemoveBackgroundOptions,
  RemoveBackgroundResult,
  GenerateVideoOptions,
  GenerateVideoResult,
  GenerateFoleyOptions,
  GenerateFoleyResult,
} from "./types";
import { getProviderBaseUrl } from "../endpoints";
import { AIProviderTimeoutError } from "../errors";
import { withProviderDeadline } from "./request-timeout";

const CANCEL_TIMEOUT_MS = 5_000;

/** Kling 1.0 Standard image-to-video; takes an optional end frame (`tail_image_url`). Model page read 2026-12-05. */
export const FAL_VIDEO_MODEL = "fal-ai/kling-video/v1/standard/image-to-video";
/** Price on the model page, per second of video. */
export const FAL_VIDEO_USD_PER_SECOND = 0.045;

/** Waits `ms`, or rejects with the signal's reason as soon as it is aborted. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export class FalProviderAdapter implements AIProviderAdapter {
  public readonly name: AIProviderName = "fal";
  private readonly defaultFetchFn: typeof fetch;
  /** Pause between two status checks of a queued request. */
  public pollIntervalMs: number = 1000;

  constructor(fetchFn?: typeof fetch) {
    this.defaultFetchFn = fetchFn ?? globalThis.fetch;
  }

  public isConfigured(): boolean {
    return Boolean(process.env.FAL_KEY);
  }

  private getApiKey(): string {
    const key = process.env.FAL_KEY;
    if (!key) {
      throw new Error("Missing FAL_KEY environment variable for Fal.ai provider.");
    }
    return key;
  }

  private getFetch(optionsFetchFn?: typeof fetch): typeof fetch {
    return optionsFetchFn ?? this.defaultFetchFn;
  }

  /**
   * One synchronous model call: POST, status check and body read, all under the deadline of the
   * operation (see `request-timeout.ts`). The request is aborted when the deadline passes.
   */
  private callModel<T>(
    operation: AIOperation,
    label: string,
    model: string,
    payload: Record<string, unknown>,
    fetchFn: typeof fetch,
    apiKey: string
  ): Promise<T> {
    return withProviderDeadline("fal", operation, async (signal) => {
      const res = await fetchFn(`${getProviderBaseUrl("fal")}/${model}`, {
        method: "POST",
        headers: {
          Authorization: `Key ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal,
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`[Fal.ai] ${label} failed (${res.status}): ${errText}`);
      }

      return (await res.json()) as T;
    });
  }

  /**
   * One model call through Fal's queue API, for models that render for minutes: submit, poll the
   * status URL until the request is `COMPLETED`, then read the result. All of it runs under the
   * one deadline of the operation; when the deadline passes, a request that was submitted is
   * cancelled (best effort) so it does not keep rendering unseen.
   *
   * The status, result and cancel URLs come from the submit answer. They are only followed when
   * they point at the queue's own origin, because the API key is sent with them.
   */
  private async callQueuedModel<T>(
    operation: AIOperation,
    label: string,
    model: string,
    payload: Record<string, unknown>,
    fetchFn: typeof fetch,
    apiKey: string
  ): Promise<T> {
    const headers = { Authorization: `Key ${apiKey}` };
    let cancelUrl: string | null = null;
    let finished = false;

    try {
      return await withProviderDeadline("fal", operation, async (signal) => {
        const queueBase = getProviderBaseUrl("fal_queue");
        const queueOrigin = new URL(queueBase).origin;
        const sameOrigin = (value: unknown, name: string): string => {
          let origin: string | null = null;
          if (typeof value === "string") {
            try {
              origin = new URL(value).origin;
            } catch {
              origin = null;
            }
          }
          if (origin !== queueOrigin) {
            throw new Error(`[Fal.ai] ${label}: the queue answered with a ${name} outside ${queueOrigin}; it is not followed`);
          }
          return value as string;
        };

        const submit = await fetchFn(`${queueBase}/${model}`, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal,
        });
        if (!submit.ok) {
          throw new Error(`[Fal.ai] ${label} failed (${submit.status}): ${await submit.text()}`);
        }
        const queued = (await submit.json()) as {
          request_id?: string;
          status_url?: string;
          response_url?: string;
          cancel_url?: string;
        };
        const statusUrl = sameOrigin(queued.status_url, "status_url");
        const responseUrl = sameOrigin(queued.response_url, "response_url");
        try {
          cancelUrl = sameOrigin(queued.cancel_url, "cancel_url");
        } catch {
          cancelUrl = null;
        }

        // No attempt cap: the deadline ends the loop.
        for (;;) {
          const poll = await fetchFn(statusUrl, { headers, signal });
          if (!poll.ok) {
            throw new Error(`[Fal.ai] ${label} status check failed (${poll.status}): ${await poll.text()}`);
          }
          const status = (await poll.json()) as { status?: string; error?: unknown };
          if (status.status === "COMPLETED") {
            finished = true;
            if (status.error) {
              const detail = typeof status.error === "string" ? status.error : JSON.stringify(status.error);
              throw new Error(`[Fal.ai] ${label} failed in the queue: ${detail}`);
            }
            break;
          }
          if (status.status !== "IN_QUEUE" && status.status !== "IN_PROGRESS") {
            throw new Error(`[Fal.ai] ${label}: unexpected queue status ${JSON.stringify(status.status)}`);
          }
          await sleep(this.pollIntervalMs, signal);
          signal.throwIfAborted();
        }

        const result = await fetchFn(responseUrl, { headers, signal });
        if (!result.ok) {
          throw new Error(`[Fal.ai] ${label} failed (${result.status}): ${await result.text()}`);
        }
        return (await result.json()) as T;
      });
    } catch (err) {
      if (err instanceof AIProviderTimeoutError && cancelUrl && !finished) {
        this.cancelQueued(cancelUrl, fetchFn, apiKey);
      }
      throw err;
    }
  }

  /** Best effort, not awaited by the caller: one cancel request with its own short deadline. */
  private cancelQueued(cancelUrl: string, fetchFn: typeof fetch, apiKey: string): void {
    void Promise.resolve()
      .then(() =>
        fetchFn(cancelUrl, {
          method: "PUT",
          headers: { Authorization: `Key ${apiKey}` },
          signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS),
        })
      )
      .then((res) => res.body?.cancel())
      .catch(() => undefined);
  }

  // ---------------------------------------------------------------------------
  // 1. Image Generation (tile_image) — default: fal-ai/flux-pro
  // ---------------------------------------------------------------------------
  public async generateImage(options: GenerateImageOptions): Promise<GenerateImageResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/flux-pro";

    const width = options.width ?? (options.aspectRatio === "9:16" ? 720 : 1280);
    const height = options.height ?? (options.aspectRatio === "9:16" ? 1280 : 720);

    const payload = {
      prompt: options.prompt,
      negative_prompt: options.negativePrompt,
      image_size: { width, height },
      seed: options.seed,
      num_inference_steps: options.numInferenceSteps ?? 28,
      guidance_scale: options.guidanceScale ?? 3.5,
      enable_safety_checker: false,
    };

    const data = await this.callModel<{
      images?: Array<{ url: string; width?: number; height?: number }>;
      seed?: number;
    }>("tile_image", "Image generation", model, payload, fetchFn, apiKey);

    const firstImage = data.images?.[0];
    if (!firstImage?.url) {
      throw new Error(`[Fal.ai] Response missing image URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.05; // Standard Fal Flux-Pro inference pricing

    return {
      imageUrl: firstImage.url,
      seed: data.seed ?? options.seed,
      width: firstImage.width ?? width,
      height: firstImage.height ?? height,
      provider: "fal",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 2. ControlNet Tile Upscaling (upscale_4k) — default: fal-ai/clarity-upscaler
  // ---------------------------------------------------------------------------
  public async upscaleTile(options: UpscaleTileOptions): Promise<UpscaleTileResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/clarity-upscaler";
    const scaleFactor = options.scaleFactor ?? 2;

    // Field names as on the model's schema page: `upscale_factor`, `creativity` (denoise) and
    // `resemblance` (ControlNet strength). The model has no face-restoration input, so
    // `options.faceEnhance` is not sent; the caller expresses it through the prompt.
    const payload: Record<string, unknown> = {
      image_url: options.imageUrl,
      upscale_factor: scaleFactor,
      prompt: options.prompt ?? "masterpiece, ultra-detailed, 8k resolution, photorealistic",
      negative_prompt: options.negativePrompt ?? "blurry, low quality, artifacts, noisy",
      guidance_scale: options.guidanceScale ?? 4.0,
    };
    if (options.creativity !== undefined) payload.creativity = options.creativity;
    if (options.resemblance !== undefined) payload.resemblance = options.resemblance;

    const data = await this.callModel<{
      image?: { url: string; width?: number; height?: number };
      images?: Array<{ url: string; width?: number; height?: number }>;
    }>("upscale_4k", "Upscaling", model, payload, fetchFn, apiKey);

    const imageUrl = data.image?.url ?? data.images?.[0]?.url;
    if (!imageUrl) {
      throw new Error(`[Fal.ai] Response missing upscaled image URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.03;

    return {
      imageUrl,
      scaleFactor,
      width: data.image?.width,
      height: data.image?.height,
      provider: "fal",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Masked Inpainting (tile_inpaint) — default: fal-ai/flux-pro/v1/fill (FLUX.1 Fill [pro])
  // ---------------------------------------------------------------------------
  public async inpaintTile(options: InpaintTileOptions): Promise<InpaintTileResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/flux-pro/v1/fill";

    // The fill endpoint takes no mask blur and no negative prompt; image and mask must have the
    // same size. PNG output, because the default is JPEG.
    const payload = {
      image_url: options.imageUrl,
      mask_url: options.maskUrl,
      prompt: options.prompt,
      seed: options.seed,
      output_format: "png",
    };

    const data = await this.callModel<{
      image?: { url: string };
      images?: Array<{ url: string }>;
    }>("tile_inpaint", "Inpainting", model, payload, fetchFn, apiKey);

    const imageUrl = data.image?.url ?? data.images?.[0]?.url;
    if (!imageUrl) {
      throw new Error(`[Fal.ai] Response missing inpainted image URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.05;

    return {
      imageUrl,
      provider: "fal",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 4. Depth Map Estimation (depth_map) — default: fal-ai/image-preprocessors/depth-anything/v2
  //    (Depth Anything V2; input `image_url`, output `image.url`, a PNG. `fal-ai/depth-anything-v2`
  //    is not a Fal endpoint. Model page read 2026-12-05.)
  // ---------------------------------------------------------------------------
  public async estimateDepth(options: EstimateDepthOptions): Promise<EstimateDepthResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/image-preprocessors/depth-anything/v2";

    const payload = {
      image_url: options.imageUrl,
    };

    const data = await this.callModel<{
      image?: { url: string };
    }>("depth_map", "Depth estimation", model, payload, fetchFn, apiKey);

    const depthMapUrl = data.image?.url;
    if (!depthMapUrl) {
      throw new Error(`[Fal.ai] Response missing depth map URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    // An estimate: the model page states no per-picture price
    const estimatedUsd = 0.005;

    return {
      depthMapUrl,
      provider: "fal",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 5. Background Removal (remove_bg) — default: fal-ai/bria/background/remove
  //    (BRIA background removal; input `image_url`, output `image.url`, a PNG, $0.018 per picture.
  //    `fal-ai/bria-rmbg` is not a Fal endpoint. Model page read 2026-12-05.)
  // ---------------------------------------------------------------------------
  public async removeBackground(options: RemoveBackgroundOptions): Promise<RemoveBackgroundResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/bria/background/remove";

    const payload = {
      image_url: options.imageUrl,
    };

    const data = await this.callModel<{
      image?: { url: string };
    }>("remove_bg", "Background removal", model, payload, fetchFn, apiKey);

    const cutoutImageUrl = data.image?.url;
    if (!cutoutImageUrl) {
      throw new Error(`[Fal.ai] Response missing cutout image URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.018;

    return {
      cutoutImageUrl,
      provider: "fal",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 6. Image-to-Video (video_gen) — default: fal-ai/kling-video/v1/standard/image-to-video, through
  //    the queue API. Input `prompt`, `image_url`, `tail_image_url`, `duration` "5" | "10",
  //    `negative_prompt`, `cfg_scale`; output `video.url`; $0.045 per second of video.
  // ---------------------------------------------------------------------------
  public async generateVideo(options: GenerateVideoOptions): Promise<GenerateVideoResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? FAL_VIDEO_MODEL;
    const durationSeconds = (options.durationSeconds ?? 5) >= 10 ? 10 : 5;

    const payload: Record<string, unknown> = {
      prompt: options.prompt ?? "cinematic camera trajectory, smooth motion",
      image_url: options.startImageUrl,
      duration: String(durationSeconds),
    };
    if (options.endImageUrl) payload.tail_image_url = options.endImageUrl;
    if (options.negativePrompt) payload.negative_prompt = options.negativePrompt;
    if (options.cfgScale !== undefined) payload.cfg_scale = options.cfgScale;

    const data = await this.callQueuedModel<{
      video?: { url: string };
    }>("video_gen", "Video generation", model, payload, fetchFn, apiKey);

    const videoUrl = data.video?.url;
    if (!videoUrl) {
      throw new Error(`[Fal.ai] Response missing video URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = Math.round(FAL_VIDEO_USD_PER_SECOND * durationSeconds * 1000) / 1000;

    return {
      videoUrl,
      durationSeconds,
      provider: "fal",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 7. Ambient Foley Audio (foley_audio) — default: fal-ai/mmaudio-v2
  // ---------------------------------------------------------------------------
  public async generateFoley(options: GenerateFoleyOptions): Promise<GenerateFoleyResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/mmaudio-v2";
    const durationSeconds = options.durationSeconds ?? 5;

    const payload = {
      prompt: options.prompt,
      duration: durationSeconds,
      video_url: options.referenceVideoUrl,
    };

    const data = await this.callModel<{
      audio?: { url: string };
    }>("foley_audio", "Foley audio generation", model, payload, fetchFn, apiKey);

    const audioUrl = data.audio?.url;
    if (!audioUrl) {
      throw new Error(`[Fal.ai] Response missing audio URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.02;

    return {
      audioUrl,
      durationSeconds,
      provider: "fal",
      model,
      latencyMs,
      estimatedUsd,
    };
  }
}
