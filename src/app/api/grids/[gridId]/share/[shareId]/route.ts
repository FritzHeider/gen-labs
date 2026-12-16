import { NextRequest, NextResponse } from "next/server";
import { revokeGridShareLink, reviewErrorResponse } from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  req: NextRequest | Request,
  props: { params: Promise<{ gridId: string; shareId: string }> }
) {
  const { gridId, shareId } = await props.params;
  try {
    await revokeGridShareLink(gridId, shareId, req);
    return NextResponse.json({ success: true, deletedId: shareId }, { status: 200 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "Delete grid share link");
  }
}
