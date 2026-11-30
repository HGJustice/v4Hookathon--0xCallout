import { Prisma } from "@prisma/client";
import { prisma } from "../db/client.js";

export type CastStore = {
  beginCast: (castHash: string, authorFid: number) => Promise<{ alreadyCompleted: boolean }>;
  markCompleted: (castHash: string) => Promise<void>;
};

export const prismaCastStore: CastStore = {
  async beginCast(castHash, authorFid) {
    try {
      await prisma.cast.create({ data: { castHash, authorFid } });
      return { alreadyCompleted: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await prisma.cast.findUnique({
          where: { castHash },
          select: { completed: true },
        });
        return { alreadyCompleted: existing?.completed ?? false };
      }
      throw error;
    }
  },

  async markCompleted(castHash) {
    await prisma.cast.update({
      where: { castHash },
      data: { completed: true },
    });
  },
};
