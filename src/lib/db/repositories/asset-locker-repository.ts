import { prisma } from "../prisma";

export interface CreateAssetLockerItemInput {
  name: string;
  category: "character" | "mascot" | "product" | "environment" | "style_dna" | string;
  referenceImageUrl: string;
  cutoutImageUrl?: string | null;
  lockedVisualDna: string | Record<string, unknown>;
}

export interface UpdateAssetLockerItemInput {
  name?: string;
  category?: string;
  referenceImageUrl?: string;
  cutoutImageUrl?: string | null;
  lockedVisualDna?: string | Record<string, unknown>;
}

export async function createAssetLockerItem(data: CreateAssetLockerItemInput) {
  const visualDna =
    typeof data.lockedVisualDna === "string"
      ? data.lockedVisualDna
      : JSON.stringify(data.lockedVisualDna);

  return prisma.assetLockerItem.create({
    data: {
      name: data.name,
      category: data.category,
      referenceImageUrl: data.referenceImageUrl,
      cutoutImageUrl: data.cutoutImageUrl ?? null,
      lockedVisualDna: visualDna,
    },
  });
}

export async function listAssetLockerItems(category?: string) {
  return prisma.assetLockerItem.findMany({
    where: category ? { category } : undefined,
    orderBy: { createdAt: "desc" },
  });
}

export async function getAssetLockerItemById(id: string) {
  return prisma.assetLockerItem.findUnique({
    where: { id },
  });
}

export async function updateAssetLockerItem(id: string, data: UpdateAssetLockerItemInput) {
  const updateData: Record<string, unknown> = { ...data };
  if (data.lockedVisualDna !== undefined) {
    updateData.lockedVisualDna =
      typeof data.lockedVisualDna === "string"
        ? data.lockedVisualDna
        : JSON.stringify(data.lockedVisualDna);
  }

  return prisma.assetLockerItem.update({
    where: { id },
    data: updateData,
  });
}

export async function deleteAssetLockerItem(id: string) {
  return prisma.assetLockerItem.delete({
    where: { id },
  });
}
