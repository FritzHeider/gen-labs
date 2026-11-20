import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "@/app/api/styles/extract-dna/route";
import { prisma } from "@/lib/db/prisma";

describe("API Route: POST /api/styles/extract-dna", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("returns 200 with StyleDNA and meta when given a valid imageUrl", async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    process.env.MOCK_LLM = "true";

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
    expect(json.meta.provider).toBe("mock");
    expect(json.meta.latencyMs).toBeGreaterThanOrEqual(0);
    expect(json.meta.estimatedUsd).toBeGreaterThanOrEqual(0);
  });

  it("returns 200 when given a base64 data URL", async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    process.env.MOCK_LLM = "true";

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

  it("returns 502 when upstream provider fails and no mock mode is enabled", async () => {
    process.env.OPENAI_API_KEY = "sk-bad-key";
    delete process.env.ANTHROPIC_API_KEY;
    process.env.MOCK_LLM = "false";
    const previousNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";

    // Mock global fetch to return 502/error
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 502,
      text: async () => "Upstream Cloudflare Gateway Timeout",
    } as any);

    try {
      const request = new Request("http://localhost:3000/api/styles/extract-dna", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageUrl: "https://example.com/test.jpg",
        }),
      });

      const response = await POST(request);
      expect(response.status).toBe(502);

      const json = await response.json();
      expect(json.error).toContain("Upstream");
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = previousNodeEnv;
      fetchSpy.mockRestore();
    }
  });
});
