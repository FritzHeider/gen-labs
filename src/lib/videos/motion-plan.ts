/**
 * Rules of a Start → End keyframe transition (task 6.1) that the server and the panel share:
 * motion presets, how the director's motion is fitted to a preset, the camera sentence sent to the
 * video model, and what identifies a render. Free of Node modules, so it also runs in the browser.
 */
import { sha256Hex } from "../grids/derived-plan";

export const MOTION_CURVES = ["linear", "ease_in", "ease_out", "ease_in_out"] as const;
export type MotionCurve = (typeof MOTION_CURVES)[number];

export const MOTION_PRESET_KEYS = [
  "smooth_cinematic",
  "slow_burn",
  "dreamy_float",
  "handheld_documentary",
  "snap_reveal",
  "dynamic_action",
] as const;
export type MotionPresetKey = (typeof MOTION_PRESET_KEYS)[number];

export interface MotionPreset {
  label: string;
  curve: MotionCurve;
  /** Inclusive range the director's motion intensity (1 to 10) is clamped into. */
  minIntensity: number;
  maxIntensity: number;
  /** How closely the video model follows the prompt (Kling `cfg_scale`, 0 to 1). */
  cfgScale: number;
  /** One line for the director's "Pacing & Kinetic Style". */
  pacing: string;
}

export const MOTION_PRESETS: Record<MotionPresetKey, MotionPreset> = {
  smooth_cinematic: {
    label: "Smooth Cinematic",
    curve: "ease_in_out",
    minIntensity: 3,
    maxIntensity: 5,
    cfgScale: 0.5,
    pacing: "smooth cinematic glide on a stabilised dolly, gentle acceleration and deceleration",
  },
  slow_burn: {
    label: "Slow Burn",
    curve: "linear",
    minIntensity: 1,
    maxIntensity: 3,
    cfgScale: 0.6,
    pacing: "slow-burn drift at constant speed, barely perceptible camera movement, lingering tension",
  },
  dreamy_float: {
    label: "Dreamy Float",
    curve: "ease_out",
    minIntensity: 2,
    maxIntensity: 4,
    cfgScale: 0.4,
    pacing: "weightless floating camera that settles softly, dreamlike and unhurried",
  },
  handheld_documentary: {
    label: "Handheld Documentary",
    curve: "linear",
    minIntensity: 4,
    maxIntensity: 6,
    cfgScale: 0.5,
    pacing: "handheld documentary camera with natural operator sway, observational and immediate",
  },
  snap_reveal: {
    label: "Snap Reveal",
    curve: "ease_out",
    minIntensity: 6,
    maxIntensity: 8,
    cfgScale: 0.6,
    pacing: "fast whip toward the subject that lands and holds on the reveal",
  },
  dynamic_action: {
    label: "Dynamic Action",
    curve: "ease_in",
    minIntensity: 7,
    maxIntensity: 10,
    cfgScale: 0.7,
    pacing: "high-energy action move that keeps accelerating into the end frame",
  },
};

export const DEFAULT_MOTION_PRESET: MotionPresetKey = "smooth_cinematic";
export const TRANSITION_DURATIONS = [3, 5] as const;
export type TransitionDuration = (typeof TRANSITION_DURATIONS)[number];
export const DEFAULT_TRANSITION_DURATION: TransitionDuration = 5;
export const MAX_TRANSITION_NOTES_CHARS = 500;

export function isMotionPresetKey(value: unknown): value is MotionPresetKey {
  return typeof value === "string" && (MOTION_PRESET_KEYS as readonly string[]).includes(value);
}

export interface CameraTrajectoryPlan {
  pan: "none" | "left" | "right";
  tilt: "none" | "up" | "down";
  zoom: "none" | "in" | "out";
  truck: "none" | "left" | "right";
  pedestal: "none" | "up" | "down";
  roll_deg: number;
}

export type CameraOverride = Partial<CameraTrajectoryPlan>;

export interface ResolvedMotion {
  motionCurve: MotionCurve;
  motionIntensity: number;
  cameraTrajectory: CameraTrajectoryPlan;
  cfgScale: number;
}

/**
 * Fits the director's motion to the request: the curve is the request's, else the preset's; the
 * intensity is the director's clamped into the preset's range; each camera axis the request names
 * replaces the director's.
 */
export function resolveMotion(
  director: { camera_trajectory: CameraTrajectoryPlan; motion_intensity: number },
  presetKey: MotionPresetKey,
  overrides: { motionCurve?: MotionCurve; camera?: CameraOverride } = {}
): ResolvedMotion {
  const preset = MOTION_PRESETS[presetKey];
  const camera: CameraTrajectoryPlan = { ...director.camera_trajectory };
  const override = overrides.camera ?? {};
  if (override.pan !== undefined) camera.pan = override.pan;
  if (override.tilt !== undefined) camera.tilt = override.tilt;
  if (override.zoom !== undefined) camera.zoom = override.zoom;
  if (override.truck !== undefined) camera.truck = override.truck;
  if (override.pedestal !== undefined) camera.pedestal = override.pedestal;
  if (override.roll_deg !== undefined) camera.roll_deg = override.roll_deg;
  return {
    motionCurve: overrides.motionCurve ?? preset.curve,
    motionIntensity: Math.min(preset.maxIntensity, Math.max(preset.minIntensity, Math.round(director.motion_intensity))),
    cameraTrajectory: camera,
    cfgScale: preset.cfgScale,
  };
}

const CURVE_PHRASE: Record<MotionCurve, string> = {
  linear: "at constant speed",
  ease_in: "starting slowly and accelerating",
  ease_out: "starting fast and settling gently",
  ease_in_out: "easing in and easing out",
};

