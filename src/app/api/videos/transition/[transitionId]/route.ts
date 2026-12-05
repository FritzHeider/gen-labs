import { NextRequest, NextResponse } from "next/server";
import { gridErrorResponse } from "@/lib/grids/http";
import { deleteTransition, getTransition } from "@/lib/videos/transition-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ transitionId: string }> };

/** One transition: `generating`, `completed` (with `videoUrl`) or `failed` (with `error`). */
export async function GET(_req: NextRequest | Request, props: RouteProps) {
  const { transitionId } = await props.params;
  try {
    return NextResponse.json({ success: true, transition: await getTransition(transitionId) });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Reading the video transition");
  }
}

/** Removes a transition and its files; 409 while it is generating. */
export async function DELETE(_req: NextRequest | Request, props: RouteProps) {
  const { transitionId } = await props.params;
  try {
    await deleteTransition(transitionId);
    return NextResponse.json({ success: true, deleted: transitionId });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Deleting the video transition");
  }
}
