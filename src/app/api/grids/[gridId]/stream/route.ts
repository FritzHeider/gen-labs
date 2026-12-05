import sharp from "sharp";
import { NextRequest, NextResponse } from "next/server";
import { getGridById, updateGridStatus } from "@/lib/db/repositories/grid-repository";
import {
  gridStreamManager,
  GridStreamEvent,
  isTerminalGridEvent,
  loadAssetBytes,
} from "@/lib/grids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEARTBEAT_INTERVAL_MS = 15_000;

type GridRecord = NonNullable<Awaited<ReturnType<typeof getGridById>>>;

/**
 * Rebuilds the event sequence of a grid from its persisted state. Used when this process holds no
 * live history for the grid (it finished long ago, or the server restarted).
 */
async function buildEventsFromDatabase(grid: GridRecord): Promise<GridStreamEvent[]> {
  const gridId = grid.id;
  const events: GridStreamEvent[] = [];

  for (const frame of grid.frames) {
    if (frame.imageUrl && frame.imageUrl.length > 0) {
      events.push({
        type: "tile_completed",
        gridId,
        frameIndex: frame.frameIndex,
        gridCoordinate: frame.gridCoordinate,
        imageUrl: frame.imageUrl,
        width: frame.width,
        height: frame.height,
      });
    }
  }

  if (grid.status === "completed" && grid.compositeGridUrl) {
    try {
      const meta = await sharp(await loadAssetBytes(grid.compositeGridUrl)).metadata();
      if (meta.width && meta.height) {
        events.push({
          type: "composite_ready",
          gridId,
          compositeGridUrl: grid.compositeGridUrl,
          width: meta.width,
          height: meta.height,
        });
      }
    } catch (error: unknown) {
      console.error(`Stored composite for grid ${gridId} could not be read:`, error);
    }
    events.push({
      type: "grid_completed",
      gridId,
      status: "completed",
      compositeGridUrl: grid.compositeGridUrl,
      completedAt: new Date().toISOString(),
    });
    return events;
  }

  const missing = grid.frames
    .filter((frame) => !frame.imageUrl)
    .map((frame) => frame.frameIndex);

  if (grid.status === "failed") {
    events.push({
      type: "grid_failed",
      gridId,
      status: "failed",
      message: "Grid generation failed",
      failedFrameIndexes: missing,
      failedAt: new Date().toISOString(),
    });
    return events;
  }

  // Status says "generating" (or "completed" without a composite) but no generation for this grid
  // is running in this process: the worker was lost, so the grid can never finish.
  await updateGridStatus(gridId, "failed");
  events.push({
    type: "grid_failed",
    gridId,
    status: "failed",
    message: "Grid generation was interrupted before it finished; start a new generation",
    failedFrameIndexes: missing,
    failedAt: new Date().toISOString(),
  });
  return events;
}

export async function GET(
  req: NextRequest | Request,
  props: { params: Promise<{ gridId: string }> }
) {
  const { gridId } = await props.params;

  // Subscribe before touching the database so no event published while we look the grid up is lost.
  // Until the stream starts, events are only recorded in the manager's history (replayed below).
  let deliver: ((event: GridStreamEvent) => void) | null = null;
  const unsubscribe = gridStreamManager.subscribe(gridId, (event) => {
    deliver?.(event);
  });

  let replay: GridStreamEvent[];
  try {
    const grid = await getGridById(gridId);
    if (!grid) {
      unsubscribe();
      return NextResponse.json(
        { error: `Grid with ID "${gridId}" not found` },
        { status: 404 }
      );
    }

    const isLive = gridStreamManager.isActive(gridId) || gridStreamManager.getHistory(gridId).length > 0;
    // For a live grid the in-memory history is the complete ordered record and is read synchronously
    // when the stream starts; otherwise fall back to the persisted state.
    replay = isLive ? [] : await buildEventsFromDatabase(grid);
  } catch (error: unknown) {
    unsubscribe();
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }

  const encoder = new TextEncoder();
  let heartbeat: NodeJS.Timeout | null = null;
  let isClosed = false;

  function cleanup() {
    isClosed = true;
    deliver = null;
    unsubscribe();
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const sentTiles = new Set<number>();

      function close() {
        if (isClosed) return;
        cleanup();
        try {
          controller.close();
        } catch {
          // The client already went away and the controller is closed
        }
      }

      function write(chunk: string) {
        if (isClosed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // The consumer cancelled the stream; stop producing
          cleanup();
        }
      }

      function sendEvent(event: GridStreamEvent) {
        if (isClosed) return;
        if (event.type === "tile_completed") {
          if (sentTiles.has(event.frameIndex)) return;
          sentTiles.add(event.frameIndex);
        }
        write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        if (isTerminalGridEvent(event)) {
          close();
        }
      }

      write("retry: 3000\n\n");

      // Replay everything that already happened, then switch to live delivery. Both steps run in the
      // same synchronous block, so no event can slip between the history snapshot and going live.
      const history = replay.length > 0 ? replay : gridStreamManager.getHistory(gridId);
      for (const event of history) {
        sendEvent(event);
      }
      if (isClosed) return;

      deliver = sendEvent;
      heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_INTERVAL_MS);

      if (req.signal) {
        if (req.signal.aborted) {
          close();
        } else {
          req.signal.addEventListener("abort", close, { once: true });
        }
      }
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
