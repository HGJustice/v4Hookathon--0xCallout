import { formatEther, type Address, type PublicClient } from "viem";
import { prismaDebateStore, type DebateStore } from "../db/debate.js";
import { notifyOnce } from "../db/notification.js";
import { buildEscrowLink, buildMarketLink } from "../farcaster/links.js";
import { formatParticipant } from "../farcaster/profiles.js";
import { replyToCast } from "../farcaster/reply.js";
import {
  ESCROW_STATUS,
  OUTCOME_LABELS,
  ZERO_ADDRESS,
  marketplaceFactoryAbi,
  type OnChainEscrow,
  type OnChainMarket,
} from "./factory-abi.js";

export type MarketCreatedArgs = {
  marketplaceID: bigint;
  title: string;
  initializer: Address;
};

export type OutcomeProposedArgs = {
  marketplaceID: bigint;
  proposedOutcome: number;
  user: Address;
};

export type OutcomeDisputedArgs = {
  marketplaceID: bigint;
  disputedOutcome: number;
  user: Address;
};

export type EventHandlerDeps = {
  appUrl: string;
  debateStore: DebateStore;
  readEscrowMarket: (eMarketplaceID: bigint) => Promise<OnChainEscrow>;
  readMarket: (marketplaceID: bigint) => Promise<OnChainMarket>;
  replyToCast: (parentHash: string, text: string) => Promise<string>;
  formatParticipant: (address: string) => Promise<string>;
  notifyOnce: typeof notifyOnce;
};

