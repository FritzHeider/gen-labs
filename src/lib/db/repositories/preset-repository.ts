import { prisma } from "../prisma";

export interface CreateCustomPresetInput {
  name: string;
  description: string;
  slotsJson: string | unknown[];
}

export async function createCustomPreset(data: CreateCustomPresetInput) {
  const slots =
    typeof data.slotsJson === "string"
      ? data.slotsJson
      : JSON.stringify(data.slotsJson);

  return prisma.customWorkflowPreset.create({
    data: {
      name: data.name,
      description: data.description,
      slotsJson: slots,
    },
  });
}

export async function listCustomPresets() {
  return prisma.customWorkflowPreset.findMany({
    orderBy: { createdAt: "desc" },
  });
}

export async function getCustomPresetById(id: string) {
  return prisma.customWorkflowPreset.findUnique({
    where: { id },
  });
}

export async function updateCustomPreset(
  id: string,
  data: Partial<CreateCustomPresetInput>
) {
  const updateData: Record<string, unknown> = {};
  if (data.name !== undefined) updateData.name = data.name;
  if (data.description !== undefined) updateData.description = data.description;
  if (data.slotsJson !== undefined) {
    updateData.slotsJson =
      typeof data.slotsJson === "string"
        ? data.slotsJson
        : JSON.stringify(data.slotsJson);
  }

  return prisma.customWorkflowPreset.update({
    where: { id },
    data: updateData,
  });
}

export async function deleteCustomPreset(id: string) {
  return prisma.customWorkflowPreset.delete({
    where: { id },
  });
}
