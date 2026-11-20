import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { extractStyleDna } from "@/lib/ai/llm-client";

const ExtractDnaRequestSchema = z.object({
  imageUrl: z.string().min(1, "imageUrl is required"),
  userNotes: z.string().optional(),
  projectId: z.string().optional(),
  provider: z.enum(["openai", "anthropic"]).optional(),
});

export async function POST(req: NextRequest | Request) {
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body" },
        { status: 400 }
      );
    }

    const validation = ExtractDnaRequestSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        {
          error: "Validation failed",
          details: validation.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const { imageUrl, userNotes, projectId, provider } = validation.data;

    const result = await extractStyleDna(
      { imageUrl, userNotes, projectId },
      { preferredProvider: provider, projectId }
    );

    return NextResponse.json(
      {
        success: true,
        data: result.data,
        meta: {
          provider: result.provider,
          model: result.model,
          latencyMs: result.latencyMs,
          estimatedUsd: result.estimatedUsd,
        },
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const isUpstream =
      message.toLowerCase().includes("upstream") ||
      message.toLowerCase().includes("provider") ||
      message.toLowerCase().includes("openai") ||
      message.toLowerCase().includes("anthropic") ||
      message.toLowerCase().includes("rate limit") ||
      message.toLowerCase().includes("api key");

    return NextResponse.json(
      { error: message },
      { status: isUpstream ? 502 : 500 }
    );
  }
}
