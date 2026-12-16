/**
 * State machine behind the Depth & Cutout Inspector of the inpaint modal (Task 9.4).
 *
 * The inspector shows the derived outputs of one "target": a tile together with the
 * picture it currently holds. Two kinds of requests feed it, a status load (GET) and an
 * extraction (POST, a provider call lasting seconds), and the user can switch tiles, close
 * the modal or change the tile's picture while either is in flight. The reducer keeps
 * three rules true whatever order the responses arrive in:
 *
 *   1. Outputs of one target are never shown for another: changing target clears them.
 *   2. An extraction always releases the busy flag when it settles, even when its target
 *      is no longer the one on screen.
 *   3. Only the newest status load may write, and a load that was in flight while an
 *      extraction stored new outputs is repeated instead of trusted.
 */

export interface DerivedPair {
  depth: object | null;
  cutout: object | null;
}

export interface DerivedInspectorState<T extends DerivedPair> {
  /** Tile + picture the inspector currently shows, or null while the modal is closed. */
  target: string | null;
  derived: T;
  /** Id of the newest status load; responses carrying another id are ignored. */
  loadId: number;
  loading: boolean;
  /** True while an extraction request is in flight, for whatever target. */
  busy: boolean;
  error: string | null;
  /** Bumped when the status of the current target has to be fetched again. */
  reloadNonce: number;
}

export type DerivedInspectorAction<T extends DerivedPair> =
  | { type: "load-started"; target: string | null; loadId: number }
  | { type: "load-succeeded"; loadId: number; derived: T }
  | { type: "load-failed"; loadId: number; message: string }
  | { type: "extract-started" }
  | {
      type: "extract-settled";
      /** Target the extraction was started for. */
      target: string;
      /** Outputs the server reported as stored, or null when it reported none. */
      derived: T | null;
      error: string | null;
    };

/** Identifies a tile together with the picture it holds; null when there is no tile. */
export function derivedTargetKey(slotId: string | null, imageUrl: string | null): string | null {
  if (!slotId) return null;
  return `${slotId}\n${imageUrl ?? ""}`;
}

export function createDerivedInspectorState<T extends DerivedPair>(empty: T): DerivedInspectorState<T> {
  return {
    target: null,
    derived: empty,
    loadId: 0,
    loading: false,
    busy: false,
    error: null,
    reloadNonce: 0,
  };
}

/**
 * Builds the reducer for one shape of derived outputs. `empty` is the value shown when a
 * target has no outputs (or none are known yet).
 */
export function createDerivedInspectorReducer<T extends DerivedPair>(empty: T) {
  return function derivedInspectorReducer(
    state: DerivedInspectorState<T>,
    action: DerivedInspectorAction<T>
  ): DerivedInspectorState<T> {
    switch (action.type) {
      case "load-started": {
        const sameTarget = action.target === state.target;
        return {
          ...state,
          target: action.target,
          derived: sameTarget && action.target !== null ? state.derived : empty,
          loadId: action.loadId,
          loading: action.target !== null,
          error: null,
        };
      }
      case "load-succeeded": {
        if (action.loadId !== state.loadId || state.target === null) return state;
        return { ...state, derived: action.derived, loading: false };
      }
      case "load-failed": {
        if (action.loadId !== state.loadId || state.target === null) return state;
        return { ...state, loading: false, error: action.message };
      }
      case "extract-started": {
        return { ...state, busy: true, error: null };
      }
      case "extract-settled": {
        if (action.target !== state.target) {
          return { ...state, busy: false };
        }
        const stored = action.derived;
        return {
          ...state,
          busy: false,
          derived: stored
            ? ({
                ...state.derived,
                depth: stored.depth ?? state.derived.depth,
                cutout: stored.cutout ?? state.derived.cutout,
              } as T)
            : state.derived,
          error: action.error,
          reloadNonce: stored && state.loading ? state.reloadNonce + 1 : state.reloadNonce,
        };
      }
    }
  };
}
