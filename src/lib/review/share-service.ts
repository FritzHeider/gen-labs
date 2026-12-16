import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import {
  createFrameComment,
  deleteComment,
  getCommentsByFrame,
  getFrameCommentById,
  resolveComment,
  updateCommentBody,
} from "@/lib/db/repositories/comment-repository";
import { getFrameById, updateFrameApproval } from "@/lib/db/repositories/frame-repository";
import { getGridById } from "@/lib/db/repositories/grid-repository";
import {
  createShareLink,
  deleteShareLink,
  getShareLinkById,
  getShareLinkByToken,
  listShareLinksByGrid,
} from "@/lib/db/repositories/project-repository";
import { gridErrorResponse } from "@/lib/grids/http";
import { GridRequestError } from "@/lib/grids/presets";
import {
  extractReviewAccessToken,
  hasStudioSession,
  hashSharePassword,
  signReviewAccessToken,
  verifyReviewAccessToken,
  verifySharePassword,
} from "./share-auth";
import {
  ApprovalStatus,
  ApprovalStatusSchema,
  CreateFrameCommentRequestSchema,
  CreateShareLinkRequestSchema,
  FrameCommentDto,
  ReviewFrameDto,
  ReviewMetaDto,
  ReviewPayloadDto,
  ShareLinkDto,
  UpdateFrameApprovalRequestSchema,
  UpdateFrameCommentRequestSchema,
  VerifyReviewPasswordSchema,
} from "./types";

export class ReviewAuthRequiredError extends GridRequestError {
  public readonly requiresPassword = true as const;
  public readonly meta: ReviewMetaDto;

  constructor(message: string, meta: ReviewMetaDto) {
    super(401, message);
    this.name = "ReviewAuthRequiredError";
    this.meta = meta;
  }
}

/**
 * Thrown when a Studio-only request (share-link management, or a frame write without a share token)
 * arrives without a Studio session cookie.
 */
export class StudioSessionRequiredError extends GridRequestError {
  public readonly requiresStudioSession = true as const;

  constructor() {
    super(401, "A share token or a Studio session is required for this action");
    this.name = "StudioSessionRequiredError";
  }
}

export function reviewErrorResponse(error: unknown, what: string): NextResponse {
  if (error instanceof StudioSessionRequiredError) {
    return NextResponse.json(
      { error: error.message, requiresStudioSession: true },
      { status: 401 }
    );
  }
  if (error instanceof ReviewAuthRequiredError) {
    return NextResponse.json(
      {
        error: error.message,
        requiresPassword: true,
        meta: error.meta,
      },
      { status: 401 }
    );
  }
  return gridErrorResponse(error, what);
}

function formatZodIssues(error: ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
    .join("; ");
}

export async function parseJsonBody(req: Request, allowEmpty = false): Promise<unknown> {
  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    throw new GridRequestError(400, "Failed to read request body");
  }
  if (!rawText.trim()) {
    if (allowEmpty) return {};
    throw new GridRequestError(400, "Request body is required");
  }
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new GridRequestError(400, "Invalid JSON request body");
  }
}

function normalizeApprovalStatus(value: string): ApprovalStatus {
  const parsed = ApprovalStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : "pending";
}

export function toShareLinkDto(link: {
  id: string;
  projectId: string;
  gridId: string | null;
  token: string;
  passwordHash: string | null;
  allowComment: boolean;
  expiresAt: Date | null;
  createdAt: Date;
}): ShareLinkDto {
  const expired = Boolean(link.expiresAt && link.expiresAt.getTime() <= Date.now());
  return {
    id: link.id,
    projectId: link.projectId,
    gridId: link.gridId,
    token: link.token,
    reviewPath: `/review/${link.token}`,
    passwordProtected: Boolean(link.passwordHash),
    allowComment: link.allowComment,
    expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
    expired,
    createdAt: link.createdAt.toISOString(),
  };
}

export function toFrameCommentDto(comment: {
  id: string;
  frameId: string;
  authorName: string;
  posX: number;
  posY: number;
  body: string;
  resolved: boolean;
  createdAt: Date;
}): FrameCommentDto {
  return {
    id: comment.id,
    frameId: comment.frameId,
    authorName: comment.authorName,
    posX: comment.posX,
    posY: comment.posY,
    body: comment.body,
    resolved: comment.resolved,
    createdAt: comment.createdAt.toISOString(),
  };
}

type ShareLinkWithRelations = NonNullable<Awaited<ReturnType<typeof getShareLinkByToken>>>;
type LoadedGrid = NonNullable<ShareLinkWithRelations["grid"]> | ShareLinkWithRelations["project"]["grids"][number];

