import EventEmitter from "node:events";
import { GridStreamEvent, isTerminalGridEvent } from "./types";

export type GridStreamListener = (event: GridStreamEvent) => void;

const HISTORY_RETENTION_MS = 120_000;

/**
 * In-process pub/sub for grid generation progress. Keeps the full ordered event history of every
 * grid that is generating (and for a short while after it finishes) so SSE clients that connect
 * late or reconnect receive every event exactly once.
 */
export class GridStreamManager {
  private readonly emitter = new EventEmitter();
  private readonly eventHistory = new Map<string, GridStreamEvent[]>();
  private readonly activeGrids = new Set<string>();
  private readonly pruneTimers = new Map<string, NodeJS.Timeout>();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  /** Marks a grid as owned by a generation running in this process. Cleared by its terminal event. */
  public markActive(gridId: string): void {
    this.activeGrids.add(gridId);
    if (!this.eventHistory.has(gridId)) {
      this.eventHistory.set(gridId, []);
    }
  }

  public isActive(gridId: string): boolean {
    return this.activeGrids.has(gridId);
  }

  public publish(gridId: string, event: GridStreamEvent): void {
    let history = this.eventHistory.get(gridId);
    if (!history) {
      history = [];
      this.eventHistory.set(gridId, history);
    }
    history.push(event);

    if (isTerminalGridEvent(event)) {
      this.activeGrids.delete(gridId);
      // Keep history around for late-connecting clients, then prune (the DB holds the final state)
      const existing = this.pruneTimers.get(gridId);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        this.eventHistory.delete(gridId);
        this.pruneTimers.delete(gridId);
      }, HISTORY_RETENTION_MS);
      timer.unref();
      this.pruneTimers.set(gridId, timer);
    }

    this.emitter.emit(`grid:${gridId}`, event);
  }

  public subscribe(gridId: string, listener: GridStreamListener): () => void {
    const channel = `grid:${gridId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  public getHistory(gridId: string): GridStreamEvent[] {
    return [...(this.eventHistory.get(gridId) ?? [])];
  }

  public clear(gridId: string): void {
    this.eventHistory.delete(gridId);
    this.activeGrids.delete(gridId);
    const timer = this.pruneTimers.get(gridId);
    if (timer) clearTimeout(timer);
    this.pruneTimers.delete(gridId);
    this.emitter.removeAllListeners(`grid:${gridId}`);
  }

  public resetAll(): void {
    for (const timer of this.pruneTimers.values()) clearTimeout(timer);
    this.pruneTimers.clear();
    this.eventHistory.clear();
    this.activeGrids.clear();
    this.emitter.removeAllListeners();
  }
}

// Next.js compiles each route into its own bundle (and re-evaluates modules on dev HMR), so a plain
// module-level instance would give the generate and stream routes separate managers. Pin one
// instance per process on globalThis, the same way src/lib/db/prisma.ts pins the Prisma client.
const globalForGridStream = globalThis as unknown as {
  gridStreamManager: GridStreamManager | undefined;
};

export const gridStreamManager: GridStreamManager =
  globalForGridStream.gridStreamManager ?? new GridStreamManager();

globalForGridStream.gridStreamManager = gridStreamManager;
