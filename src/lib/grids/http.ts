import { NextResponse } from "next/server";
import { GridRequestError } from "./presets";

/**
 * Maps an error thrown by a grid service onto a JSON response. Request-level errors keep their
 * status and message; anything else is logged and answered with a fixed text, so database or
 * storage internals never reach the client.
 */
export function gridErrorResponse(error: unknown, what: string): NextResponse {
  if (error instanceof GridRequestError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error(`${what} failed:`, error);
  return NextResponse.json({ error: `${what} failed because of a server error` }, { status: 500 });
}
