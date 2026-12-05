import { describe, it, expect, vi, afterEach } from "vitest";
import sharp from "sharp";
import {
  INPAINT_MASK_THRESHOLD,
  InpaintFrameRequestSchema,
  buildBinaryMask,
  buildInpaintPrompt,
  compositeThroughMask,
  readMaskWeights,
} from "@/lib/grids/frame-inpaint";
import { GridRequestError } from "@/lib/grids/presets";
import { FalProviderAdapter, ReplicateProviderAdapter } from "@/lib/ai/providers";

/** PNG from raw pixels: 4 channels (with alpha) or 3 (opaque). */
function png(data: number[] | Buffer, width: number, height: number, channels: 3 | 4): Promise<Buffer> {
  return sharp(Buffer.from(data), { raw: { width, height, channels } }).png().toBuffer();
}

/** An 8×8 PNG whose first pixel carries the given RGBA value and whose other pixels carry `rest`. */
function probePng(first: number[], rest: number[], channels: 3 | 4): Promise<Buffer> {
  const data: number[] = [];
  for (let i = 0; i < 64; i++) data.push(...(i === 0 ? first : rest));
  return png(data, 8, 8, channels);
}

const dataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;

async function refusal(run: () => Promise<unknown>): Promise<GridRequestError> {
  try {
    await run();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(GridRequestError);
    return error as GridRequestError;
  }
  throw new Error("expected a GridRequestError");
}

