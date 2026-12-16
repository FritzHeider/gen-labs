import { describe, expect, it } from "vitest";
import {
  buildAnimaticFrameOverrides,
  buildNleExportUrl,
  buildNlePreviewEntries,
  fileNameFromDisposition,
} from "@/lib/grids/export-studio";
import { resolveKenBurnsMotion } from "@/lib/grids/animatic-plan";
import type { UpscaleRowLike } from "@/lib/grids/upscale-plan";

describe("export-studio helpers", () => {
  it("extracts filenames from Content-Disposition headers with fallback", () => {
    expect(
      fileNameFromDisposition('attachment; filename="gridforge_12345678_shotlist.pdf"', "fallback.pdf")
    ).toBe("gridforge_12345678_shotlist.pdf");
    expect(fileNameFromDisposition("attachment; filename=timeline.edl", "fallback.edl")).toBe(
      "timeline.edl"
    );
    expect(fileNameFromDisposition(null, "fallback.mp4")).toBe("fallback.mp4");
  });

  it("builds deterministic NLE export URLs with optional title and frameIndexes", () => {
    expect(
      buildNleExportUrl("grid_abc123", {
        format: "edl",
        durationPerFrame: 2.5,
        mediaSource: "tiles",
      })
    ).toBe("/api/grids/grid_abc123/export/nle?format=edl&durationPerFrame=2.5&mediaSource=tiles");

    expect(
      buildNleExportUrl("grid_abc123", {
        format: "fcpxml",
        durationPerFrame: 3,
        mediaSource: "best",
        title: "Canyon Sequence",
        frameIndexes: [1, 4, 9],
      })
    ).toBe(
      "/api/grids/grid_abc123/export/nle?format=fcpxml&durationPerFrame=3&mediaSource=best&title=Canyon+Sequence&frameIndexes=1%2C4%2C9"
    );
  });

  it("builds 24fps NLE preview entries matching quantization, cumulative timecodes, and best-upscale names", () => {
    const upscaleFor4: UpscaleRowLike = {
      resolutionTier: "4K",
      format: "png",
      faceEnhance: true,
      upscaleConfigJson: JSON.stringify({
        sourceImageUrl: "/media/grids/g1/frame_4.webp",
      }),
      createdAt: "2026-12-16T00:00:00.000Z",
    };

    const slots = [
      {
        frameIndex: 1,
        shotType: "Establishing Wide",
        imageUrl: "/media/grids/g1/frame_1.webp",
        animaticMotionCue: "Slow dolly pan left",
      },
      {
        frameIndex: 4,
        shotType: "Hero Close-Up",
        imageUrl: "/media/grids/g1/frame_4.webp",
        animaticMotionCue: "Pull back reveal",
        bestUpscale: upscaleFor4,
      },
      {
        frameIndex: 9,
        shotType: "High Angle Exit",
        imageUrl: "/media/grids/g1/frame_9.webp",
        animaticMotionCue: "Static locked-off hold",
      },
    ];

    const entries = buildNlePreviewEntries(
      slots,
      [1, 4, 9],
      2.5,
      "best",
      "auto",
      { 9: "tilt_up" }
    );

    expect(entries).toHaveLength(3);
    expect(entries[0]).toEqual({
      eventNumber: "001",
      slot: 1,
      clipName: "01_establishing-wide_tile.webp",
      shotType: "Establishing Wide",
      tcIn: "00:00:00:00",
      tcOut: "00:00:02:12",
      frameCount: 60,
      motionLabel: "Pan Left",
      resolvedMotion: "pan_left",
    });

    expect(entries[1]).toEqual({
      eventNumber: "002",
      slot: 4,
      clipName: "04_hero-close-up_4K_face.png",
      shotType: "Hero Close-Up",
      tcIn: "00:00:02:12",
      tcOut: "00:00:05:00",
      frameCount: 60,
      motionLabel: "Pull Back (Zoom Out)",
      resolvedMotion: "pull_back",
    });

    expect(entries[2]).toEqual({
      eventNumber: "003",
      slot: 9,
      clipName: "09_high-angle-exit_tile.webp",
      shotType: "High Angle Exit",
      tcIn: "00:00:05:00",
      tcOut: "00:00:07:12",
      frameCount: 60,
      motionLabel: "Tilt Up",
      resolvedMotion: "tilt_up",
    });

    // When mediaSource is "tiles", upscales are ignored
    const tileOnlyEntries = buildNlePreviewEntries(slots, [4], 2.5, "tiles", "push_in", {});
    expect(tileOnlyEntries[0].clipName).toBe("04_hero-close-up_tile.webp");
    expect(tileOnlyEntries[0].resolvedMotion).toBe("push_in");
  });
  it("sends only the per-frame moves that differ from the default, so the MP4 matches the preview", () => {
    // "Use Default / Auto" is never an override: the server would resolve it from the frame cue
    expect(buildAnimaticFrameOverrides([1, 2, 3], { 3: "auto" }, "pan_left")).toEqual([]);
    expect(buildAnimaticFrameOverrides([1, 2, 3], {}, "pan_left")).toEqual([]);
    expect(buildAnimaticFrameOverrides([1, 2, 3], { 2: "pan_left" }, "pan_left")).toEqual([]);

    // Real overrides are kept in selection order; unselected frames are left out
    expect(
      buildAnimaticFrameOverrides([4, 1, 2], { 1: "tilt_up", 2: "auto", 4: "static", 9: "push_in" }, "pan_left")
    ).toEqual([
      { frameIndex: 4, motion: "static" },
      { frameIndex: 1, motion: "tilt_up" },
    ]);
    expect(buildAnimaticFrameOverrides([1, 2], { 1: "tilt_up", 2: "auto" }, "auto")).toEqual([
      { frameIndex: 1, motion: "tilt_up" },
    ]);

    // What the server renders from the request (override ?? default, then the cue) is what the preview shows
    const slots = [1, 2, 3].map((frameIndex) => ({
      frameIndex,
      shotType: "Wide",
      imageUrl: `/media/grids/g1/frame_${frameIndex}.webp`,
      animaticMotionCue: frameIndex === 3 ? "" : "Slow pull back reveal",
    }));
    for (const defaultMotion of ["pan_left", "auto", "static"] as const) {
      const frameMotions = { 2: "tilt_up", 3: "auto" } as const;
      const overrides = new Map(
        buildAnimaticFrameOverrides([1, 2, 3], frameMotions, defaultMotion).map((o) => [o.frameIndex, o.motion])
      );
      const rendered = slots.map((slot) =>
        resolveKenBurnsMotion(overrides.get(slot.frameIndex) ?? defaultMotion, slot.animaticMotionCue)
      );
      const previewed = buildNlePreviewEntries(slots, [1, 2, 3], 2.5, "tiles", defaultMotion, frameMotions).map(
        (entry) => entry.resolvedMotion
      );
      expect(rendered).toEqual(previewed);
    }
    expect(
      buildNlePreviewEntries(slots, [3], 2.5, "tiles", "pan_left", { 3: "auto" })[0].resolvedMotion
    ).toBe("pan_left");
  });
});
