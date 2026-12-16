import { NextRequest, NextResponse } from "next/server";
import { gridErrorResponse } from "@/lib/grids/http";
import { deleteSequence, getSequence } from "@/lib/videos/sequence-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ sequenceId: string }> };

/** Returns one sequence (`generating`, `completed` with `videoUrl`, or `failed` with `error`). */
export async function GET(_req: NextRequest | Request, props: RouteProps) {
  const { sequenceId } = await props.params;
  try {
    return NextResponse.json({ success: true, sequence: await getSequence(sequenceId) });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Reading the video sequence");
  }
}

/** Removes a sequence and its files; returns 409 while it is generating. */
export async function DELETE(_req: NextRequest | Request, props: RouteProps) {
  const { sequenceId } = await props.params;
  try {
    await deleteSequence(sequenceId);
    return NextResponse.json({ success: true, deleted: sequenceId });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Deleting the video sequence");
  }
}
