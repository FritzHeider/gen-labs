import { NextRequest, NextResponse } from "next/server";
import {
  GenerateGridRequestSchema,
  generateStructuredGridPlan,
  startGridTileGeneration,
  gridStreamManager,
  getDimensionsForAspectRatio,
} from "@/lib/grids";
import { getProjectById } from "@/lib/db/repositories/project-repository";
import { createGrid } from "@/lib/db/repositories/grid-repository";

export async function POST(req: NextRequest | Request) {
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body" },
        { status: 400 }
      );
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

    // Verify project exists
    const project = await getProjectById(data.projectId);
    if (!project) {
      return NextResponse.json(
        { error: `Project with ID "${data.projectId}" not found` },
        { status: 404 }
      );
    }

    // 1. Generate structured director plan using Engine 1
    const planResult = await generateStructuredGridPlan(data);
    const plan = planResult.plan;
    const dimensions = getDimensionsForAspectRatio(data.aspectRatio);

    // 2. Persist GridGeneration and initial 9 GridFrames in DB with status "generating"
    const grid = await createGrid({
      projectId: data.projectId,
      userPrompt: data.userPrompt || "Visual Grid Generation",
      referenceImageUrl: data.referenceImageUrl,
      anchorSlot: data.anchorSlot ?? 5,
      workflowPreset: data.workflowPreset ?? "cinematic_default",
      customPresetId: data.customPresetId,
      colorLut: data.colorLut ?? "Natural",
      customLutUrl: data.customLutUrl,
      aspectRatio: data.aspectRatio ?? "16:9",
      assetTokenIds: data.assetLockerTokenIds ?? [],
      globalStyleJson: JSON.stringify(plan.global_style_anchor),
      status: "generating",
      frames: plan.frames.map((frame) => ({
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

    // 3. Emit plan_ready event for subscribers
    gridStreamManager.publish(grid.id, {
      type: "plan_ready",
      gridId: grid.id,
      workflowPreset: data.workflowPreset ?? "cinematic_default",
      totalFrames: 9,
    });

    // 4. Trigger concurrent tile generation in the background
    startGridTileGeneration(grid.id).catch((err) => {
      console.error(`Background tile generation error for grid ${grid.id}:`, err);
    });

    return NextResponse.json(
      {
        success: true,
        gridId: grid.id,
        streamUrl: `/api/grids/${grid.id}/stream`,
        status: "generating",
        plan,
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
    const isUpstream =
      message.toLowerCase().includes("upstream") ||
      message.toLowerCase().includes("rate limit") ||
      message.toLowerCase().includes("api key");

    return NextResponse.json(
      { error: message },
      { status: isUpstream ? 502 : 500 }
    );
  }
}