function intensityPhrase(intensity: number): string {
  if (intensity <= 3) return "subtle, slow motion";
  if (intensity <= 6) return "moderate, steady motion";
  if (intensity <= 8) return "brisk, energetic motion";
  return "fast, high-velocity motion";
}

/** The camera move as one sentence with fixed wording per axis, for the video model's prompt. */
export function describeCameraTrajectory(
  camera: CameraTrajectoryPlan,
  curve: MotionCurve,
  intensity: number
): string {
  const moves: string[] = [];
  if (camera.pan !== "none") moves.push(`pans ${camera.pan}`);
  if (camera.tilt !== "none") moves.push(`tilts ${camera.tilt}`);
  if (camera.zoom !== "none") moves.push(`zooms ${camera.zoom}`);
  if (camera.truck !== "none") moves.push(`trucks ${camera.truck}`);
  if (camera.pedestal !== "none") moves.push(`pedestals ${camera.pedestal}`);
  const roll = Math.round(camera.roll_deg);
  if (roll !== 0) moves.push(`rolls ${Math.abs(roll)} degrees ${roll > 0 ? "clockwise" : "counter-clockwise"}`);

  if (moves.length === 0) {
    return `Static locked-off camera, ${intensityPhrase(intensity)} within the scene.`;
  }
  const list = moves.length === 1 ? moves[0] : `${moves.slice(0, -1).join(", ")} and ${moves[moves.length - 1]}`;
  return `Camera ${list}, ${CURVE_PHRASE[curve]}, ${intensityPhrase(intensity)}.`;
}

export function composeProviderPrompt(videoPrompt: string, cameraSentence: string): string {
  const base = videoPrompt.trim().replace(/[.\s]+$/, "");
  return `${base}. ${cameraSentence}`;
}

/** Position (0 to 1) reached at time t (0 to 1) on a curve. */
export function motionCurveAt(curve: MotionCurve, t: number): number {
  const x = Math.min(1, Math.max(0, t));
  switch (curve) {
    case "linear":
      return x;
    case "ease_in":
      return x * x;
    case "ease_out":
      return 1 - (1 - x) * (1 - x);
    case "ease_in_out":
      return x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x);
  }
}

/** `points` samples of a curve from t = 0 to t = 1, both ends included. */
export function sampleMotionCurve(curve: MotionCurve, points = 24): Array<{ t: number; value: number }> {
  const count = Math.max(2, Math.floor(points));
  return Array.from({ length: count }, (_, idx) => {
    const t = idx / (count - 1);
    return { t, value: motionCurveAt(curve, t) };
  });
}

/**
 * Seconds asked of the video model. Kling renders 5 or 10 s; a 3 s transition is a 5 s clip
 * retimed by the server (see `normaliseClip`), so it still ends on the end frame.
 */
export function providerDurationFor(seconds: number): 5 | 10 {
  return seconds > 5 ? 10 : 5;
}

export interface TransitionKeyInput {
  startImageUrl: string;
  endImageUrl: string;
  durationSeconds: number;
  preset: MotionPresetKey;
  motionCurve?: MotionCurve | null;
  camera?: CameraOverride | null;
  notes?: string | null;
}

/** Identifies one render request: two requests with the same key ask for the same clip. */
export function transitionRequestKey(input: TransitionKeyInput): string {
  const camera = input.camera ?? {};
  const cameraPart = (["pan", "tilt", "zoom", "truck", "pedestal", "roll_deg"] as const)
    .map((axis) => `${axis}=${camera[axis] ?? ""}`)
    .join(",");
  return sha256Hex(
    JSON.stringify([
      input.startImageUrl,
      input.endImageUrl,
      input.durationSeconds,
      input.preset,
      input.motionCurve ?? "",
      cameraPart,
      (input.notes ?? "").trim(),
    ])
  ).slice(0, 32);
}

/** True when a clip was rendered from pictures the two tiles no longer show. */
export function isTransitionStale(
  render: { sourceStartImageUrl?: string | null; sourceEndImageUrl?: string | null },
  startImageUrl: string | null | undefined,
  endImageUrl: string | null | undefined
): boolean {
  return (render.sourceStartImageUrl ?? null) !== (startImageUrl ?? null) ||
    (render.sourceEndImageUrl ?? null) !== (endImageUrl ?? null);
}

export const MIN_SEQUENCE_FRAMES = 2;
export const MAX_SEQUENCE_FRAMES = 16;
export const MAX_FOLEY_PROMPT_CHARS = 500;

export interface SequenceKeyInput {
  frameImageUrls: string[];
  durationPerClip: number;
  preset: MotionPresetKey;
  motionCurve?: MotionCurve | null;
  notes?: string | null;
  generateFoleyAudio: boolean;
  foleyPrompt?: string | null;
}

/** Identifies one sequence stitch request: two requests with the same key ask for the same sequence. */
export function sequenceRequestKey(input: SequenceKeyInput): string {
  return sha256Hex(
    JSON.stringify([
      input.frameImageUrls,
      input.durationPerClip,
      input.preset,
      input.motionCurve ?? "",
      (input.notes ?? "").trim(),
      input.generateFoleyAudio,
      input.generateFoleyAudio ? (input.foleyPrompt ?? "").trim() : "",
    ])
  ).slice(0, 32);
}

/** True when any frame in a stitched sequence changed picture or was removed since rendering. */
export function isSequenceStale(
  render: { sourceFrameImageUrls?: string[] | null },
  currentFrameImageUrls: Array<string | null | undefined>
): boolean {
  const source = render.sourceFrameImageUrls;
  if (!Array.isArray(source) || source.length !== currentFrameImageUrls.length) return true;
  for (let i = 0; i < source.length; i++) {
    if ((source[i] ?? null) !== (currentFrameImageUrls[i] ?? null)) return true;
  }
  return false;
}
