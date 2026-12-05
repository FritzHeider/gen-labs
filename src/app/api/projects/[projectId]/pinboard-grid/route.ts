import { NextRequest, NextResponse } from "next/server";
import { PinboardGridRequestSchema, createPinboardGrid } from "@/lib/grids/grid-branching";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ projectId: string }> };

/** Builds a "Best-Of" grid from frames picked across the project's completed grids. */
export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { projectId } = await props.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = PinboardGridRequestSchema.safeParse(body);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    const messages = [...flat.formErrors, ...Object.values(flat.fieldErrors).flat()];
    return NextResponse.json(
      {
        error: `Invalid pinboard request: ${[...new Set(messages)].join("; ")}`,
        details: { form: flat.formErrors, fields: flat.fieldErrors },
      },
      { status: 400 }
    );
  }

  try {
    const result = await createPinboardGrid(projectId, parsed.data);
    return NextResponse.json({ success: true, ...result }, { status: 201 });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Pinboard grid");
  }
}
