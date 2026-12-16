import { NextRequest, NextResponse } from "next/server";
import { gridErrorResponse } from "@/lib/grids/http";
import {
  ParseScriptToGridsRequestSchema,
  listScriptBreakdowns,
  parseScriptToGrids,
} from "@/lib/scripts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest | Request) {
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const parsed = ParseScriptToGridsRequestSchema.safeParse(body);
  if (!parsed.success) {
    const messages = parsed.error.issues.map((issue) =>
      issue.code === "unrecognized_keys"
        ? `unknown field${issue.keys.length > 1 ? "s" : ""}: ${[...issue.path, ""].join(".")}${issue.keys.join(", ")}`
        : issue.code === "invalid_type" && issue.path.length > 0
          ? `${issue.path.join(".")}: ${issue.message}`
          : issue.message
    );
    return NextResponse.json(
      {
        error: `Invalid script breakdown request: ${[...new Set(messages)].join("; ")}`,
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  try {
    const result = await parseScriptToGrids(parsed.data);
    return NextResponse.json(
      { success: true, ...result },
      { status: result.planOnly ? 200 : 201 }
    );
  } catch (error: unknown) {
    return gridErrorResponse(error, "Script breakdown");
  }
}

export async function GET(req: NextRequest | Request) {
  const projectId = new URL(req.url).searchParams.get("projectId")?.trim();
  if (!projectId) {
    return NextResponse.json({ error: "Query parameter projectId is required" }, { status: 400 });
  }

  try {
    const breakdowns = await listScriptBreakdowns(projectId);
    return NextResponse.json({ success: true, data: breakdowns }, { status: 200 });
  } catch (error: unknown) {
    return gridErrorResponse(error, "Listing script breakdowns");
  }
}
