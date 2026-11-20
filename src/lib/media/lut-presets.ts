import { CubeLut, serializeCubeLut } from './cube-lut';

export const LUT_PRESET_NAMES = [
  'natural',
  'cinematic_teal_orange',
  'bleach_bypass',
  'warm_vintage',
  'noir_monochrome',
] as const;

export type LutPresetName = (typeof LUT_PRESET_NAMES)[number];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

// Gentle S-curve transfer for contrast
function sCurve(x: number, factor = 1.2): number {
  return clamp01(1 / (1 + Math.exp(-factor * (x - 0.5) * 6)));
}

/**
 * Builds a CubeLut for a specific preset name with exact size^3 lattice.
 */
export function getLutPreset(name: LutPresetName, size = 17): CubeLut {
  const totalEntries = size * size * size * 3;
  const data = new Float32Array(totalEntries);

  const title = 'GridForge ' + name;

  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const normR = r / (size - 1);
        const normG = g / (size - 1);
        const normB = b / (size - 1);

        let outR = normR;
        let outG = normG;
        let outB = normB;

        switch (name) {
          case 'natural': {
            // Subtle Rec.709 contrast curve with clean black level
            outR = sCurve(normR, 1.05);
            outG = sCurve(normG, 1.05);
            outB = sCurve(normB, 1.05);
            break;
          }

          case 'cinematic_teal_orange': {
            // Shadows: Teal (cool cyan/blue, subdued red)
            // Highlights: Warm orange/amber (boosted red, warm green, subdued blue)
            const lum = 0.2126 * normR + 0.7152 * normG + 0.0722 * normB;
            const shadowWeight = Math.pow(1 - lum, 1.5);
            const highlightWeight = Math.pow(lum, 1.3);

            // Teal in shadows
            outR = clamp01(normR - 0.15 * shadowWeight + 0.18 * highlightWeight);
            outG = clamp01(normG + 0.06 * shadowWeight + 0.04 * highlightWeight);
            outB = clamp01(normB + 0.22 * shadowWeight - 0.14 * highlightWeight);

            // Add filmic contrast
            outR = sCurve(outR, 1.15);
            outG = sCurve(outG, 1.1);
            outB = sCurve(outB, 1.1);
            break;
          }

          case 'bleach_bypass': {
            // High contrast, silver specular highlights, desaturated midtones
            const lum = 0.299 * normR + 0.587 * normG + 0.114 * normB;
            const highContrastLum = sCurve(lum, 1.5);
            // Blend 40% color + 60% monochrome luminance
            outR = clamp01(0.35 * normR + 0.65 * highContrastLum);
            outG = clamp01(0.35 * normG + 0.65 * highContrastLum);
            outB = clamp01(0.35 * normB + 0.65 * highContrastLum);
            break;
          }

          case 'warm_vintage': {
            // Lifted blacks, sepia-golden midtones, warm rolled-off highlights
            const blackLift = 0.04;
            const liftedR = blackLift + (1 - blackLift) * normR;
            const liftedG = blackLift + (1 - blackLift) * normG;
            const liftedB = blackLift * 0.6 + (1 - blackLift * 0.6) * normB;

            outR = clamp01(liftedR * 1.08);
            outG = clamp01(liftedG * 1.02);
            outB = clamp01(liftedB * 0.88);
            break;
          }

          case 'noir_monochrome': {
            // Classic Hollywood noir monochrome with rich deep blacks and high micro-contrast
            const monoLum = 0.299 * normR + 0.587 * normG + 0.114 * normB;
            const contrast = sCurve(monoLum, 1.45);
            outR = contrast;
            outG = contrast;
            outB = contrast;
            break;
          }
        }

        const idx = ((b * size + g) * size + r) * 3;
        data[idx] = clamp01(outR);
        data[idx + 1] = clamp01(outG);
        data[idx + 2] = clamp01(outB);
      }
    }
  }

  return {
    title,
    size,
    domainMin: [0.0, 0.0, 0.0],
    domainMax: [1.0, 1.0, 1.0],
    data,
  };
}

/**
 * Returns preset serialized as a valid .cube string.
 */
export function getLutPresetCubeString(name: LutPresetName, size = 17): string {
  const lut = getLutPreset(name, size);
  return serializeCubeLut(lut);
}
