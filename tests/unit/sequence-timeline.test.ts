import { describe, expect, it } from "vitest";
import {
  SequenceTimelineTile,
  buildSequenceTimelineLayout,
  collapseAdjacentSequenceDuplicates,
  formatSequenceFoleySummary,
  moveSequenceQueueItem,
  sequenceRerenderFoleyPrompt,
} from "@/lib/videos/sequence-timeline";

const TILE_1: SequenceTimelineTile = {
  id: "frame-1",
  frameIndex: 1,
  shotType: "Establishing Wide",
  imageUrl: "/media/grids/g1/frame_1.webp",
};

const TILE_4: SequenceTimelineTile = {
  id: "frame-4",
  frameIndex: 4,
  shotType: "Medium Tracking",
  imageUrl: "/media/grids/g1/frame_4.webp",
};

const TILE_5: SequenceTimelineTile = {
  id: "frame-5",
  frameIndex: 5,
  shotType: "Hero Close-Up",
  imageUrl: "/media/grids/g1/frame_5.webp",
};

const TILE_9: SequenceTimelineTile = {
  id: "frame-9",
  frameIndex: 9,
  shotType: "Reverse Reveal",
  imageUrl: "/media/grids/g1/frame_9.webp",
};

describe("sequence-timeline helpers", () => {
  it("collapses adjacent duplicate frame IDs while preserving non-adjacent repeats", () => {
    const collapsed = collapseAdjacentSequenceDuplicates([
      TILE_1,
      TILE_1,
      TILE_4,
      TILE_1,
      TILE_1,
      TILE_5,
    ]);
    expect(collapsed.map((t) => t.id)).toEqual(["frame-1", "frame-4", "frame-1", "frame-5"]);
  });

  it("moves queue items left/right, guards bounds, and collapses newly adjacent duplicates", () => {
    const queue = [TILE_1, TILE_4, TILE_5];
    expect(moveSequenceQueueItem(queue, 0, "left").map((t) => t.id)).toEqual([
      "frame-1",
      "frame-4",
      "frame-5",
    ]);
    expect(moveSequenceQueueItem(queue, 2, "right").map((t) => t.id)).toEqual([
      "frame-1",
      "frame-4",
      "frame-5",
    ]);
    expect(moveSequenceQueueItem(queue, 0, "right").map((t) => t.id)).toEqual([
      "frame-4",
      "frame-1",
      "frame-5",
    ]);
    expect(moveSequenceQueueItem(queue, 2, "left").map((t) => t.id)).toEqual([
      "frame-1",
      "frame-5",
      "frame-4",
    ]);

    // A -> B -> A: moving A(0) right produces B -> A -> A, which collapses to B -> A
    const sandwich = [TILE_1, TILE_4, TILE_1];
    expect(moveSequenceQueueItem(sandwich, 0, "right").map((t) => t.id)).toEqual([
      "frame-4",
      "frame-1",
    ]);
  });

  it("builds cumulative 24fps timeline segments and ruler ticks for 3s and 5s clips", () => {
    const emptyLayout = buildSequenceTimelineLayout([TILE_1], 5);
    expect(emptyLayout.segments).toEqual([]);
    expect(emptyLayout.totalDurationSec).toBe(0);
    expect(emptyLayout.totalFrames).toBe(0);
    expect(emptyLayout.totalTimecode).toBe("00:00:00:00");
    expect(emptyLayout.ticks).toEqual([{ sec: 0, timecode: "00:00:00:00", percent: 0 }]);

    const layout5s = buildSequenceTimelineLayout([TILE_1, TILE_4, TILE_5, TILE_9], 5);
    expect(layout5s.segments).toHaveLength(3);
    expect(layout5s.totalDurationSec).toBe(15);
    expect(layout5s.totalFrames).toBe(360);
    expect(layout5s.totalTimecode).toBe("00:00:15:00");
    expect(layout5s.segments.map((s) => `${s.startTimecode}-${s.endTimecode}`)).toEqual([
      "00:00:00:00-00:00:05:00",
      "00:00:05:00-00:00:10:00",
      "00:00:10:00-00:00:15:00",
    ]);
    expect(layout5s.ticks.map((t) => t.timecode)).toEqual([
      "00:00:00:00",
      "00:00:05:00",
      "00:00:10:00",
      "00:00:15:00",
    ]);

    const layout3s = buildSequenceTimelineLayout([TILE_1, TILE_4, TILE_5], 3);
    expect(layout3s.segments).toHaveLength(2);
    expect(layout3s.totalDurationSec).toBe(6);
    expect(layout3s.totalFrames).toBe(144);
    expect(layout3s.totalTimecode).toBe("00:00:06:00");
    expect(layout3s.ticks[2]).toEqual({ sec: 6, timecode: "00:00:06:00", percent: 100 });
  });

  it("formats A1 AI Foley summary labels for muted, auto, and custom prompt modes", () => {
    expect(formatSequenceFoleySummary(false, "rain", 3, 15)).toBe(
      "A1 Audio Muted (Video-only rough cut)"
    );
    expect(formatSequenceFoleySummary(true, "  ", 1, 5)).toBe(
      "A1 AI Foley (5s): Auto-synthesized from 1 clip transition"
    );
    expect(formatSequenceFoleySummary(true, "", 3, 15)).toBe(
      "A1 AI Foley (15s): Auto-synthesized from 3 clip transitions"
    );
    expect(formatSequenceFoleySummary(true, "  Low reactor hum and distant wind  ", 2, 10)).toBe(
      "A1 AI Foley (10s): Low reactor hum and distant wind"
    );
  });

  it("re-renders with the creator's Foley prompt only, never the synthesized cues", () => {
    expect(
      sequenceRerenderFoleyPrompt({ generateFoleyAudio: true, foleyPromptOverride: "  Low reactor hum  " })
    ).toBe("Low reactor hum");
    expect(sequenceRerenderFoleyPrompt({ generateFoleyAudio: true, foleyPromptOverride: null })).toBe("");
    expect(sequenceRerenderFoleyPrompt({ generateFoleyAudio: true })).toBe("");
    expect(
      sequenceRerenderFoleyPrompt({ generateFoleyAudio: false, foleyPromptOverride: "Low reactor hum" })
    ).toBe("");
  });
});
