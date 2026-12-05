import { deflateSync } from "node:zlib";
import sharp from "sharp";

/**
 * Picture conversions for depth maps and cutouts (task 5.2, and the asset locker's cutouts).
 * Every function throws a plain Error naming what is wrong with the input; the callers decide the
 * HTTP status.
 */

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * Encodes 16-bit samples as a single-channel 16-bit greyscale PNG (colour type 0, bit depth 16).
 * Written here because sharp reads a raw input buffer as 8-bit samples, whatever depth is named.
 */
export function encodeGrey16Png(samples: Uint16Array, width: number, height: number): Buffer {
  if (!(width > 0) || !(height > 0) || samples.length !== width * height) {
    throw new Error(`cannot encode ${samples.length} samples as a ${width}×${height} picture`);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 16; // bit depth
  header[9] = 0; // colour type: greyscale
  const rowBytes = 1 + width * 2;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    let at = y * rowBytes + 1; // byte 0 of each row is filter type 0 (none)
    for (let x = 0; x < width; x++, at += 2) {
      raw.writeUInt16BE(samples[y * width + x], at);
    }
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Reads a picture as 16-bit grey samples (an 8-bit picture is scaled up: 255 → 65535). */
export async function readGrey16(
  bytes: Buffer,
  size?: { width: number; height: number }
): Promise<{ samples: Uint16Array; width: number; height: number }> {
  let pipeline = sharp(bytes).removeAlpha();
  if (size) {
    pipeline = pipeline.resize(size.width, size.height, { fit: "fill" });
  }
  // No .greyscale() here: it converts to 8 bits and would drop the precision of a 16-bit source
  const { data, info } = await pipeline
    .toColourspace("grey16")
    .extractChannel(0)
    .raw({ depth: "ushort" })
    .toBuffer({ resolveWithObject: true });
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return { samples: new Uint16Array(copy.buffer), width: info.width, height: info.height };
}

/** A pixel counts as coloured when its channels differ by more than this (8-bit scale)... */
const COLOUR_SPREAD_TOLERANCE = 16;
/** ...and a picture counts as colour-mapped when more than this share of its pixels do. */
const COLOUR_PIXEL_SHARE = 0.01;

/** True when the picture is a colour picture rather than a grey one stored in three channels. */
export async function isColourPicture(bytes: Buffer): Promise<boolean> {
  const { data, info } = await sharp(bytes)
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels < 3) return false;
  let coloured = 0;
  const pixels = info.width * info.height;
  for (let at = 0; at < data.length; at += info.channels) {
    const r = data[at];
    const g = data[at + 1];
    const b = data[at + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) > COLOUR_SPREAD_TOLERANCE) coloured++;
  }
  return coloured > pixels * COLOUR_PIXEL_SHARE;
}

export interface DepthMapPng {
  /** Single-channel 16-bit greyscale PNG. */
  png: Buffer;
  width: number;
  height: number;
  bitDepth: 16;
  /** Bits per sample of the picture the provider returned: the real precision of the map. */
  sourceBitDepth: number;
}

const BITS_BY_SHARP_DEPTH: Record<string, number> = {
  uchar: 8,
  char: 8,
  ushort: 16,
  short: 16,
  uint: 32,
  int: 32,
  float: 32,
  double: 64,
};

/**
 * Turns a provider's depth picture into the file we store: one grey channel, 16 bits, the size of
 * the tile, its values stretched so the nearest and farthest point use the full 0–65535 range.
 * The provider's polarity (which end is "near") is kept. Precision is not invented: an 8-bit
 * source still has at most 256 levels, which `sourceBitDepth` reports.
 *
 * Throws when the picture cannot be decoded, is a colour (colour-mapped) picture, or is flat.
 */
export async function convertDepthMapTo16BitPng(
  bytes: Buffer,
  target: { width: number; height: number }
): Promise<DepthMapPng> {
  const meta = await sharp(bytes).metadata();
  if (!meta.width || !meta.height) {
    throw new Error("the depth picture has no pixel dimensions");
  }
  if ((meta.channels ?? 1) >= 3 && (await isColourPicture(bytes))) {
    throw new Error("the depth picture is colour-mapped, not a greyscale depth map");
  }
  const sameSize = meta.width === target.width && meta.height === target.height;
  const { samples, width, height } = await readGrey16(bytes, sameSize ? undefined : target);

  let min = 65535;
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i];
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (max <= min) {
    throw new Error("the depth picture is flat (every pixel has the same value)");
  }
  const scale = 65535 / (max - min);
  const stretched = new Uint16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    stretched[i] = Math.round((samples[i] - min) * scale);
  }

  const png = encodeGrey16Png(stretched, width, height);
  const written = await sharp(png).metadata();
  if (written.format !== "png" || written.channels !== 1 || written.depth !== "ushort") {
    throw new Error("the 16-bit depth PNG could not be written");
  }
  return {
    png,
    width,
    height,
    bitDepth: 16,
    sourceBitDepth: BITS_BY_SHARP_DEPTH[meta.depth ?? "uchar"] ?? 8,
  };
}

export interface CutoutPng {
  /** RGBA PNG, 8 bits per channel. */
  png: Buffer;
  width: number;
  height: number;
}

/**
 * Checks a provider's background-removal result and returns it as an RGBA PNG. A usable cutout has
 * an alpha channel with some transparent and some visible pixels. With `target` the picture is
 * stretched to that size when it has another one.
 */
export async function normalizeCutoutPng(
  bytes: Buffer,
  target?: { width: number; height: number }
): Promise<CutoutPng> {
  const metadata = await sharp(bytes).metadata();
  if (!metadata.width || !metadata.height) {
    throw new Error("the result has no pixel dimensions");
  }
  if (!metadata.hasAlpha) {
    throw new Error("the result has no alpha channel");
  }
  const stats = await sharp(bytes).stats();
  const alpha = stats.channels[stats.channels.length - 1];
  if (alpha.min >= 255) {
    throw new Error("the result has no transparent pixels");
  }
  if (alpha.max <= 0) {
    throw new Error("the result is fully transparent");
  }
  let pipeline = sharp(bytes).toColourspace("srgb").ensureAlpha();
  if (target && (metadata.width !== target.width || metadata.height !== target.height)) {
    pipeline = pipeline.resize(target.width, target.height, { fit: "fill" });
  }
  const { data, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) {
    throw new Error("the result could not be written as an RGBA picture");
  }
  return { png: data, width: info.width, height: info.height };
}
