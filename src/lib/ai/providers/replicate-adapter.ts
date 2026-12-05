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
/** Time kept between the end of the held create request and the deadline. */
const CREATE_WAIT_MARGIN_MS = 5_000;

/**
 * Seconds for `Prefer: wait` on the create request (the API accepts 1 to 60).
 *
 * Replicate holds the create request for that long before it answers with an unfinished
 * prediction. The hold must end before our deadline: only then is the prediction id known while
 * there is still time to poll and, at the deadline, to cancel. The margin is 5 s, or half the
 * deadline when that is shorter. A deadline under 2 s leaves no room for a margin: the wait is
 * then the 1 s minimum, and a prediction still running at the deadline is not cancelled.
 */
export function replicateCreateWaitSeconds(timeoutMs: number): number {
  const marginMs = Math.min(CREATE_WAIT_MARGIN_MS, timeoutMs / 2);
  return Math.min(60, Math.max(1, Math.floor((timeoutMs - marginMs) / 1000)));
}

/** Waits `ms`, or rejects with the signal's reason as soon as it is aborted. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  // Always a real timer, also for 0 ms: the poll loop must give the deadline timer a turn.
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

interface ReplicatePredictionResponse {
  id: string;
  status: "starting" | "processing" | "succeeded" | "failed" | "canceled";
  output?: string | string[] | { url?: string } | null;
  error?: string | null;
  urls?: {
    get: string;
    cancel: string;
  };
}

/** Depth Anything V2 on Replicate, pinned to the version current on 2026-12-05. */
export const REPLICATE_DEPTH_MODEL =
  "chenxwh/depth-anything-v2:b239ea33cff32bb7abb5db39ffe9a09c14cbc2894331d1ef66fe096eed88ebd4";

export class ReplicateProviderAdapter implements AIProviderAdapter {
  public readonly name: AIProviderName = "replicate";
  private readonly defaultFetchFn: typeof fetch;
  public pollIntervalMs: number = 500;

  constructor(fetchFn?: typeof fetch) {
    this.defaultFetchFn = fetchFn ?? globalThis.fetch;
  }

  public isConfigured(): boolean {
    return Boolean(process.env.REPLICATE_API_TOKEN);
  }

  private getApiKey(): string {
    const key = process.env.REPLICATE_API_TOKEN;
    if (!key) {
      throw new Error("Missing REPLICATE_API_TOKEN environment variable for Replicate provider.");
    }
    return key;
  }

  private getFetch(optionsFetchFn?: typeof fetch): typeof fetch {
    return optionsFetchFn ?? this.defaultFetchFn;
  }

