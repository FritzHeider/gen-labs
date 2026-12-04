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

    const res = await fetchFn(`${getProviderBaseUrl("fal")}/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[Fal.ai] Image generation failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      images?: Array<{ url: string; width?: number; height?: number }>;
      seed?: number;
    };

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

    const payload = {
      image_url: options.imageUrl,
      scale: scaleFactor,
      prompt: options.prompt ?? "masterpiece, ultra-detailed, 8k resolution, photorealistic",
      negative_prompt: options.negativePrompt ?? "blurry, low quality, artifacts, noisy",
      guidance_scale: options.guidanceScale ?? 4.0,
      face_enhance: options.faceEnhance ?? false,
    };

    const res = await fetchFn(`${getProviderBaseUrl("fal")}/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[Fal.ai] Upscaling failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      image?: { url: string; width?: number; height?: number };
      images?: Array<{ url: string; width?: number; height?: number }>;
    };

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
  // 3. Masked Inpainting (tile_inpaint) — default: fal-ai/flux-fill
  // ---------------------------------------------------------------------------
  public async inpaintTile(options: InpaintTileOptions): Promise<InpaintTileResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/flux-fill";

    const payload = {
      image_url: options.imageUrl,
      mask_url: options.maskUrl,
      prompt: options.prompt,
      negative_prompt: options.negativePrompt,
      mask_blur: options.maskBlurPx ?? 4,
      seed: options.seed,
    };

    const res = await fetchFn(`${getProviderBaseUrl("fal")}/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[Fal.ai] Inpainting failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      image?: { url: string };
      images?: Array<{ url: string }>;
    };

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
  // 4. Depth Map Estimation (depth_map) — default: fal-ai/depth-anything-v2
  // ---------------------------------------------------------------------------
  public async estimateDepth(options: EstimateDepthOptions): Promise<EstimateDepthResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/depth-anything-v2";

    const payload = {
      image_url: options.imageUrl,
    };

    const res = await fetchFn(`${getProviderBaseUrl("fal")}/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[Fal.ai] Depth estimation failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      image?: { url: string };
      depth_map?: { url: string };
    };

    const depthMapUrl = data.depth_map?.url ?? data.image?.url;
    if (!depthMapUrl) {
      throw new Error(`[Fal.ai] Response missing depth map URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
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
  // 5. Background Removal (remove_bg) — default: fal-ai/bria-rmbg
  // ---------------------------------------------------------------------------
  public async removeBackground(options: RemoveBackgroundOptions): Promise<RemoveBackgroundResult> {
    const startTime = performance.now();
    const fetchFn = this.getFetch(options.fetchFn);
    const apiKey = this.getApiKey();
    const model = options.model ?? "fal-ai/bria-rmbg";

    const payload = {
      image_url: options.imageUrl,
    };

    const res = await fetchFn(`${getProviderBaseUrl("fal")}/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[Fal.ai] Background removal failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      image?: { url: string };
    };

    const cutoutImageUrl = data.image?.url;
    if (!cutoutImageUrl) {
      throw new Error(`[Fal.ai] Response missing cutout image URL for model ${model}`);
    }

    const latencyMs = Math.round(performance.now() - startTime);
    const estimatedUsd = 0.005;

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

    const res = await fetchFn(`${getProviderBaseUrl("fal")}/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[Fal.ai] Video generation failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      video?: { url: string };
    };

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

    const res = await fetchFn(`${getProviderBaseUrl("fal")}/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[Fal.ai] Foley audio generation failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as {
      audio?: { url: string };
    };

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
