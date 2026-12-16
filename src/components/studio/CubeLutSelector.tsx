"use client";

import React, { useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Palette, Upload, X } from "lucide-react";
import {
  BUILT_IN_LUT_OPTIONS,
  MAX_CUBE_LUT_BYTES,
  encodeCubeFileToDataUrl,
  validateCubeLutContent,
  validateCustomLutUrl,
} from "@/lib/media/cube-lut-validator";

export interface CubeLutSelectorProps {
  colorLut: string;
  customLutUrl: string;
  onColorLutChange: (lut: string) => void;
  onCustomLutUrlChange: (url: string) => void;
  disabled?: boolean;
  /** Optional prefix so multiple instances (Studio bar + Script modal) keep distinct test IDs. */
  testIdPrefix?: string;
}

interface UploadedLutMeta {
  label: string;
  size: number;
  entryCount: number;
}

export default function CubeLutSelector({
  colorLut,
  customLutUrl,
  onColorLutChange,
  onCustomLutUrlChange,
  disabled = false,
  testIdPrefix = "",
}: CubeLutSelectorProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [urlDraft, setUrlDraft] = useState<string>(
    customLutUrl.startsWith("data:") ? "" : customLutUrl
  );
  const [uploadedMeta, setUploadedMeta] = useState<UploadedLutMeta | null>(null);
  const [lutError, setLutError] = useState<string | null>(null);

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setLutError(null);
    if (file.size > MAX_CUBE_LUT_BYTES) {
      setLutError(
        `".cube" file "${file.name}" is ${(file.size / (1024 * 1024)).toFixed(2)} MB (max 5 MB).`
      );
      return;
    }

    try {
      const content = await file.text();
      const summary = validateCubeLutContent(content);
      const dataUrl = encodeCubeFileToDataUrl(content);
      setUploadedMeta({
        label: summary.title || file.name,
        size: summary.size,
        entryCount: summary.entryCount,
      });
      setUrlDraft("");
      onCustomLutUrlChange(dataUrl);
    } catch (err: unknown) {
      setLutError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUrlInputChange = (raw: string) => {
    setUrlDraft(raw);
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      setLutError(null);
      setUploadedMeta(null);
      onCustomLutUrlChange("");
      return;
    }

    const unsafeReason = validateCustomLutUrl(trimmed);
    if (unsafeReason) {
      setLutError(unsafeReason);
      setUploadedMeta(null);
      onCustomLutUrlChange("");
      return;
    }

    setLutError(null);
    setUploadedMeta(null);
    onCustomLutUrlChange(trimmed);
  };

  const handleClearCustomLut = () => {
    setLutError(null);
    setUploadedMeta(null);
    setUrlDraft("");
    onCustomLutUrlChange("");
  };

  const hasCustomLut = customLutUrl.trim().length > 0;

  return (
    <div
      data-testid={`${testIdPrefix}cube-lut-selector`}
      className="space-y-2 rounded-lg border border-slate-800/90 bg-slate-950/70 p-3"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <label
          htmlFor={`${testIdPrefix}lut-select`}
          className="text-xs font-medium text-slate-300 flex items-center gap-1.5"
        >
          <Palette className="w-3.5 h-3.5 text-indigo-400" />
          <span>Color Grade &amp; .cube 3D LUT</span>
        </label>
        <button
          type="button"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
          data-testid={`${testIdPrefix}cube-lut-upload-btn`}
          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed transition"
        >
          <Upload className="w-3 h-3 text-indigo-400" />
          <span>Upload .cube</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".cube,.txt"
          disabled={disabled}
          onChange={(e) => void handleFileChange(e)}
          data-testid={`${testIdPrefix}cube-lut-file-input`}
          className="sr-only"
          aria-label="Upload custom .cube 3D LUT file"
        />
      </div>

      <select
        id={`${testIdPrefix}lut-select`}
        value={colorLut}
        disabled={disabled}
        data-testid={`${testIdPrefix}lut-select`}
        onChange={(e) => onColorLutChange(e.target.value)}
        className="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
      >
        {BUILT_IN_LUT_OPTIONS.map((lut) => (
          <option key={lut.id} value={lut.id}>
            {lut.label}
          </option>
        ))}
      </select>

      <div className="space-y-1">
        <input
          type="text"
          value={urlDraft}
          disabled={disabled}
          onChange={(e) => handleUrlInputChange(e.target.value)}
          placeholder="Optional .cube URL (https://... or /media/...)"
          data-testid={`${testIdPrefix}cube-lut-url-input`}
          aria-label="Custom .cube LUT URL"
          className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
        />
      </div>

      {hasCustomLut && (
        <div
          data-testid={`${testIdPrefix}cube-lut-pill`}
          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-300"
        >
          <span className="flex items-center gap-1.5 min-w-0 truncate">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
            <span className="truncate font-medium">
              {uploadedMeta
                ? `${uploadedMeta.label} • ${uploadedMeta.size}³ (${uploadedMeta.entryCount.toLocaleString()} pts)`
                : "Custom .cube URL active"}
            </span>
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={handleClearCustomLut}
            data-testid={`${testIdPrefix}cube-lut-clear`}
            className="shrink-0 px-1.5 py-0.5 rounded bg-slate-900/80 border border-emerald-500/30 text-[10px] text-emerald-200 hover:bg-slate-800 flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <X className="w-3 h-3" />
            <span>Clear Custom LUT</span>
          </button>
        </div>
      )}

      {lutError && (
        <div
          role="alert"
          data-testid={`${testIdPrefix}cube-lut-error`}
          className="p-2 rounded-md bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300 flex items-start gap-1.5"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
          <span>{lutError}</span>
        </div>
      )}
    </div>
  );
}
