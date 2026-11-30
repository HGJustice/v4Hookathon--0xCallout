import { Prisma } from "@prisma/client";
import { prisma } from "./client.js";

export type NotificationStore = {
  hasNotified: (debateId: number, kind: string) => Promise<boolean>;
  recordNotification: (
    debateId: number,
    kind: string,
    castHash: string | null,
  ) => Promise<boolean>;
};

export const prismaNotificationStore: NotificationStore = {
  async hasNotified(debateId, kind) {
    const existing = await prisma.notification.findUnique({
      where: { debateId_kind: { debateId, kind } },
    });
    return existing !== null;
  },

  async recordNotification(debateId, kind, castHash) {
    try {
      await prisma.notification.create({
        data: { debateId, kind, castHash },
      });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return false;
      }
      throw error;
    }
  },
};

/**
 * Sends a notification reply at most once per (debateId, kind).
 * Records the Notification row only after `send` succeeds so transient failures can retry.
 */
export async function notifyOnce(params: {
  debateId: number;
  kind: string;
  send: () => Promise<string | null>;
  store?: NotificationStore;
}): Promise<boolean> {
  const store = params.store ?? prismaNotificationStore;
  if (await store.hasNotified(params.debateId, params.kind)) {
    return false;
  }

  const replyHash = await params.send();
  return store.recordNotification(params.debateId, params.kind, replyHash);
}
