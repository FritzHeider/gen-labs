"use client";

import React, { useState } from "react";
import { AlertCircle, Camera, Loader2, Lock, Orbit, X } from "lucide-react";

export const CAMERA_ADJUSTMENTS = [
  { id: "zoom_in", label: "Zoom in" },
  { id: "zoom_out", label: "Zoom out" },
  { id: "orbit_left", label: "Orbit left" },
  { id: "orbit_right", label: "Orbit right" },
  { id: "low_angle", label: "Low angle" },
  { id: "high_angle", label: "High angle" },
  { id: "golden_hour", label: "Golden hour" },
  { id: "dramatic_rim", label: "Dramatic rim" },
  { id: "dutch_tilt", label: "Dutch tilt" },
  { id: "macro_shift", label: "Macro shift" },
] as const;

export const RIG_APERTURES = ["f/1.2", "f/1.4", "f/2", "f/2.8", "f/4", "f/5.6", "f/8", "f/11", "f/16"] as const;

const FOCAL_MIN = 14;
const FOCAL_MAX = 135;
const MAX_SEED = 2147483647;

/** Body of `POST /api/grids/{gridId}/frames/{frameIndex}/regenerate`; only changed fields are set. */
export interface CameraRigRequest {
  cameraAdjustment?: string;
  focalLengthMm?: number;
  aperture?: string;
  cameraAzimuthDeg?: number;
  cameraElevationDeg?: number;
  seed?: number;
  lockSeed?: boolean;
  customPromptOverride?: string;
}

export interface CameraRigTile {
  frameIndex: number;
  shotType?: string;
  focalLengthMm?: number;
  aperture?: string;
  cameraAzimuthDeg?: number;
  cameraElevationDeg?: number;
  seed?: number | null;
}

export interface CameraRigPanelProps {
  tile: CameraRigTile;
  /** True while a request for the grid is in flight. */
  busy: boolean;
  /** False when the grid cannot be changed right now. */
  enabled: boolean;
  /** The API's answer to the last render that failed. */
  error: string | null;
  onRender: (request: CameraRigRequest) => void;
  onOpenSpatialStage?: () => void;
  onClose: () => void;
}

/** Reads a number field: undefined when blank, null when it is not a number in [min, max]. */
function readNumber(text: string, min: number, max: number, wholeOnly: boolean): number | undefined | null {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < min || value > max) return null;
  if (wholeOnly && !Number.isInteger(value)) return null;
  return value;
}

/**
 * Camera rig controls for one tile: a camera or lighting preset, focal length, aperture, exact
 * azimuth and elevation, the seed, and an instruction for the director. Only what the user changed
 * is sent; with nothing changed the tile is re-rolled with a new seed.
 */
