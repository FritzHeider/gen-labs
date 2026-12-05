import { prisma } from "../prisma";

export type AssetLockerCategory = "character" | "mascot" | "product" | "environment" | "style_dna";

export interface CreateAssetLockerItemInput {
  /** Optional caller-chosen ID, used when media must be stored under the ID before the row exists. */
  id?: string;
  name: string;
  category: AssetLockerCategory;
  referenceImageUrl: string;
  cutoutImageUrl?: string | null;
  lockedVisualDna: string | Record<string, unknown>;
}

export interface UpdateAssetLockerItemInput {
  name?: string;
  category?: AssetLockerCategory;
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
      ...(data.id ? { id: data.id } : {}),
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
