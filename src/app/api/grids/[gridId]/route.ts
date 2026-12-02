import { NextRequest, NextResponse } from "next/server";
import { getGridById } from "@/lib/db/repositories/grid-repository";

export async function GET(
  req: NextRequest | Request,
  props: { params: Promise<{ gridId: string }> | { gridId: string } }
) {
  const { gridId } = await Promise.resolve(props.params);

  const grid = await getGridById(gridId);
  if (!grid) {
    return NextResponse.json(
      { error: `Grid with ID "${gridId}" not found` },
      { status: 404 }
    );
  }

  return NextResponse.json(
    {
      success: true,
      data: grid,
    },
    { status: 200 }
  );
}
