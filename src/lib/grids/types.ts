import { z } from "zod";
import { WorkflowPresetEnum, AspectRatioEnum, AspectRatio } from "@/lib/ai/prompts";

export const GenerateGridRequestSchema = z
  .object({
    projectId: z.string().min(1, "projectId is required"),
    userPrompt: z.string().optional(),
    referenceImageUrl: z.string().optional(),
    anchorSlot: z.number().int().min(1).max(9).default(5),
    workflowPreset: WorkflowPresetEnum.default("cinematic_default"),
    customPresetId: z.string().optional(),
    assetLockerTokenIds: z.array(z.string()).max(3).optional(),
    colorLut: z.string().optional(),
    customLutUrl: z.string().optional(),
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
  );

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

export interface GridErrorEvent {
  type: "error";
  gridId: string;
  message: string;
  frameIndex?: number;
}

export type GridStreamEvent =
  | GridPlanReadyEvent
  | TileStartedEvent
  | TileCompletedEvent
  | CompositeReadyEvent
  | GridCompletedEvent
  | GridErrorEvent;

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
