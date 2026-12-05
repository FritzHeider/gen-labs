import { NextRequest, NextResponse } from "next/server";
import { listProjectGrids } from "@/lib/grids/grid-branching";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ projectId: string }> };

/** The project's grids, newest first, with their tiles and branch links. */
export async function GET(_req: NextRequest | Request, props: RouteProps) {
  const { projectId } = await props.params;
  try {
    return NextResponse.json({ success: true, data: await listProjectGrids(projectId) });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Listing the project's grids");
  }
}
