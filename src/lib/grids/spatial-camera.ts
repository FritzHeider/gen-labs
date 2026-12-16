import type { CameraRigRequest } from "@/components/canvas/CameraRigPanel";

/**
 * Pure, browser-safe math and validation helpers for the Interactive 3D Spatial Camera Stage (Task 9.3).
 * Zero DOM, WebGL, or Node imports so both client components and Vitest unit tests can import directly.
 */

export const SPATIAL_AZIMUTH_MIN = -180;
export const SPATIAL_AZIMUTH_MAX = 180;
export const SPATIAL_ELEVATION_MIN = -45;
export const SPATIAL_ELEVATION_MAX = 85;
export const SPATIAL_FOCAL_MIN = 14;
export const SPATIAL_FOCAL_MAX = 135;
export const SPATIAL_MAX_SEED = 2_147_483_647;

export const SPATIAL_APERTURES = [
  "f/1.2",
  "f/1.4",
  "f/2",
  "f/2.8",
  "f/4",
  "f/5.6",
  "f/8",
  "f/11",
  "f/16",
] as const;

export type SpatialAperture = (typeof SPATIAL_APERTURES)[number];

/** Distinct frustum colors for the 9 virtual cameras representing the 3×3 grid. */
export const FRAME_FRUSTUM_COLORS: readonly string[] = [
  "#6366f1", // Slot 1: Indigo
  "#06b6d4", // Slot 2: Cyan
  "#10b981", // Slot 3: Emerald
  "#f59e0b", // Slot 4: Amber
  "#ec4899", // Slot 5: Pink
  "#8b5cf6", // Slot 6: Violet
  "#3b82f6", // Slot 7: Blue
  "#14b8a6", // Slot 8: Teal
  "#f97316", // Slot 9: Orange
];

function roundTenths(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampAzimuthDeg(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return roundTenths(Math.min(SPATIAL_AZIMUTH_MAX, Math.max(SPATIAL_AZIMUTH_MIN, value)));
}

/** Wraps any angle cleanly into (-180, 180] for continuous horizontal orbit dragging. */
export function normalizeAzimuthDeg(value: number): number {
  if (!Number.isFinite(value)) return 0;
  let wrapped = ((((value + 180) % 360) + 360) % 360) - 180;
  if (wrapped <= -180) wrapped = 180;
  return roundTenths(wrapped);
}

export function clampElevationDeg(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return roundTenths(Math.min(SPATIAL_ELEVATION_MAX, Math.max(SPATIAL_ELEVATION_MIN, value)));
}

export function clampFocalLengthMm(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.round(Math.min(SPATIAL_FOCAL_MAX, Math.max(SPATIAL_FOCAL_MIN, value)));
}

export function parseSpatialAperture(value?: string | null): number | null {
  if (!value) return null;
  const match = value.trim().match(/^f\/(\d{1,2}(?:\.\d{1,2})?)$/);
  if (!match) return null;
  const fNumber = Number(match[1]);
  return Number.isFinite(fNumber) && fNumber >= 1.2 && fNumber <= 16 ? fNumber : null;
}

export function apertureToIndex(aperture?: string | null): number {
  const parsed = parseSpatialAperture(aperture);
  if (parsed === null) return 3; // Default f/2.8
  let bestIdx = 3;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < SPATIAL_APERTURES.length; i++) {
    const candidate = parseSpatialAperture(SPATIAL_APERTURES[i]) ?? 2.8;
    const dist = Math.abs(candidate - parsed);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function indexToAperture(index: number): SpatialAperture {
  if (!Number.isFinite(index)) return "f/2.8";
  const clamped = Math.min(SPATIAL_APERTURES.length - 1, Math.max(0, Math.round(index)));
  return SPATIAL_APERTURES[clamped];
}

export interface CartesianPoint {
  x: number;
  y: number;
  z: number;
}

export interface SphericalCoordinates {
  azimuthDeg: number;
  elevationDeg: number;
  radius: number;
}

/**
 * Converts spherical camera coordinates into Three.js Y-up right-handed Cartesian coordinates.
 * Azimuth 0°, Elevation 0° places the camera at (0, 0, +radius) facing the subject at origin (0, 0, 0).
 * Positive azimuth orbits camera right (+X); positive elevation lifts camera above (+Y).
 */
export function sphericalToCartesian(
  azimuthDeg: number,
  elevationDeg: number,
  radius: number
): CartesianPoint {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 1;
  const az = clampAzimuthDeg(azimuthDeg);
  const el = clampElevationDeg(elevationDeg);
  const azRad = (az * Math.PI) / 180;
  const elRad = (el * Math.PI) / 180;
  const cosEl = Math.cos(elRad);
  const x = safeRadius * cosEl * Math.sin(azRad);
  const y = safeRadius * Math.sin(elRad);
  const z = safeRadius * cosEl * Math.cos(azRad);
  return {
    x: Object.is(x, -0) ? 0 : x,
    y: Object.is(y, -0) ? 0 : y,
    z: Object.is(z, -0) ? 0 : z,
  };
}

/**
 * Inverse of `sphericalToCartesian`: computes signed azimuth (-180..180], elevation (-45..85),
 * and radial distance from a Three.js Cartesian coordinate relative to origin.
 */
export function cartesianToSpherical(x: number, y: number, z: number): SphericalCoordinates {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return { azimuthDeg: 0, elevationDeg: 0, radius: 0 };
  }
  const radius = Math.hypot(x, y, z);
  if (radius <= 1e-9) {
    return { azimuthDeg: 0, elevationDeg: 0, radius: 0 };
  }
  const elevationRad = Math.asin(Math.max(-1, Math.min(1, y / radius)));
  const azimuthRad = Math.atan2(x, z);
  return {
    azimuthDeg: normalizeAzimuthDeg((azimuthRad * 180) / Math.PI),
    elevationDeg: clampElevationDeg((elevationRad * 180) / Math.PI),
    radius,
  };
}

/**
 * Computes full-frame 35mm vertical field of view in degrees (24mm sensor height).
 * 14mm -> ~81.2°, 50mm -> ~27.0°, 135mm -> ~10.2°.
 */
export function focalLengthToVerticalFovDeg(focalLengthMm: number): number {
  const clamped = clampFocalLengthMm(focalLengthMm);
  const fovRad = 2 * Math.atan(24 / (2 * clamped));
  return roundTenths((fovRad * 180) / Math.PI);
}

/**
 * Computes the half-angle (in radians) for rendering the 3D frustum pyramid cone.
 * Clamped to a visually legible range while preserving monotonic wide -> telephoto scaling.
 */
export function focalLengthToFrustumHalfAngleRad(focalLengthMm: number): number {
  const fovDeg = focalLengthToVerticalFovDeg(focalLengthMm);
  const halfRad = ((fovDeg / 2) * Math.PI) / 180;
  return Math.min(Math.PI / 3, Math.max(0.08, halfRad));
}

export function getFrustumColor(frameIndex: number): string {
  const idx = Math.min(8, Math.max(0, Math.round(frameIndex) - 1));
  return FRAME_FRUSTUM_COLORS[idx] ?? "#6366f1";
}

/**
 * Small deterministic radial offset per slot so overlapping default (0°, 0°) cameras
 * stay separable in the 3D stage without z-fighting.
 */
export function slotOrbitRadius(frameIndex: number, baseRadius = 3.2): number {
  const safeBase = Number.isFinite(baseRadius) && baseRadius > 0.5 ? baseRadius : 3.2;
  const clampedSlot = Math.min(9, Math.max(1, Math.round(frameIndex)));
  return Number((safeBase + (clampedSlot - 5) * 0.08).toFixed(3));
}

export function aspectCssToRatio(aspectCss?: string | null): number {
  if (!aspectCss) return 16 / 9;
  const parts = aspectCss.split("/").map((part) => Number(part.trim()));
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[0] > 0 && parts[1] > 0) {
    return parts[0] / parts[1];
  }
  return 16 / 9;
}

