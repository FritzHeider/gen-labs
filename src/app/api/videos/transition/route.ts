import { NextRequest, NextResponse } from "next/server";
import { gridErrorResponse } from "@/lib/grids/http";
import { TransitionRequestSchema, createTransition, listTransitions } from "@/lib/videos/transition-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Starts the Image-to-Video transition between Start Frame [A] and End Frame [B]. Body:
 * `{ startFrameId, endFrameId, durationSeconds?: 3 | 5, pacingStyle?, motionCurve?, camera?, notes?, force? }`.
 * 202 with the `generating` transition (poll `GET /api/videos/transition/{id}`); 200 with
 * `reused: true` when the same request is already generating or completed.
 */
export async function POST(req: NextRequest | Request) {
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = TransitionRequestSchema.safeParse(body);
  if (!parsed.success) {
    const messages = parsed.error.issues.map((issue) =>
      issue.code === "unrecognized_keys"
        ? `unknown field${issue.keys.length > 1 ? "s" : ""}: ${[...issue.path, ""].join(".")}${issue.keys.join(", ")}`
        : issue.code === "invalid_type" && issue.path.length > 0
          ? `${issue.path.join(".")}: ${issue.message}`
          : issue.message
    );
    return NextResponse.json(
      { error: `Invalid video transition request: ${[...new Set(messages)].join("; ")}`, details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const { reused, transition } = await createTransition(parsed.data);
    return NextResponse.json({ success: true, reused, transition }, { status: reused ? 200 : 202 });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Video transition");
  }
}

/** Transitions that start at a frame (`?frameId=`) or all of a project (`?projectId=`), newest first. */
export async function GET(req: NextRequest | Request) {
  const params = new URL(req.url).searchParams;
  const frameId = params.get("frameId")?.trim();
  const projectId = params.get("projectId")?.trim();
  if ((frameId ? 1 : 0) + (projectId ? 1 : 0) !== 1) {
    return NextResponse.json({ error: "Give exactly one of the query parameters frameId and projectId" }, { status: 400 });
  }
  try {
    const transitions = await listTransitions(frameId ? { frameId } : { projectId: projectId as string });
    return NextResponse.json({ success: true, transitions });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Listing video transitions");
  }
}
