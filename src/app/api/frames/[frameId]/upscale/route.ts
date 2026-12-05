import { NextRequest, NextResponse } from "next/server";
import { UpscaleFrameRequestSchema, listFrameUpscales, upscaleFrame } from "@/lib/grids/frame-upscale";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ frameId: string }> };

/** The frame's stored upscale exports, newest first; each says whether it is `stale`. */
export async function GET(_req: NextRequest | Request, props: RouteProps) {
  const { frameId } = await props.params;
  try {
    return NextResponse.json({ success: true, data: await listFrameUpscales(frameId) });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Listing upscales");
  }
}

/**
 * Makes a 1K / 2K / 4K export of one tile: `{ resolutionTier, format?, faceEnhance? }`.
 * 201 for a new export, 200 with `reused: true` when the same export is already stored.
 */
export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { frameId } = await props.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = UpscaleFrameRequestSchema.safeParse(body);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    const messages = [...flat.formErrors, ...Object.values(flat.fieldErrors).flat()];
    return NextResponse.json(
      {
        error: `Invalid upscale request: ${[...new Set(messages)].join("; ")}`,
        details: { form: flat.formErrors, fields: flat.fieldErrors },
      },
      { status: 400 }
    );
  }

  try {
    const result = await upscaleFrame(frameId, parsed.data);
    return NextResponse.json({ success: true, ...result }, { status: result.reused ? 200 : 201 });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Tile upscaling");
  }
}
