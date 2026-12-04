import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AIProviderEndpointError, AIProviderTimeoutError } from "@/lib/ai/errors";
import {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  getProviderTimeoutMs,
  withProviderDeadline,
} from "@/lib/ai/providers/request-timeout";
import { withDeadline } from "@/lib/ai/deadline";
import { AIOperation } from "@/lib/ai/providers/types";

const OPERATIONS: AIOperation[] = [
  "tile_image",
  "tile_inpaint",
  "depth_map",
  "remove_bg",
  "upscale_4k",
  "foley_audio",
  "video_gen",
];

function clearTimeoutEnv(): void {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("AI_PROVIDER_TIMEOUT_MS")) delete process.env[name];
  }
}

describe("Provider request deadline (fix:image-provider-request-timeout)", () => {
  beforeEach(clearTimeoutEnv);
  afterEach(() => {
    clearTimeoutEnv();
    vi.useRealTimers();
  });

  describe("getProviderTimeoutMs", () => {
    it("has a default per operation: 45 s for tile-sized work, 120 s for upscale and foley, 300 s for video", () => {
      expect(Object.fromEntries(OPERATIONS.map((op) => [op, getProviderTimeoutMs(op)]))).toEqual({
        tile_image: 45_000,
        tile_inpaint: 45_000,
        depth_map: 45_000,
        remove_bg: 45_000,
        upscale_4k: 120_000,
        foley_audio: 120_000,
        video_gen: 300_000,
      });
      expect(DEFAULT_PROVIDER_TIMEOUT_MS.tile_image).toBeLessThan(60_000);
    });

    it("reads AI_PROVIDER_TIMEOUT_MS at call time for every operation", () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "5000";
      expect(OPERATIONS.map((op) => getProviderTimeoutMs(op))).toEqual(OPERATIONS.map(() => 5000));
      process.env.AI_PROVIDER_TIMEOUT_MS = " 7000 ";
      expect(getProviderTimeoutMs("tile_image")).toBe(7000);
    });

    it("lets the per-operation variable win over the global one, for that operation only", () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "5000";
      process.env.AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN = "600000";
      process.env.AI_PROVIDER_TIMEOUT_MS_UPSCALE_4K = "90000";
      expect(getProviderTimeoutMs("video_gen")).toBe(600_000);
      expect(getProviderTimeoutMs("upscale_4k")).toBe(90_000);
      expect(getProviderTimeoutMs("tile_image")).toBe(5000);
    });

    it("ignores values that are not a positive integer", () => {
      for (const bad of ["abc", "0", "-5", "1.5", "1e3", "", "   ", "5000ms", "Infinity"]) {
        process.env.AI_PROVIDER_TIMEOUT_MS = bad;
        expect(getProviderTimeoutMs("tile_image"), `global "${bad}"`).toBe(45_000);
      }
      // A bad per-operation value falls back to the global one, then to the default
      process.env.AI_PROVIDER_TIMEOUT_MS = "5000";
      process.env.AI_PROVIDER_TIMEOUT_MS_TILE_IMAGE = "abc";
      expect(getProviderTimeoutMs("tile_image")).toBe(5000);
      delete process.env.AI_PROVIDER_TIMEOUT_MS;
      expect(getProviderTimeoutMs("tile_image")).toBe(45_000);
    });

    it("caps a huge value at what a timer can hold instead of firing at once", () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "99999999999999";
      expect(getProviderTimeoutMs("tile_image")).toBe(2_147_483_647);
    });
  });

  describe("withProviderDeadline", () => {
    it("rejects with AIProviderTimeoutError after the deadline and aborts the signal", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "40";
      let seen: AbortSignal | undefined;
      const started = performance.now();
      const error = await withProviderDeadline("fal", "tile_image", (signal) => {
        seen = signal;
        // Like fetch: rejects with the abort reason once the signal fires
        return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      }).catch((e: unknown) => e);
      const elapsed = performance.now() - started;

      expect(error).toBeInstanceOf(AIProviderTimeoutError);
      expect(error).toMatchObject({ provider: "fal", operation: "tile_image", timeoutMs: 40 });
      expect((error as Error).message).toBe("[Fal.ai] tile_image timed out after 40 ms");
      expect(seen?.aborted).toBe(true);
      expect(seen?.reason).toBe(error);
      expect(elapsed).toBeGreaterThanOrEqual(35);
      expect(elapsed).toBeLessThan(1000);
    });

    it("still rejects when the work ignores the signal and never settles", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS_REMOVE_BG = "30";
      const error = await withProviderDeadline("replicate", "remove_bg", () => new Promise<never>(() => undefined)).catch(
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(AIProviderTimeoutError);
      expect((error as Error).message).toBe("[Replicate] remove_bg timed out after 30 ms");
    });

    it("passes the deadline to the work and returns its result", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "1234";
      await expect(withProviderDeadline("fal", "depth_map", async (_signal, timeoutMs) => timeoutMs)).resolves.toBe(1234);
    });

    it("passes an earlier error through unchanged, including a synchronous throw", async () => {
      process.env.AI_PROVIDER_TIMEOUT_MS = "5000";
      const upstream = new Error("[Fal.ai] Image generation failed (500): boom");
      await expect(withProviderDeadline("fal", "tile_image", () => Promise.reject(upstream))).rejects.toBe(upstream);

      const config = new AIProviderEndpointError("FAL_BASE_URL", "it cannot be parsed as a URL");
      await expect(
        withProviderDeadline("fal", "tile_image", () => {
          throw config;
        })
      ).rejects.toBe(config);
    });

    it("leaves no timer behind after success or failure, and does not abort a finished call", async () => {
      vi.useFakeTimers();
      let seen: AbortSignal | undefined;
      await expect(
        withProviderDeadline("fal", "tile_image", async (signal) => {
          seen = signal;
          return "done";
        })
      ).resolves.toBe("done");
      expect(vi.getTimerCount()).toBe(0);

      await expect(withProviderDeadline("fal", "tile_image", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
      expect(vi.getTimerCount()).toBe(0);

      vi.advanceTimersByTime(10 * 60_000);
      expect(seen?.aborted).toBe(false);
    });
  });

  describe("withDeadline (generic helper behind the provider and LLM deadlines)", () => {
    it("rejects with the error it is given, aborts the signal with it, and builds it only on timeout", async () => {
      const makeError = vi.fn(() => new Error("custom deadline"));
      let seen: AbortSignal | undefined;
      const error = await withDeadline(30, makeError, (signal) => {
        seen = signal;
        return new Promise<never>(() => undefined);
      }).catch((e: unknown) => e);
      expect((error as Error).message).toBe("custom deadline");
      expect(seen?.reason).toBe(error);
      expect(makeError).toHaveBeenCalledTimes(1);

      const unused = vi.fn(() => new Error("never"));
      await expect(withDeadline(5000, unused, async (_signal, timeoutMs) => timeoutMs)).resolves.toBe(5000);
      expect(unused).not.toHaveBeenCalled();
    });
  });
});
