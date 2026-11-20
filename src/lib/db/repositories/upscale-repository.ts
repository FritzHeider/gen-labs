import { prisma } from "../prisma";

export interface CreateUpscaledAssetInput {
  frameId: string;
  resolutionTier: "1K" | "2K" | "4K" | string;
  format?: "png" | "jpg" | "webp" | string;
  faceEnhance?: boolean;
  width: number;
  height: number;
  imageUrl: string;
  upscaleConfigJson?: string | Record<string, unknown>;
}

export async function createUpscaledAsset(data: CreateUpscaledAssetInput) {
  const configJson =
    typeof data.upscaleConfigJson === "string"
      ? data.upscaleConfigJson
      : JSON.stringify(data.upscaleConfigJson ?? {});

  return prisma.upscaledAsset.create({
    data: {
      frameId: data.frameId,
      resolutionTier: data.resolutionTier,
      format: data.format ?? "png",
      faceEnhance: data.faceEnhance ?? true,
      width: data.width,
      height: data.height,
      imageUrl: data.imageUrl,
      upscaleConfigJson: configJson,
    },
    include: {
      frame: true,
    },
  });
}

export async function getUpscaledAssetsByFrame(frameId: string) {
  return prisma.upscaledAsset.findMany({
    where: { frameId },
    orderBy: { createdAt: "desc" },
  });
}

export async function getUpscaledAssetById(id: string) {
  return prisma.upscaledAsset.findUnique({
    where: { id },
    include: {
      frame: {
        include: {
          grid: true,
        },
      },
    },
  });
}

export async function deleteUpscaledAsset(id: string) {
  return prisma.upscaledAsset.delete({
    where: { id },
  });
}
