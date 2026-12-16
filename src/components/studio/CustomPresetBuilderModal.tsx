"use client";

import React, { useEffect, useState } from "react";
import { AlertCircle, Check, Loader2, Sliders, Trash2, X } from "lucide-react";
import {
  BUILT_IN_WORKFLOW_PRESETS,
  CUSTOM_PRESET_PREFIX,
  CustomPresetSlotDraft,
  CustomWorkflowPresetDto,
  cloneBuiltInPresetSlots,
  clonePresetSlots,
  sanitizeCustomPresetDraft,
  validateCustomPresetDraft,
} from "@/lib/grids/preset-catalog";

export interface CustomPresetBuilderModalProps {
  open: boolean;
  editingPreset: CustomWorkflowPresetDto | null;
  /** Optional preset value (`cinematic_default` or `custom:<id>`) used to seed a new preset. */
  initialSeedPresetId?: string;
  customPresets: CustomWorkflowPresetDto[];
  onClose: () => void;
  onSaved: (preset: CustomWorkflowPresetDto) => void;
  onDeleted: (deletedId: string) => void;
}

const SLOT_COORDS = [
  "(0,0)", "(0,1)", "(0,2)",
  "(1,0)", "(1,1)", "(1,2)",
  "(2,0)", "(2,1)", "(2,2)",
];

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // Non-JSON response
  }
  return `${fallback} (HTTP ${res.status})`;
}

function resolveSeedDraft(
  editingPreset: CustomWorkflowPresetDto | null,
  initialSeedPresetId: string | undefined,
  customPresets: CustomWorkflowPresetDto[]
): { name: string; description: string; slots: CustomPresetSlotDraft[]; templateKey: string } {
  if (editingPreset) {
    return {
      name: editingPreset.name,
      description: editingPreset.description,
      slots: clonePresetSlots(editingPreset.slots),
      templateKey: "cinematic_default",
    };
  }

  if (initialSeedPresetId && initialSeedPresetId.startsWith(CUSTOM_PRESET_PREFIX)) {
    const customId = initialSeedPresetId.slice(CUSTOM_PRESET_PREFIX.length);
    const foundCustom = customPresets.find((p) => p.id === customId);
    if (foundCustom) {
      return {
        name: `${foundCustom.name} (Copy)`,
        description: foundCustom.description,
        slots: clonePresetSlots(foundCustom.slots),
        templateKey: initialSeedPresetId,
      };
    }
  }

  const builtIn =
    BUILT_IN_WORKFLOW_PRESETS.find((p) => p.id === initialSeedPresetId) ??
    BUILT_IN_WORKFLOW_PRESETS[0];
  return {
    name: initialSeedPresetId ? `${builtIn.shortLabel} Custom` : "",
    description: initialSeedPresetId ? builtIn.tagline : "",
    slots: cloneBuiltInPresetSlots(builtIn.id),
    templateKey: builtIn.id,
  };
}

