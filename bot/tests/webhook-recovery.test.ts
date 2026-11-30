import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { parseEther } from "viem";
import { notifyOnce } from "../src/db/notification.js";
import { createWebhookApp } from "../src/index.js";
import { createReplyRecoveryJob } from "../src/jobs/retry-replies.js";
import { createMentionHandler, type MentionCast } from "../src/webhook/handle-mention.js";
import {
  createInMemoryCastStore,
  createInMemoryDebateStore,
  createInMemoryNotificationStore,
} from "./helpers/in-memory-stores.js";

const SECRET = "webhook-secret";
const BOT_FID = 9999;

function signBody(body: string): string {
  return createHmac("sha512", SECRET).update(body).digest("hex");
}

async function postWebhook(
  app: ReturnType<typeof createWebhookApp>,
  cast: MentionCast,
) {
  const body = JSON.stringify({ type: "cast.created", data: cast });
  return app.request("/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-neynar-signature": signBody(body),
    },
    body,
  });
}

test("webhook returns 500 on transient createEscrow failure and retries cleanly without duplicating", async () => {
  const castStore = createInMemoryCastStore();
  const notificationStore = createInMemoryNotificationStore();
  const debateStore = createInMemoryDebateStore(notificationStore);
  const replies: string[] = [];
  let escrowCalls = 0;

  const handleMention = createMentionHandler({
    botFid: BOT_FID,
    appUrl: "https://0xcallout.xyz",
    debateStore,
    createEscrow: async () => {
      escrowCalls++;
      if (escrowCalls === 1) {
        throw new Error("temporary RPC timeout");
      }
      return { eMarketplaceID: 7n, escrowExpiry: 5000n, txHash: "0xtx7" };
    },
    replyToCast: async (_parent, text) => {
      replies.push(text);
      return `0xreply_${replies.length}`;
    },
    notifyOnce: (p) => notifyOnce({ ...p, store: notificationStore }),
  });

  const app = createWebhookApp({
    webhookSecret: SECRET,
    castStore,
    handleMention,
  });

  const cast: MentionCast = {
    hash: "0xcast_rpc_retry",
    text: "@0xcallout ETH closes above 10k by 2027-12-31 for 0.05 ETH",
    author: { fid: 10 },
    mentioned_profiles: [{ fid: BOT_FID, username: "0xcallout" }],
  };

  // First attempt fails before creating escrow -> HTTP 500 so Neynar retries
  const res1 = await postWebhook(app, cast);
  assert.equal(res1.status, 500);
  assert.equal(debateStore.rows[0]!.status, "draft");
  assert.equal(replies.length, 0);

  // Retry succeeds -> escrow created & reply sent once
  const res2 = await postWebhook(app, cast);
  assert.equal(res2.status, 200);
  assert.equal(escrowCalls, 2);
  assert.equal(debateStore.rows[0]!.status, "open");
  assert.equal(debateStore.rows[0]!.chainEscrowId, 7n);
  assert.equal(replies.length, 1);

  // Subsequent duplicate delivery returns 200 without doing any work
  const res3 = await postWebhook(app, cast);
  assert.equal(res3.status, 200);
  assert.equal(escrowCalls, 2);
  assert.equal(replies.length, 1);
});

test("webhook recovers confirmed escrowTxHash without submitting a second on-chain tx", async () => {
  const castStore = createInMemoryCastStore();
  const notificationStore = createInMemoryNotificationStore();
  const debateStore = createInMemoryDebateStore(notificationStore);
  const replies: string[] = [];
  let createCalls = 0;
  let recoverCalls = 0;

  const basePromote = debateStore.promoteDraftToOpen.bind(debateStore);
  let failPromoteOnce = true;
  debateStore.promoteDraftToOpen = async (id, data) => {
    if (failPromoteOnce) {
      failPromoteOnce = false;
      throw new Error("DB connection dropped right after tx broadcast");
    }
    return basePromote(id, data);
  };

  const handleMention = createMentionHandler({
    botFid: BOT_FID,
    appUrl: "https://0xcallout.xyz",
    debateStore,
    createEscrow: async (_input, hooks) => {
      createCalls++;
      await hooks?.onTxSubmitted?.("0xbroadcasted_tx");
      return { eMarketplaceID: 9n, escrowExpiry: 6000n, txHash: "0xbroadcasted_tx" };
    },
    recoverEscrowFromTx: async (txHash) => {
      recoverCalls++;
      assert.equal(txHash, "0xbroadcasted_tx");
      return { eMarketplaceID: 9n, escrowExpiry: 6000n, txHash };
    },
    replyToCast: async (_parent, text) => {
      replies.push(text);
      return `0xreply_${replies.length}`;
    },
    notifyOnce: (p) => notifyOnce({ ...p, store: notificationStore }),
  });

  const app = createWebhookApp({
    webhookSecret: SECRET,
    castStore,
    handleMention,
  });

  const cast: MentionCast = {
    hash: "0xcast_tx_recover",
    text: "@0xcallout BTC hits 200k by 2027-12-31 for 0.02 ETH",
    author: { fid: 11 },
    mentioned_profiles: [{ fid: BOT_FID }],
  };

  const res1 = await postWebhook(app, cast);
  assert.equal(res1.status, 500);
  assert.equal(createCalls, 1);
  assert.equal(debateStore.rows[0]!.escrowTxHash, "0xbroadcasted_tx");
  assert.equal(debateStore.rows[0]!.status, "draft");

  // Retry recovers from escrowTxHash instead of calling createEscrow a second time!
  const res2 = await postWebhook(app, cast);
  assert.equal(res2.status, 200);
  assert.equal(createCalls, 1);
  assert.equal(recoverCalls, 1);
  assert.equal(debateStore.rows[0]!.status, "open");
  assert.equal(debateStore.rows[0]!.chainEscrowId, 9n);
  assert.equal(replies.length, 1);
});

