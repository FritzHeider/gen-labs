import { describe, it, expect } from "vitest";
import sharp from "sharp";
import {
  UPSCALE_CONTROLNET_RANGE,
  UPSCALE_DENOISE_RANGE,
  clampToRange,
  computeUpscaleFactor,
  computeUpscaleTargetSize,
  exportFileName,
  isSameRender,
  isUpscaleStale,
  parseUpscaleConfig,
  pickBestUpscale,
  slugifyShotType,
} from "@/lib/grids/upscale-plan";
import { getDimensionsForAspectRatio } from "@/lib/grids/types";
import { buildXmpPacket, encodeExportImage } from "@/lib/media/image-processor";

const config = (sourceImageUrl: string) =>
  JSON.stringify({ renderId: "aabbccddeeff", masterKey: "upscales/f/aabbccddeeff/master.webp", sourceImageUrl });

const row = (tier: string, format: string, source: string, createdAt: string, faceEnhance = false) => ({
  resolutionTier: tier,
  format,
  faceEnhance,
  upscaleConfigJson: config(source),
  createdAt,
});

describe("upscale plan rules (task 5.1)", () => {
  it("sizes every aspect ratio by the tier's long edge with even sides", () => {
    const sizes = (ratio: string) => {
      const tile = getDimensionsForAspectRatio(ratio);
      return (["1K", "2K", "4K"] as const).map((tier) => {
        const size = computeUpscaleTargetSize(tier, tile.width, tile.height);
        return `${size.width}x${size.height}`;
      });
    };
    expect(sizes("16:9")).toEqual(["1920x1080", "2560x1440", "3840x2160"]);
    expect(sizes("9:16")).toEqual(["1080x1920", "1440x2560", "2160x3840"]);
    expect(sizes("1:1")).toEqual(["1920x1920", "2560x2560", "3840x3840"]);
    expect(sizes("2.39:1")).toEqual(["1920x800", "2560x1066", "3840x1600"]);
    // Tiles of any other shape (e.g. a 4:3 or 3:4 reference picture) keep their own ratio too
    expect(computeUpscaleTargetSize("4K", 1024, 768)).toEqual({ width: 3840, height: 2880 });
    expect(computeUpscaleTargetSize("1K", 768, 1024)).toEqual({ width: 1440, height: 1920 });
    expect(computeUpscaleTargetSize("1K", 1001, 333)).toEqual({ width: 1920, height: 638 });
    for (const ratio of ["16:9", "9:16", "1:1", "2.39:1"]) {
      const tile = getDimensionsForAspectRatio(ratio);
      for (const tier of ["1K", "2K", "4K"] as const) {
        const size = computeUpscaleTargetSize(tier, tile.width, tile.height);
        expect(Math.max(size.width, size.height)).toBe({ "1K": 1920, "2K": 2560, "4K": 3840 }[tier]);
        expect(size.width % 2).toBe(0);
        expect(size.height % 2).toBe(0);
        expect(Math.abs(size.width / size.height - tile.width / tile.height)).toBeLessThan(0.01);
      }
    }
    expect(() => computeUpscaleTargetSize("4K", 0, 720)).toThrow();
  });

  it("asks for a whole factor between 1 and 4 that reaches the target", () => {
    expect(computeUpscaleFactor(3840, 1280)).toBe(3);
    expect(computeUpscaleFactor(2560, 1280)).toBe(2);
    expect(computeUpscaleFactor(1920, 1280)).toBe(2);
    expect(computeUpscaleFactor(1920, 1920)).toBe(1);
    expect(computeUpscaleFactor(1920, 4096)).toBe(1);
    expect(computeUpscaleFactor(3840, 512)).toBe(4);
    expect(computeUpscaleFactor(3840, 0)).toBe(4);
  });

  it("clamps director strengths to the engine's ranges", () => {
    expect(clampToRange(0.1, UPSCALE_DENOISE_RANGE)).toBe(0.2);
    expect(clampToRange(0.9, UPSCALE_DENOISE_RANGE)).toBe(0.45);
    expect(clampToRange(0.3, UPSCALE_DENOISE_RANGE)).toBe(0.3);
    expect(clampToRange(0.5, UPSCALE_CONTROLNET_RANGE)).toBe(0.8);
    expect(clampToRange(Number.NaN, UPSCALE_CONTROLNET_RANGE)).toBe(0.8);
  });

  it("ties an export to the tile picture it was made from", () => {
    expect(isUpscaleStale(config("/media/grids/g/frame_1.webp"), "/media/grids/g/frame_1.webp")).toBe(false);
    expect(isUpscaleStale(config("/media/grids/g/frame_1.webp"), "/media/grids/g/frame_x_abc.webp")).toBe(true);
    // Rows not written by the upscale service cannot be tied to a picture
    expect(isUpscaleStale("{}", "/media/grids/g/frame_1.webp")).toBe(true);
    expect(isUpscaleStale("not json", "/media/grids/g/frame_1.webp")).toBe(true);
    expect(parseUpscaleConfig(null)).toBeNull();
    expect(parseUpscaleConfig(config("/a"))).toMatchObject({ renderId: "aabbccddeeff", sourceImageUrl: "/a", scaleFactor: 1 });

    const stored = row("2K", "png", "/a", "2026-01-01T00:00:00Z", true);
    expect(isSameRender(stored, { sourceImageUrl: "/a", tier: "2K", faceEnhance: true })).toBe(true);
    expect(isSameRender(stored, { sourceImageUrl: "/a", tier: "2K", faceEnhance: false })).toBe(false);
    expect(isSameRender(stored, { sourceImageUrl: "/a", tier: "4K", faceEnhance: true })).toBe(false);
    expect(isSameRender(stored, { sourceImageUrl: "/b", tier: "2K", faceEnhance: true })).toBe(false);
  });

  it("picks the best current export: highest tier, then png, webp, jpg, then newest", () => {
    const rows = [
      row("1K", "png", "/a", "2026-01-05T00:00:00Z"),
      row("2K", "jpg", "/a", "2026-01-04T00:00:00Z"),
      row("2K", "webp", "/a", "2026-01-02T00:00:00Z"),
      row("2K", "webp", "/a", "2026-01-03T00:00:00Z"),
      row("4K", "png", "/old", "2026-01-06T00:00:00Z"),
    ];
    expect(pickBestUpscale(rows, "/a")).toBe(rows[3]);
    expect(pickBestUpscale(rows, "/old")).toBe(rows[4]);
    expect(pickBestUpscale(rows, "/none")).toBeNull();
    expect(pickBestUpscale([], "/a")).toBeNull();
  });

  it("names files by slot, shot type and tier", () => {
    expect(slugifyShotType("Over-the-Shoulder / POV Perspective")).toBe("over-the-shoulder-pov-perspective");
    expect(slugifyShotType("High-Angle / 45° Elevated View")).toBe("high-angle-45-elevated-view");
    expect(slugifyShotType("Plan américain — séquence")).toBe("plan-americain-sequence");
    expect(slugifyShotType("../../etc/passwd")).toBe("etc-passwd");
    expect(slugifyShotType("  ")).toBe("frame");
    expect(slugifyShotType("x".repeat(80))).toHaveLength(40);
    expect(exportFileName({ slot: 5, shotType: "Hero Close-Up", tier: "4K", faceEnhance: true, ext: "png" })).toBe("05_hero-close-up_4K_face.png");
    expect(exportFileName({ slot: 9, shotType: "", tier: "tile", ext: ".WEBP" })).toBe("09_frame_tile.webp");
  });
});

