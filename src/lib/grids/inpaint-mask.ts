/**
 * Pure, browser- and Node-safe helpers for the Brush-Mask Inpainting Canvas &
 * 2.5D Depth-Parallax Inspector (Task 9.4).
 * Zero DOM or Node imports so both client components and Vitest unit tests can import directly.
 */

export const INPAINT_BRUSH_MIN_PX = 4;
export const INPAINT_BRUSH_MAX_PX = 200;
export const INPAINT_BRUSH_DEFAULT_PX = 40;
export const INPAINT_BLUR_MIN_PX = 0;
export const INPAINT_BLUR_MAX_PX = 64;
export const INPAINT_BLUR_DEFAULT_PX = 4;
export const INPAINT_PROMPT_MAX_CHARS = 1000;
export const INPAINT_MAX_SEED = 2_147_483_647;
export const INPAINT_ALPHA_THRESHOLD = 128;
export const INPAINT_PARALLAX_MIN_PX = 0;
export const INPAINT_PARALLAX_MAX_PX = 32;
export const INPAINT_PARALLAX_DEFAULT_PX = 16;

/** Body of `POST /api/grids/{gridId}/frames/{frameIndex}/inpaint`. */
export interface InpaintRequest {
  /** PNG at the tile's pixel size: opaque white where masked, transparent elsewhere. */
  maskDataUrl: string;
  editPrompt: string;
  maskBlurPx: number;
  seed?: number;
}

function noNegZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function clampBrushPx(value: number): number {
  if (!Number.isFinite(value)) return INPAINT_BRUSH_DEFAULT_PX;
  return Math.round(Math.min(INPAINT_BRUSH_MAX_PX, Math.max(INPAINT_BRUSH_MIN_PX, value)));
}

export function clampBlurPx(value: number): number {
  if (!Number.isFinite(value)) return INPAINT_BLUR_DEFAULT_PX;
  return Math.round(Math.min(INPAINT_BLUR_MAX_PX, Math.max(INPAINT_BLUR_MIN_PX, value)));
}

export function clampParallaxIntensityPx(value: number): number {
  if (!Number.isFinite(value)) return INPAINT_PARALLAX_DEFAULT_PX;
  return Math.min(INPAINT_PARALLAX_MAX_PX, Math.max(INPAINT_PARALLAX_MIN_PX, value));
}

/**
 * Parses an optional seed text input:
 * - empty/whitespace -> `undefined` (random seed)
 * - whole integer in `[0, 2147483647]` -> numeric seed
 * - invalid text -> `null` (caller shows inline validation error)
 */
export function parseOptionalInpaintSeed(text: string): number | undefined | null {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 0 || value > INPAINT_MAX_SEED) return null;
  return value;
}

/** Counts pixels in an RGBA buffer whose alpha meets the server's mask threshold (>= 128). */
export function countMaskedRgbaPixels(data: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] >= INPAINT_ALPHA_THRESHOLD) count += 1;
  }
  return count;
}

/**
 * Inverts a brush-mask RGBA buffer in-place:
 * - Masked pixels (`alpha >= 128`) become transparent (`[0, 0, 0, 0]`)
 * - Unmasked pixels (`alpha < 128`) become opaque white (`[255, 255, 255, 255]`)
 *
 * Returns the number of masked pixels after inversion.
 * Keeping masked pixels opaque white ensures parity with `readMaskWeights` whether
 * the exported PNG has transparent pixels or is 100% opaque white.
 */
export function invertMaskRgba(data: Uint8ClampedArray): number {
  let selected = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] >= INPAINT_ALPHA_THRESHOLD) {
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 0;
    } else {
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
      selected += 1;
    }
  }
  return selected;
}

export interface BuildInpaintPayloadInput {
  maskDataUrl: string;
  editPrompt: string;
  maskBlurPx: number;
  seed?: number | null;
}

/** Builds a normalized payload for `POST /api/grids/{gridId}/frames/{frameIndex}/inpaint`. */
export function buildInpaintRequestPayload(input: BuildInpaintPayloadInput): InpaintRequest {
  const payload: InpaintRequest = {
    maskDataUrl: input.maskDataUrl,
    editPrompt: input.editPrompt.trim().slice(0, INPAINT_PROMPT_MAX_CHARS),
    maskBlurPx: clampBlurPx(input.maskBlurPx),
  };
  if (
    typeof input.seed === "number" &&
    Number.isInteger(input.seed) &&
    input.seed >= 0 &&
    input.seed <= INPAINT_MAX_SEED
  ) {
    payload.seed = input.seed;
  }
  return payload;
}

