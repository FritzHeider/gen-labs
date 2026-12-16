/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, Download, FileText, Image as ImageIcon, Loader2, Upload, X } from "lucide-react";

export interface ExportPdfModalProps {
  open: boolean;
  gridId: string | null;
  defaultProjectTitle?: string;
  defaultStudioBrand?: string;
  onClose: () => void;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function fileNameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = header.match(/filename="([^"]+)"/i);
  return match?.[1] || fallback;
}

async function readExportError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // Response is not JSON; fall back to HTTP status
  }
  return `${fallback} (HTTP ${res.status})`;
}

/**
 * Studio export modal for downloading a custom-branded multi-page PDF shot-list or
 * standalone branded 3×3 contact sheet image.
 */
export default function ExportPdfModal({
  open,
  gridId,
  defaultProjectTitle,
  defaultStudioBrand,
  onClose,
}: ExportPdfModalProps) {
  const [studioBrand, setStudioBrand] = useState(defaultStudioBrand || "GRIDFORGE STUDIO V2");
  const [projectTitle, setProjectTitle] = useState(defaultProjectTitle || "");
  const [directorName, setDirectorName] = useState("");
  const [studioLogoUrl, setStudioLogoUrl] = useState("");
  const [paperSize, setPaperSize] = useState<"LETTER" | "A4">("LETTER");
  const [includePrompts, setIncludePrompts] = useState(true);
  const [includeContactSheet, setIncludeContactSheet] = useState(true);
  const [includeComments, setIncludeComments] = useState(true);
  const [contactSheetFormat, setContactSheetFormat] = useState<"png" | "jpeg" | "webp">("png");
  const [busyMode, setBusyMode] = useState<"pdf" | "sheet" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (defaultStudioBrand) setStudioBrand(defaultStudioBrand);
    if (defaultProjectTitle) setProjectTitle(defaultProjectTitle);
  }, [open, defaultStudioBrand, defaultProjectTitle]);

  if (!open || !gridId) return null;

  const buildBrandingPayload = () => ({
    ...(studioBrand.trim() ? { studioBrand: studioBrand.trim() } : {}),
    ...(projectTitle.trim() ? { projectTitle: projectTitle.trim() } : {}),
    ...(directorName.trim() ? { directorName: directorName.trim() } : {}),
    ...(studioLogoUrl.trim() ? { studioLogoUrl: studioLogoUrl.trim() } : {}),
  });

  const handleLogoFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setStudioLogoUrl(reader.result);
      }
    };
    reader.onerror = () => {
      setError("Could not read the selected logo image file");
    };
    reader.readAsDataURL(file);
  };

  const handleDownloadPdf = async () => {
    if (busyMode) return;
    setBusyMode("pdf");
    setError(null);
    try {
      const res = await fetch(`/api/grids/${encodeURIComponent(gridId)}/export/pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...buildBrandingPayload(),
          paperSize,
          includePrompts,
          includeContactSheet,
          includeComments,
        }),
      });
      if (!res.ok) {
        setError(await readExportError(res, "Failed to generate PDF shot-list"));
        return;
      }
      const blob = await res.blob();
      const fallbackName = `gridforge_${gridId.slice(-8)}_shotlist.pdf`;
      const fileName = fileNameFromDisposition(res.headers.get("Content-Disposition"), fallbackName);
      triggerBlobDownload(blob, fileName);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to generate PDF shot-list");
    } finally {
      setBusyMode(null);
    }
  };

  const handleDownloadContactSheet = async () => {
    if (busyMode) return;
    setBusyMode("sheet");
    setError(null);
    try {
      const res = await fetch(`/api/grids/${encodeURIComponent(gridId)}/export/contact-sheet`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...buildBrandingPayload(),
          format: contactSheetFormat,
        }),
      });
      if (!res.ok) {
        setError(await readExportError(res, "Failed to render branded contact sheet"));
        return;
      }
      const blob = await res.blob();
      const ext = contactSheetFormat === "jpeg" ? "jpg" : contactSheetFormat;
      const fallbackName = `gridforge_${gridId.slice(-8)}_contact_sheet.${ext}`;
      const fileName = fileNameFromDisposition(res.headers.get("Content-Disposition"), fallbackName);
      triggerBlobDownload(blob, fileName);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to render branded contact sheet");
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Export PDF Shot-List and Branded Contact Sheet"
      data-testid="export-pdf-modal"
    >
      <div className="w-full max-w-xl rounded-xl bg-slate-900 border border-slate-700 shadow-2xl overflow-hidden text-slate-100">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800 bg-slate-950/80">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold tracking-wide">Studio PDF Shot-List &amp; Branded Contact Sheet</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busyMode !== null}
            aria-label="Close export modal"
            data-testid="export-pdf-close"
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto text-xs">
          {error && (
            <div
              role="alert"
              data-testid="export-pdf-error"
              className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/60 px-3 py-2.5 text-rose-200"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-slate-400 font-medium block">Studio Brand Name</span>
              <input
                type="text"
                value={studioBrand}
                onChange={(e) => setStudioBrand(e.target.value)}
                placeholder="GRIDFORGE STUDIO V2"
                data-testid="export-studio-brand"
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-400"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 font-medium block">Project Title</span>
              <input
                type="text"
                value={projectTitle}
                onChange={(e) => setProjectTitle(e.target.value)}
                placeholder="Master Visual Grid"
                data-testid="export-project-title"
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-400"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 font-medium block">Director Name</span>
              <input
                type="text"
                value={directorName}
                onChange={(e) => setDirectorName(e.target.value)}
                placeholder="AI Director"
                data-testid="export-director-name"
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-400"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 font-medium block">PDF Paper Size</span>
              <select
                value={paperSize}
                onChange={(e) => setPaperSize(e.target.value as "LETTER" | "A4")}
                data-testid="export-paper-size"
                className="w-full rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-400"
              >
                <option value="LETTER">US Letter (8.5 × 11 in)</option>
                <option value="A4">ISO A4 (210 × 297 mm)</option>
              </select>
            </label>
          </div>

          <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300 font-medium">Studio Logo (Optional PNG / JPEG / WebP)</span>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleLogoFileChange}
                  data-testid="export-studio-logo-file"
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-2 py-1 rounded bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3 h-3" />
                  Upload Logo
                </button>
                {studioLogoUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setStudioLogoUrl("");
                      if (fileInputRef.current) fileInputRef.current.value = "";
                    }}
                    data-testid="export-studio-logo-clear"
                    className="px-2 py-1 rounded bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <input
              type="text"
              value={studioLogoUrl}
              onChange={(e) => setStudioLogoUrl(e.target.value)}
              placeholder="https://... or /media/... or upload PNG/JPG/WebP"
              data-testid="export-studio-logo-url"
              className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono text-[11px] focus:outline-none focus:border-cyan-400"
            />

            {studioLogoUrl && (studioLogoUrl.startsWith("data:") || studioLogoUrl.startsWith("/media/")) && (
              <div className="flex items-center gap-2 pt-1">
                <img
                  src={studioLogoUrl}
                  alt="Studio logo preview"
                  data-testid="export-studio-logo-preview"
                  className="h-9 w-9 rounded object-contain bg-slate-900 border border-slate-700 p-0.5"
                />
                <span className="text-[11px] text-slate-400">Logo ready for PDF header &amp; contact sheet</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="space-y-1.5">
              <span className="text-slate-300 font-medium block">PDF Content Options</span>
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeContactSheet}
                  onChange={(e) => setIncludeContactSheet(e.target.checked)}
                  data-testid="export-include-contact-sheet"
                  className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                />
                Include Cover Contact Sheet Page
              </label>
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includePrompts}
                  onChange={(e) => setIncludePrompts(e.target.checked)}
                  data-testid="export-include-prompts"
                  className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                />
                Include Frame Generation Prompts
              </label>
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeComments}
                  onChange={(e) => setIncludeComments(e.target.checked)}
                  data-testid="export-include-comments"
                  className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                />
                Include Review Pin-Comments
              </label>
            </div>

            <label className="space-y-1">
              <span className="text-slate-300 font-medium block">Contact Sheet Image Format</span>
              <select
                value={contactSheetFormat}
                onChange={(e) => setContactSheetFormat(e.target.value as "png" | "jpeg" | "webp")}
                data-testid="export-contact-sheet-format"
                className="w-full rounded-md bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-400"
              >
                <option value="png">PNG (Lossless Branded Slate)</option>
                <option value="jpeg">JPEG (Compact High Quality)</option>
                <option value="webp">WebP (Web Optimized)</option>
              </select>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 px-5 py-3.5 border-t border-slate-800 bg-slate-950/80 text-xs">
          <button
            type="button"
            onClick={handleDownloadContactSheet}
            disabled={busyMode !== null}
            data-testid="export-contact-sheet-submit"
            className="px-3.5 py-2 rounded-md bg-slate-800 border border-slate-700 hover:bg-slate-700 text-slate-100 font-medium flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {busyMode === "sheet" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
            ) : (
              <ImageIcon className="w-3.5 h-3.5 text-cyan-400" />
            )}
            Download Branded Contact Sheet
          </button>

          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={busyMode !== null}
            data-testid="export-pdf-submit"
            className="px-3.5 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {busyMode === "pdf" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            Download PDF Shot-List
          </button>
        </div>
      </div>
    </div>
  );
}
