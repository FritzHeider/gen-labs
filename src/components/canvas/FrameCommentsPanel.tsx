/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  MessageSquare,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { ApprovalStatus, FrameCommentDto } from "@/lib/review/types";
import { studioFetch } from "@/lib/review/studio-fetch";

export interface FrameCommentsPanelProps {
  tile: {
    id: string;
    frameIndex: number;
    shotType?: string;
    imageUrl: string;
    approvalStatus: ApprovalStatus;
    comments: FrameCommentDto[];
  };
  aspectCss: string;
  onUpdated: () => void;
  onClose: () => void;
}

async function readApiError(res: Response, fallback: string): Promise<string> {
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

export default function FrameCommentsPanel({
  tile,
  aspectCss,
  onUpdated,
  onClose,
}: FrameCommentsPanelProps) {
  const [draftPin, setDraftPin] = useState<{ posX: number; posY: number }>({ posX: 0.5, posY: 0.5 });
  const [authorName, setAuthorName] = useState("Director");
  const [commentBody, setCommentBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleStageClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const posX = Math.max(0, Math.min(1, Number(((event.clientX - rect.left) / rect.width).toFixed(4))));
    const posY = Math.max(0, Math.min(1, Number(((event.clientY - rect.top) / rect.height).toFixed(4))));
    setDraftPin({ posX, posY });
  };

  const setApproval = async (approvalStatus: ApprovalStatus) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await studioFetch(`/api/frames/${encodeURIComponent(tile.id)}/approval`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalStatus }),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not update approval status"));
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
    if (busy || !commentBody.trim() || !authorName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await studioFetch(`/api/frames/${encodeURIComponent(tile.id)}/comments`, {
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
        throw new Error(await readApiError(res, "Could not post comment"));
      }
      setCommentBody("");
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleResolved = async (comment: FrameCommentDto) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await studioFetch(
        `/api/frames/${encodeURIComponent(tile.id)}/comments/${encodeURIComponent(comment.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resolved: !comment.resolved }),
        }
      );
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not update comment"));
      }
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await studioFetch(
        `/api/frames/${encodeURIComponent(tile.id)}/comments/${encodeURIComponent(commentId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not delete comment"));
      }
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="rounded-xl border border-emerald-500/30 bg-slate-950 p-4 space-y-4"
      data-testid="studio-comments-panel"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-emerald-400" />
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Slot #{tile.frameIndex} Review & Spatial Pin-Comments
            </h3>
            {tile.shotType && <p className="text-[11px] text-slate-400">{tile.shotType}</p>}
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            disabled={busy}
            onClick={() => void setApproval("pending")}
            data-testid="studio-approval-pending"
            className={`px-2.5 py-1 rounded text-[11px] border flex items-center gap-1 cursor-pointer ${
              tile.approvalStatus === "pending"
                ? "bg-slate-700 border-slate-400 text-white"
                : "bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200"
            }`}
          >
            <Clock className="w-3 h-3" />
            Pending
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void setApproval("approved")}
            data-testid="studio-approval-approved"
            className={`px-2.5 py-1 rounded text-[11px] border flex items-center gap-1 cursor-pointer ${
              tile.approvalStatus === "approved"
                ? "bg-emerald-600 border-emerald-300 text-white"
                : "bg-slate-900 border-slate-700 text-emerald-300 hover:border-emerald-500/50"
            }`}
          >
            <CheckCircle2 className="w-3 h-3" />
            Approved
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void setApproval("revision_needed")}
            data-testid="studio-approval-revision_needed"
            className={`px-2.5 py-1 rounded text-[11px] border flex items-center gap-1 cursor-pointer ${
              tile.approvalStatus === "revision_needed"
                ? "bg-amber-600 border-amber-300 text-white"
                : "bg-slate-900 border-slate-700 text-amber-300 hover:border-amber-500/50"
            }`}
          >
            <RotateCcw className="w-3 h-3" />
            Revision Needed
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close frame comments panel"
            className="ml-2 p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="text-[11px] text-slate-400 flex items-center justify-between">
            <span>Click anywhere on the frame to place a comment pin</span>
            <span className="font-mono text-slate-300">
              Pin ({Math.round(draftPin.posX * 100)}%, {Math.round(draftPin.posY * 100)}%)
            </span>
          </div>
          <div
            onClick={handleStageClick}
            style={{ aspectRatio: aspectCss }}
            data-testid="studio-comment-stage"
            className="relative w-full rounded-lg overflow-hidden border border-slate-800 bg-slate-900 cursor-crosshair select-none"
          >
            <img
              src={tile.imageUrl}
              alt={`Slot ${tile.frameIndex} review canvas`}
              draggable={false}
              className="w-full h-full object-cover"
            />
            {tile.comments.map((comment, idx) => (
              <div
                key={comment.id}
                data-testid={`studio-pin-${comment.id}`}
                title={`${comment.authorName}: ${comment.body}`}
                style={{
                  left: `${comment.posX * 100}%`,
                  top: `${comment.posY * 100}%`,
                }}
                className={`absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-[10px] font-bold flex items-center justify-center border-2 shadow-lg pointer-events-none ${
                  comment.resolved
                    ? "bg-slate-700 border-slate-400 text-slate-200 opacity-75"
                    : "bg-emerald-500 border-white text-slate-950"
                }`}
              >
                {idx + 1}
              </div>
            ))}
            <div
              data-testid="studio-draft-pin"
              style={{
                left: `${draftPin.posX * 100}%`,
                top: `${draftPin.posY * 100}%`,
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none text-amber-400 drop-shadow"
            >
              <MapPin className="w-6 h-6 fill-amber-400/30" />
            </div>
          </div>
        </div>

        <div className="space-y-3 flex flex-col">
          <form onSubmit={submitComment} className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/50 p-3">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                placeholder="Author name"
                data-testid="studio-comment-author"
                className="w-40 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
              <span className="text-[10px] text-slate-500 font-mono">
                x={draftPin.posX.toFixed(2)} y={draftPin.posY.toFixed(2)}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="Add a spatial pin-comment..."
                data-testid="studio-comment-body"
                className="flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy || !commentBody.trim() || !authorName.trim()}
                data-testid="studio-comment-submit"
                className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1 disabled:opacity-40 cursor-pointer"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Pin
              </button>
            </div>
          </form>

          <div className="flex-1 space-y-2 max-h-72 overflow-y-auto pr-1">
            {tile.comments.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                No pin-comments on this tile yet.
              </div>
            ) : (
              tile.comments.map((comment, idx) => (
                <div
                  key={comment.id}
                  data-testid={`studio-comment-item-${comment.id}`}
                  className={`rounded-lg border p-2.5 space-y-1.5 text-xs ${
                    comment.resolved
                      ? "border-slate-800 bg-slate-900/30 opacity-75"
                      : "border-slate-700 bg-slate-900/80"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${
                          comment.resolved
                            ? "bg-slate-700 text-slate-300"
                            : "bg-emerald-500 text-slate-950"
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <span className="font-semibold text-slate-100 truncate">{comment.authorName}</span>
                      <span className="text-[10px] font-mono text-slate-500">
                        ({Math.round(comment.posX * 100)}%, {Math.round(comment.posY * 100)}%)
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void toggleResolved(comment)}
                        data-testid={`studio-comment-resolve-${comment.id}`}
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
                        onClick={() => void handleDeleteComment(comment.id)}
                        data-testid={`studio-comment-delete-${comment.id}`}
                        title="Delete comment"
                        className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className={`text-slate-300 ${comment.resolved ? "line-through text-slate-500" : ""}`}>
                    {comment.body}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
