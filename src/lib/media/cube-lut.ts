import sharp from 'sharp';

export interface CubeLut {
  title?: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  // Flattened array of size * size * size * 3, indexed as:
  // ((b * size + g) * size + r) * 3 + [0: R, 1: G, 2: B]
  data: Float32Array;
}

/**
 * Parses standard Adobe .cube 3D LUT text content.
 */
export function parseCubeLut(content: string): CubeLut {
  const lines = content.split(/\r?\n/);
  let title: string | undefined;
  let size = 0;
  let domainMin: [number, number, number] = [0.0, 0.0, 0.0];
  let domainMax: [number, number, number] = [1.0, 1.0, 1.0];

  const floatValues: number[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    if (line.startsWith('TITLE')) {
      const match = line.match(/^TITLE\s+"?([^"]+)"?/i);
      if (match) {
        title = match[1];
      }
      continue;
    }

    if (line.startsWith('LUT_3D_SIZE')) {
      const parts = line.split(/\s+/);
      size = parseInt(parts[1], 10);
      if (isNaN(size) || size < 2) {
        throw new Error(`Invalid LUT_3D_SIZE: ${parts[1]}`);
      }
      continue;
    }

    if (line.startsWith('DOMAIN_MIN')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length === 3 && parts.every((n) => !isNaN(n))) {
        domainMin = [parts[0], parts[1], parts[2]];
      }
      continue;
    }

    if (line.startsWith('DOMAIN_MAX')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length === 3 && parts.every((n) => !isNaN(n))) {
        domainMax = [parts[0], parts[1], parts[2]];
      }
      continue;
    }

    // Numerical LUT data lines
    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = parseFloat(parts[0]);
      const g = parseFloat(parts[1]);
      const b = parseFloat(parts[2]);
      if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
        floatValues.push(r, g, b);
      }
    }
  }

  if (size === 0) {
    throw new Error('LUT_3D_SIZE not found in .cube file');
  }

  const expectedValues = size * size * size * 3;
  if (floatValues.length < expectedValues) {
    throw new Error(
      `Incomplete .cube data: expected ${expectedValues} floats for size ${size}^3, found ${floatValues.length}`
    );
  }

  const data = new Float32Array(expectedValues);
  for (let i = 0; i < expectedValues; i++) {
    data[i] = floatValues[i];
  }

  return {
    title,
    size,
    domainMin,
    domainMax,
    data,
  };
}

/**
 * Serializes a CubeLut instance to standard Adobe .cube format string.
 */
export function serializeCubeLut(lut: CubeLut): string {
  const lines: string[] = [];
  if (lut.title) {
    lines.push(`TITLE "${lut.title}"`);
  }
  lines.push(`LUT_3D_SIZE ${lut.size}`);
  lines.push(`DOMAIN_MIN ${lut.domainMin[0]} ${lut.domainMin[1]} ${lut.domainMin[2]}`);
  lines.push(`DOMAIN_MAX ${lut.domainMax[0]} ${lut.domainMax[1]} ${lut.domainMax[2]}`);
  lines.push('');

  const totalPoints = lut.size * lut.size * lut.size;
  for (let i = 0; i < totalPoints; i++) {
    const idx = i * 3;
    const r = lut.data[idx].toFixed(6);
    const g = lut.data[idx + 1].toFixed(6);
    const b = lut.data[idx + 2].toFixed(6);
    lines.push(`${r} ${g} ${b}`);
  }

  return lines.join('\n');
}

/**
 * Trilinear interpolation of a single (r, g, b) pixel through a 3D LUT.
 * Input r, g, b are in range [0..255].
 * Output [r, g, b] are in range [0..255].
 */
export function applyLutToPixel(
  lut: CubeLut,
  r: number,
  g: number,
  b: number
): [number, number, number] {
  const size = lut.size;
  const dMin = lut.domainMin;
  const dMax = lut.domainMax;

  // Normalized color in domain range [0.0, 1.0]
  const normR = Math.max(0, Math.min(1, (r / 255.0 - dMin[0]) / (dMax[0] - dMin[0])));
  const normG = Math.max(0, Math.min(1, (g / 255.0 - dMin[1]) / (dMax[1] - dMin[1])));
  const normB = Math.max(0, Math.min(1, (b / 255.0 - dMin[2]) / (dMax[2] - dMin[2])));

  const rx = normR * (size - 1);
  const gy = normG * (size - 1);
  const bz = normB * (size - 1);

  const r0 = Math.floor(rx);
  const g0 = Math.floor(gy);
  const b0 = Math.floor(bz);

  const r1 = Math.min(size - 1, r0 + 1);
  const g1 = Math.min(size - 1, g0 + 1);
  const b1 = Math.min(size - 1, b0 + 1);

  const dr = rx - r0;
  const dg = gy - g0;
  const db = bz - b0;

  const data = lut.data;
  const getIdx = (ri: number, gi: number, bi: number) => ((bi * size + gi) * size + ri) * 3;

  const i000 = getIdx(r0, g0, b0);
  const i100 = getIdx(r1, g0, b0);
  const i010 = getIdx(r0, g1, b0);
  const i110 = getIdx(r1, g1, b0);
  const i001 = getIdx(r0, g0, b1);
  const i101 = getIdx(r1, g0, b1);
  const i011 = getIdx(r0, g1, b1);
  const i111 = getIdx(r1, g1, b1);

  const out: [number, number, number] = [0, 0, 0];

  for (let c = 0; c < 3; c++) {
    // Interpolate along R
    const c00 = data[i000 + c] * (1 - dr) + data[i100 + c] * dr;
    const c10 = data[i010 + c] * (1 - dr) + data[i110 + c] * dr;
    const c01 = data[i001 + c] * (1 - dr) + data[i101 + c] * dr;
    const c11 = data[i011 + c] * (1 - dr) + data[i111 + c] * dr;

    // Interpolate along G
    const c0 = c00 * (1 - dg) + c10 * dg;
    const c1 = c01 * (1 - dg) + c11 * dg;

    // Interpolate along B
    const val = c0 * (1 - db) + c1 * db;

    // Denormalize back to 0..255
    const scaled = (val * (dMax[c] - dMin[c]) + dMin[c]) * 255.0;
    out[c] = Math.round(Math.max(0, Math.min(255, scaled)));
  }

  return out;
}

/**
 * Applies a 3D LUT (.cube file string or CubeLut structure) to an image buffer.
 */
export async function applyLutToImage(
  input: Buffer | Uint8Array,
  lutOrCubeString: CubeLut | string
): Promise<Buffer> {
  const lut: CubeLut =
    typeof lutOrCubeString === 'string' ? parseCubeLut(lutOrCubeString) : lutOrCubeString;

  const inputBuffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const image = sharp(inputBuffer);
  const metadata = await image.metadata();

  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  const channels = info.channels;
  const pixelCount = info.width * info.height;

  // Process raw buffer in-place
  for (let i = 0; i < pixelCount; i++) {
    const offset = i * channels;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];

    const [outR, outG, outB] = applyLutToPixel(lut, r, g, b);
    data[offset] = outR;
    data[offset + 1] = outG;
    data[offset + 2] = outB;
    // Alpha channel (offset + 3) if present is untouched
  }

  const resultSharp = sharp(data, {
    raw: {
      width: info.width,
      height: info.height,
      channels: info.channels,
    },
  });

  if (metadata.format === 'png') {
    return await resultSharp.png().toBuffer();
  }
  if (metadata.format === 'jpeg') {
    return await resultSharp.jpeg().toBuffer();
  }
  return await resultSharp.webp({ quality: 90 }).toBuffer();
}
