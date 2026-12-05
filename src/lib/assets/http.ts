import { NextResponse } from "next/server";
import { AssetRequestError } from "./asset-service";

/** Maps a thrown error from the asset service onto a JSON error response. */
export function assetErrorResponse(error: unknown): NextResponse {
  if (error instanceof AssetRequestError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  const message = error instanceof Error ? error.message : String(error);
  return NextResponse.json({ error: message }, { status: 500 });
}

/** Reads a JSON request body; returns a 400 response when the body is not valid JSON. */
export async function readJsonBody(
  req: Request
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse }> {
  try {
    return { ok: true, body: await req.json() };
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 }),
    };
  }
}
