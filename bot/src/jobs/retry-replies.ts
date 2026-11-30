import { formatEther } from "viem";
import { prismaDebateStore, type DebateStore } from "../db/debate.js";
import { notifyOnce } from "../db/notification.js";
import { buildEscrowLink } from "../farcaster/links.js";
import { replyToCast } from "../farcaster/reply.js";
import { getEnv } from "../lib/env.js";
import { formatEscrowCreatedReply } from "../webhook/handle-mention.js";
import { prismaCastStore, type CastStore } from "../webhook/record-cast.js";

const RECOVERY_POLL_MS = 60_000;

export function createReplyRecoveryJob(deps: {
  appUrl: string;
  debateStore: Pick<DebateStore, "findOpenWithoutNotification">;
  castStore: Pick<CastStore, "markCompleted">;
  replyToCast: (parentHash: string, text: string) => Promise<string>;
  notifyOnce: typeof notifyOnce;
}) {
  async function recoverMissingEscrowReplies(): Promise<number> {
    const pending = await deps.debateStore.findOpenWithoutNotification("escrow_created");
    let recovered = 0;

    for (const debate of pending) {
      if (debate.chainEscrowId === null || !debate.betAmount) continue;
      const escrowId = debate.chainEscrowId;
      const betAmountEth = formatEther(BigInt(debate.betAmount));
      const link = buildEscrowLink(deps.appUrl, escrowId);

      const sent = await deps.notifyOnce({
        debateId: debate.id,
        kind: "escrow_created",
        send: () =>
          deps.replyToCast(
            debate.castHash,
            formatEscrowCreatedReply({
              eMarketplaceID: escrowId,
              claim: debate.claim,
              betAmountEth,
              link,
              opponentHandle: debate.opponentHandle,
            }),
          ),
      });

      await deps.castStore.markCompleted(debate.castHash);
      if (sent) recovered++;
    }

    return recovered;
  }

  return { recoverMissingEscrowReplies };
}

export function startReplyRecoveryJob(): () => void {
  const env = getEnv();
  const job = createReplyRecoveryJob({
    appUrl: env.APP_URL,
    debateStore: prismaDebateStore,
    castStore: prismaCastStore,
    replyToCast,
    notifyOnce,
  });

  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await job.recoverMissingEscrowReplies();
    } catch (error) {
      console.error("reply recovery job failed", error);
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => void tick(), RECOVERY_POLL_MS);
  return () => clearInterval(timer);
}
