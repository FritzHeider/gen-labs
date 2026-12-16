import { NextRequest, NextResponse } from "next/server";
import { AIProviderEndpointError, AIProviderNotConfiguredError } from "@/lib/ai/errors";
import { AIProviderFailoverError } from "@/lib/ai/providers/types";
import { AnimaticExportRequestSchema, exportGridAnimatic } from "@/lib/grids/export-animatic";
import { parseOptionalJsonBody } from "@/lib/grids/export-pdf";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string }> };

/**
 * Renders and downloads a 24fps MP4 Ken Burns animatic for a completed grid, optionally
 * layered with AI ambient Foley audio or a custom voiceover/music audio track.
 */
export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { gridId } = await props.params;

  try {
    const rawBody = await parseOptionalJsonBody(req);
    const parsed = AnimaticExportRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message || "Invalid animatic export request",
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const animatic = await exportGridAnimatic(gridId, parsed.data);
    return new Response(new Uint8Array(animatic.bytes), {
      status: 200,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Disposition": `attachment; filename="${animatic.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Animatic-Duration-Seconds": String(animatic.durationSeconds),
        "X-Animatic-Frames": String(animatic.frames),
        "X-Animatic-Fps": String(animatic.fps),
        "X-Animatic-Has-Audio": String(animatic.hasAudio),
      },
    });
  } catch (error: unknown) {
    if (error instanceof AIProviderNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof AIProviderFailoverError) {
      return NextResponse.json({ error: error.message }, { status: 502 });
    }
    if (error instanceof AIProviderEndpointError) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return gridErrorResponse(error, "Animatic export");
  }
}
