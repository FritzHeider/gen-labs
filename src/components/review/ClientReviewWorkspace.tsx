/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Film,
  Loader2,
  Lock,
  MapPin,
  MessageSquare,
  RotateCcw,
  Send,
  ShieldCheck,
} from "lucide-react";
import type {
  ApprovalStatus,
  FrameCommentDto,
  ReviewFrameDto,
  ReviewMetaDto,
  ReviewPayloadDto,
} from "@/lib/review/types";

export type ClientReviewInitialState =
  | { status: "ready"; initialPayload: ReviewPayloadDto }
  | { status: "password_required"; token: string; meta: ReviewMetaDto }
  | { status: "expired"; token: string }
  | { status: "not_found"; token: string };

function aspectCssFor(aspectRatio: string): string {
  switch (aspectRatio) {
    case "9:16":
      return "9 / 16";
    case "1:1":
      return "1 / 1";
    case "2.39:1":
      return "2.39 / 1";
    case "16:9":
    default:
      return "16 / 9";
  }
}

async function readClientError(res: Response, fallback: string): Promise<string> {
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

export default function ClientReviewWorkspace({
  initialState,
}: {
  initialState: ClientReviewInitialState;
}) {
  const [state, setState] = useState<ClientReviewInitialState>(initialState);
  const [reviewAccessToken, setReviewAccessToken] = useState<string | null>(null);

  // Password gate state
  const [passwordInput, setPasswordInput] = useState("");
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Review workspace state
  const [selectedFrameIndex, setSelectedFrameIndex] = useState<number>(() =>
    initialState.status === "ready" && initialState.initialPayload.frames.length > 0
      ? initialState.initialPayload.frames[0].frameIndex
      : 1
  );
  const [authorName, setAuthorName] = useState("Client Reviewer");
  const [draftPin, setDraftPin] = useState<{ posX: number; posY: number }>({ posX: 0.5, posY: 0.5 });
  const [commentBody, setCommentBody] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const payload = state.status === "ready" ? state.initialPayload : null;

  const approvalCounts = useMemo(() => {
    if (!payload) return { approved: 0, revision_needed: 0, pending: 0 };
    return payload.frames.reduce(
      (acc, frame) => {
        acc[frame.approvalStatus] += 1;
        return acc;
      },
      { approved: 0, revision_needed: 0, pending: 0 }
    );
  }, [payload]);

  if (state.status === "not_found") {
    return (
      <main
        className="min-h-screen flex items-center justify-center p-6 bg-[#090a0f] text-slate-100"
        data-testid="review-not-found"
      >
        <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-950 p-6 text-center space-y-3 shadow-2xl">
          <AlertCircle className="w-10 h-10 text-rose-400 mx-auto" />
          <h1 className="text-lg font-semibold text-white">Review Link Not Found</h1>
          <p className="text-xs text-slate-400">
            This review link may have been revoked by the studio or does not exist.
          </p>
        </div>
      </main>
    );
  }

  if (state.status === "expired") {
    return (
      <main
        className="min-h-screen flex items-center justify-center p-6 bg-[#090a0f] text-slate-100"
        data-testid="review-expired"
      >
        <div className="max-w-md w-full rounded-2xl border border-amber-500/30 bg-slate-950 p-6 text-center space-y-3 shadow-2xl">
          <Clock className="w-10 h-10 text-amber-400 mx-auto" />
          <h1 className="text-lg font-semibold text-white">Review Link Expired</h1>
          <p className="text-xs text-slate-400">
            This client review session has passed its expiration date. Ask the studio to issue a new review link.
          </p>
        </div>
      </main>
    );
  }

  if (state.status === "password_required") {
    const handleUnlock = async (event: React.FormEvent) => {
      event.preventDefault();
      if (unlockBusy || !passwordInput) return;
      setUnlockBusy(true);
      setUnlockError(null);
      try {
        const res = await fetch(`/api/review/${encodeURIComponent(state.token)}/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ password: passwordInput }),
        });
        if (!res.ok) {
          if (res.status === 410) {
            setState({ status: "expired", token: state.token });
            return;
          }
          if (res.status === 404) {
            setState({ status: "not_found", token: state.token });
            return;
          }
          throw new Error(await readClientError(res, "Incorrect review password"));
        }
        const json = (await res.json()) as {
          reviewAccessToken?: string | null;
          data: ReviewPayloadDto;
        };
        setReviewAccessToken(json.reviewAccessToken ?? null);
        setSelectedFrameIndex(json.data.frames[0]?.frameIndex ?? 1);
        setState({ status: "ready", initialPayload: json.data });
      } catch (err: unknown) {
        setUnlockError(err instanceof Error ? err.message : String(err));
      } finally {
        setUnlockBusy(false);
      }
    };

    return (
      <main
        className="min-h-screen flex items-center justify-center p-6 bg-[#090a0f] text-slate-100"
        data-testid="review-password-gate"
      >
        <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-950 p-6 space-y-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5 text-amber-400" />
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                {state.meta.studioBrand || "GridForge Studio V2"}
              </div>
              <h1 className="text-base font-semibold text-white">{state.meta.projectTitle}</h1>
            </div>
          </div>

          <p className="text-xs text-slate-400">
            This client review room is password-protected. Enter the review password provided by the studio to view the storyboard frames.
          </p>

          {unlockError && (
            <div
              role="alert"
              data-testid="review-password-error"
              className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{unlockError}</span>
            </div>
          )}

          <form onSubmit={handleUnlock} className="space-y-3">
            <label className="block space-y-1">
              <span className="text-xs text-slate-300">Review Password</span>
              <input
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="Enter password"
                autoFocus
                data-testid="review-password-input"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
              />
            </label>
            <button
              type="submit"
              disabled={unlockBusy || !passwordInput}
              data-testid="review-password-submit"
              className="w-full py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              {unlockBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              Unlock Review Room
            </button>
          </form>
        </div>
      </main>
    );
  }

  if (!payload) return null;

  const selectedFrame: ReviewFrameDto | undefined =
    payload.frames.find((frame) => frame.frameIndex === selectedFrameIndex) ?? payload.frames[0];
  const tileAspectCss = aspectCssFor(payload.grid.aspectRatio);

  const authHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (reviewAccessToken) {
      headers["x-review-token"] = reviewAccessToken;
    }
    return headers;
  };

  const handleApprovalToggle = async (frame: ReviewFrameDto, targetStatus: "approved" | "revision_needed") => {
    if (actionBusy) return;
    const nextStatus: ApprovalStatus = frame.approvalStatus === targetStatus ? "pending" : targetStatus;
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/frames/${encodeURIComponent(frame.id)}/approval`, {
        method: "PATCH",
        headers: authHeaders(),
        credentials: "same-origin",
        body: JSON.stringify({
          approvalStatus: nextStatus,
          shareToken: payload.token,
        }),
      });
      if (!res.ok) {
        throw new Error(await readClientError(res, "Failed to update frame approval"));
      }
      setState((prev) => {
        if (prev.status !== "ready") return prev;
        return {
          status: "ready",
          initialPayload: {
            ...prev.initialPayload,
            frames: prev.initialPayload.frames.map((item) =>
              item.id === frame.id ? { ...item, approvalStatus: nextStatus } : item
            ),
          },
        };
      });
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleInspectorClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!payload.allowComment) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const posX = Math.max(0, Math.min(1, Number(((event.clientX - rect.left) / rect.width).toFixed(4))));
    const posY = Math.max(0, Math.min(1, Number(((event.clientY - rect.top) / rect.height).toFixed(4))));
    setDraftPin({ posX, posY });
  };

  const handleSubmitComment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedFrame || !payload.allowComment || actionBusy || !commentBody.trim() || !authorName.trim()) {
      return;
    }
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/frames/${encodeURIComponent(selectedFrame.id)}/comments`, {
        method: "POST",
        headers: authHeaders(),
        credentials: "same-origin",
        body: JSON.stringify({
          authorName: authorName.trim(),
          posX: draftPin.posX,
          posY: draftPin.posY,
          body: commentBody.trim(),
          shareToken: payload.token,
        }),
      });
      if (!res.ok) {
        throw new Error(await readClientError(res, "Failed to submit pin-comment"));
      }
      const json = (await res.json()) as { data: FrameCommentDto };
      setCommentBody("");
      setState((prev) => {
        if (prev.status !== "ready") return prev;
        return {
          status: "ready",
          initialPayload: {
            ...prev.initialPayload,
            frames: prev.initialPayload.frames.map((item) =>
              item.id === selectedFrame.id
                ? { ...item, comments: [...item.comments, json.data] }
                : item
            ),
          },
        };
      });
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <main
      className="min-h-screen bg-[#090a0f] text-slate-100 p-4 md:p-6"
      data-testid="review-workspace"
    >
      <div className="max-w-7xl mx-auto space-y-6">
        <header className="rounded-xl border border-slate-800 bg-slate-950/90 p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-emerald-400 font-semibold uppercase tracking-wider">
              <Film className="w-4 h-4" />
              <span>{payload.studioBrand || "GridForge Studio V2"} • Client Review Room</span>
            </div>
            <h1 className="text-xl font-bold text-white">{payload.projectTitle}</h1>
            <p className="text-xs text-slate-400 max-w-3xl">{payload.grid.userPrompt}</p>
            <div className="flex items-center gap-2 flex-wrap pt-1 text-[11px] text-slate-400">
              <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono">
                {payload.grid.workflowPreset}
              </span>
              <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono">
                {payload.grid.aspectRatio}
              </span>
              <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono">
                LUT: {payload.grid.colorLut}
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                Approved: {approvalCounts.approved}/9
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300">
                Revision: {approvalCounts.revision_needed}/9
              </span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3 shrink-0">
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">Your Reviewer Name</span>
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                data-testid="review-author-input"
                className="w-full sm:w-52 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
              />
            </label>
          </div>
        </header>

        {actionError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/60 px-4 py-2.5 text-xs text-rose-200"
          >
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            <span>{actionError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* 3x3 Read-Only Review Grid */}
          <section className="xl:col-span-7 bg-slate-900/70 rounded-xl border border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                3×3 Storyboard Grid (Click any tile to inspect & pin feedback)
              </h2>
              <span className="text-[11px] text-slate-500 font-mono">Read-Only Review</span>
            </div>

            <div className="grid grid-cols-3 gap-3">
              {payload.frames.map((frame) => {
                const isSelected = selectedFrame?.frameIndex === frame.frameIndex;
                return (
                  <div
                    key={frame.id}
                    data-testid={`review-tile-${frame.frameIndex}`}
                    onClick={() => setSelectedFrameIndex(frame.frameIndex)}
                    style={{ aspectRatio: tileAspectCss }}
                    className={`relative rounded-lg overflow-hidden border bg-slate-950 cursor-pointer transition flex flex-col justify-between p-2 ${
                      isSelected
                        ? "border-emerald-400 ring-2 ring-emerald-400/40"
                        : "border-slate-800 hover:border-slate-600"
                    }`}
                  >
                    <img
                      src={frame.imageUrl}
                      alt={`Frame ${frame.frameIndex}: ${frame.shotType}`}
                      draggable={false}
                      className="absolute inset-0 w-full h-full object-cover"
                    />

                    {/* Existing spatial comment pins */}
                    {frame.comments.map((comment, idx) => (
                      <div
                        key={comment.id}
                        data-testid={`review-pin-${comment.id}`}
                        title={`${comment.authorName}: ${comment.body}`}
                        style={{
                          left: `${comment.posX * 100}%`,
                          top: `${comment.posY * 100}%`,
                        }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 z-10 w-5 h-5 rounded-full text-[9px] font-bold flex items-center justify-center border shadow pointer-events-none ${
                          comment.resolved
                            ? "bg-slate-700 border-slate-300 text-slate-200 opacity-75"
                            : "bg-emerald-500 border-white text-slate-950"
                        }`}
                      >
                        {idx + 1}
                      </div>
                    ))}

                    <div className="relative z-10 flex items-start justify-between gap-1 text-[10px]">
                      <span className="px-1.5 py-0.5 rounded bg-black/70 font-mono text-white">
                        #{frame.frameIndex}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedFrameIndex(frame.frameIndex);
                            void handleApprovalToggle(frame, "approved");
                          }}
                          data-testid={`review-approve-${frame.frameIndex}`}
                          title="Approve frame"
                          className={`px-1.5 py-0.5 rounded border flex items-center gap-0.5 cursor-pointer ${
                            frame.approvalStatus === "approved"
                              ? "bg-emerald-600 border-emerald-300 text-white"
                              : "bg-black/70 border-slate-700 text-slate-200 hover:border-emerald-400"
                          }`}
                        >
                          <CheckCircle2 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedFrameIndex(frame.frameIndex);
                            void handleApprovalToggle(frame, "revision_needed");
                          }}
                          data-testid={`review-revision-${frame.frameIndex}`}
                          title="Request revision"
                          className={`px-1.5 py-0.5 rounded border flex items-center gap-0.5 cursor-pointer ${
                            frame.approvalStatus === "revision_needed"
                              ? "bg-amber-600 border-amber-300 text-white"
                              : "bg-black/70 border-slate-700 text-slate-200 hover:border-amber-400"
                          }`}
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <div className="relative z-10 bg-black/75 rounded px-1.5 py-1 text-[10px] text-slate-200 flex items-center justify-between gap-1">
                      <span className="truncate font-medium">{frame.shotType}</span>
                      {frame.comments.length > 0 && (
                        <span className="shrink-0 flex items-center gap-0.5 text-emerald-300 font-mono">
                          <MessageSquare className="w-2.5 h-2.5" />
                          {frame.comments.length}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Interactive Inspector Stage */}
          {selectedFrame && (
            <section
              className="xl:col-span-5 rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-4"
              data-testid="review-inspector"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-[11px] font-mono text-emerald-400">
                    FRAME #{selectedFrame.frameIndex} • {selectedFrame.gridCoordinate}
                  </div>
                  <h2 className="text-base font-semibold text-white">{selectedFrame.shotType}</h2>
                  <p className="text-[11px] text-slate-400">
                    {selectedFrame.lensAndCamera} • {selectedFrame.focalLengthMm}mm • {selectedFrame.aperture}
                  </p>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[11px] font-medium border shrink-0 ${
                    selectedFrame.approvalStatus === "approved"
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : selectedFrame.approvalStatus === "revision_needed"
                        ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                        : "bg-slate-900 border-slate-700 text-slate-400"
                  }`}
                >
                  {selectedFrame.approvalStatus === "approved"
                    ? "Approved"
                    : selectedFrame.approvalStatus === "revision_needed"
                      ? "Revision Needed"
                      : "Pending Review"}
                </span>
              </div>

              {selectedFrame.directorNote && (
                <p className="text-xs text-slate-300 bg-slate-900/70 border border-slate-800 rounded-lg p-2.5">
                  <span className="text-slate-500 font-semibold">Director Note: </span>
                  {selectedFrame.directorNote}
                </p>
              )}

              <div className="space-y-1.5">
                {payload.allowComment && (
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Click on the frame to place your comment pin</span>
                    <span className="font-mono text-amber-300">
                      ({Math.round(draftPin.posX * 100)}%, {Math.round(draftPin.posY * 100)}%)
                    </span>
                  </div>
                )}
                <div
                  onClick={handleInspectorClick}
                  style={{ aspectRatio: tileAspectCss }}
                  data-testid="review-inspector-stage"
                  className={`relative w-full rounded-lg overflow-hidden border border-slate-800 bg-slate-900 select-none ${
                    payload.allowComment ? "cursor-crosshair" : ""
                  }`}
                >
                  <img
                    src={selectedFrame.imageUrl}
                    alt={`Inspector Frame ${selectedFrame.frameIndex}`}
                    draggable={false}
                    className="w-full h-full object-cover"
                  />
                  {selectedFrame.comments.map((comment, idx) => (
                    <div
                      key={comment.id}
                      data-testid={`review-inspector-pin-${comment.id}`}
                      title={`${comment.authorName}: ${comment.body}`}
                      style={{
                        left: `${comment.posX * 100}%`,
                        top: `${comment.posY * 100}%`,
                      }}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full text-[10px] font-bold flex items-center justify-center border-2 shadow-lg pointer-events-none ${
                        comment.resolved
                          ? "bg-slate-700 border-slate-300 text-slate-200 opacity-75"
                          : "bg-emerald-500 border-white text-slate-950"
                      }`}
                    >
                      {idx + 1}
                    </div>
                  ))}
                  {payload.allowComment && (
                    <div
                      data-testid="review-draft-pin"
                      style={{
                        left: `${draftPin.posX * 100}%`,
                        top: `${draftPin.posY * 100}%`,
                      }}
                      className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none text-amber-400 drop-shadow"
                    >
                      <MapPin className="w-6 h-6 fill-amber-400/30" />
                    </div>
                  )}
                </div>
              </div>

              {payload.allowComment ? (
                <form onSubmit={handleSubmitComment} className="space-y-2">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={commentBody}
                      onChange={(e) => setCommentBody(e.target.value)}
                      placeholder={`Leave pinned feedback on Frame #${selectedFrame.frameIndex}...`}
                      data-testid="review-comment-input"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={actionBusy || !commentBody.trim() || !authorName.trim()}
                      data-testid="review-comment-submit"
                      className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                      {actionBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      Pin Comment
                    </button>
                  </div>
                </form>
              ) : (
                <div
                  data-testid="review-comments-disabled"
                  className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2.5 text-xs text-slate-400"
                >
                  Comments are disabled on this review link. You can still inspect frames and toggle approval status.
                </div>
              )}

              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Frame Comments ({selectedFrame.comments.length})
                </h3>
                {selectedFrame.comments.length === 0 ? (
                  <p className="text-xs text-slate-500">No comments on this frame yet.</p>
                ) : (
                  selectedFrame.comments.map((comment, idx) => (
                    <div
                      key={comment.id}
                      className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="w-4 h-4 rounded-full bg-emerald-500 text-slate-950 font-bold text-[10px] flex items-center justify-center">
                            {idx + 1}
                          </span>
                          <span className="font-semibold text-slate-100">{comment.authorName}</span>
                        </div>
                        <span className="text-[10px] font-mono text-slate-500">
                          ({Math.round(comment.posX * 100)}%, {Math.round(comment.posY * 100)}%)
                        </span>
                      </div>
                      <p className={`text-slate-300 ${comment.resolved ? "line-through text-slate-500" : ""}`}>
                        {comment.body}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