export default function CameraRigPanel({
  tile,
  busy,
  enabled,
  error,
  onRender,
  onOpenSpatialStage,
  onClose,
}: CameraRigPanelProps) {
  const [adjustment, setAdjustment] = useState<string | null>(null);
  const [focal, setFocal] = useState<number | null>(null);
  const [aperture, setAperture] = useState("");
  const [azimuth, setAzimuth] = useState("");
  const [elevation, setElevation] = useState("");
  const [seed, setSeed] = useState("");
  const [lockSeed, setLockSeed] = useState(false);
  const [override, setOverride] = useState("");

  const azimuthValue = readNumber(azimuth, -180, 180, false);
  const elevationValue = readNumber(elevation, -45, 85, false);
  const seedValue = readNumber(seed, 0, MAX_SEED, true);
  const hasSeed = typeof tile.seed === "number";

  const cameraChanged =
    adjustment !== null ||
    focal !== null ||
    aperture !== "" ||
    azimuthValue !== undefined ||
    elevationValue !== undefined ||
    override.trim() !== "";
  const invalid =
    azimuthValue === null
      ? "Azimuth must be a number from -180 to 180."
      : elevationValue === null
        ? "Elevation must be a number from -45 to 85."
        : seedValue === null
          ? `Seed must be a whole number from 0 to ${MAX_SEED}.`
          : override.trim().length > 2000
            ? "The instruction can be at most 2000 characters."
            : lockSeed && seedValue === undefined && !cameraChanged
              ? "With the seed locked and nothing else changed the tile would come out the same. Change the camera, or unlock the seed."
              : null;

  const shownFocal = focal ?? tile.focalLengthMm ?? 50;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (invalid || busy || !enabled) return;
    const request: CameraRigRequest = {};
    if (adjustment) request.cameraAdjustment = adjustment;
    if (focal !== null) request.focalLengthMm = focal;
    if (aperture) request.aperture = aperture;
    if (typeof azimuthValue === "number") request.cameraAzimuthDeg = azimuthValue;
    if (typeof elevationValue === "number") request.cameraElevationDeg = elevationValue;
    if (typeof seedValue === "number") request.seed = seedValue;
    else if (lockSeed && hasSeed) request.lockSeed = true;
    if (override.trim()) request.customPromptOverride = override.trim();
    onRender(request);
  };

  const fieldClass =
    "w-full rounded bg-slate-950 border border-slate-700 text-xs text-slate-100 px-2 py-1.5 focus:outline-none focus:border-indigo-500 disabled:opacity-50";

  return (
    <form
      onSubmit={submit}
      data-testid="camera-rig-panel"
      aria-label={`Camera rig for slot ${tile.frameIndex}`}
      className="rounded-lg border border-indigo-500/40 bg-slate-950 p-4 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
            <Camera className="w-3.5 h-3.5 text-indigo-400" />
            Camera Rig — Slot {tile.frameIndex}
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5" data-testid="rig-current">
            Now: {tile.shotType || "frame"} • {tile.focalLengthMm ?? "?"}mm • {tile.aperture ?? "?"} • azimuth{" "}
            {tile.cameraAzimuthDeg ?? 0}° • elevation {tile.cameraElevationDeg ?? 0}°
            {hasSeed ? ` • seed ${tile.seed}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {onOpenSpatialStage && (
            <button
              type="button"
              onClick={onOpenSpatialStage}
              data-testid="rig-open-stage3d"
              className="px-2 py-1 rounded bg-cyan-600/20 border border-cyan-400/40 text-[11px] text-cyan-200 hover:bg-cyan-600/35 flex items-center gap-1 cursor-pointer"
            >
              <Orbit className="w-3.5 h-3.5" />
              3D Stage
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera rig"
            data-testid="rig-close"
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <fieldset className="space-y-1.5" disabled={busy}>
        <legend className="text-[11px] font-medium text-slate-400">Camera &amp; lighting preset (optional)</legend>
        <div className="flex flex-wrap gap-1.5">
          {CAMERA_ADJUSTMENTS.map((preset) => {
            const selected = adjustment === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={selected}
                data-testid={`rig-preset-${preset.id}`}
                onClick={() => setAdjustment(selected ? null : preset.id)}
                className={`px-2 py-1 rounded border text-[11px] cursor-pointer disabled:cursor-not-allowed ${
                  selected
                    ? "bg-indigo-600 border-indigo-400 text-white"
                    : "bg-slate-900 border-slate-700 text-slate-300 hover:border-indigo-500/60"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <label className="col-span-2 space-y-1 text-[11px] text-slate-400">
          <span className="flex justify-between">
            <span>Focal length</span>
            <span className="font-mono text-slate-200" data-testid="rig-focal-value">
              {shownFocal}mm{focal === null ? " (unchanged)" : ""}
            </span>
          </span>
          <input
            type="range"
            min={FOCAL_MIN}
            max={FOCAL_MAX}
            step={1}
            value={Math.min(FOCAL_MAX, Math.max(FOCAL_MIN, shownFocal))}
            disabled={busy}
            data-testid="rig-focal"
            onChange={(event) => setFocal(Number(event.target.value))}
            className="w-full accent-indigo-500"
          />
        </label>
        <label className="space-y-1 text-[11px] text-slate-400">
          <span>Aperture</span>
          <select
            value={aperture}
            disabled={busy}
            data-testid="rig-aperture"
            onChange={(event) => setAperture(event.target.value)}
            className={fieldClass}
          >
            <option value="">Unchanged ({tile.aperture ?? "?"})</option>
            {RIG_APERTURES.map((stop) => (
              <option key={stop} value={stop}>
                {stop}
              </option>
            ))}
          </select>
        </label>
        <div className="space-y-1 text-[11px] text-slate-400">
          <label htmlFor="rig-seed-input">Seed</label>
          <input
            id="rig-seed-input"
            type="number"
            min={0}
            max={MAX_SEED}
            step={1}
            value={seed}
            placeholder={lockSeed && hasSeed ? String(tile.seed) : "new random"}
            disabled={busy}
            data-testid="rig-seed"
            onChange={(event) => setSeed(event.target.value)}
            className={fieldClass}
          />
        </div>
        <label className="space-y-1 text-[11px] text-slate-400">
          <span>Azimuth ° (-180 to 180)</span>
          <input
            type="number"
            min={-180}
            max={180}
            step="any"
            value={azimuth}
            placeholder={`unchanged (${tile.cameraAzimuthDeg ?? 0})`}
            disabled={busy}
            data-testid="rig-azimuth"
            onChange={(event) => setAzimuth(event.target.value)}
            className={fieldClass}
          />
        </label>
        <label className="space-y-1 text-[11px] text-slate-400">
          <span>Elevation ° (-45 to 85)</span>
          <input
            type="number"
            min={-45}
            max={85}
            step="any"
            value={elevation}
            placeholder={`unchanged (${tile.cameraElevationDeg ?? 0})`}
            disabled={busy}
            data-testid="rig-elevation"
            onChange={(event) => setElevation(event.target.value)}
            className={fieldClass}
          />
        </label>
        <label className="col-span-2 flex items-center gap-2 text-[11px] text-slate-300 self-end pb-1.5">
          <input
            type="checkbox"
            checked={lockSeed}
            disabled={busy || !hasSeed}
            data-testid="rig-lock-seed"
            onChange={(event) => setLockSeed(event.target.checked)}
            className="accent-indigo-500"
          />
          <Lock className="w-3 h-3 text-slate-400" />
          {hasSeed ? `Lock seed (reuse ${tile.seed})` : "Lock seed (this tile has no stored seed)"}
        </label>
      </div>

      <label className="block space-y-1 text-[11px] text-slate-400">
        <span>Instruction for the director (optional)</span>
        <textarea
          value={override}
          rows={2}
          maxLength={2000}
          disabled={busy}
          data-testid="rig-override"
          placeholder="e.g. heavier rain, subject looks back over the shoulder"
          onChange={(event) => setOverride(event.target.value)}
          className={`${fieldClass} resize-y`}
        />
      </label>

      <p className="text-[10px] text-slate-500">
        The same seed repeats a picture only as far as the image provider honours it, and not when the
        request falls over to the other provider.
      </p>

      {(invalid || error) && (
        <p role="alert" data-testid="rig-error" className="text-xs text-rose-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-400" />
          <span>{invalid ?? error}</span>
        </p>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="submit"
          disabled={busy || !enabled || invalid !== null}
          data-testid="rig-render"
          className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
          {busy ? "Rendering..." : cameraChanged ? "Render Camera Angle" : "Re-roll Tile"}
        </button>
      </div>
    </form>
  );
}