function resolveTargetGrid(shareLink: ShareLinkWithRelations): LoadedGrid | null {
  if (shareLink.gridId) {
    return shareLink.grid ?? null;
  }
  const completed = shareLink.project.grids.find((g) => g.status === "completed" && g.frames.length > 0);
  return completed ?? shareLink.project.grids[0] ?? null;
}

function toReviewMeta(shareLink: ShareLinkWithRelations): ReviewMetaDto {
  return {
    shareLinkId: shareLink.id,
    projectTitle: shareLink.project.title,
    studioBrand: shareLink.project.studioBrand ?? null,
    allowComment: shareLink.allowComment,
    expiresAt: shareLink.expiresAt ? shareLink.expiresAt.toISOString() : null,
  };
}

export function toReviewPayload(
  shareLink: ShareLinkWithRelations,
  grid: LoadedGrid
): ReviewPayloadDto {
  const frames: ReviewFrameDto[] = [...grid.frames]
    .sort((a, b) => a.frameIndex - b.frameIndex)
    .map((frame) => ({
      id: frame.id,
      frameIndex: frame.frameIndex,
      gridCoordinate: frame.gridCoordinate,
      isAnchorReference: frame.isAnchorReference,
      approvalStatus: normalizeApprovalStatus(frame.approvalStatus),
      shotType: frame.shotType,
      lensAndCamera: frame.lensAndCamera,
      focalLengthMm: frame.focalLengthMm,
      aperture: frame.aperture,
      directorNote: frame.directorNote,
      imageUrl: frame.imageUrl,
      width: frame.width,
      height: frame.height,
      comments: [...frame.comments]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(toFrameCommentDto),
    }));

  return {
    shareLinkId: shareLink.id,
    token: shareLink.token,
    projectTitle: shareLink.project.title,
    studioBrand: shareLink.project.studioBrand ?? null,
    allowComment: shareLink.allowComment,
    expiresAt: shareLink.expiresAt ? shareLink.expiresAt.toISOString() : null,
    passwordProtected: Boolean(shareLink.passwordHash),
    grid: {
      id: grid.id,
      userPrompt: grid.userPrompt,
      workflowPreset: grid.workflowPreset,
      aspectRatio: grid.aspectRatio,
      colorLut: grid.colorLut,
      compositeGridUrl: grid.compositeGridUrl ?? null,
      createdAt: grid.createdAt.toISOString(),
    },
    frames,
  };
}

/**
 * Share-link management (create, list, revoke) is Studio-only and needs the Studio session cookie:
 * the review payload names the grid, so without this gate a reviewer on a read-only or locked link
 * could mint a commenting link for the same grid, or list the existing links and their tokens.
 */
export async function createGridShareLink(
  gridId: string,
  rawBody: unknown,
  req?: Request | null
): Promise<ShareLinkDto> {
  assertStudioSession(req);
  const parsed = CreateShareLinkRequestSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    throw new GridRequestError(400, formatZodIssues(parsed.error));
  }

  const grid = await getGridById(gridId);
  if (!grid) {
    throw new GridRequestError(404, `Grid "${gridId}" not found`);
  }
  if (grid.status !== "completed") {
    throw new GridRequestError(
      409,
      `Grid "${gridId}" must be completed before creating a review share link (current status: ${grid.status})`
    );
  }

  let expiresAt: Date | null = null;
  if (parsed.data.expiresInHours !== undefined) {
    expiresAt = new Date(Date.now() + parsed.data.expiresInHours * 3600 * 1000);
  } else if (parsed.data.expiresAt) {
    expiresAt = new Date(parsed.data.expiresAt);
  }

  const passwordHash = parsed.data.password ? hashSharePassword(parsed.data.password) : null;
  const token = crypto.randomBytes(18).toString("base64url");

  const created = await createShareLink({
    projectId: grid.projectId,
    gridId: grid.id,
    token,
    passwordHash,
    allowComment: parsed.data.allowComment,
    expiresAt,
  });

  return toShareLinkDto(created);
}

export async function listGridShareLinks(gridId: string, req?: Request | null): Promise<ShareLinkDto[]> {
  assertStudioSession(req);
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new GridRequestError(404, `Grid "${gridId}" not found`);
  }
  const links = await listShareLinksByGrid(gridId);
  return links.map(toShareLinkDto);
}

export async function revokeGridShareLink(
  gridId: string,
  shareId: string,
  req?: Request | null
): Promise<void> {
  assertStudioSession(req);
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new GridRequestError(404, `Grid "${gridId}" not found`);
  }
  const share = await getShareLinkById(shareId);
  if (!share || share.gridId !== gridId) {
    throw new GridRequestError(404, `Share link "${shareId}" not found for grid "${gridId}"`);
  }
  await deleteShareLink(shareId);
}

