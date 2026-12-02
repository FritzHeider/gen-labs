import { NextRequest, NextResponse } from "next/server";
import { listProjects, createProject } from "@/lib/db/repositories/project-repository";

export async function GET() {
  try {
    let projects = await listProjects();
    if (projects.length === 0) {
      // Auto-bootstrap default studio project
      await createProject({
        title: "GridForge Default Studio",
        description: "Primary workspace for 3x3 cinematic storyboard ideation",
        studioBrand: "GRIDFORGE STUDIO V2",
      });
      projects = await listProjects();
    }

    return NextResponse.json({
      success: true,
      data: projects,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest | Request) {
  try {
    const body = await req.json();
    if (!body.title) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }

    const project = await createProject({
      title: body.title,
      description: body.description,
      studioBrand: body.studioBrand || "GRIDFORGE STUDIO V2",
    });

    return NextResponse.json(
      {
        success: true,
        data: project,
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
