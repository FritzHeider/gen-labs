import { prisma } from "../prisma";

export interface CreateFrameCommentInput {
  frameId: string;
  authorName: string;
  posX: number;
  posY: number;
  body: string;
}

export async function createFrameComment(data: CreateFrameCommentInput) {
  return prisma.frameComment.create({
    data: {
      frameId: data.frameId,
      authorName: data.authorName,
      posX: data.posX,
      posY: data.posY,
      body: data.body,
      resolved: false,
    },
    include: {
      frame: true,
    },
  });
}

export async function getFrameCommentById(id: string) {
  return prisma.frameComment.findUnique({
    where: { id },
    include: {
      frame: true,
    },
  });
}

export async function getCommentsByFrame(frameId: string, resolvedFilter?: boolean) {
  return prisma.frameComment.findMany({
    where: {
      frameId,
      ...(resolvedFilter !== undefined ? { resolved: resolvedFilter } : {}),
    },
    orderBy: { createdAt: "asc" },
  });
}

export async function resolveComment(id: string, resolved = true) {
  return prisma.frameComment.update({
    where: { id },
    data: { resolved },
  });
}

export async function updateCommentBody(id: string, body: string) {
  return prisma.frameComment.update({
    where: { id },
    data: { body },
  });
}

export async function deleteComment(id: string) {
  return prisma.frameComment.delete({
    where: { id },
  });
}
