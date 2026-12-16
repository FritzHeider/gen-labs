import { logProviderUsage } from "@/lib/db/repositories/telemetry-repository";
import { CircuitBreaker } from "./circuit-breaker";
import { FalProviderAdapter } from "./fal-adapter";
import { ReplicateProviderAdapter } from "./replicate-adapter";
import { AIProviderEndpointError, AIProviderNotConfiguredError } from "../errors";
import {
  AIOperation,
  AIProviderAdapter,
  AIProviderFailoverError,
  AIProviderName,
  CircuitBreakerConfig,
  CircuitBreakerOpenError,
  EstimateDepthOptions,
  EstimateDepthResult,
  GenerateFoleyOptions,
  GenerateFoleyResult,
  GenerateImageOptions,
  GenerateImageResult,
  GenerateVideoOptions,
  GenerateVideoResult,
  InpaintTileOptions,
  InpaintTileResult,
  ProviderErrorDetail,
  RemoveBackgroundOptions,
  RemoveBackgroundResult,
  UpscaleTileOptions,
  UpscaleTileResult,
} from "./types";

const IMAGE_KEY_VARIABLES = ["FAL_KEY", "REPLICATE_API_TOKEN"];

export interface AIProviderRegistryOptions {
  circuitBreakerConfig?: CircuitBreakerConfig;
  falAdapter?: AIProviderAdapter;
  replicateAdapter?: AIProviderAdapter;
}

export class AIProviderRegistry {
  private readonly circuitBreaker: CircuitBreaker;
  private readonly falAdapter: AIProviderAdapter;
  private readonly replicateAdapter: AIProviderAdapter;

  constructor(options?: AIProviderRegistryOptions) {
    this.circuitBreaker = new CircuitBreaker(options?.circuitBreakerConfig);
    this.falAdapter = options?.falAdapter ?? new FalProviderAdapter();
    this.replicateAdapter = options?.replicateAdapter ?? new ReplicateProviderAdapter();
  }

  /** True when at least one image provider has its credentials set. */
  public isConfigured(): boolean {
    return this.falAdapter.isConfigured() || this.replicateAdapter.isConfigured();
  }

  public getCircuitBreaker(): CircuitBreaker {
    return this.circuitBreaker;
  }

  public getAdapter(name: AIProviderName): AIProviderAdapter {
    switch (name) {
      case "fal":
        return this.falAdapter;
      case "replicate":
        return this.replicateAdapter;
    }
  }

  /**
   * Core orchestrator method: attempts primary provider, monitors circuit breaker,
   * falls back to secondary provider upon failure, logs telemetry, and returns the result.
   */
  public async executeWithFailover<
    TOpts extends {
      projectId?: string | null;
      gridId?: string | null;
      preferredProvider?: AIProviderName;
      fetchFn?: typeof fetch;
    },
    TRes extends {
      provider: AIProviderName;
      latencyMs: number;
      estimatedUsd: number;
    }
  >(
    operation: AIOperation,
    options: TOpts,
    run: (adapter: AIProviderAdapter) => Promise<TRes>
  ): Promise<TRes> {
    // Providers without credentials are left out entirely: they are not called, do not count
    // against their circuit breaker and leave no telemetry row.
    const orderedAdapters: AIProviderAdapter[] =
      options.preferredProvider === "replicate"
        ? [this.replicateAdapter, this.falAdapter]
        : [this.falAdapter, this.replicateAdapter];
    const candidateAdapters = orderedAdapters.filter((adapter) => adapter.isConfigured());

    if (candidateAdapters.length === 0) {
      throw new AIProviderNotConfiguredError("image", IMAGE_KEY_VARIABLES);
    }

    const errors: ProviderErrorDetail[] = [];

    for (const adapter of candidateAdapters) {
      const providerName = adapter.name;

      // Ask the circuit breaker. While another call is the trial call of a half-open circuit
      // this waits for its outcome instead of being refused.
      const permit = await this.circuitBreaker.acquire(providerName);
      if (!permit) {
        errors.push({
          provider: providerName,
          error: new CircuitBreakerOpenError(providerName),
          skippedDueToCircuit: true,
        });
        continue;
      }

      const attemptStart = performance.now();
      try {
        let result: TRes;
        try {
          result = await run(adapter);
        } catch (err) {
          // A broken base URL setting is our own misconfiguration: it says nothing about the
          // provider's health, so it does not touch the circuit breaker or the usage log.
          if (err instanceof AIProviderEndpointError) {
            permit.release();
            throw err;
          }
          const latencyMs = Math.round(performance.now() - attemptStart);
          permit.failure(err);

          try {
            await logProviderUsage({
              projectId: options.projectId,
              gridId: options.gridId,
              operation,
              provider: providerName,
              latencyMs,
              estimatedUsd: 0,
              success: false,
            });
          } catch {
            // Ignore telemetry DB errors on failed provider
          }

          errors.push({
            provider: providerName,
            error: err instanceof Error ? err : new Error(String(err)),
          });
          continue;
        }

        const latencyMs = result.latencyMs || Math.round(performance.now() - attemptStart);
        permit.success();

        try {
          await logProviderUsage({
            projectId: options.projectId,
            gridId: options.gridId,
            operation,
            provider: providerName,
            latencyMs,
            estimatedUsd: result.estimatedUsd,
            success: true,
          });
        } catch {
          // Keep execution intact if logging fails
        }

        return result;
      } finally {
        // Whatever path left the attempt, the permit is given back (a no-op once reported), so
        // a trial call can never leave the circuit half-open with its slot taken.
        permit.release();
      }
    }

    // If all providers failed or were circuit-blocked
    throw new AIProviderFailoverError(operation, errors);
  }

