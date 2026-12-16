import { describe, it, expect } from "vitest";
import {
  GRID_DIRECTOR_SYSTEM_PROMPT,
  SCRIPT_BREAKDOWN_REQUEST_MARKER,
  SCRIPT_BREAKDOWN_SYSTEM_PROMPT,
  SCRIPT_SCENE_REQUEST_MARKER,
  ScriptBreakdownOutputSchema,
  buildGridDirectorPrompt,
  buildScriptBreakdownPrompt,
} from "@/lib/ai/prompts";
import { ParseScriptToGridsRequestSchema } from "@/lib/scripts";

function makeBeat(index: number) {
  return {
    beat_index: index,
    beat_title: `Beat ${index} Title`,
    visual_action: `Character performs action ${index} across the corridor.`,
    dialogue_cue: index === 1 ? "We move at dusk." : "",
    camera_suggestion: "35mm medium tracking shot",
    mood: "tense",
  };
}

function makeScene(sceneIndex: number) {
  return {
    scene_index: sceneIndex,
    scene_title: `Scene ${sceneIndex} Title`,
    scene_summary: `Summary for scene ${sceneIndex}.`,
    location_and_time: `INT. LAB ${sceneIndex} - NIGHT`,
    dialogue_or_vo: "We move at dusk.",
    beats: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(makeBeat),
  };
}

const VALID_CONTINUITY = {
  subject_dna: "Elena in matte navy hazard parka",
  environment_dna: "Rain-slicked basalt research station",
  lighting_and_lut: "Teal dusk key with warm tungsten practicals",
  visual_style: "Anamorphic 35mm filmic pre-production",
};

