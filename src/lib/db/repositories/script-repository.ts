import { prisma } from "../prisma";
import { CreateFrameData, buildFrameCreateData } from "./grid-repository";

export interface CreateScriptBreakdownGridInput {
  sceneIndex: number;
  userPrompt: string;
  anchorSlot?: number;
  workflowPreset: string;
  customPresetId?: string | null;
  colorLut: string;
  customLutUrl?: string | null;
  aspectRatio: string;
  assetTokenIds: string[];
  assetPresence: Array<{ assetId: string; frames: number[] }>;
  globalStyleJson: string;
  status?: string;
  frames: CreateFrameData[];
}

export interface CreateScriptBreakdownInput {
  projectId: string;
  title: string;
  scriptFormat: string;
  scriptText: string;
  workflowPreset: string;
  aspectRatio: string;
  colorLut: string;
  buildBreakdownJson: (gridIdBySceneIndex: Map<number, string>) => string;
  grids: CreateScriptBreakdownGridInput[];
}

/**
 * Atomically persists a ScriptBreakdown alongside all sequential scene GridGeneration and
 * GridFrame rows in a single transaction, then stores the resolved grid IDs inside breakdownJson.
 */
export async function createScriptBreakdownWithGrids(input: CreateScriptBreakdownInput) {
  return prisma.$transaction(async (tx) => {
    const breakdown = await tx.scriptBreakdown.create({
      data: {
        projectId: input.projectId,
        title: input.title,
        scriptFormat: input.scriptFormat,
        scriptText: input.scriptText,
        workflowPreset: input.workflowPreset,
        aspectRatio: input.aspectRatio,
        colorLut: input.colorLut,
        breakdownJson: "{}",
      },
    });

    const createdGrids = [];
    const gridIdBySceneIndex = new Map<number, string>();

    for (const gridInput of input.grids) {
      const anchorSlot = gridInput.anchorSlot ?? 5;
      const created = await tx.gridGeneration.create({
        data: {
          projectId: input.projectId,
          scriptBreakdownId: breakdown.id,
          scriptSceneIndex: gridInput.sceneIndex,
          userPrompt: gridInput.userPrompt,
          referenceImageUrl: null,
          anchorSlot,
          workflowPreset: gridInput.workflowPreset,
          customPresetId: gridInput.customPresetId ?? null,
          colorLut: gridInput.colorLut,
          customLutUrl: gridInput.customLutUrl ?? null,
          aspectRatio: gridInput.aspectRatio,
          assetTokenIds: JSON.stringify(gridInput.assetTokenIds),
          assetPresenceJson: JSON.stringify(gridInput.assetPresence),
          globalStyleJson: gridInput.globalStyleJson,
          compositeGridUrl: null,
          status: gridInput.status ?? "generating",
          frames: {
            create: buildFrameCreateData(gridInput.frames, anchorSlot),
          },
        },
        include: {
          frames: {
            orderBy: { frameIndex: "asc" },
          },
        },
      });
      createdGrids.push(created);
      gridIdBySceneIndex.set(gridInput.sceneIndex, created.id);
    }

    const updatedBreakdown = await tx.scriptBreakdown.update({
      where: { id: breakdown.id },
      data: {
        breakdownJson: input.buildBreakdownJson(gridIdBySceneIndex),
      },
    });

    return {
      breakdown: updatedBreakdown,
      grids: createdGrids,
    };
  });
}

export async function getScriptBreakdownById(id: string) {
  return prisma.scriptBreakdown.findUnique({
    where: { id },
    include: {
      grids: {
        orderBy: { scriptSceneIndex: "asc" },
        include: {
          frames: {
            orderBy: { frameIndex: "asc" },
          },
        },
      },
    },
  });
}

export async function listScriptBreakdownsByProject(projectId: string) {
  return prisma.scriptBreakdown.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    include: {
      grids: {
        orderBy: { scriptSceneIndex: "asc" },
        include: {
          frames: {
            orderBy: { frameIndex: "asc" },
          },
        },
      },
    },
  });
}
