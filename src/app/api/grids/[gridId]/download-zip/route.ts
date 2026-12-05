import { NextRequest, NextResponse } from "next/server";
import { ZIP_INCLUDE_MODES, isZipIncludeMode, openGridZip } from "@/lib/grids/grid-download";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string }> };

/**
 * Streams the grid's pictures as one ZIP. `?include=best` (default: per slot the best current
 * upscale, else the tile), `tiles` (the 9 tiles) or `upscales` (every current upscale).
 */
export async function GET(req: NextRequest | Request, props: RouteProps) {
  const { gridId } = await props.params;
  const include = new URL(req.url).searchParams.get("include") ?? "best";
  if (!isZipIncludeMode(include)) {
    return NextResponse.json(
      { error: `include must be one of: ${ZIP_INCLUDE_MODES.join(", ")}` },
      { status: 400 }
    );
  }

  try {
    const zip = await openGridZip(gridId, include);
    return new Response(zip.stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${zip.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Grid download");
  }
}