describe("export encoder (task 5.1)", () => {
  const metadata = {
    prompt: 'Portrait of "Ada" & <friends>, 85mm',
    shotType: "Hero Close-Up",
    lens: "85mm prime",
    focalLength: 85,
    aperture: "f/1.4",
    cameraAzimuth: -15,
    cameraElevation: 5,
    seed: 4242,
    customTags: { resolutionTier: "2K", "bad key!": "x", "9lives": "dropped" },
  };

  it("writes a well-formed XMP packet with escaped text", () => {
    const xmp = buildXmpPacket(metadata);
    expect(xmp).toContain("Portrait of &quot;Ada&quot; &amp; &lt;friends&gt;, 85mm");
    expect(xmp).toContain("<gridforge:Seed>4242</gridforge:Seed>");
    expect(xmp).toContain("<gridforge:CameraAzimuth>-15</gridforge:CameraAzimuth>");
    expect(xmp).toContain("<gridforge:ResolutionTier>2K</gridforge:ResolutionTier>");
    expect(xmp).toContain("<gridforge:Badkey>x</gridforge:Badkey>");
    expect(xmp).not.toContain("9lives");
    expect(xmp.startsWith("<?xpacket begin=")).toBe(true);
    expect(xmp.trimEnd().endsWith('<?xpacket end="w"?>')).toBe(true);
  });

  it("encodes 16-bit PNG, 4:4:4 JPEG and WebP of the master's size, each with EXIF and XMP", async () => {
    const master = await sharp({ create: { width: 320, height: 180, channels: 4, background: { r: 200, g: 80, b: 40, alpha: 1 } } })
      .webp({ lossless: true })
      .toBuffer();
    const expected = { png: ["png", "ushort"], jpg: ["jpeg", "uchar"], webp: ["webp", "uchar"] } as const;
    for (const format of ["png", "jpg", "webp"] as const) {
      const meta = await sharp(await encodeExportImage(master, format, metadata)).metadata();
      expect([meta.format, meta.depth], format).toEqual(expected[format]);
      expect([meta.width, meta.height, meta.channels], format).toEqual([320, 180, 3]);
      expect(meta.exif?.toString("latin1"), format).toContain('Portrait of "Ada"');
      expect(meta.exif?.toString("latin1"), format).toContain('"gridforge:seed":4242');
      expect(meta.xmp?.toString("utf8"), format).toContain("<gridforge:ShotType>Hero Close-Up</gridforge:ShotType>");
    }
  });
});