describe("inpaint mask helpers (task 4.2)", () => {
  it("reads a PNG with transparency by its alpha channel, whatever its colour", async () => {
    // Opaque black pixel on a transparent white background: the black pixel is the selection
    const bytes = await probePng([0, 0, 0, 255], [255, 255, 255, 0], 4);
    const weights = await readMaskWeights(bytes);
    expect(weights.source).toBe("alpha");
    expect(weights.data[0]).toBe(255);
    expect(weights.data[1]).toBe(0);
    const mask = await buildBinaryMask(bytes, 8, 8);
    expect(mask.selected).toBe(1);
    expect([mask.data[0], mask.data[1]]).toEqual([255, 0]);
  });

  it("reads an opaque PNG by its luminance (white = edit), with or without an alpha channel", async () => {
    const rgb = await probePng([255, 255, 255], [0, 0, 0], 3);
    expect((await readMaskWeights(rgb)).source).toBe("luminance");
    expect((await buildBinaryMask(rgb, 8, 8)).selected).toBe(1);

    const opaqueRgba = await probePng([0, 0, 0, 255], [255, 255, 255, 255], 4);
    const mask = await buildBinaryMask(opaqueRgba, 8, 8);
    expect(mask.source).toBe("luminance");
    expect(mask.selected).toBe(63);
    expect(mask.data[0]).toBe(0);
  });

  it("cuts at the threshold: 128 is edited, 127 is kept", async () => {
    expect(INPAINT_MASK_THRESHOLD).toBe(128);
    const at = await buildBinaryMask(await probePng([9, 9, 9, 128], [9, 9, 9, 0], 4), 8, 8);
    expect(at.selected).toBe(1);
    const below = await buildBinaryMask(await probePng([9, 9, 9, 127], [9, 9, 9, 0], 4), 8, 8);
    expect(below.selected).toBe(0);
    const grey = await buildBinaryMask(await probePng([128, 128, 128], [127, 127, 127], 3), 8, 8);
    expect(grey.selected).toBe(1);
  });

  it("stretches a mask of another size to the tile", async () => {
    // Left half painted on a 16×8 mask, applied to a 64×40 tile
    const data: number[] = [];
    for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) data.push(255, 0, 0, x < 8 ? 255 : 0);
    const mask = await buildBinaryMask(await png(data, 16, 8, 4), 64, 40);
    expect([mask.width, mask.height, mask.data.length]).toEqual([64, 40, 64 * 40]);
    expect(mask.data[20 * 64 + 10]).toBe(255);
    expect(mask.data[20 * 64 + 54]).toBe(0);
    expect(mask.selected).toBeGreaterThan(64 * 40 * 0.45);
    expect(mask.selected).toBeLessThan(64 * 40 * 0.55);
    expect(new Set(mask.data)).toEqual(new Set([0, 255]));
  });

  it("refuses what is not a usable PNG with a 400", async () => {
    const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    expect((await refusal(() => readMaskWeights(jpeg))).status).toBe(400);
    expect((await refusal(() => readMaskWeights(jpeg))).message).toMatch(/PNG/);
    expect((await refusal(() => readMaskWeights(Buffer.from("not an image at all")))).status).toBe(400);
    expect((await refusal(() => readMaskWeights(Buffer.alloc(0)))).status).toBe(400);
    const whole = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#fff" } }).png().toBuffer();
    expect((await refusal(() => readMaskWeights(whole.subarray(0, 60)))).status).toBe(400);
    const tiny = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#fff" } }).png().toBuffer();
    expect((await refusal(() => readMaskWeights(tiny))).message).toMatch(/between 8 and 4096/);
    const wide = await sharp({ create: { width: 5000, height: 8, channels: 3, background: "#fff" } }).png().toBuffer();
    expect((await refusal(() => readMaskWeights(wide))).message).toMatch(/5000×8/);
  });

  it("composites only the masked pixels", () => {
    const original = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const edited = Buffer.from([101, 102, 103, 104, 105, 106, 107, 108, 109]);
    const out = compositeThroughMask(original, edited, Buffer.from([0, 255, 0]));
    expect([...out]).toEqual([1, 2, 3, 104, 105, 106, 7, 8, 9]);
    expect([...original]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(() => compositeThroughMask(original, edited.subarray(0, 6), Buffer.from([0, 255, 0]))).toThrow();
    expect(() => compositeThroughMask(original, edited, Buffer.from([0, 255]))).toThrow();
  });

  it("builds the fill prompt from the edit and the grid's locked style", () => {
    const style = JSON.stringify({ subject_dna: "Keeper in a yellow coat", lighting_and_lut: "Teal storm light" });
    expect(buildInpaintPrompt("  an open hand ", style)).toBe(
      "an open hand. Match the surrounding image: Keeper in a yellow coat Teal storm light"
    );
    expect(buildInpaintPrompt("an open hand.", style)).toContain("an open hand. Match");
    expect(buildInpaintPrompt("an open hand", "{}")).toBe("an open hand");
    expect(buildInpaintPrompt("an open hand", "not json")).toBe("an open hand");
  });
});

describe("inpaint request schema (task 4.2)", () => {
  const maskDataUrl = dataUrl(Buffer.from("anything"));
  const ok = { maskDataUrl, editPrompt: "fix the hand" };
  const accepts = (body: unknown) => InpaintFrameRequestSchema.safeParse(body).success;

  it("accepts the documented body and the edges of its ranges", () => {
    expect(accepts(ok)).toBe(true);
    expect(accepts({ ...ok, maskBlurPx: 0, seed: 0, expectedFrameId: "f1" })).toBe(true);
    expect(accepts({ ...ok, maskBlurPx: 64, seed: 2147483647 })).toBe(true);
    expect(accepts({ ...ok, editPrompt: "x".repeat(1000) })).toBe(true);
    expect(InpaintFrameRequestSchema.parse({ ...ok, editPrompt: "  fix  " }).editPrompt).toBe("fix");
  });

  it("refuses values outside the ranges, unknown keys and malformed masks", () => {
    for (const bad of [
      {},
      { maskDataUrl },
      { editPrompt: "x" },
      { ...ok, editPrompt: "" },
      { ...ok, editPrompt: "   " },
      { ...ok, editPrompt: "x".repeat(1001) },
      { ...ok, editPrompt: 5 },
      { ...ok, maskBlurPx: -1 },
      { ...ok, maskBlurPx: 65 },
      { ...ok, maskBlurPx: 1.5 },
      { ...ok, maskBlurPx: "4" },
      { ...ok, seed: -1 },
      { ...ok, seed: 2147483648 },
      { ...ok, seed: 1.5 },
      { ...ok, expectedFrameId: "" },
      { ...ok, negativePrompt: "x" },
      { ...ok, maskDataUrl: "" },
      { ...ok, maskDataUrl: "https://example.com/mask.png" },
      { ...ok, maskDataUrl: "data:image/jpeg;base64,AAAA" },
      { ...ok, maskDataUrl: "data:image/png;base64," },
      { ...ok, maskDataUrl: "data:image/png;base64,AAA" },
      { ...ok, maskDataUrl: "data:image/png;base64,AA A=" },
      { ...ok, maskDataUrl: `data:image/png;base64,${"A".repeat(11_200_000)}` },
      null,
      [],
    ]) {
      expect(accepts(bad), JSON.stringify(bad)?.slice(0, 120)).toBe(false);
    }
  });
});

