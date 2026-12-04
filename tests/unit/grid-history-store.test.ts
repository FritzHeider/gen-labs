import { describe, it, expect, beforeEach } from "vitest";
import { useGridHistoryStore } from "@/stores/grid-history-store";

const state = () => useGridHistoryStore.getState();

describe("grid history store (undo/redo command stack)", () => {
  beforeEach(() => {
    state().reset("grid-1");
  });

  it("starts empty and binds to the grid", () => {
    expect(state()).toMatchObject({ gridId: "grid-1", undoStack: [], redoStack: [], pending: false });
  });

  it("recordAction pushes on undo and clears redo", async () => {
    state().recordAction("a1");
    await state().undo(async () => "r1");
    expect(state().redoStack).toEqual(["r1"]);

    state().recordAction("a2");
    expect(state().undoStack).toEqual(["a2"]);
    expect(state().redoStack).toEqual([]);
  });

  it("undo restores the newest entry and moves the returned id to redo; redo moves it back", async () => {
    state().recordAction("a1");
    state().recordAction("a2");
    const calls: string[] = [];

    expect(await state().undo(async (id) => (calls.push(id), "r-of-a2"))).toBe(true);
    expect(state().undoStack).toEqual(["a1"]);
    expect(state().redoStack).toEqual(["r-of-a2"]);

    expect(await state().undo(async (id) => (calls.push(id), "r-of-a1"))).toBe(true);
    expect(state().undoStack).toEqual([]);
    expect(state().redoStack).toEqual(["r-of-a2", "r-of-a1"]);

    expect(await state().redo(async (id) => (calls.push(id), "u1"))).toBe(true);
    expect(state().undoStack).toEqual(["u1"]);
    expect(state().redoStack).toEqual(["r-of-a2"]);

    expect(calls).toEqual(["a2", "a1", "r-of-a1"]);
  });

  it("does nothing on an empty stack", async () => {
    let called = false;
    const restore = async () => ((called = true), "x");
    expect(await state().undo(restore)).toBe(false);
    expect(await state().redo(restore)).toBe(false);
    expect(called).toBe(false);
  });

  it("puts the id back when the request fails", async () => {
    state().recordAction("a1");
    await expect(
      state().undo(async () => {
        throw new Error("HTTP 409");
      })
    ).rejects.toThrow("HTTP 409");
    expect(state()).toMatchObject({ undoStack: ["a1"], redoStack: [], pending: false });
  });

  it("ignores a second undo while one is in flight", async () => {
    state().recordAction("a1");
    state().recordAction("a2");
    let finish: (id: string) => void = () => undefined;
    const first = state().undo(() => new Promise<string>((resolve) => (finish = resolve)));
    expect(state().pending).toBe(true);

    expect(await state().undo(async () => "never")).toBe(false);
    expect(state().undoStack).toEqual(["a1"]);

    finish("r2");
    expect(await first).toBe(true);
    expect(state()).toMatchObject({ undoStack: ["a1"], redoStack: ["r2"], pending: false });
  });

  it("drops the result of a request that finishes after the stacks were reset for another grid", async () => {
    state().recordAction("a1");
    let finish: (id: string) => void = () => undefined;
    const running = state().undo(() => new Promise<string>((resolve) => (finish = resolve)));

    state().reset("grid-2");
    finish("r1");
    await running;
    expect(state()).toMatchObject({ gridId: "grid-2", undoStack: [], redoStack: [], pending: false });
  });
});