/** Clamps normalized 2.5D parallax tilt coordinates into `[-1, 1]`. */
export function clampParallaxTilt(tiltX: number, tiltY: number): { x: number; y: number } {
  const x = Number.isFinite(tiltX) ? Math.min(1, Math.max(-1, tiltX)) : 0;
  const y = Number.isFinite(tiltY) ? Math.min(1, Math.max(-1, tiltY)) : 0;
  return { x: noNegZero(x), y: noNegZero(y) };
}

/**
 * Computes pixel displacement `(dx, dy)` for a single depth sample (`0..255`, brighter = closer).
 * Near pixels (`depth/255 > focalDepth`) and far pixels (`depth/255 < focalDepth`) shift oppositely
 * around the focal plane for a balanced 2.5D depth-parallax effect.
 */
export function computeParallaxDisplacementPx(
  depthByte: number,
  tiltX: number,
  tiltY: number,
  intensityPx: number,
  focalDepth = 0.5
): { dx: number; dy: number } {
  const safeDepth = Number.isFinite(depthByte) ? Math.min(255, Math.max(0, depthByte)) / 255 : focalDepth;
  const safeFocal = Number.isFinite(focalDepth) ? Math.min(1, Math.max(0, focalDepth)) : 0.5;
  const safeIntensity = clampParallaxIntensityPx(intensityPx);
  const tilt = clampParallaxTilt(tiltX, tiltY);
  const factor = (safeDepth - safeFocal) * safeIntensity;
  return {
    dx: noNegZero(factor * tilt.x),
    dy: noNegZero(factor * tilt.y),
  };
}

/**
 * Applies inverse-mapped bilinear 2.5D depth-parallax displacement to an RGBA image buffer
 * using a matching-size depth RGBA buffer.
 */
export function displaceRgbaByDepth(
  colorRgba: Uint8ClampedArray,
  depthRgba: Uint8ClampedArray,
  width: number,
  height: number,
  tiltX: number,
  tiltY: number,
  intensityPx: number,
  focalDepth = 0.5
): Uint8ClampedArray {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid dimensions for depth displacement: ${width}x${height}`);
  }
  const expectedLength = width * height * 4;
  if (colorRgba.length !== expectedLength || depthRgba.length !== expectedLength) {
    throw new Error(
      `RGBA buffer length mismatch (expected ${expectedLength}, got color=${colorRgba.length}, depth=${depthRgba.length})`
    );
  }

  const safeFocal = Number.isFinite(focalDepth) ? Math.min(1, Math.max(0, focalDepth)) : 0.5;
  const safeIntensity = clampParallaxIntensityPx(intensityPx);
  const tilt = clampParallaxTilt(tiltX, tiltY);

  if (safeIntensity === 0 || (tilt.x === 0 && tilt.y === 0)) {
    return new Uint8ClampedArray(colorRgba);
  }

  const out = new Uint8ClampedArray(expectedLength);
  const maxX = width - 1;
  const maxY = height - 1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dstIdx = (y * width + x) * 4;
      const depthLum =
        0.2126 * depthRgba[dstIdx] + 0.7152 * depthRgba[dstIdx + 1] + 0.0722 * depthRgba[dstIdx + 2];
      const factor = (depthLum / 255 - safeFocal) * safeIntensity;

      const srcX = Math.min(maxX, Math.max(0, x - factor * tilt.x));
      const srcY = Math.min(maxY, Math.max(0, y - factor * tilt.y));

      const x0 = Math.floor(srcX);
      const y0 = Math.floor(srcY);
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = srcX - x0;
      const fy = srcY - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;

      out[dstIdx] = Math.round(colorRgba[i00] * w00 + colorRgba[i10] * w10 + colorRgba[i01] * w01 + colorRgba[i11] * w11);
      out[dstIdx + 1] = Math.round(
        colorRgba[i00 + 1] * w00 + colorRgba[i10 + 1] * w10 + colorRgba[i01 + 1] * w01 + colorRgba[i11 + 1] * w11
      );
      out[dstIdx + 2] = Math.round(
        colorRgba[i00 + 2] * w00 + colorRgba[i10 + 2] * w10 + colorRgba[i01 + 2] * w01 + colorRgba[i11 + 2] * w11
      );
      out[dstIdx + 3] = Math.round(
        colorRgba[i00 + 3] * w00 + colorRgba[i10 + 3] * w10 + colorRgba[i01 + 3] * w01 + colorRgba[i11 + 3] * w11
      );
    }
  }

  return out;
}
