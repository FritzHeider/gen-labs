/**
 * Client- & Node-safe review aggregation & spatial pin coordinate utilities.
 */

import type { ApprovalStatus, FrameCommentDto } from "@/lib/review/types";

export type ReviewFilterMode = "all" | "unresolved" | "revision_needed" | "approved" | "pending";

export interface ReviewSummaryFrameInput {
  id?: string;
  frameIndex: number;
  shotType?: string;
  approvalStatus?: ApprovalStatus;
  comments?: FrameCommentDto[];
}

export interface GridReviewSummary {
  totalFrames: number;
  approvedCount: number;
  revisionNeededCount: number;
  pendingCount: number;
  totalComments: number;
  unresolvedComments: number;
  resolvedComments: number;
}

export interface CollectedGridComment {
  frameId: string;
  frameIndex: number;
  shotType?: string;
  approvalStatus: ApprovalStatus;
  comment: FrameCommentDto;
}

/** Clamps a normalized coordinate to [0, 1] rounded to 4 decimal places. */
export function clampNormalizedCoord(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, Number(value.toFixed(4))));
}

/** Computes grid-wide approval status and pin-comment counts across frames. */
export function computeGridReviewSummary(frames: readonly ReviewSummaryFrameInput[]): GridReviewSummary {
  let approvedCount = 0;
  let revisionNeededCount = 0;
  let pendingCount = 0;
  let totalComments = 0;
  let unresolvedComments = 0;
  let resolvedComments = 0;

  for (const frame of frames) {
    const status: ApprovalStatus = frame.approvalStatus ?? "pending";
    if (status === "approved") approvedCount += 1;
    else if (status === "revision_needed") revisionNeededCount += 1;
    else pendingCount += 1;

    const comments = frame.comments ?? [];
    for (const comment of comments) {
      totalComments += 1;
      if (comment.resolved) resolvedComments += 1;
      else unresolvedComments += 1;
    }
  }

  return {
    totalFrames: frames.length,
    approvedCount,
    revisionNeededCount,
    pendingCount,
    totalComments,
    unresolvedComments,
    resolvedComments,
  };
}

/**
 * Flattens comments across frames in `frameIndex` ascending order then `createdAt` ascending order,
 * filtered by the selected `ReviewFilterMode`.
 */
export function collectGridComments(
  frames: readonly ReviewSummaryFrameInput[],
  filter: ReviewFilterMode = "all"
): CollectedGridComment[] {
  const sortedFrames = [...frames].sort((a, b) => a.frameIndex - b.frameIndex);
  const collected: CollectedGridComment[] = [];

  for (const frame of sortedFrames) {
    if (!frame.id) continue;
    const status: ApprovalStatus = frame.approvalStatus ?? "pending";
    if (
      (filter === "approved" || filter === "revision_needed" || filter === "pending") &&
      status !== filter
    ) {
      continue;
    }

    const sortedComments = [...(frame.comments ?? [])].sort((a, b) => {
      const timeA = Date.parse(a.createdAt);
      const timeB = Date.parse(b.createdAt);
      if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
        return timeA - timeB;
      }
      return a.id.localeCompare(b.id);
    });

    for (const comment of sortedComments) {
      if (filter === "unresolved" && comment.resolved) {
        continue;
      }
      collected.push({
        frameId: frame.id,
        frameIndex: frame.frameIndex,
        shotType: frame.shotType,
        approvalStatus: status,
        comment,
      });
    }
  }

  return collected;
}
