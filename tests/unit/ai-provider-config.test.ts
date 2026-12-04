import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { getProviderBaseUrl } from "@/lib/ai/endpoints";
import { AIProviderEndpointError, AIProviderNotConfiguredError } from "@/lib/ai/errors";
import { isLlmConfigured } from "@/lib/ai/llm-client";
import {
  AIProviderRegistry,
  aiRegistry,
  isImageProviderConfigured,
} from "@/lib/ai/providers/registry";
import { FalProviderAdapter } from "@/lib/ai/providers/fal-adapter";
import { ReplicateProviderAdapter } from "@/lib/ai/providers/replicate-adapter";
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