function resolveAccessToken(
  shareLinkId: string,
  accessTokenOrReq?: string | Request | null
): string | null {
  if (!accessTokenOrReq) return null;
  if (typeof accessTokenOrReq === "string") return accessTokenOrReq;
  return extractReviewAccessToken(accessTokenOrReq, shareLinkId);
}

export async function resolveShareLinkForReview(
  token: string,
  accessTokenOrReq?: string | Request | null
): Promise<ReviewPayloadDto> {
  const shareLink = await getShareLinkByToken(token);
  if (!shareLink) {
    throw new GridRequestError(404, "Review link not found");
  }
  if (shareLink.expiresAt && shareLink.expiresAt.getTime() <= Date.now()) {
    throw new GridRequestError(410, "This review link has expired");
  }

  const grid = resolveTargetGrid(shareLink);
  if (!grid || grid.status !== "completed" || grid.frames.length === 0) {
    throw new GridRequestError(404, "Shared grid is not available for review");
  }

  if (shareLink.passwordHash) {
    const accessToken = resolveAccessToken(shareLink.id, accessTokenOrReq);
    const valid = verifyReviewAccessToken(accessToken, {
      id: shareLink.id,
      passwordHash: shareLink.passwordHash,
    });
    if (!valid) {
      throw new ReviewAuthRequiredError(
        "Password required to view this review",
        toReviewMeta(shareLink)
      );
    }
  }

  return toReviewPayload(shareLink, grid);
}

export async function verifyShareLinkPassword(
  token: string,
  rawBody: unknown
): Promise<{
  shareLinkId: string;
  accessToken: string | null;
  payload: ReviewPayloadDto;
}> {
  const parsed = VerifyReviewPasswordSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new GridRequestError(400, formatZodIssues(parsed.error));
  }

  const shareLink = await getShareLinkByToken(token);
  if (!shareLink) {
    throw new GridRequestError(404, "Review link not found");
  }
  if (shareLink.expiresAt && shareLink.expiresAt.getTime() <= Date.now()) {
    throw new GridRequestError(410, "This review link has expired");
  }

  const grid = resolveTargetGrid(shareLink);
  if (!grid || grid.status !== "completed" || grid.frames.length === 0) {
    throw new GridRequestError(404, "Shared grid is not available for review");
  }

  if (!shareLink.passwordHash) {
    return {
      shareLinkId: shareLink.id,
      accessToken: null,
      payload: toReviewPayload(shareLink, grid),
    };
  }

  const ok = verifySharePassword(parsed.data.password, shareLink.passwordHash);
  if (!ok) {
    throw new GridRequestError(401, "Incorrect review password");
  }

  const accessToken = signReviewAccessToken({
    id: shareLink.id,
    passwordHash: shareLink.passwordHash,
  });

  return {
    shareLinkId: shareLink.id,
    accessToken,
    payload: toReviewPayload(shareLink, grid),
  };
}

/**
 * Gate for frame writes that carry no share token. Those are Studio actions, so the request must
 * hold the Studio session cookie; a caller that passes no Request (or only a review access token)
 * is refused. Without this, a reviewer could drop `shareToken` and skip every share-link check.
 */
function assertStudioSession(accessTokenOrReq?: string | Request | null): void {
  if (accessTokenOrReq instanceof Request && hasStudioSession(accessTokenOrReq)) return;
  throw new StudioSessionRequiredError();
}

export async function validateShareTokenForFrameAction(
  shareToken: string,
  frame: { id: string; gridId: string; grid: { projectId: string; status: string } },
  action: "comment" | "approval",
  accessTokenOrReq?: string | Request | null
): Promise<void> {
  const shareLink = await getShareLinkByToken(shareToken);
  if (!shareLink) {
    throw new GridRequestError(404, "Review share link not found");
  }

  if (shareLink.gridId) {
    if (frame.gridId !== shareLink.gridId) {
      throw new GridRequestError(404, "Frame does not belong to this shared grid");
    }
  } else if (frame.grid.projectId !== shareLink.projectId) {
    throw new GridRequestError(404, "Frame does not belong to this shared project");
  }

  if (shareLink.expiresAt && shareLink.expiresAt.getTime() <= Date.now()) {
    throw new GridRequestError(410, "This review link has expired");
  }

  if (shareLink.passwordHash) {
    const accessToken = resolveAccessToken(shareLink.id, accessTokenOrReq);
    const valid = verifyReviewAccessToken(accessToken, {
      id: shareLink.id,
      passwordHash: shareLink.passwordHash,
    });
    if (!valid) {
      throw new ReviewAuthRequiredError(
        "Review link authentication required",
        toReviewMeta(shareLink)
      );
    }
  }

  if (action === "comment" && !shareLink.allowComment) {
    throw new GridRequestError(403, "Comments are disabled for this review link");
  }
}

