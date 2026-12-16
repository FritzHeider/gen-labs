import sharp from "sharp";
import { extractFrame } from "@/lib/media/video-clip";

/**
 * A picture whose three channels each reveal one kind of camera move when a frame of it is averaged:
 * red rises left to right (a pan shifts the red mean), green rises top to bottom (a tilt shifts the
 * green mean), and blue is a bright block covering the centre quarter on black (a zoom changes the
 * share of the frame the block fills, so the blue mean).
 */
export async function makeKenBurnsProbeImage(
  width: number,
  height: number,
  format: "png" | "webp" = "png"
): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3;
      const inBlock = x >= width / 4 && x < (width * 3) / 4 && y >= height / 4 && y < (height * 3) / 4;
      raw[offset] = Math.round((x / (width - 1)) * 255);
      raw[offset + 1] = Math.round((y / (height - 1)) * 255);
      raw[offset + 2] = inBlock ? 255 : 0;
    }
  }
  const image = sharp(raw, { raw: { width, height, channels: 3 } });
  return format === "webp" ? image.webp({ lossless: true }).toBuffer() : image.png().toBuffer();
}

export interface FrameMeans {
  r: number;
  g: number;
  b: number;
}

/** Decodes the first and the last frame of an MP4 and returns the mean of each colour channel. */
export async function firstAndLastFrameMeans(mp4: Buffer): Promise<{ first: FrameMeans; last: FrameMeans }> {
  const means = async (which: "first" | "last"): Promise<FrameMeans> => {
    const stats = await sharp(await extractFrame(mp4, which)).stats();
    return { r: stats.channels[0].mean, g: stats.channels[1].mean, b: stats.channels[2].mean };
  };
  return { first: await means("first"), last: await means("last") };
}
