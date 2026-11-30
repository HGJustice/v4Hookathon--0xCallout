import type { Address } from "viem";
import { prismaDebateStore, type DebateStore } from "../db/debate.js";
import { notifyOnce } from "../db/notification.js";
import { getEnv } from "../lib/env.js";
import { getPublicClient } from "../chain/client.js";
import {
  ESCROW_STATUS,
  marketplaceFactoryAbi,
  type OnChainEscrow,
} from "../chain/factory-abi.js";
import { replyToCast } from "../farcaster/reply.js";

const EXPIRY_POLL_MS = 60_000;

export type ExpiryJobDeps = {
  debateStore: DebateStore;
  readEscrowMarket: (eMarketplaceID: bigint) => Promise<OnChainEscrow>;
  replyToCast: (parentHash: string, text: string) => Promise<string>;
  notifyOnce: typeof notifyOnce;
};

export function createExpiryJob(deps: ExpiryJobDeps) {
  async function expireOverdueDebates(
    nowSeconds = BigInt(Math.floor(Date.now() / 1000)),
  ): Promise<number> {
    const overdue = await deps.debateStore.findOverdueEscrows(nowSeconds);
    let expiredCount = 0;

    for (const debate of overdue) {
      // Guard against expiring a debate whose 2nd accept already settled on-chain
      // before the watcher processed MarketCreated.
      if (debate.chainEscrowId !== null) {
        const escrow = await deps.readEscrowMarket(debate.chainEscrowId);
        if (escrow.status === ESCROW_STATUS.Closed) {
          continue;
        }
      }

      const previousStatus = debate.status;
      const transitioned = await deps.debateStore.markExpired(debate.id);
      if (!transitioned) continue;

      expiredCount++;
      const escrowLabel =
        debate.chainEscrowId !== null ? `#${debate.chainEscrowId.toString()}` : "";
      const message =
        previousStatus === "accepted"
          ? `Escrow ${escrowLabel} expired — no opponent took the other side before the join deadline.`.replace(
              /\s+/g,
              " ",
            )
          : `Escrow ${escrowLabel} expired — nobody accepted before the join deadline.`.replace(
              /\s+/g,
              " ",
            );

      await deps.notifyOnce({
        debateId: debate.id,
        kind: "escrow_expired",
        send: () => deps.replyToCast(debate.castHash, message),
      });
    }

    return expiredCount;
  }

  return { expireOverdueDebates };
}

export function startExpiryJob(): () => void {
  const env = getEnv();
  const factoryAddress = env.FACTORY_ADDRESS as Address;
  const publicClient = getPublicClient();

  const job = createExpiryJob({
    debateStore: prismaDebateStore,
    readEscrowMarket: (eMarketplaceID) =>
      publicClient.readContract({
        address: factoryAddress,
        abi: marketplaceFactoryAbi,
        functionName: "getEscrowMarket",
        args: [eMarketplaceID],
      }) as Promise<OnChainEscrow>,
    replyToCast,
    notifyOnce,
  });

  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await job.expireOverdueDebates();
    } catch (error) {
      console.error("expiry job failed", error);
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => void tick(), EXPIRY_POLL_MS);
  return () => clearInterval(timer);
}
