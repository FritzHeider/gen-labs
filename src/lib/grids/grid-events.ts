import EventEmitter from "node:events";
import { GridStreamEvent } from "./types";

export type GridStreamListener = (event: GridStreamEvent) => void;

export class GridStreamManager {
  private readonly emitter = new EventEmitter();
  private readonly eventHistory = new Map<string, GridStreamEvent[]>();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  public publish(gridId: string, event: GridStreamEvent): void {
    let history = this.eventHistory.get(gridId);
    if (!history) {
      history = [];
      this.eventHistory.set(gridId, history);
    }
    history.push(event);

    this.emitter.emit(`grid:${gridId}`, event);

    // Keep history around for late-connecting clients, then prune
    if (event.type === "grid_completed" || event.type === "error") {
      setTimeout(() => {
        this.eventHistory.delete(gridId);
      }, 120_000);
    }
  }

  public subscribe(gridId: string, listener: GridStreamListener): () => void {
    const channel = `grid:${gridId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  public getHistory(gridId: string): GridStreamEvent[] {
    return this.eventHistory.get(gridId) || [];
  }

  public clear(gridId: string): void {
    this.eventHistory.delete(gridId);
    this.emitter.removeAllListeners(`grid:${gridId}`);
  }

  public resetAll(): void {
    this.eventHistory.clear();
    this.emitter.removeAllListeners();
  }
}

// Global singleton instance
export const gridStreamManager = new GridStreamManager();
