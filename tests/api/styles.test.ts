import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "@/app/api/styles/extract-dna/route";
import { prisma } from "@/lib/db/prisma";
import { clearProviderEnv, useProviderStub } from "../support/provider-env";

describe("API Route: POST /api/styles/extract-dna", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  const providerStub = useProviderStub();

  function dnaRequest(body: Record<string, unknown>): Request {
    return new Request("http://localhost:3000/api/styles/extract-dna", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("returns 200 with StyleDNA and meta when given a valid imageUrl", async () => {
    const request = new Request("http://localhost:3000/api/styles/extract-dna", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        imageUrl: "https://example.com/cinematic-frame.png",
        userNotes: "Extract 35mm film stock and low key lighting",
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);

    const json = await response.json();
    expect(json.success).toBe(true);
    expect(json.data).toBeDefined();
    expect(json.data.subject_dna).toBeDefined();
    expect(json.data.environment_dna).toBeDefined();
    expect(json.data.lighting_and_lut).toBeDefined();
    expect(json.data.color_palette).toHaveLength(5);
    expect(json.data.color_palette[0].hex).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(json.data.suggested_cube_lut).toBe("Kodak Portra 400");
    expect(json.meta).toBeDefined();
    expect(json.meta.provider).toBe("openai");
    expect(json.meta.model).toBe("gpt-4o");
    expect(providerStub().requests.map((r) => `${r.provider} ${r.status}`)).toEqual(["openai 200"]);
    expect(json.meta.latencyMs).toBeGreaterThanOrEqual(0);
    expect(json.meta.estimatedUsd).toBeGreaterThanOrEqual(0);
  });

  it("returns 200 when given a base64 data URL", async () => {
    const base64Pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    const request = new Request("http://localhost:3000/api/styles/extract-dna", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        imageUrl: base64Pixel,
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);

    const json = await response.json();
    expect(json.success).toBe(true);
    expect(json.data.color_palette).toHaveLength(5);
  });

  it("returns 400 when imageUrl is missing or empty", async () => {
    const request = new Request("http://localhost:3000/api/styles/extract-dna", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userNotes: "Missing image",
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(400);

    const json = await response.json();
    expect(json.error).toBe("Validation failed");
    expect(json.details.imageUrl).toBeDefined();
  });

  it("returns 400 when body is not valid JSON", async () => {
    const request = new Request("http://localhost:3000/api/styles/extract-dna", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not-json{",
    });

    const response = await POST(request);
    expect(response.status).toBe(400);

    const json = await response.json();
    expect(json.error).toBe("Invalid JSON request body");
  });

  it("returns 502 when every configured LLM provider fails", async () => {
    providerStub().fail({ provider: "openai", status: 502 });
    providerStub().fail({ provider: "anthropic", status: 529 });

    const response = await POST(dnaRequest({ imageUrl: "https://example.com/test.jpg" }));
    expect(response.status).toBe(502);
    const json = await response.json();
    expect(json.error).toContain("All LLM providers failed");
    expect(json.error).toContain("OpenAI HTTP 502");
    expect(json.error).toContain("Anthropic HTTP 529");
  });

  it("returns 502 when the provider rejects the API key", async () => {
    process.env.OPENAI_API_KEY = "sk-bad-key";
    delete process.env.ANTHROPIC_API_KEY;

    const response = await POST(dnaRequest({ imageUrl: "https://example.com/test.jpg" }));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain("OpenAI HTTP 401");
    expect(providerStub().requests.map((r) => `${r.provider} ${r.authorized}`)).toEqual(["openai false"]);
  });

  it("falls back to Anthropic when OpenAI fails, and uses Anthropic alone when it is the only key", async () => {
    providerStub().fail({ provider: "openai", status: 500 });
    const afterFailure = await POST(dnaRequest({ imageUrl: "https://example.com/test.jpg" }));
    expect(afterFailure.status).toBe(200);
    expect((await afterFailure.json()).meta.provider).toBe("anthropic");

    providerStub().reset();
    delete process.env.OPENAI_API_KEY;
    const anthropicOnly = await POST(dnaRequest({ imageUrl: "https://example.com/test.jpg" }));
    expect(anthropicOnly.status).toBe(200);
    expect((await anthropicOnly.json()).meta.provider).toBe("anthropic");
    expect(providerStub().requests.map((r) => r.provider)).toEqual(["anthropic"]);
  });

  it("returns 503 naming the missing variables when no LLM key is configured, without calling anyone", async () => {
    clearProviderEnv();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const usageBefore = await prisma.providerUsageLog.count();

    const response = await POST(dnaRequest({ imageUrl: "https://example.com/test.jpg" }));
    expect(response.status).toBe(503);
    expect((await response.json()).error).toBe(
      "No LLM provider is configured: set GEMINI_API_KEY or OPENAI_API_KEY or ANTHROPIC_API_KEY"
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await prisma.providerUsageLog.count()).toBe(usageBefore);
  });

  it("answers 500 with the variable name when a base URL is not a URL", async () => {
    process.env.OPENAI_BASE_URL = "not a url";
    delete process.env.ANTHROPIC_API_KEY;
    const response = await POST(dnaRequest({ imageUrl: "https://example.com/test.jpg" }));
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe(
      "OPENAI_BASE_URL is not a usable base URL: it cannot be parsed as a URL"
    );
    expect(providerStub().requests).toHaveLength(0);
  });
});
