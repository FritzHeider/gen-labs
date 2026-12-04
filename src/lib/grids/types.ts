import { z } from "zod";
import { WorkflowPresetEnum, AspectRatioEnum, AspectRatio } from "@/lib/ai/prompts";
import { describeUnsafeAssetUrl } from "./image-source";

function assetUrlField(fieldLabel: string) {
  return z
    .string()
    .trim()
    .superRefine((value, ctx) => {
      if (value.length === 0) return;
      const reason = describeUnsafeAssetUrl(value);
      if (reason) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${fieldLabel}: ${reason}` });
      }
    })
    .optional();
}

export const GenerateGridRequestSchema = z
  .object({
    projectId: z.string().min(1, "projectId is required"),
    userPrompt: z.string().optional(),
    referenceImageUrl: assetUrlField("referenceImageUrl"),
    anchorSlot: z.number().int().min(1).max(9).default(5),
    workflowPreset: WorkflowPresetEnum.default("cinematic_default"),
    customPresetId: z.string().trim().min(1).optional(),
    assetLockerTokenIds: z.array(z.string()).max(3).optional(),
    colorLut: z.string().optional(),
    customLutUrl: assetUrlField("customLutUrl"),
    aspectRatio: AspectRatioEnum.default("16:9"),
  })
  .refine(
    (data) => {
      const hasPrompt = Boolean(data.userPrompt && data.userPrompt.trim().length > 0);
      const hasRef = Boolean(data.referenceImageUrl && data.referenceImageUrl.trim().length > 0);
      return hasPrompt || hasRef;
    },
    {
      message: "Either userPrompt or referenceImageUrl must be provided",
      path: ["userPrompt"],
    }
  )
  .refine((data) => data.workflowPreset !== "custom" || Boolean(data.customPresetId), {
    message: 'workflowPreset "custom" requires customPresetId',
    path: ["customPresetId"],
  });

export type GenerateGridInput = z.input<typeof GenerateGridRequestSchema>;
export type GenerateGridOutput = z.output<typeof GenerateGridRequestSchema>;
export type GenerateGridRequest = GenerateGridInput;

export interface GridPlanReadyEvent {
  type: "plan_ready";
  gridId: string;
  workflowPreset: string;
  totalFrames: number;
}

export interface TileStartedEvent {
  type: "tile_started";
  gridId: string;
  frameIndex: number;
  gridCoordinate: string;
  timestamp: number;
}

export interface TileCompletedEvent {
  type: "tile_completed";
  gridId: string;
  frameIndex: number;
  gridCoordinate: string;
  imageUrl: string;
  width: number;
  height: number;
  latencyMs?: number;
  estimatedUsd?: number;
}

export interface CompositeReadyEvent {
  type: "composite_ready";
  gridId: string;
  compositeGridUrl: string;
  width: number;
  height: number;
}

export interface GridCompletedEvent {
  type: "grid_completed";
  gridId: string;
  status: "completed";
  compositeGridUrl: string;
  completedAt: string;
}

export interface TileFailedEvent {
  type: "tile_failed";
  gridId: string;
  frameIndex: number;
  gridCoordinate: string;
  message: string;
}

export interface GridFailedEvent {
  type: "grid_failed";
  gridId: string;
  status: "failed";
  message: string;
  failedFrameIndexes: number[];
  failedAt: string;
}

export type GridTerminalEvent = GridCompletedEvent | GridFailedEvent;

export function isTerminalGridEvent(event: GridStreamEvent): event is GridTerminalEvent {
  return event.type === "grid_completed" || event.type === "grid_failed";
}

export type GridStreamEvent =
  | GridPlanReadyEvent
  | TileStartedEvent
  | TileCompletedEvent
  | CompositeReadyEvent
  | TileFailedEvent
  | GridCompletedEvent
  | GridFailedEvent;

export function getDimensionsForAspectRatio(aspectRatio: AspectRatio | string = "16:9"): {
  width: number;
  height: number;
} {
  switch (aspectRatio) {
    case "9:16":
      return { width: 720, height: 1280 };
    case "1:1":
      return { width: 1024, height: 1024 };
    case "2.39:1":
      return { width: 1344, height: 560 };
    case "16:9":
    default:
      return { width: 1280, height: 720 };
  }
}
