"use client";

import React from "react";
import { Copy, Film, Pencil, Plus, Sparkles } from "lucide-react";
import {
  BUILT_IN_WORKFLOW_PRESETS,
  CUSTOM_PRESET_PREFIX,
  CustomWorkflowPresetDto,
} from "@/lib/grids/preset-catalog";

export interface PresetCommandBarProps {
  workflowPreset: string;
  customPresets: CustomWorkflowPresetDto[];
  disabled?: boolean;
  onSelectPreset: (presetValue: string) => void;
  onOpenNewBuilder: () => void;
  onOpenCloneActive: () => void;
  onOpenEditCustom: (preset: CustomWorkflowPresetDto) => void;
}

export default function PresetCommandBar({
  workflowPreset,
  customPresets,
  disabled = false,
  onSelectPreset,
  onOpenNewBuilder,
  onOpenCloneActive,
  onOpenEditCustom,
}: PresetCommandBarProps) {
  const isCustomActive = workflowPreset.startsWith(CUSTOM_PRESET_PREFIX);
  const activeCustomId = isCustomActive ? workflowPreset.slice(CUSTOM_PRESET_PREFIX.length) : null;
  const activeCustom = activeCustomId
    ? customPresets.find((preset) => preset.id === activeCustomId)
    : undefined;
  const activeBuiltIn = !isCustomActive
    ? BUILT_IN_WORKFLOW_PRESETS.find((preset) => preset.id === workflowPreset)
    : undefined;

  const activeTagline = activeCustom
    ? activeCustom.description || `Custom 9-slot camera template (${activeCustom.name})`
    : activeBuiltIn?.tagline ?? "Select a 3×3 director workflow preset";

  return (
    <section
      aria-label="7-Preset Command Bar"
      data-testid="preset-command-bar"
      className="bg-slate-900/80 rounded-xl border border-slate-800 p-4 space-y-3 shadow-lg"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-indigo-400 shrink-0" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              7-Preset Director Command Bar
            </h2>
            <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-medium text-indigo-300">
              {activeCustom ? "Custom Workflow" : activeBuiltIn?.badge ?? "Mode A"}
            </span>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 truncate">{activeTagline}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={disabled}
            onClick={onOpenCloneActive}
            data-testid="clone-active-preset"
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-medium text-slate-200 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed transition"
          >
            <Copy className="w-3 h-3 text-indigo-400" />
            <span>Clone Active</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onOpenNewBuilder}
            data-testid="open-custom-preset-builder"
            className="px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-[11px] font-medium text-indigo-300 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed transition"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Custom Preset</span>
          </button>
        </div>
      </div>

      {/* 7 Built-in Presets */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        {BUILT_IN_WORKFLOW_PRESETS.map((preset) => {
          const active = workflowPreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              title={preset.label}
              data-testid={`preset-chip-${preset.id}`}
              onClick={() => onSelectPreset(preset.id)}
              className={`text-left px-2.5 py-2 rounded-lg border transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                active
                  ? "bg-indigo-600/25 border-indigo-400 text-white shadow-sm shadow-indigo-500/20"
                  : "bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-mono uppercase tracking-wider text-indigo-300">
                  {preset.badge}
                </span>
                {active && <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />}
              </div>
              <div className="text-xs font-semibold truncate mt-0.5">{preset.shortLabel}</div>
            </button>
          );
        })}
      </div>

      {/* Saved Custom Workflow Presets */}
      {customPresets.length > 0 && (
        <div className="pt-2 border-t border-slate-800/80 flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-medium text-slate-400 flex items-center gap-1 mr-1">
            <Sparkles className="w-3 h-3 text-emerald-400" />
            Custom Presets:
          </span>
          {customPresets.map((preset) => {
            const value = `${CUSTOM_PRESET_PREFIX}${preset.id}`;
            const active = workflowPreset === value;
            return (
              <div
                key={preset.id}
                className={`inline-flex items-center rounded-lg border overflow-hidden transition ${
                  active
                    ? "bg-emerald-600/20 border-emerald-400 text-white"
                    : "bg-slate-950/80 border-slate-800 text-slate-300 hover:border-slate-700"
                }`}
              >
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  title={preset.description || preset.name}
                  data-testid={`preset-chip-custom-${preset.id}`}
                  onClick={() => onSelectPreset(value)}
                  className="px-2.5 py-1 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <span>{preset.name}</span>
                  <span className="text-[10px] font-mono text-slate-400">9 slots</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Edit custom preset ${preset.name}`}
                  data-testid={`edit-custom-preset-${preset.id}`}
                  onClick={() => onOpenEditCustom(preset)}
                  className="px-2 py-1 border-l border-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-800/80 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
