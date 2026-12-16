import { NextRequest, NextResponse } from "next/server";
import {
  GenerateGridRequestSchema,
  GridRequestError,
  generateStructuredGridPlan,
  resolveAssetLockerTokens,
  resolveCustomPresetSlots,
  startGridTileGeneration,
  markGridFailed,
  gridStreamManager,
  getDimensionsForAspectRatio,
  GridPlanResult,
} from "@/lib/grids";
import { CustomPresetSlot, AssetLockerToken } from "@/lib/ai/prompts";
import { normalizeAssetPresence } from "@/lib/assets/presence";
import { getProjectById } from "@/lib/db/repositories/project-repository";
import { attachFramesToGrid, createGrid } from "@/lib/db/repositories/grid-repository";

import { assertLlmConfigured } from "@/lib/ai/llm-client";
import { AIProviderNotConfiguredError, LlmProvidersFailedError } from "@/lib/ai/errors";
import { assertImageProviderConfigured } from "@/lib/ai/providers/registry";
import { AIProviderFailoverError } from "@/lib/ai/providers/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Status for a failed plan: the request error's own status, 503 not configured, 502 providers failed, otherwise 500. */
function aiFailureStatus(error: unknown): number {
  if (error instanceof GridRequestError) return error.status;
  if (error instanceof AIProviderNotConfiguredError) return 503;
  if (error instanceof LlmProvidersFailedError || error instanceof AIProviderFailoverError) return 502;
  return 500;
}

export async function POST(req: NextRequest | Request) {
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
    }

    const validation = GenerateGridRequestSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        {
          error: "Validation failed",
          details: validation.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const data = validation.data;

    // Without a director and an image provider the request cannot succeed: refuse it before
    // any record is created.
    try {
      assertLlmConfigured();
      assertImageProviderConfigured();
    } catch (error: unknown) {
      if (error instanceof AIProviderNotConfiguredError) {
        return NextResponse.json({ error: error.message }, { status: 503 });
      }
      throw error;
    }

    const project = await getProjectById(data.projectId);
    if (!project) {
      return NextResponse.json(
        { error: `Project with ID "${data.projectId}" not found` },
        { status: 404 }
      );
    }

    // Resolve referenced records before anything is created, so bad references leave no grid behind
    let customSlots: CustomPresetSlot[] | undefined;
    let assetTokens: AssetLockerToken[] = [];
    const assetPresence = normalizeAssetPresence(data);
    try {
      if (data.customPresetId) {
        customSlots = await resolveCustomPresetSlots(data.customPresetId);
      }
      if (assetPresence.length > 0) {
        assetTokens = await resolveAssetLockerTokens(assetPresence);
      }
    } catch (error: unknown) {
      if (error instanceof GridRequestError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }

    // A supplied custom preset always drives the "custom" workflow
    const workflowPreset = customSlots ? "custom" : data.workflowPreset;

    // 1. Create the GridGeneration record immediately with status "generating"
    const grid = await createGrid({
      projectId: data.projectId,
      userPrompt: data.userPrompt || "Visual Grid Generation",
      referenceImageUrl: data.referenceImageUrl || null,
      anchorSlot: data.anchorSlot,
      workflowPreset,
      customPresetId: data.customPresetId,
      colorLut: data.colorLut ?? "Natural",
      customLutUrl: data.customLutUrl || null,
      aspectRatio: data.aspectRatio,
      assetTokenIds: assetPresence.map((rule) => rule.assetId),
      assetPresence,
      globalStyleJson: "{}",
      status: "generating",
    });
    gridStreamManager.markActive(grid.id);

    // 2. Run Engine 1 (Grid Visual Director) and store the 9 structured frame plans
    let planResult: GridPlanResult;
    try {
      planResult = await generateStructuredGridPlan(
        { ...data, workflowPreset },
        { customSlots, assetTokens, gridId: grid.id }
      );

      const dimensions = getDimensionsForAspectRatio(data.aspectRatio);
      await attachFramesToGrid(grid.id, {
        globalStyleJson: JSON.stringify(planResult.plan.global_style_anchor),
        anchorSlot: data.anchorSlot,
        frames: planResult.plan.frames.map((frame) => ({
          frameIndex: frame.frame_index,
          gridCoordinate: frame.grid_coordinate,
          isAnchorReference: frame.is_anchor_reference,
          shotType: frame.shot_type,
          lensAndCamera: frame.lens_and_camera,
          focalLengthMm: frame.focal_length_mm,
          aperture: frame.aperture,
          cameraAzimuthDeg: frame.camera_azimuth_deg,
          cameraElevationDeg: frame.camera_elevation_deg,
          safeZoneNotes: frame.safe_zone_notes,
          animaticMotionCue: frame.animatic_motion_cue,
          videoHandoffTags: frame.video_handoff_tags,
          directorNote: frame.director_note,
          generationPrompt: frame.generation_prompt,
          imageUrl: "",
          width: dimensions.width,
          height: dimensions.height,
        })),
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await markGridFailed(grid.id, `Grid Director planning failed: ${message}`);
      return NextResponse.json(
        { error: `Grid Director planning failed: ${message}`, gridId: grid.id, status: "failed" },
        { status: aiFailureStatus(error) }
      );
    }

    const plan = planResult.plan;
    const hasReference = Boolean(data.referenceImageUrl && data.referenceImageUrl.length > 0);

    // 3. Announce the plan to stream subscribers
    gridStreamManager.publish(grid.id, {
      type: "plan_ready",
      gridId: grid.id,
      workflowPreset,
      totalFrames: plan.frames.length,
    });

    // 4. Run the 9 tile generations in the background; outcomes are reported over SSE and in the DB
    startGridTileGeneration(grid.id).catch((err: unknown) => {
      console.error(`Background tile generation crashed for grid ${grid.id}:`, err);
    });

    return NextResponse.json(
      {
        success: true,
        gridId: grid.id,
        streamUrl: `/api/grids/${grid.id}/stream`,
        status: "generating",
        workflowPreset,
        plan,
        assetPresence,
        ...(hasReference && assetPresence.length > 0
          ? {
              notice: `Frame ${data.anchorSlot} shows the reference image exactly as supplied; asset presence rules apply to the other 8 frames.`,
            }
          : {}),
        meta: {
          provider: planResult.provider,
          model: planResult.model,
          latencyMs: planResult.latencyMs,
          estimatedUsd: planResult.estimatedUsd,
        },
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: aiFailureStatus(error) });
  }
}
