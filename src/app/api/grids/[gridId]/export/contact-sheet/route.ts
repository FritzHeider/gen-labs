import { NextRequest, NextResponse } from "next/server";
import {
  ContactSheetExportRequestSchema,
  exportBrandedContactSheet,
  parseOptionalJsonBody,
} from "@/lib/grids/export-pdf";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string }> };

/**
 * Renders and downloads a custom studio-branded 3×3 contact sheet image (PNG, WebP, or JPEG).
 */
export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { gridId } = await props.params;

  try {
    const rawBody = await parseOptionalJsonBody(req);
    const parsed = ContactSheetExportRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message || "Invalid contact sheet export request",
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const sheet = await exportBrandedContactSheet(gridId, parsed.data);
    return new Response(new Uint8Array(sheet.buffer), {
      status: 200,
      headers: {
        "Content-Type": sheet.contentType,
        "Content-Disposition": `attachment; filename="${sheet.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Branded contact sheet export");
  }
}
