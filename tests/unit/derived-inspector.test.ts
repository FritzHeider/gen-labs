import { describe, it, expect } from "vitest";
import {
  createDerivedInspectorReducer,
  createDerivedInspectorState,
  derivedTargetKey,
  type DerivedInspectorAction,
  type DerivedInspectorState,
} from "@/lib/grids/derived-inspector";

interface Output {
  url: string;
}
interface Outputs {
  depth: Output | null;
  cutout: Output | null;
}

const EMPTY: Outputs = { depth: null, cutout: null };
const reducer = createDerivedInspectorReducer<Outputs>(EMPTY);

function run(actions: DerivedInspectorAction<Outputs>[]): DerivedInspectorState<Outputs> {
  return actions.reduce(reducer, createDerivedInspectorState(EMPTY));
}

const TILE_3 = derivedTargetKey("frame-3", "/media/g/frame_3.webp") as string;
const TILE_5 = derivedTargetKey("frame-5", "/media/g/frame_5.webp") as string;
const TILE_3_OUTPUTS: Outputs = { depth: { url: "/d/3-depth.png" }, cutout: { url: "/d/3-cutout.png" } };

describe("derived-inspector (task 9.4): depth & cutout state of the inpaint modal", () => {
  describe("derivedTargetKey", () => {
    it("is null without a tile and changes with the tile or its picture", () => {
      expect(derivedTargetKey(null, "/a.webp")).toBeNull();
      expect(derivedTargetKey("f1", "/a.webp")).toBe(derivedTargetKey("f1", "/a.webp"));
      expect(derivedTargetKey("f1", "/a.webp")).not.toBe(derivedTargetKey("f2", "/a.webp"));
      expect(derivedTargetKey("f1", "/a.webp")).not.toBe(derivedTargetKey("f1", "/b.webp"));
      expect(derivedTargetKey("f1", null)).not.toBeNull();
    });
  });

  describe("status loads", () => {
    it("shows the loaded outputs of the current tile", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: TILE_3_OUTPUTS },
      ]);
      expect(state.derived).toEqual(TILE_3_OUTPUTS);
      expect(state.loading).toBe(false);
      expect(state.error).toBeNull();
    });

    it("clears the previous tile's outputs as soon as another tile is selected", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: TILE_3_OUTPUTS },
        { type: "load-started", target: TILE_5, loadId: 2 },
      ]);
      expect(state.target).toBe(TILE_5);
      expect(state.derived).toEqual(EMPTY);
      expect(state.loading).toBe(true);
    });

    it("keeps the new tile empty when its status load fails", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: TILE_3_OUTPUTS },
        { type: "load-started", target: TILE_5, loadId: 2 },
        { type: "load-failed", loadId: 2, message: "Could not load depth map and cutout (HTTP 500)" },
      ]);
      expect(state.derived).toEqual(EMPTY);
      expect(state.loading).toBe(false);
      expect(state.error).toBe("Could not load depth map and cutout (HTTP 500)");
    });

    it("clears the outputs when the tile's picture changes (inpaint applied)", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: TILE_3_OUTPUTS },
        { type: "load-started", target: derivedTargetKey("frame-3", "/media/g/frame_3.v2.webp"), loadId: 2 },
      ]);
      expect(state.derived).toEqual(EMPTY);
    });

    it("clears everything when the modal closes and again shows nothing on reopen until loaded", () => {
      const closed = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: TILE_3_OUTPUTS },
        { type: "load-started", target: null, loadId: 2 },
      ]);
      expect(closed.derived).toEqual(EMPTY);
      expect(closed.loading).toBe(false);

      const reopened = reducer(closed, { type: "load-started", target: TILE_3, loadId: 3 });
      expect(reopened.derived).toEqual(EMPTY);
      expect(reopened.loading).toBe(true);
    });

    it("ignores the late response of a superseded load", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-started", target: TILE_5, loadId: 2 },
        { type: "load-succeeded", loadId: 1, derived: TILE_3_OUTPUTS },
        { type: "load-failed", loadId: 1, message: "late failure of tile 3" },
      ]);
      expect(state.derived).toEqual(EMPTY);
      expect(state.loading).toBe(true);
      expect(state.error).toBeNull();
    });

    it("ignores a response that arrives after the modal closed", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-started", target: null, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: TILE_3_OUTPUTS },
      ]);
      expect(state.derived).toEqual(EMPTY);
    });
  });

  describe("extractions", () => {
    it("merges the stored outputs into the current tile and releases the busy flag", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: { depth: { url: "/d/3-depth.png" }, cutout: null } },
        { type: "extract-started" },
        {
          type: "extract-settled",
          target: TILE_3,
          derived: { depth: null, cutout: { url: "/d/3-cutout.png" } },
          error: null,
        },
      ]);
      expect(state.busy).toBe(false);
      expect(state.derived).toEqual(TILE_3_OUTPUTS);
      expect(state.reloadNonce).toBe(0);
    });

    it("releases the busy flag when the tile was switched during the extraction, without showing its outputs", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: EMPTY },
        { type: "extract-started" },
        { type: "load-started", target: TILE_5, loadId: 2 },
        { type: "load-succeeded", loadId: 2, derived: EMPTY },
        { type: "extract-settled", target: TILE_3, derived: TILE_3_OUTPUTS, error: null },
      ]);
      expect(state.busy).toBe(false);
      expect(state.target).toBe(TILE_5);
      expect(state.derived).toEqual(EMPTY);
      expect(state.error).toBeNull();
    });

    it("releases the busy flag when the modal was closed during the extraction", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "extract-started" },
        { type: "load-started", target: null, loadId: 2 },
        { type: "extract-settled", target: TILE_3, derived: TILE_3_OUTPUTS, error: null },
      ]);
      expect(state.busy).toBe(false);
      expect(state.derived).toEqual(EMPTY);
    });

    it("releases the busy flag when the picture changed during the extraction", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "extract-started" },
        { type: "load-started", target: derivedTargetKey("frame-3", "/media/g/frame_3.v2.webp"), loadId: 2 },
        { type: "extract-settled", target: TILE_3, derived: TILE_3_OUTPUTS, error: "provider failed" },
      ]);
      expect(state.busy).toBe(false);
      expect(state.derived).toEqual(EMPTY);
      expect(state.error).toBeNull();
    });

    it("keeps the result and re-fetches the status when the same tile was reopened mid-extraction", () => {
      const reopened = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: EMPTY },
        { type: "extract-started" },
        { type: "load-started", target: null, loadId: 2 },
        { type: "load-started", target: TILE_3, loadId: 3 },
        { type: "extract-settled", target: TILE_3, derived: TILE_3_OUTPUTS, error: null },
      ]);
      expect(reopened.busy).toBe(false);
      expect(reopened.derived).toEqual(TILE_3_OUTPUTS);
      // Load 3 began before the outputs were stored, so its answer cannot be trusted.
      expect(reopened.reloadNonce).toBe(1);

      const reloaded = [
        { type: "load-started", target: TILE_3, loadId: 4 } as const,
        { type: "load-succeeded", loadId: 3, derived: EMPTY } as const,
      ].reduce(reducer, reopened);
      expect(reloaded.derived).toEqual(TILE_3_OUTPUTS);
      expect(reloaded.loading).toBe(true);
    });

    it("reports a failure on the tile it belongs to and keeps partial outputs the server stored", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: EMPTY },
        { type: "extract-started" },
        {
          type: "extract-settled",
          target: TILE_3,
          derived: { depth: { url: "/d/3-depth.png" }, cutout: null },
          error: "Cutout provider failed",
        },
      ]);
      expect(state.busy).toBe(false);
      expect(state.error).toBe("Cutout provider failed");
      expect(state.derived).toEqual({ depth: { url: "/d/3-depth.png" }, cutout: null });
    });

    it("releases the busy flag after a failure that stored nothing", () => {
      const state = run([
        { type: "load-started", target: TILE_3, loadId: 1 },
        { type: "load-succeeded", loadId: 1, derived: TILE_3_OUTPUTS },
        { type: "extract-started" },
        { type: "extract-settled", target: TILE_3, derived: null, error: "Failed to fetch" },
      ]);
      expect(state.busy).toBe(false);
      expect(state.error).toBe("Failed to fetch");
      expect(state.derived).toEqual(TILE_3_OUTPUTS);
    });
  });
});