export function createFactoryEventHandlers(deps: EventHandlerDeps) {
  /**
   * Since EscrowMarketCreated/EscrowMarketAccepted emit zero parameters in the current
   * contract, inspect open debates on-chain whenever EscrowMarketAccepted fires.
   */
  async function onEscrowAccepted(): Promise<void> {
    const openDebates = await deps.debateStore.findOpenEscrows();

    for (const debate of openDebates) {
      if (debate.chainEscrowId === null) continue;
      const escrow = await deps.readEscrowMarket(debate.chainEscrowId);

      if (
        escrow.user1.toLowerCase() === ZERO_ADDRESS ||
        escrow.status !== ESCROW_STATUS.Open
      ) {
        continue;
      }

      const transitioned = await deps.debateStore.markFirstAccepted(
        debate.id,
        escrow.user1.toLowerCase(),
        escrow.user1Decision,
      );
      if (!transitioned) continue;

      const who = await deps.formatParticipant(escrow.user1);
      const side = escrow.user1Decision ? "YES" : "NO";
      const otherSide = escrow.user1Decision ? "NO" : "YES";
      const betEth = formatEther(escrow.betAmount);
      const escrowLink = buildEscrowLink(deps.appUrl, debate.chainEscrowId);
      const opponentTag = debate.opponentHandle ? `@${debate.opponentHandle} — ` : "";

      await deps.notifyOnce({
        debateId: debate.id,
        kind: "first_accepted",
        send: () =>
          deps.replyToCast(
            debate.castHash,
            `${opponentTag}${who} took ${side} for ${betEth} ETH!\n` +
              `Take ${otherSide} for ${betEth} ETH to open the public market: ${escrowLink}`,
          ),
      });
    }
  }

  async function onMarketCreated(args: MarketCreatedArgs): Promise<void> {
    const candidates = await deps.debateStore.findEscrowCandidatesByTitle(args.title);

    for (const debate of candidates) {
      if (debate.chainEscrowId === null) continue;
      const escrow = await deps.readEscrowMarket(debate.chainEscrowId);

      const isMatchingClosedEscrow =
        escrow.status === ESCROW_STATUS.Closed &&
        escrow.user1.toLowerCase() === args.initializer.toLowerCase() &&
        escrow.user2.toLowerCase() !== ZERO_ADDRESS;

      if (!isMatchingClosedEscrow) continue;

      const transitioned = await deps.debateStore.markLive(debate.id, {
        marketId: args.marketplaceID,
        challengerAddr: escrow.user1.toLowerCase(),
        user1Decision: escrow.user1Decision,
        opponentAddr: escrow.user2.toLowerCase(),
      });
      if (!transitioned) continue;

      const [user1Label, user2Label] = await Promise.all([
        deps.formatParticipant(escrow.user1),
        deps.formatParticipant(escrow.user2),
      ]);
      const user1Side = escrow.user1Decision ? "YES" : "NO";
      const user2Side = escrow.user1Decision ? "NO" : "YES";
      const marketLink = buildMarketLink(deps.appUrl, args.marketplaceID);

      await deps.notifyOnce({
        debateId: debate.id,
        kind: "market_live",
        send: () =>
          deps.replyToCast(
            debate.castHash,
            `Market #${args.marketplaceID.toString()} is LIVE!\n` +
              `${user1Label} (${user1Side}) vs ${user2Label} (${user2Side})\n` +
              `Anyone can trade now: ${marketLink}`,
          ),
      });
      return;
    }
  }

  async function onOutcomeProposed(args: OutcomeProposedArgs): Promise<void> {
    const debate = await deps.debateStore.findByMarketId(args.marketplaceID);
    if (!debate) return;

    const outcomeLabel = OUTCOME_LABELS[args.proposedOutcome] ?? "Unknown";
    const who = await deps.formatParticipant(args.user);
    const marketLink = buildMarketLink(deps.appUrl, args.marketplaceID);

    await deps.notifyOnce({
      debateId: debate.id,
      kind: "outcome_proposed",
      send: () =>
        deps.replyToCast(
          debate.castHash,
          `Outcome proposed for Market #${args.marketplaceID.toString()}: ${outcomeLabel} (by ${who}).\n` +
            `Dispute or check status: ${marketLink}`,
        ),
    });
  }

  async function onOutcomeDisputed(args: OutcomeDisputedArgs): Promise<void> {
    const debate = await deps.debateStore.findByMarketId(args.marketplaceID);
    if (!debate) return;

    const outcomeLabel = OUTCOME_LABELS[args.disputedOutcome] ?? "Unknown";
    const who = await deps.formatParticipant(args.user);
    const marketLink = buildMarketLink(deps.appUrl, args.marketplaceID);

    await deps.notifyOnce({
      debateId: debate.id,
      kind: "outcome_disputed",
      send: () =>
        deps.replyToCast(
          debate.castHash,
          `Outcome disputed on Market #${args.marketplaceID.toString()}!\n` +
            `${who} counter-proposed ${outcomeLabel}. Escalated to multisig: ${marketLink}`,
        ),
    });
  }

  /**
   * _resolveMarket() emits no event in the current contract, so poll live debates
   * to detect when Chainlink CRE or the multisig finalises them.
   */
  async function checkResolvedMarkets(): Promise<void> {
    const liveDebates = await deps.debateStore.findLiveDebates();

    for (const debate of liveDebates) {
      const marketId = debate.marketId;
      if (marketId === null) continue;
      const market = await deps.readMarket(marketId);
      if (!market.resolved) continue;

      const transitioned = await deps.debateStore.markResolved(debate.id);
      if (!transitioned) continue;

      const outcomeLabel = OUTCOME_LABELS[market.finalOutcome] ?? "Resolved";
      const marketLink = buildMarketLink(deps.appUrl, marketId);

      await deps.notifyOnce({
        debateId: debate.id,
        kind: "market_resolved",
        send: () =>
          deps.replyToCast(
            debate.castHash,
            `Market #${marketId.toString()} resolved: ${outcomeLabel}.\n` +
              `Winners can redeem now: ${marketLink}`,
          ),
      });
    }
  }

  return {
    onEscrowAccepted,
    onMarketCreated,
    onOutcomeProposed,
    onOutcomeDisputed,
    checkResolvedMarkets,
  };
}

export function createProdEventDeps(params: {
  publicClient: PublicClient;
  factoryAddress: Address;
  appUrl: string;
}): EventHandlerDeps {
  const { publicClient, factoryAddress, appUrl } = params;
  return {
    appUrl,
    debateStore: prismaDebateStore,
    readEscrowMarket: (eMarketplaceID) =>
      publicClient.readContract({
        address: factoryAddress,
        abi: marketplaceFactoryAbi,
        functionName: "getEscrowMarket",
        args: [eMarketplaceID],
      }) as Promise<OnChainEscrow>,
    readMarket: (marketplaceID) =>
      publicClient.readContract({
        address: factoryAddress,
        abi: marketplaceFactoryAbi,
        functionName: "getMarket",
        args: [marketplaceID],
      }) as Promise<OnChainMarket>,
    replyToCast,
    formatParticipant,
    notifyOnce,
  };
}
