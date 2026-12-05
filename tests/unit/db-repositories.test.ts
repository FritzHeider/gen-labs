import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  prisma,
  createProject,
  getProjectById,
  listProjects,
  updateProject,
  deleteProject,
  createShareLink,
  getShareLinkByToken,
  deleteShareLink,
  createGrid,
  getGridById,
  listGridsByProject,
  updateGridStatus,
  updateGridCompositeUrl,
  branchGrid,
  deleteGrid,
  getFrameById,
  getFrameByGridAndIndex,
  getFramesByGrid,
  updateFrame,
  updateFrameApproval,
  reorderGridFrames,
  recordActionSnapshot,
  getGridHistory,
  getLatestSnapshot,
  getHistoryEntryById,
  createUpscaledAsset,
  getUpscaledAssetsByFrame,
  getUpscaledAssetById,
  createVideoTransition,
  getVideoTransitionsByProject,
  getVideoTransitionById,
  updateVideoStatus,
  updateVideoTransition,
  findVideoTransitionsByStartFrame,
  createAssetLockerItem,
  listAssetLockerItems,
  getAssetLockerItemById,
  updateAssetLockerItem,
  deleteAssetLockerItem,
  createCustomPreset,
  listCustomPresets,
  getCustomPresetById,
  updateCustomPreset,
  deleteCustomPreset,
  createFrameComment,
  getCommentsByFrame,
  resolveComment,
  deleteComment,
  logProviderUsage,
  getProjectUsageLogs,
  getProjectUsageSummary,
  getGlobalUsageSummary,
} from "../../src/lib/db";

