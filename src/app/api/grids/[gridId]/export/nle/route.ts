import { NextRequest, NextResponse } from "next/server";
import { NleExportQuerySchema, exportGridNle } from "@/lib/grids/export-animatic";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string }> };

/**
 * Exports a 24fps industry-standard CMX 3600 `.edl` or Final Cut Pro `.fcpxml` v1.10
 * timeline for Premiere Pro, DaVinci Resolve, and Final Cut Pro.
 */
export async function GET(req: NextRequest | Request, props: RouteProps) {
  const { gridId } = await props.params;

  try {
    const url = new URL(req.url);
    const rawQuery = Object.fromEntries(url.searchParams.entries());
    const parsed = NleExportQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message || "Invalid NLE export query",
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const nle = await exportGridNle(gridId, parsed.data);
    return new Response(nle.content, {
      status: 200,
      headers: {
        "Content-Type": nle.contentType,
        "Content-Disposition": `attachment; filename="${nle.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error: unknown) {
    return gridErrorResponse(error, "NLE export");
  }
}
