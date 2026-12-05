import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import sharp from "sharp";
import { useProviderStub } from "../support/provider-env";
import {
  CircuitBreaker,
  FalProviderAdapter,
  ReplicateProviderAdapter,
  AIProviderRegistry,
  AIProviderFailoverError,
  AIProviderAdapter,
  AIProviderName,
  GenerateImageResult,
  executeImageGeneration,
  executeTileUpscale,
  executeTileInpaint,
  executeDepthEstimation,
  executeBackgroundRemoval,
  executeVideoGeneration,
  executeFoleyGeneration,
  resetCircuitBreaker,
} from "@/lib/ai/providers";
import { AIProviderEndpointError } from "@/lib/ai/errors";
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

  // Tests here start with no provider configured and set what they need; the two that run over
  // HTTP point the environment at the stub themselves.
  const providerStub = useProviderStub({ configure: false });

  function dataUrlBytes(url: string): Buffer {
    return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  }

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

      Object.assign(process.env, providerStub().env());
      const registry = new AIProviderRegistry();
      const result = await registry.generateImage({
        prompt: "Log telemetry test",
        projectId: project.id,
      });

      expect(result.provider).toBe("fal");
      expect(result.model).toBe("fal-ai/flux-pro");

      const logs = await prisma.providerUsageLog.findMany({
        where: { projectId: project.id },
      });

      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ operation: "tile_image", provider: "fal", success: true });
    });

    it("sends clarity-upscaler its own field names and real-esrgan its own", async () => {
      Object.assign(process.env, providerStub().env());
      const source = await sharp({ create: { width: 200, height: 100, channels: 3, background: "#336699" } }).png().toBuffer();
      const imageUrl = `data:image/png;base64,${source.toString("base64")}`;

      const viaFal = await executeTileUpscale({
        imageUrl,
        scaleFactor: 3,
        faceEnhance: true,
        prompt: "fine fabric weave",
        negativePrompt: "blurry",
        creativity: 0.3,
        resemblance: 0.9,
      });
      expect(viaFal.provider).toBe("fal");
      const falBody = providerStub().requests.find((r) => r.provider === "fal")?.body as Record<string, unknown>;
      expect(falBody).toMatchObject({
        upscale_factor: 3,
        creativity: 0.3,
        resemblance: 0.9,
        prompt: "fine fabric weave",
        negative_prompt: "blurry",
        guidance_scale: 4,
      });
      // The model has neither field; `scale` would be ignored and the factor would silently be 2
      expect(falBody).not.toHaveProperty("scale");
      expect(falBody).not.toHaveProperty("face_enhance");
      const falOut = await sharp(dataUrlBytes(viaFal.imageUrl)).metadata();
      expect([falOut.width, falOut.height]).toEqual([600, 300]);

      // Without strengths the model's own defaults apply: the fields are left out
      await executeTileUpscale({ imageUrl, scaleFactor: 2 });
      const plainBody = providerStub().requests.filter((r) => r.provider === "fal")[1].body as Record<string, unknown>;
      expect(plainBody).not.toHaveProperty("creativity");
      expect(plainBody).not.toHaveProperty("resemblance");

      const viaReplicate = await executeTileUpscale({ imageUrl, scaleFactor: 4, faceEnhance: true, preferredProvider: "replicate" });
      expect(viaReplicate.provider).toBe("replicate");
      const replicateBody = providerStub().requests.find((r) => r.provider === "replicate" && r.method === "POST")?.body as {
        input: Record<string, unknown>;
      };
      expect(replicateBody.input).toMatchObject({ scale: 4, face_enhance: true });
      const replicateOut = await sharp(dataUrlBytes(viaReplicate.imageUrl)).metadata();
      expect([replicateOut.width, replicateOut.height]).toEqual([800, 400]);
    });

    it("runs all seven standalone helpers over HTTP and gets real media back", async () => {
      Object.assign(process.env, providerStub().env());
      const imgRes = await executeImageGeneration({ prompt: "Standalone Image Test", width: 640, height: 360 });
      expect(imgRes.provider).toBe("fal");
      const tile = await sharp(dataUrlBytes(imgRes.imageUrl)).metadata();
      expect([tile.format, tile.width, tile.height]).toEqual(["png", 640, 360]);

      const upscaleRes = await executeTileUpscale({ imageUrl: imgRes.imageUrl, scaleFactor: 2 });
      expect(upscaleRes.provider).toBe("fal");
      const upscaled = await sharp(dataUrlBytes(upscaleRes.imageUrl)).metadata();
      expect([upscaled.width, upscaled.height]).toEqual([1280, 720]);

      const mask = await sharp({ create: { width: 640, height: 360, channels: 3, background: "#ffffff" } }).png().toBuffer();
      const inpaintRes = await executeTileInpaint({
        imageUrl: imgRes.imageUrl,
        maskUrl: `data:image/png;base64,${mask.toString("base64")}`,
        prompt: "Fix hand",
      });
      expect(inpaintRes.provider).toBe("fal");
      expect((await sharp(dataUrlBytes(inpaintRes.imageUrl)).metadata()).width).toBe(640);

      const depthRes = await executeDepthEstimation({ imageUrl: imgRes.imageUrl });
      expect(depthRes.provider).toBe("fal");
      expect((await sharp(dataUrlBytes(depthRes.depthMapUrl)).metadata()).width).toBe(640);

      const bgRes = await executeBackgroundRemoval({ imageUrl: imgRes.imageUrl });
      expect(bgRes.provider).toBe("fal");
      const cutoutStats = await sharp(dataUrlBytes(bgRes.cutoutImageUrl)).stats();
      expect(cutoutStats.channels).toHaveLength(4);
      expect(cutoutStats.channels[3].min).toBe(0);
      expect(cutoutStats.channels[3].max).toBe(255);

      const videoRes = await executeVideoGeneration({ startImageUrl: imgRes.imageUrl, durationSeconds: 1 });
      expect(videoRes.provider).toBe("fal");
      expect(dataUrlBytes(videoRes.videoUrl).subarray(4, 8).toString("latin1")).toBe("ftyp");

      const foleyRes = await executeFoleyGeneration({ prompt: "Footsteps on gravel", durationSeconds: 1 });
      expect(foleyRes.provider).toBe("fal");
      expect(dataUrlBytes(foleyRes.audioUrl).subarray(0, 4).toString("latin1")).toBe("RIFF");

      // Six synchronous calls, and the video through the queue API: submit, two status checks, result
      const seen = providerStub().requests;
      expect(seen.every((r) => r.provider === "fal" && r.authorized)).toBe(true);
      expect(seen.filter((r) => !r.path.startsWith("/fal-queue/")).map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
      expect(seen.filter((r) => r.path.startsWith("/fal-queue/")).map((r) => [r.method, r.status])).toEqual([
        ["POST", 200],
        ["GET", 202],
        ["GET", 200],
        ["GET", 200],
      ]);
    });
  });

  // =========================================================================
  // 6. Concurrent calls after an outage (fix:circuit-half-open-concurrency)
  // =========================================================================
  describe("Provider Registry: a provider call that times out (fix:image-provider-request-timeout)", () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    afterEach(() => {
      delete process.env.AI_PROVIDER_TIMEOUT_MS;
    });

    /** Fal never answers (and honours the abort signal, like the real fetch); Replicate answers at once. */
    function hungFalFetch() {
      const counts = { fal: 0, replicate: 0, falAborted: 0 };
      const fetchFn = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        if (url.includes("fal.run")) {
          counts.fal += 1;
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              counts.falAborted += 1;
              reject(init.signal?.reason);
            });
          });
        }
        counts.replicate += 1;
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({ id: "rep-ok", status: "succeeded", output: "https://replicate.delivery/after-timeout.png" }),
        } as unknown as Response);
      }) as typeof fetch;
      return { fetchFn, counts };
    }

    it("fails over to Replicate, counts the timeout against Fal's circuit and logs a failed usage row with the real latency", async () => {
      process.env.FAL_KEY = "fal-key";
      process.env.REPLICATE_API_TOKEN = "replicate-key";
      process.env.AI_PROVIDER_TIMEOUT_MS = "150";
      const { fetchFn, counts } = hungFalFetch();
      const project = await createProject({ title: "Timeout Failover Project" });
      const registry = new AIProviderRegistry({
        circuitBreakerConfig: { failureThreshold: 3 },
        falAdapter: new FalProviderAdapter(fetchFn),
        replicateAdapter: new ReplicateProviderAdapter(fetchFn),
      });

      const started = performance.now();
      const result = await registry.generateImage({ prompt: "tile", projectId: project.id });
      expect(performance.now() - started).toBeLessThan(2000);

      expect(result.provider).toBe("replicate");
      expect(result.imageUrl).toBe("https://replicate.delivery/after-timeout.png");
      expect(counts).toEqual({ fal: 1, replicate: 1, falAborted: 1 });
      const falStats = registry.getCircuitBreaker().getStats("fal");
      expect(falStats).toMatchObject({ state: "closed", failureCount: 1 });

      const logs = await prisma.providerUsageLog.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" } });
      expect(logs.map((log) => [log.provider, log.success])).toEqual([
        ["fal", false],
        ["replicate", true],
      ]);
      expect(logs[0].latencyMs).toBeGreaterThanOrEqual(140);
      expect(logs[0].latencyMs).toBeLessThan(2000);
    });

    it("reports the timeout text when both providers hang", async () => {
      process.env.FAL_KEY = "fal-key";
      process.env.REPLICATE_API_TOKEN = "replicate-key";
      process.env.AI_PROVIDER_TIMEOUT_MS = "100";
      const hung: typeof fetch = () => new Promise<Response>(() => undefined);
      const registry = new AIProviderRegistry({
        falAdapter: new FalProviderAdapter(hung),
        replicateAdapter: new ReplicateProviderAdapter(hung),
      });
      const error = await registry.generateImage({ prompt: "tile" }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AIProviderFailoverError);
      expect((error as Error).message).toContain("[fal: [Fal.ai] tile_image timed out after 100 ms]");
      expect((error as Error).message).toContain("[replicate: [Replicate] tile_image timed out after 100 ms]");
    });

    it("a hung trial call after a cooldown ends at the deadline, so the waiting calls move to the fallback at once", async () => {
      process.env.FAL_KEY = "fal-key";
      process.env.REPLICATE_API_TOKEN = "replicate-key";
      process.env.AI_PROVIDER_TIMEOUT_MS = "200";
      const { fetchFn, counts } = hungFalFetch();
      const registry = new AIProviderRegistry({
        // The default wait for a trial call is 60 s; the test would time out if the waiters used it
        circuitBreakerConfig: { failureThreshold: 1, resetTimeoutMs: 20 },
        falAdapter: new FalProviderAdapter(fetchFn),
        replicateAdapter: new ReplicateProviderAdapter(fetchFn),
      });
      registry.getCircuitBreaker().recordFailure("fal", new Error("outage"));
      await sleep(30);
      expect(registry.getCircuitBreaker().getState("fal")).toBe("half-open");

      const started = performance.now();
      const results = await Promise.all(
        Array.from({ length: 9 }, (_, i) => registry.generateImage({ prompt: `tile ${i + 1}` }))
      );
      const elapsed = performance.now() - started;

      expect(results.map((r) => r.provider)).toEqual(Array.from({ length: 9 }, () => "replicate"));
      expect(counts).toEqual({ fal: 1, replicate: 9, falAborted: 1 });
      expect(elapsed).toBeGreaterThanOrEqual(190);
      expect(elapsed).toBeLessThan(3000);
    });
  });

  describe("Provider Registry: concurrent calls while a circuit is half-open", () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    /** Adapter whose image call is decided by the test; every other operation is unused here. */
    function scriptedAdapter(
      name: AIProviderName,
      behave: (callNumber: number) => Promise<void>
    ): AIProviderAdapter & { calls: number; callsWhenFirstReturned: number | null } {
      const unused = () => Promise.reject(new Error("not used in this test"));
      const adapter = {
        name,
        calls: 0,
        callsWhenFirstReturned: null as number | null,
        isConfigured: () => true,
        async generateImage(): Promise<GenerateImageResult> {
          adapter.calls += 1;
          const callNumber = adapter.calls;
          try {
            await behave(callNumber);
          } finally {
            if (callNumber === 1) adapter.callsWhenFirstReturned = adapter.calls;
          }
          return {
            imageUrl: `data:image/png;base64,${name}${callNumber}`,
            width: 64,
            height: 64,
            provider: name,
            model: `${name}-test-model`,
            latencyMs: 1,
            estimatedUsd: 0,
          };
        },
        upscaleTile: unused,
        inpaintTile: unused,
        estimateDepth: unused,
        removeBackground: unused,
        generateVideo: unused,
        generateFoley: unused,
      };
      return adapter;
    }

    /** Registry with both circuits tripped and the cooldown over. */
    async function registryAfterOutage(falAdapter: AIProviderAdapter, replicateAdapter: AIProviderAdapter) {
      const registry = new AIProviderRegistry({
        circuitBreakerConfig: { failureThreshold: 1, resetTimeoutMs: 20 },
        falAdapter,
        replicateAdapter,
      });
      registry.getCircuitBreaker().recordFailure("fal", new Error("outage"));
      registry.getCircuitBreaker().recordFailure("replicate", new Error("outage"));
      await sleep(30);
      return registry;
    }

    const nineCalls = (registry: AIProviderRegistry) =>
      Promise.allSettled(Array.from({ length: 9 }, (_, i) => registry.generateImage({ prompt: `tile ${i + 1}` })));

    it("completes all nine calls on the primary once its single probe call succeeds", async () => {
      const fal = scriptedAdapter("fal", () => sleep(25));
      const replicate = scriptedAdapter("replicate", () => sleep(5));
      const registry = await registryAfterOutage(fal, replicate);

      const results = await nineCalls(registry);

      expect(results.map((r) => r.status)).toEqual(Array.from({ length: 9 }, () => "fulfilled"));
      expect(results.every((r) => r.status === "fulfilled" && r.value.provider === "fal")).toBe(true);
      // Only the probe had reached Fal when it answered; the other eight waited for it
      expect(fal.callsWhenFirstReturned).toBe(1);
      expect(fal.calls).toBe(9);
      expect(replicate.calls).toBe(0);
      expect(registry.getCircuitBreaker().getState("fal")).toBe("closed");
    });

    it("moves all nine calls to the fallback when the primary's probe fails", async () => {
      const fal = scriptedAdapter("fal", async () => {
        await sleep(15);
        throw new Error("fal still down");
      });
      const replicate = scriptedAdapter("replicate", () => sleep(15));
      const registry = await registryAfterOutage(fal, replicate);

      const results = await nineCalls(registry);

      expect(results.every((r) => r.status === "fulfilled" && r.value.provider === "replicate")).toBe(true);
      expect(fal.calls).toBe(1);
      expect(replicate.callsWhenFirstReturned).toBe(1);
      expect(replicate.calls).toBe(9);
      // Reopened by the failed probe (reads "half-open" again once the 20 ms test cooldown is over)
      expect(registry.getCircuitBreaker().getStats("fal").state).not.toBe("closed");
      expect(registry.getCircuitBreaker().getStats("fal").failureCount).toBe(2);
      expect(registry.getCircuitBreaker().getState("replicate")).toBe("closed");
    });

    it("fails all nine calls with the failover error when both probes fail, calling each provider once", async () => {
      const fal = scriptedAdapter("fal", async () => {
        await sleep(10);
        throw new Error("fal still down");
      });
      const replicate = scriptedAdapter("replicate", async () => {
        await sleep(10);
        throw new Error("replicate still down");
      });
      const registry = await registryAfterOutage(fal, replicate);

      const results = await nineCalls(registry);

      expect(results.every((r) => r.status === "rejected" && r.reason instanceof AIProviderFailoverError)).toBe(true);
      expect(fal.calls).toBe(1);
      expect(replicate.calls).toBe(1);
      const messages = results.map((r) => (r.status === "rejected" ? String(r.reason.message) : ""));
      // Each provider error is reported by the one call that made the probe; the rest were skipped
      expect(messages.filter((m) => m.includes("fal still down"))).toHaveLength(1);
      expect(messages.filter((m) => m.includes("replicate still down"))).toHaveLength(1);
      expect(messages.filter((m) => m.includes("[fal: circuit open], [replicate: circuit open]"))).toHaveLength(7);
      expect(registry.getCircuitBreaker().getStats("fal").state).not.toBe("closed");
      expect(registry.getCircuitBreaker().getStats("replicate").state).not.toBe("closed");
    });

    it("does not leave the circuit stuck when the probe call ends on a configuration error", async () => {
      const fal = scriptedAdapter("fal", async (callNumber) => {
        if (callNumber === 1) throw new AIProviderEndpointError("FAL_BASE_URL", "not a URL");
      });
      const replicate = scriptedAdapter("replicate", () => sleep(1));
      const registry = await registryAfterOutage(fal, replicate);

      await expect(registry.generateImage({ prompt: "probe" })).rejects.toBeInstanceOf(AIProviderEndpointError);
      expect(registry.getCircuitBreaker().getState("fal")).toBe("half-open");

      // The next call is admitted as the new probe instead of being refused until a restart
      const next = await registry.generateImage({ prompt: "after" });
      expect(next.provider).toBe("fal");
      expect(fal.calls).toBe(2);
      expect(replicate.calls).toBe(0);
      expect(registry.getCircuitBreaker().getState("fal")).toBe("closed");
    });
  });

  // =========================================================================
  // Depth and background removal: endpoints and payloads (task 5.2)
  // =========================================================================
  describe("Depth and background-removal calls (task 5.2)", () => {
    function recordingFetch(answer: unknown) {
      const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      const fetchFn: typeof fetch = vi.fn().mockImplementation(async (url, init) => {
        calls.push({ url: url.toString(), body: JSON.parse(init?.body as string) });
        return { ok: true, status: 200, json: async () => answer } as unknown as Response;
      });
      return { calls, fetchFn };
    }

    it("Fal depth: Depth Anything V2 preprocessor endpoint, image_url in, image.url out", async () => {
      process.env.FAL_KEY = "test-fal-key";
      const { calls, fetchFn } = recordingFetch({ image: { url: "https://fal.media/files/depth.png" } });
      const res = await new FalProviderAdapter(fetchFn).estimateDepth({ imageUrl: "https://example.com/tile.png" });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toMatch(/\/fal-ai\/image-preprocessors\/depth-anything\/v2$/);
      expect(calls[0].body).toEqual({ image_url: "https://example.com/tile.png" });
      expect(res).toMatchObject({
        depthMapUrl: "https://fal.media/files/depth.png",
        provider: "fal",
        model: "fal-ai/image-preprocessors/depth-anything/v2",
      });

      // An answer without `image` is an error, not a guess at another field
      const other = recordingFetch({ depth_map: { url: "https://fal.media/files/other.png" } });
      await expect(
        new FalProviderAdapter(other.fetchFn).estimateDepth({ imageUrl: "https://example.com/tile.png" })
      ).rejects.toThrow(/missing depth map URL/);
    });

    it("Fal cutout: BRIA background removal endpoint, image_url in, image.url out, $0.018", async () => {
      process.env.FAL_KEY = "test-fal-key";
      const { calls, fetchFn } = recordingFetch({ image: { url: "https://fal.media/files/cutout.png" } });
      const res = await new FalProviderAdapter(fetchFn).removeBackground({ imageUrl: "https://example.com/tile.png" });
      expect(calls[0].url).toMatch(/\/fal-ai\/bria\/background\/remove$/);
      expect(calls[0].body).toEqual({ image_url: "https://example.com/tile.png" });
      expect(res).toMatchObject({
        cutoutImageUrl: "https://fal.media/files/cutout.png",
        provider: "fal",
        model: "fal-ai/bria/background/remove",
        estimatedUsd: 0.018,
      });
    });

    it("Replicate depth: created through /predictions with the version id, read from grey_depth", async () => {
      process.env.REPLICATE_API_TOKEN = "test-replicate-token";
      const { calls, fetchFn } = recordingFetch({
        id: "pred_depth",
        status: "succeeded",
        output: {
          color_depth: "https://replicate.delivery/colour.png",
          grey_depth: "https://replicate.delivery/grey.png",
        },
      });
      const res = await new ReplicateProviderAdapter(fetchFn).estimateDepth({ imageUrl: "https://example.com/tile.png" });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toMatch(/\/v1\/predictions$/);
      expect(calls[0].url).not.toMatch(/\/models\//);
      expect(calls[0].body).toEqual({
        version: "b239ea33cff32bb7abb5db39ffe9a09c14cbc2894331d1ef66fe096eed88ebd4",
        input: { image: "https://example.com/tile.png" },
      });
      expect(res.depthMapUrl).toBe("https://replicate.delivery/grey.png");
      expect(res.model).toBe("chenxwh/depth-anything-v2:b239ea33cff32bb7abb5db39ffe9a09c14cbc2894331d1ef66fe096eed88ebd4");

      // A model that answers with one picture is still read
      const single = recordingFetch({ id: "pred_single", status: "succeeded", output: "https://replicate.delivery/one.png" });
      const viaModel = await new ReplicateProviderAdapter(single.fetchFn).estimateDepth({
        imageUrl: "https://example.com/tile.png",
        model: "some-owner/official-depth",
      });
      expect(single.calls[0].url).toMatch(/\/v1\/models\/some-owner\/official-depth\/predictions$/);
      expect(single.calls[0].body).toEqual({ input: { image: "https://example.com/tile.png" } });
      expect(viaModel.depthMapUrl).toBe("https://replicate.delivery/one.png");
    });

    it("Replicate cutout: the official bria/remove-background model endpoint with input.image", async () => {
      process.env.REPLICATE_API_TOKEN = "test-replicate-token";
      const { calls, fetchFn } = recordingFetch({
        id: "pred_cutout",
        status: "succeeded",
        output: "https://replicate.delivery/cutout.png",
      });
      const res = await new ReplicateProviderAdapter(fetchFn).removeBackground({ imageUrl: "https://example.com/tile.png" });
      expect(calls[0].url).toMatch(/\/v1\/models\/bria\/remove-background\/predictions$/);
      expect(calls[0].body).toEqual({ input: { image: "https://example.com/tile.png" } });
      expect(res).toMatchObject({
        cutoutImageUrl: "https://replicate.delivery/cutout.png",
        provider: "replicate",
        model: "bria/remove-background",
      });
    });
  });

  // =========================================================================
  // Video adapters: Fal queue API and Replicate Kling 2.1 (task 6.1)
  // =========================================================================
  describe("Video generation adapters (task 6.1)", () => {
    const image = async (colour: string) =>
      `data:image/jpeg;base64,${(
        await sharp({ create: { width: 320, height: 180, channels: 3, background: colour } }).jpeg().toBuffer()
      ).toString("base64")}`;

    afterEach(() => {
      delete process.env.AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN;
    });

    function falAdapter(): FalProviderAdapter {
      Object.assign(process.env, providerStub().env());
      const adapter = new FalProviderAdapter();
      adapter.pollIntervalMs = 10;
      return adapter;
    }

    /** A fetch that answers from a list and records what it was asked. */
    function scriptedFetch(answers: Array<{ status?: number; body: unknown }>) {
      const calls: Array<{ url: string; method: string; authorization: string | null; body: unknown }> = [];
      const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const answer = answers[calls.length];
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          authorization: new Headers(init?.headers).get("authorization"),
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        if (!answer) throw new Error("scriptedFetch: no answer left");
        return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
      }) as typeof fetch;
      return { calls, fetchFn };
    }

    it("Fal: submits to the queue, polls the status, reads the result, and prices by the second", async () => {
      const adapter = falAdapter();
      const [start, end] = [await image("#cc2020"), await image("#2020cc")];
      const res = await adapter.generateVideo({
        startImageUrl: start,
        endImageUrl: end,
        prompt: "Camera pans left",
        negativePrompt: "flicker",
        cfgScale: 0.6,
        durationSeconds: 5,
      });
      expect(res).toMatchObject({
        provider: "fal",
        model: "fal-ai/kling-video/v1/standard/image-to-video",
        durationSeconds: 5,
        estimatedUsd: 0.225,
      });
      expect(dataUrlBytes(res.videoUrl).subarray(4, 8).toString("latin1")).toBe("ftyp");

      const requests = providerStub().requests;
      expect(requests.map((r) => [r.method, r.status, r.authorized])).toEqual([
        ["POST", 200, true],
        ["GET", 202, true],
        ["GET", 200, true],
        ["GET", 200, true],
      ]);
      expect(requests[0].path).toBe("/fal-queue/fal-ai/kling-video/v1/standard/image-to-video");
      expect(requests[1].path).toMatch(/^\/fal-queue\/fal-ai\/kling-video\/requests\/[a-z0-9]+\/status$/);
      expect(requests[3].path).toMatch(/^\/fal-queue\/fal-ai\/kling-video\/requests\/[a-z0-9]+$/);
      expect(Object.keys(requests[0].body as object).sort()).toEqual(
        ["cfg_scale", "duration", "image_url", "negative_prompt", "prompt", "tail_image_url"].sort()
      );
      expect(providerStub().videoCalls[0]).toMatchObject({
        prompt: "Camera pans left",
        negativePrompt: "flicker",
        cfgScale: 0.6,
        duration: "5",
        hasEndImage: true,
      });

      // No end image, 10 s: the optional fields are left out and the price doubles
      const long = await adapter.generateVideo({ startImageUrl: start, durationSeconds: 10 });
      expect(long).toMatchObject({ durationSeconds: 10, estimatedUsd: 0.45 });
      const body = providerStub().requests[4].body as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(["duration", "image_url", "prompt"]);
      expect(body.duration).toBe("10");
      // Anything under 10 s is a 5 s clip at the provider
      expect((await adapter.generateVideo({ startImageUrl: start, durationSeconds: 3 })).durationSeconds).toBe(5);
    });

    it("Fal: a queue request that completes with an error, or whose result is not 200, fails with the provider's text", async () => {
      const adapter = falAdapter();
      providerStub().set({ videoQueueError: true });
      await expect(adapter.generateVideo({ startImageUrl: await image("#808080") })).rejects.toThrow(
        "[Fal.ai] Video generation failed in the queue: provider stub: the queued request failed"
      );
      // The result is not asked for after an error status
      expect(providerStub().requests.map((r) => r.status)).toEqual([200, 202, 200]);

      process.env.FAL_KEY = "k";
      const queue = "https://queue.fal.run/fal-ai/kling-video/requests/abc";
      const scripted = scriptedFetch([
        { body: { request_id: "abc", status_url: `${queue}/status`, response_url: queue, cancel_url: `${queue}/cancel` } },
        { body: { status: "COMPLETED" } },
        { status: 422, body: { detail: "image too small" } },
      ]);
      delete process.env.FAL_QUEUE_BASE_URL;
      const direct = new FalProviderAdapter(scripted.fetchFn);
      direct.pollIntervalMs = 0;
      await expect(direct.generateVideo({ startImageUrl: "https://example.com/a.jpg" })).rejects.toThrow(
        '[Fal.ai] Video generation failed (422): {"detail":"image too small"}'
      );
      expect(scripted.calls.map((call) => [call.method, call.url, call.authorization])).toEqual([
        ["POST", "https://queue.fal.run/fal-ai/kling-video/v1/standard/image-to-video", "Key k"],
        ["GET", `${queue}/status`, "Key k"],
        ["GET", queue, "Key k"],
      ]);

      // An unknown status ends the call instead of polling for ever
      const odd = scriptedFetch([
        { body: { request_id: "abc", status_url: `${queue}/status`, response_url: queue, cancel_url: `${queue}/cancel` } },
        { body: { status: "LOST" } },
      ]);
      await expect(new FalProviderAdapter(odd.fetchFn).generateVideo({ startImageUrl: "https://example.com/a.jpg" })).rejects.toThrow(
        'unexpected queue status "LOST"'
      );
    });

    it("Fal: a status or result URL outside the queue's origin is refused and the key is not sent to it", async () => {
      process.env.FAL_KEY = "k";
      delete process.env.FAL_QUEUE_BASE_URL;
      const good = "https://queue.fal.run/fal-ai/kling-video/requests/abc";
      for (const urls of [
        { status_url: "https://evil.example/requests/abc/status", response_url: good },
        { status_url: `${good}/status`, response_url: "https://queue.fal.run.evil.example/requests/abc" },
        { status_url: "http://queue.fal.run/fal-ai/kling-video/requests/abc/status", response_url: good },
        { response_url: good },
        { status_url: "not a url", response_url: good },
      ]) {
        const scripted = scriptedFetch([{ body: { request_id: "abc", ...urls } }]);
        await expect(
          new FalProviderAdapter(scripted.fetchFn).generateVideo({ startImageUrl: "https://example.com/a.jpg" })
        ).rejects.toThrow("outside https://queue.fal.run; it is not followed");
        expect(scripted.calls).toHaveLength(1);
      }
    });

    it("Fal: at the deadline a queued request is cancelled; a submit that never answered leaves nothing to cancel", async () => {
      const adapter = falAdapter();
      process.env.AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN = "400";
      providerStub().set({ videoQueueHoldMs: 10_000 });
      await expect(adapter.generateVideo({ startImageUrl: await image("#404040") })).rejects.toThrow(
        "[Fal.ai] video_gen timed out after 400 ms"
      );
      await vi.waitFor(
        () => {
          const cancel = providerStub().requests.find((r) => r.method === "PUT");
          expect(cancel?.path).toMatch(/^\/fal-queue\/fal-ai\/kling-video\/requests\/[a-z0-9]+\/cancel$/);
          expect(cancel?.status).toBe(202);
          expect(cancel?.authorized).toBe(true);
        },
        { timeout: 3000 }
      );
      // Only status checks happened in between: the result was never asked for
      expect(providerStub().requests.filter((r) => r.method === "GET").every((r) => r.status === 202)).toBe(true);

      providerStub().reset();
      providerStub().delay({ provider: "fal", ms: 5000 });
      await expect(adapter.generateVideo({ startImageUrl: await image("#404040") })).rejects.toThrow("timed out after 400 ms");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(providerStub().requests.map((r) => r.method)).toEqual(["POST"]);
    });

    it("Replicate: kling-v2.1 with pro mode and end_image for a keyframe pair, standard mode without an end image", async () => {
      process.env.REPLICATE_API_TOKEN = "test-replicate-token";
      const done = { id: "pred_video", status: "succeeded", output: "https://replicate.delivery/clip.mp4" };
      const pair = scriptedFetch([{ status: 201, body: done }]);
      const res = await new ReplicateProviderAdapter(pair.fetchFn).generateVideo({
        startImageUrl: "https://example.com/a.jpg",
        endImageUrl: "https://example.com/b.jpg",
        prompt: "Camera tilts up",
        negativePrompt: "flicker",
        durationSeconds: 3,
        cfgScale: 0.5,
      });
      expect(pair.calls[0].url).toMatch(/\/v1\/models\/kwaivgi\/kling-v2\.1\/predictions$/);
      expect(pair.calls[0].body).toEqual({
        input: {
          start_image: "https://example.com/a.jpg",
          end_image: "https://example.com/b.jpg",
          prompt: "Camera tilts up",
          negative_prompt: "flicker",
          duration: 5,
          mode: "pro",
        },
      });
      expect(res).toMatchObject({
        videoUrl: "https://replicate.delivery/clip.mp4",
        provider: "replicate",
        model: "kwaivgi/kling-v2.1",
        durationSeconds: 5,
        estimatedUsd: 0.45,
      });

      const single = scriptedFetch([{ status: 201, body: done }]);
      const plain = await new ReplicateProviderAdapter(single.fetchFn).generateVideo({
        startImageUrl: "https://example.com/a.jpg",
        durationSeconds: 10,
      });
      expect(single.calls[0].body).toEqual({
        input: { start_image: "https://example.com/a.jpg", prompt: "cinematic camera trajectory", duration: 10, mode: "standard" },
      });
      expect(plain.estimatedUsd).toBe(0.5);
    });
  });
});
