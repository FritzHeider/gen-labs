import { NextRequest, NextResponse } from "next/server";
import { DepthAndCutoutRequestSchema, extractDepthAndCutout, getFrameDerived } from "@/lib/grids/frame-derived";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ frameId: string }> };

/** The depth map and cutout of the picture the frame shows now; null for one that was not made. */
export async function GET(_req: NextRequest | Request, props: RouteProps) {
  const { frameId } = await props.params;
  try {
    return NextResponse.json({ success: true, ...(await getFrameDerived(frameId)) });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Reading depth map and cutout");
  }
}

/**
 * Makes the 16-bit depth map and / or the transparent cutout of one tile. Body (optional):
 * `{ outputs?: ("depth" | "cutout")[] }`, default both. 201 when something was made, 200 with
 * `reused: true` when everything asked for was already stored. When one output fails and the other
 * is stored, the answer is the failure's status (502) with `error` and the stored output.
 */
export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { frameId } = await props.params;

  let body: unknown = {};
  let text: string;
  try {
    text = await req.text();
  } catch {
    return NextResponse.json({ error: "The request body could not be read" }, { status: 400 });
  }
  if (text.trim().length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
    }
  }

  const parsed = DepthAndCutoutRequestSchema.safeParse(body);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    const messages = [...flat.formErrors, ...Object.values(flat.fieldErrors).flat()];
    return NextResponse.json(
      {
        error: `Invalid depth-and-cutout request: ${[...new Set(messages)].join("; ")}`,
        details: { form: flat.formErrors, fields: flat.fieldErrors },
      },
      { status: 400 }
    );
  }

  try {
    const { failure, ...result } = await extractDepthAndCutout(frameId, parsed.data);
    if (failure) {
      return NextResponse.json(
        { success: false, error: failure.message, failedOutput: failure.output, ...result },
        { status: failure.status }
      );
    }
    return NextResponse.json({ success: true, ...result }, { status: result.reused ? 200 : 201 });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Depth and cutout extraction");
  }
}
