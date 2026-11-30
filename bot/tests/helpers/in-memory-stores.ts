import type { DebateStatus } from "@prisma/client";
import type {
  CreateDraftDebateInput,
  CreateOpenDebateInput,
  DebateRecord,
  DebateStore,
} from "../../src/db/debate.js";
import type { NotificationStore } from "../../src/db/notification.js";
import type { CastStore } from "../../src/webhook/record-cast.js";

export function createInMemoryCastStore(): CastStore & {
  casts: Map<string, { authorFid: number; completed: boolean }>;
} {
  const casts = new Map<string, { authorFid: number; completed: boolean }>();

  return {
    casts,
    async beginCast(castHash, authorFid) {
      const existing = casts.get(castHash);
      if (existing) {
        return { alreadyCompleted: existing.completed };
      }
      casts.set(castHash, { authorFid, completed: false });
      return { alreadyCompleted: false };
    },
    async markCompleted(castHash) {
      const existing = casts.get(castHash);
      if (existing) existing.completed = true;
    },
  };
}

export function createInMemoryDebateStore(
  notificationStore?: InMemoryNotificationStore,
): DebateStore & { rows: DebateRecord[] } {
  let nextId = 1;
  const rows: DebateRecord[] = [];

  return {
    rows,

    async ensureDraftDebate(data: CreateDraftDebateInput) {
      const existing = rows.find((r) => r.castHash === data.castHash);
      if (existing) return existing;

      const record: DebateRecord = {
        id: nextId++,
        castHash: data.castHash,
        chainEscrowId: null,
        escrowTxHash: null,
        challengerFid: data.challengerFid,
        opponentFid: data.opponentFid,
        opponentHandle: data.opponentHandle,
        challengerAddr: null,
        opponentAddr: null,
        user1Decision: null,
        claim: data.claim,
        betAmount: data.betAmountWei,
        marketDeadline: data.marketDeadline,
        joinDeadline: data.defaultJoinDeadline,
        status: "draft" as DebateStatus,
        marketId: null,
      };
      rows.push(record);
      return record;
    },

    async setEscrowTxHash(id, txHash) {
      const row = rows.find((r) => r.id === id);
      if (row) row.escrowTxHash = txHash;
    },

    async clearEscrowTxHash(id) {
      const row = rows.find((r) => r.id === id);
      if (row) row.escrowTxHash = null;
    },

    async promoteDraftToOpen(id, data) {
      const row = rows.find((r) => r.id === id);
      if (!row) throw new Error(`Debate ${id} not found`);
      row.status = "open";
      row.chainEscrowId = data.chainEscrowId;
      row.escrowTxHash = data.escrowTxHash;
      row.joinDeadline = data.joinDeadline;
      return row;
    },

    async createOpenDebate(data: CreateOpenDebateInput) {
      const record: DebateRecord = {
        id: nextId++,
        castHash: data.castHash,
        chainEscrowId: data.chainEscrowId,
        escrowTxHash: data.escrowTxHash,
        challengerFid: data.challengerFid,
        opponentFid: data.opponentFid,
        opponentHandle: data.opponentHandle,
        challengerAddr: null,
        opponentAddr: null,
        user1Decision: null,
        claim: data.claim,
        betAmount: data.betAmountWei,
        marketDeadline: data.marketDeadline,
        joinDeadline: data.joinDeadline,
        status: "open" as DebateStatus,
        marketId: null,
      };
      rows.push(record);
      return { id: record.id };
    },

    async findOpenEscrows() {
      return rows.filter((r) => r.status === "open" && r.chainEscrowId !== null);
    },

    async findEscrowCandidatesByTitle(title: string) {
      return rows.filter(
        (r) =>
          (r.status === "open" || r.status === "accepted") &&
          r.chainEscrowId !== null &&
          r.claim === title,
      );
    },

    async findByMarketId(marketId: bigint) {
      return rows.find((r) => r.marketId === marketId) ?? null;
    },

    async findLiveDebates() {
      return rows.filter((r) => r.status === "live" && r.marketId !== null);
    },

    async findOverdueEscrows(nowSeconds: bigint) {
      return rows.filter(
        (r) =>
          (r.status === "open" || r.status === "accepted") &&
          r.joinDeadline <= nowSeconds,
      );
    },

    async findOpenWithoutNotification(kind: string) {
      return rows.filter(
        (r) =>
          r.status === "open" &&
          r.chainEscrowId !== null &&
          !(notificationStore?.records.has(`${r.id}:${kind}`) ?? false),
      );
    },

    async markFirstAccepted(id, challengerAddr, user1Decision) {
      const row = rows.find((r) => r.id === id && r.status === "open");
      if (!row) return false;
      row.status = "accepted";
      row.challengerAddr = challengerAddr;
      row.user1Decision = user1Decision;
      return true;
    },

    async markLive(id, data) {
      const row = rows.find(
        (r) => r.id === id && (r.status === "open" || r.status === "accepted"),
      );
      if (!row) return false;
      row.status = "live";
      row.marketId = data.marketId;
      row.challengerAddr = data.challengerAddr;
      row.user1Decision = data.user1Decision;
      row.opponentAddr = data.opponentAddr;
      return true;
    },

    async markResolved(id) {
      const row = rows.find((r) => r.id === id && r.status === "live");
      if (!row) return false;
      row.status = "resolved";
      return true;
    },

    async markExpired(id) {
      const row = rows.find(
        (r) => r.id === id && (r.status === "open" || r.status === "accepted"),
      );
      if (!row) return false;
      row.status = "expired";
      return true;
    },
  };
}

export type InMemoryNotificationStore = NotificationStore & {
  records: Map<string, string | null>;
};

export function createInMemoryNotificationStore(): InMemoryNotificationStore {
  const records = new Map<string, string | null>();
  const key = (debateId: number, kind: string) => `${debateId}:${kind}`;

  return {
    records,
    async hasNotified(debateId, kind) {
      return records.has(key(debateId, kind));
    },
    async recordNotification(debateId, kind, castHash) {
      const k = key(debateId, kind);
      if (records.has(k)) return false;
      records.set(k, castHash);
      return true;
    },
  };
}
