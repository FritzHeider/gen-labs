"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertCircle,
  BarChart3,
  CheckCircle2,
  Clock,
  Coins,
  Cpu,
  Gauge,
  Layers,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import type { GridTelemetryDto, ProjectTelemetryDto } from "@/lib/telemetry/types";

interface TelemetryDashboardModalProps {
  open: boolean;
  projectId: string | null;
  activeGridId: string | null;
  refreshKey?: number;
  onClose: () => void;
}

interface GridFilterOption {
  gridId: string;
  userPrompt: string;
  aspectRatio: string;
}

function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd === 0) return "$0.0000";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

function formatCredits(credits: number): string {
  return `${credits.toFixed(2)} cr`;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export default function TelemetryDashboardModal({
  open,
  projectId,
  activeGridId,
  refreshKey = 0,
  onClose,
}: TelemetryDashboardModalProps) {
  const [selectedGridFilter, setSelectedGridFilter] = useState<string>("all");
  const [telemetry, setTelemetry] = useState<ProjectTelemetryDto | null>(null);
  const [gridOptions, setGridOptions] = useState<GridFilterOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchTelemetry = useCallback(
    async (targetProjectId: string, gridFilter: string) => {
      setLoading(true);
      setErrorMessage(null);
      try {
        const params = new URLSearchParams({ limit: "25" });
        if (gridFilter !== "all") {
          params.set("gridId", gridFilter);
        }
        const res = await fetch(`/api/projects/${encodeURIComponent(targetProjectId)}/telemetry?${params.toString()}`);
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(json?.error || `Failed to load telemetry (HTTP ${res.status})`);
        }
        const data = json?.data as ProjectTelemetryDto;
        setTelemetry(data);
        if (gridFilter === "all") {
          setGridOptions(
            data.grids.map((g) => ({
              gridId: g.gridId,
              userPrompt: g.userPrompt,
              aspectRatio: g.aspectRatio,
            }))
          );
        } else {
          setGridOptions((prev) => {
            const known = new Set(prev.map((item) => item.gridId));
            const additions = data.grids
              .filter((g) => !known.has(g.gridId))
              .map((g) => ({
                gridId: g.gridId,
                userPrompt: g.userPrompt,
                aspectRatio: g.aspectRatio,
              }));
            return additions.length > 0 ? [...additions, ...prev] : prev;
          });
        }
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to fetch project telemetry");
      } finally {
        setLoading(false);
      }
    },
    []
  );

  // Reset filter when modal opens or project changes
  useEffect(() => {
    if (!open) return;
    setSelectedGridFilter("all");
  }, [open, projectId]);

  // Fetch telemetry when open, projectId, filter, or refreshKey changes
  useEffect(() => {
    if (!open || !projectId) return;
    void fetchTelemetry(projectId, selectedGridFilter);
  }, [open, projectId, selectedGridFilter, refreshKey, fetchTelemetry]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const summary = telemetry?.summary;
  const resolution = telemetry?.resolutionBreakdown;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="telemetry-dashboard-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Cost & Generation Telemetry Dashboard"
        className="w-full max-w-6xl max-h-[90vh] bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-slate-100"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-900/90">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center">
              <BarChart3 className="w-5 h-5 text-indigo-400" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">
                Cost &amp; Generation Telemetry
              </h2>
              <p className="text-xs text-slate-400">
                {telemetry?.project.title
                  ? `${telemetry.project.title} • 1 USD = ${telemetry.creditsRate.creditsPerUsd} Compute Credits`
                  : "Per-project and per-grid AI compute credits, provider latency, and resolution breakdown"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <select
              data-testid="telemetry-grid-filter"
              aria-label="Filter telemetry by grid"
              value={selectedGridFilter}
              onChange={(e) => setSelectedGridFilter(e.target.value)}
              disabled={!projectId || loading}
              className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 max-w-[240px]"
            >
              <option value="all">All Project Grids</option>
              {activeGridId && !gridOptions.some((g) => g.gridId === activeGridId) && (
                <option value={activeGridId}>Active Grid (#{activeGridId.slice(-8)})</option>
              )}
              {gridOptions.map((g) => (
                <option key={g.gridId} value={g.gridId}>
                  {g.gridId === activeGridId ? "★ " : ""}#{g.gridId.slice(-6)} — {g.userPrompt.slice(0, 32)}
                </option>
              ))}
            </select>

            <button
              type="button"
              data-testid="telemetry-refresh"
              onClick={() => projectId && void fetchTelemetry(projectId, selectedGridFilter)}
              disabled={!projectId || loading}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              data-testid="telemetry-close"
              onClick={onClose}
              aria-label="Close telemetry dashboard"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {!projectId && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-6 text-center text-sm text-slate-400">
              Initializing studio project…
            </div>
          )}

          {errorMessage && (
            <div
              data-testid="telemetry-error"
              className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 flex items-center justify-between gap-3 text-sm text-rose-200"
            >
              <div className="flex items-center gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{errorMessage}</span>
              </div>
              {projectId && (
                <button
                  type="button"
                  onClick={() => void fetchTelemetry(projectId, selectedGridFilter)}
                  className="px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-xs font-medium text-rose-100 cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {loading && !telemetry && (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400 text-sm">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
              <span>Loading telemetry metrics…</span>
            </div>
          )}

          {telemetry && summary && resolution && (
            <>
              {/* 4 KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div
                  data-testid="telemetry-total-credits"
                  className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Compute Credits</span>
                    <Coins className="w-4 h-4 text-amber-400" />
                  </div>
                  <div className="text-2xl font-bold text-white">
                    {formatCredits(summary.totalCredits)}
                  </div>
                  <div className="text-xs text-slate-400 flex items-center justify-between">
                    <span>{formatUsd(summary.totalEstimatedUsd)} est. USD</span>
                    {summary.projectLevelCalls > 0 && (
                      <span title="Project-level calls without a gridId">
                        {formatCredits(summary.projectLevelCredits)} project
                      </span>
                    )}
                  </div>
                </div>

                <div
                  data-testid="telemetry-total-calls"
                  className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>AI Provider Calls</span>
                    <Activity className="w-4 h-4 text-emerald-400" />
                  </div>
                  <div className="text-2xl font-bold text-white">{summary.totalCalls}</div>
                  <div className="text-xs text-slate-400 flex items-center justify-between">
                    <span>
                      {summary.successfulCalls} ok • {summary.failedCalls} failed
                    </span>
                    <span className="text-emerald-400 font-medium">
                      {summary.successRate}% success
                    </span>
                  </div>
                </div>

                <div
                  data-testid="telemetry-latency"
                  className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Provider Latency</span>
                    <Gauge className="w-4 h-4 text-sky-400" />
                  </div>
                  <div className="text-2xl font-bold text-white">
                    {summary.avgLatencyMs} ms
                  </div>
                  <div className="text-xs text-slate-400 flex items-center justify-between">
                    <span>p95: {summary.p95LatencyMs} ms</span>
                    <span>
                      {summary.minLatencyMs}–{summary.maxLatencyMs} ms
                    </span>
                  </div>
                </div>

                <div
                  data-testid="telemetry-outputs"
                  className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Media Outputs</span>
                    <Layers className="w-4 h-4 text-indigo-400" />
                  </div>
                  <div className="text-2xl font-bold text-white">
                    {resolution.tiles.totalRenderedTiles} / {resolution.tiles.totalPlannedTiles} tiles
                  </div>
                  <div className="text-xs text-slate-400">
                    {resolution.upscales.totalUpscaledAssets} upscales •{" "}
                    {resolution.derived.depthMapsCount} depth •{" "}
                    {resolution.derived.cutoutsCount} cutouts
                  </div>
                </div>
              </div>

              {/* Provider & Operation Breakdowns */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div
                  data-testid="telemetry-provider-breakdown"
                  className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                      <Cpu className="w-3.5 h-3.5 text-indigo-400" />
                      Provider Latency &amp; Cost
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      {telemetry.byProvider.length} providers
                    </span>
                  </div>
                  {telemetry.byProvider.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4 text-center">
                      No provider usage recorded yet.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-left text-slate-400 border-b border-slate-800">
                            <th className="pb-2 font-medium">Provider</th>
                            <th className="pb-2 font-medium text-right">Calls</th>
                            <th className="pb-2 font-medium text-right">Avg / P95</th>
                            <th className="pb-2 font-medium text-right">Credits</th>
                            <th className="pb-2 font-medium text-right">USD</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {telemetry.byProvider.map((item) => (
                            <tr key={item.provider}>
                              <td className="py-2 font-medium text-slate-200 uppercase">
                                {item.provider}
                                <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                                  ({item.successRate}%)
                                </span>
                              </td>
                              <td className="py-2 text-right text-slate-300">
                                {item.calls}
                                {item.failedCalls > 0 && (
                                  <span className="text-rose-400 ml-1">({item.failedCalls} err)</span>
                                )}
                              </td>
                              <td className="py-2 text-right text-slate-300">
                                {item.avgLatencyMs} / {item.p95LatencyMs} ms
                              </td>
                              <td className="py-2 text-right font-medium text-amber-300">
                                {formatCredits(item.credits)}
                              </td>
                              <td className="py-2 text-right text-slate-400">
                                {formatUsd(item.estimatedUsd)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div
                  data-testid="telemetry-operation-breakdown"
                  className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                      <Activity className="w-3.5 h-3.5 text-emerald-400" />
                      Operation Breakdown
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      {telemetry.byOperation.length} operations
                    </span>
                  </div>
                  {telemetry.byOperation.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4 text-center">
                      No operations recorded yet.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-left text-slate-400 border-b border-slate-800">
                            <th className="pb-2 font-medium">Operation</th>
                            <th className="pb-2 font-medium text-right">Calls</th>
                            <th className="pb-2 font-medium text-right">Avg / P95</th>
                            <th className="pb-2 font-medium text-right">Credits</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {telemetry.byOperation.map((item) => (
                            <tr key={item.operation}>
                              <td className="py-2 text-slate-200">{item.label}</td>
                              <td className="py-2 text-right text-slate-300">{item.calls}</td>
                              <td className="py-2 text-right text-slate-300">
                                {item.avgLatencyMs} / {item.p95LatencyMs} ms
                              </td>
                              <td className="py-2 text-right font-medium text-amber-300">
                                {formatCredits(item.credits)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              {/* Resolution & Output Breakdown */}
              <div
                data-testid="telemetry-resolution-breakdown"
                className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-3"
              >
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Resolution &amp; Output Tier Breakdown
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                  <div className="rounded-lg bg-slate-900/70 border border-slate-800/80 p-3 space-y-2">
                    <div className="font-medium text-slate-300">Base Tile Resolutions</div>
                    {resolution.tiles.byDimensions.length === 0 ? (
                      <p className="text-slate-500">No rendered tiles yet.</p>
                    ) : (
                      <ul className="space-y-1">
                        {resolution.tiles.byDimensions.map((dim) => (
                          <li
                            key={`${dim.dimensions}-${dim.aspectRatio}`}
                            className="flex items-center justify-between text-slate-300"
                          >
                            <span>
                              {dim.dimensions}{" "}
                              <span className="text-slate-500">({dim.aspectRatio})</span>
                            </span>
                            <span className="font-medium text-white">{dim.count} tiles</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="rounded-lg bg-slate-900/70 border border-slate-800/80 p-3 space-y-2">
                    <div className="font-medium text-slate-300">Upscaled Tiers &amp; Formats</div>
                    <div className="grid grid-cols-3 gap-2">
                      {(["1K", "2K", "4K"] as const).map((tier) => (
                        <div
                          key={tier}
                          className="rounded bg-slate-950 border border-slate-800 p-2 text-center"
                        >
                          <div className="text-[11px] text-slate-400">{tier}</div>
                          <div className="text-sm font-semibold text-white">
                            {resolution.upscales.byTier[tier].count}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {resolution.upscales.byTier[tier].faceEnhancedCount} face
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                      <span>PNG: {resolution.upscales.byFormat.png}</span>
                      <span>JPG: {resolution.upscales.byFormat.jpg}</span>
                      <span>WebP: {resolution.upscales.byFormat.webp}</span>
                    </div>
                  </div>

                  <div className="rounded-lg bg-slate-900/70 border border-slate-800/80 p-3 space-y-2">
                    <div className="font-medium text-slate-300">Derived &amp; Video Assets</div>
                    <div className="grid grid-cols-2 gap-2 text-slate-300">
                      <div className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5">
                        <span>Depth Maps</span>
                        <span className="font-semibold text-white">
                          {resolution.derived.depthMapsCount}
                        </span>
                      </div>
                      <div className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5">
                        <span>Cutouts</span>
                        <span className="font-semibold text-white">
                          {resolution.derived.cutoutsCount}
                        </span>
                      </div>
                      <div className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5">
                        <span>Transitions</span>
                        <span className="font-semibold text-white">
                          {resolution.derived.videoTransitionsCount}
                        </span>
                      </div>
                      <div className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5">
                        <span>Sequences</span>
                        <span className="font-semibold text-white">
                          {resolution.derived.videoSequencesCount}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Per-Grid Cost & Latency Table */}
              <div
                data-testid="telemetry-per-grid-table"
                className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Per-Grid Cost, Latency &amp; Resolution
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    {telemetry.grids.length} grids
                  </span>
                </div>
                {telemetry.grids.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    No grids generated in this project yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-slate-400 border-b border-slate-800">
                          <th className="pb-2 font-medium">Grid</th>
                          <th className="pb-2 font-medium">Preset / Ratio</th>
                          <th className="pb-2 font-medium text-right">Tiles</th>
                          <th className="pb-2 font-medium text-right">Upscales</th>
                          <th className="pb-2 font-medium text-right">Calls</th>
                          <th className="pb-2 font-medium text-right">Avg / P95</th>
                          <th className="pb-2 font-medium text-right">Credits</th>
                          <th className="pb-2 font-medium text-right">USD</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {telemetry.grids.map((grid: GridTelemetryDto) => (
                          <tr
                            key={grid.gridId}
                            data-testid={`telemetry-grid-row-${grid.gridId}`}
                            className={
                              grid.gridId === activeGridId ? "bg-indigo-500/5" : undefined
                            }
                          >
                            <td className="py-2.5 pr-3">
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedGridFilter((prev) =>
                                    prev === grid.gridId ? "all" : grid.gridId
                                  )
                                }
                                className="text-left hover:text-indigo-300 cursor-pointer transition"
                              >
                                <div className="font-medium text-slate-200 truncate max-w-[230px]">
                                  {grid.userPrompt}
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  #{grid.gridId.slice(-8)} • {grid.status}
                                </div>
                              </button>
                            </td>
                            <td className="py-2.5 text-slate-300">
                              <div>{grid.workflowPreset}</div>
                              <div className="text-[10px] text-slate-500">{grid.aspectRatio}</div>
                            </td>
                            <td className="py-2.5 text-right text-slate-300">
                              {grid.renderedTiles}/{grid.totalFrames}
                            </td>
                            <td className="py-2.5 text-right text-slate-300">
                              {grid.upscaledCount > 0 ? (
                                <span>
                                  {grid.upscaledCount}{" "}
                                  <span className="text-[10px] text-slate-500">
                                    (4K:{grid.resolutionBreakdown.upscalesByTier["4K"]})
                                  </span>
                                </span>
                              ) : (
                                "0"
                              )}
                            </td>
                            <td className="py-2.5 text-right text-slate-300">{grid.totalCalls}</td>
                            <td className="py-2.5 text-right text-slate-300">
                              {grid.avgLatencyMs} / {grid.p95LatencyMs} ms
                            </td>
                            <td className="py-2.5 text-right font-medium text-amber-300">
                              {formatCredits(grid.credits)}
                            </td>
                            <td className="py-2.5 text-right text-slate-400">
                              {formatUsd(grid.estimatedUsd)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Recent Telemetry Events */}
              <div
                data-testid="telemetry-recent-logs"
                className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    Recent Telemetry Events
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    Latest {telemetry.recentLogs.length} events
                  </span>
                </div>
                {telemetry.recentLogs.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    No usage events logged yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-slate-400 border-b border-slate-800">
                          <th className="pb-2 font-medium">Time</th>
                          <th className="pb-2 font-medium">Operation</th>
                          <th className="pb-2 font-medium">Provider</th>
                          <th className="pb-2 font-medium">Scope</th>
                          <th className="pb-2 font-medium text-right">Latency</th>
                          <th className="pb-2 font-medium text-right">Credits</th>
                          <th className="pb-2 font-medium text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {telemetry.recentLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="py-1.5 text-slate-400 whitespace-nowrap">
                              {formatTimestamp(log.createdAt)}
                            </td>
                            <td className="py-1.5 text-slate-200">{log.operationLabel}</td>
                            <td className="py-1.5 text-slate-300 uppercase">{log.provider}</td>
                            <td className="py-1.5 text-slate-400">
                              {log.gridId ? `#${log.gridId.slice(-6)}` : "project"}
                            </td>
                            <td className="py-1.5 text-right text-slate-300">
                              {log.latencyMs} ms
                            </td>
                            <td className="py-1.5 text-right text-amber-300">
                              {formatCredits(log.credits)}
                            </td>
                            <td className="py-1.5 text-right">
                              {log.success ? (
                                <span className="inline-flex items-center gap-1 text-emerald-400">
                                  <CheckCircle2 className="w-3 h-3" />
                                  OK
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-rose-400">
                                  <AlertCircle className="w-3 h-3" />
                                  Fail
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
