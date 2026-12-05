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
import { withProviderDeadline } from "./request-timeout";

export class FalProviderAdapter implements AIProviderAdapter {
  public readonly name: AIProviderName = "fal";
  private readonly defaultFetchFn: typeof fetch;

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
  // 6. Image-to-Video (video_gen) — default: fal-ai/kling-video/v1/standard/image-to-video
  // ---------------------------------------------------------------------------
  public async generateVideo(options: GenerateVideoOptions): Promise<GenerateVideoResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/kling-video/v1/standard/image-to-video";
    const durationSeconds = options.durationSeconds ?? 5;

    const payload = {
      prompt: options.prompt ?? "cinematic camera trajectory, smooth motion",
      image_url: options.startImageUrl,
      tail_image_url: options.endImageUrl,
      duration: durationSeconds >= 10 ? "10" : "5",
    };

    const data = await this.callModel<{
      video?: { url: string };
    }>("video_gen", "Video generation", model, payload, fetchFn, apiKey);

    const videoUrl = data.video?.url;
    if (!videoUrl) {
      throw new Error(`[Fal.ai] Response missing video URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.20;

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