describe("Database & Repository Layer (V2)", () => {
  beforeAll(async () => {
    // Clean database before test suite
    await prisma.frameComment.deleteMany();
    await prisma.upscaledAsset.deleteMany();
    await prisma.videoTransition.deleteMany();
    await prisma.gridActionHistory.deleteMany();
    await prisma.gridFrame.deleteMany();
    await prisma.gridGeneration.deleteMany();
    await prisma.shareLink.deleteMany();
    await prisma.providerUsageLog.deleteMany();
    await prisma.assetLockerItem.deleteMany();
    await prisma.customWorkflowPreset.deleteMany();
    await prisma.project.deleteMany();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe("Project & ShareLink Repository", () => {
    it("should create, read, update, and list projects", async () => {
      const project = await createProject({
        title: "Cyberpunk Neo-Tokyo",
        description: "Visual exploration for sci-fi short",
        studioBrand: "Nexus FX Studios",
      });

      expect(project.id).toBeDefined();
      expect(project.title).toBe("Cyberpunk Neo-Tokyo");
      expect(project.studioBrand).toBe("Nexus FX Studios");

      const fetched = await getProjectById(project.id);
      expect(fetched).not.toBeNull();
      expect(fetched?.title).toBe("Cyberpunk Neo-Tokyo");

      const updated = await updateProject(project.id, {
        title: "Cyberpunk 2099",
      });
      expect(updated.title).toBe("Cyberpunk 2099");

      const list = await listProjects();
      expect(list.length).toBeGreaterThanOrEqual(1);
    });

    it("should create and retrieve share links", async () => {
      const project = await createProject({ title: "ShareLink Test" });
      const shareLink = await createShareLink({
        projectId: project.id,
        allowComment: true,
      });

      expect(shareLink.token).toBeDefined();
      expect(shareLink.allowComment).toBe(true);

      const retrieved = await getShareLinkByToken(shareLink.token);
      expect(retrieved).not.toBeNull();
      expect(retrieved?.projectId).toBe(project.id);

      await deleteShareLink(shareLink.id);
      const afterDelete = await getShareLinkByToken(shareLink.token);
      expect(afterDelete).toBeNull();
    });
  });

  describe("Grid & Frame Repository", () => {
    it("should create grid with atomic 9 frames and query them", async () => {
      const project = await createProject({ title: "Grid Studio Test" });

      const frames = Array.from({ length: 9 }, (_, i) => ({
        frameIndex: i + 1,
        gridCoordinate: `(${Math.floor(i / 3)},${i % 3})`,
        shotType: i === 4 ? "Extreme Close-Up" : "Medium Shot",
        lensAndCamera: "Arri Alexa Mini, 50mm Anamorphic f/2.0",
        focalLengthMm: 50,
        aperture: "f/2.0",
        cameraAzimuthDeg: i * 15,
        cameraElevationDeg: 5,
        safeZoneNotes: "Keep subject in upper third",
        animaticMotionCue: "Slow push in",
        directorNote: `Beat ${i + 1}`,
        generationPrompt: `Cinematic frame ${i + 1} of futuristic city`,
        imageUrl: `https://storage.gridforge.ai/tiles/frame_${i + 1}.png`,
        width: 1920,
        height: 1080,
      }));

      const grid = await createGrid({
        projectId: project.id,
        userPrompt: "Neon-lit rain slicked alleyway with rogue detective",
        workflowPreset: "cinematic_default",
        colorLut: "Teal & Orange",
        aspectRatio: "16:9",
        globalStyleJson: JSON.stringify({ mood: "dark cyberpunk", palette: ["#00ffff", "#ff007f"] }),
        frames,
      });

      expect(grid.id).toBeDefined();
      expect(grid.frames.length).toBe(9);
      expect(grid.frames[4].isAnchorReference).toBe(true);

      const retrieved = await getGridById(grid.id);
      expect(retrieved?.frames.length).toBe(9);

      const frame5 = await getFrameByGridAndIndex(grid.id, 5);
      expect(frame5).not.toBeNull();
      expect(frame5?.shotType).toBe("Extreme Close-Up");

      const framesList = await getFramesByGrid(grid.id);
      expect(framesList.length).toBe(9);
      expect(framesList[0].frameIndex).toBe(1);
    });

    it("should update single frame camera parameters and approval status", async () => {
      const project = await createProject({ title: "Frame Update Test" });
      const grid = await createGrid({
        projectId: project.id,
        userPrompt: "Test Prompt",
        globalStyleJson: "{}",
        frames: [
          {
            frameIndex: 1,
            gridCoordinate: "(0,0)",
            shotType: "Wide",
            lensAndCamera: "35mm",
            safeZoneNotes: "",
            animaticMotionCue: "",
            directorNote: "",
            generationPrompt: "Test",
            imageUrl: "https://example.com/1.png",
            width: 1920,
            height: 1080,
          },
        ],
      });

      const frame = grid.frames[0];
      const updated = await updateFrame(frame.id, {
        cameraAzimuthDeg: 45,
        cameraElevationDeg: 15,
        focalLengthMm: 85,
        aperture: "f/1.4",
        previousImageUrl: frame.imageUrl,
        imageUrl: "https://example.com/1_updated.png",
        version: 2,
      });

      expect(updated.cameraAzimuthDeg).toBe(45);
      expect(updated.focalLengthMm).toBe(85);
      expect(updated.previousImageUrl).toBe(frame.imageUrl);
      expect(updated.version).toBe(2);

      const approved = await updateFrameApproval(frame.id, "approved");
      expect(approved.approvalStatus).toBe("approved");
    });

    it("should safely reorder grid frames without constraint violations", async () => {
      const project = await createProject({ title: "Reorder Test" });
      const grid = await createGrid({
        projectId: project.id,
        userPrompt: "Reorder Prompt",
        globalStyleJson: "{}",
        frames: [
          {
            frameIndex: 1,
            gridCoordinate: "(0,0)",
            shotType: "Shot 1",
            lensAndCamera: "50mm",
            safeZoneNotes: "",
            animaticMotionCue: "",
            directorNote: "",
            generationPrompt: "",
            imageUrl: "https://example.com/1.png",
            width: 1920,
            height: 1080,
          },
          {
            frameIndex: 2,
            gridCoordinate: "(0,1)",
            shotType: "Shot 2",
            lensAndCamera: "50mm",
            safeZoneNotes: "",
            animaticMotionCue: "",
            directorNote: "",
            generationPrompt: "",
            imageUrl: "https://example.com/2.png",
            width: 1920,
            height: 1080,
          },
        ],
      });

      const f1 = grid.frames[0];
      const f2 = grid.frames[1];

      // Swap positions
      const reordered = await reorderGridFrames(grid.id, [
        { frameId: f1.id, newFrameIndex: 2, newCoordinate: "(0,1)" },
        { frameId: f2.id, newFrameIndex: 1, newCoordinate: "(0,0)" },
      ]);

      expect(reordered.find((f) => f.id === f1.id)?.frameIndex).toBe(2);
      expect(reordered.find((f) => f.id === f2.id)?.frameIndex).toBe(1);
    });

    it("should branch grid from parent slot and link parent-child relation", async () => {
      const project = await createProject({ title: "Branching Test" });
      const parentGrid = await createGrid({
        projectId: project.id,
        userPrompt: "Master Storyboard",
        globalStyleJson: "{}",
      });

      const childGrid = await branchGrid(parentGrid.id, 5, {
        projectId: project.id,
        userPrompt: "Expanded Slot 5 Beat",
        globalStyleJson: "{}",
      });

      expect(childGrid.parentGridId).toBe(parentGrid.id);
      expect(childGrid.branchedFromSlot).toBe(5);

      const parentWithChildren = await getGridById(parentGrid.id);
      expect(parentWithChildren?.childGrids.length).toBe(1);
      expect(parentWithChildren?.childGrids[0].id).toBe(childGrid.id);
    });
  });

  describe("History & Undo/Redo Repository", () => {
    it("should record snapshots and query action history", async () => {
      const project = await createProject({ title: "History Test" });
      const grid = await createGrid({
        projectId: project.id,
        userPrompt: "Action Prompt",
        globalStyleJson: "{}",
      });

      const snapshot1 = [{ slot: 1, prompt: "Before edit" }];
      await recordActionSnapshot({
        gridId: grid.id,
        actionType: "inpaint_tile",
        snapshot: snapshot1,
      });

      const snapshot2 = [{ slot: 1, prompt: "After inpaint" }];
      await recordActionSnapshot({
        gridId: grid.id,
        actionType: "regenerate_tile",
        snapshot: snapshot2,
      });

      const history = await getGridHistory(grid.id);
      expect(history.length).toBe(2);
      expect(history[0].actionType).toBe("regenerate_tile");

      const latest = await getLatestSnapshot(grid.id);
      expect(latest?.actionType).toBe("regenerate_tile");
      expect(JSON.parse(latest?.snapshotJson ?? "[]")).toEqual(snapshot2);
    });
  });

  describe("UpscaledAsset Repository", () => {
    it("should persist 1K/2K/4K upscaled assets with metadata", async () => {
      const project = await createProject({ title: "Upscale Test" });
      const grid = await createGrid({
        projectId: project.id,
        userPrompt: "Upscale Base",
        globalStyleJson: "{}",
        frames: [
          {
            frameIndex: 1,
            gridCoordinate: "(0,0)",
            shotType: "Hero Portrait",
            lensAndCamera: "85mm f/1.4",
            safeZoneNotes: "",
            animaticMotionCue: "",
            directorNote: "",
            generationPrompt: "Hero",
            imageUrl: "https://example.com/base.png",
            width: 1920,
            height: 1080,
          },
        ],
      });

      const frame = grid.frames[0];
      const upscale = await createUpscaledAsset({
        frameId: frame.id,
        resolutionTier: "4K",
        format: "png",
        faceEnhance: true,
        width: 3840,
        height: 2160,
        imageUrl: "https://storage.gridforge.ai/upscaled/frame_1_4k.png",
        upscaleConfigJson: { denoise: 0.35, tileScale: 4 },
      });

      expect(upscale.id).toBeDefined();
      expect(upscale.resolutionTier).toBe("4K");
      expect(upscale.width).toBe(3840);

      const assets = await getUpscaledAssetsByFrame(frame.id);
      expect(assets.length).toBe(1);

      const byId = await getUpscaledAssetById(upscale.id);
      expect(byId?.frame.id).toBe(frame.id);
    });
  });

  describe("VideoTransition Repository", () => {
    it("should create and track start-to-end video transitions", async () => {
      const project = await createProject({ title: "Video Transition Test" });
      const grid = await createGrid({
        projectId: project.id,
        userPrompt: "Video Grid",
        globalStyleJson: "{}",
        frames: [
          {
            frameIndex: 1,
            gridCoordinate: "(0,0)",
            shotType: "Establishing Wide",
            lensAndCamera: "24mm",
            safeZoneNotes: "",
            animaticMotionCue: "",
            directorNote: "",
            generationPrompt: "Start",
            imageUrl: "https://example.com/v1.png",
            width: 1920,
            height: 1080,
          },
          {
            frameIndex: 2,
            gridCoordinate: "(0,1)",
            shotType: "Tight Close-Up",
            lensAndCamera: "85mm",
            safeZoneNotes: "",
            animaticMotionCue: "",
            directorNote: "",
            generationPrompt: "End",
            imageUrl: "https://example.com/v2.png",
            width: 1920,
            height: 1080,
          },
        ],
      });

      const startFrame = grid.frames[0];
      const endFrame = grid.frames[1];

      const video = await createVideoTransition({
        projectId: project.id,
        startFrameId: startFrame.id,
        endFrameId: endFrame.id,
        durationSeconds: 5,
        pacingStyle: "smooth_cinematic",
        includeFoley: true,
        foleyPrompt: "Distant thunder and neon hum",
        directorJson: { motionVector: "forward_push" },
        videoUrl: "https://storage.gridforge.ai/videos/trans_1.mp4",
      });

      expect(video.id).toBeDefined();
      expect(video.durationSeconds).toBe(5);
      expect(video.includeFoley).toBe(true);

      const list = await getVideoTransitionsByProject(project.id);
      expect(list.length).toBe(1);

      const updated = await updateVideoStatus(video.id, "rendering", "https://storage.gridforge.ai/videos/trans_1_final.mp4");
      expect(updated.status).toBe("rendering");

      // renderJson defaults to an empty object and is stored as given
      expect(video.renderJson).toBe("{}");
      const second = await createVideoTransition({
        projectId: project.id,
        startFrameId: startFrame.id,
        endFrameId: endFrame.id,
        renderJson: { requestKey: "abc", preset: "slow_burn" },
        videoUrl: "",
        status: "generating",
      });
      expect(JSON.parse(second.renderJson)).toEqual({ requestKey: "abc", preset: "slow_burn" });

      // updateVideoTransition changes only what it is given, and can clear the URL
      const kept = await updateVideoTransition(video.id, { status: "failed" });
      expect(kept.videoUrl).toBe("https://storage.gridforge.ai/videos/trans_1_final.mp4");
      const cleared = await updateVideoTransition(video.id, { videoUrl: "", renderJson: { error: "x" } });
      expect([cleared.status, cleared.videoUrl, cleared.renderJson]).toEqual(["failed", "", '{"error":"x"}']);

      const fromStart = await findVideoTransitionsByStartFrame(startFrame.id);
      expect(fromStart.map((row) => row.id).sort()).toEqual([video.id, second.id].sort());
      expect(fromStart[0].startFrame.frameIndex).toBe(startFrame.frameIndex);
      expect(await findVideoTransitionsByStartFrame(endFrame.id)).toEqual([]);
    });
  });

  describe("AssetLockerItem Repository", () => {
    it("should manage visual DNA items in Asset Locker", async () => {
      const asset = await createAssetLockerItem({
        name: "Commander Sarah Vance",
        category: "character",
        referenceImageUrl: "https://storage.gridforge.ai/assets/vance_ref.png",
        cutoutImageUrl: "https://storage.gridforge.ai/assets/vance_cutout.png",
        lockedVisualDna: {
          hair: "silver crop",
          eyes: "bionic left eye with blue ring",
          suit: "matte black tactical composite armor",
        },
      });

      expect(asset.id).toBeDefined();
      expect(asset.name).toBe("Commander Sarah Vance");

      const list = await listAssetLockerItems("character");
      expect(list.length).toBeGreaterThanOrEqual(1);

      const updated = await updateAssetLockerItem(asset.id, {
        name: "Commander Vance (Battle Damage)",
      });
      expect(updated.name).toBe("Commander Vance (Battle Damage)");

      await deleteAssetLockerItem(asset.id);
      const after = await getAssetLockerItemById(asset.id);
      expect(after).toBeNull();
    });
  });

  describe("CustomWorkflowPreset Repository", () => {
    it("should create and manage custom 9-slot presets", async () => {
      const slots = Array.from({ length: 9 }, (_, i) => ({
        slot: i + 1,
        shotType: `Custom Angle ${i + 1}`,
        focalLengthMm: 35 + i * 5,
      }));

      const preset = await createCustomPreset({
        name: "Sci-Fi Action Matrix",
        description: "Optimized 9-shot matrix for dynamic action sequences",
        slotsJson: slots,
      });

      expect(preset.id).toBeDefined();
      expect(preset.name).toBe("Sci-Fi Action Matrix");

      const presets = await listCustomPresets();
      expect(presets.length).toBeGreaterThanOrEqual(1);

      const fetched = await getCustomPresetById(preset.id);
      expect(JSON.parse(fetched?.slotsJson ?? "[]")).toHaveLength(9);

      await deleteCustomPreset(preset.id);
    });
  });

  describe("FrameComment Repository", () => {
    it("should create spatial pin comments and toggle resolution", async () => {
      const project = await createProject({ title: "Comment Test" });
      const grid = await createGrid({
        projectId: project.id,
        userPrompt: "Comment Frame Test",
        globalStyleJson: "{}",
        frames: [
          {
            frameIndex: 1,
            gridCoordinate: "(0,0)",
            shotType: "Wide",
            lensAndCamera: "35mm",
            safeZoneNotes: "",
            animaticMotionCue: "",
            directorNote: "",
            generationPrompt: "",
            imageUrl: "https://example.com/c1.png",
            width: 1920,
            height: 1080,
          },
        ],
      });

      const frame = grid.frames[0];
      const comment = await createFrameComment({
        frameId: frame.id,
        authorName: "Director Jane",
        posX: 0.65,
        posY: 0.42,
        body: "Make the rim light more intense here",
      });

      expect(comment.id).toBeDefined();
      expect(comment.posX).toBe(0.65);
      expect(comment.resolved).toBe(false);

      const comments = await getCommentsByFrame(frame.id);
      expect(comments.length).toBe(1);

      const resolved = await resolveComment(comment.id, true);
      expect(resolved.resolved).toBe(true);

      await deleteComment(comment.id);
      const after = await getCommentsByFrame(frame.id);
      expect(after.length).toBe(0);
    });
  });

  describe("ProviderUsageLog & Telemetry Repository", () => {
    it("should log usage telemetry and compute aggregated metrics", async () => {
      const project = await createProject({ title: "Telemetry Test" });

      await logProviderUsage({
        projectId: project.id,
        operation: "grid_llm",
        provider: "openai",
        latencyMs: 1420,
        estimatedUsd: 0.045,
      });

      await logProviderUsage({
        projectId: project.id,
        operation: "tile_image",
        provider: "fal",
        latencyMs: 3850,
        estimatedUsd: 0.025,
      });

      await logProviderUsage({
        projectId: project.id,
        operation: "upscale_4k",
        provider: "fal",
        latencyMs: 5120,
        estimatedUsd: 0.050,
      });

      const logs = await getProjectUsageLogs(project.id);
      expect(logs.length).toBe(3);

      const summary = await getProjectUsageSummary(project.id);
      expect(summary.totalCalls).toBe(3);
      expect(summary.totalEstimatedUsd).toBeCloseTo(0.12, 2);
      expect(summary.byProvider["fal"].calls).toBe(2);
      expect(summary.byProvider["openai"].calls).toBe(1);

      const globalSummary = await getGlobalUsageSummary();
      expect(globalSummary.totalCalls).toBeGreaterThanOrEqual(3);
    });
  });

  describe("Project Deletion Cascades", () => {
    it("should cascade delete grids, frames, and related records when project is deleted", async () => {
      const project = await createProject({ title: "Cascade Test" });
      const grid = await createGrid({
        projectId: project.id,
        userPrompt: "Cascade Grid",
        globalStyleJson: "{}",
        frames: [
          {
            frameIndex: 1,
            gridCoordinate: "(0,0)",
            shotType: "Wide",
            lensAndCamera: "35mm",
            safeZoneNotes: "",
            animaticMotionCue: "",
            directorNote: "",
            generationPrompt: "",
            imageUrl: "https://example.com/cascade.png",
            width: 1920,
            height: 1080,
          },
        ],
      });

      const frame = grid.frames[0];
      await createUpscaledAsset({
        frameId: frame.id,
        resolutionTier: "2K",
        width: 2560,
        height: 1440,
        imageUrl: "https://example.com/2k.png",
      });

      await createShareLink({
        projectId: project.id,
      });

      // Now delete project
      await deleteProject(project.id);

      const checkProject = await getProjectById(project.id);
      expect(checkProject).toBeNull();

      const checkGrid = await getGridById(grid.id);
      expect(checkGrid).toBeNull();

      const checkFrame = await getFrameById(frame.id);
      expect(checkFrame).toBeNull();
    });
  });
});
