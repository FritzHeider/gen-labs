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
import { AIProviderEndpointError, AIProviderNotConfiguredError, LlmProvidersFailedError } from "@/lib/ai/errors";
import { DEFAULT_LLM_TIMEOUT_MS, getLlmTimeoutMs } from "@/lib/ai/deadline";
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

  describe("Gemini primary", () => {
    const mockDna = StyleDnaSchema.parse(STYLE_DNA_FIXTURE);
    const request = {
      systemPrompt: "System instruction",
      userPrompt: "Analyze this image",
      imageUrl: "https://example.com/ref.png",
      schema: StyleDnaSchema,
    };
    const answer = (usage: Record<string, number>) =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockDna) } }], usage }));

    it("is called first when its key is set, with room for thinking tokens", async () => {
      process.env.GEMINI_API_KEY = "test-gemini-key";
      const fetchFn = vi.fn(async (_url: unknown, _init?: RequestInit) =>
        answer({ prompt_tokens: 1000, completion_tokens: 400, total_tokens: 2000 })
      );

      const result = await generateStructuredCompletion({ ...request, fetchFn: fetchFn as typeof fetch });

      expect(fetchFn).toHaveBeenCalledTimes(1);
      const [url, init] = fetchFn.mock.calls[0];
      expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-gemini-key");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: "gemini-4-hydrogen",
        max_tokens: 16384,
        reasoning_effort: "low",
        response_format: { type: "json_object" },
      });
      expect(result.provider).toBe("gemini");
      // 1000 input + 1000 output (400 visible + 600 thinking)
      expect(result.estimatedUsd).toBeCloseTo(0.009, 6);
    });

    it("fails over to OpenAI, and yields to an explicitly preferred provider", async () => {
      process.env.GEMINI_API_KEY = "test-gemini-key";
      process.env.OPENAI_API_KEY = "sk-test-openai-key";
      const hosts: string[] = [];
      const fetchFn = (async (url: unknown) => {
        hosts.push(String(url).includes("googleapis.com") ? "gemini" : "other");
        return hosts.at(-1) === "gemini"
          ? new Response("overloaded", { status: 503 })
          : answer({ prompt_tokens: 1000, completion_tokens: 400 });
      }) as typeof fetch;

      const failedOver = await generateStructuredCompletion({ ...request, fetchFn });
      expect(failedOver.provider).toBe("openai");
      expect(hosts).toEqual(["gemini", "other"]);

      hosts.length = 0;
      const preferred = await generateStructuredCompletion({ ...request, fetchFn, preferredProvider: "openai" });
      expect(preferred.provider).toBe("openai");
      expect(hosts).toEqual(["other"]);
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
        message: "No LLM provider is configured: set GEMINI_API_KEY or OPENAI_API_KEY or ANTHROPIC_API_KEY",
        missing: ["GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"],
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

  describe("Request deadline (fix:llm-request-timeout)", () => {
    const AnswerSchema = z.object({ ok: z.boolean() });
    type FetchInit = Parameters<typeof fetch>[1];

    /** Like fetch on a dead connection: settles only when the signal aborts, with the abort reason. */
    const hangUntilAborted = (init: FetchInit) =>
      new Promise<never>((_, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    const openAiAnswer = () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
    });
    const anthropicAnswer = () => ({
      ok: true,
      status: 200,
      json: async () => ({ content: [{ text: '{"ok":true}' }], usage: { input_tokens: 100, output_tokens: 10 } }),
    });
    const complete = (fetchFn: unknown, projectId?: string) =>
      generateStructuredCompletion({
        systemPrompt: "System",
        userPrompt: "User",
        schema: AnswerSchema,
        operation: "deadline_test",
        projectId,
        fetchFn: fetchFn as typeof fetch,
      });
    const usageRows = (projectId: string) =>
      prisma.providerUsageLog.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } });

    beforeEach(() => {
      process.env.OPENAI_API_KEY = "sk-test-openai-key";
      process.env.ANTHROPIC_API_KEY = "sk-ant-test-key";
      delete process.env.LLM_TIMEOUT_MS;
    });

    it("has a 90 s default and ignores LLM_TIMEOUT_MS values that are not a positive integer", () => {
      expect(DEFAULT_LLM_TIMEOUT_MS).toBe(90_000);
      expect(getLlmTimeoutMs()).toBe(90_000);
      for (const bad of ["abc", "0", "-5", "1.5", "1e3", "", "   ", "5000ms", "Infinity"]) {
        process.env.LLM_TIMEOUT_MS = bad;
        expect(getLlmTimeoutMs(), `"${bad}"`).toBe(90_000);
      }
      process.env.LLM_TIMEOUT_MS = " 7000 ";
      expect(getLlmTimeoutMs()).toBe(7000);
      process.env.LLM_TIMEOUT_MS = "99999999999999";
      expect(getLlmTimeoutMs()).toBe(2_147_483_647);
    });

    it("fails over to Anthropic when the OpenAI request never settles, and aborts that request", async () => {
      process.env.LLM_TIMEOUT_MS = "150";
      const project = await createProject({ title: "LLM deadline failover" });
      let openAiSignal: AbortSignal | undefined;
      const fetchFn = vi.fn(async (url: unknown, init: FetchInit) => {
        if (String(url).includes("openai.com")) {
          openAiSignal = init?.signal ?? undefined;
          return hangUntilAborted(init);
        }
        return anthropicAnswer();
      });

      const started = performance.now();
      const result = await complete(fetchFn, project.id);
      const elapsed = performance.now() - started;

      expect(result.provider).toBe("anthropic");
      expect(result.data).toEqual({ ok: true });
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(openAiSignal?.aborted).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(140);
      expect(elapsed).toBeLessThan(2000);
      expect((await usageRows(project.id)).map((row) => [row.provider, row.success])).toEqual([
        ["openai", false],
        ["anthropic", true],
      ]);
    });

    it("fails over as well when the hung fetch ignores the abort signal", async () => {
      process.env.LLM_TIMEOUT_MS = "150";
      const fetchFn = vi.fn(async (url: unknown) =>
        String(url).includes("openai.com") ? new Promise<never>(() => undefined) : anthropicAnswer()
      );
      const result = await complete(fetchFn);
      expect(result.provider).toBe("anthropic");
    });

    it("covers the body read: headers arrive but the body never does", async () => {
      process.env.LLM_TIMEOUT_MS = "150";
      const fetchFn = vi.fn(async (url: unknown) =>
        String(url).includes("openai.com")
          ? { ok: true, status: 200, json: () => new Promise<never>(() => undefined) }
          : anthropicAnswer()
      );
      const result = await complete(fetchFn);
      expect(result.provider).toBe("anthropic");
    });

    it("throws LlmProvidersFailedError with both timeout texts after two deadlines when both hang", async () => {
      process.env.LLM_TIMEOUT_MS = "150";
      const fetchFn = vi.fn(async (_url: unknown, init: FetchInit) => hangUntilAborted(init));

      const started = performance.now();
      const error = await complete(fetchFn).catch((e: unknown) => e);
      const elapsed = performance.now() - started;

      expect(error).toBeInstanceOf(LlmProvidersFailedError);
      expect((error as LlmProvidersFailedError).providerErrors).toEqual([
        "OpenAI: request timed out after 150 ms",
        "Anthropic: request timed out after 150 ms",
      ]);
      expect(elapsed).toBeGreaterThanOrEqual(290);
      expect(elapsed).toBeLessThan(2000);
    });

    it("fails after one deadline when only one provider is configured and it hangs", async () => {
      process.env.LLM_TIMEOUT_MS = "150";
      delete process.env.OPENAI_API_KEY;
      const fetchFn = vi.fn(async (_url: unknown, init: FetchInit) => hangUntilAborted(init));

      const started = performance.now();
      const error = await complete(fetchFn).catch((e: unknown) => e);
      const elapsed = performance.now() - started;

      expect(error).toBeInstanceOf(LlmProvidersFailedError);
      expect((error as LlmProvidersFailedError).providerErrors).toEqual(["Anthropic: request timed out after 150 ms"]);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(elapsed).toBeGreaterThanOrEqual(140);
      expect(elapsed).toBeLessThan(290);
    });

    it("leaves a slow answer under the deadline alone", async () => {
      process.env.LLM_TIMEOUT_MS = "2000";
      const fetchFn = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return openAiAnswer();
      });
      const result = await complete(fetchFn);
      expect(result.provider).toBe("openai");
      expect(fetchFn).toHaveBeenCalledTimes(1);
    });

    it("applies the default when LLM_TIMEOUT_MS is invalid: a call slower than the bad value still succeeds", async () => {
      process.env.LLM_TIMEOUT_MS = "0";
      const fetchFn = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return openAiAnswer();
      });
      expect((await complete(fetchFn)).provider).toBe("openai");
    });

    describe("usage rows (fix:llm-failed-latency)", () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      it("records the measured time of an attempt that failed with an HTTP error, not a fixed 100 ms", async () => {
        const project = await createProject({ title: "LLM failed latency: HTTP" });
        const fetchFn = vi.fn(async (url: unknown) => {
          if (String(url).includes("openai.com")) {
            await sleep(30);
            return { ok: false, status: 500, text: async () => "boom" };
          }
          return anthropicAnswer();
        });
        await complete(fetchFn, project.id);

        const [failed, ok] = await usageRows(project.id);
        expect(failed).toMatchObject({ provider: "openai", success: false, estimatedUsd: 0 });
        expect(failed.latencyMs).toBeGreaterThanOrEqual(20);
        expect(failed.latencyMs).toBeLessThan(100);
        expect(ok).toMatchObject({ provider: "anthropic", success: true });
        expect(ok.latencyMs).toBeLessThan(100);
      });

      it("records about the deadline for an attempt that timed out, at no cost", async () => {
        process.env.LLM_TIMEOUT_MS = "250";
        const project = await createProject({ title: "LLM failed latency: timeout" });
        const fetchFn = vi.fn(async (url: unknown, init: FetchInit) =>
          String(url).includes("openai.com") ? hangUntilAborted(init) : anthropicAnswer()
        );
        await complete(fetchFn, project.id);

        const [failed] = await usageRows(project.id);
        expect(failed).toMatchObject({ provider: "openai", success: false, estimatedUsd: 0 });
        expect(failed.latencyMs).toBeGreaterThanOrEqual(240);
        expect(failed.latencyMs).toBeLessThan(1000);
      });

      it("records the billed cost and the measured time when a 200 answer fails the schema", async () => {
        const project = await createProject({ title: "LLM failed latency: schema" });
        const fetchFn = vi.fn(async (url: unknown) => {
          if (!String(url).includes("openai.com")) return anthropicAnswer();
          await sleep(30);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [{ message: { content: '{"ok":"not a boolean"}' } }],
              usage: { prompt_tokens: 2000, completion_tokens: 500 },
            }),
          };
        });
        const result = await complete(fetchFn, project.id);
        expect(result.provider).toBe("anthropic");

        const [failed] = await usageRows(project.id);
        expect(failed).toMatchObject({ provider: "openai", success: false });
        expect(failed.estimatedUsd).toBeCloseTo(2000 * 0.0000025 + 500 * 0.00001, 6);
        expect(failed.latencyMs).toBeGreaterThanOrEqual(20);
        expect(failed.latencyMs).toBeLessThan(100);
      });

      it("charges nothing for a rejected 200 answer that carries no usage block, and keeps the error texts", async () => {
        delete process.env.ANTHROPIC_API_KEY;
        const project = await createProject({ title: "LLM failed latency: no usage" });
        const answers = [
          { choices: [{ message: { content: "" } }] },
          { choices: [{ message: { content: "not json at all" } }] },
        ];
        const fetchFn = vi.fn(async () => ({ ok: true, status: 200, json: async () => answers.shift() }));

        const empty = await complete(fetchFn, project.id).catch((e: unknown) => e);
        expect((empty as LlmProvidersFailedError).providerErrors).toEqual(["OpenAI: OpenAI returned empty message content"]);
        const notJson = await complete(fetchFn, project.id).catch((e: unknown) => e);
        expect((notJson as LlmProvidersFailedError).providerErrors[0]).toMatch(/^OpenAI: .*JSON/);

        expect((await usageRows(project.id)).map((row) => [row.success, row.estimatedUsd])).toEqual([
          [false, 0],
          [false, 0],
        ]);
      });

      it("includes the body read in the latency of a successful call", async () => {
        const project = await createProject({ title: "LLM success latency" });
        const fetchFn = vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => {
            await sleep(150);
            return { choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 100, completion_tokens: 10 } };
          },
        }));
        const result = await complete(fetchFn, project.id);

        expect(result.latencyMs).toBeGreaterThanOrEqual(140);
        const [row] = await usageRows(project.id);
        expect(row).toMatchObject({ provider: "openai", success: true, latencyMs: result.latencyMs });
        expect(row.estimatedUsd).toBeCloseTo(100 * 0.0000025 + 10 * 0.00001, 6);
      });
    });

    it("still stops on a broken base URL setting instead of failing over", async () => {
      process.env.OPENAI_BASE_URL = "not a url";
      const fetchFn = vi.fn(async () => anthropicAnswer());
      await expect(complete(fetchFn)).rejects.toBeInstanceOf(AIProviderEndpointError);
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });
});
