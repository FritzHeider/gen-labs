import { NextRequest, NextResponse } from "next/server";
import {
  PdfExportRequestSchema,
  exportGridPdf,
  parseOptionalJsonBody,
} from "@/lib/grids/export-pdf";
import { gridErrorResponse } from "@/lib/grids/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ gridId: string }> };

/**
 * Generates and downloads an annotated multi-page storyboard shot-list PDF for a completed grid.
 */
export async function POST(req: NextRequest | Request, props: RouteProps) {
  const { gridId } = await props.params;

  try {
    const rawBody = await parseOptionalJsonBody(req);
    const parsed = PdfExportRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message || "Invalid PDF export request",
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const pdf = await exportGridPdf(gridId, parsed.data);
    return new Response(Buffer.from(pdf.bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${pdf.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error: unknown) {
    return gridErrorResponse(error, "PDF export");
  }
}