describe("fill model payloads (task 4.2)", () => {
  afterEach(() => {
    delete process.env.FAL_KEY;
    delete process.env.REPLICATE_API_TOKEN;
  });

  it("Fal: calls fal-ai/flux-pro/v1/fill with the fields that endpoint has, asking for PNG", async () => {
    process.env.FAL_KEY = "test-fal-key";
    let url = "";
    let body: Record<string, unknown> = {};
    const mockFetch: typeof fetch = vi.fn().mockImplementation(async (requestUrl, init) => {
      url = requestUrl.toString();
      body = JSON.parse(init?.body as string);
      return { ok: true, status: 200, json: async () => ({ images: [{ url: "https://fal.media/files/fill.png" }] }) } as unknown as Response;
    });
    const result = await new FalProviderAdapter(mockFetch).inpaintTile({
      imageUrl: "data:image/png;base64,AAAA",
      maskUrl: "data:image/png;base64,BBBB",
      prompt: "an open hand",
      seed: 7,
    });
    expect(url).toBe("https://fal.run/fal-ai/flux-pro/v1/fill");
    expect(body).toEqual({
      image_url: "data:image/png;base64,AAAA",
      mask_url: "data:image/png;base64,BBBB",
      prompt: "an open hand",
      seed: 7,
      output_format: "png",
    });
    expect(result).toMatchObject({ imageUrl: "https://fal.media/files/fill.png", provider: "fal", model: "fal-ai/flux-pro/v1/fill" });
  });

  it("Replicate: sends image, mask, prompt, seed and PNG output to flux-fill-pro", async () => {
    process.env.REPLICATE_API_TOKEN = "test-replicate-token";
    let url = "";
    let body: { input?: Record<string, unknown> } = {};
    const mockFetch: typeof fetch = vi.fn().mockImplementation(async (requestUrl, init) => {
      url = requestUrl.toString();
      body = JSON.parse(init?.body as string);
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: "pred_fill", status: "succeeded", output: "https://replicate.delivery/fill.png" }),
      } as unknown as Response;
    });
    const result = await new ReplicateProviderAdapter(mockFetch).inpaintTile({
      imageUrl: "data:image/png;base64,AAAA",
      maskUrl: "data:image/png;base64,BBBB",
      prompt: "an open hand",
      seed: 7,
    });
    expect(url).toBe("https://api.replicate.com/v1/models/black-forest-labs/flux-fill-pro/predictions");
    expect(body.input).toEqual({
      image: "data:image/png;base64,AAAA",
      mask: "data:image/png;base64,BBBB",
      prompt: "an open hand",
      seed: 7,
      output_format: "png",
    });
    expect(result.imageUrl).toBe("https://replicate.delivery/fill.png");
  });
});
