export type AIProviderName = "fal" | "replicate";

export type AIOperation =
  | "tile_image"
  | "upscale_4k"
  | "tile_inpaint"
  | "depth_map"
  | "remove_bg"
  | "video_gen"
  | "foley_audio";

export type CircuitState = "closed" | "open" | "half-open";

export interface CircuitBreakerConfig {
  failureThreshold?: number;
  resetTimeoutMs?: number;
  halfOpenMaxAttempts?: number;
  /** Longest time a call waits for a half-open trial call to report back before it is skipped. */
  probeWaitTimeoutMs?: number;
}

export interface CircuitBreakerStats {
  state: CircuitState;
  failureCount: number;
  successCount: number;
  lastFailureTime: number | null;
}

// ---------------------------------------------------------------------------
// 1. Image Generation (tile_image)
// ---------------------------------------------------------------------------
export interface GenerateImageOptions {
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  seed?: number;
  width?: number;
  height?: number;
  numInferenceSteps?: number;
  guidanceScale?: number;
  model?: string;
  projectId?: string | null;
  gridId?: string | null;
  fetchFn?: typeof fetch;
  preferredProvider?: AIProviderName;
}

export interface GenerateImageResult {
  imageUrl: string;
  seed?: number;
  width: number;
  height: number;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

// ---------------------------------------------------------------------------
// 2. ControlNet Tile Upscaling (upscale_4k)
// ---------------------------------------------------------------------------
export interface UpscaleTileOptions {
  imageUrl: string;
  scaleFactor?: number;
  resolutionTier?: "1K" | "2K" | "4K";
  /** Face restoration. Replicate real-esrgan has an input for it; Fal clarity-upscaler has none. */
  faceEnhance?: boolean;
  prompt?: string;
  negativePrompt?: string;
  guidanceScale?: number;
  /** Denoise strength, 0 to 1: how much new detail the model may invent (Fal `creativity`). */
  creativity?: number;
  /** ControlNet tile strength, 0 to 1: how closely the result follows the source (Fal `resemblance`). */
  resemblance?: number;
  model?: string;
  projectId?: string | null;
  gridId?: string | null;
  fetchFn?: typeof fetch;
  preferredProvider?: AIProviderName;
}

export interface UpscaleTileResult {
  imageUrl: string;
  scaleFactor: number;
  width?: number;
  height?: number;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

// ---------------------------------------------------------------------------
// 3. Masked Inpainting (tile_inpaint)
// ---------------------------------------------------------------------------
export interface InpaintTileOptions {
  /** The picture to edit. */
  imageUrl: string;
  /** Same size as the picture; white is repainted, black is kept. Soften its edge before the call if wanted. */
  maskUrl: string;
  prompt: string;
  seed?: number;
  model?: string;
  projectId?: string | null;
  gridId?: string | null;
  fetchFn?: typeof fetch;
  preferredProvider?: AIProviderName;
}

export interface InpaintTileResult {
  imageUrl: string;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

// ---------------------------------------------------------------------------
// 4. Depth Map Estimation (depth_map)
// ---------------------------------------------------------------------------
export interface EstimateDepthOptions {
  imageUrl: string;
  outputFormat?: "png" | "raw";
  model?: string;
  projectId?: string | null;
  gridId?: string | null;
  fetchFn?: typeof fetch;
  preferredProvider?: AIProviderName;
}

export interface EstimateDepthResult {
  depthMapUrl: string;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

// ---------------------------------------------------------------------------
// 5. Background Removal (remove_bg)
// ---------------------------------------------------------------------------
export interface RemoveBackgroundOptions {
  imageUrl: string;
  outputFormat?: "png" | "webp";
  model?: string;
  projectId?: string | null;
  gridId?: string | null;
  fetchFn?: typeof fetch;
  preferredProvider?: AIProviderName;
}

export interface RemoveBackgroundResult {
  cutoutImageUrl: string;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

// ---------------------------------------------------------------------------
// 6. Image-to-Video (video_gen)
// ---------------------------------------------------------------------------
export interface GenerateVideoOptions {
  startImageUrl: string;
  endImageUrl?: string;
  prompt?: string;
  negativePrompt?: string;
  /** Seconds asked of the model. Kling renders 5 or 10; anything under 10 is sent as 5. */
  durationSeconds?: number;
  /** How closely the model follows the prompt, 0 to 1 (Fal Kling `cfg_scale`). */
  cfgScale?: number;
  model?: string;
  projectId?: string | null;
  gridId?: string | null;
  fetchFn?: typeof fetch;
  preferredProvider?: AIProviderName;
}

export interface GenerateVideoResult {
  videoUrl: string;
  durationSeconds: number;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

// ---------------------------------------------------------------------------
// 7. Ambient Foley Audio (foley_audio)
// ---------------------------------------------------------------------------
export interface GenerateFoleyOptions {
  prompt: string;
  durationSeconds?: number;
  referenceVideoUrl?: string;
  model?: string;
  projectId?: string | null;
  gridId?: string | null;
  fetchFn?: typeof fetch;
  preferredProvider?: AIProviderName;
}

export interface GenerateFoleyResult {
  audioUrl: string;
  durationSeconds: number;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
  estimatedUsd: number;
}

// ---------------------------------------------------------------------------
// Adapter Interface
// ---------------------------------------------------------------------------
export interface AIProviderAdapter {
  readonly name: AIProviderName;
  /** True when the credentials this adapter needs are present. Unconfigured adapters are never called. */
  isConfigured(): boolean;
  generateImage(options: GenerateImageOptions): Promise<GenerateImageResult>;
  upscaleTile(options: UpscaleTileOptions): Promise<UpscaleTileResult>;
  inpaintTile(options: InpaintTileOptions): Promise<InpaintTileResult>;
  estimateDepth(options: EstimateDepthOptions): Promise<EstimateDepthResult>;
  removeBackground(options: RemoveBackgroundOptions): Promise<RemoveBackgroundResult>;
  generateVideo(options: GenerateVideoOptions): Promise<GenerateVideoResult>;
  generateFoley(options: GenerateFoleyOptions): Promise<GenerateFoleyResult>;
}

// ---------------------------------------------------------------------------
// Error Classes
// ---------------------------------------------------------------------------
export class CircuitBreakerOpenError extends Error {
  public readonly provider: AIProviderName;
  constructor(provider: AIProviderName, message?: string) {
    super(message || `Circuit breaker for provider '${provider}' is currently OPEN.`);
    this.name = "CircuitBreakerOpenError";
    this.provider = provider;
  }
}

export interface ProviderErrorDetail {
  provider: AIProviderName;
  error: Error | string;
  skippedDueToCircuit?: boolean;
}

export class AIProviderFailoverError extends Error {
  public readonly operation: AIOperation;
  public readonly providerErrors: ProviderErrorDetail[];

  constructor(operation: AIOperation, providerErrors: ProviderErrorDetail[]) {
    const summary = providerErrors
      .map((p) => `[${p.provider}: ${p.skippedDueToCircuit ? "circuit open" : (p.error instanceof Error ? p.error.message : String(p.error))}]`)
      .join(", ");
    super(`All AI providers failed for operation '${operation}': ${summary}`);
    this.name = "AIProviderFailoverError";
    this.operation = operation;
    this.providerErrors = providerErrors;
  }
}