export default function CustomPresetBuilderModal({
  open,
  editingPreset,
  initialSeedPresetId,
  customPresets,
  onClose,
  onSaved,
  onDeleted,
}: CustomPresetBuilderModalProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [slots, setSlots] = useState<CustomPresetSlotDraft[]>(() =>
    cloneBuiltInPresetSlots("cinematic_default")
  );
  const [templateKey, setTemplateKey] = useState("cinematic_default");
  const [busyAction, setBusyAction] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const seed = resolveSeedDraft(editingPreset, initialSeedPresetId, customPresets);
    setName(seed.name);
    setDescription(seed.description);
    setSlots(seed.slots);
    setTemplateKey(seed.templateKey);
    setError(null);
    setBusyAction(null);
  }, [open, editingPreset, initialSeedPresetId, customPresets]);

  if (!open) return null;

  const isBusy = busyAction !== null;

  const updateSlot = (frameIndex: number, patch: Partial<CustomPresetSlotDraft>) => {
    setError(null);
    setSlots((prev) =>
      prev.map((slot) => (slot.frame_index === frameIndex ? { ...slot, ...patch } : slot))
    );
  };

  const applyTemplate = () => {
    setError(null);
    if (templateKey.startsWith(CUSTOM_PRESET_PREFIX)) {
      const targetId = templateKey.slice(CUSTOM_PRESET_PREFIX.length);
      const found = customPresets.find((p) => p.id === targetId);
      if (found) {
        setSlots(clonePresetSlots(found.slots));
      }
      return;
    }
    setSlots(cloneBuiltInPresetSlots(templateKey));
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isBusy) return;

    const validationError = validateCustomPresetDraft({ name, description, slots });
    if (validationError) {
      setError(validationError);
      return;
    }

    const payload = sanitizeCustomPresetDraft({ name, description, slots });
    setBusyAction("save");
    setError(null);

    try {
      const endpoint = editingPreset
        ? `/api/presets/${encodeURIComponent(editingPreset.id)}`
        : "/api/presets";
      const res = await fetch(endpoint, {
        method: editingPreset ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(await readError(res, "Could not save custom preset"));
      }
      const json = await res.json();
      onSaved(json.data as CustomWorkflowPresetDto);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async () => {
    if (!editingPreset || isBusy) return;
    setBusyAction("delete");
    setError(null);
    try {
      const res = await fetch(`/api/presets/${encodeURIComponent(editingPreset.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        throw new Error(await readError(res, "Could not delete custom preset"));
      }
      onDeleted(editingPreset.id);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const inputClass =
    "w-full rounded-md bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={editingPreset ? "Edit Custom Workflow Preset" : "Create Custom Workflow Preset"}
      data-testid="custom-preset-builder-modal"
      className="fixed inset-0 z-[60] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <form
        onSubmit={(e) => void handleSave(e)}
        className="bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center">
              <Sliders className="w-4 h-4 text-indigo-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                {editingPreset ? `Edit Preset: ${editingPreset.name}` : "Custom 9-Slot Workflow Preset Builder"}
              </h2>
              <p className="text-[11px] text-slate-400">
                Define exact shot types, lenses, apertures, and 3D spherical camera coordinates for slots 1–9
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Close preset builder"
            data-testid="custom-preset-close"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Name, Description & Seed Template */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <label className="md:col-span-4 space-y-1 text-[11px] text-slate-400">
              <span>Preset Name *</span>
              <input
                type="text"
                value={name}
                disabled={isBusy}
                maxLength={80}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                placeholder="e.g., Noir Thriller 35mm"
                data-testid="custom-preset-name"
                className={inputClass}
              />
            </label>

            <label className="md:col-span-4 space-y-1 text-[11px] text-slate-400">
              <span>Description</span>
              <input
                type="text"
                value={description}
                disabled={isBusy}
                maxLength={500}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setError(null);
                }}
                placeholder="Camera coverage & mood summary"
                data-testid="custom-preset-description"
                className={inputClass}
              />
            </label>

            <div className="md:col-span-4 space-y-1 text-[11px] text-slate-400">
              <span>Seed 9 Slots From Template</span>
              <div className="flex items-center gap-2">
                <select
                  value={templateKey}
                  disabled={isBusy}
                  onChange={(e) => setTemplateKey(e.target.value)}
                  data-testid="custom-preset-template-select"
                  className={inputClass}
                >
                  <optgroup label="Built-in Presets">
                    {BUILT_IN_WORKFLOW_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.shortLabel} ({preset.badge})
                      </option>
                    ))}
                  </optgroup>
                  {customPresets.length > 0 && (
                    <optgroup label="Saved Custom Presets">
                      {customPresets.map((preset) => (
                        <option key={preset.id} value={`${CUSTOM_PRESET_PREFIX}${preset.id}`}>
                          {preset.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={applyTemplate}
                  data-testid="custom-preset-apply-template"
                  className="shrink-0 px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  Apply
                </button>
              </div>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              data-testid="custom-preset-error"
              className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {/* 3x3 Slot Matrix Editor */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {slots.map((slot) => (
              <div
                key={slot.frame_index}
                data-testid={`custom-preset-slot-${slot.frame_index}`}
                className="rounded-xl border border-slate-800 bg-slate-950/75 p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-indigo-300 font-mono">
                    Slot #{slot.frame_index} {SLOT_COORDS[slot.frame_index - 1]}
                  </span>
                  <span className="text-[10px] text-slate-500">Frame {slot.frame_index}</span>
                </div>

                <label className="block space-y-1 text-[10px] text-slate-400">
                  <span>Shot Type *</span>
                  <input
                    type="text"
                    value={slot.shot_type}
                    disabled={isBusy}
                    maxLength={200}
                    onChange={(e) => updateSlot(slot.frame_index, { shot_type: e.target.value })}
                    data-testid={`custom-preset-slot-${slot.frame_index}-shot-type`}
                    className={inputClass}
                  />
                </label>

                <label className="block space-y-1 text-[10px] text-slate-400">
                  <span>Lens &amp; Camera *</span>
                  <input
                    type="text"
                    value={slot.lens_and_camera}
                    disabled={isBusy}
                    maxLength={200}
                    onChange={(e) => updateSlot(slot.frame_index, { lens_and_camera: e.target.value })}
                    data-testid={`custom-preset-slot-${slot.frame_index}-lens`}
                    className={inputClass}
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-[10px] text-slate-400">
                    <span>Focal (mm)</span>
                    <input
                      type="number"
                      min={8}
                      max={600}
                      value={slot.focal_length_mm ?? ""}
                      disabled={isBusy}
                      onChange={(e) =>
                        updateSlot(slot.frame_index, {
                          focal_length_mm: e.target.value === "" ? undefined : Number(e.target.value),
                        })
                      }
                      data-testid={`custom-preset-slot-${slot.frame_index}-focal`}
                      className={inputClass}
                    />
                  </label>

                  <label className="space-y-1 text-[10px] text-slate-400">
                    <span>Aperture</span>
                    <input
                      type="text"
                      value={slot.aperture ?? ""}
                      disabled={isBusy}
                      maxLength={20}
                      placeholder="f/2.8"
                      onChange={(e) =>
                        updateSlot(slot.frame_index, {
                          aperture: e.target.value || undefined,
                        })
                      }
                      data-testid={`custom-preset-slot-${slot.frame_index}-aperture`}
                      className={inputClass}
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-[10px] text-slate-400">
                    <span>Azimuth (-180..180°)</span>
                    <input
                      type="number"
                      min={-180}
                      max={180}
                      value={slot.camera_azimuth_deg ?? ""}
                      disabled={isBusy}
                      onChange={(e) =>
                        updateSlot(slot.frame_index, {
                          camera_azimuth_deg: e.target.value === "" ? undefined : Number(e.target.value),
                        })
                      }
                      data-testid={`custom-preset-slot-${slot.frame_index}-azimuth`}
                      className={inputClass}
                    />
                  </label>

                  <label className="space-y-1 text-[10px] text-slate-400">
                    <span>Elevation (-90..90°)</span>
                    <input
                      type="number"
                      min={-90}
                      max={90}
                      value={slot.camera_elevation_deg ?? ""}
                      disabled={isBusy}
                      onChange={(e) =>
                        updateSlot(slot.frame_index, {
                          camera_elevation_deg: e.target.value === "" ? undefined : Number(e.target.value),
                        })
                      }
                      data-testid={`custom-preset-slot-${slot.frame_index}-elevation`}
                      className={inputClass}
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-[10px] text-slate-400">
                  <span>Director Notes</span>
                  <input
                    type="text"
                    value={slot.notes ?? ""}
                    disabled={isBusy}
                    maxLength={1000}
                    placeholder="Optional framing or safe-zone cue"
                    onChange={(e) =>
                      updateSlot(slot.frame_index, {
                        notes: e.target.value || undefined,
                      })
                    }
                    data-testid={`custom-preset-slot-${slot.frame_index}-notes`}
                    className={inputClass}
                  />
                </label>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-800 bg-slate-900/95 flex items-center justify-between gap-3 flex-wrap">
          <div>
            {editingPreset && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleDelete()}
                data-testid="custom-preset-delete"
                className="px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-medium text-rose-300 flex items-center gap-1.5 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                {busyAction === "delete" ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Preset</span>
                  </>
                )}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-700 bg-slate-800 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              data-testid="custom-preset-save"
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white flex items-center gap-1.5 shadow-lg shadow-indigo-600/25 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              {busyAction === "save" ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>{editingPreset ? "Save Changes" : "Create Custom Preset"}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