describe("Task 7.1: Script-to-Grid Prompt & Schema Unit Tests", () => {
  describe("ScriptBreakdownOutputSchema", () => {
    it("accepts valid 1..6 scenes with exactly 9 unique beats each", () => {
      const parsed = ScriptBreakdownOutputSchema.parse({
        script_title: "Signal at Obsidian Ridge",
        detected_format: "screenplay",
        global_continuity: VALID_CONTINUITY,
        scenes: [makeScene(1), makeScene(2)],
      });
      expect(parsed.scenes).toHaveLength(2);
      expect(parsed.scenes[0].beats).toHaveLength(9);
      expect(parsed.detected_format).toBe("screenplay");
    });

    it("rejects empty scenes or more than 6 scenes", () => {
      expect(() =>
        ScriptBreakdownOutputSchema.parse({
          script_title: "Empty",
          detected_format: "youtube",
          global_continuity: VALID_CONTINUITY,
          scenes: [],
        })
      ).toThrow();

      expect(() =>
        ScriptBreakdownOutputSchema.parse({
          script_title: "Too Many",
          detected_format: "commercial",
          global_continuity: VALID_CONTINUITY,
          scenes: [1, 2, 3, 4, 5, 6, 7].map(makeScene),
        })
      ).toThrow();
    });

    it("rejects non-sequential or duplicate scene indexes", () => {
      expect(() =>
        ScriptBreakdownOutputSchema.parse({
          script_title: "Gap",
          detected_format: "screenplay",
          global_continuity: VALID_CONTINUITY,
          scenes: [makeScene(1), makeScene(3)],
        })
      ).toThrow(/sequential/i);

      expect(() =>
        ScriptBreakdownOutputSchema.parse({
          script_title: "Duplicate",
          detected_format: "screenplay",
          global_continuity: VALID_CONTINUITY,
          scenes: [makeScene(1), makeScene(1)],
        })
      ).toThrow(/Duplicate scene_index/i);
    });

    it("rejects scenes without exactly 9 unique beats", () => {
      const badBeats = makeScene(1);
      badBeats.beats = badBeats.beats.slice(0, 8);
      expect(() =>
        ScriptBreakdownOutputSchema.parse({
          script_title: "Eight Beats",
          detected_format: "screenplay",
          global_continuity: VALID_CONTINUITY,
          scenes: [badBeats],
        })
      ).toThrow();

      const dupBeats = makeScene(1);
      dupBeats.beats[8] = { ...dupBeats.beats[8], beat_index: 1 };
      expect(() =>
        ScriptBreakdownOutputSchema.parse({
          script_title: "Dup Beats",
          detected_format: "screenplay",
          global_continuity: VALID_CONTINUITY,
          scenes: [dupBeats],
        })
      ).toThrow(/Duplicate beat_index/i);
    });
  });

  describe("Prompt Builders & Verbatim Grid Director Preservation", () => {
    it("contains Script Supervisor role and all 3 supported script formats in system prompt", () => {
      expect(SCRIPT_BREAKDOWN_SYSTEM_PROMPT).toContain("Narrative Script Supervisor");
      expect(SCRIPT_BREAKDOWN_SYSTEM_PROMPT).toContain("screenplay");
      expect(SCRIPT_BREAKDOWN_SYSTEM_PROMPT).toContain("youtube");
      expect(SCRIPT_BREAKDOWN_SYSTEM_PROMPT).toContain("commercial");
    });

    it("builds script breakdown prompt with markers, settings, tokens, and script text", () => {
      const prompt = buildScriptBreakdownPrompt({
        scriptText: "INT. HANGAR - NIGHT\nPilot checks the radar.",
        scriptFormat: "screenplay",
        maxGrids: 4,
        workflowPreset: "narrative_storyboard",
        aspectRatio: "2.39:1",
        colorLut: "cinematic_teal_orange",
        assetLockerTokens: [
          {
            name: "Elena",
            type: "character",
            visual_dna: "Navy hazard jacket, short dark hair",
            trigger_token: "elena",
          },
        ],
      });

      expect(prompt).toContain(SCRIPT_BREAKDOWN_REQUEST_MARKER);
      expect(prompt).toContain("Script Format: screenplay");
      expect(prompt).toContain("Max Grids: 4");
      expect(prompt).toContain("Workflow Preset: narrative_storyboard");
      expect(prompt).toContain("Aspect Ratio: 2.39:1");
      expect(prompt).toContain("Color LUT: cinematic_teal_orange");
      expect(prompt).toContain('Name: "Elena"');
      expect(prompt).toContain("INT. HANGAR - NIGHT");
    });

    it("injects script_scene_context into buildGridDirectorPrompt without altering GRID_DIRECTOR_SYSTEM_PROMPT", () => {
      const scene = makeScene(2);
      const userPrompt = buildGridDirectorPrompt({
        user_prompt: "Scene 2",
        workflow_preset: "narrative_storyboard",
        aspect_ratio: "16:9",
        color_lut: "Natural",
        script_scene_context: {
          script_title: "Obsidian Signal",
          detected_format: "screenplay",
          scene_index: 2,
          total_scenes: 3,
          scene_title: scene.scene_title,
          scene_summary: scene.scene_summary,
          location_and_time: scene.location_and_time,
          dialogue_or_vo: scene.dialogue_or_vo,
          global_continuity: VALID_CONTINUITY,
          beats: scene.beats,
        },
      });

      expect(userPrompt).toContain(SCRIPT_SCENE_REQUEST_MARKER);
      expect(userPrompt).toContain('Script Title: "Obsidian Signal"');
      expect(userPrompt).toContain('Scene 2 of 3: "Scene 2 Title"');
      expect(userPrompt).toContain("Beat 1 (Beat 1 Title)");
      expect(userPrompt).toContain("Beat 9 (Beat 9 Title)");
      expect(userPrompt).toContain("subject_dna: Elena in matte navy hazard parka");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("MODE A: `\"cinematic_default\"`");
      expect(GRID_DIRECTOR_SYSTEM_PROMPT).toContain("Single-Tile Regeneration");
    });
  });

  describe("ParseScriptToGridsRequestSchema", () => {
    it("enforces script length, maxGrids range, custom preset, asset tokens, and strict keys", () => {
      const valid = ParseScriptToGridsRequestSchema.parse({
        projectId: "proj-1",
        scriptText: "INT. LAB - NIGHT\nElena calibrates the glowing obsidian beacon.",
      });
      expect(valid.scriptFormat).toBe("auto");
      expect(valid.maxGrids).toBe(3);
      expect(valid.workflowPreset).toBe("narrative_storyboard");
      expect(valid.planOnly).toBe(false);

      expect(() =>
        ParseScriptToGridsRequestSchema.parse({
          projectId: "proj-1",
          scriptText: "Too short",
        })
      ).toThrow();

      expect(() =>
        ParseScriptToGridsRequestSchema.parse({
          projectId: "proj-1",
          scriptText: "INT. LAB - NIGHT\nElena calibrates the glowing obsidian beacon.",
          maxGrids: 7,
        })
      ).toThrow();

      expect(() =>
        ParseScriptToGridsRequestSchema.parse({
          projectId: "proj-1",
          scriptText: "INT. LAB - NIGHT\nElena calibrates the glowing obsidian beacon.",
          workflowPreset: "custom",
        })
      ).toThrow(/customPresetId/);

      expect(() =>
        ParseScriptToGridsRequestSchema.parse({
          projectId: "proj-1",
          scriptText: "INT. LAB - NIGHT\nElena calibrates the glowing obsidian beacon.",
          assetLockerTokenIds: ["a1"],
          assetLockerTokens: [{ assetId: "a1" }],
        })
      ).toThrow(/not both/);

      expect(() =>
        ParseScriptToGridsRequestSchema.parse({
          projectId: "proj-1",
          scriptText: "INT. LAB - NIGHT\nElena calibrates the glowing obsidian beacon.",
          selectedSceneIndexes: [1, 1],
        })
      ).toThrow(/repeat/);

      expect(() =>
        ParseScriptToGridsRequestSchema.parse({
          projectId: "proj-1",
          scriptText: "INT. LAB - NIGHT\nElena calibrates the glowing obsidian beacon.",
          unexpectedFlag: true,
        })
      ).toThrow();
    });
  });
});
