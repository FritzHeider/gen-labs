import { ANIMATIC_FPS, formatTimecode24 } from "@/lib/grids/animatic-plan";

export interface SequenceTimelineTile {
  id: string;
  frameIndex: number;
  shotType?: string;
  imageUrl: string;
}

export interface SequenceTimelineSegment {
  index: number;
  fromTile: SequenceTimelineTile;
  toTile: SequenceTimelineTile;
  durationSec: number;
  startSec: number;
  endSec: number;
  startTimecode: string;
  endTimecode: string;
  frameCount: number;
}

export interface SequenceTimelineTick {
  sec: number;
  timecode: string;
  percent: number;
}

export interface SequenceTimelineLayout {
  segments: SequenceTimelineSegment[];
  totalDurationSec: number;
  totalFrames: number;
  totalTimecode: string;
  ticks: SequenceTimelineTick[];
}

function formatTimecodeAtFps(totalFrames: number, fps: number): string {
  if (fps === ANIMATIC_FPS) {
    return formatTimecode24(totalFrames);
  }
  const safeFps = Number.isFinite(fps) && fps > 0 ? Math.round(fps) : ANIMATIC_FPS;
  const safe = Number.isFinite(totalFrames) ? Math.max(0, Math.floor(totalFrames)) : 0;
  const ff = safe % safeFps;
  const totalSeconds = Math.floor(safe / safeFps);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);
  return [hh, mm, ss, ff].map((part) => String(part).padStart(2, "0")).join(":");
}

/**
 * Collapses adjacent items with the same `id` so the sequence queue always
 * satisfies `frameIds[i] !== frameIds[i + 1]`.
 */
export function collapseAdjacentSequenceDuplicates<T extends { id: string }>(
  queue: readonly T[]
): T[] {
  const result: T[] = [];
  for (const item of queue) {
    if (result.length === 0 || result[result.length - 1].id !== item.id) {
      result.push(item);
    }
  }
  return result;
}

/**
 * Moves a queued item one slot left or right, then collapses any newly adjacent
 * identical frame IDs. Out-of-bounds moves are safe no-ops.
 */
export function moveSequenceQueueItem<T extends { id: string }>(
  queue: readonly T[],
  index: number,
  direction: "left" | "right"
): T[] {
  if (index < 0 || index >= queue.length) {
    return [...queue];
  }
  const targetIndex = direction === "left" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= queue.length) {
    return [...queue];
  }
  const swapped = [...queue];
  const current = swapped[index];
  swapped[index] = swapped[targetIndex];
  swapped[targetIndex] = current;
  return collapseAdjacentSequenceDuplicates(swapped);
}

/**
 * Computes cumulative 24fps (or custom fps) clip segments, boundaries, and ruler ticks
 * for the ordered multi-clip keyframe queue.
 */
export function buildSequenceTimelineLayout(
  queue: readonly SequenceTimelineTile[],
  durationPerClip: number,
  fps = ANIMATIC_FPS
): SequenceTimelineLayout {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : ANIMATIC_FPS;
  const safeDuration = Number.isFinite(durationPerClip) && durationPerClip > 0 ? durationPerClip : 0;

  if (queue.length < 2 || safeDuration <= 0) {
    return {
      segments: [],
      totalDurationSec: 0,
      totalFrames: 0,
      totalTimecode: formatTimecodeAtFps(0, safeFps),
      ticks: [{ sec: 0, timecode: formatTimecodeAtFps(0, safeFps), percent: 0 }],
    };
  }

  const segments: SequenceTimelineSegment[] = [];
  for (let i = 0; i < queue.length - 1; i++) {
    const startSec = i * safeDuration;
    const endSec = (i + 1) * safeDuration;
    const startFrames = Math.round(startSec * safeFps);
    const endFrames = Math.round(endSec * safeFps);
    segments.push({
      index: i,
      fromTile: queue[i],
      toTile: queue[i + 1],
      durationSec: safeDuration,
      startSec,
      endSec,
      startTimecode: formatTimecodeAtFps(startFrames, safeFps),
      endTimecode: formatTimecodeAtFps(endFrames, safeFps),
      frameCount: Math.max(0, endFrames - startFrames),
    });
  }

  const totalDurationSec = segments.length * safeDuration;
  const totalFrames = Math.round(totalDurationSec * safeFps);
  const totalTimecode = formatTimecodeAtFps(totalFrames, safeFps);

  const ticks: SequenceTimelineTick[] = [];
  for (let i = 0; i <= segments.length; i++) {
    const sec = i * safeDuration;
    const frames = Math.round(sec * safeFps);
    ticks.push({
      sec,
      timecode: formatTimecodeAtFps(frames, safeFps),
      percent: totalDurationSec > 0 ? (sec / totalDurationSec) * 100 : 0,
    });
  }

  return {
    segments,
    totalDurationSec,
    totalFrames,
    totalTimecode,
    ticks,
  };
}

/**
 * Formats the A1 audio lane label for the visual timeline track.
 */
export function formatSequenceFoleySummary(
  generateFoleyAudio: boolean,
  foleyPrompt: string,
  segmentCount: number,
  totalDurationSec: number
): string {
  if (!generateFoleyAudio) {
    return "A1 Audio Muted (Video-only rough cut)";
  }
  const trimmed = foleyPrompt.trim();
  const durationLabel = totalDurationSec > 0 ? `${totalDurationSec}s` : "0s";
  if (trimmed) {
    return `A1 AI Foley (${durationLabel}): ${trimmed}`;
  }
  const clipsLabel = segmentCount === 1 ? "1 clip transition" : `${segmentCount} clip transitions`;
  return `A1 AI Foley (${durationLabel}): Auto-synthesized from ${clipsLabel}`;
}

/**
 * The Foley prompt a re-render of a finished sequence posts: only the prompt the creator typed.
 * A sequence's `foleyPrompt` also holds the cues synthesized from its clips, which must never be
 * sent back: they can exceed the request limit and would freeze the old cues as a fixed override
 * instead of being rebuilt from the re-rendered clips. Blank means "synthesize again".
 */
export function sequenceRerenderFoleyPrompt(sequence: {
  generateFoleyAudio: boolean;
  foleyPromptOverride?: string | null;
}): string {
  if (!sequence.generateFoleyAudio) return "";
  return typeof sequence.foleyPromptOverride === "string" ? sequence.foleyPromptOverride.trim() : "";
}
