import { prisma } from "../prisma";
import crypto from "crypto";

export interface CreateProjectInput {
  title: string;
  description?: string | null;
  studioBrand?: string | null;
}

export interface UpdateProjectInput {
  title?: string;
  description?: string | null;
  studioBrand?: string | null;
}

export interface CreateShareLinkInput {
  projectId: string;
  gridId?: string | null;
  token?: string;
  passwordHash?: string | null;
  allowComment?: boolean;
  expiresAt?: Date | null;
}

export async function createProject(data: CreateProjectInput) {
  return prisma.project.create({
    data: {
      title: data.title,
      description: data.description ?? null,
      studioBrand: data.studioBrand ?? null,
    },
  });
}

export async function getProjectById(id: string) {
  return prisma.project.findUnique({
    where: { id },
    include: {
      grids: {
        orderBy: { createdAt: "desc" },
      },
      videos: {
        orderBy: { createdAt: "desc" },
      },
      shareLinks: true,
      usageLogs: {
        orderBy: { createdAt: "desc" },
        take: 50,
      },
    },
  });
}

export async function listProjects() {
  return prisma.project.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      _count: {
        select: {
          grids: true,
          videos: true,
          shareLinks: true,
        },
      },
    },
  });
}

export async function updateProject(id: string, data: UpdateProjectInput) {
  return prisma.project.update({
    where: { id },
    data,
  });
}

export async function deleteProject(id: string) {
  return prisma.project.delete({
    where: { id },
  });
}

export async function createShareLink(data: CreateShareLinkInput) {
  const token = data.token ?? crypto.randomBytes(16).toString("hex");
  return prisma.shareLink.create({
    data: {
      projectId: data.projectId,
      gridId: data.gridId ?? null,
      token,
      passwordHash: data.passwordHash ?? null,
      allowComment: data.allowComment ?? true,
      expiresAt: data.expiresAt ?? null,
    },
    include: {
      project: true,
      grid: true,
    },
  });
}

export async function getShareLinkById(id: string) {
  return prisma.shareLink.findUnique({
    where: { id },
    include: {
      project: true,
      grid: true,
    },
  });
}

export async function listShareLinksByGrid(gridId: string) {
  return prisma.shareLink.findMany({
    where: { gridId },
    orderBy: { createdAt: "desc" },
  });
}

export async function getShareLinkByToken(token: string) {
  return prisma.shareLink.findUnique({
    where: { token },
    include: {
      grid: {
        include: {
          project: true,
          frames: {
            orderBy: { frameIndex: "asc" },
            include: {
              comments: {
                orderBy: { createdAt: "asc" },
              },
            },
          },
        },
      },
      project: {
        include: {
          grids: {
            orderBy: { createdAt: "desc" },
            include: {
              frames: {
                orderBy: { frameIndex: "asc" },
                include: {
                  comments: {
                    orderBy: { createdAt: "asc" },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
}

export async function deleteShareLink(id: string) {
  return prisma.shareLink.delete({
    where: { id },
  });
}
