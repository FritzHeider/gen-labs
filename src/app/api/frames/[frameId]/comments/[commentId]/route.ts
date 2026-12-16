import { NextRequest, NextResponse } from "next/server";
import {
  deleteFrameComment,
  parseJsonBody,
  reviewErrorResponse,
  updateFrameComment,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: NextRequest | Request,
  props: { params: Promise<{ frameId: string; commentId: string }> }
) {
  const { frameId, commentId } = await props.params;
  try {
    const body = await parseJsonBody(req, false);
    const updated = await updateFrameComment(frameId, commentId, body, req);
    return NextResponse.json({ success: true, data: updated }, { status: 200 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "Update frame comment");
  }
}

export async function DELETE(
  req: NextRequest | Request,
  props: { params: Promise<{ frameId: string; commentId: string }> }
) {
  const { frameId, commentId } = await props.params;
  try {
    await deleteFrameComment(frameId, commentId, req);
    return NextResponse.json({ success: true, deletedId: commentId }, { status: 200 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "Delete frame comment");
  }
}
