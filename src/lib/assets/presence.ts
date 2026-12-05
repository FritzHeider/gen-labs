import type { AssetLockerToken } from "@/lib/ai/prompts";
import type { AssetPresenceRule } from "./types";

export const ALL_FRAME_INDEXES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** Marks the start of the presence clause inside a frame's generation prompt. */
export const ASSET_PRESENCE_MARKER = " [Asset Locker]";

const MAX_DNA_CHARS_PER_TOKEN = 600;

export interface AssetTokenRequest {
  assetId: string;
  frames?: number[];
}

/**
 * Turns the two request shapes (`assetLockerTokens` with optional frame lists, or the
 * `assetLockerTokenIds` shorthand meaning "all 9 frames") into explicit presence rules.
 */
export function normalizeAssetPresence(input: {
  assetLockerTokens?: AssetTokenRequest[];
  assetLockerTokenIds?: string[];
}): AssetPresenceRule[] {
  if (input.assetLockerTokens && input.assetLockerTokens.length > 0) {
    return input.assetLockerTokens.map((token) => ({
      assetId: token.assetId,
      frames:
        token.frames && token.frames.length > 0
          ? [...new Set(token.frames)].sort((a, b) => a - b)
          : [...ALL_FRAME_INDEXES],
    }));
  }
  return (input.assetLockerTokenIds ?? []).map((assetId) => ({
    assetId,
    frames: [...ALL_FRAME_INDEXES],
  }));
}

function tokenFrames(token: AssetLockerToken): readonly number[] {
  return token.present_in_frames && token.present_in_frames.length > 0
    ? token.present_in_frames
    : ALL_FRAME_INDEXES;
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_DNA_CHARS_PER_TOKEN ? `${flat.slice(0, MAX_DNA_CHARS_PER_TOKEN)}…` : flat;
}

/** Builds the presence clause for one frame, or an empty string when no tokens are in play. */
export function buildAssetPresenceClause(frameIndex: number, tokens: AssetLockerToken[]): string {
  if (tokens.length === 0) return "";
  const present = tokens.filter((token) => tokenFrames(token).includes(frameIndex));
  const absent = tokens.filter((token) => !tokenFrames(token).includes(frameIndex));

  const parts: string[] = [];
  if (present.length > 0) {
    parts.push(
      `Present in this frame: ${present
        .map((token) => `${token.name} (${token.type}) — ${clip(token.visual_dna)}`)
        .join("; ")}.`
    );
  }
  if (absent.length > 0) {
    parts.push(
      `Must NOT appear in this frame: ${absent.map((token) => `${token.name} (${token.type})`).join(", ")}.`
    );
  }
  return `${ASSET_PRESENCE_MARKER} ${parts.join(" ")}`;
}

/**
 * Writes each frame's asset presence rules into its generation prompt, so the rules hold
 * regardless of how closely the director model followed them. Applying it twice gives the
 * same result as applying it once: an existing clause is replaced, not stacked.
 */
export function applyAssetPresenceToFrames<T extends { frame_index: number; generation_prompt: string }>(
  frames: T[],
  tokens: AssetLockerToken[]
): T[] {
  if (tokens.length === 0) return frames;
  return frames.map((frame) => {
    const markerAt = frame.generation_prompt.indexOf(ASSET_PRESENCE_MARKER);
    const basePrompt =
      markerAt >= 0 ? frame.generation_prompt.slice(0, markerAt) : frame.generation_prompt;
    return {
      ...frame,
      generation_prompt: `${basePrompt.trimEnd()}${buildAssetPresenceClause(frame.frame_index, tokens)}`,
    };
  });
}
