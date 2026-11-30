import type { DebateStatus } from "@prisma/client";
import { prisma } from "./client.js";

export type DebateRecord = {
  id: number;
  castHash: string;
  chainEscrowId: bigint | null;
  escrowTxHash: string | null;
  challengerFid: number;
  opponentFid: number | null;
  opponentHandle: string | null;
  challengerAddr: string | null;
  opponentAddr: string | null;
  user1Decision: boolean | null;
  claim: string;
  betAmount: string | null;
  marketDeadline: bigint;
  joinDeadline: bigint;
  status: DebateStatus;
  marketId: bigint | null;
};

export type CreateDraftDebateInput = {
  castHash: string;
  challengerFid: number;
  opponentFid: number | null;
  opponentHandle: string | null;
  claim: string;
  betAmountWei: string;
  marketDeadline: bigint;
  defaultJoinDeadline: bigint;
};

export type CreateOpenDebateInput = {
  castHash: string;
  chainEscrowId: bigint;
  escrowTxHash: string;
  challengerFid: number;
  opponentFid: number | null;
  opponentHandle: string | null;
  claim: string;
  betAmountWei: string;
  marketDeadline: bigint;
  joinDeadline: bigint;
};

export type DebateStore = {
  ensureDraftDebate: (data: CreateDraftDebateInput) => Promise<DebateRecord>;
  setEscrowTxHash: (id: number, txHash: string) => Promise<void>;
  clearEscrowTxHash: (id: number) => Promise<void>;
  promoteDraftToOpen: (
    id: number,
    data: {
      chainEscrowId: bigint;
      escrowTxHash: string;
      joinDeadline: bigint;
    },
  ) => Promise<DebateRecord>;
  createOpenDebate: (data: CreateOpenDebateInput) => Promise<{ id: number }>;
  findOpenEscrows: () => Promise<DebateRecord[]>;
  findEscrowCandidatesByTitle: (title: string) => Promise<DebateRecord[]>;
  findByMarketId: (marketId: bigint) => Promise<DebateRecord | null>;
  findLiveDebates: () => Promise<DebateRecord[]>;
  findOverdueEscrows: (nowSeconds: bigint) => Promise<DebateRecord[]>;
  findOpenWithoutNotification: (kind: string) => Promise<DebateRecord[]>;
  markFirstAccepted: (
    id: number,
    challengerAddr: string,
    user1Decision: boolean,
  ) => Promise<boolean>;
  markLive: (
    id: number,
    data: {
      marketId: bigint;
      challengerAddr: string;
      user1Decision: boolean;
      opponentAddr: string;
    },
  ) => Promise<boolean>;
  markResolved: (id: number) => Promise<boolean>;
  markExpired: (id: number) => Promise<boolean>;
};

export const prismaDebateStore: DebateStore = {
  ensureDraftDebate: (data) =>
    prisma.debate.upsert({
      where: { castHash: data.castHash },
      update: {},
      create: {
        castHash: data.castHash,
        challengerFid: data.challengerFid,
        opponentFid: data.opponentFid,
        opponentHandle: data.opponentHandle,
        claim: data.claim,
        betAmount: data.betAmountWei,
        marketDeadline: data.marketDeadline,
        joinDeadline: data.defaultJoinDeadline,
        status: "draft",
      },
    }),

  async setEscrowTxHash(id, txHash) {
    await prisma.debate.update({
      where: { id },
      data: { escrowTxHash: txHash },
    });
  },

  async clearEscrowTxHash(id) {
    await prisma.debate.update({
      where: { id },
      data: { escrowTxHash: null },
    });
  },

  promoteDraftToOpen: (id, data) =>
    prisma.debate.update({
      where: { id },
      data: {
        status: "open",
        chainEscrowId: data.chainEscrowId,
        escrowTxHash: data.escrowTxHash,
        joinDeadline: data.joinDeadline,
      },
    }),

  createOpenDebate: (data) =>
    prisma.debate.create({
      data: {
        castHash: data.castHash,
        chainEscrowId: data.chainEscrowId,
        escrowTxHash: data.escrowTxHash,
        challengerFid: data.challengerFid,
        opponentFid: data.opponentFid,
        opponentHandle: data.opponentHandle,
        claim: data.claim,
        betAmount: data.betAmountWei,
        marketDeadline: data.marketDeadline,
        joinDeadline: data.joinDeadline,
        status: "open",
      },
      select: { id: true },
    }),

  findOpenEscrows: () =>
    prisma.debate.findMany({
      where: { status: "open", chainEscrowId: { not: null } },
    }),

  findEscrowCandidatesByTitle: (title) =>
    prisma.debate.findMany({
      where: {
        status: { in: ["open", "accepted"] },
        chainEscrowId: { not: null },
        claim: title,
      },
    }),

  findByMarketId: (marketId) =>
    prisma.debate.findUnique({ where: { marketId } }),

  findLiveDebates: () =>
    prisma.debate.findMany({
      where: { status: "live", marketId: { not: null } },
    }),

  findOverdueEscrows: (nowSeconds) =>
    prisma.debate.findMany({
      where: {
        status: { in: ["open", "accepted"] },
        joinDeadline: { lte: nowSeconds },
      },
    }),

  findOpenWithoutNotification: (kind) =>
    prisma.debate.findMany({
      where: {
        status: "open",
        chainEscrowId: { not: null },
        notifications: { none: { kind } },
      },
    }),

  async markFirstAccepted(id, challengerAddr, user1Decision) {
    const res = await prisma.debate.updateMany({
      where: { id, status: "open" },
      data: { status: "accepted", challengerAddr, user1Decision },
    });
    return res.count > 0;
  },

  async markLive(id, data) {
    const res = await prisma.debate.updateMany({
      where: { id, status: { in: ["open", "accepted"] } },
      data: {
        status: "live",
        marketId: data.marketId,
        challengerAddr: data.challengerAddr,
        user1Decision: data.user1Decision,
        opponentAddr: data.opponentAddr,
      },
    });
    return res.count > 0;
  },

  async markResolved(id) {
    const res = await prisma.debate.updateMany({
      where: { id, status: "live" },
      data: { status: "resolved" },
    });
    return res.count > 0;
  },

  async markExpired(id) {
    const res = await prisma.debate.updateMany({
      where: { id, status: { in: ["open", "accepted"] } },
      data: { status: "expired" },
    });
    return res.count > 0;
  },
};
