import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import sharp from "sharp";
import {
  derivedBadgeLabel,
  derivedFileKey,
  derivedFileName,
  derivedInfoKey,
  derivedSourceKey,
  isCurrentDerivedUrl,
  isDerivedOutput,
  resolveDerivedColumns,
  sha256Hex,
} from "@/lib/grids/derived-plan";
import {
  convertDepthMapTo16BitPng,
  encodeGrey16Png,
  isColourPicture,
  normalizeCutoutPng,
  readGrey16,
} from "@/lib/media/derived-images";

describe("derived-plan (task 5.2): where depth maps and cutouts live", () => {
  it("sha256Hex equals Node's SHA-256 for ASCII, multi-byte and block-boundary inputs", () => {
    const inputs = ["", "abc", "/media/grids/g1/frame_3.webp", "ü€😀 tile", "a".repeat(55), "a".repeat(56), "a".repeat(64), "x".repeat(1000)];
    for (const input of inputs) {
      expect(sha256Hex(input), JSON.stringify(input.slice(0, 20))).toBe(createHash("sha256").update(input, "utf8").digest("hex"));
    }
  });

  it("derives a stable key per picture that changes with the picture", () => {
    const a = "/media/grids/g1/frame_3.webp";
    const b = "/media/grids/g1/frame_f1_0123456789ab.webp";
    expect(derivedSourceKey(a)).toMatch(/^[0-9a-f]{12}$/);
    expect(derivedSourceKey(a)).toBe(derivedSourceKey(a));
    expect(derivedSourceKey(a)).not.toBe(derivedSourceKey(b));
    expect(derivedFileKey("f1", a, "depth")).toBe(`derived/f1/${derivedSourceKey(a)}/depth.png`);
    expect(derivedFileKey("f1", a, "cutout")).toBe(`derived/f1/${derivedSourceKey(a)}/cutout.png`);
    expect(derivedInfoKey("f1", a, "depth")).toBe(`derived/f1/${derivedSourceKey(a)}/depth.json`);
    expect(derivedFileName(5, "hero-close-up", "depth")).toBe("05_hero-close-up_depth.png");
    expect([isDerivedOutput("depth"), isDerivedOutput("cutout"), isDerivedOutput("mask"), isDerivedOutput(1)]).toEqual([true, true, false, false]);
  });

  it("isCurrentDerivedUrl accepts only the URL of this frame, this picture and this output", () => {
    const image = "/media/grids/g1/frame_3.webp";
    const key = derivedFileKey("f1", image, "depth");
    expect(isCurrentDerivedUrl(`/media/${key}`, "f1", image, "depth")).toBe(true);
    expect(isCurrentDerivedUrl(`https://cdn.example.com/bucket/${key}?v=2`, "f1", image, "depth")).toBe(true);
    expect(isCurrentDerivedUrl(`/media/${key}`, "f1", "/media/grids/g1/other.webp", "depth")).toBe(false);
    expect(isCurrentDerivedUrl(`/media/${key}`, "f2", image, "depth")).toBe(false);
    expect(isCurrentDerivedUrl(`/media/${key}`, "f1", image, "cutout")).toBe(false);
    expect(isCurrentDerivedUrl(`/media/x${key}`, "f1", image, "depth")).toBe(false);
    expect(isCurrentDerivedUrl(null, "f1", image, "depth")).toBe(false);
    expect(isCurrentDerivedUrl(`/media/${key}`, "f1", "", "depth")).toBe(false);
  });

  it("resolveDerivedColumns names the files that exist and null for the others", async () => {
    const image = "/media/grids/g1/frame_3.webp";
    const have = new Set([derivedFileKey("f1", image, "cutout")]);
    const store = { exists: async (key: string) => have.has(key), getUrl: (key: string) => `/media/${key}` };
    expect(await resolveDerivedColumns("f1", image, store)).toEqual({
      depthMapUrl: null,
      cutoutImageUrl: `/media/${derivedFileKey("f1", image, "cutout")}`,
    });
    expect(await resolveDerivedColumns("f1", "/media/grids/g1/new.webp", store)).toEqual({ depthMapUrl: null, cutoutImageUrl: null });
  });

  it("derivedBadgeLabel shows what the tile's current picture has", () => {
    const frame = { id: "f1", imageUrl: "/media/grids/g1/frame_3.webp" };
    const depthMapUrl = `/media/${derivedFileKey("f1", frame.imageUrl, "depth")}`;
    const cutoutImageUrl = `/media/${derivedFileKey("f1", frame.imageUrl, "cutout")}`;
    expect(derivedBadgeLabel(frame, { depthMapUrl, cutoutImageUrl })).toBe("D+C");
    expect(derivedBadgeLabel(frame, { depthMapUrl, cutoutImageUrl: null })).toBe("D");
    expect(derivedBadgeLabel(frame, { depthMapUrl: null, cutoutImageUrl })).toBe("C");
    expect(derivedBadgeLabel(frame, undefined)).toBeNull();
    // The tile was regenerated: the stored URLs belong to the earlier picture
    expect(derivedBadgeLabel({ id: "f1", imageUrl: "/media/grids/g1/new.webp" }, { depthMapUrl, cutoutImageUrl })).toBeNull();
  });
});

