import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import {
  generateStructuredCompletion,
  extractStyleDna,
  cleanJsonString,
} from "@/lib/ai/llm-client";
import {
  StyleDnaSchema,
  StyleDnaInputSchema,
  buildStyleDnaPrompt,
  STYLE_DNA_SYSTEM_PROMPT,
} from "@/lib/ai/prompts";
import { prisma } from "@/lib/db/prisma";
import { AIProviderNotConfiguredError, LlmProvidersFailedError } from "@/lib/ai/errors";
import { STYLE_DNA_FIXTURE } from "../support/llm-fixtures";
import { clearProviderEnv, useProviderStub } from "../support/provider-env";
import { createProject } from "@/lib/db/repositories/project-repository";

describe("Task 2.2: Multimodal LLM Client & Seed/Style Extraction", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  const providerStub = useProviderStub({ configure: false });

  describe("Style DNA System Prompt & Schemas", () => {
    it("verifies STYLE_DNA_SYSTEM_PROMPT contains all required extraction directives", () => {
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("Specialist Visual Stylist, Master Colorist");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("subject_dna");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("environment_dna");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("lighting_and_lut");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("Harmonic 5-Swatch Color Palette");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("lens_and_composition");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("artistic_medium");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("suggested_cube_lut");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("negative_cues");
      expect(STYLE_DNA_SYSTEM_PROMPT).toContain("confidence_score");
    });

    it("successfully parses valid Style DNA matching the strict Zod schema", () => {
      const validDna = {
        subject_dna: "Cyberpunk female operative in ballistic matte jacket and glowing fiber optic braided hair",
        environment_dna: "Rain-slicked Neo-Tokyo alleyway with holographic ads and wet asphalt reflections",
        lighting_and_lut: "High-contrast neon backlighting, cool cyan key, and magenta rim reflections",
        color_palette: [
          { name: "Cyan Neon", hex: "#00f0ff", role: "dominant" },
          { name: "Deep Navy", hex: "#0d1b2a", role: "secondary" },
          { name: "Hot Magenta", hex: "#ff007f", role: "accent" },
          { name: "Shadow Obsidian", hex: "#05050a", role: "shadow" },
          { name: "Electric White", hex: "#ffffff", role: "highlight" },
        ],
        lens_and_composition: "35mm anamorphic, f/1.8, medium eye-level tracking angle with anamorphic streak flares",
        artistic_medium: "35mm anamorphic cinematic film",
        suggested_cube_lut: "Cyberpunk Neon",
        negative_cues: "washed out colors, flat daylight, cartoon cel shading, smooth plastic surfaces",
        confidence_score: 0.96,
      };

      const parsed = StyleDnaSchema.parse(validDna);
      expect(parsed.confidence_score).toBe(0.96);
      expect(parsed.color_palette).toHaveLength(5);
      expect(parsed.color_palette[0].role).toBe("dominant");
    });

    it("rejects Style DNA with invalid hex color or palette count not equal to 5", () => {
      const invalidHex = {
        subject_dna: "Sub",
        environment_dna: "Env",
        lighting_and_lut: "Light",
        color_palette: [
          { name: "Red", hex: "invalid-hex", role: "dominant" },
          { name: "Blue", hex: "#0000ff", role: "secondary" },
          { name: "Green", hex: "#00ff00", role: "accent" },
          { name: "Black", hex: "#000000", role: "shadow" },
          { name: "White", hex: "#ffffff", role: "highlight" },
        ],
        lens_and_composition: "50mm",
        artistic_medium: "Film",
        suggested_cube_lut: "Natural",
        negative_cues: "None",
        confidence_score: 0.8,
      };
      expect(() => StyleDnaSchema.parse(invalidHex)).toThrow();

      const invalidCount = {
        ...invalidHex,
        color_palette: [
          { name: "Red", hex: "#ff0000", role: "dominant" },
        ],
      };
      expect(() => StyleDnaSchema.parse(invalidCount)).toThrow();
    });

    it("verifies buildStyleDnaPrompt formats creator notes correctly", () => {
      const promptWithoutNotes = buildStyleDnaPrompt({ imageUrl: "https://example.com/shot.jpg" });
      expect(promptWithoutNotes).toContain("Please analyze the provided reference image");
      expect(promptWithoutNotes).not.toContain("Additional creator notes");

      const promptWithNotes = buildStyleDnaPrompt({
        imageUrl: "https://example.com/shot.jpg",
        userNotes: "Focus on 70s Kodachrome warm color temperature and gritty grain.",
      });
      expect(promptWithNotes).toContain("Additional creator notes & stylistic focus:");
      expect(promptWithNotes).toContain("Focus on 70s Kodachrome");
    });
  });

  describe("cleanJsonString Utility", () => {
    it("strips markdown code blocks and preamble", () => {
      const rawWithPreamble = 'Here is the extracted Style DNA:\n```json\n{"subject_dna": "Hero", "confidence_score": 0.9}\n```\nHope this helps!';
      const cleaned = cleanJsonString(rawWithPreamble);
      expect(cleaned).toBe('{"subject_dna": "Hero", "confidence_score": 0.9}');
    });

    it("handles plain JSON objects without modification", () => {
      const raw = '{"a": 1, "b": "test"}';
      expect(cleanJsonString(raw)).toBe(raw);
    });
  });

  describe("OpenAI Primary Execution with Multimodal Payload", () => {
    it("calls OpenAI chat completion with multimodal imageUrl and parses structured output", async () => {
      process.env.OPENAI_API_KEY = "sk-test-openai-key";
      delete process.env.ANTHROPIC_API_KEY;

      const mockDna = StyleDnaSchema.parse(STYLE_DNA_FIXTURE);

      let capturedUrl = "";
      let capturedBody: any = null;
      let capturedHeaders: any = null;

      const mockFetch: typeof fetch = vi.fn().mockImplementation(async (url, init) => {
        capturedUrl = url.toString();
        capturedBody = JSON.parse(init.body as string);
        capturedHeaders = init.headers;

        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify(mockDna),
                },
              },
            ],
            usage: {
              prompt_tokens: 1250,
              completion_tokens: 380,
            },
          }),
        };
      });

      const result = await generateStructuredCompletion({
        systemPrompt: "System instruction",
        userPrompt: "Analyze this image",
        imageUrl: "https://example.com/ref.png",
        schema: StyleDnaSchema,
        schemaName: "StyleDna",
        fetchFn: mockFetch,
      });

      expect(result.provider).toBe("openai");
      expect(result.model).toBe("gpt-4o");
      expect(result.data.suggested_cube_lut).toBe("Kodak Portra 400");
      expect(capturedUrl).toBe("https://api.openai.com/v1/chat/completions");
      expect(capturedHeaders["Authorization"]).toBe("Bearer sk-test-openai-key");
      expect(capturedBody.response_format).toEqual({ type: "json_object" });
      expect(capturedBody.messages[1].content).toEqual([
        { type: "text", text: "Analyze this image" },
        { type: "image_url", image_url: { url: "https://example.com/ref.png" } },
      ]);
    });
  });

  describe("Automatic Failover: OpenAI -> Anthropic", () => {
    it("fails over to Anthropic when OpenAI returns HTTP 500", async () => {
      process.env.OPENAI_API_KEY = "sk-test-openai-key";
      process.env.ANTHROPIC_API_KEY = "sk-ant-test-key";

      const mockDna = StyleDnaSchema.parse(STYLE_DNA_FIXTURE);

      let openAiAttempts = 0;
      let anthropicAttempts = 0;
      let anthropicCapturedBody: any = null;

      const mockFetch: typeof fetch = vi.fn().mockImplementation(async (url, init) => {
        const urlStr = url.toString();
        if (urlStr.includes("openai.com")) {
          openAiAttempts++;
          return {
            ok: false,
            status: 500,
            text: async () => "Internal Server Error in OpenAI cluster",
          };
        }

        if (urlStr.includes("anthropic.com")) {
          anthropicAttempts++;
          anthropicCapturedBody = JSON.parse(init.body as string);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              content: [
                {
                  text: `\`\`\`json\n${JSON.stringify(mockDna)}\n\`\`\``,
                },
              ],
              usage: {
                input_tokens: 1100,
                output_tokens: 420,
              },
            }),
          };
        }

        throw new Error(`Unexpected URL: ${urlStr}`);
      });

      const result = await generateStructuredCompletion({
        systemPrompt: "System instruction",
        userPrompt: "Analyze style",
        imageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        schema: StyleDnaSchema,
        schemaName: "StyleDna",
        fetchFn: mockFetch,
      });

      expect(openAiAttempts).toBe(1);
      expect(anthropicAttempts).toBe(1);
      expect(result.provider).toBe("anthropic");
      expect(result.model).toBe("claude-3-5-sonnet-20241022");
      expect(result.data.color_palette).toHaveLength(5);
      expect(anthropicCapturedBody.messages[0].content[0].type).toBe("image");
      expect(anthropicCapturedBody.messages[0].content[0].source.type).toBe("base64");
      expect(anthropicCapturedBody.messages[0].content[0].source.media_type).toBe("image/png");
    });
  });

  describe("No provider configured", () => {
    it("throws AIProviderNotConfiguredError before any call and writes no usage row", async () => {
      clearProviderEnv();
      const fetchFn = vi.fn();
      const project = await createProject({ title: "Unconfigured LLM Test" });

      const attempt = extractStyleDna(
        { imageUrl: "https://example.com/asset.png", userNotes: "Test note", projectId: project.id },
        { fetchFn: fetchFn as unknown as typeof fetch }
      );
      await expect(attempt).rejects.toBeInstanceOf(AIProviderNotConfiguredError);
      await expect(attempt).rejects.toMatchObject({
        message: "No LLM provider is configured: set OPENAI_API_KEY or ANTHROPIC_API_KEY",
        missing: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"],
      });
      expect(fetchFn).not.toHaveBeenCalled();
      expect(await prisma.providerUsageLog.count({ where: { projectId: project.id } })).toBe(0);
    });

    it("has no offline fallback: MOCK_LLM and NODE_ENV=test change nothing", async () => {
      clearProviderEnv();
      process.env.MOCK_LLM = "true";
      await expect(extractStyleDna({ imageUrl: "https://example.com/asset.png" })).rejects.toBeInstanceOf(
        AIProviderNotConfiguredError
      );
    });

    it("throws LlmProvidersFailedError with each provider's error when all configured providers fail", async () => {
      Object.assign(process.env, providerStub().env());
      providerStub().fail({ provider: "openai", status: 500 });
      providerStub().fail({ provider: "anthropic", status: 500 });
      const attempt = extractStyleDna({ imageUrl: "https://example.com/asset.png" });
      await expect(attempt).rejects.toBeInstanceOf(LlmProvidersFailedError);
      await expect(attempt).rejects.toMatchObject({
        providerErrors: [expect.stringContaining("OpenAI HTTP 500"), expect.stringContaining("Anthropic HTTP 500")],
      });
    });
  });

  describe("Base URL override and telemetry", () => {
    it("calls the configured OpenAI base URL (trailing slash tolerated) and logs the call", async () => {
      Object.assign(process.env, providerStub().env());
      process.env.OPENAI_BASE_URL = `${providerStub().url}/openai/v1/`;
      const project = await createProject({ title: "Telemetry Style Test" });

      const result = await extractStyleDna({
        imageUrl: "https://example.com/hero.png",
        projectId: project.id,
      });

      expect(result.provider).toBe("openai");
      expect(result.model).toBe("gpt-4o");
      expect(result.data).toEqual(StyleDnaSchema.parse(STYLE_DNA_FIXTURE));
      expect(result.estimatedUsd).toBeCloseTo(1200 * 0.0000025 + 900 * 0.00001, 6);
      expect(providerStub().requests.map((r) => [r.path, r.status, r.authorized])).toEqual([
        ["/openai/v1/chat/completions", 200, true],
      ]);

      const logs = await prisma.providerUsageLog.findMany({ where: { projectId: project.id } });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ operation: "style_dna", provider: "openai", success: true });
    });

    it("uses Anthropic when it is preferred, over its own base URL", async () => {
      Object.assign(process.env, providerStub().env());
      const result = await extractStyleDna(
        { imageUrl: "https://example.com/hero.png" },
        { preferredProvider: "anthropic" }
      );
      expect(result.provider).toBe("anthropic");
      expect(providerStub().requests.map((r) => r.path)).toEqual(["/anthropic/v1/messages"]);
    });
  });
});
