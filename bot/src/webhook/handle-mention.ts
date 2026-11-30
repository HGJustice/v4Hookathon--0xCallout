import { formatEther, type Address, type Hash } from "viem";
import { prismaDebateStore, type DebateStore } from "../db/debate.js";
import { notifyOnce } from "../db/notification.js";
import { getEnv } from "../lib/env.js";
import { getPublicClient, getWalletClient } from "../chain/client.js";
import {
  createEscrowService,
  type CreatedEscrow,
  type CreateEscrowInput,
} from "../chain/escrow.js";
import { MIN_SEED_ETH } from "../chain/factory-abi.js";
import { buildEscrowLink } from "../farcaster/links.js";
import { replyToCast } from "../farcaster/reply.js";
import { parseCast } from "../parser/parse.js";

const DEFAULT_JOIN_WINDOW_SECONDS = 24n * 60n * 60n;
const MAX_QUOTED_CLAIM_CHARS = 100;

export type MentionProfile = {
  fid: number;
  username?: string;
};

export type MentionCast = {
  hash: string;
  text: string;
  author: { fid: number };
  parent_author?: { fid?: number } | null;
  mentioned_profiles?: MentionProfile[];
};

export type MentionHandlerDeps = {
  botFid: number;
  appUrl: string;
  debateStore: Pick<
    DebateStore,
    "ensureDraftDebate" | "setEscrowTxHash" | "clearEscrowTxHash" | "promoteDraftToOpen"
  >;
  createEscrow: (
    input: CreateEscrowInput,
    hooks?: { onTxSubmitted?: (txHash: Hash) => Promise<void> },
  ) => Promise<CreatedEscrow>;
  recoverEscrowFromTx?: (
    txHash: Hash,
    expected: CreateEscrowInput,
  ) => Promise<CreatedEscrow | null>;
  replyToCast: (parentHash: string, text: string) => Promise<string>;
  notifyOnce: typeof notifyOnce;
};

function truncateClaim(claim: string): string {
  if (claim.length <= MAX_QUOTED_CLAIM_CHARS) return claim;
  return `${claim.slice(0, MAX_QUOTED_CLAIM_CHARS - 3).trimEnd()}...`;
}

export function formatEscrowCreatedReply(params: {
  eMarketplaceID: bigint;
  claim: string;
  betAmountEth: string;
  link: string;
  opponentHandle: string | null;
}): string {
  const opponentTag = params.opponentHandle ? `@${params.opponentHandle} — ` : "";
  return (
    `${opponentTag}Escrow #${params.eMarketplaceID.toString()} open: "${truncateClaim(params.claim)}"\n` +
    `Stake: ${params.betAmountEth} ETH each (1st acceptor adds ${MIN_SEED_ETH} ETH seed).\n` +
    `Accept YES or NO within 24h: ${params.link}`
  );
}

export function createMentionHandler(deps: MentionHandlerDeps) {
  return async function handleMention(cast: MentionCast): Promise<void> {
    if (cast.author.fid === deps.botFid || cast.parent_author?.fid === deps.botFid) {
      return;
    }

    const opponent = (cast.mentioned_profiles ?? []).find(
      (p) => p.fid !== deps.botFid && p.fid !== cast.author.fid,
    );

    const parsed = parseCast(cast.text);
    if (!parsed.ok) {
      await deps.replyToCast(cast.hash, parsed.reason);
      return;
    }

    const marketDeadline = BigInt(Math.floor(parsed.deadline.getTime() / 1000));
    const defaultJoinDeadline =
      BigInt(Math.floor(Date.now() / 1000)) + DEFAULT_JOIN_WINDOW_SECONDS;

    // Persist a draft record before submitting the on-chain tx so retries never
    // strand an escrow or create a second escrow on-chain.
    let debate = await deps.debateStore.ensureDraftDebate({
      castHash: cast.hash,
      challengerFid: cast.author.fid,
      opponentFid: opponent?.fid ?? null,
      opponentHandle: opponent?.username ?? null,
      claim: parsed.claim,
      betAmountWei: parsed.betAmountWei.toString(),
      marketDeadline,
      defaultJoinDeadline,
    });

    if (debate.status === "draft") {
      const escrowInput: CreateEscrowInput = {
        title: parsed.claim,
        betAmountWei: parsed.betAmountWei,
        deadlineUnix: marketDeadline,
      };

      let resolved: CreatedEscrow | null = null;
      if (debate.escrowTxHash && deps.recoverEscrowFromTx) {
        resolved = await deps.recoverEscrowFromTx(
          debate.escrowTxHash as Hash,
          escrowInput,
        );
        if (!resolved) {
          await deps.debateStore.clearEscrowTxHash(debate.id);
        }
      }

      if (!resolved) {
        resolved = await deps.createEscrow(escrowInput, {
          onTxSubmitted: (txHash) => deps.debateStore.setEscrowTxHash(debate.id, txHash),
        });
      }

      debate = await deps.debateStore.promoteDraftToOpen(debate.id, {
        chainEscrowId: resolved.eMarketplaceID,
        escrowTxHash: resolved.txHash,
        joinDeadline: resolved.escrowExpiry,
      });
    }

    if (debate.chainEscrowId === null) {
      throw new Error(`Debate ${debate.id} has status=${debate.status} without chainEscrowId`);
    }

    const escrowId = debate.chainEscrowId;
    const betAmountEth = debate.betAmount
      ? formatEther(BigInt(debate.betAmount))
      : parsed.betAmountEth;
    const link = buildEscrowLink(deps.appUrl, escrowId);

    await deps.notifyOnce({
      debateId: debate.id,
      kind: "escrow_created",
      send: () =>
        deps.replyToCast(
          cast.hash,
          formatEscrowCreatedReply({
            eMarketplaceID: escrowId,
            claim: debate.claim,
            betAmountEth,
            link,
            opponentHandle: debate.opponentHandle,
          }),
        ),
    });
  };
}

let cachedDefaultHandler: ((cast: MentionCast) => Promise<void>) | null = null;

export async function handleMention(cast: MentionCast): Promise<void> {
  if (!cachedDefaultHandler) {
    const env = getEnv();
    const escrowService = createEscrowService({
      publicClient: getPublicClient(),
      walletClient: getWalletClient(),
      factoryAddress: env.FACTORY_ADDRESS as Address,
    });

    cachedDefaultHandler = createMentionHandler({
      botFid: env.BOT_FID,
      appUrl: env.APP_URL,
      debateStore: prismaDebateStore,
      createEscrow: escrowService.createEscrow,
      recoverEscrowFromTx: escrowService.recoverEscrowFromTx,
      replyToCast,
      notifyOnce,
    });
  }

  return cachedDefaultHandler(cast);
}
