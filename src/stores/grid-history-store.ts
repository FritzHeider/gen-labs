import { create } from "zustand";

/**
 * Sends a restore request for one history entry and resolves with the id of the entry that the
 * server recorded for it (restoring that id reverses the restore).
 */
export type RestoreAction = (actionId: string) => Promise<string>;

export interface GridHistoryState {
  /** The grid the stacks belong to; null when no grid is open. */
  gridId: string | null;
  /** History entry ids; restoring the last one undoes the most recent change. */
  undoStack: string[];
  /** History entry ids; restoring the last one redoes the most recently undone change. */
  redoStack: string[];
  /** True while an undo or redo request is in flight. */
  pending: boolean;
  /** Empties both stacks and binds them to a grid (or to none). */
  reset: (gridId: string | null) => void;
  /** Records a new change (a reorder, or a restore picked from the history list). Clears redo. */
  recordAction: (actionId: string) => void;
  /** Undoes the latest change. Resolves false when there was nothing to undo or one is in flight. */
  undo: (restore: RestoreAction) => Promise<boolean>;
  /** Redoes the latest undone change. Resolves false when there was nothing to redo. */
  redo: (restore: RestoreAction) => Promise<boolean>;
}

type StackName = "undoStack" | "redoStack";

/**
 * Undo/redo command stack for grid layout changes. Both directions are the same server call:
 * restoring entry X returns the grid to the state before X and records the state it left as a new
 * entry Y, so the id moves from one stack to the other as Y.
 */
export const useGridHistoryStore = create<GridHistoryState>((set, get) => {
  async function step(from: StackName, to: StackName, restore: RestoreAction): Promise<boolean> {
    const state = get();
    const stack = state[from];
    if (state.pending || stack.length === 0) return false;

    const gridId = state.gridId;
    const actionId = stack[stack.length - 1];
    set({ [from]: stack.slice(0, -1), pending: true } as Partial<GridHistoryState>);

    try {
      const recordedId = await restore(actionId);
      // The stacks were reset for another grid while the request was running: leave them alone
      if (get().gridId === gridId) {
        set({ [to]: [...get()[to], recordedId], pending: false } as Partial<GridHistoryState>);
      }
      return true;
    } catch (error: unknown) {
      if (get().gridId === gridId) {
        // Nothing changed on the server: the entry can be tried again
        set({ [from]: [...get()[from], actionId], pending: false } as Partial<GridHistoryState>);
      }
      throw error;
    }
  }

  return {
    gridId: null,
    undoStack: [],
    redoStack: [],
    pending: false,
    reset: (gridId) => set({ gridId, undoStack: [], redoStack: [], pending: false }),
    recordAction: (actionId) =>
      set((state) => ({ undoStack: [...state.undoStack, actionId], redoStack: [] })),
    undo: (restore) => step("undoStack", "redoStack", restore),
    redo: (restore) => step("redoStack", "undoStack", restore),
  };
});
