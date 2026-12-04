import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { getProviderBaseUrl } from "@/lib/ai/endpoints";
import { AIProviderEndpointError, AIProviderNotConfiguredError, AIProviderTimeoutError } from "@/lib/ai/errors";
import { isLlmConfigured } from "@/lib/ai/llm-client";
import {
  AIProviderRegistry,
  aiRegistry,
  isImageProviderConfigured,
} from "@/lib/ai/providers/registry";
import { FalProviderAdapter } from "@/lib/ai/providers/fal-adapter";
import { ReplicateProviderAdapter, replicateCreateWaitSeconds } from "@/lib/ai/providers/replicate-adapter";
import { AIProviderFailoverError } from "@/lib/ai/providers/types";
import { prisma } from "@/lib/db/prisma";
import { createProject } from "@/lib/db/repositories/project-repository";
import { POST as generateGrid } from "@/app/api/grids/generate/route";
import { POST as removeBg } from "@/app/api/assets/[assetId]/remove-bg/route";
import { POST as createAssetRoute } from "@/app/api/assets/route";
import { clearProviderEnv, useProviderStub } from "../support/provider-env";

function dataUrlBytes(url: string): Buffer {
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}

describe("AI provider configuration (fix:mocks-in-src)", () => {
  const providerStub = useProviderStub();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("getProviderBaseUrl", () => {
    it("falls back to the public endpoints when the variable is unset or blank", () => {
      clearProviderEnv();
      expect(getProviderBaseUrl("openai")).toBe("https://api.openai.com/v1");
      expect(getProviderBaseUrl("anthropic")).toBe("https://api.anthropic.com/v1");
      expect(getProviderBaseUrl("fal")).toBe("https://fal.run");
      expect(getProviderBaseUrl("replicate")).toBe("https://api.replicate.com/v1");
      process.env.FAL_BASE_URL = "   ";
      expect(getProviderBaseUrl("fal")).toBe("https://fal.run");
    });

    it("reads the variable at call time and strips trailing slashes", () => {
      process.env.FAL_BASE_URL = "https://gateway.example.com/fal///";
      expect(getProviderBaseUrl("fal")).toBe("https://gateway.example.com/fal");
      process.env.FAL_BASE_URL = "http://127.0.0.1:4010";
      expect(getProviderBaseUrl("fal")).toBe("http://127.0.0.1:4010");
    });

    it("refuses values that are not plain http(s) URLs, naming the variable", () => {
      const bad: Array<[string, string]> = [
        ["not a url", "cannot be parsed"],
        ["ftp://example.com/v1", "not http or https"],
        ["file:///etc/passwd", "not http or https"],
        ["https://example.com/v1?key=1", "query string"],
        ["https://user:pw@example.com/v1", "credentials"],
      ];
      for (const [value, reason] of bad) {
        process.env.REPLICATE_BASE_URL = value;
        expect(() => getProviderBaseUrl("replicate"), value).toThrow(AIProviderEndpointError);
        expect(() => getProviderBaseUrl("replicate"), value).toThrow(new RegExp(`REPLICATE_BASE_URL.*${reason}`));
      }
    });
  });

  describe("registry with unconfigured providers", () => {
    it("reports configuration per adapter from the environment", () => {
      expect(isImageProviderConfigured()).toBe(true);
      expect(isLlmConfigured()).toBe(true);
      delete process.env.FAL_KEY;
      expect(new FalProviderAdapter().isConfigured()).toBe(false);
      expect(new ReplicateProviderAdapter().isConfigured()).toBe(true);
      expect(isImageProviderConfigured()).toBe(true);
      clearProviderEnv();
      expect(isImageProviderConfigured()).toBe(false);
      expect(isLlmConfigured()).toBe(false);
    });

    it("uses Replicate alone when only it has a key: Fal is not called and its circuit stays untouched", async () => {
      delete process.env.FAL_KEY;
      const project = await createProject({ title: "Replicate Only Project" });
      const registry = new AIProviderRegistry({ circuitBreakerConfig: { failureThreshold: 1 } });

      const result = await registry.generateImage({ prompt: "only replicate", projectId: project.id });
      expect(result.provider).toBe("replicate");
      const image = await sharp(dataUrlBytes(result.imageUrl)).metadata();
      expect([image.format, image.width, image.height]).toEqual(["png", 1280, 720]);

      expect(providerStub().requests.map((r) => r.provider)).toEqual(["replicate"]);
      expect(registry.getCircuitBreaker().getStats("fal")).toMatchObject({ state: "closed", failureCount: 0 });
      const logs = await prisma.providerUsageLog.findMany({ where: { projectId: project.id } });
      expect(logs.map((log) => [log.provider, log.success])).toEqual([["replicate", true]]);
    });

    it("throws AIProviderNotConfiguredError with no call, no circuit record and no usage row when no key is set", async () => {
      clearProviderEnv();
      const project = await createProject({ title: "No Image Provider Project" });
      const fetchFn = vi.fn();
      const registry = new AIProviderRegistry({ circuitBreakerConfig: { failureThreshold: 1 } });

      for (let i = 0; i < 3; i++) {
        const attempt = registry.generateImage({
          prompt: "nobody home",
          projectId: project.id,
          fetchFn: fetchFn as unknown as typeof fetch,
        });
        await expect(attempt).rejects.toBeInstanceOf(AIProviderNotConfiguredError);
        await expect(attempt).rejects.toThrow("No image provider is configured: set FAL_KEY or REPLICATE_API_TOKEN");
      }
      expect(fetchFn).not.toHaveBeenCalled();
      for (const name of ["fal", "replicate"] as const) {
        expect(registry.getCircuitBreaker().getStats(name)).toMatchObject({ state: "closed", failureCount: 0 });
      }
      expect(await prisma.providerUsageLog.count({ where: { projectId: project.id } })).toBe(0);

      // Keys arriving later are picked up without a restart
      Object.assign(process.env, providerStub().env());
      expect((await registry.generateImage({ prompt: "back" })).provider).toBe("fal");
    });

    it("has no offline switch: MOCK_AI_PROVIDERS changes nothing", async () => {
      clearProviderEnv();
      process.env.MOCK_AI_PROVIDERS = "true";
      await expect(aiRegistry.generateImage({ prompt: "x" })).rejects.toBeInstanceOf(AIProviderNotConfiguredError);
    });

    it("fails over from Fal to Replicate on a real HTTP 500 and reports both when both fail", async () => {
      providerStub().fail({ provider: "fal", status: 500 });
      const registry = new AIProviderRegistry();
      const rescued = await registry.generateImage({ prompt: "failover" });
      expect(rescued.provider).toBe("replicate");
      expect(providerStub().requests.map((r) => `${r.provider} ${r.status}`)).toEqual(["fal 500", "replicate 201"]);

      providerStub().fail({ provider: "fal", status: 503 });
      providerStub().fail({ provider: "replicate", status: 429 });
      const attempt = registry.generateImage({ prompt: "both down" });
      await expect(attempt).rejects.toBeInstanceOf(AIProviderFailoverError);
      await expect(attempt).rejects.toThrow(/Fal\.ai\] Image generation failed \(503\).*Replicate\] Prediction creation failed \(429\)/s);
    });

    it("treats a malformed base URL as a configuration error, not a provider failure", async () => {
      process.env.FAL_BASE_URL = "not a url";
      const registry = new AIProviderRegistry({ circuitBreakerConfig: { failureThreshold: 1 } });
      await expect(registry.generateImage({ prompt: "x" })).rejects.toBeInstanceOf(AIProviderEndpointError);
      expect(registry.getCircuitBreaker().getStats("fal")).toMatchObject({ state: "closed", failureCount: 0 });
      expect(providerStub().requests).toHaveLength(0);
    });
  });

  describe("provider stub wire formats", () => {
    it("answers 401 when the key is missing or wrong, for each provider", async () => {
      const base = providerStub().url;
      const calls: Array<[string, Record<string, string>]> = [
        [`${base}/openai/v1/chat/completions`, {}],
        [`${base}/openai/v1/chat/completions`, { Authorization: "Bearer wrong" }],
        [`${base}/anthropic/v1/messages`, { "anthropic-version": "2023-06-01" }],
        [`${base}/fal/fal-ai/flux-pro`, { Authorization: "Bearer stub-key" }],
        [`${base}/replicate/v1/models/black-forest-labs/flux-1.1-pro/predictions`, { Authorization: "Key stub-key" }],
      ];
      for (const [url, headers] of calls) {
        const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" });
        expect(res.status, url).toBe(401);
      }
      expect(providerStub().requests.every((r) => r.authorized === false && r.status === 401)).toBe(true);
    });

    it("gives different prompts different pictures and the same prompt the same picture", async () => {
      const adapter = new FalProviderAdapter();
      const a = await adapter.generateImage({ prompt: "red barn at noon", width: 64, height: 36 });
      const b = await adapter.generateImage({ prompt: "blue harbour at dusk", width: 64, height: 36 });
      const again = await adapter.generateImage({ prompt: "red barn at noon", width: 64, height: 36 });
      expect(a.imageUrl).not.toBe(b.imageUrl);
      expect(a.imageUrl).toBe(again.imageUrl);
    });

    it("serves every Replicate operation, including the polling path", async () => {
      const adapter = new ReplicateProviderAdapter();
      const image = await adapter.generateImage({ prompt: "replicate tile", aspectRatio: "9:16" });
      const meta = await sharp(dataUrlBytes(image.imageUrl)).metadata();
      expect([meta.width, meta.height]).toEqual([720, 1280]);

      const cutout = await adapter.removeBackground({ imageUrl: image.imageUrl });
      expect((await sharp(dataUrlBytes(cutout.cutoutImageUrl)).stats()).channels[3].min).toBe(0);
      expect((await adapter.upscaleTile({ imageUrl: image.imageUrl })).imageUrl.startsWith("data:image/png")).toBe(true);
      expect((await adapter.estimateDepth({ imageUrl: image.imageUrl })).depthMapUrl.startsWith("data:image/png")).toBe(true);
      expect((await adapter.generateFoley({ prompt: "rain", durationSeconds: 1 })).audioUrl.startsWith("data:audio/wav")).toBe(true);

      // Without "Prefer: wait" the stub answers "starting" and the adapter has to poll urls.get
      const noWaitFetch: typeof fetch = (input, init) => {
        const headers = new Headers(init?.headers);
        headers.delete("Prefer");
        return fetch(input, { ...init, headers });
      };
      const polled = await new ReplicateProviderAdapter(noWaitFetch).generateImage({ prompt: "polled tile" });
      expect(polled.imageUrl.startsWith("data:image/png")).toBe(true);
      const last = providerStub().requests.slice(-2).map((r) => `${r.method} ${r.status}`);
      expect(last).toEqual(["POST 201", "GET 200"]);
    });
  });

  describe("request deadline of the adapters (fix:image-provider-request-timeout)", () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const imageRequests = () => providerStub().requests.filter((r) => r.provider === "fal" || r.provider === "replicate");

    afterEach(() => {
      delete process.env.AI_PROVIDER_TIMEOUT_MS;
      delete process.env.AI_PROVIDER_TIMEOUT_MS_TILE_IMAGE;
    });

    it("Fal: a held request is aborted at the deadline and reported as AIProviderTimeoutError", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "150";
      providerStub().delay({ provider: "fal", ms: 5000 });

      const started = performance.now();
      const error = await new FalProviderAdapter().generateImage({ prompt: "held tile" }).catch((e: unknown) => e);
      const elapsed = performance.now() - started;

      expect(error).toBeInstanceOf(AIProviderTimeoutError);
      expect((error as Error).message).toBe("[Fal.ai] tile_image timed out after 150 ms");
      expect(elapsed).toBeGreaterThanOrEqual(140);
      expect(elapsed).toBeLessThan(2000);

      // The connection was really dropped by the adapter, not left open until the stub answered
      await vi.waitFor(() => expect(imageRequests()[0]?.closedByClient).toBe(true), { timeout: 2000 });
      expect(imageRequests()).toHaveLength(1);
      expect(imageRequests()[0].finishedAtMs).toBeNull();
    });

    it("Fal: the per-operation variable applies, and the other six methods run under a deadline too", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "60000";
      process.env.AI_PROVIDER_TIMEOUT_MS_TILE_IMAGE = "120";
      providerStub().delay({ provider: "fal", ms: 5000 });
      await expect(new FalProviderAdapter().generateImage({ prompt: "held" })).rejects.toThrow(
        "[Fal.ai] tile_image timed out after 120 ms"
      );

      process.env.AI_PROVIDER_TIMEOUT_MS = "100";
      const hung: typeof fetch = () => new Promise<Response>(() => undefined);
      const adapter = new FalProviderAdapter(hung);
      const image = "data:image/png;base64,AAAA";
      const outcomes = await Promise.all(
        [
          adapter.upscaleTile({ imageUrl: image }),
          adapter.inpaintTile({ imageUrl: image, maskUrl: image, prompt: "p" }),
          adapter.estimateDepth({ imageUrl: image }),
          adapter.removeBackground({ imageUrl: image }),
          adapter.generateVideo({ startImageUrl: image }),
          adapter.generateFoley({ prompt: "rain" }),
        ].map((call) => call.then(() => "resolved", (e: unknown) => (e as Error).message))
      );
      expect(outcomes).toEqual(
        ["upscale_4k", "tile_inpaint", "depth_map", "remove_bg", "video_gen", "foley_audio"].map(
          (operation) => `[Fal.ai] ${operation} timed out after 100 ms`
        )
      );
    });

    it("Fal: a response that is slow but under the deadline succeeds", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "3000";
      providerStub().delay({ provider: "fal", ms: 300 });
      const result = await new FalProviderAdapter().generateImage({ prompt: "slow but fine" });
      expect(result.imageUrl.startsWith("data:image/png")).toBe(true);
      expect(result.latencyMs).toBeGreaterThanOrEqual(290);
      expect(imageRequests()[0]).toMatchObject({ status: 200, closedByClient: false });
    });

    it("Replicate: a held create request times out, and Prefer: wait ends before the deadline", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "150";
      providerStub().delay({ provider: "replicate", ms: 5000 });
      const prefer: string[] = [];
      const recordingFetch: typeof fetch = (input, init) => {
        prefer.push(new Headers(init?.headers).get("Prefer") ?? "");
        return fetch(input, init);
      };

      const started = performance.now();
      const error = await new ReplicateProviderAdapter(recordingFetch).generateImage({ prompt: "held" }).catch((e: unknown) => e);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(error).toBeInstanceOf(AIProviderTimeoutError);
      expect((error as Error).message).toBe("[Replicate] tile_image timed out after 150 ms");
      // Under 2 s there is no room for a held create request: no header, the API answers at once
      expect(prefer).toEqual([""]);
      await vi.waitFor(() => expect(imageRequests()[0]?.closedByClient).toBe(true), { timeout: 2000 });
      // No prediction id was ever known, so there is nothing to cancel
      await sleep(100);
      expect(imageRequests()).toHaveLength(1);

      process.env.AI_PROVIDER_TIMEOUT_MS = "45000";
      await new ReplicateProviderAdapter(recordingFetch).generateImage({ prompt: "fine" });
      process.env.AI_PROVIDER_TIMEOUT_MS = "300000";
      await new ReplicateProviderAdapter(recordingFetch).generateImage({ prompt: "fine" });
      expect(prefer.slice(1)).toEqual(["wait=40", "wait=60"]);
    });

    it("Replicate: the create wait leaves a margin before the deadline", () => {
      expect([500, 1999, 2000, 3000, 8000, 10_000, 45_000, 65_000, 120_000, 300_000].map(replicateCreateWaitSeconds)).toEqual([
        null, null, 1, 1, 4, 5, 40, 60, 60, 60,
      ]);
    });

    it("Replicate: a create request held for the Prefer: wait time still leaves time to cancel the running prediction", async () => {
      // Like the real API in sync mode: the create request is held for the "Prefer: wait" seconds
      // and then answered with the prediction, still running.
      process.env.AI_PROVIDER_TIMEOUT_MS = "2500";
      const calls: string[] = [];
      const processing = {
        id: "pred_slow",
        status: "processing",
        urls: {
          get: "https://api.replicate.com/v1/predictions/pred_slow",
          cancel: "https://api.replicate.com/v1/predictions/pred_slow/cancel",
        },
      };
      const hold = (ms: number, signal?: AbortSignal | null) =>
        new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, ms);
          signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        });
      const syncModeFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/cancel")) {
          calls.push("cancel");
        } else if (init?.method === "POST") {
          const prefer = new Headers(init.headers).get("Prefer") ?? "";
          calls.push(`create ${prefer}`);
          await hold(Number(prefer.split("=")[1]) * 1000 + 50, init.signal);
        } else {
          calls.push("poll");
          await hold(20, init?.signal);
        }
        return { ok: true, status: 200, json: async () => processing, body: null } as unknown as Response;
      }) as typeof fetch;
      const adapter = new ReplicateProviderAdapter(syncModeFetch);
      adapter.pollIntervalMs = 100;

      const started = performance.now();
      const error = await adapter.generateImage({ prompt: "cold start" }).catch((e: unknown) => e);
      const elapsed = performance.now() - started;
      expect(error).toBeInstanceOf(AIProviderTimeoutError);
      expect((error as Error).message).toBe("[Replicate] tile_image timed out after 2500 ms");
      expect(elapsed).toBeGreaterThanOrEqual(2400);
      expect(elapsed).toBeLessThan(4000);

      await sleep(100);
      expect(calls[0]).toBe("create wait=1");
      expect(calls.filter((c) => c === "cancel")).toHaveLength(1);
      expect(calls.filter((c) => c === "poll").length).toBeGreaterThan(1);
    });

    it("Replicate: a held poll times out and the running prediction gets one cancel request", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "400";
      // Without "Prefer: wait" the stub answers "starting"; the first poll is then held by the stub
      const noWaitFetch: typeof fetch = (input, init) => {
        const headers = new Headers(init?.headers);
        headers.delete("Prefer");
        if ((init?.method ?? "GET") === "GET") providerStub().delay({ provider: "replicate", ms: 5000 });
        return fetch(input, { ...init, headers });
      };
      const adapter = new ReplicateProviderAdapter(noWaitFetch);
      adapter.pollIntervalMs = 10;

      const started = performance.now();
      await expect(adapter.generateImage({ prompt: "never done" })).rejects.toThrow(
        "[Replicate] tile_image timed out after 400 ms"
      );
      expect(performance.now() - started).toBeLessThan(2500);

      await vi.waitFor(
        () => expect(imageRequests().filter((r) => r.path.endsWith("/cancel")).map((r) => r.status)).toEqual([200]),
        { timeout: 2000 }
      );
      const log = imageRequests().map((r) => `${r.method} ${r.path.replace(/[0-9a-f]{32}/, "ID")} ${r.status}`);
      expect(log).toEqual([
        "POST /replicate/v1/models/black-forest-labs/flux-1.1-pro/predictions 201",
        "GET /replicate/v1/predictions/ID 0",
        "POST /replicate/v1/predictions/ID/cancel 200",
      ]);
      expect(imageRequests()[1].closedByClient).toBe(true);
    });

    it("Replicate: a prediction that never leaves 'processing' ends at the deadline, also with a fetch that ignores the signal", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "200";
      const calls: string[] = [];
      const processing = {
        id: "pred_stuck",
        status: "processing",
        urls: {
          get: "https://api.replicate.com/v1/predictions/pred_stuck",
          cancel: "https://api.replicate.com/v1/predictions/pred_stuck/cancel",
        },
      };
      const stuckFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        calls.push(`${init?.method ?? "GET"} ${String(input)}`);
        return { ok: true, status: 200, json: async () => processing, body: null } as unknown as Response;
      }) as typeof fetch;
      const adapter = new ReplicateProviderAdapter(stuckFetch);
      adapter.pollIntervalMs = 0;

      const error = await adapter.removeBackground({ imageUrl: "data:image/png;base64,AAAA" }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AIProviderTimeoutError);
      expect((error as Error).message).toBe("[Replicate] remove_bg timed out after 200 ms");

      await sleep(50);
      const countAfterTimeout = calls.length;
      expect(calls.filter((c) => c.startsWith("POST") && c.endsWith("/cancel"))).toHaveLength(1);
      expect(calls.filter((c) => c.startsWith("GET")).length).toBeGreaterThan(1);
      // The poll loop has stopped: nothing more is sent
      await sleep(100);
      expect(calls.length).toBe(countAfterTimeout);
    });

    it("Replicate: an unfinished prediction without a polling URL is an error that says so", async () => {
      const noUrlFetch = (async () =>
        ({ ok: true, status: 201, json: async () => ({ id: "pred_nourl", status: "starting" }) }) as unknown as Response) as typeof fetch;
      await expect(new ReplicateProviderAdapter(noUrlFetch).generateImage({ prompt: "x" })).rejects.toThrow(
        "[Replicate] Prediction pred_nourl is still starting and the response has no polling URL."
      );
    });

    it("keeps configuration errors as they are: missing key and bad base URL are not timeouts", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "100";
      process.env.FAL_BASE_URL = "ftp://nope";
      await expect(new FalProviderAdapter().generateImage({ prompt: "x" })).rejects.toBeInstanceOf(AIProviderEndpointError);
      process.env.REPLICATE_BASE_URL = "ftp://nope";
      await expect(new ReplicateProviderAdapter().generateImage({ prompt: "x" })).rejects.toBeInstanceOf(AIProviderEndpointError);
      delete process.env.FAL_KEY;
      await expect(new FalProviderAdapter().generateImage({ prompt: "x" })).rejects.toThrow("Missing FAL_KEY");
    });
  });

  describe("routes without a configured provider answer 503 and create nothing", () => {

    function post(url: string, body: unknown): Request {
      return new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }

    it("POST /api/grids/generate: 503 for a missing LLM key and for a missing image key, no grid row", async () => {
      const project = await createProject({ title: "Unconfigured Generate Project" });
      const before = await prisma.gridGeneration.count();
      const body = { projectId: project.id, userPrompt: "A lighthouse in a storm" };

      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      const noLlm = await generateGrid(post("http://localhost:3000/api/grids/generate", body));
      expect(noLlm.status).toBe(503);
      expect(await noLlm.json()).toEqual({ error: "No LLM provider is configured: set OPENAI_API_KEY or ANTHROPIC_API_KEY" });

      Object.assign(process.env, providerStub().env());
      delete process.env.FAL_KEY;
      delete process.env.REPLICATE_API_TOKEN;
      const noImage = await generateGrid(post("http://localhost:3000/api/grids/generate", body));
      expect(noImage.status).toBe(503);
      expect(await noImage.json()).toEqual({ error: "No image provider is configured: set FAL_KEY or REPLICATE_API_TOKEN" });

      expect(await prisma.gridGeneration.count()).toBe(before);
      expect(providerStub().requests).toHaveLength(0);

      // Validation still comes first
      const invalid = await generateGrid(post("http://localhost:3000/api/grids/generate", { projectId: project.id }));
      expect(invalid.status).toBe(400);
    });

    it("POST /api/assets and /remove-bg: the asset is created with a failed cutout, remove-bg is 503", async () => {
      delete process.env.FAL_KEY;
      delete process.env.REPLICATE_API_TOKEN;
      const reference = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#336699" } }).png().toBuffer();

      const created = await createAssetRoute(
        post("http://localhost:3000/api/assets", {
          name: "Unconfigured Cutout",
          category: "product",
          referenceImageUrl: `data:image/png;base64,${reference.toString("base64")}`,
          lockedVisualDna: "blue square",
        })
      );
      expect(created.status).toBe(201);
      const json = await created.json();
      const assetId = json.data.id as string;
      try {
        expect(json.cutout).toEqual({
          status: "failed",
          message: "Background removal is unavailable: No image provider is configured: set FAL_KEY or REPLICATE_API_TOKEN",
        });
        expect(json.data.cutoutImageUrl ?? null).toBeNull();

        const res = await removeBg(post(`http://localhost:3000/api/assets/${assetId}/remove-bg`, {}), {
          params: Promise.resolve({ assetId }),
        });
        expect(res.status).toBe(503);
        expect((await res.json()).error).toContain("set FAL_KEY or REPLICATE_API_TOKEN");
        expect(fs.existsSync(path.join(process.cwd(), "public", "media", "assets", assetId, "cutout.png"))).toBe(false);
        expect(providerStub().requests).toHaveLength(0);
      } finally {
        await prisma.assetLockerItem.deleteMany({ where: { id: assetId } });
        await fs.promises.rm(path.join(process.cwd(), "public", "media", "assets", assetId), { recursive: true, force: true });
      }
    });
  });
});
