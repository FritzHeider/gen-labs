import { NextRequest, NextResponse } from "next/server";
import {
  parseJsonBody,
  reviewErrorResponse,
  setFrameApprovalStatus,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: NextRequest | Request,
  props: { params: Promise<{ frameId: string }> }
) {
  const { frameId } = await props.params;
  try {
    const body = await parseJsonBody(req, false);
    const result = await setFrameApprovalStatus(frameId, body, req);
    return NextResponse.json({ success: true, data: result }, { status: 200 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "Update frame approval");
  }
}
