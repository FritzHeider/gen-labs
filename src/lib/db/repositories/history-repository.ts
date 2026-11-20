import { prisma } from "../prisma";

export interface RecordActionSnapshotInput {
  gridId: string;
  actionType: "regenerate_tile" | "inpaint_tile" | "reorder_tiles" | "update_notes" | string;
  snapshot: unknown;
}

export async function recordActionSnapshot(data: RecordActionSnapshotInput) {
  const snapshotJson =
    typeof data.snapshot === "string"
      ? data.snapshot
      : JSON.stringify(data.snapshot);

  return prisma.gridActionHistory.create({
    data: {
      gridId: data.gridId,
      actionType: data.actionType,
      snapshotJson,
    },
  });
}

export async function getGridHistory(gridId: string, limit = 50) {
  return prisma.gridActionHistory.findMany({
    where: { gridId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}

export async function getLatestSnapshot(gridId: string) {
  return prisma.gridActionHistory.findFirst({
    where: { gridId },
    orderBy: { createdAt: "desc" },
  });
}

export async function getHistoryEntryById(id: string) {
  return prisma.gridActionHistory.findUnique({
    where: { id },
  });
}

export async function clearGridHistory(gridId: string) {
  return prisma.gridActionHistory.deleteMany({
    where: { gridId },
  });
}
