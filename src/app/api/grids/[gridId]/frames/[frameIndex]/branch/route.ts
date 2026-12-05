import { NextRequest, NextResponse } from "next/server";
import { BranchFrameRequestSchema, branchGridFromFrame } from "@/lib/grids/grid-branching";
import { parseFrameIndexParam } from "@/lib/grids/frame-regenerate";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string; frameIndex: string }> };

/** "Expand from This Frame": starts a child grid from one tile of a completed grid. */
export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { gridId, frameIndex: rawFrameIndex } = await props.params;

  const frameIndex = parseFrameIndexParam(rawFrameIndex);
  if (frameIndex === null) {
    return NextResponse.json({ error: "frameIndex must be a whole slot number from 1 to 9" }, { status: 400 });
  }

  // An empty body branches with the parent's settings
  let body: unknown = {};
  const text = await req.text();
  if (text.trim().length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
    }
  }

  const parsed = BranchFrameRequestSchema.safeParse(body);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    const messages = [...flat.formErrors, ...Object.values(flat.fieldErrors).flat()];
    return NextResponse.json(
      {
        error: `Invalid branch request: ${[...new Set(messages)].join("; ")}`,
        details: { form: flat.formErrors, fields: flat.fieldErrors },
      },
      { status: 400 }
    );
  }

  try {
    const result = await branchGridFromFrame(gridId, frameIndex, parsed.data);
    return NextResponse.json({ success: true, ...result }, { status: 201 });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Frame branching");
  }
}