  // ---------------------------------------------------------------------------
  // Unified Provider Execution Methods
  // ---------------------------------------------------------------------------
  public async generateImage(options: GenerateImageOptions): Promise<GenerateImageResult> {
    return this.executeWithFailover("tile_image", options, (adapter) =>
      adapter.generateImage(options)
    );
  }

  public async upscaleTile(options: UpscaleTileOptions): Promise<UpscaleTileResult> {
    return this.executeWithFailover("upscale_4k", options, (adapter) =>
      adapter.upscaleTile(options)
    );
  }

  public async inpaintTile(options: InpaintTileOptions): Promise<InpaintTileResult> {
    return this.executeWithFailover("tile_inpaint", options, (adapter) =>
      adapter.inpaintTile(options)
    );
  }

  public async estimateDepth(options: EstimateDepthOptions): Promise<EstimateDepthResult> {
    return this.executeWithFailover("depth_map", options, (adapter) =>
      adapter.estimateDepth(options)
    );
  }

  public async removeBackground(options: RemoveBackgroundOptions): Promise<RemoveBackgroundResult> {
    return this.executeWithFailover("remove_bg", options, (adapter) =>
      adapter.removeBackground(options)
    );
  }

  public async generateVideo(options: GenerateVideoOptions): Promise<GenerateVideoResult> {
    return this.executeWithFailover("video_gen", options, (adapter) =>
      adapter.generateVideo(options)
    );
  }

  public async generateFoley(options: GenerateFoleyOptions): Promise<GenerateFoleyResult> {
    return this.executeWithFailover("foley_audio", options, (adapter) =>
      adapter.generateFoley(options)
    );
  }
}

// Global Singleton Instance
export const aiRegistry = new AIProviderRegistry();

/** True when at least one image provider has its credentials set. */
export function isImageProviderConfigured(): boolean {
  return aiRegistry.isConfigured();
}

/** Throws `AIProviderNotConfiguredError` when no image provider has its credentials set. */
export function assertImageProviderConfigured(): void {
  if (!aiRegistry.isConfigured()) {
    throw new AIProviderNotConfiguredError("image", IMAGE_KEY_VARIABLES);
  }
}

export function getCircuitBreaker(): CircuitBreaker {
  return aiRegistry.getCircuitBreaker();
}

export function resetCircuitBreaker(provider?: string): void {
  aiRegistry.getCircuitBreaker().reset(provider);
}

// Exported standalone convenience helpers
export const executeImageGeneration = (options: GenerateImageOptions) =>
  aiRegistry.generateImage(options);

export const executeTileUpscale = (options: UpscaleTileOptions) =>
  aiRegistry.upscaleTile(options);

export const executeTileInpaint = (options: InpaintTileOptions) =>
  aiRegistry.inpaintTile(options);

export const executeDepthEstimation = (options: EstimateDepthOptions) =>
  aiRegistry.estimateDepth(options);

export const executeBackgroundRemoval = (options: RemoveBackgroundOptions) =>
  aiRegistry.removeBackground(options);

export const executeVideoGeneration = (options: GenerateVideoOptions) =>
  aiRegistry.generateVideo(options);

export const executeFoleyGeneration = (options: GenerateFoleyOptions) =>
  aiRegistry.generateFoley(options);
