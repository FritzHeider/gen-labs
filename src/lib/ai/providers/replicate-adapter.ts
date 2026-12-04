import {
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

export class ReplicateProviderAdapter implements AIProviderAdapter {
  public readonly name: AIProviderName = "replicate";
  private readonly defaultFetchFn: typeof fetch;
  public pollIntervalMs: number = 500;
  public maxPollAttempts: number = 60;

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
   * Helper that dispatches a prediction and polls until completion.
   */
  private async runPrediction(
    model: string,
    input: Record<string, unknown>,
    fetchFn: typeof fetch,
    apiKey: string
  ): Promise<ReplicatePredictionResponse> {
    const endpoint = `${getProviderBaseUrl("replicate")}/models/${model}/predictions`;

    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Prefer: "wait=60",
      },
      body: JSON.stringify({ input }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[Replicate] Prediction creation failed (${res.status}): ${errText}`);
    }

    let prediction = (await res.json()) as ReplicatePredictionResponse;

    let attempts = 0;
    while (
      (prediction.status === "starting" || prediction.status === "processing") &&
      attempts < this.maxPollAttempts
    ) {
      attempts++;
      if (this.pollIntervalMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
      }

      const getUrl = prediction.urls?.get;
      if (!getUrl) {
        break;
      }

      const pollRes = await fetchFn(getUrl, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      });

      if (!pollRes.ok) {
        const pollErr = await pollRes.text();
        throw new Error(`[Replicate] Polling failed (${pollRes.status}): ${pollErr}`);
      }

      prediction = (await pollRes.json()) as ReplicatePredictionResponse;
    }

    if (prediction.status === "failed") {
      throw new Error(`[Replicate] Prediction failed: ${prediction.error || "Unknown error"}`);
    }

    if (prediction.status === "canceled") {
      throw new Error("[Replicate] Prediction was canceled.");
    }

    return prediction;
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

    const prediction = await this.runPrediction(model, input, fetchFn, apiKey);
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

    const prediction = await this.runPrediction(model, input, fetchFn, apiKey);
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
    };

    if (options.seed !== undefined) {
      input.seed = options.seed;
    }

    const prediction = await this.runPrediction(model, input, fetchFn, apiKey);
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
  // 4. Depth Map Estimation (depth_map) — default: cjwbw/depth-anything
  // ---------------------------------------------------------------------------
  public async estimateDepth(options: EstimateDepthOptions): Promise<EstimateDepthResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "cjwbw/depth-anything";

    const input = {
      image: options.imageUrl,
    };

    const prediction = await this.runPrediction(model, input, fetchFn, apiKey);
    const depthMapUrl = this.extractSingleUrl(prediction.output);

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
  // 5. Background Removal (remove_bg) — default: lucataco/remove-bg
  // ---------------------------------------------------------------------------
  public async removeBackground(options: RemoveBackgroundOptions): Promise<RemoveBackgroundResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "lucataco/remove-bg";

    const input = {
      image: options.imageUrl,
    };

    const prediction = await this.runPrediction(model, input, fetchFn, apiKey);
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
  // 6. Image-to-Video (video_gen) — default: kwaivgi/kling-v1.6-standard
  // ---------------------------------------------------------------------------
  public async generateVideo(options: GenerateVideoOptions): Promise<GenerateVideoResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "kwaivgi/kling-v1.6-standard";
    const durationSeconds = options.durationSeconds ?? 5;

    const input: Record<string, unknown> = {
      start_image: options.startImageUrl,
      prompt: options.prompt ?? "cinematic camera trajectory",
      duration: durationSeconds,
    };

    if (options.endImageUrl) {
      input.end_image = options.endImageUrl;
    }

    const prediction = await this.runPrediction(model, input, fetchFn, apiKey);
    const videoUrl = this.extractSingleUrl(prediction.output);

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.25;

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

    const prediction = await this.runPrediction(model, input, fetchFn, apiKey);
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