export async function listCommentsForFrame(
  frameId: string,
  resolvedFilter?: boolean
): Promise<FrameCommentDto[]> {
  const frame = await getFrameById(frameId);
  if (!frame) {
    throw new GridRequestError(404, `Frame "${frameId}" not found`);
  }
  const comments = await getCommentsByFrame(frameId, resolvedFilter);
  return comments.map(toFrameCommentDto);
}

export async function createCommentForFrame(
  frameId: string,
  rawBody: unknown,
  accessTokenOrReq?: string | Request | null
): Promise<FrameCommentDto> {
  const parsed = CreateFrameCommentRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new GridRequestError(400, formatZodIssues(parsed.error));
  }
  if (!parsed.data.shareToken) {
    assertStudioSession(accessTokenOrReq);
  }

  const frame = await getFrameById(frameId);
  if (!frame) {
    throw new GridRequestError(404, `Frame "${frameId}" not found`);
  }
  if (frame.grid.status !== "completed") {
    throw new GridRequestError(
      409,
      `Frame "${frameId}" cannot receive comments while grid status is "${frame.grid.status}"`
    );
  }

  if (parsed.data.shareToken) {
    await validateShareTokenForFrameAction(
      parsed.data.shareToken,
      frame,
      "comment",
      accessTokenOrReq
    );
  }

  const created = await createFrameComment({
    frameId,
    authorName: parsed.data.authorName,
    posX: parsed.data.posX,
    posY: parsed.data.posY,
    body: parsed.data.body,
  });

  return toFrameCommentDto(created);
}

export async function updateFrameComment(
  frameId: string,
  commentId: string,
  rawBody: unknown,
  req?: Request | null
): Promise<FrameCommentDto> {
  assertStudioSession(req);
  const parsed = UpdateFrameCommentRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new GridRequestError(400, formatZodIssues(parsed.error));
  }

  const frame = await getFrameById(frameId);
  if (!frame) {
    throw new GridRequestError(404, `Frame "${frameId}" not found`);
  }
  const existing = await getFrameCommentById(commentId);
  if (!existing || existing.frameId !== frameId) {
    throw new GridRequestError(404, `Comment "${commentId}" not found for frame "${frameId}"`);
  }

  let updated = existing;
  if (parsed.data.body !== undefined) {
    await updateCommentBody(commentId, parsed.data.body);
  }
  if (parsed.data.resolved !== undefined) {
    await resolveComment(commentId, parsed.data.resolved);
  }
  const refreshed = await getFrameCommentById(commentId);
  if (refreshed) updated = refreshed;
  return toFrameCommentDto(updated);
}

export async function deleteFrameComment(
  frameId: string,
  commentId: string,
  req?: Request | null
): Promise<void> {
  assertStudioSession(req);
  const frame = await getFrameById(frameId);
  if (!frame) {
    throw new GridRequestError(404, `Frame "${frameId}" not found`);
  }
  const existing = await getFrameCommentById(commentId);
  if (!existing || existing.frameId !== frameId) {
    throw new GridRequestError(404, `Comment "${commentId}" not found for frame "${frameId}"`);
  }
  await deleteComment(commentId);
}

export async function setFrameApprovalStatus(
  frameId: string,
  rawBody: unknown,
  accessTokenOrReq?: string | Request | null
): Promise<{
  id: string;
  gridId: string;
  frameIndex: number;
  approvalStatus: ApprovalStatus;
}> {
  const parsed = UpdateFrameApprovalRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new GridRequestError(400, formatZodIssues(parsed.error));
  }
  if (!parsed.data.shareToken) {
    assertStudioSession(accessTokenOrReq);
  }

  const frame = await getFrameById(frameId);
  if (!frame) {
    throw new GridRequestError(404, `Frame "${frameId}" not found`);
  }
  if (frame.grid.status !== "completed") {
    throw new GridRequestError(
      409,
      `Frame "${frameId}" approval cannot be changed while grid status is "${frame.grid.status}"`
    );
  }

  if (parsed.data.shareToken) {
    await validateShareTokenForFrameAction(
      parsed.data.shareToken,
      frame,
      "approval",
      accessTokenOrReq
    );
  }

  const updated = await updateFrameApproval(frameId, parsed.data.approvalStatus);
  return {
    id: updated.id,
    gridId: updated.gridId,
    frameIndex: updated.frameIndex,
    approvalStatus: normalizeApprovalStatus(updated.approvalStatus),
  };
}