export interface SpatialRegenerateInput {
  azimuthDeg: number;
  elevationDeg: number;
  focalLengthMm: number;
  aperture?: string;
  cameraAdjustment?: string;
  seed?: number;
  lockSeed?: boolean;
  hasExistingSeed?: boolean;
  customPromptOverride?: string;
}

/**
 * Builds a validated payload for `POST /api/grids/[gridId]/frames/[frameIndex]/regenerate`.
 */
export function buildSpatialRegeneratePayload(input: SpatialRegenerateInput): CameraRigRequest {
  const payload: CameraRigRequest = {
    cameraAzimuthDeg: clampAzimuthDeg(input.azimuthDeg),
    cameraElevationDeg: clampElevationDeg(input.elevationDeg),
    focalLengthMm: clampFocalLengthMm(input.focalLengthMm),
  };

  if (input.aperture && parseSpatialAperture(input.aperture) !== null) {
    payload.aperture = input.aperture.trim();
  }
  if (input.cameraAdjustment && input.cameraAdjustment.trim()) {
    payload.cameraAdjustment = input.cameraAdjustment.trim();
  }
  if (
    typeof input.seed === "number" &&
    Number.isInteger(input.seed) &&
    input.seed >= 0 &&
    input.seed <= SPATIAL_MAX_SEED
  ) {
    payload.seed = input.seed;
  } else if (input.lockSeed && input.hasExistingSeed) {
    payload.lockSeed = true;
  }
  if (input.customPromptOverride && input.customPromptOverride.trim()) {
    payload.customPromptOverride = input.customPromptOverride.trim();
  }

  return payload;
}

export function formatSignedDegrees(value: number): string {
  const rounded = roundTenths(value);
  return rounded > 0 ? `+${rounded}°` : `${rounded}°`;
}
