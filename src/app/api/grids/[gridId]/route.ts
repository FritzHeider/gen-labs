import { NextRequest, NextResponse } from "next/server";
import { getGridById } from "@/lib/db/repositories/grid-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest | Request,
  props: { params: Promise<{ gridId: string }> }
) {
  const { gridId } = await props.params;

  try {
    const grid = await getGridById(gridId);
    if (!grid) {
      return NextResponse.json(
        { error: `Grid with ID "${gridId}" not found` },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, data: grid }, { status: 200 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