  /**
   * Dispatches a prediction and polls until it leaves `starting` / `processing`. The create
   * request, every poll and every body read share the one deadline of the operation (see
   * `request-timeout.ts`). When the deadline passes, the requests are aborted and a prediction
   * that is still running is cancelled, so it does not keep running (and being billed) unseen.
   */
  private async runPrediction(
    operation: AIOperation,
    model: string,
    input: Record<string, unknown>,
    fetchFn: typeof fetch,
    apiKey: string
  ): Promise<ReplicatePredictionResponse> {
    let latest: ReplicatePredictionResponse | undefined;

    try {
      return await withProviderDeadline("replicate", operation, async (signal, timeoutMs) => {
        // "owner/name:version" names one version of a community model: those are created through
        // /predictions with the version id. A bare "owner/name" is an official model, which has
        // its own /models/{owner}/{name}/predictions endpoint.
        const versionAt = model.indexOf(":");
        const version = versionAt > 0 ? model.slice(versionAt + 1) : null;
        const endpoint = version
          ? `${getProviderBaseUrl("replicate")}/predictions`
          : `${getProviderBaseUrl("replicate")}/models/${model}/predictions`;
        // Ask the API to hold the create request until the prediction is done, ending early
        // enough that an unfinished prediction is known (and can be cancelled) before the deadline.
        const waitSeconds = replicateCreateWaitSeconds(timeoutMs);

        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            Prefer: `wait=${waitSeconds}`,
          },
          body: JSON.stringify(version ? { version, input } : { input }),
          signal,
        });

        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`[Replicate] Prediction creation failed (${res.status}): ${errText}`);
        }

        let prediction = (await res.json()) as ReplicatePredictionResponse;
        latest = prediction;

        // No attempt cap: the deadline ends the loop.
        while (prediction.status === "starting" || prediction.status === "processing") {
          const getUrl = prediction.urls?.get;
          if (!getUrl) {
            throw new Error(
              `[Replicate] Prediction ${prediction.id} is still ${prediction.status} and the response has no polling URL.`
            );
          }

          await sleep(this.pollIntervalMs, signal);
          signal.throwIfAborted();

          const pollRes = await fetchFn(getUrl, {
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
            signal,
          });

          if (!pollRes.ok) {
            const pollErr = await pollRes.text();
            throw new Error(`[Replicate] Polling failed (${pollRes.status}): ${pollErr}`);
          }

          prediction = (await pollRes.json()) as ReplicatePredictionResponse;
          latest = prediction;
        }

        if (prediction.status === "failed") {
          throw new Error(`[Replicate] Prediction failed: ${prediction.error || "Unknown error"}`);
        }

        if (prediction.status === "canceled") {
          throw new Error("[Replicate] Prediction was canceled.");
        }

        return prediction;
      });
    } catch (err) {
      if (err instanceof AIProviderTimeoutError && latest) {
        this.cancelPrediction(latest, fetchFn, apiKey);
      }
      throw err;
    }
  }

  /** Best effort, not awaited by the caller: one cancel request with its own short deadline. */
  private cancelPrediction(
    prediction: ReplicatePredictionResponse,
    fetchFn: typeof fetch,
    apiKey: string
  ): void {
    const cancelUrl = prediction.urls?.cancel;
    if (!cancelUrl || (prediction.status !== "starting" && prediction.status !== "processing")) {
      return;
    }
    void Promise.resolve()
      .then(() =>
        fetchFn(cancelUrl, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS),
        })
      )
      .then((res) => res.body?.cancel())
      .catch(() => undefined);
  }

  private extractSingleUrl(output: unknown): string {
    if (typeof output === "string" && output.length > 0) {
      return output;
    }
    if (Array.isArray(output) && output.length > 0 && typeof output[0] === "string") {
      return output[0];
    }
    if (output && typeof output === "object" && "url" in output && typeof (output as { url: unknown }).url === "string") {
      return (output as { url: string }).url;
    }
    throw new Error(`[Replicate] Unexpected or empty output structure: ${JSON.stringify(output)}`);
  }

  // ---------------------------------------------------------------------------
  // 1. Image Generation (tile_image) — default: black-forest-labs/flux-1.1-pro
  // ---------------------------------------------------------------------------
  public async generateImage(options: GenerateImageOptions): Promise<GenerateImageResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "black-forest-labs/flux-1.1-pro";

    const width = options.width ?? (options.aspectRatio === "9:16" ? 720 : 1280);
    const height = options.height ?? (options.aspectRatio === "9:16" ? 1280 : 720);

    const input: Record<string, unknown> = {
      prompt: options.prompt,
      aspect_ratio: options.aspectRatio ?? "16:9",
      output_format: "png",
    };

    if (options.seed !== undefined) {
      input.seed = options.seed;
    }

    const prediction = await this.runPrediction("tile_image", model, input, fetchFn, apiKey);
    const imageUrl = this.extractSingleUrl(prediction.output);

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.04;

    return {
      imageUrl,
      seed: options.seed,
      width,
      height,
      provider: "replicate",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 2. ControlNet Tile Upscaling (upscale_4k) — default: nightmareai/real-esrgan
  // ---------------------------------------------------------------------------
  public async upscaleTile(options: UpscaleTileOptions): Promise<UpscaleTileResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "nightmareai/real-esrgan";
    const scaleFactor = options.scaleFactor ?? 2;

    const input = {
      image: options.imageUrl,
      scale: scaleFactor,
      face_enhance: options.faceEnhance ?? false,
    };

    const prediction = await this.runPrediction("upscale_4k", model, input, fetchFn, apiKey);
    const imageUrl = this.extractSingleUrl(prediction.output);

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.01;

    return {
      imageUrl,
      scaleFactor,
      provider: "replicate",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Masked Inpainting (tile_inpaint) — default: black-forest-labs/flux-fill-pro
  // ---------------------------------------------------------------------------
  public async inpaintTile(options: InpaintTileOptions): Promise<InpaintTileResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "black-forest-labs/flux-fill-pro";

    const input: Record<string, unknown> = {
      image: options.imageUrl,
      mask: options.maskUrl,
      prompt: options.prompt,
      // The model's default output is JPEG
      output_format: "png",
    };

    if (options.seed !== undefined) {
      input.seed = options.seed;
    }

    const prediction = await this.runPrediction("tile_inpaint", model, input, fetchFn, apiKey);
    const imageUrl = this.extractSingleUrl(prediction.output);

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.05;

    return {
      imageUrl,
      provider: "replicate",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 4. Depth Map Estimation (depth_map) — default: chenxwh/depth-anything-v2 (a community model,
  //    so it is named with its version id; input `image`, output `{ color_depth, grey_depth }`.
  //    Model page read 2026-12-05; the pinned version will age.)
  // ---------------------------------------------------------------------------
  public async estimateDepth(options: EstimateDepthOptions): Promise<EstimateDepthResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? REPLICATE_DEPTH_MODEL;

    const input = {
      image: options.imageUrl,
    };

    const prediction = await this.runPrediction("depth_map", model, input, fetchFn, apiKey);
    // Depth Anything V2 answers with two pictures; the grey one is the depth map. Models that
    // answer with a single picture are read as before.
    const output: unknown = prediction.output;
    const greyDepth =
      output && typeof output === "object" && !Array.isArray(output)
        ? (output as { grey_depth?: unknown }).grey_depth
        : undefined;
    const depthMapUrl = this.extractSingleUrl(greyDepth ?? output);

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.005;

    return {
      depthMapUrl,
      provider: "replicate",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 5. Background Removal (remove_bg) — default: bria/remove-background (official model; input
  //    `image`, output one URL. Model page read 2026-12-05.)
  // ---------------------------------------------------------------------------
  public async removeBackground(options: RemoveBackgroundOptions): Promise<RemoveBackgroundResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "bria/remove-background";

    const input = {
      image: options.imageUrl,
    };

    const prediction = await this.runPrediction("remove_bg", model, input, fetchFn, apiKey);
    const cutoutImageUrl = this.extractSingleUrl(prediction.output);

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.005;

    return {
      cutoutImageUrl,
      provider: "replicate",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 6. Image-to-Video (video_gen) — default: kwaivgi/kling-v2.1. Input `start_image`, `end_image`
  //    (needs `mode: "pro"`), `prompt`, `negative_prompt`, `duration` 5 | 10. Field names and the
  //    price are from search snippets; the model page could not be read (2026-12-05).
  // ---------------------------------------------------------------------------
  public async generateVideo(options: GenerateVideoOptions): Promise<GenerateVideoResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "kwaivgi/kling-v2.1";
    const durationSeconds = (options.durationSeconds ?? 5) >= 10 ? 10 : 5;
    const mode = options.endImageUrl ? "pro" : "standard";

    const input: Record<string, unknown> = {
      start_image: options.startImageUrl,
      prompt: options.prompt ?? "cinematic camera trajectory",
      duration: durationSeconds,
      mode,
    };

    if (options.endImageUrl) {
      input.end_image = options.endImageUrl;
    }
    if (options.negativePrompt) {
      input.negative_prompt = options.negativePrompt;
    }

    const prediction = await this.runPrediction("video_gen", model, input, fetchFn, apiKey);
    const videoUrl = this.extractSingleUrl(prediction.output);

    const latencyMs = Math.round(performance.now() - startTime);
    // Unconfirmed per-second figures (standard 720p / pro 1080p)
    const estimatedUsd = Math.round(durationSeconds * (mode === "pro" ? 0.09 : 0.05) * 1000) / 1000;

    return {
      videoUrl,
      durationSeconds,
      provider: "replicate",
      model,
      latencyMs,
      estimatedUsd,
    };
  }

  // ---------------------------------------------------------------------------
  // 7. Ambient Foley Audio (foley_audio) — default: zsxkib/mmaudio
  // ---------------------------------------------------------------------------
  public async generateFoley(options: GenerateFoleyOptions): Promise<GenerateFoleyResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "zsxkib/mmaudio";
    const durationSeconds = options.durationSeconds ?? 5;

    const input: Record<string, unknown> = {
      prompt: options.prompt,
      duration: durationSeconds,
    };

    if (options.referenceVideoUrl) {
      input.video = options.referenceVideoUrl;
    }

    const prediction = await this.runPrediction("foley_audio", model, input, fetchFn, apiKey);
    const audioUrl = this.extractSingleUrl(prediction.output);

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.02;

    return {
      audioUrl,
      durationSeconds,
      provider: "replicate",
      model,
      latencyMs,
      estimatedUsd,
    };
  }
}
