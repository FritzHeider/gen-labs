import { describe, it, expect } from "vitest";
import {
  clampNormalizedCoord,
  collectGridComments,
  computeGridReviewSummary,
  type ReviewSummaryFrameInput,
} from "@/lib/review/review-summary";

function makeComment(
  id: string,
  frameId: string,
  opts: { resolved?: boolean; createdAt?: string; posX?: number; posY?: number } = {}
) {
  return {
    id,
    frameId,
    authorName: "Reviewer",
    posX: opts.posX ?? 0.5,
    posY: opts.posY ?? 0.5,
    body: `Comment ${id}`,
    resolved: opts.resolved ?? false,
    createdAt: opts.createdAt ?? "2026-12-16T00:00:00.000Z",
  };
}

describe("review-summary utilities", () => {
  it("clamps normalized coordinates to [0, 1] rounded to 4 decimals", () => {
    expect(clampNormalizedCoord(-0.25)).toBe(0);
    expect(clampNormalizedCoord(1.42)).toBe(1);
    expect(clampNormalizedCoord(0.123456)).toBe(0.1235);
    expect(clampNormalizedCoord(Number.NaN)).toBe(0.5);
  });

  it("computes grid-wide approval and comment summary counts", () => {
    const frames: ReviewSummaryFrameInput[] = [
      {
        id: "f1",
        frameIndex: 1,
        approvalStatus: "approved",
        comments: [makeComment("c1", "f1", { resolved: true })],
      },
      {
        id: "f2",
        frameIndex: 2,
        approvalStatus: "revision_needed",
        comments: [
          makeComment("c2", "f2", { resolved: false }),
          makeComment("c3", "f2", { resolved: false }),
        ],
      },
      {
        id: "f3",
        frameIndex: 3,
        comments: [],
      },
    ];

    const summary = computeGridReviewSummary(frames);
    expect(summary).toEqual({
      totalFrames: 3,
      approvedCount: 1,
      revisionNeededCount: 1,
      pendingCount: 1,
      totalComments: 3,
      unresolvedComments: 2,
      resolvedComments: 1,
    });
  });

  it("collects comments across frames in frameIndex and createdAt order across all 5 filter modes", () => {
    const frames: ReviewSummaryFrameInput[] = [
      {
        id: "f3",
        frameIndex: 3,
        shotType: "Close-Up",
        approvalStatus: "approved",
        comments: [
          makeComment("c3-late", "f3", { resolved: false, createdAt: "2026-12-16T00:05:00.000Z" }),
          makeComment("c3-early", "f3", { resolved: true, createdAt: "2026-12-16T00:01:00.000Z" }),
        ],
      },
      {
        id: "f1",
        frameIndex: 1,
        shotType: "Wide",
        approvalStatus: "revision_needed",
        comments: [makeComment("c1", "f1", { resolved: false, createdAt: "2026-12-16T00:02:00.000Z" })],
      },
      {
        id: "f2",
        frameIndex: 2,
        shotType: "Medium",
        approvalStatus: "pending",
        comments: [makeComment("c2", "f2", { resolved: true, createdAt: "2026-12-16T00:03:00.000Z" })],
      },
    ];

    expect(collectGridComments(frames, "all").map((item) => item.comment.id)).toEqual([
      "c1",
      "c2",
      "c3-early",
      "c3-late",
    ]);
    expect(collectGridComments(frames, "unresolved").map((item) => item.comment.id)).toEqual([
      "c1",
      "c3-late",
    ]);
    expect(collectGridComments(frames, "revision_needed").map((item) => item.comment.id)).toEqual(["c1"]);
    expect(collectGridComments(frames, "approved").map((item) => item.comment.id)).toEqual([
      "c3-early",
      "c3-late",
    ]);
    expect(collectGridComments(frames, "pending").map((item) => item.comment.id)).toEqual(["c2"]);
  });
});
