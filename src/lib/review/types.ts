import { z } from "zod";

export const ApprovalStatusSchema = z.enum(["pending", "approved", "revision_needed"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const CreateShareLinkRequestSchema = z
  .object({
    password: z.string().min(1, "Password must not be empty").max(128).nullable().optional(),
    allowComment: z.boolean().default(true),
    expiresInHours: z.number().finite().positive("expiresInHours must be positive").max(24 * 365).optional(),
    expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.expiresInHours !== undefined && data.expiresAt !== undefined && data.expiresAt !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "Provide either expiresInHours or expiresAt, not both",
      });
    }
    if (data.expiresAt) {
      const expiresMs = new Date(data.expiresAt).getTime();
      if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["expiresAt"],
          message: "expiresAt must be a future timestamp",
        });
      }
    }
  });

export type CreateShareLinkRequest = z.input<typeof CreateShareLinkRequestSchema>;

export const VerifyReviewPasswordSchema = z
  .object({
    password: z.string().min(1, "Password is required").max(128),
  })
  .strict();

export const CreateFrameCommentRequestSchema = z
  .object({
    authorName: z.string().trim().min(1, "authorName is required").max(80),
    posX: z.number().finite().min(0, "posX must be between 0 and 1").max(1, "posX must be between 0 and 1"),
    posY: z.number().finite().min(0, "posY must be between 0 and 1").max(1, "posY must be between 0 and 1"),
    body: z.string().trim().min(1, "Comment body is required").max(2000),
    shareToken: z.string().trim().min(1).optional(),
  })
  .strict();

export type CreateFrameCommentRequest = z.input<typeof CreateFrameCommentRequestSchema>;

export const UpdateFrameCommentRequestSchema = z
  .object({
    resolved: z.boolean().optional(),
    body: z.string().trim().min(1, "Comment body must not be empty").max(2000).optional(),
  })
  .strict()
  .refine((data) => data.resolved !== undefined || data.body !== undefined, {
    message: "Provide at least one of resolved or body",
  });

export type UpdateFrameCommentRequest = z.input<typeof UpdateFrameCommentRequestSchema>;

export const UpdateFrameApprovalRequestSchema = z
  .object({
    approvalStatus: ApprovalStatusSchema,
    shareToken: z.string().trim().min(1).optional(),
  })
  .strict();

export type UpdateFrameApprovalRequest = z.input<typeof UpdateFrameApprovalRequestSchema>;

export interface ShareLinkDto {
  id: string;
  projectId: string;
  gridId: string | null;
  token: string;
  reviewPath: string;
  passwordProtected: boolean;
  allowComment: boolean;
  expiresAt: string | null;
  expired: boolean;
  createdAt: string;
}

export interface FrameCommentDto {
  id: string;
  frameId: string;
  authorName: string;
  posX: number;
  posY: number;
  body: string;
  resolved: boolean;
  createdAt: string;
}

export interface ReviewFrameDto {
  id: string;
  frameIndex: number;
  gridCoordinate: string;
  isAnchorReference: boolean;
  approvalStatus: ApprovalStatus;
  shotType: string;
  lensAndCamera: string;
  focalLengthMm: number;
  aperture: string;
  directorNote: string;
  imageUrl: string;
  width: number;
  height: number;
  comments: FrameCommentDto[];
}

export interface ReviewGridDto {
  id: string;
  userPrompt: string;
  workflowPreset: string;
  aspectRatio: string;
  colorLut: string;
  compositeGridUrl: string | null;
  createdAt: string;
}

export interface ReviewMetaDto {
  shareLinkId: string;
  projectTitle: string;
  studioBrand: string | null;
  gridId: string;
  allowComment: boolean;
  expiresAt: string | null;
}

export interface ReviewPayloadDto {
  shareLinkId: string;
  token: string;
  projectTitle: string;
  studioBrand: string | null;
  allowComment: boolean;
  expiresAt: string | null;
  passwordProtected: boolean;
  grid: ReviewGridDto;
  frames: ReviewFrameDto[];
}
