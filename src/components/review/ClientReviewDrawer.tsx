/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Filter,
  Link2,
  Loader2,
  MapPin,
  MessageSquare,
  PanelRight,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { ApprovalStatus, FrameCommentDto } from "@/lib/review/types";
import { studioFetch } from "@/lib/review/studio-fetch";
import {
  clampNormalizedCoord,
  collectGridComments,
  computeGridReviewSummary,
  type ReviewFilterMode,
} from "@/lib/review/review-summary";

export interface ClientReviewDrawerSlot {
  id: string;
  frameIndex: number;
  shotType?: string;
  imageUrl: string;
  approvalStatus: ApprovalStatus;
  comments: FrameCommentDto[];
}

export interface ClientReviewDrawerProps {
  open: boolean;
  gridId: string | null;
  slots: ClientReviewDrawerSlot[];
  aspectCss: string;
  activeFrameId: string | null;
  initialDraftPin?: { posX: number; posY: number } | null;
  highlightedCommentId?: string | null;
  onSelectFrame: (frameId: string) => void;
  onUpdated: () => void;
  onOpenShareModal: () => void;
  onClose: () => void;
}

const FILTER_TABS: Array<{ id: ReviewFilterMode; label: string }> = [
  { id: "all", label: "All Pins" },
  { id: "unresolved", label: "Unresolved" },
  { id: "revision_needed", label: "Revision" },
  { id: "approved", label: "Approved" },
  { id: "pending", label: "Pending" },
];

