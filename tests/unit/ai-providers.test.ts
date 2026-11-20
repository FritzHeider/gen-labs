import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  CircuitBreaker,
  FalProviderAdapter,
  ReplicateProviderAdapter,
  MockProviderAdapter,
  AIProviderRegistry,
  AIProviderFailoverError,
  executeImageGeneration,
  executeTileUpscale,
  executeTileInpaint,
  executeDepthEstimation,
  executeBackgroundRemoval,
  executeVideoGeneration,
  executeFoleyGeneration,
  resetCircuitBreaker,
} from "@/lib/ai/providers";
import { prisma } from "@/lib/db/prisma";
import { createProject } from "@/lib/db/repositories/project-repository";

describe("Task 2.3: Multi-Provider AI Adapters & Circuit-Breaker Failover", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.FAL_KEY;
    delete process.env.REPLICATE_API_TOKEN;
    resetCircuitBreaker();
  });

  afterEach(() => {
    delete process.env.FAL_KEY;
    delete process.env.REPLICATE_API_TOKEN;
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. Circuit Breaker Unit Tests
  // =========================================================================
  describe("Circuit Breaker Subsystem", () => {
    it("starts in closed state and allows execution", () => {
      const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 100 });
      expect(cb.getState("fal")).toBe("closed");
      expect(cb.canExecute("fal")).toBe(true);
      const stats = cb.getStats("fal");
      expect(stats.failureCount).toBe(0);
      expect(stats.successCount).toBe(0);
    });

    it("trips to open state when failure threshold is reached", () => {
      const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 1000 });
      cb.recordFailure("fal", new Error("Network timeout 1"));
      expect(cb.getState("fal")).toBe("closed");
      expect(cb.canExecute("fal")).toBe(true);

      cb.recordFailure("fal", new Error("Network timeout 2"));
      expect(cb.getState("fal")).toBe("closed");
      expect(cb.canExecute("fal")).toBe(true);

      cb.recordFailure("fal", new Error("HTTP 500"));
      expect(cb.getState("fal")).toBe("open");
      expect(cb.canExecute("fal")).toBe(false);
      expect(cb.getStats("fal").failureCount).toBe(3);
    });

    it("transitions to half-open after reset timeout and closes upon success", async () => {
      const cb = new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 25 });
      cb.recordFailure("fal", new Error("err1"));
      cb.recordFailure("fal", new Error("err2"));
      expect(cb.getState("fal")).toBe("open");
      expect(cb.canExecute("fal")).toBe(false);

      // Wait for reset timeout
      await new Promise((r) => setTimeout(r, 35));

      // Should transition to half-open on canExecute check
      expect(cb.canExecute("fal")).toBe(true);
      expect(cb.getState("fal")).toBe("half-open");

      // Successful execution closes circuit
      cb.recordSuccess("fal");
      expect(cb.getState("fal")).toBe("closed");
      expect(cb.getStats("fal").failureCount).toBe(0);
      expect(cb.getStats("fal").successCount).toBe(1);
    });

    it("transitions back to open if failure occurs during half-open trial", async () => {
      const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 20 });
      cb.recordFailure("fal", new Error("err1"));
      expect(cb.getState("fal")).toBe("open");

      await new Promise((r) => setTimeout(r, 30));
      expect(cb.canExecute("fal")).toBe(true);
      expect(cb.getState("fal")).toBe("half-open");

      // Failure during half-open trips immediately to open
      cb.recordFailure("fal", new Error("err-half-open"));
      expect(cb.getState("fal")).toBe("open");
      expect(cb.canExecute("fal")).toBe(false);
    });

    it("resets provider state when reset is called", () => {
      const cb = new CircuitBreaker({ failureThreshold: 1 });
      cb.recordFailure("fal", new Error("err"));
      expect(cb.getState("fal")).toBe("open");

      cb.reset("fal");
      expect(cb.getState("fal")).toBe("closed");
      expect(cb.canExecute("fal")).toBe(true);
    });
  });

  // =========================================================================
  // 2. Mock Adapter Unit Tests (All 7 Capabilities)
  // =========================================================================
  describe("Mock Provider Adapter", () => {
    const mock = new MockProviderAdapter();

    it("generates deterministic mock image with valid SVG data URL", async () => {
      const res = await mock.generateImage({
        prompt: "Neon samurai standing in rain",
        seed: 12345,
        aspectRatio: "16:9",
      });
      expect(res.provider).toBe("mock");
      expect(res.model).toBe("mock-flux-pro");
      expect(res.imageUrl).toContain("data:image/svg+xml;base64,");
      expect(res.seed).toBe(12345);
      expect(res.width).toBe(1280);
      expect(res.height).toBe(720);
      expect(res.latencyMs).toBeGreaterThanOrEqual(0);
      expect(res.estimatedUsd).toBe(0.0001);
    });

    it("upscales tile with mock clarity upscaler SVG", async () => {
      const res = await mock.upscaleTile({
        imageUrl: "data:image/svg+xml;base64,sample",
        scaleFactor: 4,
      });
      expect(res.provider).toBe("mock");
      expect(res.imageUrl).toContain("data:image/svg+xml;base64,");
      expect(res.scaleFactor).toBe(4);
    });

    it("inpaints tile with mock flux fill SVG", async () => {
      const res = await mock.inpaintTile({
        imageUrl: "data:image/svg+xml;base64,sample",
        maskUrl: "data:image/png;base64,mask",
        prompt: "Swap hand with robotic cybernetic arm",
      });
      expect(res.provider).toBe("mock");
      expect(res.imageUrl).toContain("data:image/svg+xml;base64,");
    });

    it("estimates depth map with 16-bit mock grayscale SVG", async () => {
      const res = await mock.estimateDepth({
        imageUrl: "https://example.com/frame.png",
      });
      expect(res.provider).toBe("mock");
      expect(res.depthMapUrl).toContain("data:image/svg+xml;base64,");
    });

    it("removes background with mock cutout SVG", async () => {
      const res = await mock.removeBackground({
        imageUrl: "https://example.com/frame.png",
      });
      expect(res.provider).toBe("mock");
      expect(res.cutoutImageUrl).toContain("data:image/svg+xml;base64,");
    });

    it("generates mock video transition", async () => {
      const res = await mock.generateVideo({
        startImageUrl: "https://example.com/frame1.png",
        endImageUrl: "https://example.com/frame2.png",
        durationSeconds: 5,
      });
      expect(res.provider).toBe("mock");
      expect(res.videoUrl).toContain("video-transition-5s.mp4");
      expect(res.durationSeconds).toBe(5);
    });

    it("generates mock Foley audio", async () => {
      const res = await mock.generateFoley({
        prompt: "Rain hitting asphalt with distant thunder",
        durationSeconds: 5,
      });
      expect(res.provider).toBe("mock");
      expect(res.audioUrl).toContain("foley-audio-5s.mp3");
      expect(res.durationSeconds).toBe(5);
    });
  });

  // =========================================================================
  // 3. Fal.ai Adapter Unit Tests
  // =========================================================================
  describe("Fal.ai Primary Provider Adapter", () => {
    it("throws clear error when FAL_KEY is missing", async () => {
      delete process.env.FAL_KEY;
      const fal = new FalProviderAdapter();
      await expect(
        fal.generateImage({ prompt: "cyberpunk skyline" })
      ).rejects.toThrow("Missing FAL_KEY");
    });

    it("formats request correctly and parses image generation response", async () => {
      process.env.FAL_KEY = "test-fal-key-123";

      let requestUrl = "";
      let authHeader = "";
      let requestBody: Record<string, unknown> = {};

      const mockFetch: typeof fetch = vi.fn().mockImplementation(async (url, init) => {
        requestUrl = url.toString();
        authHeader = (init?.headers as Record<string, string>)?.["Authorization"] || "";
        requestBody = JSON.parse(init?.body as string);

        return {
          ok: true,
          status: 200,
          json: async () => ({
            images: [
              {
                url: "https://fal.media/files/flux-pro-generated.png",
                width: 1280,
                height: 720,
              },
            ],
            seed: 987654,
          }),
        } as unknown as Response;
      });

      const fal = new FalProviderAdapter(mockFetch);
      const res = await fal.generateImage({
        prompt: "Cinematic medium close up shot of operative",
        seed: 987654,
        aspectRatio: "16:9",
      });

      expect(requestUrl).toBe("https://fal.run/fal-ai/flux-pro");
      expect(authHeader).toBe("Key test-fal-key-123");
      expect(requestBody.prompt).toBe("Cinematic medium close up shot of operative");
      expect(requestBody.seed).toBe(987654);
      expect(res.imageUrl).toBe("https://fal.media/files/flux-pro-generated.png");
      expect(res.seed).toBe(987654);
      expect(res.provider).toBe("fal");
      expect(res.estimatedUsd).toBe(0.05);
    });

    it("throws structured error on upstream Fal.ai 500 error", async () => {
      process.env.FAL_KEY = "test-fal-key";

      const mockFetch: typeof fetch = vi.fn().mockImplementation(async () => {
        return {
          ok: false,
          status: 500,
          text: async () => "Internal server GPU error",
        } as unknown as Response;
      });

      const fal = new FalProviderAdapter(mockFetch);
      await expect(
        fal.generateImage({ prompt: "test prompt" })
      ).rejects.toThrow("[Fal.ai] Image generation failed (500): Internal server GPU error");
    });
  });

  // =========================================================================
  // 4. Replicate Adapter Unit Tests
  // =========================================================================
  describe("Replicate Fallback Provider Adapter", () => {
    it("throws error when REPLICATE_API_TOKEN is missing", async () => {
      delete process.env.REPLICATE_API_TOKEN;
      const replicate = new ReplicateProviderAdapter();
      await expect(
        replicate.generateImage({ prompt: "test prompt" })
      ).rejects.toThrow("Missing REPLICATE_API_TOKEN");
    });

    it("handles synchronous prediction completion via wait=60 header", async () => {
      process.env.REPLICATE_API_TOKEN = "test-replicate-token";

      let requestUrl = "";
      let authHeader = "";

      const mockFetch: typeof fetch = vi.fn().mockImplementation(async (url, init) => {
        requestUrl = url.toString();
        authHeader = (init?.headers as Record<string, string>)?.["Authorization"] || "";

        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: "pred_abc123",
            status: "succeeded",
            output: ["https://replicate.delivery/pbxt/flux-1-1.png"],
          }),
        } as unknown as Response;
      });

      const replicate = new ReplicateProviderAdapter(mockFetch);
      const res = await replicate.generateImage({
        prompt: "Deep dark sci-fi corridor",
        seed: 777,
      });

      expect(requestUrl).toBe("https://api.replicate.com/v1/models/black-forest-labs/flux-1.1-pro/predictions");
      expect(authHeader).toBe("Bearer test-replicate-token");
      expect(res.imageUrl).toBe("https://replicate.delivery/pbxt/flux-1-1.png");
      expect(res.provider).toBe("replicate");
      expect(res.estimatedUsd).toBe(0.04);
    });

    it("polls prediction until completed when initial status is processing", async () => {
      process.env.REPLICATE_API_TOKEN = "test-replicate-token";

      let pollCount = 0;
      const mockFetch: typeof fetch = vi.fn().mockImplementation(async (url) => {
        if (url.toString().includes("/predictions") && !url.toString().includes("pred_poll_123")) {
          return {
            ok: true,
            status: 201,
            json: async () => ({
              id: "pred_poll_123",
              status: "processing",
              urls: { get: "https://api.replicate.com/v1/predictions/pred_poll_123" },
            }),
          } as unknown as Response;
        }

        pollCount++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: "pred_poll_123",
            status: pollCount >= 2 ? "succeeded" : "processing",
            output: "https://replicate.delivery/pbxt/polled-result.png",
            urls: { get: "https://api.replicate.com/v1/predictions/pred_poll_123" },
          }),
        } as unknown as Response;
      });

      const replicate = new ReplicateProviderAdapter(mockFetch);
      replicate.pollIntervalMs = 1; // Instant poll for testing

      const res = await replicate.generateImage({
        prompt: "Neon street",
      });

      expect(pollCount).toBe(2);
      expect(res.imageUrl).toBe("https://replicate.delivery/pbxt/polled-result.png");
    });
  });

  // =========================================================================
  // 5. Failover Orchestrator & Telemetry Tests
  // =========================================================================
  describe("Provider Registry & Circuit-Breaker Failover", () => {
    it("successfully falls back to Replicate when Fal.ai fails (HTTP 502)", async () => {
      process.env.FAL_KEY = "fal-key";
      process.env.REPLICATE_API_TOKEN = "replicate-key";

      let falCalls = 0;
      let replicateCalls = 0;

      const mockFetch: typeof fetch = vi.fn().mockImplementation(async (url) => {
        const urlStr = url.toString();
        if (urlStr.includes("fal.run")) {
          falCalls++;
          return {
            ok: false,
            status: 502,
            text: async () => "Bad Gateway",
          } as unknown as Response;
        }

        if (urlStr.includes("replicate.com")) {
          replicateCalls++;
          return {
            ok: true,
            status: 201,
            json: async () => ({
              id: "rep-123",
              status: "succeeded",
              output: "https://replicate.delivery/fallback-image.png",
            }),
          } as unknown as Response;
        }

        throw new Error(`Unexpected URL: ${urlStr}`);
      });

      const registry = new AIProviderRegistry({
        circuitBreakerConfig: { failureThreshold: 2 },
        falAdapter: new FalProviderAdapter(mockFetch),
        replicateAdapter: new ReplicateProviderAdapter(mockFetch),
      });
      registry.setMockMode(false);

      const result = await registry.generateImage({
        prompt: "Dramatic portrait with golden lighting",
        fetchFn: mockFetch,
      });

      expect(falCalls).toBe(1);
      expect(replicateCalls).toBe(1);
      expect(result.provider).toBe("replicate");
      expect(result.imageUrl).toBe("https://replicate.delivery/fallback-image.png");

      // Verify circuit breaker recorded 1 failure for Fal
      expect(registry.getCircuitBreaker().getStats("fal").failureCount).toBe(1);
      expect(registry.getCircuitBreaker().getStats("replicate").successCount).toBe(1);
    });

    it("throws AIProviderFailoverError when both Fal and Replicate fail", async () => {
      process.env.FAL_KEY = "fal-key";
      process.env.REPLICATE_API_TOKEN = "replicate-key";

      const mockFetch: typeof fetch = vi.fn().mockImplementation(async (url) => {
        const urlStr = url.toString();
        if (urlStr.includes("fal.run")) {
          return {
            ok: false,
            status: 500,
            text: async () => "Fal Internal Error",
          } as unknown as Response;
        }
        if (urlStr.includes("replicate.com")) {
          return {
            ok: false,
            status: 503,
            text: async () => "Replicate Service Unavailable",
          } as unknown as Response;
        }
        throw new Error(`Unexpected URL: ${urlStr}`);
      });

      const registry = new AIProviderRegistry({
        falAdapter: new FalProviderAdapter(mockFetch),
        replicateAdapter: new ReplicateProviderAdapter(mockFetch),
      });
      registry.setMockMode(false);

      await expect(
        registry.generateImage({ prompt: "impossible frame", fetchFn: mockFetch })
      ).rejects.toThrow(AIProviderFailoverError);
    });

    it("automatically skips primary provider when its circuit breaker is OPEN", async () => {
      process.env.FAL_KEY = "fal-key";
      process.env.REPLICATE_API_TOKEN = "replicate-key";

      let falCalls = 0;
      let replicateCalls = 0;

      const mockFetch: typeof fetch = vi.fn().mockImplementation(async (url) => {
        const urlStr = url.toString();
        if (urlStr.includes("fal.run")) {
          falCalls++;
          return {
            ok: false,
            status: 500,
            text: async () => "Fal error",
          } as unknown as Response;
        }
        if (urlStr.includes("replicate.com")) {
          replicateCalls++;
          return {
            ok: true,
            status: 201,
            json: async () => ({
              id: "rep-456",
              status: "succeeded",
              output: "https://replicate.delivery/skipped-primary.png",
            }),
          } as unknown as Response;
        }
        throw new Error(`Unexpected URL: ${urlStr}`);
      });

      const registry = new AIProviderRegistry({
        circuitBreakerConfig: { failureThreshold: 2, resetTimeoutMs: 60000 },
        falAdapter: new FalProviderAdapter(mockFetch),
        replicateAdapter: new ReplicateProviderAdapter(mockFetch),
      });
      registry.setMockMode(false);

      // Force-trip Fal circuit
      registry.getCircuitBreaker().recordFailure("fal", new Error("pre-trip 1"));
      registry.getCircuitBreaker().recordFailure("fal", new Error("pre-trip 2"));
      expect(registry.getCircuitBreaker().getState("fal")).toBe("open");

      const result = await registry.generateImage({
        prompt: "fast bypass test",
        fetchFn: mockFetch,
      });

      // Fal should NOT have been called because circuit was OPEN
      expect(falCalls).toBe(0);
      expect(replicateCalls).toBe(1);
      expect(result.provider).toBe("replicate");
    });

    it("records telemetry usage logs in the database on execution", async () => {
      const project = await createProject({
        title: "Telemetry AI Providers Project",
      });

      const registry = new AIProviderRegistry();
      registry.setMockMode(true);

      const result = await registry.generateImage({
        prompt: "Log telemetry test",
        projectId: project.id,
      });

      expect(result.provider).toBe("mock");

      const logs = await prisma.providerUsageLog.findMany({
        where: { projectId: project.id },
      });

      expect(logs.length).toBeGreaterThanOrEqual(1);
      const log = logs.find((l) => l.operation === "tile_image");
      expect(log).toBeDefined();
      expect(log?.provider).toBe("mock");
      expect(log?.success).toBe(true);
    });

    it("verifies global standalone helper functions work seamlessly in default mock environment", async () => {
      const imgRes = await executeImageGeneration({ prompt: "Standalone Image Test" });
      expect(imgRes.provider).toBe("mock");

      const upscaleRes = await executeTileUpscale({ imageUrl: imgRes.imageUrl, scaleFactor: 2 });
      expect(upscaleRes.provider).toBe("mock");

      const inpaintRes = await executeTileInpaint({
        imageUrl: imgRes.imageUrl,
        maskUrl: "data:image/png;base64,mask",
        prompt: "Fix hand",
      });
      expect(inpaintRes.provider).toBe("mock");

      const depthRes = await executeDepthEstimation({ imageUrl: imgRes.imageUrl });
      expect(depthRes.provider).toBe("mock");

      const bgRes = await executeBackgroundRemoval({ imageUrl: imgRes.imageUrl });
      expect(bgRes.provider).toBe("mock");

      const videoRes = await executeVideoGeneration({ startImageUrl: imgRes.imageUrl });
      expect(videoRes.provider).toBe("mock");

      const foleyRes = await executeFoleyGeneration({ prompt: "Footsteps on gravel" });
      expect(foleyRes.provider).toBe("mock");
    });
  });
});
