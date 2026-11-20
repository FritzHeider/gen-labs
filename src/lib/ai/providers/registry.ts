import { logProviderUsage } from "@/lib/db/repositories/telemetry-repository";
import { CircuitBreaker } from "./circuit-breaker";
import { FalProviderAdapter } from "./fal-adapter";
import { ReplicateProviderAdapter } from "./replicate-adapter";
import { MockProviderAdapter } from "./mock-adapter";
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

export interface AIProviderRegistryOptions {
  circuitBreakerConfig?: CircuitBreakerConfig;
  falAdapter?: AIProviderAdapter;
  replicateAdapter?: AIProviderAdapter;
  mockAdapter?: AIProviderAdapter;
}

export class AIProviderRegistry {
  private readonly circuitBreaker: CircuitBreaker;
  private readonly falAdapter: AIProviderAdapter;
  private readonly replicateAdapter: AIProviderAdapter;
  private readonly mockAdapter: AIProviderAdapter;
  private forceMock: boolean | null = null;

  constructor(options?: AIProviderRegistryOptions) {
    this.circuitBreaker = new CircuitBreaker(options?.circuitBreakerConfig);
    this.falAdapter = options?.falAdapter ?? new FalProviderAdapter();
    this.replicateAdapter = options?.replicateAdapter ?? new ReplicateProviderAdapter();
    this.mockAdapter = options?.mockAdapter ?? new MockProviderAdapter();
  }

  /**
   * Override mock mode dynamically (useful in tests).
   */
  public setMockMode(enabled: boolean | null): void {
    this.forceMock = enabled;
  }

  /**
   * Determine whether mock provider should be used.
   */
  public shouldUseMock(hasFetchFn = false): boolean {
    if (this.forceMock !== null) {
      return this.forceMock;
    }
    if (process.env.MOCK_AI_PROVIDERS === "true") {
      return true;
    }
    // If running in test mode and no custom fetchFn was injected, default to mock if keys are missing
    if (
      process.env.NODE_ENV === "test" &&
      !hasFetchFn &&
      (!process.env.FAL_KEY || !process.env.REPLICATE_API_TOKEN)
    ) {
      return true;
    }
    return false;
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
      case "mock":
        return this.mockAdapter;
    }
  }

  /**
   * Core orchestrator method: attempts primary provider, monitors circuit breaker,
   * falls back to secondary provider upon failure, logs telemetry, and returns the result.
   */
  public async executeWithFailover<
    TOpts extends {
      projectId?: string | null;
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
    const hasFetchFn = typeof options.fetchFn === "function";

    // 1. Check if mock adapter should handle this directly
    if (options.preferredProvider === "mock" || this.shouldUseMock(hasFetchFn)) {
      const result = await run(this.mockAdapter);
      try {
        await logProviderUsage({
          projectId: options.projectId,
          operation,
          provider: "mock",
          latencyMs: result.latencyMs,
          estimatedUsd: result.estimatedUsd,
          success: true,
        });
      } catch {
        // Silently tolerate db telemetry failure in offline/disconnected mode
      }
      return result;
    }

    // 2. Determine ordered candidate list
    const candidateAdapters: AIProviderAdapter[] =
      options.preferredProvider === "replicate"
        ? [this.replicateAdapter, this.falAdapter]
        : [this.falAdapter, this.replicateAdapter];

    const errors: ProviderErrorDetail[] = [];

    for (const adapter of candidateAdapters) {
      const providerName = adapter.name;

      // Check circuit breaker status
      if (!this.circuitBreaker.canExecute(providerName)) {
        errors.push({
          provider: providerName,
          error: new CircuitBreakerOpenError(providerName),
          skippedDueToCircuit: true,
        });
        continue;
      }

      const attemptStart = performance.now();
      try {
        const result = await run(adapter);
        const latencyMs = result.latencyMs || Math.round(performance.now() - attemptStart);

        this.circuitBreaker.recordSuccess(providerName);

        try {
          await logProviderUsage({
            projectId: options.projectId,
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
      } catch (err) {
        const latencyMs = Math.round(performance.now() - attemptStart);
        this.circuitBreaker.recordFailure(providerName, err);

        try {
          await logProviderUsage({
            projectId: options.projectId,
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
