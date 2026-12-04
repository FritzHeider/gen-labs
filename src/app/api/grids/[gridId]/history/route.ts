import { NextRequest, NextResponse } from "next/server";
import { listGridHistory } from "@/lib/grids/grid-history";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string }> };

export async function GET(_req: NextRequest | Request, props: RouteProps) {
  const { gridId } = await props.params;
  try {
    return NextResponse.json({ success: true, data: await listGridHistory(gridId) });
  } catch (error: unknown) {
    return gridErrorResponse(error, "History listing");
  }
}
