import { NextRequest, NextResponse } from "next/server";
import { gridErrorResponse } from "@/lib/grids/http";
import { getProjectTelemetry } from "@/lib/telemetry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ projectId: string }> };

/** Per-project & per-grid cost, compute credits, provider latency, and resolution telemetry. */
export async function GET(req: NextRequest | Request, props: RouteProps) {
  const { projectId } = await props.params;
  try {
    const url = new URL(req.url);
    const rawQuery: { gridId?: string; limit?: string } = {};
    if (url.searchParams.has("gridId")) {
      rawQuery.gridId = url.searchParams.get("gridId") ?? "";
    }
    if (url.searchParams.has("limit")) {
      rawQuery.limit = url.searchParams.get("limit") ?? "";
    }

    const telemetry = await getProjectTelemetry(projectId, rawQuery);
    return NextResponse.json({ success: true, data: telemetry });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Fetching project telemetry");
  }
}
