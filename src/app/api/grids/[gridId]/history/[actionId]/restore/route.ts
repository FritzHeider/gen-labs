import { NextRequest, NextResponse } from "next/server";
import { restoreGridHistory } from "@/lib/grids/grid-history";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string; actionId: string }> };

export async function POST(_req: NextRequest | Request, props: RouteProps) {
  const { gridId, actionId } = await props.params;
  try {
    const result = await restoreGridHistory(gridId, actionId);
    return NextResponse.json({ success: true, data: result });
  } catch (error: unknown) {
    return gridErrorResponse(error, "History restore");
  }
}
