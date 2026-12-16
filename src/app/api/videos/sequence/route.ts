import { NextRequest, NextResponse } from "next/server";
import { gridErrorResponse } from "@/lib/grids/http";
import { SequenceRequestSchema, createSequence, listSequences } from "@/lib/videos/sequence-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Starts a multi-clip video sequence stitch (`POST /api/videos/sequence`).
 * Returns 202 with the `generating` sequence (poll `GET /api/videos/sequence/{id}`),
 * or 200 with `reused: true` when the same request is already generating or completed.
 */
export async function POST(req: NextRequest | Request) {
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = SequenceRequestSchema.safeParse(body);
  if (!parsed.success) {
    const messages = parsed.error.issues.map((issue) =>
      issue.code === "unrecognized_keys"
        ? `unknown field${issue.keys.length > 1 ? "s" : ""}: ${[...issue.path, ""].join(".")}${issue.keys.join(", ")}`
        : issue.code === "invalid_type" && issue.path.length > 0
          ? `${issue.path.join(".")}: ${issue.message}`
          : issue.message
    );
    return NextResponse.json(
      { error: `Invalid video sequence request: ${[...new Set(messages)].join("; ")}`, details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const { reused, sequence } = await createSequence(parsed.data);
    return NextResponse.json({ success: true, reused, sequence }, { status: reused ? 200 : 202 });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Video sequence");
  }
}

/** Lists all video sequences for a project (`?projectId=...`), newest first. */
export async function GET(req: NextRequest | Request) {
  const projectId = new URL(req.url).searchParams.get("projectId")?.trim();
  if (!projectId) {
    return NextResponse.json({ error: "Query parameter projectId is required" }, { status: 400 });
  }
  try {
    const sequences = await listSequences(projectId);
    return NextResponse.json({ success: true, sequences });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Listing video sequences");
  }
}