async function readDrawerError(res: Response, fallback: string): Promise<string> {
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

export default function ClientReviewDrawer({
  open,
  gridId,
  slots,
  aspectCss,
  activeFrameId,
  initialDraftPin = null,
  highlightedCommentId = null,
  onSelectFrame,
  onUpdated,
  onOpenShareModal,
  onClose,
}: ClientReviewDrawerProps) {
  const [filter, setFilter] = useState<ReviewFilterMode>("all");
  const [draftPin, setDraftPin] = useState<{ posX: number; posY: number }>({ posX: 0.5, posY: 0.5 });
  const [authorName, setAuthorName] = useState("Director");
  const [commentBody, setCommentBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focusedCommentId, setFocusedCommentId] = useState<string | null>(highlightedCommentId);

  useEffect(() => {
    if (!open) return;
    if (initialDraftPin) {
      setDraftPin({
        posX: clampNormalizedCoord(initialDraftPin.posX),
        posY: clampNormalizedCoord(initialDraftPin.posY),
      });
    } else {
      setDraftPin({ posX: 0.5, posY: 0.5 });
    }
  }, [open, activeFrameId, initialDraftPin]);

  useEffect(() => {
    setFocusedCommentId(highlightedCommentId);
  }, [highlightedCommentId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const summary = useMemo(() => computeGridReviewSummary(slots), [slots]);
  const feedItems = useMemo(() => collectGridComments(slots, filter), [slots, filter]);

  if (!open || !gridId) return null;

  const activeSlot =
    slots.find((slot) => slot.id === activeFrameId) ?? slots[0];

  const handleStageClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const posX = clampNormalizedCoord((event.clientX - rect.left) / rect.width);
    const posY = clampNormalizedCoord((event.clientY - rect.top) / rect.height);
    setDraftPin({ posX, posY });
  };

  const setApproval = async (frameId: string, approvalStatus: ApprovalStatus) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await studioFetch(`/api/frames/${encodeURIComponent(frameId)}/approval`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalStatus }),
      });
      if (!res.ok) {
        throw new Error(await readDrawerError(res, "Could not update approval status"));
      }
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submitComment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeSlot || busy || !commentBody.trim() || !authorName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await studioFetch(`/api/frames/${encodeURIComponent(activeSlot.id)}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authorName: authorName.trim(),
          posX: draftPin.posX,
          posY: draftPin.posY,
          body: commentBody.trim(),
        }),
      });
      if (!res.ok) {
        throw new Error(await readDrawerError(res, "Could not post comment"));
      }
      const json = (await res.json().catch(() => null)) as { data?: { id?: string } } | null;
      if (json?.data?.id) {
        setFocusedCommentId(json.data.id);
      }
      setCommentBody("");
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleResolved = async (frameId: string, comment: FrameCommentDto) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await studioFetch(
        `/api/frames/${encodeURIComponent(frameId)}/comments/${encodeURIComponent(comment.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resolved: !comment.resolved }),
        }
      );
      if (!res.ok) {
        throw new Error(await readDrawerError(res, "Could not update comment"));
      }
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const deleteComment = async (frameId: string, commentId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await studioFetch(
        `/api/frames/${encodeURIComponent(frameId)}/comments/${encodeURIComponent(commentId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        throw new Error(await readDrawerError(res, "Could not delete comment"));
      }
      if (focusedCommentId === commentId) {
        setFocusedCommentId(null);
      }
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[55] flex justify-end">
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-xs"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Client Review Drawer"
        data-testid="client-review-drawer"
        className="relative z-10 w-full max-w-2xl h-full bg-slate-950 border-l border-slate-800 text-slate-100 shadow-2xl flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-800 bg-slate-900/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <PanelRight className="w-4 h-4 text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-white truncate">
                Client Review &amp; Spatial Pin-Comments
              </h2>
              <p className="text-[11px] text-slate-400 font-mono">
                Grid #{gridId.slice(-8)} • {summary.totalFrames} frames
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenShareModal}
              data-testid="review-drawer-share-btn"
              className="px-2.5 py-1.5 rounded-md bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5" />
              Share Links
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close review drawer"
              data-testid="review-drawer-close"
              className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Summary Bar */}
        <div
          data-testid="review-drawer-summary"
          className="grid grid-cols-4 gap-2 px-5 py-3 border-b border-slate-800/80 bg-slate-900/40 text-center text-xs"
        >
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 py-1.5 px-2">
            <div className="font-mono font-bold text-emerald-300">{summary.approvedCount}</div>
            <div className="text-[10px] text-emerald-200/80">Approved</div>
          </div>
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 py-1.5 px-2">
            <div className="font-mono font-bold text-amber-300">{summary.revisionNeededCount}</div>
            <div className="text-[10px] text-amber-200/80">Revision</div>
          </div>
          <div className="rounded-md border border-slate-700 bg-slate-900 py-1.5 px-2">
            <div className="font-mono font-bold text-slate-200">{summary.pendingCount}</div>
            <div className="text-[10px] text-slate-400">Pending</div>
          </div>
          <div className="rounded-md border border-indigo-500/30 bg-indigo-500/10 py-1.5 px-2">
            <div className="font-mono font-bold text-indigo-300">{summary.unresolvedComments}</div>
            <div className="text-[10px] text-indigo-200/80">Unresolved Pins</div>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-md border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {/* 1-9 Slot Switcher */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Select Frame (1–9)
            </div>
            <div className="grid grid-cols-9 gap-1.5">
              {slots.map((slot) => {
                const isActive = activeSlot?.id === slot.id;
                const openCount = slot.comments.filter((c) => !c.resolved).length;
                return (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() => {
                      setFocusedCommentId(null);
                      onSelectFrame(slot.id);
                    }}
                    data-testid={`review-drawer-slot-${slot.frameIndex}`}
                    aria-pressed={isActive}
                    className={`rounded-md border px-1.5 py-1.5 text-center transition cursor-pointer ${
                      isActive
                        ? "border-emerald-400 bg-emerald-500/20 text-white"
                        : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-center gap-1 text-[11px] font-mono font-semibold">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          slot.approvalStatus === "approved"
                            ? "bg-emerald-400"
                            : slot.approvalStatus === "revision_needed"
                              ? "bg-amber-400"
                              : "bg-slate-500"
                        }`}
                      />
                      #{slot.frameIndex}
                    </div>
                    {openCount > 0 && (
                      <div className="text-[9px] font-mono text-emerald-300 mt-0.5">
                        {openCount} pin{openCount === 1 ? "" : "s"}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active Frame Stage + Approval + Composer */}
          {activeSlot && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h3 className="text-xs font-semibold text-white">
                    Slot #{activeSlot.frameIndex}
                    {activeSlot.shotType ? ` — ${activeSlot.shotType}` : ""}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Click the stage to adjust pin coordinates ({Math.round(draftPin.posX * 100)}%,{" "}
                    {Math.round(draftPin.posY * 100)}%)
                  </p>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void setApproval(activeSlot.id, "pending")}
                    data-testid="review-drawer-approval-pending"
                    className={`px-2 py-1 rounded text-[11px] border flex items-center gap-1 cursor-pointer ${
                      activeSlot.approvalStatus === "pending"
                        ? "bg-slate-700 border-slate-400 text-white"
                        : "bg-slate-950 border-slate-700 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Clock className="w-3 h-3" />
                    Pending
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void setApproval(activeSlot.id, "approved")}
                    data-testid="review-drawer-approval-approved"
                    className={`px-2 py-1 rounded text-[11px] border flex items-center gap-1 cursor-pointer ${
                      activeSlot.approvalStatus === "approved"
                        ? "bg-emerald-600 border-emerald-300 text-white"
                        : "bg-slate-950 border-slate-700 text-emerald-300 hover:border-emerald-500/50"
                    }`}
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    Approved
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void setApproval(activeSlot.id, "revision_needed")}
                    data-testid="review-drawer-approval-revision_needed"
                    className={`px-2 py-1 rounded text-[11px] border flex items-center gap-1 cursor-pointer ${
                      activeSlot.approvalStatus === "revision_needed"
                        ? "bg-amber-600 border-amber-300 text-white"
                        : "bg-slate-950 border-slate-700 text-amber-300 hover:border-amber-500/50"
                    }`}
                  >
                    <RotateCcw className="w-3 h-3" />
                    Revision Needed
                  </button>
                </div>
              </div>

              <div
                onClick={handleStageClick}
                style={{ aspectRatio: aspectCss }}
                data-testid="review-drawer-stage"
                className="relative w-full rounded-lg overflow-hidden border border-slate-800 bg-black cursor-crosshair select-none"
              >
                <img
                  src={activeSlot.imageUrl}
                  alt={`Slot ${activeSlot.frameIndex} review stage`}
                  draggable={false}
                  className="w-full h-full object-cover"
                />
                {activeSlot.comments.map((comment, idx) => (
                  <button
                    key={comment.id}
                    type="button"
                    data-testid={`review-drawer-pin-${comment.id}`}
                    title={`${comment.authorName}: ${comment.body}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setFocusedCommentId(comment.id);
                    }}
                    style={{
                      left: `${comment.posX * 100}%`,
                      top: `${comment.posY * 100}%`,
                    }}
                    className={`absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-[10px] font-bold flex items-center justify-center border-2 shadow-lg cursor-pointer ${
                      comment.resolved
                        ? "bg-slate-700 border-slate-400 text-slate-200 opacity-75"
                        : "bg-emerald-500 border-white text-slate-950"
                    } ${focusedCommentId === comment.id ? "ring-2 ring-amber-400 scale-110" : ""}`}
                  >
                    {idx + 1}
                  </button>
                ))}
                <div
                  data-testid="review-drawer-draft-pin"
                  style={{
                    left: `${draftPin.posX * 100}%`,
                    top: `${draftPin.posY * 100}%`,
                  }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none text-amber-400 drop-shadow"
                >
                  <MapPin className="w-6 h-6 fill-amber-400/30" />
                </div>
              </div>

              <form onSubmit={submitComment} className="space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={authorName}
                    onChange={(e) => setAuthorName(e.target.value)}
                    placeholder="Author name"
                    data-testid="review-drawer-author"
                    className="w-40 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <span className="text-[11px] font-mono text-slate-400">
                    x={draftPin.posX.toFixed(2)} y={draftPin.posY.toFixed(2)}
                  </span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value)}
                    placeholder={`Drop pin-comment on slot #${activeSlot.frameIndex}...`}
                    data-testid="review-drawer-body"
                    className="flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busy || !commentBody.trim() || !authorName.trim()}
                    data-testid="review-drawer-submit"
                    className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    Add Pin
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Grid-Wide Filterable Comment Feed */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-emerald-400" />
                Grid Review Feed ({feedItems.length})
              </h3>
              <div className="flex flex-wrap gap-1" role="group" aria-label="Filter review feed">
                {FILTER_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`review-filter-${tab.id}`}
                    aria-pressed={filter === tab.id}
                    onClick={() => setFilter(tab.id)}
                    className={`px-2 py-1 rounded text-[11px] border cursor-pointer ${
                      filter === tab.id
                        ? "bg-emerald-600 border-emerald-400 text-white font-medium"
                        : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div data-testid="review-drawer-feed" className="space-y-2">
              {feedItems.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500 flex flex-col items-center gap-1.5">
                  <MessageSquare className="w-4 h-4 text-slate-600" />
                  <span>No pin-comments match this filter.</span>
                </div>
              ) : (
                feedItems.map((item) => {
                  const { comment } = item;
                  const isFocused = focusedCommentId === comment.id;
                  return (
                    <div
                      key={comment.id}
                      data-testid={`review-drawer-comment-${comment.id}`}
                      className={`rounded-lg border p-3 space-y-1.5 text-xs ${
                        isFocused
                          ? "border-amber-400 bg-amber-500/10"
                          : comment.resolved
                            ? "border-slate-800 bg-slate-900/30 opacity-75"
                            : "border-slate-700 bg-slate-900/80"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              setFocusedCommentId(comment.id);
                              onSelectFrame(item.frameId);
                            }}
                            className="px-1.5 py-0.5 rounded bg-indigo-500/20 border border-indigo-500/40 text-indigo-300 font-mono text-[10px] hover:bg-indigo-500/30 cursor-pointer"
                          >
                            Slot #{item.frameIndex}
                          </button>
                          <span className="font-semibold text-slate-100 truncate">
                            {comment.authorName}
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            ({Math.round(comment.posX * 100)}%, {Math.round(comment.posY * 100)}%)
                          </span>
                          {item.approvalStatus !== "pending" && (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] uppercase font-semibold ${
                                item.approvalStatus === "approved"
                                  ? "bg-emerald-500/20 text-emerald-300"
                                  : "bg-amber-500/20 text-amber-300"
                              }`}
                            >
                              {item.approvalStatus === "approved" ? "Approved" : "Revision"}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void toggleResolved(item.frameId, comment)}
                            data-testid={`review-drawer-resolve-${comment.id}`}
                            className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                              comment.resolved
                                ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700"
                                : "bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20"
                            }`}
                          >
                            {comment.resolved ? "Reopen" : "Resolve"}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void deleteComment(item.frameId, comment.id)}
                            data-testid={`review-drawer-delete-${comment.id}`}
                            title="Delete comment"
                            className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <p
                        className={`text-slate-300 ${
                          comment.resolved ? "line-through text-slate-500" : ""
                        }`}
                      >
                        {comment.body}
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
