import { describe, it, expect } from "vitest";
import {
  ALL_FRAME_INDEXES,
  ASSET_PRESENCE_MARKER,
  applyAssetPresenceToFrames,
  buildAssetPresenceClause,
  normalizeAssetPresence,
} from "@/lib/assets/presence";
import { buildGridDirectorPrompt, type AssetLockerToken } from "@/lib/ai/prompts";

const hero: AssetLockerToken = {
  name: "Mara",
  type: "character",
  visual_dna: "silver bob haircut, red flight jacket",
  present_in_frames: [1, 2, 3],
};
const robot: AssetLockerToken = {
  name: "Bolt",
  type: "mascot",
  visual_dna: "round yellow robot with one eye",
  present_in_frames: [3, 4],
};
const can: AssetLockerToken = { name: "Fizz Can", type: "product", visual_dna: "matte teal soda can" };

function frames() {
  return ALL_FRAME_INDEXES.map((index) => ({
    frame_index: index,
    generation_prompt: `Base prompt for frame ${index}.`,
    shot_type: "Wide",
  }));
}

describe("asset presence rules", () => {
  it("normalises both request shapes into explicit rules", () => {
    expect(normalizeAssetPresence({ assetLockerTokenIds: ["a", "b"] })).toEqual([
      { assetId: "a", frames: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
      { assetId: "b", frames: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
    ]);
    expect(
      normalizeAssetPresence({ assetLockerTokens: [{ assetId: "a", frames: [7, 2, 2] }, { assetId: "b" }] })
    ).toEqual([
      { assetId: "a", frames: [2, 7] },
      { assetId: "b", frames: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
    ]);
    expect(normalizeAssetPresence({})).toEqual([]);
  });

  it("names present tokens with their DNA and excluded tokens without it", () => {
    const clause = buildAssetPresenceClause(4, [hero, robot, can]);
    expect(clause.startsWith(ASSET_PRESENCE_MARKER)).toBe(true);
    expect(clause).toContain("Present in this frame: Bolt (mascot) — round yellow robot with one eye; Fizz Can (product) — matte teal soda can.");
    expect(clause).toContain("Must NOT appear in this frame: Mara (character).");
    expect(clause).not.toContain("silver bob");
  });

  it("writes the right tokens into each frame and keeps other fields", () => {
    const result = applyAssetPresenceToFrames(frames(), [hero, robot, can]);
    expect(result).toHaveLength(9);
    for (const frame of result) {
      const heroIn = [1, 2, 3].includes(frame.frame_index);
      const robotIn = [3, 4].includes(frame.frame_index);
      expect(frame.generation_prompt.startsWith(`Base prompt for frame ${frame.frame_index}.`)).toBe(true);
      expect(frame.generation_prompt.includes("silver bob haircut")).toBe(heroIn);
      expect(frame.generation_prompt.includes("round yellow robot")).toBe(robotIn);
      expect(frame.generation_prompt).toContain("matte teal soda can");
      expect(frame.shot_type).toBe("Wide");
    }
    expect(result[8].generation_prompt).toContain("Must NOT appear in this frame: Mara (character), Bolt (mascot).");
  });

  it("is idempotent and replaces an older clause", () => {
    const once = applyAssetPresenceToFrames(frames(), [hero, robot]);
    const twice = applyAssetPresenceToFrames(once, [hero, robot]);
    expect(twice).toEqual(once);

    const swapped = applyAssetPresenceToFrames(once, [can]);
    expect(swapped[0].generation_prompt).toBe(
      `Base prompt for frame 1.${ASSET_PRESENCE_MARKER} Present in this frame: Fizz Can (product) — matte teal soda can.`
    );
  });

  it("leaves frames untouched when there are no tokens", () => {
    const input = frames();
    expect(applyAssetPresenceToFrames(input, [])).toBe(input);
  });

  it("tells the director which frames each token is in", () => {
    const prompt = buildGridDirectorPrompt({
      user_prompt: "Launch ad",
      asset_locker_tokens: [hero, { ...can, present_in_frames: [...ALL_FRAME_INDEXES] }, { ...robot, present_in_frames: undefined }],
    });
    expect(prompt).toContain("Present in frames: 1, 2, 3\n  Must NOT appear in frames: 4, 5, 6, 7, 8, 9");
    expect(prompt).toContain("Present in frames: all 9 frames");
    expect(prompt.match(/Present in frames/g)).toHaveLength(2);
  });
});