test("webhook retries failed reply without re-creating escrow, and recovery job backfills missed replies", async () => {
  const castStore = createInMemoryCastStore();
  const notificationStore = createInMemoryNotificationStore();
  const debateStore = createInMemoryDebateStore(notificationStore);
  const replies: string[] = [];
  let createCalls = 0;
  let failReply = true;

  const replyToCast = async (_parent: string, text: string) => {
    if (failReply) {
      throw new Error("Neynar 503");
    }
    replies.push(text);
    return `0xreply_${replies.length}`;
  };

  const handleMention = createMentionHandler({
    botFid: BOT_FID,
    appUrl: "https://0xcallout.xyz",
    debateStore,
    createEscrow: async () => {
      createCalls++;
      return { eMarketplaceID: 12n, escrowExpiry: 7000n, txHash: "0xtx12" };
    },
    replyToCast,
    notifyOnce: (p) => notifyOnce({ ...p, store: notificationStore }),
  });

  const app = createWebhookApp({
    webhookSecret: SECRET,
    castStore,
    handleMention,
  });

  const cast: MentionCast = {
    hash: "0xcast_reply_retry",
    text: "@0xcallout ETH beats BTC in 2027 by 2027-12-31 for 0.01 ETH",
    author: { fid: 12 },
    mentioned_profiles: [{ fid: BOT_FID }],
  };

  const res1 = await postWebhook(app, cast);
  assert.equal(res1.status, 500);
  assert.equal(createCalls, 1);
  assert.equal(debateStore.rows[0]!.status, "open");
  assert.equal(replies.length, 0);

  // Simulate background recovery job running before Neynar retries
  failReply = false;
  const recovery = createReplyRecoveryJob({
    appUrl: "https://0xcallout.xyz",
    debateStore,
    castStore,
    replyToCast,
    notifyOnce: (p) => notifyOnce({ ...p, store: notificationStore }),
  });
  const recovered = await recovery.recoverMissingEscrowReplies();
  assert.equal(recovered, 1);
  assert.equal(replies.length, 1);

  // Even if webhook retries after recovery job ran, no duplicate escrow or reply happens
  const res2 = await postWebhook(app, cast);
  assert.equal(res2.status, 200);
  assert.equal(createCalls, 1);
  assert.equal(replies.length, 1);
});

test("long claim replies stay within Farcaster 320-byte limit and direct replies to bot are ignored", async () => {
  const notificationStore = createInMemoryNotificationStore();
  const debateStore = createInMemoryDebateStore(notificationStore);
  const replies: string[] = [];

  const handleMention = createMentionHandler({
    botFid: BOT_FID,
    appUrl: "https://0xcallout.xyz",
    debateStore,
    createEscrow: async () => ({
      eMarketplaceID: 123n,
      escrowExpiry: 8000n,
      txHash: "0xtx123",
    }),
    replyToCast: async (_parent, text) => {
      replies.push(text);
      return `0xreply_${replies.length}`;
    },
    notifyOnce: (p) => notifyOnce({ ...p, store: notificationStore }),
  });

  // Direct reply to the bot is ignored without spamming usage hint
  await handleMention({
    hash: "0xreply_to_bot",
    text: "@0xcallout thanks!",
    author: { fid: 55 },
    parent_author: { fid: BOT_FID },
    mentioned_profiles: [{ fid: BOT_FID }],
  });
  assert.equal(replies.length, 0);
  assert.equal(debateStore.rows.length, 0);

  // 260-char claim stays safely under 320 bytes in the bot reply
  const longClaim = "A".repeat(260);
  await handleMention({
    hash: "0xlong_claim",
    text: `@0xcallout @alice.eth ${longClaim} by 2027-12-31 for ${parseEther("0.01") ? "0.01" : "0.01"} ETH`,
    author: { fid: 55 },
    mentioned_profiles: [
      { fid: BOT_FID, username: "0xcallout" },
      { fid: 56, username: "alice.eth" },
    ],
  });
  assert.equal(replies.length, 1);
  assert.ok(Buffer.byteLength(replies[0]!, "utf8") <= 320);
});
