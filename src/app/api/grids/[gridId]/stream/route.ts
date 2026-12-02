import { NextRequest, NextResponse } from "next/server";
import { getGridById } from "@/lib/db/repositories/grid-repository";
import { gridStreamManager, GridStreamEvent } from "@/lib/grids";

export async function GET(
  req: NextRequest | Request,
  props: { params: Promise<{ gridId: string }> | { gridId: string } }
) {
  const { gridId } = await Promise.resolve(props.params);

  const grid = await getGridById(gridId);
  if (!grid) {
    return NextResponse.json(
      { error: `Grid with ID "${gridId}" not found` },
      { status: 404 }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let isClosed = false;

      function sendEvent(event: GridStreamEvent) {
        if (isClosed) return;
        try {
          const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(payload));
        } catch {
          isClosed = true;
        }
      }

      // 1. Replay already finished tiles
      for (const frame of grid.frames) {
        if (frame.imageUrl && frame.imageUrl.length > 0) {
          sendEvent({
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

      // 2. If already completed or failed, emit terminal events and close
      if (grid.status === "completed") {
        if (grid.compositeGridUrl) {
          sendEvent({
            type: "composite_ready",
            gridId,
            compositeGridUrl: grid.compositeGridUrl,
            width: 3840,
            height: 2160,
          });
        }
        sendEvent({
          type: "grid_completed",
          gridId,
          status: "completed",
          compositeGridUrl: grid.compositeGridUrl || "",
          completedAt: new Date().toISOString(),
        });
        isClosed = true;
        try {
          controller.close();
        } catch {
          // Controller might already be closed
        }
        return;
      }

      if (grid.status === "failed") {
        sendEvent({
          type: "error",
          gridId,
          message: "Grid generation failed",
        });
        isClosed = true;
        try {
          controller.close();
        } catch {
          // Controller might already be closed
        }
        return;
      }

      // 3. Subscribe to live events
      const unsubscribe = gridStreamManager.subscribe(gridId, (event) => {
        sendEvent(event);
        if (event.type === "grid_completed" || event.type === "error") {
          unsubscribe();
          isClosed = true;
          try {
            controller.close();
          } catch {
            // Controller might already be closed
          }
        }
      });

      // 4. Handle client abort / disconnect
      if (req.signal) {
        req.signal.addEventListener("abort", () => {
          unsubscribe();
          isClosed = true;
          try {
            controller.close();
          } catch {
            // Already closed
          }
        });
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
