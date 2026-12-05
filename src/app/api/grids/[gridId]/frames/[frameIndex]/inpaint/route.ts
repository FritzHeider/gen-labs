import { NextRequest, NextResponse } from "next/server";
import { InpaintFrameRequestSchema, inpaintGridFrame } from "@/lib/grids/frame-inpaint";
import { parseFrameIndexParam } from "@/lib/grids/frame-regenerate";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string; frameIndex: string }> };

/** Brush-masked regional inpainting of one tile: `{ maskDataUrl, editPrompt, maskBlurPx?, seed?, expectedFrameId? }`. */
export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { gridId, frameIndex: rawFrameIndex } = await props.params;

  const frameIndex = parseFrameIndexParam(rawFrameIndex);
  if (frameIndex === null) {
    return NextResponse.json({ error: "frameIndex must be a whole slot number from 1 to 9" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = InpaintFrameRequestSchema.safeParse(body);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    const messages = [...flat.formErrors, ...Object.values(flat.fieldErrors).flat()];
    return NextResponse.json(
      {
        error: `Invalid inpaint request: ${[...new Set(messages)].join("; ")}`,
        details: { form: flat.formErrors, fields: flat.fieldErrors },
      },
      { status: 400 }
    );
  }

  try {
    const result = await inpaintGridFrame(gridId, frameIndex, parsed.data);
    return NextResponse.json({ success: true, data: result });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Tile inpainting");
  }
}