describe("derived-images (task 5.2): depth and cutout conversion", () => {
  const range = (samples: Uint16Array) => {
    let min = 65535;
    let max = 0;
    for (const value of samples) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    return [min, max];
  };

  /** 8-bit grey ramp from `from` to `to`, left to right. */
  async function ramp(width: number, height: number, from: number, to: number, channels: 1 | 3): Promise<Buffer> {
    const data = Buffer.alloc(width * height * channels);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const value = Math.round(from + ((to - from) * x) / (width - 1));
        data.fill(value, (y * width + x) * channels, (y * width + x + 1) * channels);
      }
    }
    return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
  }

  it("encodeGrey16Png writes a 16-bit single-channel PNG that reads back sample for sample", async () => {
    const samples = Uint16Array.from({ length: 300 * 2 }, (_, i) => (i * 211) % 65536);
    const png = encodeGrey16Png(samples, 300, 2);
    const meta = await sharp(png).metadata();
    expect([meta.format, meta.channels, meta.depth, meta.width, meta.height]).toEqual(["png", 1, "ushort", 300, 2]);
    const back = await readGrey16(png);
    expect([...back.samples]).toEqual([...samples]);
    expect(() => encodeGrey16Png(samples, 10, 10)).toThrow(/cannot encode/);
  });

  it("converts an 8-bit grey PNG: full range, order kept, source precision reported", async () => {
    const out = await convertDepthMapTo16BitPng(await ramp(64, 8, 40, 200, 1), { width: 64, height: 8 });
    expect(out).toMatchObject({ width: 64, height: 8, bitDepth: 16, sourceBitDepth: 8 });
    const meta = await sharp(out.png).metadata();
    expect([meta.channels, meta.depth]).toEqual([1, "ushort"]);
    const { samples } = await readGrey16(out.png);
    expect(range(samples)).toEqual([0, 65535]);
    // Polarity is kept: the dark end of the input is the low end of the output
    expect(samples[0]).toBe(0);
    expect(samples[63]).toBe(65535);
    for (let x = 1; x < 64; x++) expect(samples[x]).toBeGreaterThanOrEqual(samples[x - 1]);
    // No invented precision: an 8-bit source cannot give more levels than it had
    expect(new Set(samples).size).toBeLessThanOrEqual(161);
  });

  it("accepts a grey picture stored as RGB and resizes to the tile size", async () => {
    const out = await convertDepthMapTo16BitPng(await ramp(32, 16, 0, 255, 3), { width: 128, height: 72 });
    expect([out.width, out.height]).toEqual([128, 72]);
    const { samples } = await readGrey16(out.png);
    expect(samples.length).toBe(128 * 72);
    expect(range(samples)).toEqual([0, 65535]);
  });

  it("keeps the precision of a 16-bit source", async () => {
    const source = encodeGrey16Png(Uint16Array.from({ length: 1000 }, (_, i) => 1000 + i * 7), 1000, 1);
    const out = await convertDepthMapTo16BitPng(source, { width: 1000, height: 1 });
    expect(out.sourceBitDepth).toBe(16);
    expect(new Set((await readGrey16(out.png)).samples).size).toBe(1000);
  });

  it("rejects a flat picture, a colour-mapped picture and bytes that are not a picture", async () => {
    const flat = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#808080" } }).png().toBuffer();
    await expect(convertDepthMapTo16BitPng(flat, { width: 16, height: 16 })).rejects.toThrow(/flat/);

    const colour = Buffer.alloc(16 * 16 * 3);
    for (let i = 0; i < 16 * 16; i++) colour.set([i, 40, 255 - i], i * 3);
    const colourPng = await sharp(colour, { raw: { width: 16, height: 16, channels: 3 } }).png().toBuffer();
    expect(await isColourPicture(colourPng)).toBe(true);
    expect(await isColourPicture(flat)).toBe(false);
    await expect(convertDepthMapTo16BitPng(colourPng, { width: 16, height: 16 })).rejects.toThrow(/colour-mapped/);

    await expect(convertDepthMapTo16BitPng(Buffer.from("not a picture"), { width: 16, height: 16 })).rejects.toThrow();
  });

  it("normalizeCutoutPng checks the alpha channel and returns RGBA at the wanted size", async () => {
    const make = (alpha: number, channels: 3 | 4 = 4) =>
      sharp({ create: { width: 20, height: 10, channels, background: { r: 200, g: 50, b: 50, alpha } } }).png().toBuffer();
    await expect(normalizeCutoutPng(await make(1, 3))).rejects.toThrow(/no alpha channel/);
    await expect(normalizeCutoutPng(await make(1))).rejects.toThrow(/no transparent pixels/);
    await expect(normalizeCutoutPng(await make(0))).rejects.toThrow(/fully transparent/);

    const inner = await sharp({ create: { width: 10, height: 6, channels: 4, background: { r: 200, g: 50, b: 50, alpha: 1 } } }).png().toBuffer();
    const partial = await sharp({ create: { width: 20, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: inner, gravity: "center" }])
      .png()
      .toBuffer();
    const same = await normalizeCutoutPng(partial);
    expect([same.width, same.height]).toEqual([20, 10]);
    const resized = await normalizeCutoutPng(partial, { width: 40, height: 20 });
    const meta = await sharp(resized.png).metadata();
    expect([meta.format, meta.channels, meta.width, meta.height]).toEqual(["png", 4, 40, 20]);
    const stats = await sharp(resized.png).stats();
    expect([stats.channels[3].min, stats.channels[3].max]).toEqual([0, 255]);
  });
});
