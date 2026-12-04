import { NextRequest, NextResponse } from "next/server";
import {
  ReorderRequestSchema,
  permutationFromRequest,
  reorderGridTiles,
} from "@/lib/grids/grid-history";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string }> };

export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { gridId } = await props.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = ReorderRequestSchema.safeParse(body);
  if (!parsed.success) {
    const messages = [
      ...new Set(
        parsed.error.issues.flatMap((issue) =>
          issue.code === "invalid_union"
            ? issue.unionErrors.flatMap((unionError) => unionError.issues.map((inner) => inner.message))
            : [issue.message]
        )
      ),
    ];
    return NextResponse.json(
      {
        error:
          "Request body must be { fromIndex, toIndex } with two different slots 1-9, or { order } with each slot 1-9 exactly once",
        details: { body: messages },
      },
      { status: 400 }
    );
  }

  try {
    const result = await reorderGridTiles(gridId, permutationFromRequest(parsed.data));
    return NextResponse.json({ success: true, data: result });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Tile reorder");
  }
}
