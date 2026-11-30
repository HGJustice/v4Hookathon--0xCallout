import assert from "node:assert/strict";
import test from "node:test";
import { parseEther } from "viem";
import { createFactoryEventHandlers } from "../src/chain/event-handlers.js";
import {
  ESCROW_STATUS,
  ZERO_ADDRESS,
  type OnChainEscrow,
  type OnChainMarket,
} from "../src/chain/factory-abi.js";
import { notifyOnce } from "../src/db/notification.js";
import { createExpiryJob } from "../src/jobs/expire-debates.js";
import { createMentionHandler } from "../src/webhook/handle-mention.js";
import {
  createInMemoryDebateStore,
  createInMemoryNotificationStore,
} from "./helpers/in-memory-stores.js";

const BOT_FID = 9999;
const USER1 = "0x1111111111111111111111111111111111111111" as const;
const USER2 = "0x2222222222222222222222222222222222222222" as const;

test("full debate lifecycle: mention -> accept 1 -> live -> propose -> dispute -> resolve", async () => {
  const debateStore = createInMemoryDebateStore();
  const notificationStore = createInMemoryNotificationStore();
  const replies: { parent: string; text: string }[] = [];
  let replySeq = 1;

  const replyToCast = async (parent: string, text: string) => {
    replies.push({ parent, text });
    return `0xreply_${replySeq++}`;
  };

  let escrowState: OnChainEscrow = {
    eMarketplaceID: 1n,
    title: "ETH closes above 10k",
    user1: ZERO_ADDRESS,
    user1Decision: false,
    seedAmount: 0n,
    user2: ZERO_ADDRESS,
    betAmount: parseEther("0.05"),
    deadline: 1798761599n,
    escrowExpiry: 2000n,
    status: ESCROW_STATUS.Open,
  };

  let marketState: OnChainMarket = {
    marketplaceID: 1n,
    title: "ETH closes above 10k",
    initializer: USER1,
    resolved: false,
    balance: parseEther("0.105"),
    deadline: 1798761599n,
    proposedOutcome: 0,
    proposedAt: 0n,
    outcomeDisputed: false,
    disputedOutcome: 0,
    finalOutcome: 0,
  };

  const wrappedNotify: typeof notifyOnce = (params) =>
    notifyOnce({ ...params, store: notificationStore });

  const handleMention = createMentionHandler({
    botFid: BOT_FID,
    appUrl: "https://0xcallout.xyz",
    debateStore,
    createEscrow: async () => ({
      eMarketplaceID: 1n,
      escrowExpiry: 2000n,
      txHash: "0xescrowtx",
    }),
    replyToCast,
    notifyOnce: wrappedNotify,
  });

  // 0. Bot's own cast is ignored
  await handleMention({
    hash: "0xbot_cast",
    text: "@0xcallout ETH closes above 10k by 2026-12-31 for 0.05 ETH",
    author: { fid: BOT_FID },
    mentioned_profiles: [],
  });
  assert.equal(debateStore.rows.length, 0);

  // 1. User mentions bot without tagging an opponent
  await handleMention({
    hash: "0xcast_1",
    text: "@0xcallout ETH closes above 10k by 2026-12-31 for 0.05 ETH",
    author: { fid: 123 },
    mentioned_profiles: [{ fid: BOT_FID, username: "0xcallout" }],
  });

  assert.equal(debateStore.rows.length, 1);
  assert.equal(debateStore.rows[0]!.status, "open");
  assert.equal(debateStore.rows[0]!.chainEscrowId, 1n);
  assert.match(replies[0]!.text, /\/markets\/escrow\/1/);

  const handlers = createFactoryEventHandlers({
    appUrl: "https://0xcallout.xyz",
    debateStore,
    readEscrowMarket: async () => escrowState,
    readMarket: async () => marketState,
    replyToCast,
    formatParticipant: async (addr) =>
      addr.toLowerCase() === USER1.toLowerCase() ? "@alice" : "@bob",
    notifyOnce: wrappedNotify,
  });

  // 2. First acceptor takes YES
  escrowState = {
    ...escrowState,
    user1: USER1,
    user1Decision: true,
    seedAmount: parseEther("0.005"),
  };
  await handlers.onEscrowAccepted();
  assert.equal(debateStore.rows[0]!.status, "accepted");
  assert.equal(debateStore.rows[0]!.user1Decision, true);
  assert.match(replies[1]!.text, /@alice took YES for 0\.05 ETH/);
  assert.match(replies[1]!.text, /Take NO for 0\.05 ETH/);

  // Re-running onEscrowAccepted must not duplicate notifications
  await handlers.onEscrowAccepted();
  assert.equal(replies.length, 2);

  // 3. Second acceptor takes NO -> market created
  escrowState = {
    ...escrowState,
    user2: USER2,
    status: ESCROW_STATUS.Closed,
  };
  await handlers.onMarketCreated({
    marketplaceID: 1n,
    title: "ETH closes above 10k",
    initializer: USER1,
  });
  assert.equal(debateStore.rows[0]!.status, "live");
  assert.equal(debateStore.rows[0]!.marketId, 1n);
  assert.match(replies[2]!.text, /Market #1 is LIVE!/);
  assert.match(replies[2]!.text, /https:\/\/0xcallout\.xyz\/markets\/1/);

  // 4. Outcome proposed & disputed
  await handlers.onOutcomeProposed({
    marketplaceID: 1n,
    proposedOutcome: 1,
    user: USER1,
  });
  assert.match(replies[3]!.text, /Outcome proposed for Market #1: YES/);

  await handlers.onOutcomeDisputed({
    marketplaceID: 1n,
    disputedOutcome: 2,
    user: USER2,
  });
  assert.match(replies[4]!.text, /Outcome disputed on Market #1!/);

  // 5. Market resolved
  marketState = { ...marketState, resolved: true, finalOutcome: 2 };
  await handlers.checkResolvedMarkets();
  assert.equal(debateStore.rows[0]!.status, "resolved");
  assert.match(replies[5]!.text, /Market #1 resolved: NO/);
});

test("expiry job expires overdue open/accepted debates and skips closed escrows", async () => {
  const debateStore = createInMemoryDebateStore();
  const notificationStore = createInMemoryNotificationStore();
  const replies: string[] = [];

  await debateStore.createOpenDebate({
    castHash: "0xcast_open",
    chainEscrowId: 1n,
    escrowTxHash: "0xtx1",
    challengerFid: 1,
    opponentFid: null,
    opponentHandle: null,
    claim: "Open escrow expires",
    betAmountWei: parseEther("0.01").toString(),
    marketDeadline: 5000n,
    joinDeadline: 1000n,
  });

  const closedRace = await debateStore.createOpenDebate({
    castHash: "0xcast_closed_race",
    chainEscrowId: 2n,
    escrowTxHash: "0xtx2",
    challengerFid: 2,
    opponentFid: null,
    opponentHandle: null,
    claim: "Closed on-chain before watcher",
    betAmountWei: parseEther("0.01").toString(),
    marketDeadline: 5000n,
    joinDeadline: 1000n,
  });

  const job = createExpiryJob({
    debateStore,
    readEscrowMarket: async (id) => ({
      eMarketplaceID: id,
      title: "test",
      user1: id === 2n ? USER1 : ZERO_ADDRESS,
      user1Decision: true,
      seedAmount: 0n,
      user2: id === 2n ? USER2 : ZERO_ADDRESS,
      betAmount: parseEther("0.01"),
      deadline: 5000n,
      escrowExpiry: 1000n,
      status: id === 2n ? ESCROW_STATUS.Closed : ESCROW_STATUS.Open,
    }),
    replyToCast: async (_parent, text) => {
      replies.push(text);
      return `0xreply_${replies.length}`;
    },
    notifyOnce: (p) => notifyOnce({ ...p, store: notificationStore }),
  });

  const count = await job.expireOverdueDebates(1500n);
  assert.equal(count, 1);
  assert.equal(debateStore.rows[0]!.status, "expired");
  assert.equal(debateStore.rows.find((r) => r.id === closedRace.id)!.status, "open");
  assert.equal(replies.length, 1);
  assert.match(replies[0]!, /Escrow #1 expired/);
});
